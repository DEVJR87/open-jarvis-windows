import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildF1TelemetryApiSnapshot,
  f1TelemetryState,
  isF1CombatAlertCategory,
} from './f1TelemetryEngine';
import {
  buildF1TrackMapSnapshot,
  F1TrackMapSource,
} from './f1TrackMapEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================================
// STARK F1 OVERLAY V1 — MOTOR NATIVO WIN32/WPF (FASE 2A + HOTFIX 01/03)
// - Janela nativa transparente, sem moldura, always-on-top, click-through
//   (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
// - Comunicação exclusivamente por pipe local stdin/stdout (zero portas extra)
// - Arranque via ficheiro estático auditável src/server/workers/f1OverlayWorker.ps1
//   com caminho absoluto validado (elimina spawn ENAMETOOLONG de -EncodedCommand)
// - Reutilização 100% READ-ONLY de f1TelemetryState (zero sockets UDP extra,
//   zero consumo de pendingVoiceAlerts)
// - Desativada por defeito (fail-closed) com disjuntor de falhas (circuit breaker)
// ============================================================================

export type F1OverlayMode = 'compact' | 'race' | 'engineer';
export type F1OverlayTheme = 'cyan' | 'gold' | 'crimson' | 'emerald';
export type F1OverlayLifecycleState =
  | 'STOPPED'
  | 'STARTING'
  | 'READY'
  | 'ACTIVE'
  | 'ERROR';

export interface F1OverlayConfig {
  enabled: boolean;
  mode: F1OverlayMode;
  theme: F1OverlayTheme;
  locked: boolean; // true = Click-Through (WS_EX_TRANSPARENT), false = Arrastável e Redimensionável
  opacity: number; // 0.35 .. 1.0
  scale: number; // 0.75 .. 1.50
  x: number; // -3840 .. 7680
  y: number; // -2160 .. 4320 (suporta múltiplos monitores com coordenadas negativas)
  customWidth?: number | null; // Largura livre escolhida por arrasto (null = usa referência do modo * scale)
  customHeight?: number | null; // Altura livre escolhida por arrasto (null = usa referência do modo * scale)
  autoHideWhenInactive: boolean;
  ecoMode: boolean;
}

export interface F1OverlayAppliedState {
  revision: number;
  mode: F1OverlayMode;
  locked: boolean;
  scale: number;
  width: number;
  height: number;
  x: number;
  y: number;
  opacity: number;
  theme: F1OverlayTheme;
  appliedAtMs: number;
}

export interface F1OverlayRadioStatus {
  text: string;
  category: string | null;
  atMs: number | null;
  active: boolean;
}

export interface F1OverlayStatus {
  supported: boolean;
  platform: string;
  running: boolean;
  ready: boolean;
  lifecycleState: F1OverlayLifecycleState;
  pid: number | null;
  config: F1OverlayConfig;
  requestedRevision: number;
  appliedRevision: number;
  appliedConfig: F1OverlayAppliedState | null;
  hasSessionCustomization: boolean;
  telemetryActive: boolean;
  consecutiveFailures: number;
  circuitTripped: boolean;
  lastError: string | null;
  lastUpdatedAtMs: number;
  lastRadio?: F1OverlayRadioStatus | null;
}

export interface F1OverlayTrackMapCar {
  i: number; // carIdx 0..23
  p: boolean; // isPlayer
  a: string; // abreviatura do piloto (máx. 3 chars)
  c: string; // cor #RRGGBB (liveryColours -> teamId -> fallback)
  pos: number; // posição na corrida (0 se indisponível)
  x: number; // worldPositionX arredondado a 1 casa decimal
  z: number; // worldPositionZ arredondado a 1 casa decimal
  pit: boolean; // em pit lane
  out: boolean; // DNF / DSQ / Retirado
}

export interface F1OverlayTrackMapMeta {
  available: boolean;
  fresh: boolean;
  source: F1TrackMapSource;
  closed: boolean;
  coveragePct: number;
  trackId: number | null;
  trackName: string;
  confirmedLaps: number;
  activeCars: number;
  observedBuckets: number;
  totalBuckets: number;
}

export interface F1OverlayTrackMapGeometryMessage {
  type: 'trackMapGeometry';
  available: boolean;
  fresh: boolean;
  sessionUID: string;
  trackId: number | null;
  trackName: string;
  trackLength: number | null;
  source: F1TrackMapSource;
  closed: boolean;
  coverage: number;
  observedBuckets: number;
  totalBuckets: number;
  confirmedLaps: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  startPoint: [number, number] | null;
  segments: Array<Array<[number, number]>>;
}

export interface F1OverlayTelemetryReadOnlySnapshot {
  type: 'telemetry';
  active: boolean;
  position: number;
  currentLap: number;
  totalLaps: number;
  speedKmh: number;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  gapToCarAheadSec: number;
  gapToCarBehindSec: number;
  paceDeltaAheadSec: number;
  paceDeltaBehindSec: number;
  visualTyreCompound: string;
  visualTyreLabelPt: string;
  tyresAgeLaps: number;
  tyresWear: { rl: number; rr: number; fl: number; fr: number };
  maxTyreWear: number;
  mostWornTyreLabelPt: string;
  tyresSurfaceTempC: { rl: number; rr: number; fl: number; fr: number };
  tyresInnerTempC: { rl: number; rr: number; fl: number; fr: number };
  engineTempC: number;
  fuelInTankKg: number;
  fuelRemainingLaps: number;
  fuelMix: number;
  ersBatteryPct: number;
  ersDeployMode: number;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  safetyCarStatus: number;
  weatherStatus: number;
  trackTempC: number;
  airTempC: number;
  penaltiesSec: number;
  cornerWarnings: number;
  lastRadioText: string;
  // Campos leves F1.4-C1 para atualização dos carros no Live Track Map (sem reenviar geometria)
  cars: F1OverlayTrackMapCar[];
  mapMeta: F1OverlayTrackMapMeta;
  // Campos aditivos F1.4-C2 STARK PIT WALL (100% read-only de buildF1TelemetryApiSnapshot)
  sessionType: number | null;
  sessionState: string;
  raceControlState: string;
  combatStrategyAuthorized: boolean;
  safetyCarDeltaSec: number | null;
  gapToCarAheadExactSec: number | null;
  gapToCarBehindExactSec: number | null;
  gapToRaceLeaderExactSec: number | null;
  isLastPosition: boolean;
  dataStale: boolean;
  fuelAvailable: boolean;
  ersAvailable: boolean;
  damageAvailable: boolean;
  tempsAvailable: boolean;
  tyresDamage: { rl: number; rr: number; fl: number; fr: number } | null;
  brakesDamage: { rl: number; rr: number; fl: number; fr: number } | null;
  brakesTempC: { rl: number; rr: number; fl: number; fr: number } | null;
  diffuserDamage: number | null;
  sidepodDamage: number | null;
  gearBoxDamage: number | null;
  engineDamage: number | null;
  drsFault: number | null;
  ersFault: number | null;
  engineBlown: number | null;
  engineSeized: number | null;
  lastRadioCategory: string | null;
  lastRadioValid: boolean;
}

const ALLOWED_MODES = new Set<F1OverlayMode>(['compact', 'race', 'engineer']);
const ALLOWED_THEMES = new Set<F1OverlayTheme>([
  'cyan',
  'gold',
  'crimson',
  'emerald',
]);

export const F1_OVERLAY_MODE_DIMENSIONS: Record<
  F1OverlayMode,
  { refWidth: number; refHeight: number; minWidth: number; minHeight: number }
> = {
  compact: { refWidth: 640, refHeight: 156, minWidth: 480, minHeight: 118 },
  race: { refWidth: 860, refHeight: 388, minWidth: 560, minHeight: 320 },
  engineer: { refWidth: 900, refHeight: 456, minWidth: 600, minHeight: 390 },
};

const DEFAULT_OVERLAY_CONFIG: F1OverlayConfig = {
  enabled: false, // OBRIGATÓRIO: Desativado por defeito (fail-closed)
  mode: 'race',
  theme: 'cyan',
  locked: true,
  opacity: 0.9,
  scale: 1.0,
  x: 40,
  y: 40,
  customWidth: null,
  customHeight: null,
  autoHideWhenInactive: false,
  ecoMode: true,
};

const MAX_CONSECUTIVE_FAILURES = 3;
const TELEMETRY_PUSH_INTERVAL_MS = 200; // 5 Hz (leve para CPU/GPU)
const TRACK_MAP_GEOMETRY_MIN_INTERVAL_MS = 600; // Máx ~1.6 Hz em construção; 0 Hz quando estático
const MAX_STDIN_LINE_BYTES = 262144; // 256 KB: suporta circuitos até 6000 buckets com margem folgada
const OVERLAY_MAX_CARS_2026 = 24;

const OVERLAY_TRACK_NAMES_PT: Record<number, string> = {
  0: 'Melbourne',
  1: 'Paul Ricard',
  2: 'Xangai',
  3: 'Sakhir (Bahrein)',
  4: 'Barcelona',
  5: 'Monaco',
  6: 'Montreal',
  7: 'Silverstone',
  8: 'Hockenheim',
  9: 'Hungaroring',
  10: 'Spa-Francorchamps',
  11: 'Monza',
  12: 'Singapura',
  13: 'Suzuka',
  14: 'Abu Dhabi',
  15: 'Austin (COTA)',
  16: 'Interlagos',
  17: 'Spielberg (Austria)',
  18: 'Sochi',
  19: 'Cidade do Mexico',
  20: 'Baku',
  21: 'Sakhir Curto',
  22: 'Silverstone Curto',
  23: 'Austin Curto',
  24: 'Suzuka Curto',
  25: 'Hanoi',
  26: 'Zandvoort',
  27: 'Imola',
  28: 'Portimao',
  29: 'Jeddah',
  30: 'Miami',
  31: 'Las Vegas',
  32: 'Losail (Catar)',
  39: 'Silverstone (Inverso)',
  40: 'Spielberg (Inverso)',
  41: 'Zandvoort (Inverso)',
};

const OVERLAY_TEAM_COLORS_HEX: Record<number, string> = {
  0: '#27F4D2',
  1: '#E8002D',
  2: '#3671C6',
  3: '#64C4FF',
  4: '#229971',
  5: '#FF87BC',
  6: '#6692FF',
  7: '#B6BABD',
  8: '#FF8000',
  9: '#52E252',
  41: '#CBD5E1',
  104: '#00F3FF',
  255: '#94A3B8',
};

function resolveOverlayTrackName(trackId: number | null | undefined): string {
  if (typeof trackId !== 'number' || !Number.isFinite(trackId) || trackId < 0) {
    return 'CIRCUITO INDISPONIVEL';
  }
  const id = Math.trunc(trackId);
  return OVERLAY_TRACK_NAMES_PT[id] || `Circuito #${id}`;
}

function overlayRgbToHex(r: number, g: number, b: number): string {
  const cr = Math.min(255, Math.max(0, Math.round(r)));
  const cg = Math.min(255, Math.max(0, Math.round(g)));
  const cb = Math.min(255, Math.max(0, Math.round(b)));
  return (
    '#' +
    cr.toString(16).padStart(2, '0').toUpperCase() +
    cg.toString(16).padStart(2, '0').toUpperCase() +
    cb.toString(16).padStart(2, '0').toUpperCase()
  );
}

function resolveOverlayCarColorHex(
  liveryColours: Array<{ r: number; g: number; b: number }> | null | undefined,
  teamId: number | null | undefined,
  isPlayer: boolean
): string {
  if (Array.isArray(liveryColours) && liveryColours.length > 0) {
    for (const col of liveryColours) {
      if (
        col &&
        Number.isFinite(col.r) &&
        Number.isFinite(col.g) &&
        Number.isFinite(col.b)
      ) {
        const lum = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
        if (lum >= 48) {
          return overlayRgbToHex(col.r, col.g, col.b);
        }
      }
    }
  }
  if (
    typeof teamId === 'number' &&
    Number.isFinite(teamId) &&
    OVERLAY_TEAM_COLORS_HEX[teamId]
  ) {
    return OVERLAY_TEAM_COLORS_HEX[teamId];
  }
  return isPlayer ? '#00F3FF' : '#94A3B8';
}

function sanitizeOverlayCarAbbr(
  abbr: string | null | undefined,
  name: string | null | undefined,
  carPos: number | null | undefined,
  carIdx: number,
  isPlayer: boolean
): string {
  const cleanAbbr = String(abbr || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 3);
  if (cleanAbbr.length >= 2) return cleanAbbr;

  const lastWord = String(name || '')
    .trim()
    .split(/\s+/)
    .pop();
  if (lastWord) {
    const derived = lastWord
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 3);
    if (derived.length >= 2) return derived;
  }

  if (isPlayer) return 'EU';
  if (typeof carPos === 'number' && carPos >= 1 && carPos <= 24) {
    return `P${carPos}`;
  }
  return `C${carIdx + 1}`;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function sanitizeF1OverlayConfigPatch(
  current: F1OverlayConfig,
  patch: Partial<Record<keyof F1OverlayConfig, unknown>> | null | undefined
): F1OverlayConfig {
  if (!patch || typeof patch !== 'object') {
    return { ...current };
  }

  const nextModeRaw =
    typeof patch.mode === 'string'
      ? (patch.mode.trim().toLowerCase() as F1OverlayMode)
      : current.mode;
  const nextMode = ALLOWED_MODES.has(nextModeRaw) ? nextModeRaw : current.mode;
  const modeDims = F1_OVERLAY_MODE_DIMENSIONS[nextMode];
  const nextThemeRaw =
    typeof patch.theme === 'string'
      ? (patch.theme.trim().toLowerCase() as F1OverlayTheme)
      : current.theme;

  const hasExplicitScale =
    patch.scale !== undefined &&
    patch.scale !== null &&
    Number.isFinite(Number(patch.scale));
  const hasExplicitCustomW = Object.prototype.hasOwnProperty.call(
    patch,
    'customWidth'
  );
  const hasExplicitCustomH = Object.prototype.hasOwnProperty.call(
    patch,
    'customHeight'
  );
  const modeChanged = nextMode !== current.mode;

  let nextCustomWidth: number | null =
    typeof current.customWidth === 'number' && Number.isFinite(current.customWidth)
      ? current.customWidth
      : null;
  let nextCustomHeight: number | null =
    typeof current.customHeight === 'number' && Number.isFinite(current.customHeight)
      ? current.customHeight
      : null;

  if (hasExplicitCustomW) {
    if (patch.customWidth === null || patch.customWidth === 0) {
      nextCustomWidth = null;
    } else {
      const parsedW = Number(patch.customWidth);
      if (Number.isFinite(parsedW) && parsedW > 0) {
        nextCustomWidth = Math.round(
          clampNumber(parsedW, modeDims.minWidth, 2560, modeDims.refWidth)
        );
      }
    }
  } else if (hasExplicitScale || modeChanged) {
    // Escala explícita ou troca de modo sem customWidth explícito limpa largura livre anterior
    // para que as proporções de referência do modo sejam respeitadas sem distorção.
    nextCustomWidth = null;
  }

  if (hasExplicitCustomH) {
    if (patch.customHeight === null || patch.customHeight === 0) {
      nextCustomHeight = null;
    } else {
      const parsedH = Number(patch.customHeight);
      if (Number.isFinite(parsedH) && parsedH > 0) {
        nextCustomHeight = Math.round(
          clampNumber(parsedH, modeDims.minHeight, 1440, modeDims.refHeight)
        );
      }
    }
  } else if (hasExplicitScale || modeChanged) {
    nextCustomHeight = null;
  }

  return {
    enabled:
      typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    mode: nextMode,
    theme: ALLOWED_THEMES.has(nextThemeRaw) ? nextThemeRaw : current.theme,
    locked:
      typeof patch.locked === 'boolean' ? patch.locked : current.locked,
    opacity: Number(
      clampNumber(patch.opacity, 0.35, 1.0, current.opacity).toFixed(2)
    ),
    scale: Number(
      clampNumber(patch.scale, 0.75, 1.5, current.scale).toFixed(2)
    ),
    x: Math.round(clampNumber(patch.x, -3840, 7680, current.x)),
    y: Math.round(clampNumber(patch.y, -2160, 4320, current.y)),
    customWidth: nextCustomWidth,
    customHeight: nextCustomHeight,
    autoHideWhenInactive:
      typeof patch.autoHideWhenInactive === 'boolean'
        ? patch.autoHideWhenInactive
        : current.autoHideWhenInactive,
    ecoMode:
      typeof patch.ecoMode === 'boolean' ? patch.ecoMode : current.ecoMode,
  };
}

/**
 * Constrói lista deduplicada dos até 24 carros ativos para o Live Track Map da Overlay WPF.
 * 100% SOMENTE-LEITURA — reutiliza `buildF1TelemetryApiSnapshot(nowMs)`.
 */
export function buildReadOnlyF1OverlayActiveCars(
  nowMs = Date.now()
): F1OverlayTrackMapCar[] {
  const isLive =
    f1TelemetryState.lastPacketAtMs > 0 &&
    nowMs - f1TelemetryState.lastPacketAtMs < 12000;
  if (!isLive) return [];

  const apiSnap = buildF1TelemetryApiSnapshot(nowMs, f1TelemetryState);
  const byCarIdx = new Map<number, F1OverlayTrackMapCar>();
  const resolvedPlayerIdx =
    apiSnap.playerMotion &&
    Number.isInteger(apiSnap.playerMotion.carIdx) &&
    apiSnap.playerMotion.carIdx >= 0 &&
    apiSnap.playerMotion.carIdx < OVERLAY_MAX_CARS_2026
      ? apiSnap.playerMotion.carIdx
      : typeof apiSnap.playerCarIndex === 'number' &&
        apiSnap.playerCarIndex >= 0 &&
        apiSnap.playerCarIndex < OVERLAY_MAX_CARS_2026
      ? apiSnap.playerCarIndex
      : null;

  for (const opp of apiSnap.opponents) {
    if (!opp || !Number.isInteger(opp.carIdx)) continue;
    if (opp.carIdx < 0 || opp.carIdx >= OVERLAY_MAX_CARS_2026) continue;
    if (opp.resultStatus === 0 || opp.resultStatus === 1) continue;

    const isPlayer =
      Boolean(opp.isPlayer) ||
      (resolvedPlayerIdx !== null && opp.carIdx === resolvedPlayerIdx);

    const isEmptySlot =
      !isPlayer &&
      (opp.teamId === 65535 || opp.teamId === null) &&
      (opp.raceNumber === 0 || opp.raceNumber === null) &&
      (opp.carPosition === null || opp.carPosition <= 0) &&
      (!opp.name || opp.name.trim().length === 0) &&
      (!opp.abbreviation || opp.abbreviation.trim().length === 0);
    if (isEmptySlot) continue;

    if (
      !opp.motionAvailable ||
      typeof opp.worldPositionX !== 'number' ||
      typeof opp.worldPositionZ !== 'number' ||
      !Number.isFinite(opp.worldPositionX) ||
      !Number.isFinite(opp.worldPositionZ)
    ) {
      continue;
    }

    const isOut =
      opp.resultStatus === 4 ||
      opp.resultStatus === 5 ||
      opp.resultStatus === 6 ||
      opp.resultStatus === 7;

    byCarIdx.set(opp.carIdx, {
      i: opp.carIdx,
      p: isPlayer,
      a: sanitizeOverlayCarAbbr(
        opp.abbreviation,
        opp.name,
        opp.carPosition,
        opp.carIdx,
        isPlayer
      ),
      c: resolveOverlayCarColorHex(opp.liveryColours, opp.teamId, isPlayer),
      pos: typeof opp.carPosition === 'number' && opp.carPosition > 0 ? opp.carPosition : 0,
      x: round1(opp.worldPositionX),
      z: round1(opp.worldPositionZ),
      pit: typeof opp.pitStatus === 'number' && opp.pitStatus !== 0,
      out: isOut,
    });
  }

  // Reconcilia playerMotion sem nunca duplicar o jogador
  if (
    apiSnap.playerMotion &&
    Number.isFinite(apiSnap.playerMotion.worldPositionX) &&
    Number.isFinite(apiSnap.playerMotion.worldPositionZ)
  ) {
    const pIdx =
      Number.isInteger(apiSnap.playerMotion.carIdx) &&
      apiSnap.playerMotion.carIdx >= 0 &&
      apiSnap.playerMotion.carIdx < OVERLAY_MAX_CARS_2026
        ? apiSnap.playerMotion.carIdx
        : resolvedPlayerIdx !== null
        ? resolvedPlayerIdx
        : 0;
    const existing = byCarIdx.get(pIdx);
    if (existing) {
      byCarIdx.set(pIdx, {
        ...existing,
        p: true,
        x: round1(apiSnap.playerMotion.worldPositionX),
        z: round1(apiSnap.playerMotion.worldPositionZ),
        pos: existing.pos > 0 ? existing.pos : apiSnap.position || 0,
        pit:
          existing.pit ||
          (typeof apiSnap.pitStatus === 'number' && apiSnap.pitStatus !== 0),
      });
    } else {
      for (const [k, rec] of byCarIdx.entries()) {
        if (rec.p && k !== pIdx) {
          byCarIdx.set(k, { ...rec, p: false });
        }
      }
      byCarIdx.set(pIdx, {
        i: pIdx,
        p: true,
        a: sanitizeOverlayCarAbbr(null, null, apiSnap.position, pIdx, true),
        c: '#00F3FF',
        pos: apiSnap.position || 0,
        x: round1(apiSnap.playerMotion.worldPositionX),
        z: round1(apiSnap.playerMotion.worldPositionZ),
        pit: typeof apiSnap.pitStatus === 'number' && apiSnap.pitStatus !== 0,
        out: false,
      });
    }
  }

  const cars = Array.from(byCarIdx.values());
  cars.sort((a, b) => {
    if (a.p !== b.p) return a.p ? 1 : -1;
    if (a.out !== b.out) return a.out ? -1 : 1;
    const pa = a.pos > 0 ? a.pos : 99;
    const pb = b.pos > 0 ? b.pos : 99;
    if (pa !== pb) return pb - pa;
    return a.i - b.i;
  });
  return cars.slice(0, OVERLAY_MAX_CARS_2026);
}

/**
 * Constrói mensagem dedicada de geometria do circuito (`type: 'trackMapGeometry'`)
 * em modo 100% SOMENTE-LEITURA para envio separado pelo pipe stdin apenas quando
 * a geometria realmente muda (evita reconstrução em ticks de velocidade/RPM).
 */
export function buildReadOnlyF1OverlayTrackMapGeometryMessage(
  nowMs = Date.now()
): F1OverlayTrackMapGeometryMessage {
  const snap = buildF1TrackMapSnapshot(nowMs, f1TelemetryState);
  const compactSegments: Array<Array<[number, number]>> = [];
  let startPoint: [number, number] | null = null;
  let bestStartDist = Infinity;

  for (const seg of snap.segments) {
    if (!Array.isArray(seg) || seg.length === 0) continue;
    const outSeg: Array<[number, number]> = [];
    for (const pt of seg) {
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) continue;
      const rx = round1(pt.x);
      const rz = round1(pt.z);
      outSeg.push([rx, rz]);
      if (
        Number.isFinite(pt.lapDistanceM) &&
        pt.lapDistanceM >= 0 &&
        pt.lapDistanceM <= 15 &&
        pt.lapDistanceM < bestStartDist
      ) {
        bestStartDist = pt.lapDistanceM;
        startPoint = [rx, rz];
      }
    }
    if (outSeg.length > 0) {
      compactSegments.push(outSeg);
    }
  }

  const effectiveTrackId = snap.trackId ?? f1TelemetryState.trackId ?? null;

  return {
    type: 'trackMapGeometry',
    available: Boolean(snap.available && compactSegments.length > 0),
    fresh: Boolean(snap.freshness.fresh),
    sessionUID: String(f1TelemetryState.sessionUID || ''),
    trackId: effectiveTrackId,
    trackName: resolveOverlayTrackName(effectiveTrackId),
    trackLength:
      typeof snap.trackLength === 'number' && Number.isFinite(snap.trackLength)
        ? Math.round(snap.trackLength)
        : null,
    source: snap.source,
    closed: Boolean(snap.closed),
    coverage: Number((snap.coverage || 0).toFixed(3)),
    observedBuckets: snap.observedBuckets,
    totalBuckets: snap.totalBuckets,
    confirmedLaps: snap.freshness.confirmedLaps,
    bounds: snap.bounds
      ? {
          minX: round2(snap.bounds.minX),
          maxX: round2(snap.bounds.maxX),
          minZ: round2(snap.bounds.minZ),
          maxZ: round2(snap.bounds.maxZ),
        }
      : null,
    startPoint,
    segments: compactSegments,
  };
}

export function computeOverlayTrackMapGeometrySignature(
  msg: F1OverlayTrackMapGeometryMessage
): { full: string; structural: string } {
  const bKey = msg.bounds
    ? `${msg.bounds.minX},${msg.bounds.maxX},${msg.bounds.minZ},${msg.bounds.maxZ}`
    : 'none';
  const structural = `${msg.sessionUID}|${msg.trackId ?? 'n'}|${msg.available ? 1 : 0}|${msg.fresh ? 1 : 0}|${msg.source}|${msg.closed ? 1 : 0}`;
  const full = `${structural}|${msg.observedBuckets}|${msg.totalBuckets}|${msg.confirmedLaps}|${msg.segments.length}|${bKey}`;
  return { full, structural };
}

const OVERLAY_COMBAT_TEXT_RE =
  /\b(?:prepara\s+o\s+ataque|ativa\s+(?:o\s+)?(?:modo\s+)?ultrapassagem|ultrapassagem\s+na\s+reta|podes\s+atacar|ataca\s+na\s+reta|atacar\s+o\s+p\d|drs\s+disponivel\s+para\s+atacar|janela\s+de\s+ultrapassagem)\b/i;

const OVERLAY_TERMINAL_TEXT_RE =
  /\b(?:bandeira\s+de\s+xadrez|corrida\s+terminada|sessao\s+terminada|fim\s+de\s+corrida|terminaste\s+em\s+p\d)\b/i;

/**
 * Resolve de forma 100% SOMENTE-LEITURA a última instrução válida do engenheiro
 * respeitando Race Control C1.4.1, expiração (60s) e proteção pós-Flashback.
 */
export function resolveReadOnlyValidOverlayRadio(
  nowMs = Date.now(),
  isLive = false,
  apiSnap?: ReturnType<typeof buildF1TelemetryApiSnapshot> | null
): F1OverlayRadioStatus | null {
  if (!isLive) return null;
  const rawText = String(f1TelemetryState.lastEnqueuedAlertText || '').trim();
  if (!rawText) return null;

  const atMs =
    typeof f1TelemetryState.lastEnqueuedAlertAtMs === 'number' &&
    f1TelemetryState.lastEnqueuedAlertAtMs > 0
      ? f1TelemetryState.lastEnqueuedAlertAtMs
      : null;
  if (atMs !== null && nowMs - atMs > 60000) {
    return null;
  }

  const category = f1TelemetryState.lastEnqueuedAlertCategory || null;
  const snap = apiSnap ?? buildF1TelemetryApiSnapshot(nowMs, f1TelemetryState);
  const norm = rawText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const isCombat =
    isF1CombatAlertCategory(category) || OVERLAY_COMBAT_TEXT_RE.test(norm);
  if (isCombat && !snap.combatStrategyAuthorized) {
    return null;
  }

  const isTerminalMsg =
    category === 'terminal_summary' ||
    OVERLAY_TERMINAL_TEXT_RE.test(norm);
  const isSessionTerminal =
    snap.raceControlState === 'SESSION_TERMINAL' ||
    snap.sessionState === 'PLAYER_FINISHED' ||
    snap.sessionState === 'SESSION_ENDED';
  if (isTerminalMsg && !isSessionTerminal) {
    return null;
  }

  return {
    text: rawText.slice(0, 160),
    category,
    atMs,
    active: atMs !== null ? nowMs - atMs <= 18000 : true,
  };
}

/**
 * Constrói um snapshot 100% SOMENTE-LEITURA de `f1TelemetryState`.
 * NUNCA altera `f1TelemetryState` e NUNCA consome (`shift()`) `pendingVoiceAlerts`.
 */
export function buildReadOnlyF1OverlayTelemetrySnapshot(
  nowMs = Date.now()
): F1OverlayTelemetryReadOnlySnapshot {
  const isLive =
    f1TelemetryState.lastPacketAtMs > 0 &&
    nowMs - f1TelemetryState.lastPacketAtMs < 12000;
  const apiSnap = isLive ? buildF1TelemetryApiSnapshot(nowMs, f1TelemetryState) : null;
  const cars = isLive ? buildReadOnlyF1OverlayActiveCars(nowMs) : [];
  const mapSnap = buildF1TrackMapSnapshot(nowMs, f1TelemetryState);
  const effectiveTrackId = mapSnap.trackId ?? f1TelemetryState.trackId ?? null;
  const validRadio = resolveReadOnlyValidOverlayRadio(nowMs, isLive, apiSnap);

  let maxActivePos = 0;
  if (apiSnap && Array.isArray(apiSnap.opponents)) {
    for (const opp of apiSnap.opponents) {
      if (!opp || opp.resultStatus === 0 || opp.resultStatus === 1) continue;
      if (
        opp.resultStatus === 4 ||
        opp.resultStatus === 5 ||
        opp.resultStatus === 6 ||
        opp.resultStatus === 7
      ) {
        continue;
      }
      if (typeof opp.carPosition === 'number' && opp.carPosition > maxActivePos) {
        maxActivePos = opp.carPosition;
      }
    }
  }
  const posNow = isLive ? f1TelemetryState.position : 0;
  const isLastPosition =
    isLive && posNow > 0 && maxActivePos > 0 && posNow >= maxActivePos;

  const dataStale = Boolean(
    isLive &&
      apiSnap?.freshness &&
      (apiSnap.freshness.lap.received ||
        apiSnap.freshness.carTelemetry.received ||
        apiSnap.freshness.carStatus.received ||
        apiSnap.freshness.session.received) &&
      !apiSnap.freshness.lap.fresh &&
      !apiSnap.freshness.carTelemetry.fresh &&
      !apiSnap.freshness.carStatus.fresh &&
      !apiSnap.freshness.session.fresh
  );

  return {
    type: 'telemetry',
    active: isLive,
    position: posNow,
    currentLap: isLive ? f1TelemetryState.currentLap : 0,
    totalLaps: isLive ? f1TelemetryState.totalLaps : 0,
    speedKmh: isLive ? f1TelemetryState.speedKmh : 0,
    gear: isLive ? f1TelemetryState.gear : 0,
    engineRpm: isLive ? f1TelemetryState.engineRpm : 0,
    drsActive: isLive ? Boolean(f1TelemetryState.drsActive) : false,
    drsAllowed: isLive ? Boolean(f1TelemetryState.drsAllowed) : false,
    gapToCarAheadSec: isLive ? f1TelemetryState.gapToCarAheadSec : 0,
    gapToCarBehindSec: isLive ? f1TelemetryState.gapToCarBehindSec : 0,
    paceDeltaAheadSec: isLive ? f1TelemetryState.paceDeltaAheadSec : 0,
    paceDeltaBehindSec: isLive ? f1TelemetryState.paceDeltaBehindSec : 0,
    visualTyreCompound: isLive ? f1TelemetryState.visualTyreCompound || '' : '',
    visualTyreLabelPt: isLive ? f1TelemetryState.visualTyreLabelPt || '' : '',
    tyresAgeLaps: isLive ? f1TelemetryState.tyresAgeLaps : 0,
    tyresWear: isLive
      ? {
          rl: f1TelemetryState.tyresWear.rl,
          rr: f1TelemetryState.tyresWear.rr,
          fl: f1TelemetryState.tyresWear.fl,
          fr: f1TelemetryState.tyresWear.fr,
        }
      : { rl: 0, rr: 0, fl: 0, fr: 0 },
    maxTyreWear: isLive ? f1TelemetryState.maxTyreWear : 0,
    mostWornTyreLabelPt: isLive
      ? f1TelemetryState.mostWornTyreLabelPt || ''
      : '',
    tyresSurfaceTempC: isLive
      ? {
          rl: f1TelemetryState.tyresSurfaceTempC.rl,
          rr: f1TelemetryState.tyresSurfaceTempC.rr,
          fl: f1TelemetryState.tyresSurfaceTempC.fl,
          fr: f1TelemetryState.tyresSurfaceTempC.fr,
        }
      : { rl: 0, rr: 0, fl: 0, fr: 0 },
    tyresInnerTempC: isLive
      ? {
          rl: f1TelemetryState.tyresInnerTempC.rl,
          rr: f1TelemetryState.tyresInnerTempC.rr,
          fl: f1TelemetryState.tyresInnerTempC.fl,
          fr: f1TelemetryState.tyresInnerTempC.fr,
        }
      : { rl: 0, rr: 0, fl: 0, fr: 0 },
    engineTempC: isLive ? f1TelemetryState.engineTempC : 0,
    fuelInTankKg: isLive ? f1TelemetryState.fuelInTankKg : 0,
    fuelRemainingLaps: isLive ? f1TelemetryState.fuelRemainingLaps : 0,
    fuelMix: isLive ? f1TelemetryState.fuelMix : 0,
    ersBatteryPct: isLive ? f1TelemetryState.ersBatteryPct : 0,
    ersDeployMode: isLive ? f1TelemetryState.ersDeployMode : 0,
    frontLeftWingDamage: isLive ? f1TelemetryState.frontLeftWingDamage : 0,
    frontRightWingDamage: isLive ? f1TelemetryState.frontRightWingDamage : 0,
    rearWingDamage: isLive ? f1TelemetryState.rearWingDamage : 0,
    floorDamage: isLive ? f1TelemetryState.floorDamage : 0,
    safetyCarStatus: isLive ? f1TelemetryState.safetyCarStatus : 0,
    weatherStatus: isLive ? f1TelemetryState.weatherStatus : 0,
    trackTempC: isLive ? f1TelemetryState.trackTempC : 0,
    airTempC: isLive ? f1TelemetryState.airTempC : 0,
    penaltiesSec: isLive ? f1TelemetryState.penaltiesSec : 0,
    cornerWarnings: isLive ? f1TelemetryState.cornerWarnings : 0,
    lastRadioText: validRadio ? validRadio.text : '',
    cars,
    mapMeta: {
      available: Boolean(mapSnap.available),
      fresh: Boolean(mapSnap.freshness.fresh),
      source: mapSnap.source,
      closed: Boolean(mapSnap.closed),
      coveragePct: Math.min(100, Math.max(0, Math.round((mapSnap.coverage || 0) * 100))),
      trackId: effectiveTrackId,
      trackName: resolveOverlayTrackName(effectiveTrackId),
      confirmedLaps: mapSnap.freshness.confirmedLaps,
      activeCars: cars.length,
      observedBuckets: mapSnap.observedBuckets,
      totalBuckets: mapSnap.totalBuckets,
    },
    // Campos aditivos F1.4-C2 STARK PIT WALL
    sessionType: apiSnap ? apiSnap.sessionType : null,
    sessionState: apiSnap ? apiSnap.sessionState : 'IDLE',
    raceControlState: apiSnap ? apiSnap.raceControlState : 'SESSION_INACTIVE',
    combatStrategyAuthorized: Boolean(apiSnap?.combatStrategyAuthorized),
    safetyCarDeltaSec: apiSnap ? apiSnap.safetyCarDeltaSec : null,
    gapToCarAheadExactSec: apiSnap ? apiSnap.gapToCarAheadSec : null,
    gapToCarBehindExactSec: apiSnap ? apiSnap.gapToCarBehindSec : null,
    gapToRaceLeaderExactSec: apiSnap ? apiSnap.gapToRaceLeaderSec : null,
    isLastPosition,
    dataStale,
    fuelAvailable: Boolean(apiSnap?.fuel.available),
    ersAvailable: Boolean(apiSnap?.ers.available),
    damageAvailable: Boolean(apiSnap?.damage.available),
    tempsAvailable: Boolean(apiSnap?.temperatures.available),
    tyresDamage: apiSnap?.damage.tyres ? { ...apiSnap.damage.tyres } : null,
    brakesDamage: apiSnap?.damage.brakes ? { ...apiSnap.damage.brakes } : null,
    brakesTempC: apiSnap?.temperatures.brakesC
      ? { ...apiSnap.temperatures.brakesC }
      : null,
    diffuserDamage: apiSnap?.damage.diffuser ?? null,
    sidepodDamage: apiSnap?.damage.sidepod ?? null,
    gearBoxDamage: apiSnap?.damage.gearBox ?? null,
    engineDamage: apiSnap?.damage.engine ?? null,
    drsFault: apiSnap?.faults.drsFault ?? null,
    ersFault: apiSnap?.faults.ersFault ?? null,
    engineBlown: apiSnap?.faults.engineBlown ?? null,
    engineSeized: apiSnap?.faults.engineSeized ?? null,
    lastRadioCategory: validRadio ? validRadio.category : null,
    lastRadioValid: Boolean(validRadio),
  };
}

/**
 * Sanitiza mensagens de erro ou stderr do processo filho antes de expor em `lastError`.
 * Remove quebras de linha, caminhos longos de sistema, comandos PowerShell/Base64 e qualquer padrão de token/segredo.
 */
export function sanitizeOverlayDiagnosticMessage(rawMsg: string): string {
  const clean = String(rawMsg || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/-EncodedCommand\s+[A-Za-z0-9+/=]+/gi, '-EncodedCommand [REDACTED]')
    .replace(
      /\b(?:token|cookie|secret|key|authorization|bearer|api[_-]?key)\s*[:=]\s*\S+/gi,
      '[REDACTED]'
    )
    .replace(/[A-Za-z0-9+/=]{64,}/g, '[BASE64_REDACTED]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean.slice(0, 220);
}

/**
 * Gera o script PowerShell / WPF / Win32 estático e auditável para o processo filho da Overlay.
 * NENHUM dado do frontend é interpolado neste script; apenas o PID inteiro do processo Node.js pai
 * é injetado para o watchdog anti-órfão. Toda a configuração e telemetria entra via JSON em stdin.
 */
export function buildF1OverlayWorkerScript(parentPid: number): string {
  const safeParentPid = Math.max(0, Math.trunc(Number(parentPid) || 0));
  try {
    const scriptPath = resolveF1OverlayWorkerScriptPath();
    return fs
      .readFileSync(scriptPath, 'utf8')
      .replace(
        '$parentPid = [int][Math]::Max(0, $ParentPid)',
        `$parentPid = ${safeParentPid}`
      )
      .trim();
  } catch {
    // Fallback inline de segurança
  }
  return `
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = [System.Text.Encoding]::UTF8
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

try {
  Add-Type -AssemblyName PresentationFramework
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName WindowsBase
  Add-Type -AssemblyName System.Xaml
  try { Add-Type -AssemblyName System.Web.Extensions } catch {}
} catch {
  $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
  [Console]::Out.WriteLine("ERR:WPF_ASSEMBLY_LOAD_FAILED:$msg")
  [Console]::Out.Flush()
  exit 11
}

$win32Code = @"
using System;
using System.Runtime.InteropServices;

public static class StarkF1OverlayWin32 {
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_TRANSPARENT = 0x00000020;
  public const int WS_EX_TOOLWINDOW = 0x00000080;
  public const int WS_EX_TOPMOST = 0x00000008;
  public const int WS_EX_LAYERED = 0x00080000;
  public const int WS_EX_NOACTIVATE = 0x08000000;

  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  public const uint SWP_NOSIZE = 0x0001;
  public const uint SWP_NOMOVE = 0x0002;
  public const uint SWP_NOACTIVATE = 0x0010;
  public const uint SWP_FRAMECHANGED = 0x0020;

  [DllImport("user32.dll", EntryPoint = "GetWindowLong", SetLastError = true)]
  private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
  private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLong", SetLastError = true)]
  private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);

  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
  private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  public static int GetExStyle(IntPtr hwnd) {
    if (IntPtr.Size == 8) {
      return (int)GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64();
    }
    return GetWindowLong32(hwnd, GWL_EXSTYLE);
  }

  public static void SetExStyle(IntPtr hwnd, int exStyle) {
    if (IntPtr.Size == 8) {
      SetWindowLongPtr64(hwnd, GWL_EXSTYLE, new IntPtr(exStyle));
    } else {
      SetWindowLong32(hwnd, GWL_EXSTYLE, exStyle);
    }
  }

  public static void ApplyOverlayStyle(IntPtr hwnd, bool clickThrough) {
    if (hwnd == IntPtr.Zero) return;
    int exStyle = GetExStyle(hwnd);
    exStyle |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE;
    if (clickThrough) {
      exStyle |= WS_EX_TRANSPARENT;
    } else {
      exStyle &= ~WS_EX_TRANSPARENT;
    }
    SetExStyle(hwnd, exStyle);
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
}
"@

try {
  Add-Type -TypeDefinition $win32Code -ErrorAction Stop
} catch {
  $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
  [Console]::Out.WriteLine("ERR:WIN32_CSHARP_COMPILE_FAILED:$msg")
  [Console]::Out.Flush()
  exit 12
}

$parentPid = ${safeParentPid}
$parentStartTicks = [int64]0
if ($parentPid -gt 4) {
  try {
    $initParent = Get-Process -Id $parentPid -ErrorAction Stop
    if ($initParent.ProcessName -notmatch '^(node|tsx)$') {
      [Console]::Out.WriteLine("ERR:PARENT_PROCESS_MISMATCH:$($initParent.ProcessName)")
      [Console]::Out.Flush()
      exit 13
    }
    try { $parentStartTicks = [int64]$initParent.StartTime.Ticks } catch { $parentStartTicks = [int64]0 }
  } catch {
    [Console]::Out.WriteLine("ERR:PARENT_PID_NOT_FOUND:$parentPid")
    [Console]::Out.Flush()
    exit 14
  }
}

$xamlStr = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="STARK OS // F1 RACE ENGINEER OVERLAY"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ShowActivated="False"
        SizeToContent="WidthAndHeight"
        ResizeMode="NoResize"
        Left="40"
        Top="40">
  <Border x:Name="RootBorder"
          CornerRadius="10"
          BorderThickness="1.5"
          Background="#E6030B17"
          BorderBrush="#8800F3FF"
          Padding="10,8">
    <Border.LayoutTransform>
      <ScaleTransform x:Name="RootScale" ScaleX="1.0" ScaleY="1.0" />
    </Border.LayoutTransform>
    <StackPanel x:Name="MainStack" Width="510">
      <!-- LINHA 1: CABECALHO + MODO COMPACTO -->
      <Grid Margin="0,0,0,4">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="Auto" />
          <ColumnDefinition Width="*" />
          <ColumnDefinition Width="Auto" />
        </Grid.ColumnDefinitions>
        <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
          <Ellipse x:Name="UdpLed" Width="8" Height="8" Fill="#FF9900" Margin="0,0,6,0" VerticalAlignment="Center" />
          <TextBlock x:Name="TitleText" Text="STARK F1 // UDP 20777" FontFamily="Consolas" FontSize="10" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
          <Border x:Name="PosLapBadge" CornerRadius="4" Background="#020712" BorderBrush="#4400F3FF" BorderThickness="1" Padding="6,2" Margin="8,0,0,0">
            <TextBlock x:Name="PosLapText" Text="P-- · VOLTA --" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" />
          </Border>
          <TextBlock x:Name="GapText" Text="GAP --" FontFamily="Consolas" FontSize="10" FontWeight="Bold" Foreground="#00F3FF" Margin="8,0,0,0" VerticalAlignment="Center" />
        </StackPanel>
        <StackPanel Orientation="Horizontal" Grid.Column="2" VerticalAlignment="Center">
          <Border x:Name="DrsBadge" CornerRadius="4" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="6,2" Margin="0,0,6,0">
            <TextBlock x:Name="DrsText" Text="DRS --" FontFamily="Consolas" FontSize="10" FontWeight="Bold" Foreground="#88A5F3FC" />
          </Border>
          <Border x:Name="LockBadge" CornerRadius="4" Background="#1A00F3FF" BorderBrush="#5500F3FF" BorderThickness="1" Padding="6,2">
            <TextBlock x:Name="LockText" Text="FIXA" FontFamily="Consolas" FontSize="9" FontWeight="Bold" Foreground="#00F3FF" />
          </Border>
        </StackPanel>
      </Grid>

      <!-- LINHA 2: VELOCIDADE, MUDANCA, RPM, COMPOSTO & RESUMO COMPACTO -->
      <Border CornerRadius="6" Background="#020712" BorderBrush="#2800F3FF" BorderThickness="1" Padding="8,4" Margin="0,0,0,4">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*" />
            <ColumnDefinition Width="Auto" />
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="SpeedGearRpmText" Grid.Column="0" Text="-- KM/H · M- · ---- RPM" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" VerticalAlignment="Center" />
          <TextBlock x:Name="CompoundCompactText" Grid.Column="1" Text="COMPOSTO -- | MAX --% | ERS --%" FontFamily="Consolas" FontSize="10" FontWeight="Bold" Foreground="#FF9900" VerticalAlignment="Center" />
        </Grid>
      </Border>

      <!-- LINHA 3: PAINEL RACE (4 PNEUS + COMBUSTIVEL + ERS & DANO) -->
      <Grid x:Name="RacePanel" Visibility="Visible" Margin="0,2,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="2*" />
          <ColumnDefinition Width="1*" />
          <ColumnDefinition Width="1*" />
        </Grid.ColumnDefinitions>

        <!-- 4 Pneus -->
        <UniformGrid Grid.Column="0" Columns="4" Rows="1" Margin="0,0,4,0">
          <Border x:Name="TyreFlBox" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="4,3" Margin="0,0,2,0">
            <StackPanel>
              <TextBlock x:Name="TyreFlHead" Text="FL --°C" FontFamily="Consolas" FontSize="8.5" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreFlWear" Text="--%" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreFrBox" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="4,3" Margin="1,0,1,0">
            <StackPanel>
              <TextBlock x:Name="TyreFrHead" Text="FR --°C" FontFamily="Consolas" FontSize="8.5" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreFrWear" Text="--%" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreRlBox" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="4,3" Margin="1,0,1,0">
            <StackPanel>
              <TextBlock x:Name="TyreRlHead" Text="RL --°C" FontFamily="Consolas" FontSize="8.5" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreRlWear" Text="--%" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreRrBox" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="4,3" Margin="2,0,0,0">
            <StackPanel>
              <TextBlock x:Name="TyreRrHead" Text="RR --°C" FontFamily="Consolas" FontSize="8.5" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreRrWear" Text="--%" FontFamily="Consolas" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" />
            </StackPanel>
          </Border>
        </UniformGrid>

        <!-- Combustivel -->
        <Border x:Name="FuelBox" Grid.Column="1" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="6,3" Margin="2,0,2,0">
          <StackPanel>
            <TextBlock x:Name="FuelHeadText" Text="COMB: -- kg" FontFamily="Consolas" FontSize="8.5" Foreground="#A5F3FC" />
            <TextBlock x:Name="FuelLapsText" Text="-- VOLTAS" FontFamily="Consolas" FontSize="10.5" FontWeight="Bold" Foreground="#F0FDFF" />
          </StackPanel>
        </Border>

        <!-- ERS & Dano -->
        <Border x:Name="ErsBox" Grid.Column="2" CornerRadius="5" Background="#020712" BorderBrush="#3300F3FF" BorderThickness="1" Padding="6,3" Margin="2,0,0,0">
          <StackPanel>
            <TextBlock x:Name="ErsHeadText" Text="ERS (--): --%" FontFamily="Consolas" FontSize="8.5" FontWeight="Bold" Foreground="#FF9900" />
            <TextBlock x:Name="AeroText" Text="SEM SINAL UDP" FontFamily="Consolas" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
          </StackPanel>
        </Border>
      </Grid>

      <!-- LINHA 4: PAINEL ENGINEER (DETALHE DE TEMPERATURAS, PISTA, RITMO & RADIO) -->
      <Border x:Name="EngineerPanel" Visibility="Collapsed" CornerRadius="6" Background="#020712" BorderBrush="#2800F3FF" BorderThickness="1" Padding="8,5" Margin="0,5,0,0">
        <StackPanel>
          <TextBlock x:Name="EngTempsText" Text="SUP PNEUS: FL --°C | FR --°C | RL --°C | RR --°C  ·  MOTOR: --°C" FontFamily="Consolas" FontSize="9.5" Foreground="#A5F3FC" Margin="0,0,0,2" />
          <TextBlock x:Name="EngTrackText" Text="PISTA: --°C · AR: --°C · CLIMA: -- · PENAL: 0s · AVISOS: 0" FontFamily="Consolas" FontSize="9.5" Foreground="#F0FDFF" Margin="0,0,0,2" />
          <TextBlock x:Name="EngRadioText" Text="RÁDIO: Aguardando pacotes UDP do F1 25 na porta 20777..." FontFamily="Consolas" FontSize="9.5" FontWeight="Bold" Foreground="#FF9900" TextTrimming="CharacterEllipsis" />
        </StackPanel>
      </Border>
    </StackPanel>
  </Border>
</Window>
"@

try {
  $reader = New-Object System.Xml.XmlNodeReader ([xml]$xamlStr)
  $window = [System.Windows.Markup.XamlReader]::Load($reader)
} catch {
  $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
  [Console]::Out.WriteLine("ERR:XAML_LOAD_FAILED:$msg")
  [Console]::Out.Flush()
  exit 15
}

$rootBorder = $window.FindName("RootBorder")
$rootScale = $window.FindName("RootScale")
$udpLed = $window.FindName("UdpLed")
$titleText = $window.FindName("TitleText")
$posLapText = $window.FindName("PosLapText")
$gapText = $window.FindName("GapText")
$drsBadge = $window.FindName("DrsBadge")
$drsText = $window.FindName("DrsText")
$lockBadge = $window.FindName("LockBadge")
$lockText = $window.FindName("LockText")
$speedGearRpmText = $window.FindName("SpeedGearRpmText")
$compoundCompactText = $window.FindName("CompoundCompactText")
$racePanel = $window.FindName("RacePanel")
$tyreFlHead = $window.FindName("TyreFlHead")
$tyreFlWear = $window.FindName("TyreFlWear")
$tyreFrHead = $window.FindName("TyreFrHead")
$tyreFrWear = $window.FindName("TyreFrWear")
$tyreRlHead = $window.FindName("TyreRlHead")
$tyreRlWear = $window.FindName("TyreRlWear")
$tyreRrHead = $window.FindName("TyreRrHead")
$tyreRrWear = $window.FindName("TyreRrWear")
$fuelHeadText = $window.FindName("FuelHeadText")
$fuelLapsText = $window.FindName("FuelLapsText")
$ersHeadText = $window.FindName("ErsHeadText")
$aeroText = $window.FindName("AeroText")
$engineerPanel = $window.FindName("EngineerPanel")
$engTempsText = $window.FindName("EngTempsText")
$engTrackText = $window.FindName("EngTrackText")
$engRadioText = $window.FindName("EngRadioText")

$brushConv = New-Object System.Windows.Media.BrushConverter
function ToBrush([string]$hex) {
  return [System.Windows.Media.Brush]$brushConv.ConvertFromString($hex)
}

$script:isLocked = $true
$script:autoHide = $false
$script:telemetryActive = $false
$script:hwnd = [IntPtr]::Zero

# Permite arrastar a janela quando estiver no modo MOVER ($script:isLocked -eq $false)
$window.Add_MouseLeftButtonDown({
  if (-not $script:isLocked) {
    try {
      $window.DragMove()
      $nx = [int][Math]::Round($window.Left)
      $ny = [int][Math]::Round($window.Top)
      [Console]::Out.WriteLine("POS:$nx,$ny")
      [Console]::Out.Flush()
    } catch {}
  }
})

$window.Add_SourceInitialized({
  try {
    $interop = New-Object System.Windows.Interop.WindowInteropHelper($window)
    $script:hwnd = $interop.Handle
    [StarkF1OverlayWin32]::ApplyOverlayStyle($script:hwnd, $script:isLocked)
    [Console]::Out.WriteLine("READY")
    [Console]::Out.Flush()
  } catch {
    $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
    [Console]::Out.WriteLine("ERR:SOURCE_INIT_FAILED:$msg")
    [Console]::Out.Flush()
  }
})

# Fila concorrente e leitor assíncrono no stream standard input capturado na thread principal
# (HOTFIX 01: NUNCA envia CMD:EXIT falso caso ReadLine devolva $null ou lance exceção no runspace secundário)
$inQueue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$stdinStreamReader = $null
try {
  $rawStdinStream = [Console]::OpenStandardInput()
  if ($null -ne $rawStdinStream) {
    $stdinStreamReader = New-Object System.IO.StreamReader($rawStdinStream, [System.Text.Encoding]::UTF8)
  }
} catch {}

$stdinRunspace = [runspacefactory]::CreateRunspace()
$stdinRunspace.Open()
$stdinRunspace.SessionStateProxy.SetVariable('inQueue', $inQueue)
$stdinRunspace.SessionStateProxy.SetVariable('stdinStreamReader', $stdinStreamReader)
$psReader = [powershell]::Create()
$psReader.Runspace = $stdinRunspace
[void]$psReader.AddScript({
  try {
    $reader = $stdinStreamReader
    if ($null -eq $reader) {
      $reader = [Console]::In
    }
    while ($true) {
      $line = $reader.ReadLine()
      if ($null -eq $line) {
        Start-Sleep -Milliseconds 120
        continue
      }
      if ($line.Length -gt 0 -and $line.Length -le 4096) {
        $inQueue.Enqueue($line)
        if ($line -eq "CMD:EXIT") {
          break
        }
      }
    }
  } catch {
    # Nunca envia CMD:EXIT falso em caso de erro de stream; o watchdog do processo pai garante o fecho seguro
  }
})
$asyncHandle = $psReader.BeginInvoke()

$jsonSerializer = $null
try {
  $jsonSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
} catch {}

function ApplyTheme([string]$themeName, [double]$opacityVal) {
  $alphaInt = [int][Math]::Min(255, [Math]::Max(90, [Math]::Round($opacityVal * 255)))
  $alphaHex = $alphaInt.ToString("X2")
  $primaryHex = "#00F3FF"
  $accentHex = "#FF9900"
  $bgBaseHex = "030B17"
  $borderHex = "#7700F3FF"

  if ($themeName -eq "gold") {
    $primaryHex = "#FBBF24"
    $accentHex = "#00E5FF"
    $bgBaseHex = "110B04"
    $borderHex = "#88FBBF24"
  } elseif ($themeName -eq "crimson") {
    $primaryHex = "#F87171"
    $accentHex = "#FBBF24"
    $bgBaseHex = "130407"
    $borderHex = "#88F87171"
  } elseif ($themeName -eq "emerald") {
    $primaryHex = "#34D399"
    $accentHex = "#38BDF8"
    $bgBaseHex = "03120D"
    $borderHex = "#8834D399"
  }

  $rootBorder.Background = ToBrush("#$alphaHex$bgBaseHex")
  $rootBorder.BorderBrush = ToBrush($borderHex)
  $titleText.Foreground = ToBrush($primaryHex)
  $gapText.Foreground = ToBrush($primaryHex)
  $compoundCompactText.Foreground = ToBrush($accentHex)
  $ersHeadText.Foreground = ToBrush($accentHex)
  $engRadioText.Foreground = ToBrush($accentHex)
}

function WearColorHex([int]$wear) {
  if ($wear -ge 70) { return "#F87171" }
  if ($wear -ge 50) { return "#FBBF24" }
  return "#F0FDFF"
}

$script:parentTick = 0
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(80)
$timer.Add_Tick({
  $script:parentTick++
  if ($parentPid -gt 4 -and $script:parentTick -ge 15) {
    $script:parentTick = 0
    try {
      $liveParent = Get-Process -Id $parentPid -ErrorAction Stop
      if ($liveParent.ProcessName -notmatch '^(node|tsx)$') {
        $window.Close()
        return
      }
      if ($parentStartTicks -gt 0) {
        $liveTicks = [int64]0
        try { $liveTicks = [int64]$liveParent.StartTime.Ticks } catch { $liveTicks = $parentStartTicks }
        if ($liveTicks -ne $parentStartTicks) {
          $window.Close()
          return
        }
      }
    } catch {
      $window.Close()
      return
    }
  }

  $rawLine = $null
  while ($inQueue.TryDequeue([ref]$rawLine)) {
    if ($rawLine -eq "CMD:EXIT") {
      $window.Close()
      return
    }
    try {
      $msg = $null
      if ($null -ne $jsonSerializer) {
        $msg = $jsonSerializer.DeserializeObject($rawLine)
      } else {
        $psObj = $rawLine | ConvertFrom-Json
        $msg = @{}
        foreach ($prop in $psObj.PSObject.Properties) {
          $msg[$prop.Name] = $prop.Value
        }
      }
      if ($null -eq $msg) { continue }
      $msgType = [string]$msg["type"]

      if ($msgType -eq "config") {
        $mode = [string]$msg["mode"]
        $theme = [string]$msg["theme"]
        $locked = [bool]$msg["locked"]
        $opacity = [double]$msg["opacity"]
        $scale = [double]$msg["scale"]
        $nx = [double]$msg["x"]
        $ny = [double]$msg["y"]
        $script:autoHide = [bool]$msg["autoHideWhenInactive"]

        $rootScale.ScaleX = $scale
        $rootScale.ScaleY = $scale
        $window.Left = $nx
        $window.Top = $ny

        ApplyTheme $theme $opacity

        if ($mode -eq "compact") {
          $racePanel.Visibility = [System.Windows.Visibility]::Collapsed
          $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
        } elseif ($mode -eq "engineer") {
          $racePanel.Visibility = [System.Windows.Visibility]::Visible
          $engineerPanel.Visibility = [System.Windows.Visibility]::Visible
        } else {
          $racePanel.Visibility = [System.Windows.Visibility]::Visible
          $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
        }

        if ($script:isLocked -ne $locked) {
          $script:isLocked = $locked
          if ($script:hwnd -ne [IntPtr]::Zero) {
            [StarkF1OverlayWin32]::ApplyOverlayStyle($script:hwnd, $script:isLocked)
          }
        }

        if ($script:isLocked) {
          $lockText.Text = "CLICK-THROUGH"
          $lockText.Foreground = ToBrush("#34D399")
        } else {
          $lockText.Text = "MOVER (ARRASTE)"
          $lockText.Foreground = ToBrush("#FF9900")
        }

        if ($script:autoHide -and (-not $script:telemetryActive) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }
      } elseif ($msgType -eq "telemetry") {
        $active = [bool]$msg["active"]
        $script:telemetryActive = $active

        if ($script:autoHide -and (-not $active) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }

        if (-not $active) {
          $udpLed.Fill = ToBrush("#FF9900")
          $posLapText.Text = "P-- · VOLTA --"
          $gapText.Text = "GAP --"
          $drsText.Text = "DRS --"
          $drsText.Foreground = ToBrush("#88A5F3FC")
          $speedGearRpmText.Text = "-- KM/H · M- · ---- RPM"
          $compoundCompactText.Text = "COMPOSTO -- | MAX --% | ERS --%"
          $tyreFlHead.Text = "FL --°C"; $tyreFlWear.Text = "--%"; $tyreFlWear.Foreground = ToBrush("#88A5F3FC")
          $tyreFrHead.Text = "FR --°C"; $tyreFrWear.Text = "--%"; $tyreFrWear.Foreground = ToBrush("#88A5F3FC")
          $tyreRlHead.Text = "RL --°C"; $tyreRlWear.Text = "--%"; $tyreRlWear.Foreground = ToBrush("#88A5F3FC")
          $tyreRrHead.Text = "RR --°C"; $tyreRrWear.Text = "--%"; $tyreRrWear.Foreground = ToBrush("#88A5F3FC")
          $fuelHeadText.Text = "COMB: -- kg"
          $fuelLapsText.Text = "-- VOLTAS"
          $ersHeadText.Text = "ERS (--): --%"
          $aeroText.Text = "AGUARDANDO UDP"
          $aeroText.Foreground = ToBrush("#FF9900")
          $engTempsText.Text = "SUP PNEUS: FL --°C | FR --°C | RL --°C | RR --°C  ·  MOTOR: --°C"
          $engTrackText.Text = "PISTA: --°C · AR: --°C · CLIMA: -- · PENAL: -- · AVISOS: --"
          $engRadioText.Text = "RÁDIO: Aguardando pacotes UDP do F1 25 na porta 20777 (Zero dados simulados)"
        } else {
          $udpLed.Fill = ToBrush("#34D399")
          $pos = [int]$msg["position"]
          $lap = [int]$msg["currentLap"]
          $totLaps = [int]$msg["totalLaps"]
          $posStr = if ($pos -gt 0) { "P$pos" } else { "P--" }
          $lapStr = if ($totLaps -gt 0) { "VOLTA $lap/$totLaps" } else { "VOLTA $lap" }
          $posLapText.Text = "$posStr · $lapStr"

          $gapA = [double]$msg["gapToCarAheadSec"]
          $gapB = [double]$msg["gapToCarBehindSec"]
          $gapParts = New-Object System.Collections.Generic.List[string]
          if ($pos -gt 1 -and $gapA -gt 0.05) { $gapParts.Add(("F +" + $gapA.ToString("0.0") + "s")) }
          if ($gapB -gt 0.05) { $gapParts.Add(("T -" + $gapB.ToString("0.0") + "s")) }
          $gapText.Text = if ($gapParts.Count -gt 0) { [string]::Join(" · ", $gapParts) } else { "PISTA LIMPA" }

          $drsAct = [bool]$msg["drsActive"]
          $drsAll = [bool]$msg["drsAllowed"]
          if ($drsAct) {
            $drsText.Text = "DRS ATIVO"
            $drsText.Foreground = ToBrush("#34D399")
          } elseif ($drsAll) {
            $drsText.Text = "DRS PRONTO"
            $drsText.Foreground = ToBrush("#FF9900")
          } else {
            $drsText.Text = "DRS OFF"
            $drsText.Foreground = ToBrush("#88A5F3FC")
          }

          $spd = [int]$msg["speedKmh"]
          $gr = [int]$msg["gear"]
          $rpm = [int]$msg["engineRpm"]
          $grStr = if ($gr -eq 0) { "N" } elseif ($gr -eq -1) { "R" } else { "$gr" }
          $speedGearRpmText.Text = "$spd KM/H · M$grStr · $rpm RPM"

          $comp = [string]$msg["visualTyreCompound"]
          $age = [int]$msg["tyresAgeLaps"]
          $maxW = [int]$msg["maxTyreWear"]
          $ersPct = [int]$msg["ersBatteryPct"]
          $compStr = if ($comp) { "$comp ($($age)V)" } else { "PNEU --" }
          $compoundCompactText.Text = "$compStr | MAX $maxW% | ERS $ersPct%"

          $tw = $msg["tyresWear"]
          $ti = $msg["tyresInnerTempC"]
          $ts = $msg["tyresSurfaceTempC"]

          $wFl = [int]$tw["fl"]; $wFr = [int]$tw["fr"]; $wRl = [int]$tw["rl"]; $wRr = [int]$tw["rr"]
          $iFl = [int]$ti["fl"]; $iFr = [int]$ti["fr"]; $iRl = [int]$ti["rl"]; $iRr = [int]$ti["rr"]
          $sFl = [int]$ts["fl"]; $sFr = [int]$ts["fr"]; $sRl = [int]$ts["rl"]; $sRr = [int]$ts["rr"]

          $tyreFlHead.Text = "FL $($iFl)°C"; $tyreFlWear.Text = "$wFl%"; $tyreFlWear.Foreground = ToBrush((WearColorHex $wFl))
          $tyreFrHead.Text = "FR $($iFr)°C"; $tyreFrWear.Text = "$wFr%"; $tyreFrWear.Foreground = ToBrush((WearColorHex $wFr))
          $tyreRlHead.Text = "RL $($iRl)°C"; $tyreRlWear.Text = "$wRl%"; $tyreRlWear.Foreground = ToBrush((WearColorHex $wRl))
          $tyreRrHead.Text = "RR $($iRr)°C"; $tyreRrWear.Text = "$wRr%"; $tyreRrWear.Foreground = ToBrush((WearColorHex $wRr))

          $fKg = [double]$msg["fuelInTankKg"]
          $fLaps = [double]$msg["fuelRemainingLaps"]
          $fSign = if ($fLaps -ge 0) { "+" } else { "" }
          $fuelHeadText.Text = ("COMB: " + $fKg.ToString("0.0") + " kg")
          $fuelLapsText.Text = ($fSign + $fLaps.ToString("0.00") + " VOLTAS")
          $fuelLapsText.Foreground = if ($fLaps -lt 0.4) { ToBrush("#F87171") } else { ToBrush("#F0FDFF") }

          $ersMode = [int]$msg["ersDeployMode"]
          $ersLabels = @("OFF", "MED", "HOTLAP", "OVERTAKE")
          $ersLbl = if ($ersMode -ge 0 -and $ersMode -lt 4) { $ersLabels[$ersMode] } else { "MED" }
          $ersHeadText.Text = "ERS ($ersLbl): $ersPct%"

          $dFl = [int]$msg["frontLeftWingDamage"]
          $dFr = [int]$msg["frontRightWingDamage"]
          $dRw = [int]$msg["rearWingDamage"]
          $dFlr = [int]$msg["floorDamage"]
          $maxDmg = [Math]::Max([Math]::Max($dFl, $dFr), [Math]::Max($dRw, $dFlr))
          $scStat = [int]$msg["safetyCarStatus"]

          if ($scStat -eq 1) {
            $aeroText.Text = "SAFETY CAR NA PISTA"
            $aeroText.Foreground = ToBrush("#FBBF24")
          } elseif ($scStat -eq 2) {
            $aeroText.Text = "VSC ATIVO"
            $aeroText.Foreground = ToBrush("#FBBF24")
          } elseif ($maxDmg -gt 0) {
            $aeroText.Text = "DANO E:$dFl% D:$dFr% T:$dRw%"
            $aeroText.Foreground = if ($maxDmg -ge 25) { ToBrush("#F87171") } else { ToBrush("#FBBF24") }
          } else {
            $aeroText.Text = "AERO 100% OK"
            $aeroText.Foreground = ToBrush("#34D399")
          }

          $engTemp = [int]$msg["engineTempC"]
          $trkTemp = [int]$msg["trackTempC"]
          $airTemp = [int]$msg["airTempC"]
          $wStat = [int]$msg["weatherStatus"]
          $wLabels = @("SECO", "NUVENS LEVES", "NUBLADO", "CHUVA LEVE", "CHUVA FORTE", "TEMPESTADE")
          $wLbl = if ($wStat -ge 0 -and $wStat -lt 6) { $wLabels[$wStat] } else { "SECO" }
          $penSec = [int]$msg["penaltiesSec"]
          $warnCnt = [int]$msg["cornerWarnings"]
          $radioTxt = [string]$msg["lastRadioText"]

          $engTempsText.Text = "SUP PNEUS: FL $($sFl)°C | FR $($sFr)°C | RL $($sRl)°C | RR $($sRr)°C  ·  MOTOR: $($engTemp)°C"
          $engTrackText.Text = "PISTA: $($trkTemp)°C · AR: $($airTemp)°C · CLIMA: $wLbl · PENAL: $($penSec)s · AVISOS: $warnCnt"
          $engRadioText.Text = if ($radioTxt) { "RÁDIO: $radioTxt" } else { "RÁDIO: Canal de telemetria F1 25 ativo e sincronizado." }
        }
      }
    } catch {}
  }
})
$timer.Start()

try {
  [void]$window.ShowDialog()
} catch {
  $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
  [Console]::Out.WriteLine("ERR:SHOW_DIALOG_FAILED:$msg")
  [Console]::Out.Flush()
}
$timer.Stop()
try { $psReader.Dispose() } catch {}
try { $stdinRunspace.Close() } catch {}
`.trim();
}

/**
 * Resolve e valida o caminho absoluto do script estático e auditável do worker Win32/WPF
 * (`src/server/workers/f1OverlayWorker.ps1`).
 * - Sem diretórios temporários (%TEMP%), sem downloads externos, sem interpolação de texto livre.
 * - Verifica resolução a partir de `__dirname` (`src/server/workers/f1OverlayWorker.ps1`)
 *   e fallback na raiz da aplicação (`process.cwd()/src/server/workers/f1OverlayWorker.ps1`).
 */
export function resolveF1OverlayWorkerScriptPath(): string {
  const candidates = [
    path.resolve(__dirname, 'workers', 'f1OverlayWorker.ps1'),
    path.resolve(process.cwd(), 'src', 'server', 'workers', 'f1OverlayWorker.ps1'),
  ];

  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 512) {
        return candidate;
      }
    } catch {
      // tenta próximo candidato
    }
  }

  throw new Error(
    `Ficheiro worker da Overlay F1 não encontrado em ${candidates[0]}. Verifique se src/server/workers/f1OverlayWorker.ps1 está instalado.`
  );
}

/**
 * Constrói a lista estrita de argumentos para `spawn('powershell.exe', args)` usando `-File`.
 * - Zero `-EncodedCommand` (~73.752 caracteres reduzidos para ~125 caracteres no total, eliminando `spawn ENAMETOOLONG`).
 * - Zero `ExecutionPolicy Bypass`.
 * - Apenas o caminho absoluto estático e `-ParentPid <inteiro>` são passados na linha de comando.
 */
export function buildF1OverlaySpawnArgs(
  workerScriptPath: string,
  parentPid: number
): string[] {
  const safeParentPid = Math.max(0, Math.trunc(Number(parentPid) || 0));
  return [
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-WindowStyle',
    'Hidden',
    '-File',
    workerScriptPath,
    '-ParentPid',
    String(safeParentPid),
  ];
}

/**
 * Lê de forma 100% SOMENTE-LEITURA o tema STARK OS ativo (`hudTheme`: cyan | gold | crimson | emerald)
 * e `ecoMode` a partir de `jarvis-memory.json` (incluindo o Vault seguro do Windows 11 em
 * `%LOCALAPPDATA%\OpenJarvisWindows\data\jarvis-memory.json` e a pasta local do projeto),
 * escolhendo o ficheiro com maior `stateRevision` (ou `mtimeMs` mais recente).
 */
export function readPersistedStarkThemeAndEco(): {
  theme?: F1OverlayTheme;
  ecoMode?: boolean;
  mtimeMs?: number;
  stateRevision?: number;
} {
  try {
    const candidates: string[] = [
      path.resolve(process.cwd(), 'jarvis-memory.json'),
      path.resolve(__dirname, '..', '..', 'jarvis-memory.json'),
    ];
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData && localAppData.trim().length > 0) {
      candidates.push(
        path.join(
          localAppData.trim(),
          'OpenJarvisWindows',
          'data',
          'jarvis-memory.json'
        )
      );
    }

    let bestResult: {
      theme?: F1OverlayTheme;
      ecoMode?: boolean;
      mtimeMs?: number;
      stateRevision?: number;
    } = {};
    let bestRevision = -1;
    let bestMtimeMs = -1;

    const seenPaths = new Set<string>();
    for (const candidatePath of candidates) {
      const normPath = path.normalize(candidatePath);
      if (seenPaths.has(normPath)) continue;
      seenPaths.add(normPath);

      try {
        if (!fs.existsSync(normPath)) continue;
        const stat = fs.statSync(normPath);
        if (!stat.isFile()) continue;
        const raw = fs.readFileSync(normPath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw) as {
          stateRevision?: unknown;
          preferences?: { hudTheme?: unknown; ecoMode?: unknown };
        };
        const prefs = parsed?.preferences;
        if (!prefs || typeof prefs !== 'object') continue;

        let candidateTheme: F1OverlayTheme | undefined;
        if (typeof prefs.hudTheme === 'string') {
          const clean = prefs.hudTheme.trim().toLowerCase() as F1OverlayTheme;
          if (ALLOWED_THEMES.has(clean)) {
            candidateTheme = clean;
          }
        }
        const candidateEco =
          typeof prefs.ecoMode === 'boolean' ? prefs.ecoMode : undefined;
        if (!candidateTheme && candidateEco === undefined) continue;

        const rev =
          typeof parsed.stateRevision === 'number' &&
          Number.isFinite(parsed.stateRevision)
            ? parsed.stateRevision
            : 0;
        const mtimeMs = Number(stat.mtimeMs) || 0;

        if (
          rev > bestRevision ||
          (rev === bestRevision && mtimeMs >= bestMtimeMs)
        ) {
          bestRevision = rev;
          bestMtimeMs = mtimeMs;
          bestResult = {
            theme: candidateTheme,
            ecoMode: candidateEco,
            mtimeMs,
            stateRevision: rev,
          };
        }
      } catch {
        // Ignora candidato ilegível e tenta o próximo
      }
    }

    return bestResult;
  } catch {
    return {};
  }
}

/**
 * Verificação estritamente SOMENTE-LEITURA do fluxo alternativo NTFS `Zone.Identifier`
 * no script do worker no Windows. Nunca altera políticas nem desbloqueia ficheiros.
 */
function hasWindowsZoneIdentifierReadOnly(scriptPath: string): boolean {
  if (process.platform !== 'win32' || !scriptPath) return false;
  try {
    return fs.existsSync(`${scriptPath}:Zone.Identifier`);
  } catch {
    return false;
  }
}

export class StarkF1OverlayManager {
  private config: F1OverlayConfig = { ...DEFAULT_OVERLAY_CONFIG };
  private psProc: ChildProcess | null = null;
  private isWorkerReady = false;
  private isStoppingRequested = false;
  private readyWatchdogTimer: NodeJS.Timeout | null = null;
  private telemetryTimer: NodeJS.Timeout | null = null;
  private lastPushedTelemetryJson = '';
  private lastPushedTrackMapFullSig = '';
  private lastPushedTrackMapStructSig = '';
  private lastPushedTrackMapAtMs = 0;
  private consecutiveFailures = 0;
  private circuitTripped = false;
  private lastError: string | null = null;
  private lastUpdatedAtMs = Date.now();
  private hasExplicitSessionTheme = false;
  private hasExplicitSessionEco = false;
  private hasSessionCustomization = false;
  private requestedRevision = 0;
  private appliedRevision = 0;
  private appliedConfig: F1OverlayAppliedState | null = null;
  private modeCustomSizes: Partial<
    Record<F1OverlayMode, { width: number; height: number; scale: number }>
  > = {};
  private cleanupRegistered = false;

  constructor() {
    const persisted = readPersistedStarkThemeAndEco();
    if (persisted.theme) {
      this.config.theme = persisted.theme;
    }
    if (typeof persisted.ecoMode === 'boolean') {
      this.config.ecoMode = persisted.ecoMode;
    }
    this.registerProcessCleanup();
  }

  public isSupported(): boolean {
    return process.platform === 'win32';
  }

  private resolveLifecycleState(
    running: boolean,
    telemetryActive: boolean
  ): F1OverlayLifecycleState {
    if (
      this.circuitTripped ||
      (!this.isSupported() && this.config.enabled) ||
      (!running && !this.config.enabled && Boolean(this.lastError))
    ) {
      return 'ERROR';
    }
    if (!this.config.enabled || !running) {
      return 'STOPPED';
    }
    if (!this.isWorkerReady) {
      return 'STARTING';
    }
    return telemetryActive ? 'ACTIVE' : 'READY';
  }

  public getStatus(): F1OverlayStatus {
    if (!this.hasExplicitSessionTheme || !this.hasExplicitSessionEco) {
      const persisted = readPersistedStarkThemeAndEco();
      if (!this.hasExplicitSessionTheme && persisted.theme) {
        this.config.theme = persisted.theme;
      }
      if (
        !this.hasExplicitSessionEco &&
        typeof persisted.ecoMode === 'boolean'
      ) {
        this.config.ecoMode = persisted.ecoMode;
      }
    }

    const nowMs = Date.now();
    const telemetryActive =
      f1TelemetryState.lastPacketAtMs > 0 &&
      nowMs - f1TelemetryState.lastPacketAtMs < 12000;
    const running = Boolean(this.psProc && !this.psProc.killed);
    const lifecycleState = this.resolveLifecycleState(running, telemetryActive);
    const lastRadio = resolveReadOnlyValidOverlayRadio(nowMs, telemetryActive);

    return {
      supported: this.isSupported(),
      platform: process.platform,
      running,
      ready: this.isWorkerReady,
      lifecycleState,
      pid:
        running && this.psProc && typeof this.psProc.pid === 'number'
          ? this.psProc.pid
          : null,
      config: { ...this.config },
      requestedRevision: this.requestedRevision,
      appliedRevision: this.appliedRevision,
      appliedConfig: this.appliedConfig ? { ...this.appliedConfig } : null,
      hasSessionCustomization: this.hasSessionCustomization,
      telemetryActive,
      consecutiveFailures: this.consecutiveFailures,
      circuitTripped: this.circuitTripped,
      lastError: this.lastError,
      lastUpdatedAtMs: this.lastUpdatedAtMs,
      lastRadio,
    };
  }

  private registerProcessCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;

    const cleanup = () => {
      this.stopWorker();
    };
    process.on('exit', cleanup);
  }

  public configure(
    patch: Partial<Record<keyof F1OverlayConfig, unknown>> | null | undefined
  ): F1OverlayStatus {
    const prevEnabled = this.config.enabled;
    const explicitEnableAttempt =
      Boolean(patch && typeof patch === 'object' && patch.enabled === true);

    const effectivePatch: Partial<Record<keyof F1OverlayConfig, unknown>> = {
      ...(patch && typeof patch === 'object' ? patch : {}),
    };

    const isNonThemeControlMutation =
      effectivePatch.enabled !== undefined ||
      effectivePatch.mode !== undefined ||
      effectivePatch.locked !== undefined ||
      effectivePatch.opacity !== undefined ||
      effectivePatch.scale !== undefined ||
      effectivePatch.x !== undefined ||
      effectivePatch.y !== undefined ||
      effectivePatch.customWidth !== undefined ||
      effectivePatch.customHeight !== undefined;

    if (isNonThemeControlMutation) {
      this.hasSessionCustomization = true;
    }

    if (typeof effectivePatch.theme === 'string') {
      const cleanTheme = effectivePatch.theme.trim().toLowerCase() as F1OverlayTheme;
      if (ALLOWED_THEMES.has(cleanTheme)) {
        this.hasExplicitSessionTheme = true;
      }
    } else if (
      effectivePatch.theme === undefined &&
      !this.hasExplicitSessionTheme
    ) {
      const persisted = readPersistedStarkThemeAndEco();
      if (persisted.theme) {
        effectivePatch.theme = persisted.theme;
      }
    }

    if (typeof effectivePatch.ecoMode === 'boolean') {
      this.hasExplicitSessionEco = true;
    } else if (
      effectivePatch.ecoMode === undefined &&
      !this.hasExplicitSessionEco
    ) {
      const persisted = readPersistedStarkThemeAndEco();
      if (typeof persisted.ecoMode === 'boolean') {
        effectivePatch.ecoMode = persisted.ecoMode;
      }
    }

    const prevMode = this.config.mode;
    const prevScale = this.config.scale;
    const hasExplicitScalePatch =
      effectivePatch.scale !== undefined &&
      effectivePatch.scale !== null &&
      Number.isFinite(Number(effectivePatch.scale));
    const hasExplicitCustomSizePatch =
      Object.prototype.hasOwnProperty.call(effectivePatch, 'customWidth') ||
      Object.prototype.hasOwnProperty.call(effectivePatch, 'customHeight');
    const requestedResetCustomSize =
      effectivePatch.customWidth === null ||
      effectivePatch.customWidth === 0 ||
      effectivePatch.customHeight === null ||
      effectivePatch.customHeight === 0;

    if (hasExplicitScalePatch || requestedResetCustomSize) {
      // Escala explícita ou Repor Tamanho invalida tamanhos manuais herdados para respeitar proporções reais
      this.modeCustomSizes = {};
    }

    this.config = sanitizeF1OverlayConfigPatch(this.config, effectivePatch);

    if (
      hasExplicitCustomSizePatch &&
      !requestedResetCustomSize &&
      this.config.mode !== 'compact' &&
      typeof this.config.customWidth === 'number' &&
      typeof this.config.customHeight === 'number'
    ) {
      this.modeCustomSizes[this.config.mode] = {
        width: this.config.customWidth,
        height: this.config.customHeight,
        scale: this.config.scale,
      };
    }

    // Compact Fit (UI-01):
    // - Ao entrar em modo compacto sem dimensões custom explícitas, garante ajuste justo ao conteúdo compacto.
    // - Ao regressar a corrida ou engenheiro sem customWidth/customHeight explícitos, reutiliza preferência
    //   manual desse modo na sessão atual (se a escala não mudou), sem nunca herdar altura de outro modo.
    if (this.config.mode !== prevMode && !hasExplicitCustomSizePatch) {
      if (this.config.mode === 'compact') {
        this.config.customWidth = null;
        this.config.customHeight = null;
      } else {
        const savedForMode = this.modeCustomSizes[this.config.mode];
        if (
          savedForMode &&
          !hasExplicitScalePatch &&
          Math.abs(savedForMode.scale - prevScale) < 0.01
        ) {
          const modeDims = F1_OVERLAY_MODE_DIMENSIONS[this.config.mode];
          this.config.customWidth = Math.round(
            clampNumber(savedForMode.width, modeDims.minWidth, 2560, modeDims.refWidth)
          );
          this.config.customHeight = Math.round(
            clampNumber(savedForMode.height, modeDims.minHeight, 1440, modeDims.refHeight)
          );
        }
      }
    }

    this.requestedRevision += 1;
    this.lastUpdatedAtMs = Date.now();

    // Se o operador pediu explicitamente para ativar após o disjuntor ter disparado,
    // repõe o disjuntor para permitir uma nova tentativa controlada
    if (
      (!prevEnabled || explicitEnableAttempt) &&
      this.config.enabled &&
      this.circuitTripped
    ) {
      this.circuitTripped = false;
      this.consecutiveFailures = 0;
      this.lastError = null;
    }

    if (!this.isSupported()) {
      if (this.config.enabled) {
        this.lastError =
          'STARK F1 OVERLAY requer Windows 11 nativo (win32). Modo degradado ativo neste ambiente.';
      } else {
        this.lastError = null;
      }
      return this.getStatus();
    }

    if (!this.config.enabled) {
      this.lastError = null;
      this.stopWorker();
      return this.getStatus();
    }

    if (this.circuitTripped) {
      this.config.enabled = false;
      return this.getStatus();
    }

    if (!this.psProc || this.psProc.killed) {
      this.startWorker();
    } else {
      // Aplica alteração em tempo real SEM reiniciar o worker WPF e SEM duplicar janelas
      this.sendConfigToWorker();
      this.pushTrackMapGeometryNow(true);
      this.pushTelemetryNow(true);
    }

    return this.getStatus();
  }

  /**
   * Processa uma linha de retorno IPC do worker WPF (READY, ACK, BOUNDS, POS, ERR, DIAG).
   * Exposto como helper determinístico para testes de sincronização de estado sem binários externos.
   */
  public handleWorkerStdoutLine(rawLine: string): void {
    const line = String(rawLine || '').trim();
    if (!line) return;

    if (line === 'READY') {
      this.isWorkerReady = true;
      this.consecutiveFailures = 0;
      this.lastError = null;
      this.clearReadyWatchdog();
      this.lastUpdatedAtMs = Date.now();
      this.sendConfigToWorker();
      this.pushTrackMapGeometryNow(true);
      this.pushTelemetryNow(true);
      this.startTelemetryLoop();
      return;
    }

    if (line.startsWith('ACK:')) {
      // Formato: ACK:rev|mode|locked|scale|width|height|x|y|opacity|theme
      const parts = line.slice(4).split('|');
      if (parts.length >= 8) {
        const rev = Number(parts[0]);
        const modeRaw = parts[1].trim().toLowerCase() as F1OverlayMode;
        const lockedVal = parts[2].trim() === '1' || parts[2].trim().toLowerCase() === 'true';
        const scaleVal = Number(parts[3]);
        const widthVal = Number(parts[4]);
        const heightVal = Number(parts[5]);
        const xVal = Number(parts[6]);
        const yVal = Number(parts[7]);
        const opacityVal = parts.length >= 9 ? Number(parts[8]) : this.config.opacity;
        const themeRaw = (parts.length >= 10 ? parts[9] : this.config.theme)
          .trim()
          .toLowerCase() as F1OverlayTheme;

        if (Number.isFinite(rev) && rev >= this.appliedRevision) {
          this.appliedRevision = Math.trunc(rev);
          const safeMode = ALLOWED_MODES.has(modeRaw) ? modeRaw : this.config.mode;
          const safeTheme = ALLOWED_THEMES.has(themeRaw) ? themeRaw : this.config.theme;
          const dims = F1_OVERLAY_MODE_DIMENSIONS[safeMode];
          this.appliedConfig = {
            revision: this.appliedRevision,
            mode: safeMode,
            locked: lockedVal,
            scale: Number(clampNumber(scaleVal, 0.75, 1.5, this.config.scale).toFixed(2)),
            width: Math.round(clampNumber(widthVal, dims.minWidth, 2560, dims.refWidth)),
            height: Math.round(clampNumber(heightVal, dims.minHeight, 1440, dims.refHeight)),
            x: Math.round(clampNumber(xVal, -3840, 7680, this.config.x)),
            y: Math.round(clampNumber(yVal, -2160, 4320, this.config.y)),
            opacity: Number(clampNumber(opacityVal, 0.35, 1.0, this.config.opacity).toFixed(2)),
            theme: safeTheme,
            appliedAtMs: Date.now(),
          };
          this.lastUpdatedAtMs = Date.now();
        }
      }
      return;
    }

    if (line.startsWith('BOUNDS:')) {
      // Formato emitido após arrasto ou redimensionamento livre na janela WPF: BOUNDS:x,y,width,height,scale[,locked]
      const parts = line.slice(7).split(',');
      if (parts.length >= 4) {
        const nx = Number(parts[0]);
        const ny = Number(parts[1]);
        const nw = Number(parts[2]);
        const nh = Number(parts[3]);
        const nScale = parts.length >= 5 ? Number(parts[4]) : this.config.scale;
        const dims = F1_OVERLAY_MODE_DIMENSIONS[this.config.mode];

        if (Number.isFinite(nx) && Number.isFinite(ny)) {
          this.config.x = Math.round(clampNumber(nx, -3840, 7680, this.config.x));
          this.config.y = Math.round(clampNumber(ny, -2160, 4320, this.config.y));
        }
        if (Number.isFinite(nw) && nw > 0 && Number.isFinite(nh) && nh > 0) {
          this.config.customWidth = Math.round(clampNumber(nw, dims.minWidth, 2560, dims.refWidth));
          this.config.customHeight = Math.round(clampNumber(nh, dims.minHeight, 1440, dims.refHeight));
        }
        if (Number.isFinite(nScale)) {
          this.config.scale = Number(clampNumber(nScale, 0.75, 1.5, this.config.scale).toFixed(2));
        }
        if (
          this.config.mode !== 'compact' &&
          typeof this.config.customWidth === 'number' &&
          typeof this.config.customHeight === 'number'
        ) {
          this.modeCustomSizes[this.config.mode] = {
            width: this.config.customWidth,
            height: this.config.customHeight,
            scale: this.config.scale,
          };
        }
        if (parts.length >= 6) {
          const lockToken = parts[5].trim().toLowerCase();
          if (lockToken === '1' || lockToken === 'true') {
            this.config.locked = true;
          } else if (lockToken === '0' || lockToken === 'false') {
            this.config.locked = false;
          }
        }
        this.hasSessionCustomization = true;
        this.appliedConfig = {
          revision: Math.max(this.appliedRevision, this.requestedRevision),
          mode: this.config.mode,
          locked: this.config.locked,
          scale: this.config.scale,
          width: this.config.customWidth ?? Math.round(dims.refWidth * this.config.scale),
          height: this.config.customHeight ?? Math.round(dims.refHeight * this.config.scale),
          x: this.config.x,
          y: this.config.y,
          opacity: this.config.opacity,
          theme: this.config.theme,
          appliedAtMs: Date.now(),
        };
        this.appliedRevision = Math.max(this.appliedRevision, this.requestedRevision);
        this.lastUpdatedAtMs = Date.now();
      }
      return;
    }

    if (line.startsWith('LOCK:')) {
      const token = line.slice(5).trim().toLowerCase();
      if (token === '1' || token === 'true') {
        this.config.locked = true;
        this.hasSessionCustomization = true;
        if (this.appliedConfig) {
          this.appliedConfig.locked = true;
          this.appliedConfig.appliedAtMs = Date.now();
        }
        this.lastUpdatedAtMs = Date.now();
      } else if (token === '0' || token === 'false') {
        this.config.locked = false;
        this.hasSessionCustomization = true;
        if (this.appliedConfig) {
          this.appliedConfig.locked = false;
          this.appliedConfig.appliedAtMs = Date.now();
        }
        this.lastUpdatedAtMs = Date.now();
      }
      return;
    }

    if (line.startsWith('POS:')) {
      const coords = line.slice(4).split(',');
      if (coords.length === 2) {
        const nx = Number(coords[0]);
        const ny = Number(coords[1]);
        if (Number.isFinite(nx) && Number.isFinite(ny)) {
          this.config.x = Math.round(clampNumber(nx, -3840, 7680, this.config.x));
          this.config.y = Math.round(clampNumber(ny, -2160, 4320, this.config.y));
          this.hasSessionCustomization = true;
          if (this.appliedConfig) {
            this.appliedConfig.x = this.config.x;
            this.appliedConfig.y = this.config.y;
            this.appliedConfig.appliedAtMs = Date.now();
          }
          this.lastUpdatedAtMs = Date.now();
        }
      }
      return;
    }

    if (line.startsWith('ERR:')) {
      const rawWorkerErr = line.slice(4).trim();
      this.lastError =
        sanitizeOverlayDiagnosticMessage(rawWorkerErr) ||
        'Erro reportado pelo motor WPF da Overlay F1.';
      this.lastUpdatedAtMs = Date.now();
      return;
    }

    if (line.startsWith('DIAG:')) {
      const rawDiag = sanitizeOverlayDiagnosticMessage(line.slice(5).trim());
      if (rawDiag) {
        console.warn(`[STARK F1 OVERLAY DIAG] ${rawDiag}`);
      }
    }
  }

  /**
   * Método auxiliar determinístico para testes automatizados do ciclo de vida
   * (encerramento inesperado, ausência de READY, captura de stderr e circuit breaker)
   * sem depender de binários externos.
   */
  public simulateWorkerExitForTest(params: {
    wasReady: boolean;
    exitCode: number | null;
    stderrText?: string;
    operatorRequestedStop?: boolean;
  }): F1OverlayStatus {
    const wasOperatorStop = Boolean(params.operatorRequestedStop);
    const stderrClean = sanitizeOverlayDiagnosticMessage(params.stderrText || '');
    if (wasOperatorStop) {
      this.config.enabled = false;
      this.isWorkerReady = false;
      this.appliedConfig = null;
      return this.getStatus();
    }

    if (this.config.enabled) {
      this.consecutiveFailures += 1;
      const reason = !params.wasReady
        ? 'ausência de sinal READY na inicialização WPF'
        : `encerramento inesperado após READY (código=${String(params.exitCode ?? 'null')})`;
      const detail = stderrClean ? ` Detalhe: ${stderrClean}` : '';
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        this.circuitTripped = true;
        this.config.enabled = false;
        this.lastError = sanitizeOverlayDiagnosticMessage(
          `Disjuntor ativado após ${this.consecutiveFailures} falhas consecutivas (${reason}).${detail}`
        );
      } else {
        this.config.enabled = false;
        this.lastError = sanitizeOverlayDiagnosticMessage(
          `A janela nativa Win32/WPF encerrou prematuramente (${reason}).${detail}`
        );
      }
    }
    this.isWorkerReady = false;
    this.appliedConfig = null;
    this.lastUpdatedAtMs = Date.now();
    return this.getStatus();
  }

  private clearReadyWatchdog(): void {
    if (this.readyWatchdogTimer) {
      clearTimeout(this.readyWatchdogTimer);
      this.readyWatchdogTimer = null;
    }
  }

  private sendLineToWorker(payload: Record<string, unknown>): void {
    if (!this.psProc || this.psProc.killed || !this.psProc.stdin?.writable) {
      return;
    }
    try {
      const jsonLine = JSON.stringify(payload);
      if (Buffer.byteLength(jsonLine, 'utf8') > MAX_STDIN_LINE_BYTES) {
        return;
      }
      this.psProc.stdin.write(jsonLine + '\n', 'utf8');
    } catch {
      // Ignora erro de pipe; o handler de exit tratará a limpeza
    }
  }

  private sendConfigToWorker(): void {
    this.sendLineToWorker({
      type: 'config',
      rev: this.requestedRevision,
      ...this.config,
    });
  }

  public pushTrackMapGeometryNow(force = false): void {
    if (!this.psProc || this.psProc.killed || !this.config.enabled) {
      return;
    }
    const nowMs = Date.now();
    const geomMsg = buildReadOnlyF1OverlayTrackMapGeometryMessage(nowMs);
    const sig = computeOverlayTrackMapGeometrySignature(geomMsg);

    if (!force && sig.full === this.lastPushedTrackMapFullSig) {
      return;
    }

    const isStructuralChange =
      force || sig.structural !== this.lastPushedTrackMapStructSig;
    if (
      !isStructuralChange &&
      nowMs - this.lastPushedTrackMapAtMs < TRACK_MAP_GEOMETRY_MIN_INTERVAL_MS
    ) {
      return;
    }

    this.lastPushedTrackMapFullSig = sig.full;
    this.lastPushedTrackMapStructSig = sig.structural;
    this.lastPushedTrackMapAtMs = nowMs;
    this.sendLineToWorker(geomMsg as unknown as Record<string, unknown>);
  }

  public pushTelemetryNow(force = false): void {
    if (!this.psProc || this.psProc.killed || !this.config.enabled) {
      return;
    }
    const snapshot = buildReadOnlyF1OverlayTelemetrySnapshot();
    const serialized = JSON.stringify(snapshot);
    if (!force && serialized === this.lastPushedTelemetryJson) {
      return;
    }
    this.lastPushedTelemetryJson = serialized;
    this.sendLineToWorker(snapshot as unknown as Record<string, unknown>);
  }

  private startTelemetryLoop(): void {
    this.stopTelemetryLoop();
    this.telemetryTimer = setInterval(() => {
      this.pushTrackMapGeometryNow(false);
      this.pushTelemetryNow(false);
    }, TELEMETRY_PUSH_INTERVAL_MS);
    this.telemetryTimer.unref?.();
  }

  private stopTelemetryLoop(): void {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    this.lastPushedTelemetryJson = '';
    this.lastPushedTrackMapFullSig = '';
    this.lastPushedTrackMapStructSig = '';
    this.lastPushedTrackMapAtMs = 0;
  }

  private startWorker(): void {
    if (!this.isSupported() || this.circuitTripped) return;
    this.stopWorker();

    try {
      this.isStoppingRequested = false;
      const workerScriptPath = resolveF1OverlayWorkerScriptPath();
      const spawnArgs = buildF1OverlaySpawnArgs(workerScriptPath, process.pid);

      const child = spawn('powershell.exe', spawnArgs, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.psProc = child;
      this.isWorkerReady = false;
      this.appliedConfig = null;
      this.lastError = null;

      let stdoutBuf = '';
      let stderrBuf = '';

      // Captura stderr do processo filho com limite estrito de 512 bytes (observabilidade segura sem expor comandos)
      child.stderr?.on('data', (chunk: Buffer) => {
        if (this.psProc !== child) return;
        if (stderrBuf.length < 512) {
          stderrBuf += chunk.toString('utf8').slice(0, 512 - stderrBuf.length);
        }
      });

      // Watchdog de inicialização (8 segundos): regista ausência de READY caso o processo fique preso antes da janela WPF
      this.clearReadyWatchdog();
      this.readyWatchdogTimer = setTimeout(() => {
        if (this.psProc === child && !this.isWorkerReady && this.config.enabled) {
          const cleanErr = sanitizeOverlayDiagnosticMessage(stderrBuf);
          this.lastError = sanitizeOverlayDiagnosticMessage(
            `Timeout de arranque: motor Win32/WPF não emitiu sinal READY em 8s.${cleanErr ? ` Detalhe: ${cleanErr}` : ''}`
          );
          this.lastUpdatedAtMs = Date.now();
        }
      }, 8000);
      this.readyWatchdogTimer.unref?.();

      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.psProc !== child) return;
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';

        for (const rawLine of lines) {
          this.handleWorkerStdoutLine(rawLine);
        }
      });

      child.on('exit', (code, signal) => {
        if (this.psProc !== child) return;
        const wasReady = this.isWorkerReady;
        const operatorRequestedStop = this.isStoppingRequested || !this.config.enabled;
        this.psProc = null;
        this.isWorkerReady = false;
        this.appliedConfig = null;
        this.clearReadyWatchdog();
        this.stopTelemetryLoop();

        if (!operatorRequestedStop && this.config.enabled) {
          // HOTFIX 01: Qualquer encerramento não solicitado pelo operador (mesmo com código 0!)
          // é tratado como encerramento prematuro/inesperado e registado em lastError.
          this.consecutiveFailures += 1;
          const stderrClean = sanitizeOverlayDiagnosticMessage(stderrBuf);
          const existingErr = this.lastError
            ? sanitizeOverlayDiagnosticMessage(this.lastError)
            : '';
          const zoneBlockedHint =
            !wasReady && hasWindowsZoneIdentifierReadOnly(workerScriptPath)
              ? ' Ficheiro marcado com Zone.Identifier (RemoteSigned): execute Unblock-File manualmente em src/server/workers/f1OverlayWorker.ps1.'
              : '';
          const reason = !wasReady
            ? `ausência de READY (código=${String(code ?? signal ?? 'null')})`
            : `encerramento inesperado após READY (código=${String(code ?? signal ?? 'null')})`;
          const extraDetail = existingErr
            ? ` [${existingErr}]`
            : stderrClean
            ? ` [${stderrClean}]`
            : '';

          if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            this.circuitTripped = true;
            this.config.enabled = false;
            this.lastError = sanitizeOverlayDiagnosticMessage(
              `Overlay F1 pausada por segurança após ${this.consecutiveFailures} falhas consecutivas (${reason}).${extraDetail}${zoneBlockedHint}`
            );
          } else {
            // Desativa enabled para não criar ciclo infinito de reinício, mas preserva lastError visível no HUD
            this.config.enabled = false;
            this.lastError = sanitizeOverlayDiagnosticMessage(
              `A janela nativa da Overlay F1 encerrou inesperadamente (${reason}).${extraDetail}${zoneBlockedHint}`
            );
          }
        }
        this.lastUpdatedAtMs = Date.now();
      });

      child.on('error', (err) => {
        if (this.psProc !== child) return;
        this.psProc = null;
        this.isWorkerReady = false;
        this.appliedConfig = null;
        this.clearReadyWatchdog();
        this.stopTelemetryLoop();
        this.consecutiveFailures += 1;
        this.lastError = sanitizeOverlayDiagnosticMessage(
          `Falha ao iniciar processo PowerShell da Overlay F1: ${err.message}`
        );
        if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          this.circuitTripped = true;
        }
        this.config.enabled = false;
        this.lastUpdatedAtMs = Date.now();
      });
    } catch (err) {
      this.psProc = null;
      this.isWorkerReady = false;
      this.appliedConfig = null;
      this.clearReadyWatchdog();
      this.stopTelemetryLoop();
      this.consecutiveFailures += 1;
      this.lastError = sanitizeOverlayDiagnosticMessage(
        err instanceof Error
          ? err.message
          : 'Exceção ao lançar motor nativo da Overlay F1.'
      );
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        this.circuitTripped = true;
      }
      this.config.enabled = false;
    }
  }

  public stopWorker(): void {
    this.isStoppingRequested = true;
    this.clearReadyWatchdog();
    this.stopTelemetryLoop();
    const child = this.psProc;
    this.psProc = null;
    this.isWorkerReady = false;
    this.appliedConfig = null;

    if (child && !child.killed) {
      try {
        if (child.stdin?.writable) {
          child.stdin.write('CMD:EXIT\n', 'utf8');
          child.stdin.end();
        }
      } catch {
        // ignore
      }
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }

  public shutdown(): void {
    this.config.enabled = false;
    this.stopWorker();
  }
}

export const starkF1OverlayManager = new StarkF1OverlayManager();

export interface F1OverlayVoiceInterceptResult {
  reply: string;
  functionCalls: Array<{ name: string; args: Record<string, unknown> }>;
  searchSources: never[];
}

/**
 * Constrói uma resposta verbal rigorosamente honesta consoante o ciclo de vida real
 * da janela WPF (`STOPPED` | `STARTING` | `READY` | `ACTIVE` | `ERROR`), impedindo
 * confirmações falsas de sucesso antes do sinal `READY` (BUG-02).
 */
export function buildTruthfulF1OverlayReply(
  status: F1OverlayStatus,
  intent: {
    action: 'enable' | 'disable' | 'mode' | 'scale' | 'reset_size' | 'lock' | 'unlock';
    modeLabelPt?: string;
    scalePct?: number;
  }
): string {
  if (intent.action === 'disable') {
    return status.running
      ? 'Pedido de encerramento enviado para a overlay F1, chefe.'
      : 'Overlay F1 desativada e recolhida, chefe.';
  }

  if (!status.supported) {
    if (intent.action === 'scale' && typeof intent.scalePct === 'number') {
      return `Escala da overlay F1 guardada em ${intent.scalePct}% no perfil; a janela nativa requer Windows 11.`;
    }
    if (intent.action === 'reset_size') {
      return 'Escala da overlay F1 reposta para 100% no perfil; a janela nativa requer Windows 11.';
    }
    if (intent.action === 'lock') {
      return 'Bloqueio click-through guardado no perfil; a janela nativa requer Windows 11.';
    }
    if (intent.action === 'unlock') {
      return 'Desbloqueio de posição guardado no perfil; a janela nativa requer Windows 11.';
    }
    if (intent.action === 'mode' && intent.modeLabelPt) {
      return `Modo ${intent.modeLabelPt} da overlay F1 selecionado no HUD; a janela nativa requer Windows 11.`;
    }
    return 'A overlay nativa F1 requer Windows 11; o painel interno do HUD foi sincronizado.';
  }

  if (status.lifecycleState === 'ERROR' || status.circuitTripped) {
    const errSuffix = status.lastError ? ` Motivo: ${status.lastError}` : '';
    return `Não foi possível ativar a janela nativa da overlay F1, chefe.${errSuffix}`;
  }

  if (intent.action === 'enable') {
    const modeSuffix = intent.modeLabelPt ? ` em modo ${intent.modeLabelPt}` : '';
    if (status.ready) {
      return `Overlay F1 ativa e confirmada${modeSuffix}, chefe.`;
    }
    return `Comando recebido, chefe. A iniciar a overlay F1${modeSuffix}; aguardo confirmação da janela nativa.`;
  }

  if (intent.action === 'mode') {
    const ml = intent.modeLabelPt || 'corrida';
    if (status.ready) {
      return `Pedido enviado para alternar a overlay F1 ativa para modo ${ml}, chefe.`;
    }
    return `Comando recebido, chefe. A iniciar a overlay F1 em modo ${ml}; aguardo confirmação da janela nativa.`;
  }

  if (intent.action === 'scale') {
    const pct = intent.scalePct ?? Math.round((status.config.scale || 1) * 100);
    if (status.ready) {
      return `Pedido enviado para ajustar a overlay F1 ativa para ${pct}%, chefe.`;
    }
    if (status.lifecycleState === 'STARTING') {
      return `Escala ${pct}% definida durante o arranque da overlay F1; aguardo confirmação da janela nativa.`;
    }
    return `Escala da overlay F1 guardada em ${pct}% para a próxima abertura, chefe.`;
  }

  if (intent.action === 'reset_size') {
    if (status.ready) {
      return 'Pedido enviado para repor o tamanho da overlay F1 ativa para 100% mantendo a posição atual, chefe.';
    }
    return 'Tamanho da overlay F1 reposto para 100% no perfil, mantendo a posição guardada, chefe.';
  }

  if (intent.action === 'lock') {
    if (status.ready) {
      return 'Pedido enviado para travar a overlay F1 em modo click-through, chefe.';
    }
    return 'Modo bloqueado click-through guardado para a overlay F1, chefe.';
  }

  // unlock
  if (status.ready) {
    return 'Overlay F1 desbloqueada para mover e redimensionar. Arraste pelo cabeçalho ou pelas bordas e diga bloqueia a overlay quando terminar.';
  }
  return 'Comando recebido, chefe. A iniciar a overlay F1 em modo desbloqueado para mover e redimensionar; aguardo confirmação da janela nativa.';
}

export type F1OverlayPendingClarificationKind =
  | 'general_action'
  | 'mode_choice'
  | 'enable_or_disable'
  | 'overlay_target';

export interface F1OverlayPendingClarification {
  sessionId: string;
  kind: F1OverlayPendingClarificationKind;
  allowedActions: readonly string[];
  createdAtMs: number;
  expiresAtMs: number;
  promptReason: string;
}

export const F1_OVERLAY_CLARIFICATION_TTL_MS = 25_000; // 25s (curta validade explícita, em memória apenas)

const pendingF1OverlayClarifications = new Map<
  string,
  F1OverlayPendingClarification
>();

const ALL_F1_OVERLAY_ACTIONS = [
  'ativar_overlay',
  'desativar_overlay',
  'modo_compact',
  'modo_race',
  'modo_engineer',
  'aumentar_overlay',
  'diminuir_overlay',
  'escala_overlay',
  'repor_tamanho_overlay',
  'mover_overlay',
  'travar_overlay',
] as const;

function normalizeOverlayClarificationSessionId(
  sessionId?: string | null
): string {
  const clean = String(sessionId || '').trim();
  return clean.length > 0 ? clean : '__default_session__';
}

export function setPendingF1OverlayClarification(params: {
  sessionId?: string | null;
  kind: F1OverlayPendingClarificationKind;
  allowedActions: readonly string[];
  promptReason: string;
  nowMs?: number;
  ttlMs?: number;
}): F1OverlayPendingClarification {
  const sid = normalizeOverlayClarificationSessionId(params.sessionId);
  const now = typeof params.nowMs === 'number' && Number.isFinite(params.nowMs)
    ? params.nowMs
    : Date.now();
  const ttl = Math.max(
    5_000,
    Math.min(30_000, params.ttlMs ?? F1_OVERLAY_CLARIFICATION_TTL_MS)
  );
  const entry: F1OverlayPendingClarification = {
    sessionId: sid,
    kind: params.kind,
    allowedActions: [...params.allowedActions],
    createdAtMs: now,
    expiresAtMs: now + ttl,
    promptReason: params.promptReason,
  };
  pendingF1OverlayClarifications.set(sid, entry);
  return entry;
}

export function getPendingF1OverlayClarification(
  sessionId?: string | null,
  nowMs = Date.now()
): F1OverlayPendingClarification | null {
  const sid = normalizeOverlayClarificationSessionId(sessionId);
  const entry = pendingF1OverlayClarifications.get(sid);
  if (!entry) return null;
  if (nowMs > entry.expiresAtMs) {
    pendingF1OverlayClarifications.delete(sid);
    return null;
  }
  return entry;
}

export function clearPendingF1OverlayClarification(
  sessionId?: string | null
): void {
  const sid = normalizeOverlayClarificationSessionId(sessionId);
  pendingF1OverlayClarifications.delete(sid);
}

export function clearAllPendingF1OverlayClarifications(): void {
  pendingF1OverlayClarifications.clear();
}

export interface NormalizedF1OverlayUtterance {
  norm: string;
  rawStripped: string;
  hasExplicitVisualTarget: boolean;
  hasRealNegation: boolean;
  hasAsrNaoOverlayFix: boolean;
  mentionsNvidia: boolean;
  hasRaceEngineerPhrase: boolean;
}

const F1_OVERLAY_CONTEXT_CUE_RE =
  /\b(?:f1|f\s+um|fum|fm\s*(?:20)?25|formula\s*1|stark|pit\s*wall|telemetria|modo\s+(?:compact[oa]|(?:de\s+)?corrida|race|(?:de\s+)?engenheiro|engineer)|(?:para|em)\s+(?:o\s+)?(?:modo\s+)?(?:compact[oa]|corrida|race|engenheiro|engineer)|compact[oa]|aument(?:a|ar|e)|diminu(?:i|ir|a)|reduz(?:a|ir|e)?|tamanho|escala|repo(?:e|r|nha)|bloque(?:ia|ar|ie)|desbloque(?:ia|ar|ie)|trav(?:a|ar|e)|destrav(?:a|ar|e)|mover|reposicion(?:a|ar|e)|(?:75|100|125|150)\s*(?:%|por\s*cento))\b/;

const F1_GENUINE_NEGATION_RE =
  /\b(?:nunca|jamais|nao\s+(?:ativ(?:a|e|es|ar|o|ou)|lig(?:a|ue|ues|ar|o|ou)|abr(?:e|a|as|ir)|mostr(?:a|e|es|ar)|exib(?:e|a|as|ir)|coloc(?:a|ue|ues|ar)|poe|ponh(?:a|as)|met(?:e|a|as|er)|desativ(?:a|e|es|ar|o|ou)|deslig(?:a|ue|ues|ar|o|ou)|fech(?:a|e|es|ar)|escond(?:e|a|as|er)|ocult(?:a|e|es|ar)|mud(?:a|e|es|ar)|alter(?:a|e|es|ar)|troc(?:a|ue|ues|ar)|aument(?:a|e|es|ar)|diminu(?:i|a|as|ir)|reduz(?:a|as|e|ir)|bloque(?:ia|ie|ies|ar)|desbloque(?:ia|ie|ies|ar)|trav(?:a|e|es|ar)|destrav(?:a|e|es|ar)|mov(?:e|a|as|er)|repo(?:e|nha|nhas|r)|quer(?:o|ia|emos)|pretend(?:o|ia|emos)|faz(?:er)?|fac(?:a|as)|mex(?:e|a|as|er)|toc(?:a|ue|ues|ar)|precis(?:o|a)|e\s+para|quero\s+nada|obrigado|obrigada|cancela|esquece|deixa)|esquece|deixa\s+estar|cancela\s+(?:isso|tudo|a\s+overlay|o\s+pedido))\b/;

const F1_ASR_NAO_OVERLAY_RE =
  /\bnao\s+(?:haver|houver|ouver)\s+(?:lei|lay|ley|leis)\b/g;

const F1_AFFIRMATIVE_ACTION_LEAD_RE =
  /\b(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|troc(?:a|ar|ue)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|us(?:a|ar|e)|desativ(?:a|ar|e)|deslig(?:a|ar|ue)|fech(?:a|ar|e)|aument(?:a|ar|e)|diminu(?:i|ir|a)|reduz(?:a|ir|e)?|repo(?:e|r|nha)|bloque(?:ia|ar|ie)|desbloque(?:ia|ar|ie)|trav(?:a|ar|e)|destrav(?:a|ar|e)|mov(?:e|er|a)|permit(?:e|ir|a))\b/;

/**
 * HOTFIX 02 (VOICE-01): Normalização contextual PT-PT para comandos da overlay visual F1 (STARK PIT WALL).
 * - Preserva negações reais (`não ativa`, `não quero`, `nunca`, `cancela`, etc.).
 * - Distingue o erro comprovado de reconhecimento PT-PT ("não haver lei" / "não houver lei" por "na overlay")
 *   APENAS quando existe ação afirmativa explícita prévia e ausência de negação real.
 * - Reconhece equivalentes portugueses em contexto explícito F1 (`painel visual F1`, `painel F1`,
 *   `painel de telemetria F1`, `painel de corrida F1`, `painel STARK PIT WALL`, `STARK PIT WALL`)
 *   e variantes fonéticas reais (`overlap`, `hover`, `ouver`, `houver lei`, `houver lay`, `haver lei`,
 *   `F um`, `F um 25`, `fum`, `FM 25`).
 */
export function normalizeF1OverlayPtUtterance(
  userMessage: string
): NormalizedF1OverlayUtterance {
  const raw = String(userMessage || '').trim();
  if (!raw) {
    return {
      norm: '',
      rawStripped: '',
      hasExplicitVisualTarget: false,
      hasRealNegation: false,
      hasAsrNaoOverlayFix: false,
      mentionsNvidia: false,
      hasRaceEngineerPhrase: false,
    };
  }

  let norm = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bj\.a\.r\.v\.i\.s\.?\b/g, 'jarvis')
    .replace(
      /^(?:(?:ei|oi|ola|o|fala|ok|ouve|escuta|por\s+favor)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|javi|djarvis|charvis|iarvis|yarvis|gervis|jervis|jarbas|garvis|darvis|harvis|arvis|travis|charles|chaves|jardins|jardim|ja\s+lhe\s+disse|ja\s+lhe|ja\s+viste|ja\s+vens|ja\s+vais|ja\s+vi|ja\s+ves|ja\s+diz|ja\s+fez|ja\s+fiz)\b[,.\s!:-]*/i,
      ''
    )
    .replace(
      /[,.\s!:-]*\b(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|javi|djarvis|charvis|iarvis|yarvis|gervis|jervis|jarbas|garvis|darvis|harvis|arvis|travis|charles|chaves|jardins|jardim)[,.\s!?:;-]*$/i,
      ''
    )
    .replace(/[,.;:!?'"()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawStripped = norm;

  // 1. Avalia negações reais ANTES de qualquer normalização fonética de "não haver lei"
  let hasAsrNaoOverlayFix = false;
  const hasExplicitGenuineNegation = F1_GENUINE_NEGATION_RE.test(norm);
  const startsWithStandaloneNao = /^nao\b/.test(norm);

  if (
    !hasExplicitGenuineNegation &&
    !startsWithStandaloneNao &&
    /\bnao\s+(?:haver|houver|ouver)\s+(?:lei|lay|ley|leis)\b/.test(norm)
  ) {
    // Só trata "não haver lei" como corrupção ASR de "na overlay" se existir ação afirmativa explícita ANTES
    const idxNao = norm.search(/\bnao\s+(?:haver|houver|ouver)\s+(?:lei|lay|ley|leis)\b/);
    const prefixBefore = idxNao > 0 ? norm.slice(0, idxNao) : '';
    if (F1_AFFIRMATIVE_ACTION_LEAD_RE.test(prefixBefore)) {
      norm = norm.replace(F1_ASR_NAO_OVERLAY_RE, 'na overlay');
      hasAsrNaoOverlayFix = true;
    }
  }

  // 2. Variantes fonéticas compostas comprovadas de "overlay"
  norm = norm
    .replace(
      /\b(?:h?over\s*ley|h?over\s*lei|h?ouver\s*lei|h?ouver\s*ley|h?over\s*lay|h?ouver\s*lay|haver\s*lei|haver\s*lay|haver\s*ley|hoverlay|houverlay|(?:h?over|h?ouver)\s*l[ae][iy]|(?:h?over|h?ouver)\s*l[ea])\b/g,
      'overlay'
    )
    .replace(/\b(o|a|ao|ou|na|no)\s+ver\s*l(?:ei|ay|ey|a|e)\b/g, '$1 overlay')
    .replace(/\b(?:ver\s*l(?:ei|ay|ey)|verla)\b/g, 'overlay')
    .replace(/\b(?:f\s+1|efe\s+um|efe\s+1)\b/g, 'f1')
    .replace(/\bformula\s+(?:um|1)\b/g, 'formula 1')
    .replace(/\bformula\s*125\b/g, 'formula 1 25')
    .replace(/\bf125\b/g, 'f1 25')
    .replace(
      /^(?:por\s+favor\s+|podes\s+|pode\s+|podias\s+|quero\s+que\s+|faz\s+o\s+favor\s+de\s+)/,
      ''
    )
    .replace(
      /\s+(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|agora|ja|pra\s+mim|para\s+mim|obrigado|obrigada)$/i,
      ''
    )
    .trim();

  // 3. Normalização contextual de "overlap", "hover", "ouver" APENAS quando existem pistas inequívocas
  // de domínio F1 / modo visual / tamanho / bloqueio (nunca sequestra frases fora de contexto).
  if (
    !/\boverlay\b/.test(norm) &&
    /\b(?:overlap|hover|ouver)\b/.test(norm) &&
    F1_OVERLAY_CONTEXT_CUE_RE.test(norm)
  ) {
    norm = norm.replace(/\b(?:overlap|hover|ouver)\b/g, 'overlay');
  }

  // 4. Normalização contextual de "F um 25", "F um", "fum", "FM 25" no domínio da overlay/painel visual/telemetria
  if (
    /\b(?:overlay|painel|telemetria|stark|pit\s*wall|modo\s+(?:compact[oa]|(?:de\s+)?corrida|race|(?:de\s+)?engenheiro|engineer))\b/.test(
      norm
    )
  ) {
    norm = norm
      .replace(/\b(?:fum|f\s+um|efe?\s*um|f\s*m|fm)\s*(2025|25)\b/g, 'f1 $1')
      .replace(/\b(d[oa]|de|visual|corrida|telemetria|painel)\s+(?:fum|f\s+um)\b/g, '$1 f1')
      .replace(/\b(?:fum|f\s+um)\b/g, 'f1');
  }

  // 5. Normalização contextual dos equivalentes portugueses explícitos de F1 / STARK PIT WALL
  // (estritamente limitados a contextos explicitamente ligados ao F1 ou STARK PIT WALL — nunca sequestra "painel solar", "painel de controlo Windows", etc.)
  const hasPortugueseVisualPanelAlias =
    /\b(?:painel\s+visual\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)|painel\s+(?:de\s+)?(?:telemetria|corrida)\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)|painel\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)|(?:painel\s+)?(?:d[oa]\s+)?stark\s+pit\s*wall|stark\s+pit\s*wall|pit\s*wall\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|stark))\b/.test(
      norm
    );

  if (hasPortugueseVisualPanelAlias) {
    norm = norm
      .replace(
        /\bpainel\s+visual\s+(?:d[oa]\s+|de\s+)?(f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\b/g,
        'overlay $1'
      )
      .replace(
        /\bpainel\s+de\s+(?:telemetria|corrida)\s+(?:d[oa]\s+|de\s+)?(f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\b/g,
        'overlay $1'
      )
      .replace(
        /\bpainel\s+(?:d[oa]\s+|de\s+)?(f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\b/g,
        'overlay $1'
      )
      .replace(
        /\b(?:painel\s+)?(?:d[oa]\s+)?stark\s+pit\s*wall\b/g,
        'overlay f1'
      )
      .replace(
        /\bpit\s*wall\s+(?:d[oa]\s+|de\s+)?(f1(?:\s*(?:20)?25)?|stark)\b/g,
        'overlay f1'
      )
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 6. Recuperação contextual da transcrição real PT-PT "já tive o painel visual F1 em modo engenheiro"
  // (APENAS no início do comando, com alvo visual explícito + modo explícito, e sem contexto de passado/erro)
  if (
    /^ja\s+tive\s+(?:a\s+|o\s+)?overlay\b/.test(norm) &&
    /\b(?:modo\s+(?:compact[oa]|(?:de\s+)?corrida|race|(?:de\s+)?engenheiro|engineer)|(?:em|para)\s+(?:o\s+)?(?:modo\s+)?(?:compact[oa]|corrida|race|engenheiro|engineer))\b/.test(
      norm
    ) &&
    !/\b(?:ontem|antes|antigamente|problema|erro|bug|aberto|aberta|ligado|ligada|vez|quando)\b/.test(
      norm
    )
  ) {
    norm = norm.replace(/^ja\s+tive\b/, 'ativa');
  }

  const mentionsNvidia =
    /\b(?:nvidia|geforce|shadow\s*play|experience|alt\s*\+?\s*z|alt\s*\+?\s*r|alt\s*\+?\s*f9|alt\s*\+?\s*f10|contador\s+de\s+fps|fps\s+da\s+nvidia|gravacao|gravar|replay|instant\s+replay|clip)\b/.test(
      norm
    );
  const hasRaceEngineerPhrase =
    /\b(?:engenheiro\s+de\s+pista|engenheiro\s+de\s+corrida|race\s+engineer|radio\s+de\s+pista|radio\s+do\s+engenheiro)\b/.test(
      norm
    );
  const hasRealNegation =
    hasExplicitGenuineNegation || /\b(?:nao|nunca|jamais|sem)\b/.test(norm);
  const hasExplicitVisualTarget =
    /\boverlay\b/.test(norm) || hasPortugueseVisualPanelAlias;

  return {
    norm,
    rawStripped,
    hasExplicitVisualTarget,
    hasRealNegation,
    hasAsrNaoOverlayFix,
    mentionsNvidia,
    hasRaceEngineerPhrase,
  };
}

/**
 * Executa uma ação validada da overlay F1 uma única vez e constrói o resultado padronizado
 * preservando confirmações rigorosamente verdadeiras (`READY`, `lifecycleState`, revisões).
 */
function executeValidatedF1OverlayActionOnce(
  acao: string,
  sanitizeFn: (text: string) => string,
  escalaPercentagem?: number
): F1OverlayVoiceInterceptResult | null {
  if (acao === 'ativar_overlay') {
    const status = starkF1OverlayManager.configure({ enabled: true });
    const modeLabelPt =
      status.config.mode === 'compact'
        ? 'compacto'
        : status.config.mode === 'engineer'
        ? 'engenheiro'
        : 'corrida';
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, {
          action: 'enable',
          modeLabelPt,
        })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'ativar_overlay',
            enabled: status.config.enabled,
            mode: status.config.mode,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (acao === 'desativar_overlay') {
    const status = starkF1OverlayManager.configure({ enabled: false });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, { action: 'disable' })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'desativar_overlay',
            enabled: false,
            f1HudPinned: false,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (
    acao === 'modo_compact' ||
    acao === 'modo_race' ||
    acao === 'modo_engineer'
  ) {
    const modeMap: Record<string, { mode: F1OverlayMode; labelPt: string }> = {
      modo_compact: { mode: 'compact', labelPt: 'compacto' },
      modo_race: { mode: 'race', labelPt: 'corrida' },
      modo_engineer: { mode: 'engineer', labelPt: 'engenheiro' },
    };
    const chosen = modeMap[acao];
    const status = starkF1OverlayManager.configure({
      enabled: true,
      mode: chosen.mode,
    });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, {
          action: 'mode',
          modeLabelPt: chosen.labelPt,
        })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao,
            enabled: status.config.enabled,
            mode: chosen.mode,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (acao === 'mover_overlay') {
    const status = starkF1OverlayManager.configure({
      enabled: true,
      locked: false,
    });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, { action: 'unlock' })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'mover_overlay',
            enabled: status.config.enabled,
            locked: false,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (acao === 'travar_overlay') {
    const status = starkF1OverlayManager.configure({ locked: true });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, { action: 'lock' })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'travar_overlay',
            locked: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (acao === 'repor_tamanho_overlay') {
    const status = starkF1OverlayManager.configure({
      scale: 1.0,
      customWidth: null,
      customHeight: null,
    });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, { action: 'reset_size' })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'repor_tamanho_overlay',
            scale: 1.0,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  if (
    acao === 'aumentar_overlay' ||
    acao === 'diminuir_overlay' ||
    acao === 'escala_overlay'
  ) {
    const curScale = starkF1OverlayManager.getStatus().config.scale || 1.0;
    let targetScale = curScale;
    if (acao === 'aumentar_overlay') {
      targetScale = Number(Math.min(1.5, curScale + 0.25).toFixed(2));
    } else if (acao === 'diminuir_overlay') {
      targetScale = Number(Math.max(0.75, curScale - 0.25).toFixed(2));
    } else if (
      typeof escalaPercentagem === 'number' &&
      Number.isFinite(escalaPercentagem)
    ) {
      const normalized =
        escalaPercentagem > 3 ? escalaPercentagem / 100 : escalaPercentagem;
      targetScale = Number(
        Math.max(0.75, Math.min(1.5, normalized)).toFixed(2)
      );
    }
    const status = starkF1OverlayManager.configure({
      scale: targetScale,
      customWidth: null,
      customHeight: null,
    });
    const pct = Math.round(status.config.scale * 100);
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, {
          action: 'scale',
          scalePct: pct,
        })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'redimensionar_overlay',
            scale: status.config.scale,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  return null;
}

/**
 * HOTFIX 02 (VOICE-02): Resolução segura, localizada e de consumo único de esclarecimentos
 * pendentes pedidos pelo próprio J.A.R.V.I.S. sobre a overlay F1.
 * - Estritamente associada à sessão (`sessionId`) e com validade temporal curta (25s).
 * - Consome uma única vez ANTES de executar; cancela perante expiração, negação, cancelamento
 *   explícito, menção a NVIDIA/engenheiro de pista ou mudança de assunto.
 * - NUNCA permite que um simples "sim" execute uma ação antiga ou indefinida.
 * - Nunca persiste em disco (reinício começa sempre limpo).
 */
export function resolvePendingF1OverlayClarification(
  userMessage: string,
  sessionId?: string | null,
  sanitizeFn: (text: string) => string = (t) => t,
  nowMs = Date.now()
): F1OverlayVoiceInterceptResult | null {
  const sid = normalizeOverlayClarificationSessionId(sessionId);
  const pending = getPendingF1OverlayClarification(sid, nowMs);
  if (!pending) return null;

  const parsed = normalizeF1OverlayPtUtterance(userMessage);
  const clean = parsed.norm;
  if (!clean) return null;

  // 1. Se o operador mudou para NVIDIA ou Engenheiro de Pista, cancela o esclarecimento F1 Overlay e liberta o fluxo normal
  if (parsed.mentionsNvidia || parsed.hasRaceEngineerPhrase) {
    clearPendingF1OverlayClarification(sid);
    return null;
  }

  // 2. Cancelamento explícito ou negação real -> consome e cancela sem executar
  if (
    parsed.hasRealNegation ||
    /^(?:nao|cancel(?:a|ar|e)|esquece|deixa(?:\s+estar)?|nada|nenhum|nenhuma|par(?:a|ar|e)|aborta(?:r)?)$/.test(
      clean
    )
  ) {
    clearPendingF1OverlayClarification(sid);
    return {
      reply: sanitizeFn(
        'Entendido, chefe. Pedido da overlay F1 cancelado; nenhuma alteração foi feita.'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 3. "Sim" isolado NUNCA executa ação antiga ou indefinida -> consome e recusa com segurança
  if (
    /^(?:sim|ok|okay|claro|afirmativo|confirmo|pode\s+ser|faz|faz\s+isso|exato|certo|isso)$/.test(
      clean
    )
  ) {
    clearPendingF1OverlayClarification(sid);
    return {
      reply: sanitizeFn(
        'Chefe, uma confirmação isolada não indica qual a ação na overlay F1. Diga explicitamente se pretende ativar, desativar ou escolher um modo.'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 4. Se for uma pergunta ou mudança clara de assunto (combustível, pneus, horas, abrir outro programa, etc.) -> cancela pendente e liberta fluxo global!
  if (
    /\b(?:combustivel|gasolina|pneus|volta|voltas|diferenca|gap|safety\s*car|bateria|ers|temperatura|horas|tempo|clima|meteo|musica|spotify|youtube|discord|steam|timer|alarme|tarefa|lembrete|finalizar\s+a\s+corrida)\b/.test(
      clean
    )
  ) {
    clearPendingF1OverlayClarification(sid);
    return null;
  }

  // Remove prefixos naturais de resposta em PT-PT ("por pretendo ativar", "pretendo ativar", "quero modo engenheiro", etc.)
  const replyCore = clean
    .replace(
      /^(?:(?:por|pois|entao|ora|eu)\s+)*(?:(?:pretendo|quero|queria|gostava\s+de|prefiro|escolho|e\s+para|para)\s+)*(?:(?:colocar|mudar|alterar|por|meter|passar)\s+(?:para\s+|em\s+)?)?(?:(?:o|a)\s+)?/,
      ''
    )
    .replace(/\s+(?:a\s+overlay(?:\s+f1(?:\s*(?:20)?25)?)?|o\s+painel(?:\s+f1)?|por\s+favor|chefe)$/g, '')
    .trim();

  let resolvedAction: string | null = null;
  let resolvedScalePct: number | undefined;

  if (pending.kind === 'overlay_target') {
    if (
      /^(?:(?:a\s+)?(?:overlay\s+)?(?:d[oa]\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|telemetria|stark(?:\s+pit\s*wall)?|pit\s*wall)|f1(?:\s*(?:20)?25)?|telemetria)$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'ativar_overlay';
    }
  } else {
    // Escolha de modo (compacto / corrida / engenheiro)
    if (
      /^(?:(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:engenheiro|engineer)|ativ(?:a|ar|e)\s+(?:o\s+)?modo\s+(?:de\s+)?(?:engenheiro|engineer))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'modo_engineer';
    } else if (
      /^(?:(?:em\s+)?(?:modo\s+)?compact[oa]|ativ(?:a|ar|e)\s+(?:o\s+)?modo\s+compact[oa])$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'modo_compact';
    } else if (
      /^(?:(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:corrida|race)|ativ(?:a|ar|e)\s+(?:o\s+)?modo\s+(?:de\s+)?(?:corrida|race))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'modo_race';
    } else if (
      /^(?:ativ(?:a|ar|e|o)|lig(?:a|ar|ue|o)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|inici(?:a|ar|e))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'ativar_overlay';
    } else if (
      /^(?:desativ(?:a|ar|e|o)|deslig(?:a|ar|ue|o)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|recolh(?:e|er|a)|encerr(?:a|ar|e))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'desativar_overlay';
    } else if (
      /^(?:desbloque(?:ia|ar|ie)|destrav(?:a|ar|e)|mov(?:e|er|a)|permit(?:e|ir|a)\s+mover|reposicion(?:a|ar|e))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'mover_overlay';
    } else if (/^(?:bloque(?:ia|ar|ie)|trav(?:a|ar|e)|fix(?:a|ar|e))$/.test(replyCore)) {
      resolvedAction = 'travar_overlay';
    } else if (
      /^(?:repo(?:e|r|nha)(?:\s+(?:o\s+)?tamanho)?|restaur(?:a|ar|e)(?:\s+(?:o\s+)?tamanho)?|reset(?:\s+tamanho)?|tamanho\s+(?:original|padrao))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'repor_tamanho_overlay';
    } else if (/^(?:aument(?:a|ar|e)|ampli(?:a|ar|e)|maior)$/.test(replyCore)) {
      resolvedAction = 'aumentar_overlay';
    } else if (
      /^(?:diminu(?:i|ir|a|e)|reduz(?:a|ir|e|i)?|menor|encolh(?:e|er|a))$/.test(
        replyCore
      )
    ) {
      resolvedAction = 'diminuir_overlay';
    } else {
      const pctMatch = replyCore.match(
        /^(?:(?:tamanho|escala|para|em)\s+)?(75|100|125|150)\s*(?:%(?=$|\s)|por\s*cento\b)?$/
      );
      if (pctMatch) {
        resolvedAction = 'escala_overlay';
        resolvedScalePct = Number(pctMatch[1]);
      }
    }
  }

  // Se o operador disse algo fora das opções esperadas -> trata como mudança de assunto, limpa pendente e devolve ao fluxo normal
  if (!resolvedAction || !pending.allowedActions.includes(resolvedAction)) {
    clearPendingF1OverlayClarification(sid);
    return null;
  }

  // Consumo único OBRIGATÓRIO antes da execução (nunca pode disparar duas vezes)
  clearPendingF1OverlayClarification(sid);
  return executeValidatedF1OverlayActionOnce(
    resolvedAction,
    sanitizeFn,
    resolvedScalePct
  );
}

/**
 * Interceptador Determinístico e Seguro de Comandos Naturais de Voz para a STARK F1 OVERLAY (F1.4-C2 Hotfix 02).
 * - Separação estrita entre NVIDIA OVERLAY, Engenheiro de Pista (`F1.RACE_ENGINEER`) e STARK F1 OVERLAY.
 * - Normalização contextual PT-PT para `overlay` e equivalentes portugueses (`painel visual F1`, `painel F1`,
 *   `painel de telemetria F1`, `painel de corrida F1`, `STARK PIT WALL`) + variantes fonéticas reais
 *   (`overlap`, `hover`, `ouver`, `houver lei`, `houver lay`, `haver lei`, `F um`, `F um 25`, `fum`, `FM 25`).
 * - Preservação rigorosa de negações reais e registo de contexto pendente curto (25s) quando pede esclarecimento.
 * - Confirmações verbais honestas consoante `lifecycleState` (nunca confirma sucesso antes de READY).
 */
export function matchF1OverlayVoiceCommand(
  userMessage: string,
  sanitizeFn: (text: string) => string = (t) => t,
  options?: { sessionId?: string | null; nowMs?: number }
): F1OverlayVoiceInterceptResult | null {
  const parsed = normalizeF1OverlayPtUtterance(userMessage);
  const norm = parsed.norm;
  if (!norm) return null;

  // 0. PROTEÇÃO ABSOLUTA NVIDIA:
  if (parsed.mentionsNvidia) {
    return null;
  }

  // 1. Guarda de Negação Real, Relato de Erro/Passado ou Perguntas do Engenheiro de Pista / Telemetria do Sistema:
  if (
    parsed.hasRealNegation ||
    /\b(?:ja\s+tive|ontem|antigamente|problema|erro|bug|falha|aconteceu|porque\s+e\s+que|o\s+que\s+e|explica(?:r)?|como\s+est(?:a|ao)|qual\s+e|quais\s+sao|quanto\s+(?:falta|temos|combustivel)|devo\s+parar|posso\s+usar|que\s+modo\s+de\s+(?:bateria|ers|energia)|temperatura\s+dos\s+pneus|diferenca\s+para\s+o\s+carro|bateria\s+ers|telemetria\s+do\s+(?:sistema|pc|computador|processador|windows|hardware))\b/.test(
      norm
    )
  ) {
    return null;
  }

  // Separação estrita: frases de "engenheiro de pista / race engineer" sem menção explícita a overlay visual não são intercetadas
  if (parsed.hasRaceEngineerPhrase && !parsed.hasExplicitVisualTarget) {
    return null;
  }

  const mentionsExplicitOverlay = /\boverlay\b/.test(norm);

  // 2. Comandos que exigem menção explícita ao alvo visual ("overlay" ou equivalentes PT-PT F1 normalizados)
  // Garante 100% de separação entre Overlay visual e Engenheiro de Pista por voz (`F1.RACE_ENGINEER`).
  if (mentionsExplicitOverlay) {
    // 2A. Modo COMPACTO
    if (
      /\b(?:modo\s+compact[oa]|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?compact[oa]|para\s+(?:o\s+)?(?:modo\s+)?compact[oa])\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|troc(?:a|ar|ue)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('modo_compact', sanitizeFn);
    }

    // 2B. Modo CORRIDA (RACE)
    if (
      /\b(?:modo\s+(?:de\s+)?(?:corrida|race)|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:corrida|race)|para\s+(?:o\s+)?(?:modo\s+)?(?:de\s+)?(?:corrida|race))\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|troc(?:a|ar|ue)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('modo_race', sanitizeFn);
    }

    // 2C. Modo ENGENHEIRO (ENGINEER) — apenas quando menciona explicitamente overlay/painel visual F1!
    if (
      /\b(?:modo\s+(?:de\s+)?(?:engenheiro|engineer)|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:engenheiro|engineer)|para\s+(?:o\s+)?(?:modo\s+)?(?:de\s+)?(?:engenheiro|engineer))\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|troc(?:a|ar|ue)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('modo_engineer', sanitizeFn);
    }

    // 2C-AMBIG. Pedido explícito de mudança de modo SEM indicar qual modo -> pede esclarecimento e regista contexto curto!
    if (
      /\b(?:mud(?:a|ar|e)|alter(?:a|ar|e)|troc(?:a|ar|ue)|escolh(?:e|er|a)|defin(?:e|ir|a))\s+(?:o\s+)?modo\b/.test(
        norm
      ) &&
      !/\b(?:compact[oa]|corrida|race|engenheiro|engineer)\b/.test(norm)
    ) {
      setPendingF1OverlayClarification({
        sessionId: options?.sessionId,
        kind: 'mode_choice',
        allowedActions: ['modo_compact', 'modo_race', 'modo_engineer'],
        promptReason: 'missing_overlay_mode_choice',
        nowMs: options?.nowMs,
      });
      return {
        reply: sanitizeFn(
          'Chefe, identifiquei a overlay F1 25. Pretende o modo compacto, corrida ou engenheiro?'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 2D. Redimensionamento por Voz da Overlay
    const scalePresetMatch = norm.match(
      /\b(75|100|125|150)\s*(?:%(?=$|\s)|por\s*cento\b)/
    );
    if (
      scalePresetMatch &&
      /\b(?:tamanho|escala|redimension(?:a|ar|e)|coloc(?:a|ar|ue)|mud(?:a|ar|e)|defin(?:e|ir|a)|ponh(?:a|e)|poe|overlay)\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce(
        'escala_overlay',
        sanitizeFn,
        Number(scalePresetMatch[1])
      );
    }

    if (
      /\b(?:aument(?:a|ar|e)|ampli(?:a|ar|e)|maior)\b/.test(norm) &&
      /\b(?:overlay|tamanho|escala)\b/.test(norm)
    ) {
      return executeValidatedF1OverlayActionOnce('aumentar_overlay', sanitizeFn);
    }

    if (
      /\b(?:diminu(?:i|ir|a|e)|reduz(?:a|ir|e|i)?|menor|encolh(?:e|er|a))\b/.test(
        norm
      ) &&
      /\b(?:overlay|tamanho|escala)\b/.test(norm)
    ) {
      return executeValidatedF1OverlayActionOnce('diminuir_overlay', sanitizeFn);
    }

    // REPOR TAMANHO: restaura escala 100% e dimensões de referência SEM alterar posição, modo ou tema!
    if (
      /\b(?:repo(?:e|r|nha)|restaur(?:a|ar|e)|reset(?:a|ar)?|padr(?:ao|oes)|original)\b/.test(
        norm
      ) &&
      /\b(?:tamanho|escala|dimens(?:ao|oes)|overlay)\b/.test(norm)
    ) {
      return executeValidatedF1OverlayActionOnce(
        'repor_tamanho_overlay',
        sanitizeFn
      );
    }

    // 2E. Travar / Bloquear Posição da Overlay (Click-Through)
    if (
      /^(?:trav(?:a|ar|e)|fix(?:a|ar|e)|bloque(?:ia|ar|ie)|prend(?:e|er|a))\s+(?:a\s+|o\s+)?(?:posicao\s+da\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida))?)$/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('travar_overlay', sanitizeFn);
    }

    // 2F. Destravar / Desbloquear / Permitir Mover a Overlay
    if (
      /^(?:(?:permit(?:e|ir|a)|deix(?:a|ar|e)|libert(?:a|ar|e))\s+(?:mover|arrastar|reposicionar|editar)\s+|(?:destrav(?:a|ar|e)|desbloque(?:ia|ar|ie)|libert(?:a|ar|e)|mov(?:e|er|a)|arrast(?:a|ar|e)|reposicion(?:a|ar|e))\s+)(?:a\s+|o\s+)?(?:posicao\s+da\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida))?)(?:\s+para\s+(?:mover|reposicionar|redimensionar))?$/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('mover_overlay', sanitizeFn);
    }
  }

  // 3. Ativar STARK F1 OVERLAY
  const isExplicitOverlayActivation =
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e)|coloc(?:a|ar|ue)|poe|ponh(?:a|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|stark\s+overlay(?:\s+(?:d[oa]\s+|de\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25))?|overlay(?:\s+stark)?\s+(?:d[oa]\s+|de\s+|no\s+|na\s+|o\s+|a\s+|ao\s+|para\s+o\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25|telemetria(?:\s+(?:d[oa]\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?))?|pista|corrida|carro|jogo))(?:\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista))?$/.test(
      norm
    );

  const isTelemetryOverGameActivation =
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e)|coloc(?:a|ar|ue)|poe|ponh(?:a|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:overlay\s+de\s+)?telemetria(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro))?\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista)$/.test(
      norm
    );

  if (isExplicitOverlayActivation || isTelemetryOverGameActivation) {
    return executeValidatedF1OverlayActionOnce('ativar_overlay', sanitizeFn);
  }

  // 4. Desativar STARK F1 OVERLAY
  const isExplicitOverlayDeactivation =
    /^(?:desativ(?:a|ar|e|o|ou)|deslig(?:a|ar|ue|o|ou)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|stark\s+overlay(?:\s+(?:d[oa]\s+|de\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25))?|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+|no\s+|na\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25|telemetria(?:\s+(?:d[oa]\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?))?|pista|corrida|carro|jogo))?)(?:\s+(?:sobre|d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista))?$/.test(
      norm
    );

  const isTelemetryOverGameDeactivation =
    /^(?:desativ(?:a|ar|e|o|ou)|deslig(?:a|ar|ue|o|ou)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:overlay\s+de\s+)?telemetria(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro))?\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista)$/.test(
      norm
    );

  if (isExplicitOverlayDeactivation || isTelemetryOverGameDeactivation) {
    return executeValidatedF1OverlayActionOnce('desativar_overlay', sanitizeFn);
  }

  // 4B. Guarda de Ambiguidade para "ativa a overlay" / "abre a overlay" sem especificar F1 nem NVIDIA
  if (
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a))\s+(?:(?:a|o|ao|ou|na|no)\s+)?overlay$/.test(
      norm
    )
  ) {
    const curStatus = starkF1OverlayManager.getStatus();
    if (curStatus.telemetryActive || curStatus.config.enabled) {
      return executeValidatedF1OverlayActionOnce('ativar_overlay', sanitizeFn);
    }

    setPendingF1OverlayClarification({
      sessionId: options?.sessionId,
      kind: 'overlay_target',
      allowedActions: ['ativar_overlay'],
      promptReason: 'ambiguous_f1_vs_nvidia_overlay',
      nowMs: options?.nowMs,
    });
    return {
      reply: sanitizeFn(
        'Chefe, pretende ativar a overlay F1 25 de telemetria ou o painel da NVIDIA?'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 4C. Proteção Anti-Desvio para F1.RACE_ENGINEER quando a frase identifica inequivocamente a Overlay F1:
  if (
    mentionsExplicitOverlay &&
    /\b(?:f1|formula\s*1|(?:20)?25|telemetria|stark|compact[oa]|corrida|race|engenheiro|engineer|tamanho|escala|mover|bloque(?:ia|ar|ie)|desbloque(?:ia|ar|ie)|trav(?:a|ar|e)|destrav(?:a|ar|e))\b/.test(
      norm
    )
  ) {
    if (
      /^(?:desativ(?:o|ou)|deslig(?:o|ou))\b/.test(norm) ||
      /\b(?:desativ(?:a|ar|e)|deslig(?:a|ar|ue)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('desativar_overlay', sanitizeFn);
    }

    if (
      /^(?:ativ(?:o|ou)|lig(?:o|ou))\b/.test(norm) ||
      /\b(?:ativ(?:a|ar|e)|lig(?:a|ar|ue)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e))\b/.test(
        norm
      )
    ) {
      return executeValidatedF1OverlayActionOnce('ativar_overlay', sanitizeFn);
    }

    setPendingF1OverlayClarification({
      sessionId: options?.sessionId,
      kind: 'general_action',
      allowedActions: ALL_F1_OVERLAY_ACTIONS,
      promptReason: 'overlay_identified_action_unclear',
      nowMs: options?.nowMs,
    });
    return {
      reply: sanitizeFn(
        'Chefe, identifiquei a overlay F1 25, mas não compreendi a ação. Pretende ativar, desativar, mudar de modo, desbloquear ou ajustar o tamanho?'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 5. Mostrar Telemetria F1
  if (
    /^(?:mostr(?:a|ar|e)|abr(?:e|ir|a)|exib(?:e|ir|a)|ativ(?:a|ar|e)|projet(?:a|ar|e)|lig(?:a|ar|ue))\s+(?:a\s+|o\s+)?(?:painel\s+de\s+)?telemetria\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro)$/.test(
      norm
    )
  ) {
    const status = starkF1OverlayManager.configure({ enabled: true });
    const modeLabelPt =
      status.config.mode === 'compact'
        ? 'compacto'
        : status.config.mode === 'engineer'
        ? 'engenheiro'
        : 'corrida';
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, {
          action: 'enable',
          modeLabelPt,
        })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'mostrar_telemetria_f1',
            enabled: status.config.enabled,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  // 6. Esconder Telemetria F1
  if (
    /^(?:escond(?:e|er|a)|ocult(?:a|ar|e)|fech(?:a|ar|e)|desativ(?:a|ar|e)|recolh(?:e|er|a)|deslig(?:a|ar|ue))\s+(?:a\s+|o\s+)?(?:painel\s+de\s+)?telemetria\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro)$/.test(
      norm
    )
  ) {
    const status = starkF1OverlayManager.configure({ enabled: false });
    return {
      reply: sanitizeFn(
        buildTruthfulF1OverlayReply(status, { action: 'disable' })
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'esconder_telemetria_f1',
            enabled: false,
            f1HudPinned: false,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  return null;
}


