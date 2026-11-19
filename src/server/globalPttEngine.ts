import { spawn, ChildProcess } from 'child_process';
import type { Request, Response } from 'express';

// ============================================================================
// MOTOR DE PUSH-TO-TALK GLOBAL NO WINDOWS (TECLADO + BOTÕES DO RATO)
// Usa user32.dll GetAsyncKeyState num processo PowerShell oculto ultra-leve
// (poll a cada 20ms -> <0.1% CPU), funcionando mesmo noutras janelas ou jogos
// em ecrã inteiro (ex: F1 25, Discord, ambiente de trabalho).
// Em Linux/macOS (ex: preview cloud), desativa-se silenciosamente sem erros.
// ============================================================================

export interface GlobalPttStatus {
  supported: boolean;
  running: boolean;
  enabled: boolean;
  code: string;
  vkCode: number;
  platform: string;
}

const DOM_CODE_TO_WINDOWS_VK: Record<string, number> = {
  // Botões do Rato (Mouse)
  MouseMiddle: 0x04, // VK_MBUTTON (Roda do rato)
  MouseBack: 0x05, // VK_XBUTTON1 (Botão Lateral Trás / Mouse 4)
  MouseForward: 0x06, // VK_XBUTTON2 (Botão Lateral Frente / Mouse 5)

  // Teclas principais
  Space: 0x20,
  Tab: 0x09,
  Enter: 0x0d,
  Backspace: 0x08,
  CapsLock: 0x14,
  Pause: 0x13,
  Insert: 0x2d,
  Delete: 0x2e,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ScrollLock: 0x91,
  NumLock: 0x90,

  // Modificadores (Esquerda / Direita)
  ShiftLeft: 0xa0,
  ShiftRight: 0xa1,
  ControlLeft: 0xa2,
  ControlRight: 0xa3,
  AltLeft: 0xa4,
  AltRight: 0xa5,

  // Setas
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,

  // Pontuação e símbolos
  Backquote: 0xc0,
  Minus: 0xbd,
  Equal: 0xbb,
  BracketLeft: 0xdb,
  BracketRight: 0xdd,
  Backslash: 0xdc,
  Semicolon: 0xba,
  Quote: 0xde,
  Comma: 0xbc,
  Period: 0xbe,
  Slash: 0xbf,
  IntlBackslash: 0xe2,

  // Teclado Numérico (Numpad)
  Numpad0: 0x60,
  Numpad1: 0x61,
  Numpad2: 0x62,
  Numpad3: 0x63,
  Numpad4: 0x64,
  Numpad5: 0x65,
  Numpad6: 0x66,
  Numpad7: 0x67,
  Numpad8: 0x68,
  Numpad9: 0x69,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
};

export function domCodeToWindowsVk(code: string): number {
  const clean = String(code || '').trim();
  if (!clean) return 0x20; // Default: Space

  if (DOM_CODE_TO_WINDOWS_VK[clean] !== undefined) {
    return DOM_CODE_TO_WINDOWS_VK[clean];
  }

  // Letras A-Z (KeyA -> 0x41 .. KeyZ -> 0x5A)
  if (/^Key[A-Z]$/.test(clean)) {
    return clean.charCodeAt(3);
  }

  // Dígitos 0-9 (Digit0 -> 0x30 .. Digit9 -> 0x39)
  if (/^Digit[0-9]$/.test(clean)) {
    return clean.charCodeAt(5);
  }

  // Teclas de função F1..F24 (0x70..0x87)
  const fnMatch = /^F(\d{1,2})$/.exec(clean);
  if (fnMatch) {
    const fnNum = Number(fnMatch[1]);
    if (fnNum >= 1 && fnNum <= 24) {
      return 0x6f + fnNum;
    }
  }

  return 0;
}

class GlobalWindowsPttManager {
  private clients = new Set<Response>();
  private psProc: ChildProcess | null = null;
  private enabled = false;
  private activeCode = 'Space';
  private activeVk = 0x20;
  private runningVk = 0;
  private lastPressedState = false;
  private idleShutdownTimer: NodeJS.Timeout | null = null;
  private cleanupRegistered = false;

  constructor() {
    this.registerProcessCleanup();
  }

  public isSupported(): boolean {
    return process.platform === 'win32';
  }

  public getStatus(): GlobalPttStatus {
    return {
      supported: this.isSupported(),
      running: Boolean(this.psProc && !this.psProc.killed),
      enabled: this.enabled,
      code: this.activeCode,
      vkCode: this.activeVk,
      platform: process.platform,
    };
  }

  private registerProcessCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;

    const cleanup = () => {
      this.stopWorker();
    };
    process.on('exit', cleanup);
    process.on('SIGINT', () => {
      cleanup();
      process.exit(0);
    });
    process.on('SIGTERM', () => {
      cleanup();
      process.exit(0);
    });
  }

  private broadcast(payload: Record<string, unknown>): void {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of Array.from(this.clients)) {
      try {
        res.write(line);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  public configure(enabled: boolean, code: string): GlobalPttStatus {
    const normalizedCode = String(code || 'Space').trim() || 'Space';
    const nextVk = domCodeToWindowsVk(normalizedCode);

    const changed =
      this.enabled !== enabled ||
      this.activeCode !== normalizedCode ||
      this.activeVk !== nextVk;

    this.enabled = Boolean(enabled);
    this.activeCode = normalizedCode;
    this.activeVk = nextVk;

    if (changed) {
      this.syncWorkerState();
      this.broadcast({ type: 'status', ...this.getStatus() });
    }
    return this.getStatus();
  }

  public attachSseClient(req: Request, res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    if (this.idleShutdownTimer) {
      clearTimeout(this.idleShutdownTimer);
      this.idleShutdownTimer = null;
    }

    this.clients.add(res);
    this.syncWorkerState();

    // Envia status imediato ao cliente recém-conectado
    try {
      res.write(
        `data: ${JSON.stringify({ type: 'status', ...this.getStatus() })}\n\n`
      );
    } catch {
      this.clients.delete(res);
      return;
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
        this.clients.delete(res);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      this.clients.delete(res);
      if (this.clients.size === 0) {
        if (this.idleShutdownTimer) clearTimeout(this.idleShutdownTimer);
        this.idleShutdownTimer = setTimeout(() => {
          if (this.clients.size === 0) {
            this.stopWorker();
          }
        }, 5000);
      }
    });
  }

  private syncWorkerState(): void {
    if (!this.isSupported()) return;

    const shouldRun =
      this.enabled && this.clients.size > 0 && this.activeVk > 0;

    if (!shouldRun) {
      this.stopWorker();
      return;
    }

    // Evita matar e relançar o PowerShell se já está a vigiar exatamente o mesmo VK code
    if (this.psProc && !this.psProc.killed && this.runningVk === this.activeVk) {
      return;
    }

    // Reinicia o vigia leve com o VK code atual
    this.stopWorker();
    this.startWorker(this.activeVk, this.activeCode);
  }

  private startWorker(vkCode: number, keyLabelCode: string): void {
    if (!this.isSupported() || vkCode <= 0) return;

    // Script C# / PowerShell oculto que lê GetAsyncKeyState a cada 20ms e só escreve nas transições DOWN / UP
    const psScript = `
$code = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisPttHook {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
$vk = ${vkCode}
$wasDown = $false
while ($true) {
  $state = [JarvisPttHook]::GetAsyncKeyState($vk)
  $isDown = (($state -band 0x8000) -ne 0)
  if ($isDown -and -not $wasDown) {
    $wasDown = $true
    [Console]::Out.WriteLine("DOWN")
    [Console]::Out.Flush()
  } elseif (-not $isDown -and $wasDown) {
    $wasDown = $false
    [Console]::Out.WriteLine("UP")
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds 20
}
`.trim();

    const encodedCommand = Buffer.from(psScript, 'utf16le').toString('base64');

    try {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-EncodedCommand',
          encodedCommand,
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        }
      );

      this.psProc = child;
      this.runningVk = vkCode;
      this.lastPressedState = false;

      let lineBuf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        // Ignora saída de processos antigos já substituídos
        if (this.psProc !== child) return;
        lineBuf += chunk.toString('utf8');
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() || '';
        for (const rawLine of lines) {
          const token = rawLine.trim();
          if (token === 'DOWN' && !this.lastPressedState) {
            this.lastPressedState = true;
            this.broadcast({
              type: 'ptt',
              state: 'down',
              code: keyLabelCode,
              vkCode,
              ts: Date.now(),
            });
          } else if (token === 'UP' && this.lastPressedState) {
            this.lastPressedState = false;
            this.broadcast({
              type: 'ptt',
              state: 'up',
              code: keyLabelCode,
              vkCode,
              ts: Date.now(),
            });
          }
        }
      });

      child.on('exit', () => {
        if (this.psProc === child) {
          if (this.lastPressedState) {
            this.lastPressedState = false;
            this.broadcast({
              type: 'ptt',
              state: 'up',
              code: keyLabelCode,
              vkCode,
              ts: Date.now(),
            });
          }
          this.psProc = null;
          this.runningVk = 0;
          this.broadcast({ type: 'status', ...this.getStatus() });
        }
      });

      child.on('error', () => {
        if (this.psProc === child) {
          this.psProc = null;
          this.runningVk = 0;
          this.broadcast({ type: 'status', ...this.getStatus() });
        }
      });
    } catch {
      this.psProc = null;
      this.runningVk = 0;
    }
  }

  private stopWorker(): void {
    if (this.lastPressedState) {
      this.lastPressedState = false;
      this.broadcast({
        type: 'ptt',
        state: 'up',
        code: this.activeCode,
        vkCode: this.activeVk,
        ts: Date.now(),
      });
    }
    const child = this.psProc;
    this.psProc = null;
    this.runningVk = 0;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }

  public shutdown(): void {
    if (this.idleShutdownTimer) {
      clearTimeout(this.idleShutdownTimer);
      this.idleShutdownTimer = null;
    }
    this.stopWorker();
    for (const res of Array.from(this.clients)) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}

export const globalWindowsPttManager = new GlobalWindowsPttManager();
