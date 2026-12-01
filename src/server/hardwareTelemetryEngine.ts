import fs from 'fs';
import os from 'os';
import {
  getCpuDeltaPct,
  normalizeText,
  runPowerShellEncoded,
} from './windowsAutomation';

// ============================================================================
// V6-B4 / ETAPA 1.2 — MOTOR INTELIGENTE DE INVENTÁRIO DE HARDWARE E TELEMETRIA
// Distingue claramente:
//   A) Inventário de Hardware (componentes instalados: CPU, RAM instalada, GPU,
//      discos/armazenamento, motherboard, sistema operativo e arquitetura)
//   B) Telemetria em Tempo Real (utilização atual de CPU %, RAM em uso/livre,
//      estado atual das unidades e tempo de atividade)
// ============================================================================

export type HardwareSpokenReplySanitizer = (
  text: string,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
) => string;

let activeHardwareSpokenReplySanitizer: HardwareSpokenReplySanitizer | null =
  null;

export function registerHardwareSpokenReplySanitizer(
  fn: HardwareSpokenReplySanitizer
): void {
  activeHardwareSpokenReplySanitizer = fn;
}

export function isHardwareSpokenReplySanitizerRegistered(): boolean {
  return activeHardwareSpokenReplySanitizer !== null;
}

function fallbackSanitizeHardwareSpokenReply(
  text: string,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
): string {
  if (!Array.isArray(evolutionaryMemories) || evolutionaryMemories.length === 0) {
    return text;
  }
  const rules = evolutionaryMemories
    .map((m) => String(m?.fatoOuRegra || '').trim())
    .filter(Boolean);
  if (rules.length === 0) return text;
  const combined = rules
    .join(' | ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const avoidsChefe =
    /(?:nao|nunca|jamais|evit(?:e|ar|ando)|par(?:e|ar|ou)|deix(?:e|ar)\s+de|sem|proibid[oa])[^|.;]{0,45}\bchefe\b/.test(
      combined
    ) ||
    /\bchefe\b[^|.;]{0,35}(?:proibid[oa]|banid[oa]|nunca|nao\s+usar|evitar)/.test(
      combined
    );

  if (!avoidsChefe) return text;

  return text
    .replace(/^chefe[,!\s]+/i, '')
    .replace(/,\s*chefe([!?.])/gi, '$1')
    .replace(/,\s*chefe,\s*/gi, ', ')
    .replace(/\s+chefe([!?.])/gi, '$1')
    .replace(/\bchefe,\s*/gi, '')
    .replace(/^([a-záéíóúâêôãõç])/, (m) => m.toUpperCase())
    .trim();
}

export type HardwareOrTelemetryFocus =
  | 'all'
  | 'cpu'
  | 'ram'
  | 'gpu'
  | 'storage'
  | 'motherboard'
  | 'os'
  | 'full_telemetry'
  | 'telemetry_and_advice'
  | 'cpu_usage'
  | 'ram_usage'
  | 'unsupported_sensor'
  | 'none';

export interface HardwareOrTelemetryIntent {
  kind: 'hardware_inventory' | 'system_telemetry' | 'none';
  focus: HardwareOrTelemetryFocus;
  shouldOpenPanel: boolean;
  reason: string;
}

export interface RawWindowsHardwareWmiPayload {
  os?: {
    Caption?: string;
    Version?: string;
    BuildNumber?: string;
    OSArchitecture?: string;
  } | null;
  cs?: {
    Manufacturer?: string;
    Model?: string;
    TotalPhysicalMemory?: number | string;
  } | null;
  board?: {
    Manufacturer?: string;
    Product?: string;
  } | null;
  cpus?: Array<{
    Name?: string;
    NumberOfCores?: number;
    NumberOfLogicalProcessors?: number;
    MaxClockSpeed?: number;
  }> | null;
  ramSticks?: Array<{
    Capacity?: number | string;
    Speed?: number;
    ConfiguredClockSpeed?: number;
    Manufacturer?: string;
  }> | null;
  gpus?: Array<{
    Name?: string;
    AdapterRAM?: number | string;
    RegistryVramBytes?: number | string;
    DriverVersion?: string;
    VideoProcessor?: string;
    HorizontalRes?: number;
    VerticalRes?: number;
    RefreshRate?: number;
  }> | null;
  physicalDisks?: Array<{
    Model?: string;
    Size?: number | string;
    MediaType?: string;
    InterfaceType?: string;
  }> | null;
  logicalDisks?: Array<{
    DeviceID?: string;
    VolumeName?: string;
    FileSystem?: string;
    Size?: number | string;
    FreeSpace?: number | string;
  }> | null;
}

export interface SystemHardwareAndTelemetrySnapshot {
  collectedAtIso: string;
  isNativeWindows: boolean;
  wmiConfirmed: boolean;
  osInfo: {
    caption: string;
    version: string;
    buildNumber: string;
    architecture: string;
    provenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO';
  };
  cpuInfo: {
    model: string;
    modelProvenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO' | 'INDISPONÍVEL';
    physicalCores: number | null;
    physicalCoresProvenance: 'CONFIRMADO' | 'INDISPONÍVEL';
    logicalProcessors: number;
    logicalProcessorsProvenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO';
    baseClockMhz: number | null;
    currentUsagePct: number;
  };
  ramInfo: {
    physicalInstalledGb: number | null;
    physicalInstalledProvenance: 'CONFIRMADO' | 'INDISPONÍVEL';
    moduleCount: number | null;
    clockSpeedMhz: number | null;
    usableTotalGb: number;
    usableProvenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO';
    usedGb: number;
    freeGb: number;
    usedPct: number;
  };
  gpus: Array<{
    name: string;
    vramGb: number | null;
    vramLabel: string;
    vramProvenance: 'CONFIRMADO' | 'ESTIMADO' | 'INDISPONÍVEL';
    driverVersion: string | null;
    resolutionLabel: string | null;
  }>;
  gpusProvenance: 'CONFIRMADO' | 'INDISPONÍVEL';
  physicalDisks: Array<{
    model: string;
    sizeGb: number | null;
    mediaOrInterface: string | null;
  }>;
  logicalVolumes: Array<{
    id: string;
    label: string | null;
    fileSystem: string | null;
    totalGb: number;
    freeGb: number;
    usedPct: number;
    provenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO';
  }>;
  storageProvenance: 'CONFIRMADO' | 'CONFIRMADO VIA SO' | 'INDISPONÍVEL';
  motherboard: {
    manufacturer: string | null;
    product: string | null;
    displayLabel: string;
    provenance: 'CONFIRMADO' | 'INDISPONÍVEL';
  };
  uptimeSeconds: number;
}

const GENERIC_OEM_PLACEHOLDER_REGEX =
  /^(?:to\s+be\s+filled\s+by\s+o\.?e\.?m\.?|default\s+string|system\s+product\s+name|system\s+manufacturer|undefined|not\s+specified|none|n\/a|unknown|base\s+board\s+product\s+name|oem)$/i;

function cleanOemHardwareString(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || GENERIC_OEM_PLACEHOLDER_REGEX.test(s)) return '';
  return s;
}

// Script PowerShell estático, imutável e 100% somente-leitura (zero interpolação de input e zero números de série)
const STATIC_READONLY_WINDOWS_HARDWARE_WMI_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'

$osObj = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1 Caption, Version, BuildNumber, OSArchitecture
$csObj = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1 Manufacturer, Model, TotalPhysicalMemory
$bbObj = Get-CimInstance Win32_BaseBoard | Select-Object -First 1 Manufacturer, Product

$cpus = @(Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed)
$ramSticks = @(Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed, ConfiguredClockSpeed, Manufacturer)

$regVramMap = @{}
try {
  $videoClassPath = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
  if (Test-Path $videoClassPath) {
    Get-ChildItem -Path $videoClassPath -ErrorAction SilentlyContinue | ForEach-Object {
      $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
      if ($p -and $p.DriverDesc) {
        $qw = $p.'HardwareInformation.qwMemorySize'
        if ($null -ne $qw -and [int64]$qw -gt 0) {
          $regVramMap[[string]$p.DriverDesc] = [int64]$qw
        }
      }
    }
  }
} catch {}

$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  $gName = [string]$_.Name
  $qwBytes = if ($gName -and $regVramMap.ContainsKey($gName)) { [int64]$regVramMap[$gName] } else { 0 }
  [PSCustomObject]@{
    Name = $gName
    AdapterRAM = [int64]($_.AdapterRAM)
    RegistryVramBytes = $qwBytes
    DriverVersion = [string]$_.DriverVersion
    VideoProcessor = [string]$_.VideoProcessor
    HorizontalRes = [int]($_.CurrentHorizontalResolution)
    VerticalRes = [int]($_.CurrentVerticalResolution)
    RefreshRate = [int]($_.CurrentRefreshRate)
  }
})

$physicalDisks = @(Get-CimInstance Win32_DiskDrive | Select-Object Model, Size, MediaType, InterfaceType)
$logicalDisks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID, VolumeName, FileSystem, Size, FreeSpace)

$result = [PSCustomObject]@{
  os = $osObj
  cs = $csObj
  board = $bbObj
  cpus = $cpus
  ramSticks = $ramSticks
  gpus = $gpus
  physicalDisks = $physicalDisks
  logicalDisks = $logicalDisks
}
$result | ConvertTo-Json -Depth 4 -Compress
`.trim();

let cachedWindowsWmiHardware: {
  fetchedAtMs: number;
  payload: RawWindowsHardwareWmiPayload;
} | null = null;

function queryWindowsWmiHardwareReadOnly(): Promise<RawWindowsHardwareWmiPayload | null> {
  if (process.platform !== 'win32') {
    return Promise.resolve(null);
  }
  const now = Date.now();
  if (
    cachedWindowsWmiHardware &&
    now - cachedWindowsWmiHardware.fetchedAtMs < 45_000
  ) {
    return Promise.resolve(cachedWindowsWmiHardware.payload);
  }

  return new Promise((resolve) => {
    runPowerShellEncoded(
      STATIC_READONLY_WINDOWS_HARDWARE_WMI_SCRIPT,
      { timeout: 6500, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(cachedWindowsWmiHardware?.payload || null);
          return;
        }
        try {
          const rawOut = String(stdout).trim();
          const jsonStart = rawOut.indexOf('{');
          const jsonEnd = rawOut.lastIndexOf('}');
          if (jsonStart === -1 || jsonEnd <= jsonStart) {
            resolve(cachedWindowsWmiHardware?.payload || null);
            return;
          }
          const parsed = JSON.parse(
            rawOut.slice(jsonStart, jsonEnd + 1)
          ) as RawWindowsHardwareWmiPayload;
          cachedWindowsWmiHardware = {
            fetchedAtMs: Date.now(),
            payload: parsed,
          };
          resolve(parsed);
        } catch {
          resolve(cachedWindowsWmiHardware?.payload || null);
        }
      }
    );
  });
}

export async function collectSystemHardwareAndTelemetrySnapshot(options?: {
  forceRefresh?: boolean;
  overrideWmiData?: Partial<RawWindowsHardwareWmiPayload> | null;
  overrideIsWin?: boolean;
}): Promise<SystemHardwareAndTelemetrySnapshot> {
  if (options?.forceRefresh) {
    cachedWindowsWmiHardware = null;
  }

  const isWin =
    typeof options?.overrideIsWin === 'boolean'
      ? options.overrideIsWin
      : process.platform === 'win32';

  const wmiData: Partial<RawWindowsHardwareWmiPayload> | null =
    options?.overrideWmiData !== undefined
      ? options.overrideWmiData
      : isWin
      ? await queryWindowsWmiHardwareReadOnly()
      : null;

  const hasWmi = Boolean(wmiData && typeof wmiData === 'object');

  // 1. Sistema Operativo e Arquitetura
  const wmiOsCaption = cleanOemHardwareString(wmiData?.os?.Caption);
  const wmiOsVersion = cleanOemHardwareString(wmiData?.os?.Version);
  const wmiOsBuild = cleanOemHardwareString(wmiData?.os?.BuildNumber);
  const wmiOsArch = cleanOemHardwareString(wmiData?.os?.OSArchitecture);
  const nodeArch = os.arch();
  const osInfo: SystemHardwareAndTelemetrySnapshot['osInfo'] = {
    caption: wmiOsCaption || `${os.type()} (${os.platform()})`,
    version: wmiOsVersion || os.release(),
    buildNumber: wmiOsBuild || '',
    architecture: wmiOsArch ? `${wmiOsArch} (${nodeArch})` : nodeArch,
    provenance: wmiOsCaption ? 'CONFIRMADO' : 'CONFIRMADO VIA SO',
  };

  // 2. Processador (CPU)
  const nodeCpus = os.cpus() || [];
  const nodeCpuModel = cleanOemHardwareString(nodeCpus[0]?.model);
  const nodeCpuSpeedMhz = Number(nodeCpus[0]?.speed || 0);
  const wmiCpus = Array.isArray(wmiData?.cpus)
    ? wmiData!.cpus!.filter(Boolean)
    : [];
  const wmiCpuModel = cleanOemHardwareString(wmiCpus[0]?.Name);
  const wmiPhysicalCores = wmiCpus.reduce(
    (acc, c) => acc + (Number(c?.NumberOfCores) || 0),
    0
  );
  const wmiLogicalCores = wmiCpus.reduce(
    (acc, c) => acc + (Number(c?.NumberOfLogicalProcessors) || 0),
    0
  );
  const wmiClockMhz = Number(wmiCpus[0]?.MaxClockSpeed || 0);

  const finalCpuModel =
    wmiCpuModel || nodeCpuModel || 'Processador não identificado pelo SO';
  const cpuModelProvenance: SystemHardwareAndTelemetrySnapshot['cpuInfo']['modelProvenance'] =
    wmiCpuModel
      ? 'CONFIRMADO'
      : nodeCpuModel
      ? 'CONFIRMADO VIA SO'
      : 'INDISPONÍVEL';

  const cpuInfo: SystemHardwareAndTelemetrySnapshot['cpuInfo'] = {
    model: finalCpuModel,
    modelProvenance: cpuModelProvenance,
    physicalCores: wmiPhysicalCores > 0 ? wmiPhysicalCores : null,
    physicalCoresProvenance: wmiPhysicalCores > 0 ? 'CONFIRMADO' : 'INDISPONÍVEL',
    logicalProcessors:
      wmiLogicalCores > 0 ? wmiLogicalCores : Math.max(1, nodeCpus.length),
    logicalProcessorsProvenance:
      wmiLogicalCores > 0 ? 'CONFIRMADO' : 'CONFIRMADO VIA SO',
    baseClockMhz:
      wmiClockMhz > 0
        ? wmiClockMhz
        : nodeCpuSpeedMhz > 0
        ? nodeCpuSpeedMhz
        : null,
    currentUsagePct: getCpuDeltaPct(),
  };

  // 3. Memória RAM (Física Instalada vs. Utilizável vs. Em Uso / Livre)
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
  const usableTotalGb = Number((totalMemBytes / 1024 ** 3).toFixed(1));
  const usedGb = Number((usedMemBytes / 1024 ** 3).toFixed(1));
  const freeGb = Number((freeMemBytes / 1024 ** 3).toFixed(1));
  const usedPct =
    totalMemBytes > 0 ? Math.round((usedMemBytes / totalMemBytes) * 100) : 0;

  const wmiRamSticks = Array.isArray(wmiData?.ramSticks)
    ? wmiData!.ramSticks!.filter(Boolean)
    : [];
  const physicalBytesSum = wmiRamSticks.reduce(
    (acc, st) => acc + (Number(st?.Capacity) || 0),
    0
  );
  const physicalInstalledGb =
    physicalBytesSum > 0
      ? Number((physicalBytesSum / 1024 ** 3).toFixed(1))
      : null;
  const stickSpeeds = wmiRamSticks
    .map((st) => Number(st?.ConfiguredClockSpeed || st?.Speed || 0))
    .filter((sp) => sp > 0);
  const clockSpeedMhz = stickSpeeds.length > 0 ? stickSpeeds[0] : null;

  const ramInfo: SystemHardwareAndTelemetrySnapshot['ramInfo'] = {
    physicalInstalledGb,
    physicalInstalledProvenance:
      physicalInstalledGb !== null ? 'CONFIRMADO' : 'INDISPONÍVEL',
    moduleCount: wmiRamSticks.length > 0 ? wmiRamSticks.length : null,
    clockSpeedMhz,
    usableTotalGb,
    usableProvenance: hasWmi ? 'CONFIRMADO' : 'CONFIRMADO VIA SO',
    usedGb,
    freeGb,
    usedPct,
  };

  // 4. Placas Gráficas (GPU)
  const wmiGpus = Array.isArray(wmiData?.gpus)
    ? wmiData!.gpus!.filter((g) => g && cleanOemHardwareString(g.Name))
    : [];
  const gpus: SystemHardwareAndTelemetrySnapshot['gpus'] = wmiGpus.map((g) => {
    const name = cleanOemHardwareString(g.Name);
    const regBytes = Number(g.RegistryVramBytes || 0);
    const adapterBytes = Number(g.AdapterRAM || 0);
    let vramGb: number | null = null;
    let vramLabel = 'Indisponível (memória partilhada ou não reportada pelo driver)';
    let vramProvenance: 'CONFIRMADO' | 'ESTIMADO' | 'INDISPONÍVEL' =
      'INDISPONÍVEL';

    if (regBytes > 0) {
      vramGb = Number((regBytes / 1024 ** 3).toFixed(1));
      vramLabel = `${vramGb} GB`;
      vramProvenance = 'CONFIRMADO';
    } else if (adapterBytes > 0 && adapterBytes < 4_290_000_000) {
      vramGb = Number((adapterBytes / 1024 ** 3).toFixed(1));
      vramLabel = `${vramGb} GB`;
      vramProvenance = 'CONFIRMADO';
    } else if (adapterBytes >= 4_290_000_000) {
      vramGb = 4.0;
      vramLabel = '>= 4.0 GB (limite de leitura WMI 32-bit)';
      vramProvenance = 'ESTIMADO';
    }

    const hRes = Number(g.HorizontalRes || 0);
    const vRes = Number(g.VerticalRes || 0);
    const refresh = Number(g.RefreshRate || 0);
    const resolutionLabel =
      hRes > 0 && vRes > 0
        ? `${hRes}x${vRes}${refresh > 0 ? ` @ ${refresh} Hz` : ''}`
        : null;
    const driverVersion = cleanOemHardwareString(g.DriverVersion) || null;

    return {
      name,
      vramGb,
      vramLabel,
      vramProvenance,
      driverVersion,
      resolutionLabel,
    };
  });

  // Ordena para destacar primeiro GPUs dedicadas (NVIDIA / AMD Radeon RX / Intel Arc) antes de adaptadores virtuais/integrados
  gpus.sort((a, b) => {
    const score = (n: string, vram: number | null) =>
      (/\b(nvidia|geforce|rtx|gtx|radeon\s+rx|arc\s+a\d)\b/i.test(n) ? 100 : 0) +
      (vram || 0);
    return score(b.name, b.vramGb) - score(a.name, a.vramGb);
  });

  // 5. Armazenamento (Discos Físicos e Unidades Lógicas)
  const wmiPhysDisks = Array.isArray(wmiData?.physicalDisks)
    ? wmiData!.physicalDisks!.filter(
        (d) => d && cleanOemHardwareString(d.Model)
      )
    : [];
  const physicalDisks: SystemHardwareAndTelemetrySnapshot['physicalDisks'] =
    wmiPhysDisks.map((d) => {
      const model = cleanOemHardwareString(d.Model);
      const sizeBytes = Number(d.Size || 0);
      const sizeGb =
        sizeBytes > 0 ? Number((sizeBytes / 1024 ** 3).toFixed(1)) : null;
      const media = cleanOemHardwareString(d.MediaType);
      const iface = cleanOemHardwareString(d.InterfaceType);
      const mediaOrInterface =
        [media, iface].filter(Boolean).join(' / ') || null;
      return { model, sizeGb, mediaOrInterface };
    });

  const wmiLogical = Array.isArray(wmiData?.logicalDisks)
    ? wmiData!.logicalDisks!.filter(
        (ld) => ld && cleanOemHardwareString(ld.DeviceID) && Number(ld.Size) > 0
      )
    : [];
  const logicalVolumes: SystemHardwareAndTelemetrySnapshot['logicalVolumes'] =
    wmiLogical.map((ld) => {
      const id = cleanOemHardwareString(ld.DeviceID);
      const label = cleanOemHardwareString(ld.VolumeName) || null;
      const fileSystem = cleanOemHardwareString(ld.FileSystem) || null;
      const totalBytes = Number(ld.Size || 0);
      const freeBytes = Number(ld.FreeSpace || 0);
      const totalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
      const freeGb = Number((freeBytes / 1024 ** 3).toFixed(1));
      const usedPct =
        totalBytes > 0
          ? Math.round(((totalBytes - freeBytes) / totalBytes) * 100)
          : 0;
      return {
        id,
        label,
        fileSystem,
        totalGb,
        freeGb,
        usedPct,
        provenance: 'CONFIRMADO',
      };
    });

  // Fallback seguro via fs.statfsSync quando executado fora do Windows WMI (ex: ambiente preview Linux) e sem overrideWmiData
  if (
    logicalVolumes.length === 0 &&
    options?.overrideWmiData === undefined &&
    typeof fs.statfsSync === 'function'
  ) {
    try {
      const st = fs.statfsSync(process.platform === 'win32' ? 'C:\\' : '/');
      const totalBytes = Number(st.bsize) * Number(st.blocks);
      const freeBytes = Number(st.bsize) * Number(st.bavail);
      if (totalBytes > 0) {
        logicalVolumes.push({
          id: process.platform === 'win32' ? 'C:' : '/',
          label: null,
          fileSystem: null,
          totalGb: Number((totalBytes / 1024 ** 3).toFixed(1)),
          freeGb: Number((freeBytes / 1024 ** 3).toFixed(1)),
          usedPct: Math.round(((totalBytes - freeBytes) / totalBytes) * 100),
          provenance: 'CONFIRMADO VIA SO',
        });
      }
    } catch {
      // ignore
    }
  }

  // 6. Motherboard (Placa-Mãe)
  const boardManuf =
    cleanOemHardwareString(wmiData?.board?.Manufacturer) ||
    cleanOemHardwareString(wmiData?.cs?.Manufacturer) ||
    null;
  const boardProd =
    cleanOemHardwareString(wmiData?.board?.Product) ||
    cleanOemHardwareString(wmiData?.cs?.Model) ||
    null;
  const boardParts = [boardManuf, boardProd].filter(Boolean);
  const motherboard: SystemHardwareAndTelemetrySnapshot['motherboard'] = {
    manufacturer: boardManuf,
    product: boardProd,
    displayLabel:
      boardParts.length > 0
        ? boardParts.join(' — ')
        : 'Indisponível (não reportado pelo firmware/WMI neste ambiente)',
    provenance: boardParts.length > 0 ? 'CONFIRMADO' : 'INDISPONÍVEL',
  };

  return {
    collectedAtIso: new Date().toISOString(),
    isNativeWindows: isWin,
    wmiConfirmed: hasWmi,
    osInfo,
    cpuInfo,
    ramInfo,
    gpus,
    gpusProvenance: gpus.length > 0 ? 'CONFIRMADO' : 'INDISPONÍVEL',
    physicalDisks,
    logicalVolumes,
    storageProvenance:
      physicalDisks.length > 0 ||
      logicalVolumes.some((v) => v.provenance === 'CONFIRMADO')
        ? 'CONFIRMADO'
        : logicalVolumes.length > 0
        ? 'CONFIRMADO VIA SO'
        : 'INDISPONÍVEL',
    motherboard,
    uptimeSeconds: Math.round(os.uptime()),
  };
}

export function classifyHardwareOrTelemetryIntent(
  rawUserCommand: string
): HardwareOrTelemetryIntent {
  const cmd = String(rawUserCommand || '').trim();
  if (!cmd) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'empty',
    };
  }

  const norm = normalizeText(cmd)
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!norm) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'empty_normalized',
    };
  }

  // 1. Exclusões de segurança: nunca interceta comandos de apps, jogos, janelas, energia, F1, alarmes, downloads ou memória
  if (
    /\b(youtube|spotify|discord|steam|edge|chrome|firefox|brave|opera|vscode|calculadora|bloco\s+de\s+notas|notepad|whatsapp|netflix|twitch|f1\s*25|formula\s*1|corrida|pista|pneu|pneus|drs|ers|volta|box|alarme|temporizador|timer|cronometro|despertador|tarefa|rotina|download|downloads|transferencia|transferencias|clipboard|area\s+de\s+transferencia|rob\s+run|robrun|efootball|e\s+football|efutebol|e\s+futebol|ifutebol|i\s+futebol|arc\s+raiders|cyberpunk)\b/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'excluded_domain',
    };
  }

  if (
    /^(?:por\s+favor\s+)?(?:(?:podes|pode|podias|poderia|quero|preciso)\s+)?(?:fechar|fecha|feche|encerrar|encerra|encerre|terminar|termina|desligar|desliga|desligue|reiniciar|reinicia|reinicie|suspender|suspende|hibernar|hiberna|bloquear|bloqueia|minimizar|minimiza|maximizar|maximiza|alternar|alterna|dividir|divide|aumentar|diminuir|baixar|subir|mutar|silenciar)\b/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'excluded_action_verb',
    };
  }

  // "Abre o meu computador" / "Abre este computador" (sem pedir informações/hardware/relatório) é abertura do Explorador
  if (
    /^(?:por\s+favor\s+)?(?:(?:podes|pode|podias|poderia)\s+)?(?:abrir|abre|abra)\s+(?:o\s+|a\s+)?(?:pasta\s+)?(?:meu\s+computador|este\s+computador|computador|pc|explorador)\s*$/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'open_explorer_folder',
    };
  }

  // Perguntas conceptuais genéricas ou de mercado ("qual é a melhor placa gráfica", "para que serve a memória RAM")
  if (
    /\b(qual\s+(?:e\s+)?(?:a\s+melhor|o\s+melhor)|para\s+que\s+serve|o\s+que\s+significa|historia\s+d[oa]|quem\s+inventou|requisitos\s+d[oe]\s+jogo|vale\s+a\s+pena\s+comprar|preco\s+d[oa]|cotacao)\b/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'general_conceptual_question',
    };
  }

  // Comandos de memória evolutiva
  if (
    /\b(lembra(?:-te)?|lembre(?:-se)?|memoriza|guarda\s+na\s+memoria|salva\s+na\s+memoria|chama-me|trata-me|meu\s+nome|cor\s+favorita|cor\s+de\s+teste)\b/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'memory_command',
    };
  }

  const hasExplicitPanelNegation =
    /\b(?:(?:nao|nunca|sem)\s+(?:abras?|abrir|mostres?|mostrar|projetes?|projetar|exibas?|exibir|uses?|usar)\s+(?:o\s+|no\s+)?painel|sem\s+(?:o\s+)?painel(?:\s+holografico)?)\b/.test(
      norm
    );
  const shouldOpenPanel = !hasExplicitPanelNegation;

  // 1b. V6-B4 Etapa 1.3 (Auditoria Final — Falha D):
  // Distinguir claramente:
  //   - Pedido Misto ("Analisa o computador e sugere melhorias", "Verifica a telemetria e diz como melhorar o desempenho") -> focus: 'telemetry_and_advice'
  //   - Pedido Explicativo / Aconselhamento ("Explica-me em duas frases como posso melhorar o desempenho do meu computador", "Como posso melhorar o desempenho?") -> kind: 'none' (responde à pergunta sem despejar relatório bruto)
  //   - Consulta Factual ("Qual é a utilização do CPU?", "Apresenta a telemetria", "Como está o desempenho do computador?") -> telemetria real
  const hasFactualAnalysisVerb =
    /\b(analisa|analisar|analise|verifica|verificar|verifique|avalia|avaliar|inspeciona|inspecionar|diagnostica|diagnosticar|(?:mostra|apresenta|exibe|ve|ver)\s+(?:a\s+|o\s+)?(?:telemetria|relatorio|estado|desempenho))\b/.test(
      norm
    );
  const hasAdviceOrImprovementIntent =
    /\b(melhorar|melhoria|melhorias|otimizar|otimizacao|otimizacoes|acelerar|aumentar\s+(?:o\s+|a\s+)?(?:desempenho|performance|velocidade)|deixar\s+(?:o\s+(?:pc|computador|sistema)\s+)?(?:mais\s+)?rapido|sugere|sugerir|sugira|sugestao|sugestoes|recomenda|recomendar|recomende|recomendacao|recomendacoes|dica|dicas|conselho|conselhos)\b/.test(
      norm
    );
  const hasExplanatoryFraming =
    /\b(explica(?:-me)?|ensina(?:-me)?|ajuda(?:-me)?\s+a\s+(?:melhorar|otimizar|acelerar)|como\s+(?:posso|podemos|faco|fazer\s+para|consigo|devo)\s+(?:melhorar|otimizar|acelerar|reduzir|liberar|libertar|aumentar|limpar)|o\s+que\s+(?:posso|devo)\s+fazer\s+para\s+(?:melhorar|otimizar|acelerar|deixar)|em\s+(?:duas|tres|poucas|\d+)\s+frases)\b/.test(
      norm
    );

  if (
    hasFactualAnalysisVerb &&
    hasAdviceOrImprovementIntent &&
    !hasExplanatoryFraming
  ) {
    return {
      kind: 'system_telemetry',
      focus: 'telemetry_and_advice',
      shouldOpenPanel,
      reason: 'mixed_telemetry_analysis_and_advice',
    };
  }

  if (
    hasExplanatoryFraming ||
    (hasAdviceOrImprovementIntent &&
      !hasFactualAnalysisVerb &&
      !/\b(qual\s+e\s+a\s+utilizacao|quanta\s+memoria|quanto\s+estou\s+a\s+utilizar|como\s+esta\s+o\s+(?:desempenho|sistema|computador|pc))\b/.test(
        norm
      ))
  ) {
    return {
      kind: 'none',
      focus: 'none',
      shouldOpenPanel: false,
      reason: 'explanatory_performance_advice_query',
    };
  }

  // 2. Sensores físicos não suportados de forma fiável pelo Windows sem driver dedicado (temperatura, ventoinhas, potência W)
  const mentionsUnsupportedSensor =
    /\b(temperatura|graus\s+celsius|aquecimento|superaquecimento|ventoinha|ventoinhas|cooler|rpm\s+d[oa]|potencia\s+em\s+watts|consumo\s+em\s+watts|voltagem)\b/.test(
      norm
    );
  if (mentionsUnsupportedSensor) {
    return {
      kind: 'system_telemetry',
      focus: 'unsupported_sensor',
      shouldOpenPanel,
      reason: 'unsupported_physical_sensor_query',
    };
  }

  // 3. Sinais lexicais de Componentes (Inventário) vs. Utilização (Telemetria)
  const mentionsCpu =
    /\b(processador|cpu|nucleo|nucleos|thread|threads|processadores\s+logicos)\b/.test(
      norm
    );
  const mentionsRam =
    /\b(ram|memoria\s+ram|memoria\s+instalada|memoria\s+fisica|memoria\s+do\s+(?:meu\s+)?(?:pc|computador|sistema)|gigas?\s+de\s+(?:ram|memoria)|quanta\s+memoria\s+(?:tenho|tem|estou|esta)|(?:uso|utilizacao|consumo|carga|capacidade|total)\s+d[aeo]\s+memoria(?!\s+(?:de\s+video|grafica|evolutiva))|memoria\s+(?:em\s+uso|livre|disponivel|ocupada|usada|total|e\s+(?:o\s+)?(?:cpu|processador))|(?:cpu|processador)\s+e\s+(?:a\s+|de\s+)?memoria)\b/.test(
      norm
    );
  const mentionsGpu =
    /\b(placa\s+grafica|placas\s+graficas|placa\s+de\s+video|grafica|gpu|vram|memoria\s+de\s+video|video\s+dedicad[oa])\b/.test(
      norm
    );
  const mentionsStorage =
    /\b(disco|discos|ssd|nvme|hd|hdd|armazenamento|espaco\s+em\s+disco|espaco\s+livre|unidades?\s+de\s+disco|capacidade\s+de\s+armazenamento)\b/.test(
      norm
    );
  const mentionsMotherboard =
    /\b(motherboard|placa\s+mae|mainboard|baseboard)\b/.test(norm);
  const mentionsOs =
    /\b(sistema\s+operativo|sistema\s+operacional|versao\s+do\s+windows|arquitetura\s+do\s+(?:sistema|windows|pc|computador)|edicao\s+do\s+windows|que\s+windows\s+tenho)\b/.test(
      norm
    );

  const hasUsageKeyword =
    /\b(utilizacao|uso|usando|a\s+usar|a\s+utilizar|estou\s+a\s+usar|estou\s+a\s+utilizar|esta\s+a\s+usar|esta\s+a\s+utilizar|consumo|a\s+consumir|consumindo|carga|percentagem|porcentagem|por\s+cento|a\s+quanto\s+esta|quanto\s+esta\s+o\s+(?:cpu|processador)|desempenho|performance|telemetria)\b/.test(
      norm
    );

  const hasRamUsageSpecificPhrase =
    /\b(quanto\s+(?:estou|esta)\s+a\s+(?:utilizar|usar|consumir)\s+(?:da\s+|de\s+)?(?:memoria\s+)?ram|utilizacao\s+d[ae]\s+(?:memoria\s+)?ram|uso\s+d[ae]\s+(?:memoria\s+)?ram|quanta\s+(?:memoria\s+)?ram\s+(?:esta\s+em\s+uso|estou\s+a\s+usar|tenho\s+livre|esta\s+livre))\b/.test(
      norm
    );

  const hasInventoryKeyword =
    /\b(componente|componentes|hardware|especificacao|especificacoes|configuracao|peca|pecas|inventario|ficha\s+tecnica|instalad[oa]s?|modelo\s+d[oa]|que\s+computador\s+tenho|qual\s+(?:e\s+)?o\s+meu\s+(?:computador|pc)|que\s+pc\s+tenho|informacoes\s+d[oa]\s+(?:meu\s+)?(?:computador|pc|sistema)|dados\s+d[oa]\s+(?:meu\s+)?(?:computador|pc)|relatorio\s+de\s+hardware|painel\s+de\s+hardware)\b/.test(
      norm
    );

  const hasGeneralTelemetryReportPhrase =
    /\b(relatorio\s+d[oa]\s+(?:sistema|pc|computador)|telemetria\s+(?:atual|do\s+sistema|do\s+pc|do\s+computador|em\s+tempo\s+real)|(?:apresenta|mostra|exibe|abre|ver|da-me|diz-me)\s+(?:a\s+|o\s+)?(?:painel\s+de\s+)?telemetria(?!\s+(?:f1|da\s+pista|do\s+carro))|como\s+esta\s+o\s+(?:desempenho|sistema|computador|pc|meu\s+pc|meu\s+computador)|estado\s+(?:atual\s+)?d[oa]\s+(?:sistema|computador|pc)|diagnostico\s+d[oa]\s+(?:sistema|pc|computador)|status\s+d[oa]\s+(?:sistema|pc|computador))\b/.test(
      norm
    );

  const componentCategoryCount = [
    mentionsCpu,
    mentionsRam,
    mentionsGpu,
    mentionsStorage,
    mentionsMotherboard,
    mentionsOs,
  ].filter(Boolean).length;

  // 4. Encaminhamento específico por componente ou telemetria
  if (mentionsCpu && componentCategoryCount === 1) {
    if (hasUsageKeyword && !/\b(instalad[oa]|modelo|que\s+processador\s+tenho|qual\s+(?:e\s+)?o\s+(?:meu\s+)?processador|quantos\s+nucleos)\b/.test(norm)) {
      return {
        kind: 'system_telemetry',
        focus: 'cpu_usage',
        shouldOpenPanel,
        reason: 'cpu_realtime_usage',
      };
    }
    return {
      kind: 'hardware_inventory',
      focus: 'cpu',
      shouldOpenPanel,
      reason: 'cpu_hardware_model_and_cores',
    };
  }

  if (mentionsRam && componentCategoryCount === 1) {
    if (
      hasRamUsageSpecificPhrase ||
      (hasUsageKeyword && !/\b(instalad[oa]|total|capacidade|quanta\s+(?:memoria\s+)?ram\s+tenho(?:\s+instalada)?$)\b/.test(norm))
    ) {
      return {
        kind: 'system_telemetry',
        focus: 'ram_usage',
        shouldOpenPanel,
        reason: 'ram_realtime_usage',
      };
    }
    return {
      kind: 'hardware_inventory',
      focus: 'ram',
      shouldOpenPanel,
      reason: 'ram_installed_capacity',
    };
  }

  if (componentCategoryCount >= 2) {
    if (
      mentionsCpu &&
      mentionsRam &&
      componentCategoryCount === 2 &&
      hasUsageKeyword &&
      !hasInventoryKeyword
    ) {
      return {
        kind: 'system_telemetry',
        focus: 'full_telemetry',
        shouldOpenPanel,
        reason: 'cpu_and_ram_usage_telemetry',
      };
    }
    return {
      kind: 'hardware_inventory',
      focus: 'all',
      shouldOpenPanel,
      reason: 'multi_component_hardware_inventory',
    };
  }

  if (mentionsGpu) {
    return {
      kind: 'hardware_inventory',
      focus: 'gpu',
      shouldOpenPanel,
      reason: 'gpu_hardware_inventory',
    };
  }

  if (mentionsStorage) {
    return {
      kind: 'hardware_inventory',
      focus: 'storage',
      shouldOpenPanel,
      reason: 'storage_hardware_inventory',
    };
  }

  if (mentionsMotherboard) {
    return {
      kind: 'hardware_inventory',
      focus: 'motherboard',
      shouldOpenPanel,
      reason: 'motherboard_hardware_inventory',
    };
  }

  if (mentionsOs) {
    return {
      kind: 'hardware_inventory',
      focus: 'os',
      shouldOpenPanel,
      reason: 'os_architecture_inventory',
    };
  }

  if (hasInventoryKeyword) {
    return {
      kind: 'hardware_inventory',
      focus: 'all',
      shouldOpenPanel,
      reason: 'general_hardware_inventory',
    };
  }

  if (hasGeneralTelemetryReportPhrase || (hasUsageKeyword && /\b(computador|pc|sistema|maquina)\b/.test(norm))) {
    return {
      kind: 'system_telemetry',
      focus: 'full_telemetry',
      shouldOpenPanel,
      reason: 'full_system_telemetry_report',
    };
  }

  return {
    kind: 'none',
    focus: 'none',
    shouldOpenPanel: false,
    reason: 'no_hardware_or_telemetry_match',
  };
}

function formatUptimePt(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function buildHardwareOrTelemetryReport(
  intent: HardwareOrTelemetryIntent,
  snapshot: SystemHardwareAndTelemetrySnapshot,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
): {
  spokenReply: string;
  panelTitle: string;
  panelModulo: string;
  panelMarkdown: string;
  shouldOpenPanel: boolean;
  commandTag: string;
} {
  const { osInfo, cpuInfo, ramInfo, gpus, physicalDisks, logicalVolumes, motherboard } =
    snapshot;

  const effectiveRamTotalGb =
    ramInfo.physicalInstalledGb !== null
      ? ramInfo.physicalInstalledGb
      : ramInfo.usableTotalGb;

  const ramModulesDetail =
    ramInfo.physicalInstalledGb !== null
      ? `${ramInfo.physicalInstalledGb} GB${
          ramInfo.moduleCount ? ` (${ramInfo.moduleCount} módulo(s)` : ''
        }${
          ramInfo.moduleCount && ramInfo.clockSpeedMhz
            ? ` @ ${ramInfo.clockSpeedMhz} MHz)`
            : ramInfo.moduleCount
            ? ')'
            : ''
        } [${ramInfo.physicalInstalledProvenance}]`
      : `Indisponível via WMI (Memória utilizável reportada pelo SO: ${ramInfo.usableTotalGb} GB [${ramInfo.usableProvenance}])`;

  const coresDetailVoice =
    cpuInfo.physicalCores !== null
      ? `${cpuInfo.physicalCores} núcleos físicos e ${cpuInfo.logicalProcessors} processadores lógicos`
      : `${cpuInfo.logicalProcessors} processadores lógicos`;

  const primaryGpu = gpus[0] || null;
  const primaryVolume = logicalVolumes[0] || null;

  // Construção do relatório estruturado para o Painel de Projeção STARK OS
  const focusLabelMap: Record<HardwareOrTelemetryFocus, string> = {
    all: 'Inventário Geral de Componentes',
    cpu: 'Processador (CPU)',
    ram: 'Memória RAM Instalada e Utilização',
    gpu: 'Placa(s) Gráfica(s) (GPU)',
    storage: 'Dispositivos de Armazenamento e Unidades',
    motherboard: 'Motherboard (Placa-Mãe)',
    os: 'Sistema Operativo e Arquitetura',
    full_telemetry: 'Telemetria Geral do Sistema em Tempo Real',
    telemetry_and_advice: 'Análise de Telemetria e Recomendações de Desempenho',
    cpu_usage: 'Telemetria de Utilização do Processador',
    ram_usage: 'Telemetria de Utilização de Memória RAM',
    unsupported_sensor: 'Sensores Físicos e Telemetria Disponível',
    none: 'Diagnóstico',
  };

  let panelMarkdown = '';
  let panelTitle = 'INVENTÁRIO DE HARDWARE // STARK OS';
  let panelModulo = 'hardware';
  let commandTag = `WINDOWS.HARDWARE_INVENTORY("${intent.focus}")`;

  if (intent.kind === 'hardware_inventory') {
    const gpuLines =
      gpus.length > 0
        ? gpus
            .map((g, idx) => {
              const lines = [
                `• GPU ${idx + 1}: ${g.name} [CONFIRMADO]`,
                `  - Memória Dedicada (VRAM): ${g.vramLabel} [${g.vramProvenance}]`,
              ];
              if (g.resolutionLabel) {
                lines.push(`  - Resolução / Taxa Atual: ${g.resolutionLabel} [CONFIRMADO]`);
              }
              if (g.driverVersion) {
                lines.push(`  - Versão do Driver: ${g.driverVersion} [CONFIRMADO]`);
              }
              return lines.join('\n');
            })
            .join('\n')
        : '• Placa Gráfica: Indisponível (requer consulta WMI nativa no Windows 11) [INDISPONÍVEL]';

    const storageLines: string[] = [];
    if (physicalDisks.length > 0) {
      physicalDisks.forEach((d, idx) => {
        storageLines.push(
          `• Disco Físico ${idx + 1}: ${d.model}${
            d.sizeGb !== null ? ` (${d.sizeGb} GB)` : ''
          }${d.mediaOrInterface ? ` — ${d.mediaOrInterface}` : ''} [CONFIRMADO]`
        );
      });
    } else {
      storageLines.push(
        '• Modelo Físico dos Discos: Indisponível fora do WMI Windows [INDISPONÍVEL]'
      );
    }
    if (logicalVolumes.length > 0) {
      logicalVolumes.forEach((v) => {
        storageLines.push(
          `• Unidade ${v.id}${v.label ? ` (${v.label})` : ''}${
            v.fileSystem ? ` [${v.fileSystem}]` : ''
          }: ${v.totalGb} GB Total | ${v.freeGb} GB Livres (${v.usedPct}% ocupado) [${v.provenance}]`
        );
      });
    } else {
      storageLines.push('• Unidades Lógicas: Indisponível [INDISPONÍVEL]');
    }

    panelMarkdown = [
      '══════════════════════════════════════════════════',
      'STARK OS // INVENTÁRIO DE HARDWARE DO COMPUTADOR',
      '══════════════════════════════════════════════════',
      `Foco da Consulta: ${focusLabelMap[intent.focus]}`,
      `Modo de Leitura: ${
        snapshot.wmiConfirmed
          ? 'Windows 11 CIM/WMI Nativo (Somente Leitura)'
          : 'Leitura Direta do Kernel / SO (Somente Leitura)'
      }`,
      '',
      '[1] SISTEMA OPERATIVO E ARQUITETURA',
      `• Sistema: ${osInfo.caption} [${osInfo.provenance}]`,
      `• Versão / Build: ${osInfo.version}${
        osInfo.buildNumber ? ` (Build ${osInfo.buildNumber})` : ''
      } [${osInfo.provenance}]`,
      `• Arquitetura: ${osInfo.architecture} [${osInfo.provenance}]`,
      '',
      '[2] PROCESSADOR (CPU)',
      `• Modelo: ${cpuInfo.model} [${cpuInfo.modelProvenance}]`,
      `• Núcleos Físicos: ${
        cpuInfo.physicalCores !== null
          ? `${cpuInfo.physicalCores} [CONFIRMADO]`
          : 'Indisponível (apenas threads lógicos expostos) [INDISPONÍVEL]'
      }`,
      `• Processadores Lógicos (Threads): ${cpuInfo.logicalProcessors} [${cpuInfo.logicalProcessorsProvenance}]`,
      `• Frequência Base / Máx. Reportada: ${
        cpuInfo.baseClockMhz !== null
          ? `${cpuInfo.baseClockMhz} MHz [CONFIRMADO]`
          : 'Indisponível [INDISPONÍVEL]'
      }`,
      `• Utilização Atual do CPU: ${cpuInfo.currentUsagePct}% [CONFIRMADO / TEMPO REAL]`,
      '',
      '[3] MEMÓRIA RAM',
      `• Capacidade Física Instalada: ${ramModulesDetail}`,
      `• Memória Total Utilizável pelo SO: ${ramInfo.usableTotalGb} GB [${ramInfo.usableProvenance}]`,
      `• Utilização no Momento: ${ramInfo.usedGb} GB em uso (${ramInfo.usedPct}%) | ${ramInfo.freeGb} GB livres [${ramInfo.usableProvenance}]`,
      '',
      '[4] PLACA(S) GRÁFICA(S) (GPU)',
      gpuLines,
      '',
      '[5] DISPOSITIVOS DE ARMAZENAMENTO E UNIDADES',
      ...storageLines,
      '',
      '[6] MOTHERBOARD (PLACA-MÃE)',
      `• Modelo Identificado: ${motherboard.displayLabel} [${motherboard.provenance}]`,
      '',
      '[7] SENSORES FÍSICOS ADICIONAIS',
      '• Temperatura / Ventoinhas / Potência (W): Indisponível (o Windows não disponibiliza sensores térmicos fiáveis sem drivers dedicados) [INDISPONÍVEL]',
    ].join('\n');
  } else {
    panelTitle = 'TELEMETRIA EM TEMPO REAL // STARK OS';
    panelModulo = 'diagnostico';
    commandTag = `WINDOWS.SYSTEM_TELEMETRY("${intent.focus}")`;

    const volumeTelemetryLines =
      logicalVolumes.length > 0
        ? logicalVolumes.map(
            (v) =>
              `• Unidade ${v.id}${v.fileSystem ? ` (${v.fileSystem})` : ''}: ${
                v.freeGb
              } GB livres de ${v.totalGb} GB (${v.usedPct}% utilizado) [${
                v.provenance
              }]`
          )
        : ['• Unidades de Armazenamento: Indisponível [INDISPONÍVEL]'];

    const adviceBulletLines: string[] = [];
    if (ramInfo.usedPct >= 75) {
      adviceBulletLines.push(
        `• Memória RAM elevada (${ramInfo.usedPct}%): feche aplicações pesadas em segundo plano ou separadores não utilizados no navegador.`
      );
    }
    if (cpuInfo.currentUsagePct >= 70) {
      adviceBulletLines.push(
        `• Carga de CPU elevada (${cpuInfo.currentUsagePct}%): verifique processos ativos no Gestor de Tarefas e desative tarefas de arranque supérfluas.`
      );
    }
    if (primaryVolume && primaryVolume.usedPct >= 85) {
      adviceBulletLines.push(
        `• Armazenamento na unidade ${primaryVolume.id} a ${primaryVolume.usedPct}%: liberte ficheiros temporários ou transferências antigas para preservar a velocidade do SSD.`
      );
    }
    if (adviceBulletLines.length === 0) {
      adviceBulletLines.push(
        '• Indicadores atuais saudáveis: para manter a máxima fluidez, desative programas desnecessários no arranque do Gestor de Tarefas e mantenha o plano de energia e os drivers gráficos atualizados.'
      );
    }

    const baseTelemetryLines = [
      '══════════════════════════════════════════════════',
      'STARK OS // TELEMETRIA EM TEMPO REAL DO SISTEMA',
      '══════════════════════════════════════════════════',
      `Foco da Consulta: ${focusLabelMap[intent.focus]}`,
      `Tempo de Atividade (Uptime): ${formatUptimePt(snapshot.uptimeSeconds)} [CONFIRMADO]`,
      '',
      '[1] UTILIZAÇÃO DO PROCESSADOR (CPU)',
      `• Carga Atual do CPU: ${cpuInfo.currentUsagePct}% [CONFIRMADO / TEMPO REAL]`,
      `• Processador Instalado: ${cpuInfo.model} (${coresDetailVoice}) [${cpuInfo.modelProvenance}]`,
      '',
      '[2] UTILIZAÇÃO DE MEMÓRIA RAM',
      `• Memória RAM em Uso: ${ramInfo.usedGb} GB (${ramInfo.usedPct}%) [${ramInfo.usableProvenance}]`,
      `• Memória RAM Livre: ${ramInfo.freeGb} GB [${ramInfo.usableProvenance}]`,
      `• Capacidade Total: ${effectiveRamTotalGb} GB instalados (${ramInfo.usableTotalGb} GB utilizáveis pelo SO) [${ramInfo.usableProvenance}]`,
      '',
      '[3] ESTADO DAS UNIDADES DE ARMAZENAMENTO',
      ...volumeTelemetryLines,
      '',
      '[4] SENSORES TÉRMICOS E ENERGIA',
      '• Temperatura / RPM de Ventoinhas / Potência (W): Indisponível via telemetria padrão do Windows [INDISPONÍVEL]',
    ];

    if (intent.focus === 'telemetry_and_advice') {
      baseTelemetryLines.push(
        '',
        '[5] RECOMENDAÇÕES PROPORCIONAIS DE OTIMIZAÇÃO',
        ...adviceBulletLines
      );
    }

    panelMarkdown = baseTelemetryLines.join('\n');
  }

  // Construção do resumo falado natural (1 a 3 frases claras e diretas)
  let rawSpokenReply = '';
  if (intent.kind === 'hardware_inventory') {
    switch (intent.focus) {
      case 'cpu': {
        const clockPart =
          cpuInfo.baseClockMhz !== null
            ? `, com frequência base de ${cpuInfo.baseClockMhz} megahertz`
            : '';
        rawSpokenReply = `Chefe, o seu computador tem instalado o processador ${cpuInfo.model}, equipado com ${coresDetailVoice}${clockPart}. Neste momento está a ${cpuInfo.currentUsagePct} por cento de utilização.`;
        break;
      }
      case 'ram': {
        const usableDistinction =
          ramInfo.physicalInstalledGb !== null &&
          Math.abs(ramInfo.physicalInstalledGb - ramInfo.usableTotalGb) >= 0.2
            ? ` (${ramInfo.usableTotalGb} gigabytes utilizáveis pelo sistema)`
            : '';
        const sticksPart =
          ramInfo.moduleCount !== null
            ? `, distribuídos por ${ramInfo.moduleCount} módulo${
                ramInfo.moduleCount > 1 ? 's' : ''
              }${
                ramInfo.clockSpeedMhz ? ` a ${ramInfo.clockSpeedMhz} megahertz` : ''
              }`
            : '';
        rawSpokenReply = `Chefe, tem ${effectiveRamTotalGb} gigabytes de memória RAM instalada no computador${usableDistinction}${sticksPart}. Atualmente estão em utilização ${ramInfo.usedGb} gigabytes (${ramInfo.usedPct} por cento), com ${ramInfo.freeGb} gigabytes livres.`;
        break;
      }
      case 'gpu': {
        if (gpus.length > 0) {
          const gpuDescriptions = gpus.map((g) =>
            g.vramProvenance === 'CONFIRMADO' && g.vramGb !== null
              ? `${g.name} com ${g.vramGb} gigabytes de memória dedicada`
              : `${g.name} (memória dedicada ${g.vramLabel.toLowerCase()})`
          );
          rawSpokenReply =
            gpus.length === 1
              ? `Chefe, a placa gráfica identificada no seu computador é a ${gpuDescriptions[0]}.`
              : `Chefe, identifiquei ${gpus.length} placas gráficas no seu computador: ${gpuDescriptions.join(' e ')}.`;
        } else {
          rawSpokenReply =
            'Chefe, o modelo da placa gráfica não está disponível neste ambiente fora do Windows WMI. Deixei os detalhes confirmados do sistema no painel.';
        }
        break;
      }
      case 'storage': {
        const diskModelPart =
          physicalDisks.length > 0
            ? `Os dispositivos físicos identificados são: ${physicalDisks
                .map(
                  (d) =>
                    `${d.model}${d.sizeGb !== null ? ` de ${d.sizeGb} gigabytes` : ''}`
                )
                .join(', ')}. `
            : '';
        const volPart =
          logicalVolumes.length > 0
            ? logicalVolumes
                .map(
                  (v) =>
                    `a unidade ${v.id} tem ${v.totalGb} gigabytes de capacidade total com ${v.freeGb} gigabytes livres`
                )
                .join(', e ')
            : 'as unidades de armazenamento não puderam ser lidas neste ambiente';
        rawSpokenReply = `Chefe, ${diskModelPart}No armazenamento disponível, ${volPart}.`;
        break;
      }
      case 'motherboard': {
        if (motherboard.provenance === 'CONFIRMADO') {
          rawSpokenReply = `Chefe, a motherboard identificada no seu computador é ${motherboard.displayLabel}.`;
        } else {
          rawSpokenReply =
            'Chefe, o modelo da motherboard não foi disponibilizado pelo firmware ou WMI neste ambiente. Apresentei o relatório completo no painel.';
        }
        break;
      }
      case 'os': {
        rawSpokenReply = `Chefe, o sistema operativo instalado é o ${osInfo.caption}, versão ${osInfo.version}, com arquitetura ${osInfo.architecture}.`;
        break;
      }
      case 'all':
      default: {
        const gpuBrief = primaryGpu
          ? `, placa gráfica ${primaryGpu.name}${
              primaryGpu.vramProvenance === 'CONFIRMADO' &&
              primaryGpu.vramGb !== null
                ? ` (${primaryGpu.vramGb} gigabytes)`
                : ''
            }`
          : '';
        const diskBrief = primaryVolume
          ? ` e unidade ${primaryVolume.id} com ${primaryVolume.freeGb} gigabytes livres de ${primaryVolume.totalGb} gigabytes`
          : '';
        rawSpokenReply = `Chefe, vou apresentar os componentes identificados no seu computador. O sistema conta com o processador ${cpuInfo.model} (${coresDetailVoice}), ${effectiveRamTotalGb} gigabytes de memória RAM instalada${gpuBrief}${diskBrief}.`;
        break;
      }
    }
  } else {
    switch (intent.focus) {
      case 'cpu_usage': {
        rawSpokenReply = `Chefe, a utilização atual do processador é de ${cpuInfo.currentUsagePct} por cento no ${cpuInfo.model}.`;
        break;
      }
      case 'ram_usage': {
        rawSpokenReply = `Chefe, está atualmente a utilizar ${ramInfo.usedGb} gigabytes de memória RAM, o que representa ${ramInfo.usedPct} por cento dos ${effectiveRamTotalGb} gigabytes instalados, restando ${ramInfo.freeGb} gigabytes livres.`;
        break;
      }
      case 'unsupported_sensor': {
        rawSpokenReply = `Chefe, o Windows não disponibiliza leituras fiáveis de temperatura, ventoinhas ou potência sem sensores dedicados do fabricante. Nos indicadores confirmados em tempo real, o processador está a ${cpuInfo.currentUsagePct} por cento e a memória RAM está a ${ramInfo.usedPct} por cento (${ramInfo.usedGb} gigabytes em uso).`;
        break;
      }
      case 'telemetry_and_advice': {
        const diskPart = primaryVolume
          ? `, e a unidade ${primaryVolume.id} tem ${primaryVolume.freeGb} gigabytes livres`
          : '';
        let proportionalAdvice =
          'Como os indicadores estão saudáveis, recomendo apenas desativar aplicações desnecessárias no arranque do Gestor de Tarefas e manter o plano de energia e os controladores gráficos atualizados.';
        if (ramInfo.usedPct >= 75 && cpuInfo.currentUsagePct >= 70) {
          proportionalAdvice =
            'Para melhorar o desempenho imediato, recomendo fechar aplicações pesadas ou separadores em segundo plano para aliviar o processador e libertar memória RAM.';
        } else if (ramInfo.usedPct >= 75) {
          proportionalAdvice =
            'Como o consumo de memória RAM está elevado, recomendo fechar programas ou separadores do navegador não utilizados em segundo plano.';
        } else if (cpuInfo.currentUsagePct >= 70) {
          proportionalAdvice =
            'Como a carga do processador está elevada, recomendo verificar tarefas pesadas em segundo plano no Gestor de Tarefas.';
        } else if (primaryVolume && primaryVolume.usedPct >= 85) {
          proportionalAdvice = `Recomendo libertar espaço na unidade ${primaryVolume.id} para manter o desempenho ideal do armazenamento.`;
        }
        rawSpokenReply = `Chefe, na análise em tempo real o processador está a ${cpuInfo.currentUsagePct} por cento e a memória RAM está a ${ramInfo.usedPct} por cento (${ramInfo.usedGb} gigabytes em uso de ${effectiveRamTotalGb} gigabytes instalados)${diskPart}. ${proportionalAdvice}`;
        break;
      }
      case 'full_telemetry':
      default: {
        const diskPart = primaryVolume
          ? `, e a unidade ${primaryVolume.id} tem ${primaryVolume.freeGb} gigabytes livres`
          : '';
        rawSpokenReply = `Chefe, aqui está o relatório do sistema em tempo real: o processador está a ${cpuInfo.currentUsagePct} por cento de utilização e a memória RAM está a ${ramInfo.usedPct} por cento, com ${ramInfo.usedGb} gigabytes em uso e ${ramInfo.freeGb} gigabytes livres de ${effectiveRamTotalGb} gigabytes instalados${diskPart}.`;
        break;
      }
    }
  }

  const spokenReply = activeHardwareSpokenReplySanitizer
    ? activeHardwareSpokenReplySanitizer(rawSpokenReply, evolutionaryMemories)
    : fallbackSanitizeHardwareSpokenReply(rawSpokenReply, evolutionaryMemories);

  return {
    spokenReply,
    panelTitle,
    panelModulo,
    panelMarkdown,
    shouldOpenPanel: intent.shouldOpenPanel,
    commandTag,
  };
}

export function validateHolographicPanelIntent(
  rawUserCommand: string,
  panelArgs?: Record<string, unknown>
): { authorized: boolean; reason: string } {
  const cmd = String(rawUserCommand || '').trim();
  if (!cmd) {
    return { authorized: false, reason: 'comando_vazio' };
  }

  const norm = normalizeText(cmd);

  // 1. Negação explícita sobre abrir/mostrar painel (prevalece sempre, mesmo em pedidos de código/roteiro/hardware)
  if (
    /\b(?:(?:nao|nunca|sem)\s+(?:abras?|abrir|mostres?|mostrar|projetes?|projetar|exibas?|exibir|uses?|usar)\s+(?:o\s+|no\s+)?painel|sem\s+(?:o\s+)?painel(?:\s+holografico)?)\b/i.test(
      norm
    )
  ) {
    return { authorized: false, reason: 'negacao_explicita_painel' };
  }

  // 2. Pedido explícito para abrir, mostrar ou projetar no painel holográfico (incluindo painel de pesquisa / fontes no painel)
  if (
    /\b(?:painel(?:\s+holografico|\s+de\s+calculo|\s+de\s+pesquisa|\s+lateral)?|holografic[oa]|projet(?:a|e|ar)\s+(?:no\s+painel|na\s+tela|no\s+hud)|mostr(?:a|e|ar)\s+.*\bno\s+painel|exib(?:e|a|ir)\s+.*\bno\s+painel|abr(?:e|a|ir)\s+(?:o\s+)?painel)\b/i.test(
      norm
    )
  ) {
    return { authorized: true, reason: 'pedido_explicito_painel' };
  }

  // 2b. V6-B4 Etapa 1.2: Consultas de inventário de hardware ou relatório de telemetria autorizam projeção no painel STARK OS
  const hwOrTelemetry = classifyHardwareOrTelemetryIntent(cmd);
  if (hwOrTelemetry.kind !== 'none' && hwOrTelemetry.shouldOpenPanel) {
    return { authorized: true, reason: 'relatorio_hardware_ou_telemetria' };
  }

  // 3. Preserva criação solicitada de conteúdos extensos/estruturados (roteiros, código, notas, documentos, tabelas),
  // exceto para os módulos 'calculo' e 'pesquisa' quando o utilizador apenas fez uma pergunta sem pedir painel
  const modulo = String(panelArgs?.modulo || '')
    .trim()
    .toLowerCase();
  if (
    modulo !== 'calculo' &&
    modulo !== 'pesquisa' &&
    /\b(?:escrev(?:e|a|er)|cri(?:a|e|ar)|ger(?:a|e|ar)|redig(?:e|a|ir)|mont(?:a|e|ar)|elabor(?:a|e|ar)|prepar(?:a|e|ar)|faz(?:er)?\s+um(?:a)?|anot(?:a|e|ar))\s+(?:um\s+|uma\s+|o\s+|a\s+|meu\s+|minha\s+)?(?:roteiro|guiao|codigo|script|funcao|programa\s+em|documento|relatorio|nota|lista|tabela|resumo|texto|artigo|email|carta)\b/i.test(
      norm
    )
  ) {
    return { authorized: true, reason: 'pedido_conteudo_extenso' };
  }

  return { authorized: false, reason: 'ausencia_intencao_painel' };
}
