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

export interface Win32ProcessCandidateRecord {
  processId: number;
  parentProcessId: number;
  name: string;
  commandLine: string;
  creationDate?: string;
}

export interface ProcessCleanupPlan {
  verifiedNodePids: number[];
  verifiedChildPids: number[];
  verifiedAncestralCmdPids: number[];
  verifiedStaleJarvisEdgePids: number[];
}

/**
 * V5-B4 (B4-DEF-02 + B4-RISK-03): Avalia de forma pura, determinística e fail-closed
 * uma tabela de processos Windows para selecionar APENAS processos pertencentes de forma
 * inequívoca à instância anterior do Jarvis na pasta `cwdPath` (protegendo o próprio launcher `selfPid`,
 * qualquer processo Node/CMD externo e qualquer Microsoft Edge pessoal do utilizador).
 */
export function evaluateJarvisProcessTreeCleanup(params: {
  cwdPath: string;
  savedPid: number | null;
  selfPid: number;
  selfAncestorPids?: number[];
  processes: Win32ProcessCandidateRecord[];
}): ProcessCleanupPlan {
  const normCwd = String(params.cwdPath || '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
  const protectedPids = new Set<number>([0, 4, params.selfPid]);
  for (const anc of params.selfAncestorPids || []) {
    if (Number.isInteger(anc) && anc > 0) protectedPids.add(anc);
  }

  if (!normCwd) {
    return {
      verifiedNodePids: [],
      verifiedChildPids: [],
      verifiedAncestralCmdPids: [],
      verifiedStaleJarvisEdgePids: [],
    };
  }

  const byPid = new Map<number, Win32ProcessCandidateRecord>();
  const childrenByParent = new Map<number, Win32ProcessCandidateRecord[]>();
  for (const p of params.processes || []) {
    if (!p || !Number.isInteger(p.processId) || p.processId <= 4) continue;
    byPid.set(p.processId, p);
    const list = childrenByParent.get(p.parentProcessId) || [];
    list.push(p);
    childrenByParent.set(p.parentProcessId, list);
  }

  // Descobre automaticamente todos os ancestrais do próprio processo que está a executar a limpeza (launcher)
  let walkSelf = params.selfPid;
  for (let depth = 0; depth < 12; depth++) {
    const rec = byPid.get(walkSelf);
    if (!rec || !rec.parentProcessId || rec.parentProcessId <= 4) break;
    protectedPids.add(rec.parentProcessId);
    walkSelf = rec.parentProcessId;
  }

  const isNodeOrTsxName = (name: string): boolean =>
    /^(node|node\.exe|tsx|tsx\.exe)$/i.test(String(name || '').trim());

  const isCmdName = (name: string): boolean =>
    /^(cmd|cmd\.exe)$/i.test(String(name || '').trim());

  const isPowerShellName = (name: string): boolean =>
    /^(powershell|powershell\.exe|pwsh|pwsh\.exe)$/i.test(
      String(name || '').trim()
    );

  const isEdgeName = (name: string): boolean =>
    /^(msedge|msedge\.exe)$/i.test(String(name || '').trim());

  const hasJarvisServerSignature = (cmdLine: string): boolean => {
    const lc = String(cmdLine || '').replace(/\//g, '\\').toLowerCase();
    if (!lc) return false;
    return lc.includes('server.ts') && lc.includes(normCwd);
  };

  // 1. Identifica processos Node/tsx que pertencem inequivocamente ao servidor Jarvis desta pasta
  const verifiedNodeSet = new Set<number>();

  // 1a. Valida o PID guardado em .jarvis-server.pid contra reutilização de PID:
  // exige nome node/tsx E CommandLine contendo server.ts + caminho da pasta (ou pai direto node/cmd já validado desta pasta)
  if (
    typeof params.savedPid === 'number' &&
    Number.isInteger(params.savedPid) &&
    params.savedPid > 4 &&
    !protectedPids.has(params.savedPid)
  ) {
    const savedRec = byPid.get(params.savedPid);
    if (
      savedRec &&
      isNodeOrTsxName(savedRec.name) &&
      hasJarvisServerSignature(savedRec.commandLine)
    ) {
      verifiedNodeSet.add(savedRec.processId);
    }
  }

  // 1b. Procura outros processos node/tsx na árvore com server.ts e caminho normCwd
  for (const p of params.processes || []) {
    if (!p || protectedPids.has(p.processId)) continue;
    if (isNodeOrTsxName(p.name) && hasJarvisServerSignature(p.commandLine)) {
      verifiedNodeSet.add(p.processId);
    }
  }

  // 1c. Inclui wrappers imediatos npm/tsx (node.exe) que são pais diretos de um nó Jarvis validado
  // desde que a sua CommandLine contenha npm/tsx/server.ts e não esteja protegida
  for (const nodePid of Array.from(verifiedNodeSet)) {
    let curr = byPid.get(nodePid);
    for (let d = 0; d < 5 && curr; d++) {
      const parent = byPid.get(curr.parentProcessId);
      if (!parent || protectedPids.has(parent.processId)) break;
      const pCmd = String(parent.commandLine || '')
        .replace(/\//g, '\\')
        .toLowerCase();
      if (
        isNodeOrTsxName(parent.name) &&
        (pCmd.includes('npm') ||
          pCmd.includes('tsx') ||
          pCmd.includes('server.ts')) &&
        (pCmd.includes(normCwd) ||
          pCmd.includes('run dev') ||
          pCmd.includes('server.ts'))
      ) {
        verifiedNodeSet.add(parent.processId);
        curr = parent;
      } else if (
        isCmdName(parent.name) &&
        (pCmd.includes('tsx') || pCmd.includes('npm run dev'))
      ) {
        curr = parent;
      } else {
        break;
      }
    }
  }

  // 2. Identifica filhos diretos (ex.: worker powershell.exe do Push-to-Talk com -EncodedCommand) dos processos Node do Jarvis
  // (inclui workers órfãos cujo pai era savedPid de .jarvis-server.pid que já terminou abruptamente e ainda não foi reutilizado)
  const verifiedChildSet = new Set<number>();
  const deadSavedPid =
    typeof params.savedPid === 'number' &&
    Number.isInteger(params.savedPid) &&
    params.savedPid > 4 &&
    !protectedPids.has(params.savedPid) &&
    !byPid.has(params.savedPid)
      ? params.savedPid
      : null;

  const candidateParentNodePids = new Set<number>(verifiedNodeSet);
  if (deadSavedPid !== null) {
    candidateParentNodePids.add(deadSavedPid);
  }

  for (const nodePid of Array.from(candidateParentNodePids)) {
    const kids = childrenByParent.get(nodePid) || [];
    for (const k of kids) {
      if (protectedPids.has(k.processId) || verifiedNodeSet.has(k.processId)) {
        continue;
      }
      const kCmd = String(k.commandLine || '').toLowerCase();
      if (
        isPowerShellName(k.name) &&
        kCmd.includes('-encodedcommand') &&
        kCmd.includes('-windowstyle')
      ) {
        verifiedChildSet.add(k.processId);
      }
    }
  }

  // 3. Identifica janelas cmd.exe ancestrais que pertencem exclusivamente ao launcher do servidor Jarvis ("npm run dev" / "tsx server.ts")
  // Nunca seleciona um cmd.exe genérico sem "npm run dev" ou "tsx ... server.ts" na CommandLine!
  const verifiedCmdSet = new Set<number>();
  for (const nodePid of Array.from(verifiedNodeSet)) {
    let curr = byPid.get(nodePid);
    for (let d = 0; d < 6 && curr; d++) {
      const parent = byPid.get(curr.parentProcessId);
      if (!parent || protectedPids.has(parent.processId)) break;
      const pCmd = String(parent.commandLine || '')
        .replace(/\//g, '\\')
        .toLowerCase();
      if (
        isCmdName(parent.name) &&
        (pCmd.includes('npm run dev') ||
          (pCmd.includes('tsx') && pCmd.includes('server.ts')))
      ) {
        verifiedCmdSet.add(parent.processId);
      }
      curr = parent;
    }
  }

  // 4. B4-RISK-03: Identifica processos raiz msedge.exe da instância antiga do perfil isolado JarvisStarkOS_App
  // Exige cumulativamente: nome msedge, CommandLine com '--user-data-dir=' + 'jarvisstarkos_app' E ('--app=' + '127.0.0.1:3000' ou '--type=' sub-processo desse perfil).
  // NUNCA seleciona msedge sem CommandLine ou sem JarvisStarkOS_App!
  const verifiedEdgeSet = new Set<number>();
  for (const p of params.processes || []) {
    if (!p || protectedPids.has(p.processId)) continue;
    if (!isEdgeName(p.name)) continue;
    const eCmd = String(p.commandLine || '')
      .replace(/\//g, '\\')
      .toLowerCase();
    if (!eCmd) continue;
    if (
      eCmd.includes('jarvisstarkos_app') &&
      eCmd.includes('--user-data-dir=') &&
      (eCmd.includes('127.0.0.1:3000') || !eCmd.includes('--type='))
    ) {
      verifiedEdgeSet.add(p.processId);
    }
  }

  return {
    verifiedNodePids: Array.from(verifiedNodeSet),
    verifiedChildPids: Array.from(verifiedChildSet),
    verifiedAncestralCmdPids: Array.from(verifiedCmdSet),
    verifiedStaleJarvisEdgePids: Array.from(verifiedEdgeSet),
  };
}

/**
 * V5-B4 (B4-RISK-01): Gera o script PowerShell do worker de Push-to-Talk com
 * verificação periódica da existência e identidade (ProcessName + StartTime.Ticks) do processo Node.js pai.
 * Protege contra sobrevivência órfã e contra reutilização de PID pelo sistema operativo.
 */
export function buildGlobalPttWorkerScript(
  vkCode: number,
  parentPid: number
): string {
  const safeVk = Math.max(1, Math.trunc(Number(vkCode) || 0x20));
  const safeParentPid = Math.max(0, Math.trunc(Number(parentPid) || 0));
  return `
$code = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisPttHook {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
$vk = ${safeVk}
$parentPid = ${safeParentPid}
$parentStartTicks = [int64]0
if ($parentPid -gt 4) {
  try {
    $initParent = Get-Process -Id $parentPid -ErrorAction Stop
    if ($initParent.ProcessName -notmatch '^(node|tsx)$') { exit 0 }
    try { $parentStartTicks = [int64]$initParent.StartTime.Ticks } catch { $parentStartTicks = [int64]0 }
  } catch {
    exit 0
  }
}
$wasDown = $false
$parentCheckTick = 0
while ($true) {
  $parentCheckTick++
  if ($parentPid -gt 4 -and $parentCheckTick -ge 40) {
    $parentCheckTick = 0
    try {
      $liveParent = Get-Process -Id $parentPid -ErrorAction Stop
      if ($liveParent.ProcessName -notmatch '^(node|tsx)$') { exit 0 }
      if ($parentStartTicks -gt 0) {
        $liveTicks = [int64]0
        try { $liveTicks = [int64]$liveParent.StartTime.Ticks } catch { $liveTicks = $parentStartTicks }
        if ($liveTicks -ne $parentStartTicks) { exit 0 }
      }
    } catch {
      exit 0
    }
  }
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

    // Script C# / PowerShell oculto que lê GetAsyncKeyState a cada 20ms, só escreve nas transições DOWN / UP
    // e auto-encerra em <1s se o processo Node.js pai desaparecer ou se o PID for reutilizado (V5-B4 / B4-RISK-01)
    const psScript = buildGlobalPttWorkerScript(vkCode, process.pid);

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
