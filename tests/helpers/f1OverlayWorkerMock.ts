import { EventEmitter } from 'node:events';
import type {
  F1OverlayWorkerProcessLike,
  F1OverlayWorkerSpawnerFn,
} from '../../src/server/f1OverlayEngine.ts';

export interface SimulatedF1OverlaySpawnRecord {
  id: number;
  pid: number;
  command: string;
  args: string[];
  options: { windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] };
  stdinLines: string[];
  stdinMessages: Array<Record<string, unknown>>;
  stdinEnded: boolean;
  receivedCmdExit: boolean;
  killed: boolean;
  killSignals: Array<NodeJS.Signals | number | undefined>;
  exited: boolean;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  worker: SimulatedF1OverlayWorkerHandle;
}

export interface SimulatedF1OverlayWorkerHandle extends F1OverlayWorkerProcessLike {
  readonly record: SimulatedF1OverlaySpawnRecord;
  emitReady(): void;
  emitAck(params: {
    rev: number;
    mode?: string;
    locked?: boolean;
    scale?: number;
    width?: number;
    height?: number;
    x?: number;
    y?: number;
    opacity?: number;
    theme?: string;
  }): void;
  emitStdoutLine(line: string): void;
  emitStderr(text: string): void;
  emitExit(code?: number | null, signal?: NodeJS.Signals | null): void;
  emitError(err: Error): void;
  dispose(): void;
}

export interface SimulatedF1OverlayWorkerHarnessOptions {
  /** Erro opcional a lançar imediatamente no spawn para validar recuperação de falha. */
  throwOnSpawnError?: Error | null;
  /** Quando true, emite `exit(0, null)` automaticamente após receber `CMD:EXIT`. */
  autoExitOnCmdExit?: boolean;
  /** Quando true, responde automaticamente com `ACK` para cada mensagem `type: 'config'` após `READY`. */
  autoAckOnConfig?: boolean;
}

export interface SimulatedF1OverlayWorkerHarness {
  spawner: F1OverlayWorkerSpawnerFn;
  spawnCalls: SimulatedF1OverlaySpawnRecord[];
  latestWorker: () => SimulatedF1OverlayWorkerHandle | null;
  setThrowOnSpawn: (err: Error | null) => void;
  reset: () => void;
  disposeAll: () => void;
}

export function createSimulatedF1OverlayWorkerHarness(
  options: SimulatedF1OverlayWorkerHarnessOptions = {}
): SimulatedF1OverlayWorkerHarness {
  let nextId = 1;
  let nextPid = 91000;
  let throwOnSpawn = options.throwOnSpawnError ?? null;
  const autoExitOnCmdExit = options.autoExitOnCmdExit ?? false;
  const autoAckOnConfig = options.autoAckOnConfig ?? false;
  const spawnCalls: SimulatedF1OverlaySpawnRecord[] = [];
  const activeWorkers: SimulatedF1OverlayWorkerHandle[] = [];

  const spawner: F1OverlayWorkerSpawnerFn = (command, args, spawnOpts) => {
    if (throwOnSpawn) {
      throw throwOnSpawn;
    }

    const procEmitter = new EventEmitter();
    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();

    let stdinBuffer = '';
    let disposed = false;

    const record: SimulatedF1OverlaySpawnRecord = {
      id: nextId++,
      pid: nextPid++,
      command,
      args: [...args],
      options: {
        windowsHide: spawnOpts.windowsHide,
        stdio: [...spawnOpts.stdio] as ['pipe', 'pipe', 'pipe'],
      },
      stdinLines: [],
      stdinMessages: [],
      stdinEnded: false,
      receivedCmdExit: false,
      killed: false,
      killSignals: [],
      exited: false,
      exitCode: null,
      exitSignal: null,
      worker: undefined as unknown as SimulatedF1OverlayWorkerHandle,
    };

    const emitExitOnce = (
      code: number | null = 0,
      signal: NodeJS.Signals | null = null
    ): void => {
      if (record.exited || disposed) return;
      record.exited = true;
      record.exitCode = code;
      record.exitSignal = signal;
      record.killed = true;
      if (worker.stdin) {
        worker.stdin.writable = false;
      }
      procEmitter.emit('exit', code, signal);
    };

    const emitStdoutLine = (line: string): void => {
      if (disposed || record.exited) return;
      stdoutEmitter.emit('data', Buffer.from(`${line}\n`, 'utf8'));
    };

    const emitAck = (params: {
      rev: number;
      mode?: string;
      locked?: boolean;
      scale?: number;
      width?: number;
      height?: number;
      x?: number;
      y?: number;
      opacity?: number;
      theme?: string;
    }): void => {
      const mode = params.mode ?? 'race';
      const locked = params.locked === false ? '0' : '1';
      const scale = params.scale ?? 1.0;
      const width = params.width ?? Math.round(860 * scale);
      const height = params.height ?? Math.round(388 * scale);
      const x = params.x ?? 40;
      const y = params.y ?? 40;
      const opacity = params.opacity ?? 0.9;
      const theme = params.theme ?? 'cyan';
      emitStdoutLine(
        `ACK:${params.rev}|${mode}|${locked}|${scale}|${width}|${height}|${x}|${y}|${opacity}|${theme}`
      );
    };

    const handleStdinLine = (line: string): void => {
      if (!line) return;
      record.stdinLines.push(line);
      if (line === 'CMD:EXIT') {
        record.receivedCmdExit = true;
        if (autoExitOnCmdExit) {
          emitExitOnce(0, null);
        }
        return;
      }
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          record.stdinMessages.push(parsed);
          if (autoAckOnConfig && parsed.type === 'config') {
            const rev = Number(parsed.rev ?? 0);
            const scale = Number(parsed.scale ?? 1);
            emitAck({
              rev,
              mode: typeof parsed.mode === 'string' ? parsed.mode : 'race',
              locked: typeof parsed.locked === 'boolean' ? parsed.locked : true,
              scale,
              width:
                typeof parsed.customWidth === 'number'
                  ? parsed.customWidth
                  : Math.round(860 * scale),
              height:
                typeof parsed.customHeight === 'number'
                  ? parsed.customHeight
                  : Math.round(388 * scale),
              x: typeof parsed.x === 'number' ? parsed.x : 40,
              y: typeof parsed.y === 'number' ? parsed.y : 40,
              opacity: typeof parsed.opacity === 'number' ? parsed.opacity : 0.9,
              theme: typeof parsed.theme === 'string' ? parsed.theme : 'cyan',
            });
          }
        }
      } catch {
        // linha não-JSON registada apenas em stdinLines
      }
    };

    const worker: SimulatedF1OverlayWorkerHandle = {
      pid: record.pid,
      killed: false,
      record,
      stdin: {
        writable: true,
        write(chunk: string | Uint8Array): boolean {
          if (disposed || !worker.stdin?.writable) return false;
          const text =
            typeof chunk === 'string'
              ? chunk
              : Buffer.from(chunk).toString('utf8');
          stdinBuffer += text;
          const lines = stdinBuffer.split(/\r?\n/);
          stdinBuffer = lines.pop() ?? '';
          for (const line of lines) {
            handleStdinLine(line);
          }
          return true;
        },
        end(): void {
          record.stdinEnded = true;
          if (stdinBuffer.trim().length > 0) {
            handleStdinLine(stdinBuffer.trim());
            stdinBuffer = '';
          }
          if (worker.stdin) {
            worker.stdin.writable = false;
          }
        },
      },
      stdout: {
        on(event: 'data', listener: (chunk: Buffer) => void): void {
          stdoutEmitter.on(event, listener);
        },
      },
      stderr: {
        on(event: 'data', listener: (chunk: Buffer) => void): void {
          stderrEmitter.on(event, listener);
        },
      },
      on(
        event: 'exit' | 'error',
        listener:
          | ((code: number | null, signal: NodeJS.Signals | null) => void)
          | ((err: Error) => void)
      ): void {
        procEmitter.on(event, listener);
      },
      kill(signal?: NodeJS.Signals | number): boolean {
        record.killed = true;
        worker.killed = true;
        record.killSignals.push(signal);
        if (worker.stdin) {
          worker.stdin.writable = false;
        }
        emitExitOnce(null, typeof signal === 'string' ? signal : 'SIGTERM');
        return true;
      },
      emitReady(): void {
        emitStdoutLine('READY');
      },
      emitAck,
      emitStdoutLine,
      emitStderr(text: string): void {
        if (disposed || record.exited) return;
        stderrEmitter.emit('data', Buffer.from(text, 'utf8'));
      },
      emitExit: emitExitOnce,
      emitError(err: Error): void {
        if (disposed || record.exited) return;
        procEmitter.emit('error', err);
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        record.killed = true;
        worker.killed = true;
        if (worker.stdin) {
          worker.stdin.writable = false;
        }
        procEmitter.removeAllListeners();
        stdoutEmitter.removeAllListeners();
        stderrEmitter.removeAllListeners();
      },
    };

    record.worker = worker;
    spawnCalls.push(record);
    activeWorkers.push(worker);
    return worker;
  };

  return {
    spawner,
    spawnCalls,
    latestWorker(): SimulatedF1OverlayWorkerHandle | null {
      return activeWorkers.length > 0
        ? activeWorkers[activeWorkers.length - 1]
        : null;
    },
    setThrowOnSpawn(err: Error | null): void {
      throwOnSpawn = err;
    },
    reset(): void {
      for (const w of activeWorkers) {
        w.dispose();
      }
      activeWorkers.length = 0;
      spawnCalls.length = 0;
      throwOnSpawn = options.throwOnSpawnError ?? null;
    },
    disposeAll(): void {
      for (const w of activeWorkers) {
        w.dispose();
      }
      activeWorkers.length = 0;
    },
  };
}
