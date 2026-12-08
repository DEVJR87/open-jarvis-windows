import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildF1TelemetryApiSnapshot,
  f1TelemetryState,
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

export interface F1OverlayConfig {
  enabled: boolean;
  mode: F1OverlayMode;
  theme: F1OverlayTheme;
  locked: boolean; // true = Click-Through (WS_EX_TRANSPARENT), false = Arrastável com o rato
  opacity: number; // 0.35 .. 1.0
  scale: number; // 0.75 .. 1.50
  x: number; // -3840 .. 7680
  y: number; // 0 .. 4320
  autoHideWhenInactive: boolean;
  ecoMode: boolean;
}

export interface F1OverlayStatus {
  supported: boolean;
  platform: string;
  running: boolean;
  ready: boolean;
  pid: number | null;
  config: F1OverlayConfig;
  telemetryActive: boolean;
  consecutiveFailures: number;
  circuitTripped: boolean;
  lastError: string | null;
  lastUpdatedAtMs: number;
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
}

const ALLOWED_MODES = new Set<F1OverlayMode>(['compact', 'race', 'engineer']);
const ALLOWED_THEMES = new Set<F1OverlayTheme>([
  'cyan',
  'gold',
  'crimson',
  'emerald',
]);

const DEFAULT_OVERLAY_CONFIG: F1OverlayConfig = {
  enabled: false, // OBRIGATÓRIO: Desativado por defeito (fail-closed)
  mode: 'race',
  theme: 'cyan',
  locked: true,
  opacity: 0.9,
  scale: 1.0,
  x: 40,
  y: 40,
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
  const nextThemeRaw =
    typeof patch.theme === 'string'
      ? (patch.theme.trim().toLowerCase() as F1OverlayTheme)
      : current.theme;

  return {
    enabled:
      typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    mode: ALLOWED_MODES.has(nextModeRaw) ? nextModeRaw : current.mode,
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
    y: Math.round(clampNumber(patch.y, 0, 4320, current.y)),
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
  const cars = isLive ? buildReadOnlyF1OverlayActiveCars(nowMs) : [];
  const mapSnap = buildF1TrackMapSnapshot(nowMs, f1TelemetryState);
  const effectiveTrackId = mapSnap.trackId ?? f1TelemetryState.trackId ?? null;

  return {
    type: 'telemetry',
    active: isLive,
    position: isLive ? f1TelemetryState.position : 0,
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
    lastRadioText: isLive
      ? String(f1TelemetryState.lastEnqueuedAlertText || '').slice(0, 140)
      : '',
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

    return {
      supported: this.isSupported(),
      platform: process.platform,
      running: Boolean(this.psProc && !this.psProc.killed),
      ready: this.isWorkerReady,
      pid:
        this.psProc && !this.psProc.killed && typeof this.psProc.pid === 'number'
          ? this.psProc.pid
          : null,
      config: { ...this.config },
      telemetryActive,
      consecutiveFailures: this.consecutiveFailures,
      circuitTripped: this.circuitTripped,
      lastError: this.lastError,
      lastUpdatedAtMs: this.lastUpdatedAtMs,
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

    if (typeof effectivePatch.theme === 'string') {
      const cleanTheme = effectivePatch.theme.trim().toLowerCase() as F1OverlayTheme;
      if (ALLOWED_THEMES.has(cleanTheme)) {
        this.hasExplicitSessionTheme = true;
      }
    } else if (
      effectivePatch.theme === undefined &&
      !this.hasExplicitSessionTheme
    ) {
      // Antes de o HUD sincronizar explicitamente o tema na sessão atual,
      // lê jarvis-memory.json (Local ou Vault Windows 11) em modo somente-leitura.
      // Assim que o HUD envia o tema ativo (ex.: Mark 85 Gold / Crimson F1),
      // gravações posteriores em disco nunca revertem o tema ativo para Cyan.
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

    this.config = sanitizeF1OverlayConfigPatch(this.config, effectivePatch);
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
      }
      return this.getStatus();
    }

    if (!this.config.enabled) {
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
      this.sendConfigToWorker();
      this.pushTrackMapGeometryNow(true);
      this.pushTelemetryNow(true);
    }

    return this.getStatus();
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
          const line = rawLine.trim();
          if (!line) continue;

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
          } else if (line.startsWith('POS:')) {
            const coords = line.slice(4).split(',');
            if (coords.length === 2) {
              const nx = Number(coords[0]);
              const ny = Number(coords[1]);
              if (Number.isFinite(nx) && Number.isFinite(ny)) {
                this.config.x = Math.round(clampNumber(nx, -3840, 7680, this.config.x));
                this.config.y = Math.round(clampNumber(ny, 0, 4320, this.config.y));
                this.lastUpdatedAtMs = Date.now();
              }
            }
          } else if (line.startsWith('ERR:')) {
            const rawWorkerErr = line.slice(4).trim();
            this.lastError =
              sanitizeOverlayDiagnosticMessage(rawWorkerErr) ||
              'Erro reportado pelo motor WPF da Overlay F1.';
            this.lastUpdatedAtMs = Date.now();
          } else if (line.startsWith('DIAG:')) {
            const rawDiag = sanitizeOverlayDiagnosticMessage(line.slice(5).trim());
            if (rawDiag) {
              console.warn(`[STARK F1 OVERLAY DIAG] ${rawDiag}`);
            }
          }
        }
      });

      child.on('exit', (code, signal) => {
        if (this.psProc !== child) return;
        const wasReady = this.isWorkerReady;
        const operatorRequestedStop = this.isStoppingRequested || !this.config.enabled;
        this.psProc = null;
        this.isWorkerReady = false;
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
              `Overlay F1 pausada por segurança após ${this.consecutiveFailures} falhas consecutivas (${reason}).${extraDetail}`
            );
          } else {
            // Desativa enabled para não criar ciclo infinito de reinício, mas preserva lastError visível no HUD
            this.config.enabled = false;
            this.lastError = sanitizeOverlayDiagnosticMessage(
              `A janela nativa da Overlay F1 encerrou inesperadamente (${reason}).${extraDetail}`
            );
          }
        }
        this.lastUpdatedAtMs = Date.now();
      });

      child.on('error', (err) => {
        if (this.psProc !== child) return;
        this.psProc = null;
        this.isWorkerReady = false;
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
 * Interceptador Determinístico e Seguro de Comandos Naturais de Voz para a STARK F1 OVERLAY V1 (Fase 2B + HOTFIX 01 + Fase 3 Hotfix 01).
 * - Separação estrita entre NVIDIA OVERLAY (Alt+Z/FPS/ShadowPlay) e STARK F1 OVERLAY (F1 / F1 25 / F1 2025 / Pista / Telemetria sobre o jogo).
 * - Normalização resiliente a pontuação intermédia e homófonos PT-PT da Web Speech API no Windows 11.
 * - Regra estrita: mudanças de modo ("modo compacto", "modo corrida", "modo engenheiro") exigem menção explícita a "overlay".
 * - Nunca executa texto livre em PowerShell; apenas mapeia intenções explícitas para `starkF1OverlayManager.configure(...)`.
 * - Nunca colide com perguntas de telemetria do Engenheiro de Corrida ("como estão os meus pneus?", "que modo de bateria?")
 *   nem com comandos de telemetria de hardware do PC ("mostra a telemetria do sistema").
 */
export function matchF1OverlayVoiceCommand(
  userMessage: string,
  sanitizeFn: (text: string) => string = (t) => t
): F1OverlayVoiceInterceptResult | null {
  const raw = String(userMessage || '').trim();
  if (!raw) return null;

  // 1. Normaliza diacríticos, preserva atalhos alt+z/r/f9/f10, limpa pontuação intermédia da Web Speech API
  // e normaliza variações fonéticas reais observadas no Windows 11 PT-PT:
  // - "overley", "overlei", "hover lei", "hover lay", "ouverlei", "ouverley", "hoverlay", "over lay", "over lei" -> "overlay"
  // - "f 1", "efe um", "efe 1" -> "f1" | "formula um" -> "formula 1" | "formula 125" -> "formula 1 25" | "f125" -> "f1 25"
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
    .trim()
    .replace(
      /\b(?:h?over\s*ley|h?over\s*lei|h?ouver\s*lei|h?ouver\s*ley|h?over\s*lay|h?ouver\s*lay|hoverlay|houverlay|(?:h?over|h?ouver)\s*l[ae][iy]|(?:h?over|h?ouver)\s*l[ea])\b/g,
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

  if (!norm) return null;

  // Normalização fonética contextual estritamente restrita ao domínio da Overlay / Telemetria:
  // No Windows 11 PT-PT, "F1 25" ("efe um vinte e cinco") é frequentemente transcrito como "Fum 25" ou "F um 25",
  // e "F1" isolado como "F um" ou "Fum".
  // Aplicado APENAS quando a frase já contém "overlay" ou "telemetria", preservando todos os outros comandos.
  if (/\b(?:overlay|telemetria)\b/.test(norm)) {
    norm = norm
      .replace(/\b(?:fum|f\s+um|efe?\s*um)\s*(2025|25)\b/g, 'f1 $1')
      .replace(/\b(d[oa]|de)\s+(?:fum|f\s+um)\b/g, '$1 f1')
      .replace(/\b(?:fum|f\s+um)\b/g, 'f1');
  }

  // 0. PROTEÇÃO ABSOLUTA NVIDIA:
  // Qualquer comando que mencione explicitamente NVIDIA, GeForce, ShadowPlay, FPS da placa, Gravação ou Replay
  // NUNCA é interceptado pela STARK F1 OVERLAY e segue intacto para a automação NVIDIA existente.
  if (
    /\b(?:nvidia|geforce|shadow\s*play|experience|alt\s*\+?\s*z|alt\s*\+?\s*r|alt\s*\+?\s*f9|alt\s*\+?\s*f10|contador\s+de\s+fps|fps\s+da\s+nvidia|gravacao|gravar|replay|instant\s+replay|clip)\b/.test(
      norm
    )
  ) {
    return null;
  }

  // 1. Guarda de Negação ou Perguntas do Engenheiro de Pista / Telemetria do Sistema:
  // Nunca executa se houver negação ("não", "nunca", "sem") ou se for pergunta de diagnóstico de corrida/sistema.
  if (
    /\b(?:nao|nunca|jamais|sem)\b/.test(norm) ||
    /\b(?:como\s+est(?:a|ao)|qual\s+e|quais\s+sao|quanto\s+(?:falta|temos|combustivel)|devo\s+parar|posso\s+usar|que\s+modo\s+de\s+(?:bateria|ers|energia)|temperatura\s+dos\s+pneus|diferenca\s+para\s+o\s+carro|bateria\s+ers|telemetria\s+do\s+(?:sistema|pc|computador|processador|windows|hardware))\b/.test(
      norm
    )
  ) {
    return null;
  }

  const mentionsExplicitOverlay = /\boverlay\b/.test(norm);

  // 2. Comandos que exigem menção explícita a "overlay" (Modos, Travar/Mover e Redimensionamento)
  // Regra estrita: "modo engenheiro" / "modo corrida" / "modo compacto" só alteram a overlay quando a frase menciona explicitamente "overlay".
  if (mentionsExplicitOverlay) {
    // 2A. Modo COMPACTO ("Jarvis, overlay modo compacto", "Jarvis, coloca a overlay em modo compacto", "Jarvis, coloca a overlay F1 em modo compacto")
    if (
      /\b(?:modo\s+compact[oa]|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?compact[oa]|para\s+(?:o\s+)?(?:modo\s+)?compact[oa])\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({
        enabled: true,
        mode: 'compact',
      });
      return {
        reply: sanitizeFn(
          'Copiado, chefe! Overlay F1 configurada e ativa em modo compacto.'
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'modo_compact',
              enabled: true,
              mode: 'compact',
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    // 2B. Modo CORRIDA (RACE) ("Jarvis, overlay modo corrida", "Jarvis, coloca a overlay em modo corrida")
    if (
      /\b(?:modo\s+(?:de\s+)?(?:corrida|race)|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:corrida|race)|para\s+(?:o\s+)?(?:modo\s+)?(?:de\s+)?(?:corrida|race))\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({
        enabled: true,
        mode: 'race',
      });
      return {
        reply: sanitizeFn(
          'Pronto, chefe! Overlay F1 em modo corrida com pneus, combustível e bateria ERS na tela.'
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'modo_race',
              enabled: true,
              mode: 'race',
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    // 2C. Modo ENGENHEIRO (ENGINEER) ("Jarvis, overlay modo engenheiro", "Jarvis, coloca a overlay em modo engenheiro")
    if (
      /\b(?:modo\s+(?:de\s+)?(?:engenheiro|engineer)|overlay\s+(?:(?:stark\s+)?(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+)?(?:em\s+)?(?:modo\s+)?(?:de\s+)?(?:engenheiro|engineer)|para\s+(?:o\s+)?(?:modo\s+)?(?:de\s+)?(?:engenheiro|engineer))\b/.test(
        norm
      ) &&
      /\b(?:overlay|coloc(?:a|ar|ue)|mud(?:a|ar|e)|alter(?:a|ar|e)|defin(?:e|ir|a)|ponh(?:a|e)|poe|por|ativ(?:a|ar|e)|mostr(?:a|ar|e)|us(?:a|ar|e)|em\s+modo|modo)\b/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({
        enabled: true,
        mode: 'engineer',
      });
      return {
        reply: sanitizeFn(
          'Afirmativo, chefe! Overlay F1 em modo engenheiro completo ativada.'
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'modo_engineer',
              enabled: true,
              mode: 'engineer',
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    // 2D. Redimensionamento por Voz da Overlay ("aumenta a overlay", "diminui a overlay", "overlay a 125 por cento", "repõe o tamanho da overlay")
    const scalePresetMatch = norm.match(/\b(75|100|125|150)\s*(?:%|por\s*cento)\b/);
    if (
      scalePresetMatch &&
      /\b(?:tamanho|escala|redimension(?:a|ar|e)|coloc(?:a|ar|ue)|mud(?:a|ar|e)|defin(?:e|ir|a)|overlay)\b/.test(
        norm
      )
    ) {
      const pct = Number(scalePresetMatch[1]);
      const nextScale = Number((pct / 100).toFixed(2));
      const status = starkF1OverlayManager.configure({ scale: nextScale });
      return {
        reply: sanitizeFn(
          `Tamanho da overlay F1 ajustado para ${pct}%, chefe.`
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

    if (
      /\b(?:aument(?:a|ar|e)|ampli(?:a|ar|e)|maior)\b/.test(norm) &&
      /\b(?:overlay|tamanho|escala)\b/.test(norm)
    ) {
      const curScale = starkF1OverlayManager.getStatus().config.scale || 1.0;
      const nextScale = Number(Math.min(1.5, curScale + 0.25).toFixed(2));
      const status = starkF1OverlayManager.configure({ scale: nextScale });
      const pct = Math.round(status.config.scale * 100);
      return {
        reply: sanitizeFn(`Overlay F1 ampliada para ${pct}%, chefe.`),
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

    if (
      /\b(?:diminu(?:i|ir|a)|reduz(?:a|ir|e)?|menor)\b/.test(norm) &&
      /\b(?:overlay|tamanho|escala)\b/.test(norm)
    ) {
      const curScale = starkF1OverlayManager.getStatus().config.scale || 1.0;
      const nextScale = Number(Math.max(0.75, curScale - 0.25).toFixed(2));
      const status = starkF1OverlayManager.configure({ scale: nextScale });
      const pct = Math.round(status.config.scale * 100);
      return {
        reply: sanitizeFn(`Overlay F1 reduzida para ${pct}%, chefe.`),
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

    if (
      /\b(?:repo(?:e|r|nha)|restaur(?:a|ar|e)|reset(?:a|ar)?|padr(?:ao|oes)|original)\b/.test(
        norm
      ) &&
      /\b(?:tamanho|escala|overlay)\b/.test(norm)
    ) {
      const status = starkF1OverlayManager.configure({
        scale: 1.0,
        x: 40,
        y: 40,
      });
      return {
        reply: sanitizeFn(
          'Tamanho e posição da overlay F1 repostos para 100%, chefe.'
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

    // 2E. Travar / Destravar Posição da Overlay (Click-Through vs Mover)
    if (
      /^(?:trav(?:a|ar|e)|fix(?:a|ar|e)|bloque(?:ia|ar|ie))\s+(?:a\s+|o\s+)?(?:posicao\s+da\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida))?)$/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({ locked: true });
      return {
        reply: sanitizeFn(
          'Posição da overlay F1 travada em modo click-through.'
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

    if (
      /^(?:destrav(?:a|ar|e)|desbloque(?:ia|ar|ie)|mov(?:e|er|a)|reposicion(?:a|ar|e))\s+(?:a\s+|o\s+)?(?:posicao\s+da\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida))?)(?:\s+para\s+mover)?$/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({
        enabled: true,
        locked: false,
      });
      return {
        reply: sanitizeFn(
          'Overlay F1 desbloqueada para reposicionamento. Arraste-a com o rato e diga trava a overlay quando terminar.'
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'mover_overlay',
              enabled: true,
              locked: false,
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }
  }

  // 3. Ativar STARK F1 OVERLAY ("Jarvis, ativa a overlay do F1 25.", "Jarvis, ativa ou hover lei do F um 25.", "Jarvis, liga a overlay da Fórmula 1.")
  const isExplicitOverlayActivation =
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e)|coloc(?:a|ar|ue)|poe|ponh(?:a|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|stark\s+overlay(?:\s+(?:d[oa]\s+|de\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25))?|overlay(?:\s+stark)?\s+(?:d[oa]\s+|de\s+|no\s+|na\s+|o\s+|a\s+|ao\s+|para\s+o\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25|telemetria(?:\s+(?:d[oa]\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?))?|pista|corrida|carro|jogo))(?:\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista))?$/.test(
      norm
    );

  const isTelemetryOverGameActivation =
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e)|coloc(?:a|ar|ue)|poe|ponh(?:a|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:overlay\s+de\s+)?telemetria(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro))?\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista)$/.test(
      norm
    );

  if (isExplicitOverlayActivation || isTelemetryOverGameActivation) {
    const status = starkF1OverlayManager.configure({ enabled: true });
    const modeLabelPt =
      status.config.mode === 'compact'
        ? 'compacto'
        : status.config.mode === 'engineer'
        ? 'engenheiro'
        : 'corrida';
    return {
      reply: sanitizeFn(
        `Overlay F1 ativada em modo ${modeLabelPt}, chefe! Telemetria da pista pronta sobre o ecrã.`
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'ativar_overlay',
            enabled: true,
            mode: status.config.mode,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  // 4. Desativar STARK F1 OVERLAY ("Jarvis, desativa a overlay do F1 25.", "Jarvis, desativou o Verla F um 25.", "Jarvis, desativo a ver lei o F um.")
  const isExplicitOverlayDeactivation =
    /^(?:desativ(?:a|ar|e|o|ou)|deslig(?:a|ar|ue|o|ou)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:(?:stark\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?)\s+overlay|stark\s+overlay(?:\s+(?:d[oa]\s+|de\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25))?|overlay(?:\s+stark)?(?:\s+(?:d[oa]\s+|de\s+|no\s+|na\s+|o\s+|a\s+|ao\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|(?:20)?25|telemetria(?:\s+(?:d[oa]\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?))?|pista|corrida|carro|jogo))?)(?:\s+(?:sobre|d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista))?$/.test(
      norm
    );

  const isTelemetryOverGameDeactivation =
    /^(?:desativ(?:a|ar|e|o|ou)|deslig(?:a|ar|ue|o|ou)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\s+(?:(?:a|o|ao|ou|na|no)\s+)?(?:overlay\s+de\s+)?telemetria(?:\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro))?\s+(?:sobre|em\s+cima\s+d[oa]|por\s+cima\s+d[oa]|no|na)\s+(?:o\s+|a\s+)?(?:jogo|ecra|tela|f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista)$/.test(
      norm
    );

  if (isExplicitOverlayDeactivation || isTelemetryOverGameDeactivation) {
    const status = starkF1OverlayManager.configure({ enabled: false });
    return {
      reply: sanitizeFn('Overlay F1 desativada e recolhida, chefe.'),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'desativar_overlay',
            enabled: false,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  // 4B. Guarda de Ambiguidade para "ativa a overlay" / "abre a overlay" sem especificar F1 nem NVIDIA:
  // Se a telemetria F1 25 estiver ativa ou a STARK F1 OVERLAY já estiver ativa, assume F1;
  // caso contrário, solicita esclarecimento seguro sem disparar NVIDIA nem Engenheiro de Pista por engano!
  if (
    /^(?:ativ(?:a|ar|e|o|ou)|lig(?:a|ar|ue|o|ou)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a))\s+(?:(?:a|o|ao|ou|na|no)\s+)?overlay$/.test(
      norm
    )
  ) {
    const curStatus = starkF1OverlayManager.getStatus();
    if (curStatus.telemetryActive || curStatus.config.enabled) {
      const status = starkF1OverlayManager.configure({ enabled: true });
      return {
        reply: sanitizeFn(
          'Overlay F1 de telemetria ativada sobre o ecrã, chefe!'
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'ativar_overlay',
              enabled: true,
              mode: status.config.mode,
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    return {
      reply: sanitizeFn(
        'Chefe, pretende ativar a overlay F1 25 de telemetria ou o painel da NVIDIA?'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 4C. Proteção Anti-Desvio para F1.RACE_ENGINEER quando a frase identifica inequivocamente a Overlay F1:
  // Caso o reconhecimento de voz do Windows 11 adicione palavras extra a um comando de overlay F1,
  // resolve a intenção de ativar/desativar ou pede esclarecimento seguro, impedindo que caia no Gemini
  // e acione F1.RACE_ENGINEER(ON/OFF) por engano.
  if (
    mentionsExplicitOverlay &&
    /\b(?:f1|formula\s*1|(?:20)?25|telemetria|stark)\b/.test(norm)
  ) {
    if (
      /^(?:desativ(?:o|ou)|deslig(?:o|ou))\b/.test(norm) ||
      /\b(?:desativ(?:a|ar|e)|deslig(?:a|ar|ue)|fech(?:a|ar|e)|escond(?:e|er|a)|ocult(?:a|ar|e)|remov(?:e|er|a)|tir(?:a|ar|e)|recolh(?:e|er|a)|par(?:a|ar|e)|encerr(?:a|ar|e))\b/.test(
        norm
      )
    ) {
      const status = starkF1OverlayManager.configure({ enabled: false });
      return {
        reply: sanitizeFn('Overlay F1 desativada e recolhida, chefe.'),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'desativar_overlay',
              enabled: false,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    if (
      /^(?:ativ(?:o|ou)|lig(?:o|ou))\b/.test(norm) ||
      /\b(?:ativ(?:a|ar|e)|lig(?:a|ar|ue)|abr(?:e|ir|a)|mostr(?:a|ar|e)|exib(?:e|ir|a)|projet(?:a|ar|e)|inici(?:a|ar|e))\b/.test(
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
          `Overlay F1 ativada em modo ${modeLabelPt}, chefe! Telemetria da pista pronta sobre o ecrã.`
        ),
        functionCalls: [
          {
            name: 'controlarOverlayF1',
            args: {
              acao: 'ativar_overlay',
              enabled: true,
              mode: status.config.mode,
              f1HudPinned: true,
              status,
            },
          },
        ],
        searchSources: [],
      };
    }

    return {
      reply: sanitizeFn(
        'Chefe, identifiquei a overlay F1 25, mas não compreendi a ação. Pretende ativar, desativar, mudar de modo ou ajustar o tamanho?'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 5. Mostrar Telemetria F1 ("mostra a telemetria F1", "mostra a telemetria F1 25", "mostra a telemetria da pista")
  if (
    /^(?:mostr(?:a|ar|e)|abr(?:e|ir|a)|exib(?:e|ir|a)|ativ(?:a|ar|e)|projet(?:a|ar|e)|lig(?:a|ar|ue))\s+(?:a\s+|o\s+)?(?:painel\s+de\s+)?telemetria\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro)$/.test(
      norm
    )
  ) {
    const status = starkF1OverlayManager.configure({ enabled: true });
    return {
      reply: sanitizeFn(
        'Telemetria F1 25 projetada! Painel do HUD e overlay de pista ativos.'
      ),
      functionCalls: [
        {
          name: 'controlarOverlayF1',
          args: {
            acao: 'mostrar_telemetria_f1',
            enabled: true,
            f1HudPinned: true,
            status,
          },
        },
      ],
      searchSources: [],
    };
  }

  // 6. Esconder Telemetria F1 ("esconde a telemetria F1 25", "oculta a telemetria F1", "fecha a telemetria F1")
  if (
    /^(?:escond(?:e|er|a)|ocult(?:a|ar|e)|fech(?:a|ar|e)|desativ(?:a|ar|e)|recolh(?:e|er|a)|deslig(?:a|ar|ue))\s+(?:a\s+|o\s+)?(?:painel\s+de\s+)?telemetria\s+(?:d[oa]\s+|de\s+)?(?:f1(?:\s*(?:20)?25)?|formula\s*1(?:\s*(?:20)?25)?|pista|corrida|carro)$/.test(
      norm
    )
  ) {
    const status = starkF1OverlayManager.configure({ enabled: false });
    return {
      reply: sanitizeFn('Telemetria F1 recolhida e overlay desativada, chefe.'),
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


