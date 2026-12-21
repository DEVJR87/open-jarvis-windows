import React, { useEffect, useMemo, useRef, useState } from 'react';

// ============================================================================
// FASE F1.4-C2 — STARK PIT WALL · LIVE TRACK MAP (COMPONENTE VISUAL REACT + SVG)
// Âmbito exclusivo: F1 25 · UDP Format 2026 · 24 Carros
// - Consome exclusivamente geometria real produzida pela F1.4-A2.2 (`trackMap`)
//   e posições reais dos carros (`playerMotion` + `opponents[]`).
// - Zero bibliotecas gráficas externas, zero chamadas HTTP extra, zero polígonos
//   inventados, zero união artificial entre segmentos disjuntos.
// - Enquadramento automático com rotação estável (0°/90°) apenas na camada de
//   apresentação, preservação rigorosa de proporção 1:1 e gestão de etiquetas
//   por prioridade sem nunca alterar a posição real dos marcadores.
// ============================================================================

export type F1TrackMapTheme = 'cyan' | 'gold' | 'crimson' | 'emerald';
export type F1TrackMapVariant = 'compact' | 'race' | 'engineer';
export type F1TrackMapRotationDeg = 0 | 90;

export interface F1TrackMapClientPoint {
  x: number;
  z: number;
  bucketIndex: number;
  lapDistanceM: number;
}

export interface F1TrackMapClientBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  height: number;
}

export interface F1TrackMapClientFreshness {
  fresh: boolean;
  sessionFresh: boolean;
  sampleFresh: boolean;
  ageMs: number | null;
  sessionAgeMs: number | null;
  lastSampleAtMs: number | null;
  confirmedLaps: number;
  pendingLapBuckets: number;
}

export interface F1TrackMapClientSnapshot {
  available: boolean;
  trackId: number | null;
  trackLength: number | null;
  bucketSizeMeters: number;
  coverage: number;
  observedBuckets: number;
  totalBuckets: number;
  closed: boolean;
  segments: F1TrackMapClientPoint[][];
  bounds: F1TrackMapClientBounds | null;
  referenceCarIdx: number | null;
  updatedAtMs: number | null;
  source: 'none' | 'player_live_partial' | 'player_confirmed';
  freshness: F1TrackMapClientFreshness;
}

export interface F1ClientLiveryColour {
  r: number;
  g: number;
  b: number;
}

export interface F1ClientCarMotion {
  carIdx: number;
  worldPositionX: number;
  worldPositionY: number;
  worldPositionZ: number;
  worldVelocityX?: number;
  worldVelocityY?: number;
  worldVelocityZ?: number;
  yaw?: number;
  sessionUID?: string;
  overallFrameIdentifier?: number;
  frameIdentifier?: number;
  sessionTime?: number;
  receivedAtMs?: number;
}

export interface F1ClientOpponent {
  carIdx: number;
  isPlayer: boolean;
  name: string | null;
  abbreviation: string | null;
  raceNumber: number | null;
  teamId: number | null;
  liveryColours: F1ClientLiveryColour[] | null;
  carPosition: number | null;
  currentLapNum: number | null;
  lapDistance: number | null;
  totalDistance: number | null;
  pitStatus: number | null;
  numPitStops?: number | null;
  sector?: number | null;
  currentLapInvalid?: number | null;
  driverStatus?: number | null;
  resultStatus: number | null;
  worldPositionX: number | null;
  worldPositionY?: number | null;
  worldPositionZ: number | null;
  yaw?: number | null;
  sessionUID?: string;
  motionAvailable: boolean;
  lapAvailable?: boolean;
  participantAvailable?: boolean;
}

export interface F1TrackMapTelemetryInput {
  active?: boolean;
  sessionUID?: string | null;
  sessionType?: number | null;
  sessionState?: string | null;
  playerCarIndex?: number | null;
  trackId?: number | null;
  trackLength?: number | null;
  position?: number;
  currentLap?: number;
  totalLaps?: number | null;
  pitStatus?: number | null;
  playerMotion?: F1ClientCarMotion | null;
  opponents?: F1ClientOpponent[] | null;
}

export interface F1TrackMapTransform {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  rawSpanX: number;
  rawSpanZ: number;
  safeSpanX: number;
  safeSpanZ: number;
  scale: number;
  baseScale: number;
  zoom: number;
  rotationDeg: F1TrackMapRotationDeg;
  viewportWidth: number;
  viewportHeight: number;
  padding: number;
}

export interface F1TrackMapProjectedPoint {
  sx: number;
  sy: number;
}

export interface F1TrackMapRenderSegment {
  pointsAttr: string;
  pointCount: number;
  firstScreen: F1TrackMapProjectedPoint;
  lastScreen: F1TrackMapProjectedPoint;
  closedLoop: boolean;
}

export interface F1TrackMapStartFinishMarker {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
}

export interface F1TrackMapActiveCar {
  carIdx: number;
  isPlayer: boolean;
  abbreviation: string;
  name: string | null;
  carPosition: number | null;
  worldPositionX: number;
  worldPositionZ: number;
  colorHex: string;
  inPit: boolean;
  isRetiredOrDsq: boolean;
  resultStatus: number | null;
}

export interface F1TrackMapLabelPlacement {
  carIdx: number;
  visible: boolean;
  priority: number;
  text: string;
  anchorX: number;
  anchorY: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  markerX: number;
  markerY: number;
  showLeaderLine: boolean;
}

export interface F1TrackMapThemePalette {
  trackCasing: string;
  trackLine: string;
  trackLineDim: string;
  gridStroke: string;
  stageBg: string;
  startFinishStroke: string;
  playerRing: string;
  playerFill: string;
  labelBg: string;
  labelPlayerBg: string;
  labelBorder: string;
  badgeBg: string;
  badgeBorder: string;
  accentHex: string;
  primaryHex: string;
}

export interface F1SessionLapFormatResult {
  sessionKind: 'RACE' | 'SPRINT' | 'QUALIFYING' | 'PRACTICE' | 'TIME_TRIAL' | 'UNKNOWN';
  sessionShortCode: string | null;
  sessionLabelPt: string;
  lapText: string;
  compactLapText: string;
  usesFixedTotalLaps: boolean;
}

export const F1_TRACK_MAP_MAX_CARS = 24;
export const F1_TRACK_MAP_CLOSURE_VISUAL_MAX_GAP_M = 40;
export const F1_TRACK_MAP_ROTATION_GAIN_THRESHOLD = 1.18;
export const F1_TRACK_MAP_ZOOM_STEPS = [0.85, 1.0, 1.15, 1.3] as const;

const F1_TRACK_NAMES_PT: Record<number, string> = {
  0: 'Melbourne',
  1: 'Paul Ricard',
  2: 'Xangai',
  3: 'Sakhir (Bahrein)',
  4: 'Barcelona',
  5: 'Mónaco',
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
  17: 'Spielberg (Áustria)',
  18: 'Sochi',
  19: 'Cidade do México',
  20: 'Baku',
  21: 'Sakhir Curto',
  22: 'Silverstone Curto',
  23: 'Austin Curto',
  24: 'Suzuka Curto',
  25: 'Hanói',
  26: 'Zandvoort',
  27: 'Ímola',
  28: 'Portimão',
  29: 'Jeddah',
  30: 'Miami',
  31: 'Las Vegas',
  32: 'Losail (Catar)',
  39: 'Silverstone (Inverso)',
  40: 'Spielberg (Inverso)',
  41: 'Zandvoort (Inverso)',
};

const F1_TEAM_COLORS_HEX: Record<number, string> = {
  0: '#27F4D2', // Mercedes
  1: '#E8002D', // Ferrari
  2: '#3671C6', // Red Bull Racing
  3: '#64C4FF', // Williams
  4: '#229971', // Aston Martin
  5: '#FF87BC', // Alpine
  6: '#6692FF', // Racing Bulls / VCARB
  7: '#B6BABD', // Haas
  8: '#FF8000', // McLaren
  9: '#52E252', // Kick Sauber
  41: '#CBD5E1', // F1 Generic
  104: '#00F3FF', // F1 Custom / My Team
  255: '#94A3B8',
};

const THEME_PALETTES: Record<F1TrackMapTheme, F1TrackMapThemePalette> = {
  cyan: {
    trackCasing: 'rgba(0, 243, 255, 0.20)',
    trackLine: '#00F3FF',
    trackLineDim: 'rgba(0, 243, 255, 0.42)',
    gridStroke: 'rgba(0, 243, 255, 0.07)',
    stageBg: '#020712',
    startFinishStroke: '#FF9900',
    playerRing: '#FFFFFF',
    playerFill: '#00F3FF',
    labelBg: 'rgba(2, 7, 18, 0.88)',
    labelPlayerBg: 'rgba(0, 42, 58, 0.94)',
    labelBorder: 'rgba(0, 243, 255, 0.42)',
    badgeBg: 'rgba(0, 243, 255, 0.12)',
    badgeBorder: 'rgba(0, 243, 255, 0.38)',
    accentHex: '#FF9900',
    primaryHex: '#00F3FF',
  },
  gold: {
    trackCasing: 'rgba(251, 191, 36, 0.22)',
    trackLine: '#FBBF24',
    trackLineDim: 'rgba(251, 191, 36, 0.44)',
    gridStroke: 'rgba(251, 191, 36, 0.08)',
    stageBg: '#0D0802',
    startFinishStroke: '#00E5FF',
    playerRing: '#FFFBEB',
    playerFill: '#FBBF24',
    labelBg: 'rgba(17, 11, 4, 0.90)',
    labelPlayerBg: 'rgba(54, 34, 6, 0.95)',
    labelBorder: 'rgba(251, 191, 36, 0.48)',
    badgeBg: 'rgba(251, 191, 36, 0.14)',
    badgeBorder: 'rgba(251, 191, 36, 0.40)',
    accentHex: '#00E5FF',
    primaryHex: '#FBBF24',
  },
  crimson: {
    trackCasing: 'rgba(248, 113, 113, 0.22)',
    trackLine: '#F87171',
    trackLineDim: 'rgba(248, 113, 113, 0.44)',
    gridStroke: 'rgba(248, 113, 113, 0.08)',
    stageBg: '#0F0306',
    startFinishStroke: '#FBBF24',
    playerRing: '#FFF1F2',
    playerFill: '#F87171',
    labelBg: 'rgba(19, 4, 7, 0.90)',
    labelPlayerBg: 'rgba(64, 12, 20, 0.95)',
    labelBorder: 'rgba(248, 113, 113, 0.48)',
    badgeBg: 'rgba(248, 113, 113, 0.14)',
    badgeBorder: 'rgba(248, 113, 113, 0.40)',
    accentHex: '#FBBF24',
    primaryHex: '#F87171',
  },
  emerald: {
    trackCasing: 'rgba(52, 211, 153, 0.20)',
    trackLine: '#34D399',
    trackLineDim: 'rgba(52, 211, 153, 0.44)',
    gridStroke: 'rgba(52, 211, 153, 0.07)',
    stageBg: '#020E0A',
    startFinishStroke: '#38BDF8',
    playerRing: '#ECFDF5',
    playerFill: '#34D399',
    labelBg: 'rgba(3, 18, 13, 0.90)',
    labelPlayerBg: 'rgba(6, 46, 33, 0.95)',
    labelBorder: 'rgba(52, 211, 153, 0.48)',
    badgeBg: 'rgba(52, 211, 153, 0.14)',
    badgeBorder: 'rgba(52, 211, 153, 0.40)',
    accentHex: '#38BDF8',
    primaryHex: '#34D399',
  },
};

export function resolveF1TrackMapPalette(
  theme: F1TrackMapTheme
): F1TrackMapThemePalette {
  return THEME_PALETTES[theme] || THEME_PALETTES.cyan;
}

export function resolveF1TrackNamePt(trackId: number | null | undefined): string {
  if (typeof trackId !== 'number' || !Number.isFinite(trackId) || trackId < 0) {
    return 'Circuito Indisponível';
  }
  const intId = Math.trunc(trackId);
  return F1_TRACK_NAMES_PT[intId] || `Circuito #${intId}`;
}

/**
 * Classificação semântica de sessão e formatação honesta de voltas (Correção Visual C2):
 * - Corrida/Sprint (15, 16, 17): `VOLTA 8/18` quando totalLaps > 0.
 * - Qualificação (5..14): `Q1 · VOLTA 3` (NUNCA `VOLTA 3/2`, nem limita volta ao nominal totalLaps).
 * - Treinos (1..4): `TL1 · VOLTA 7`.
 * - Contra-relógio (18): `CR · VOLTA 4`.
 */
export function formatF1SessionLapLabel(params: {
  sessionType?: number | null;
  currentLap?: number | null;
  totalLaps?: number | null;
  active?: boolean;
}): F1SessionLapFormatResult {
  const { sessionType = null, currentLap = null, totalLaps = null, active = true } = params;
  const st =
    typeof sessionType === 'number' && Number.isFinite(sessionType)
      ? Math.trunc(sessionType)
      : null;
  const cur =
    typeof currentLap === 'number' && Number.isFinite(currentLap) && currentLap > 0
      ? Math.trunc(currentLap)
      : null;
  const tot =
    typeof totalLaps === 'number' && Number.isFinite(totalLaps) && totalLaps > 0
      ? Math.trunc(totalLaps)
      : null;

  let sessionKind: F1SessionLapFormatResult['sessionKind'] = 'UNKNOWN';
  let sessionShortCode: string | null = null;
  let sessionLabelPt = 'Sessão';

  if (st !== null && st >= 1 && st <= 4) {
    sessionKind = 'PRACTICE';
    sessionShortCode =
      st === 1 ? 'TL1' : st === 2 ? 'TL2' : st === 3 ? 'TL3' : 'TL';
    sessionLabelPt =
      st === 1
        ? 'Treino Livre 1'
        : st === 2
        ? 'Treino Livre 2'
        : st === 3
        ? 'Treino Livre 3'
        : 'Treino Curto';
  } else if (st !== null && st >= 5 && st <= 14) {
    sessionKind = 'QUALIFYING';
    sessionShortCode =
      st === 5
        ? 'Q1'
        : st === 6
        ? 'Q2'
        : st === 7
        ? 'Q3'
        : st === 8
        ? 'QUAL'
        : st === 9
        ? 'OSQ'
        : st === 10
        ? 'SQ1'
        : st === 11
        ? 'SQ2'
        : st === 12
        ? 'SQ3'
        : st === 13
        ? 'SQ'
        : 'OSQ';
    sessionLabelPt =
      st >= 10 ? `Sprint Qualificação (${sessionShortCode})` : `Qualificação (${sessionShortCode})`;
  } else if (st === 16) {
    sessionKind = 'SPRINT';
    sessionShortCode = 'SPRINT';
    sessionLabelPt = 'Corrida Sprint';
  } else if (st === 15 || st === 17) {
    sessionKind = 'RACE';
    sessionShortCode = 'CORRIDA';
    sessionLabelPt = 'Corrida';
  } else if (st === 18) {
    sessionKind = 'TIME_TRIAL';
    sessionShortCode = 'CR';
    sessionLabelPt = 'Contra-relógio';
  }

  if (!active || cur === null) {
    return {
      sessionKind,
      sessionShortCode,
      sessionLabelPt,
      lapText: sessionShortCode ? `${sessionShortCode} · VOLTA --` : 'VOLTA --',
      compactLapText: 'VOLTA --',
      usesFixedTotalLaps: false,
    };
  }

  const isFixedDistance = sessionKind === 'RACE' || sessionKind === 'SPRINT';
  // Em corrida/sprint, usa sempre VOLTA cur/tot quando tot válido.
  // Se sessionType for desconhecido (ex.: snapshot legado sem Packet 1), só mostra /tot se tot >= 5 e cur <= tot (nunca 3/2).
  const usesFixedTotalLaps =
    tot !== null &&
    (isFixedDistance || (sessionKind === 'UNKNOWN' && tot >= 5 && cur <= tot));

  if (usesFixedTotalLaps && tot !== null) {
    const lapCore = `VOLTA ${cur}/${tot}`;
    return {
      sessionKind,
      sessionShortCode,
      sessionLabelPt,
      lapText: sessionKind === 'SPRINT' ? `SPRINT · ${lapCore}` : lapCore,
      compactLapText: lapCore,
      usesFixedTotalLaps: true,
    };
  }

  const lapCore = `VOLTA ${cur}`;
  const prefixed =
    sessionShortCode && sessionKind !== 'RACE'
      ? `${sessionShortCode} · ${lapCore}`
      : lapCore;

  return {
    sessionKind,
    sessionShortCode,
    sessionLabelPt,
    lapText: prefixed,
    compactLapText: prefixed,
    usesFixedTotalLaps: false,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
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

export function resolveF1CarColorHex(params: {
  liveryColours?: F1ClientLiveryColour[] | null;
  teamId?: number | null;
  isPlayer?: boolean;
  fallbackPlayerHex?: string;
}): string {
  const { liveryColours, teamId, isPlayer, fallbackPlayerHex } = params;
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
          return rgbToHex(col.r, col.g, col.b);
        }
      }
    }
  }
  if (
    typeof teamId === 'number' &&
    Number.isFinite(teamId) &&
    F1_TEAM_COLORS_HEX[teamId]
  ) {
    return F1_TEAM_COLORS_HEX[teamId];
  }
  if (isPlayer && fallbackPlayerHex) {
    return fallbackPlayerHex;
  }
  return '#94A3B8';
}

function sanitizeDriverAbbreviation(
  abbr: string | null | undefined,
  name: string | null | undefined,
  carPosition: number | null | undefined,
  carIdx: number,
  isPlayer: boolean
): string {
  const cleanAbbr = String(abbr || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 3);
  if (cleanAbbr.length >= 2) return cleanAbbr;

  const cleanName = String(name || '')
    .trim()
    .split(/\s+/)
    .pop();
  if (cleanName) {
    const derived = cleanName
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 3);
    if (derived.length >= 2) return derived;
  }

  if (isPlayer) return 'EU';
  if (typeof carPosition === 'number' && carPosition >= 1 && carPosition <= 24) {
    return `P${carPosition}`;
  }
  return `C${carIdx + 1}`;
}

/**
 * Avalia se uma rotação estável de 90° na camada de apresentação melhora
 * comprovadamente o enquadramento do circuito dentro do viewport sem deformar proporções.
 */
export function selectStableTrackMapRotation(params: {
  safeSpanX: number;
  safeSpanZ: number;
  innerW: number;
  innerH: number;
  closed?: boolean;
  coverage?: number;
  preferredRotationDeg?: F1TrackMapRotationDeg | null;
  allowAutoRotate?: boolean;
}): F1TrackMapRotationDeg {
  const {
    safeSpanX,
    safeSpanZ,
    innerW,
    innerH,
    closed = false,
    coverage = 0,
    preferredRotationDeg = null,
    allowAutoRotate = true,
  } = params;

  if (!allowAutoRotate) return 0;

  const scale0 = Math.min(innerW / safeSpanX, innerH / safeSpanZ);
  const scale90 = Math.min(innerW / safeSpanZ, innerH / safeSpanX);

  if (!Number.isFinite(scale0) || !Number.isFinite(scale90) || scale0 <= 0) {
    return 0;
  }

  // Se já existe uma orientação estável escolhida para esta sessão/circuito, aplica histerese
  // forte para impedir oscilações durante a condução.
  if (preferredRotationDeg === 90) {
    return scale90 >= scale0 * 1.04 ? 90 : 0;
  }
  if (preferredRotationDeg === 0) {
    return scale90 >= scale0 * 1.32 && (closed || coverage >= 0.55) ? 90 : 0;
  }

  // Escolha inicial: só roda 90° se houver ganho comprovado (>= 18%) de escala útil
  // e a geometria já tiver eixo dominante claro (evita rodar prematuramente no início da volta).
  const hasClearAxis =
    closed ||
    coverage >= 0.4 ||
    (safeSpanZ > safeSpanX * 1.35 && innerW > innerH * 1.15) ||
    (safeSpanX > safeSpanZ * 1.35 && innerH > innerW * 1.15);

  if (hasClearAxis && scale90 >= scale0 * F1_TRACK_MAP_ROTATION_GAIN_THRESHOLD) {
    return 90;
  }
  return 0;
}

export interface F1TrackMapFramingCarPoint {
  worldPositionX: number;
  worldPositionZ: number;
  isOut?: boolean;
  isPlayer?: boolean;
  carIdx?: number;
}

export interface F1TrackMapFramingResolution {
  bounds: F1TrackMapClientBounds;
  nextRetainedBounds: F1TrackMapClientBounds;
  nextRetainedUnsupportedFrames: number;
  expandedByCars: boolean;
  usedRetainedBounds: boolean;
  recoveredFromStaleRetained: boolean;
  acceptedCars: number;
  rejectedOutliers: number;
}

export interface F1TrackMapFramingRetentionState {
  framingKey: string | null;
  sessionTrackKey: string | null;
  lastKnownPlayerCarIdx: number | null;
  retainedBounds: F1TrackMapClientBounds | null;
  retainedUnsupportedFrames: number;
  lastObservedBuckets: number;
  lastGeomBounds: F1TrackMapClientBounds | null;
  lastCurrentLap: number;
  lastSessionTime: number | null;
  lastFrameIdentifier: number | null;
}

export type F1TrackMapFramingInvalidationReason =
  | 'none'
  | 'inactive'
  | 'context_change'
  | 'player_change'
  | 'flashback_pruned'
  | 'flashback_temporal'
  | 'flashback_lap'
  | 'stale_recovery';

export const F1_TRACK_MAP_FRAMING_MAX_ABS_COORD_M = 25000;
export const F1_TRACK_MAP_FRAMING_ORIGIN_EPS_M = 0.01;
export const F1_TRACK_MAP_FRAMING_CONFIRMED_COVERAGE = 0.85;
export const F1_TRACK_MAP_FRAMING_DEFAULT_TRACK_LEN_M = 6000;
export const F1_TRACK_MAP_FRAMING_RETAINED_MARGIN_M = 25;
export const F1_TRACK_MAP_FRAMING_MAX_UNSUPPORTED_FRAMES = 8;
export const F1_TRACK_MAP_FRAMING_GEOM_CONTRACTION_EPS_M = 5;
export const F1_TRACK_MAP_FRAMING_SESSION_TIME_REGRESSION_EPS_S = 0.15;

export function createInitialTrackMapFramingRetentionState(): F1TrackMapFramingRetentionState {
  return {
    framingKey: null,
    sessionTrackKey: null,
    lastKnownPlayerCarIdx: null,
    retainedBounds: null,
    retainedUnsupportedFrames: 0,
    lastObservedBuckets: 0,
    lastGeomBounds: null,
    lastCurrentLap: 0,
    lastSessionTime: null,
    lastFrameIdentifier: null,
  };
}

function isValidCarIdx(val: unknown): val is number {
  return (
    typeof val === 'number' &&
    Number.isInteger(val) &&
    val >= 0 &&
    val < F1_TRACK_MAP_MAX_CARS
  );
}

/**
 * Resolve a identidade real do jogador a partir dos contratos existentes
 * (playerCarIndex, playerMotion.carIdx, activeCars[].isPlayer/carIdx, referenceCarIdx)
 * sem nunca inventar identificadores.
 */
export function resolvePlayerIdentityFromTrackMapInputs(params: {
  playerCarIndex?: number | null;
  playerMotionCarIdx?: number | null;
  activeCars?: ReadonlyArray<{ isPlayer?: boolean; carIdx?: number }> | null;
  referenceCarIdx?: number | null;
}): number | null {
  if (isValidCarIdx(params.playerCarIndex)) {
    return params.playerCarIndex;
  }
  if (isValidCarIdx(params.playerMotionCarIdx)) {
    return params.playerMotionCarIdx;
  }
  if (Array.isArray(params.activeCars)) {
    for (let i = 0; i < params.activeCars.length; i++) {
      const c = params.activeCars[i];
      if (c && c.isPlayer && isValidCarIdx(c.carIdx)) {
        return c.carIdx;
      }
    }
  }
  if (isValidCarIdx(params.referenceCarIdx)) {
    return params.referenceCarIdx;
  }
  return null;
}

function distancePointToBounds(
  x: number,
  z: number,
  rect: { minX: number; maxX: number; minZ: number; maxZ: number }
): number {
  const dx = x < rect.minX ? rect.minX - x : x > rect.maxX ? x - rect.maxX : 0;
  const dz = z < rect.minZ ? rect.minZ - z : z > rect.maxZ ? z - rect.maxZ : 0;
  return Math.hypot(dx, dz);
}

function isBoundsContracted(
  prev: F1TrackMapClientBounds | null,
  curr: F1TrackMapClientBounds | null,
  epsM = F1_TRACK_MAP_FRAMING_GEOM_CONTRACTION_EPS_M
): boolean {
  if (!prev || !curr) return false;
  return (
    curr.minX > prev.minX + epsM ||
    curr.maxX < prev.maxX - epsM ||
    curr.minZ > prev.minZ + epsM ||
    curr.maxZ < prev.maxZ - epsM
  );
}

/**
 * HF-2026-PIT-EXIT + HF-2026-PIT-EXIT.1 — Critério unificado de enquadramento
 * (paridade exata com f1OverlayWorker.ps1):
 * - Em geometria confirmada completa (`closed` ou `player_confirmed` com coverage >= 85%),
 *   usa diretamente os bounds reais do circuito (sem distorção por carros fora de pista).
 * - Em geometria parcial, aplica limites físicos de circuito fechado (diâmetro <= 0.45*L,
 *   semi-perímetro W+H <= 0.74*L) e alcance conectado (BFS) a partir da geometria real
 *   (`maxDirectDist = clamp(0.35*L, 850, 2100)`, `maxBridgeStep = clamp(0.24*L, 600, 1300)`):
 *   * Não depende de existirem >= 4 carros para rejeitar coordenadas anómalas (funciona com 1, 2, 3 e 4+ carros);
 *   * Rejeita pares de outliers concordantes desconectados da geometria do circuito;
 *   * Preserva adversários legítimos isolados dentro do envelope físico plausível do circuito;
 *   * Impede contaminação permanente de `retainedBounds` validando coerência física imediata
 *     e recuperando automaticamente após 8 frames consecutivos sem suporte de geometria nem carros ativos
 *     (preservando durante perdas temporárias de Motion com 0 carros ativos ou paragens nas boxes).
 * - Nunca inventa posições de carros nem segmentos de circuito fictícios.
 */
export function resolveEffectiveTrackMapFramingBounds(params: {
  geomBounds: F1TrackMapClientBounds | null | undefined;
  closed?: boolean;
  coverage?: number;
  source?: string | null;
  trackLength?: number | null;
  activeCars?: ReadonlyArray<F1TrackMapFramingCarPoint> | null;
  retainedBounds?: F1TrackMapClientBounds | null;
  retainedUnsupportedFrames?: number;
  advanceRetainedDecay?: boolean;
}): F1TrackMapFramingResolution | null {
  const {
    geomBounds,
    closed = false,
    coverage = 0,
    source = null,
    trackLength = null,
    activeCars = null,
    retainedBounds = null,
    retainedUnsupportedFrames = 0,
    advanceRetainedDecay = true,
  } = params;

  if (
    !geomBounds ||
    !Number.isFinite(geomBounds.minX) ||
    !Number.isFinite(geomBounds.maxX) ||
    !Number.isFinite(geomBounds.minZ) ||
    !Number.isFinite(geomBounds.maxZ) ||
    geomBounds.maxX < geomBounds.minX ||
    geomBounds.maxZ < geomBounds.minZ
  ) {
    return null;
  }

  const baseBounds: F1TrackMapClientBounds = {
    minX: geomBounds.minX,
    maxX: geomBounds.maxX,
    minZ: geomBounds.minZ,
    maxZ: geomBounds.maxZ,
    width: Math.max(0, geomBounds.maxX - geomBounds.minX),
    height: Math.max(0, geomBounds.maxZ - geomBounds.minZ),
  };

  const safeCov = Number.isFinite(coverage) ? coverage : 0;
  const isConfirmedComplete =
    Boolean(closed) ||
    (source === 'player_confirmed' &&
      safeCov >= F1_TRACK_MAP_FRAMING_CONFIRMED_COVERAGE);

  if (isConfirmedComplete) {
    return {
      bounds: baseBounds,
      nextRetainedBounds: baseBounds,
      nextRetainedUnsupportedFrames: 0,
      expandedByCars: false,
      usedRetainedBounds: false,
      recoveredFromStaleRetained: false,
      acceptedCars: 0,
      rejectedOutliers: 0,
    };
  }

  const effTrackLen =
    typeof trackLength === 'number' &&
    Number.isFinite(trackLength) &&
    trackLength > 200 &&
    trackLength <= F1_TRACK_MAP_FRAMING_MAX_ABS_COORD_M
      ? trackLength
      : F1_TRACK_MAP_FRAMING_DEFAULT_TRACK_LEN_M;

  // Limites físicos conservadores de circuito fechado de perímetro L:
  // Qualquer curva fechada de perímetro L tem diâmetro <= 0.50*L e W+H <= L/sqrt(2) (~0.707*L).
  const maxDistFromGeom = Math.max(900, Math.min(3200, effTrackLen * 0.45));
  const maxSumSpan = Math.max(1500, Math.min(5200, effTrackLen * 0.74));
  const maxDirectDist = Math.max(850, Math.min(2100, effTrackLen * 0.35));
  const maxBridgeStep = Math.max(600, Math.min(1300, effTrackLen * 0.24));

  const candidates: Array<{ x: number; z: number; dGeom: number }> = [];
  let rejectedOutliers = 0;

  if (Array.isArray(activeCars) && activeCars.length > 0) {
    for (let i = 0; i < activeCars.length; i++) {
      const car = activeCars[i];
      if (!car || car.isOut) continue;
      const wx = car.worldPositionX;
      const wz = car.worldPositionZ;
      if (
        !Number.isFinite(wx) ||
        !Number.isFinite(wz) ||
        Math.abs(wx) > F1_TRACK_MAP_FRAMING_MAX_ABS_COORD_M ||
        Math.abs(wz) > F1_TRACK_MAP_FRAMING_MAX_ABS_COORD_M ||
        (Math.abs(wx) < F1_TRACK_MAP_FRAMING_ORIGIN_EPS_M &&
          Math.abs(wz) < F1_TRACK_MAP_FRAMING_ORIGIN_EPS_M)
      ) {
        rejectedOutliers += 1;
        continue;
      }
      const dGeom = distancePointToBounds(wx, wz, baseBounds);
      if (dGeom > maxDistFromGeom) {
        rejectedOutliers += 1;
        continue;
      }
      const candSpanX = Math.max(baseBounds.maxX, wx) - Math.min(baseBounds.minX, wx);
      const candSpanZ = Math.max(baseBounds.maxZ, wz) - Math.min(baseBounds.minZ, wz);
      if (
        candSpanX > maxDistFromGeom ||
        candSpanZ > maxDistFromGeom ||
        candSpanX + candSpanZ > maxSumSpan
      ) {
        rejectedOutliers += 1;
        continue;
      }
      candidates.push({ x: wx, z: wz, dGeom });
    }
  }

  // Conectividade a partir da geometria real (BFS):
  // - Carros até maxDirectDist (0.35*L) ficam ancorados diretamente (preserva adversário legítimo isolado).
  // - Carros entre maxDirectDist e maxDistFromGeom exigem ponte conectada de carros (passo <= maxBridgeStep)
  //   a partir da geometria real — rejeita outliers isolados e pares concordantes desconectados, com 1, 2, 3 ou 4+ carros.
  const anchored = new Array<boolean>(candidates.length).fill(false);
  const queue: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].dGeom <= maxDirectDist) {
      anchored[i] = true;
      queue.push(i);
    }
  }
  let qHead = 0;
  while (qHead < queue.length) {
    const u = queue[qHead++];
    const cu = candidates[u];
    for (let v = 0; v < candidates.length; v++) {
      if (anchored[v]) continue;
      const cv = candidates[v];
      if (Math.hypot(cu.x - cv.x, cu.z - cv.z) <= maxBridgeStep) {
        anchored[v] = true;
        queue.push(v);
      }
    }
  }

  const reachable: Array<{ x: number; z: number; dGeom: number }> = [];
  for (let i = 0; i < candidates.length; i++) {
    if (anchored[i]) {
      reachable.push(candidates[i]);
    } else {
      rejectedOutliers += 1;
    }
  }

  // Ordem determinística do mais próximo ao mais distante da geometria real
  reachable.sort((a, b) => {
    if (a.dGeom !== b.dGeom) return a.dGeom - b.dGeom;
    if (a.x !== b.x) return a.x - b.x;
    return a.z - b.z;
  });

  let liveMinX = baseBounds.minX;
  let liveMaxX = baseBounds.maxX;
  let liveMinZ = baseBounds.minZ;
  let liveMaxZ = baseBounds.maxZ;
  let expandedByCars = false;
  let acceptedCars = 0;

  for (let i = 0; i < reachable.length; i++) {
    const c = reachable[i];
    const nextMinX = c.x < liveMinX ? c.x : liveMinX;
    const nextMaxX = c.x > liveMaxX ? c.x : liveMaxX;
    const nextMinZ = c.z < liveMinZ ? c.z : liveMinZ;
    const nextMaxZ = c.z > liveMaxZ ? c.z : liveMaxZ;
    const nSpanX = nextMaxX - nextMinX;
    const nSpanZ = nextMaxZ - nextMinZ;
    if (
      nSpanX > maxDistFromGeom ||
      nSpanZ > maxDistFromGeom ||
      nSpanX + nSpanZ > maxSumSpan
    ) {
      rejectedOutliers += 1;
      continue;
    }
    if (
      nextMinX < liveMinX ||
      nextMaxX > liveMaxX ||
      nextMinZ < liveMinZ ||
      nextMaxZ > liveMaxZ
    ) {
      expandedByCars = true;
    }
    liveMinX = nextMinX;
    liveMaxX = nextMaxX;
    liveMinZ = nextMinZ;
    liveMaxZ = nextMaxZ;
    acceptedCars += 1;
  }

  let effMinX = liveMinX;
  let effMaxX = liveMaxX;
  let effMinZ = liveMinZ;
  let effMaxZ = liveMaxZ;
  let usedRetainedBounds = false;
  let recoveredFromStaleRetained = false;
  const prevUnsupported =
    Number.isFinite(retainedUnsupportedFrames) && retainedUnsupportedFrames > 0
      ? Math.trunc(retainedUnsupportedFrames)
      : 0;
  let nextRetainedUnsupportedFrames = 0;

  if (
    retainedBounds &&
    Number.isFinite(retainedBounds.minX) &&
    Number.isFinite(retainedBounds.maxX) &&
    Number.isFinite(retainedBounds.minZ) &&
    Number.isFinite(retainedBounds.maxZ) &&
    retainedBounds.maxX >= retainedBounds.minX &&
    retainedBounds.maxZ >= retainedBounds.minZ
  ) {
    const rCx = (retainedBounds.minX + retainedBounds.maxX) / 2;
    const rCz = (retainedBounds.minZ + retainedBounds.maxZ) / 2;
    const rSpanX = retainedBounds.maxX - retainedBounds.minX;
    const rSpanZ = retainedBounds.maxZ - retainedBounds.minZ;
    const uSpanX =
      Math.max(baseBounds.maxX, retainedBounds.maxX) -
      Math.min(baseBounds.minX, retainedBounds.minX);
    const uSpanZ =
      Math.max(baseBounds.maxZ, retainedBounds.maxZ) -
      Math.min(baseBounds.minZ, retainedBounds.minZ);

    const retainedPhysicallyPlausible =
      distancePointToBounds(rCx, rCz, baseBounds) <= maxDistFromGeom &&
      rSpanX <= maxDistFromGeom &&
      rSpanZ <= maxDistFromGeom &&
      rSpanX + rSpanZ <= maxSumSpan &&
      uSpanX <= maxDistFromGeom &&
      uSpanZ <= maxDistFromGeom &&
      uSpanX + uSpanZ <= maxSumSpan;

    if (!retainedPhysicallyPlausible) {
      // Bounds retidos fisicamente impossíveis ou de outra região são descartados imediatamente
      recoveredFromStaleRetained = true;
      nextRetainedUnsupportedFrames = 0;
    } else {
      const exceedsLive =
        retainedBounds.minX < liveMinX - F1_TRACK_MAP_FRAMING_RETAINED_MARGIN_M ||
        retainedBounds.maxX > liveMaxX + F1_TRACK_MAP_FRAMING_RETAINED_MARGIN_M ||
        retainedBounds.minZ < liveMinZ - F1_TRACK_MAP_FRAMING_RETAINED_MARGIN_M ||
        retainedBounds.maxZ > liveMaxZ + F1_TRACK_MAP_FRAMING_RETAINED_MARGIN_M;

      if (!exceedsLive) {
        nextRetainedUnsupportedFrames = 0;
        if (retainedBounds.minX < effMinX) {
          effMinX = retainedBounds.minX;
          usedRetainedBounds = true;
        }
        if (retainedBounds.maxX > effMaxX) {
          effMaxX = retainedBounds.maxX;
          usedRetainedBounds = true;
        }
        if (retainedBounds.minZ < effMinZ) {
          effMinZ = retainedBounds.minZ;
          usedRetainedBounds = true;
        }
        if (retainedBounds.maxZ > effMaxZ) {
          effMaxZ = retainedBounds.maxZ;
          usedRetainedBounds = true;
        }
      } else if (acceptedCars === 0) {
        // Sem carros ativos neste frame (ex.: perda temporária de Motion Data): preservar sem decair
        nextRetainedUnsupportedFrames = prevUnsupported;
        if (retainedBounds.minX < effMinX) {
          effMinX = retainedBounds.minX;
          usedRetainedBounds = true;
        }
        if (retainedBounds.maxX > effMaxX) {
          effMaxX = retainedBounds.maxX;
          usedRetainedBounds = true;
        }
        if (retainedBounds.minZ < effMinZ) {
          effMinZ = retainedBounds.minZ;
          usedRetainedBounds = true;
        }
        if (retainedBounds.maxZ > effMaxZ) {
          effMaxZ = retainedBounds.maxZ;
          usedRetainedBounds = true;
        }
      } else {
        // Carros ativos presentes não corroboram a expansão retida:
        // tolera breves oscilações (< 8 frames), mas recupera automaticamente se a anomalia desapareceu
        const candidateCount = advanceRetainedDecay
          ? prevUnsupported + 1
          : prevUnsupported;
        if (candidateCount >= F1_TRACK_MAP_FRAMING_MAX_UNSUPPORTED_FRAMES) {
          recoveredFromStaleRetained = true;
          nextRetainedUnsupportedFrames = 0;
        } else {
          nextRetainedUnsupportedFrames = candidateCount;
          if (retainedBounds.minX < effMinX) {
            effMinX = retainedBounds.minX;
            usedRetainedBounds = true;
          }
          if (retainedBounds.maxX > effMaxX) {
            effMaxX = retainedBounds.maxX;
            usedRetainedBounds = true;
          }
          if (retainedBounds.minZ < effMinZ) {
            effMinZ = retainedBounds.minZ;
            usedRetainedBounds = true;
          }
          if (retainedBounds.maxZ > effMaxZ) {
            effMaxZ = retainedBounds.maxZ;
            usedRetainedBounds = true;
          }
        }
      }
    }
  }

  const effectiveBounds: F1TrackMapClientBounds = {
    minX: effMinX,
    maxX: effMaxX,
    minZ: effMinZ,
    maxZ: effMaxZ,
    width: Math.max(0, effMaxX - effMinX),
    height: Math.max(0, effMaxZ - effMinZ),
  };

  return {
    bounds: effectiveBounds,
    nextRetainedBounds: effectiveBounds,
    nextRetainedUnsupportedFrames,
    expandedByCars,
    usedRetainedBounds,
    recoveredFromStaleRetained,
    acceptedCars,
    rejectedOutliers,
  };
}

/**
 * Ciclo determinístico de retenção visual de enquadramento (HF-2026-PIT-EXIT.1):
 * - Invalida imediatamente em: inatividade, mudança de sessão/circuito/comprimento,
 *   mudança de identidade do jogador (mesmo sem mudar de sessão/circuito),
 *   e Flashback (poda de observedBuckets, contração de bounds da geometria, regressão de
 *   sessionTime / frameIdentifier, ou regressão de currentLap).
 * - NÃO confunde Flashback com entrada/permanência/saída das boxes, Drive Through,
 *   perda temporária de Motion Data ou redução legítima do número de carros ativos.
 */
export function stepTrackMapFramingRetentionState(
  prev: F1TrackMapFramingRetentionState,
  input: {
    telemetryActive: boolean;
    sessionUID?: string | null;
    trackId?: number | null;
    trackLength?: number | null;
    playerCarIndex?: number | null;
    playerMotionCarIdx?: number | null;
    playerSessionTime?: number | null;
    playerFrameIdentifier?: number | null;
    currentLap?: number | null;
    trackMapAvailable?: boolean;
    geomBounds: F1TrackMapClientBounds | null | undefined;
    observedBuckets?: number;
    closed?: boolean;
    coverage?: number;
    source?: string | null;
    referenceCarIdx?: number | null;
    activeCars?: ReadonlyArray<F1TrackMapFramingCarPoint> | null;
    advanceRetainedDecay?: boolean;
  }
): {
  state: F1TrackMapFramingRetentionState;
  bounds: F1TrackMapClientBounds | null;
  resolution: F1TrackMapFramingResolution | null;
  invalidatedReason: F1TrackMapFramingInvalidationReason;
} {
  if (!input.telemetryActive) {
    return {
      state: createInitialTrackMapFramingRetentionState(),
      bounds: null,
      resolution: null,
      invalidatedReason: prev.retainedBounds ? 'inactive' : 'none',
    };
  }

  const sessStr = input.sessionUID || 'nosess';
  const trkStr = input.trackId ?? 'notrk';
  const lenStr =
    typeof input.trackLength === 'number' && Number.isFinite(input.trackLength)
      ? Math.round(input.trackLength)
      : 'nolen';
  const sessionTrackKey = `${sessStr}|${trkStr}|${lenStr}`;

  let state: F1TrackMapFramingRetentionState = { ...prev };
  let invalidatedReason: F1TrackMapFramingInvalidationReason = 'none';

  // 1. Mudança de sessão / circuito / comprimento limpa retenção e identidade anterior
  if (state.sessionTrackKey !== null && state.sessionTrackKey !== sessionTrackKey) {
    state = createInitialTrackMapFramingRetentionState();
    invalidatedReason = 'context_change';
  }
  state.sessionTrackKey = sessionTrackKey;

  // 2. Identidade real do jogador (nunca inventada; ausências temporárias preservam último jogador da sessão)
  const observedPlayerIdx = resolvePlayerIdentityFromTrackMapInputs({
    playerCarIndex: input.playerCarIndex,
    playerMotionCarIdx: input.playerMotionCarIdx,
    activeCars: input.activeCars,
    referenceCarIdx: input.referenceCarIdx,
  });

  if (observedPlayerIdx !== null) {
    if (
      state.lastKnownPlayerCarIdx !== null &&
      state.lastKnownPlayerCarIdx !== observedPlayerIdx
    ) {
      state.retainedBounds = null;
      state.retainedUnsupportedFrames = 0;
      state.lastObservedBuckets = 0;
      state.lastGeomBounds = null;
      state.lastCurrentLap = 0;
      state.lastSessionTime = null;
      state.lastFrameIdentifier = null;
      invalidatedReason = 'player_change';
    }
    state.lastKnownPlayerCarIdx = observedPlayerIdx;
  }

  const playerKey =
    state.lastKnownPlayerCarIdx !== null ? String(state.lastKnownPlayerCarIdx) : 'nop';
  const framingKey = `${sessionTrackKey}|${playerKey}`;
  if (state.framingKey !== null && state.framingKey !== framingKey) {
    state.retainedBounds = null;
    state.retainedUnsupportedFrames = 0;
    if (invalidatedReason === 'none') {
      invalidatedReason = 'context_change';
    }
  }
  state.framingKey = framingKey;

  // 3. Deteção de Flashback nos contratos existentes (antes de resolver enquadramento)
  const obsBuckets =
    typeof input.observedBuckets === 'number' && Number.isFinite(input.observedBuckets)
      ? Math.max(0, Math.trunc(input.observedBuckets))
      : 0;
  const hasGeom = Boolean(
    input.trackMapAvailable !== false &&
      input.geomBounds &&
      Number.isFinite(input.geomBounds.minX) &&
      Number.isFinite(input.geomBounds.maxX) &&
      Number.isFinite(input.geomBounds.minZ) &&
      Number.isFinite(input.geomBounds.maxZ)
  );
  const currLap =
    typeof input.currentLap === 'number' && Number.isFinite(input.currentLap) && input.currentLap > 0
      ? Math.trunc(input.currentLap)
      : 0;
  const currSessionTime =
    typeof input.playerSessionTime === 'number' &&
    Number.isFinite(input.playerSessionTime) &&
    input.playerSessionTime >= 0
      ? input.playerSessionTime
      : null;
  const currFrameId =
    typeof input.playerFrameIdentifier === 'number' &&
    Number.isFinite(input.playerFrameIdentifier) &&
    input.playerFrameIdentifier >= 0
      ? input.playerFrameIdentifier >>> 0
      : null;

  let flashbackDetected: F1TrackMapFramingInvalidationReason = 'none';

  // 3a. Poda geométrica do motor Track Map (observedBuckets diminuiu ou bounds contraíram > 5m)
  if (
    hasGeom &&
    state.lastObservedBuckets > 0 &&
    obsBuckets > 0 &&
    obsBuckets < state.lastObservedBuckets
  ) {
    flashbackDetected = 'flashback_pruned';
  } else if (
    hasGeom &&
    state.lastGeomBounds &&
    input.geomBounds &&
    isBoundsContracted(state.lastGeomBounds, input.geomBounds)
  ) {
    flashbackDetected = 'flashback_pruned';
  }

  // 3b. Regressão temporal explícita (sessionTime ou frameIdentifier recuaram)
  if (flashbackDetected === 'none' && currSessionTime !== null && state.lastSessionTime !== null) {
    if (
      currSessionTime <
      state.lastSessionTime - F1_TRACK_MAP_FRAMING_SESSION_TIME_REGRESSION_EPS_S
    ) {
      flashbackDetected = 'flashback_temporal';
    }
  }
  if (flashbackDetected === 'none' && currFrameId !== null && state.lastFrameIdentifier !== null) {
    const backDiff = (state.lastFrameIdentifier - currFrameId) >>> 0;
    if (currFrameId !== state.lastFrameIdentifier && backDiff > 0 && backDiff < 0x80000000) {
      flashbackDetected = 'flashback_temporal';
    }
  }

  // 3c. Regressão explícita do número de volta (ex.: Flashback através da linha de meta)
  if (flashbackDetected === 'none' && currLap > 0 && state.lastCurrentLap > 0 && currLap < state.lastCurrentLap) {
    flashbackDetected = 'flashback_lap';
  }

  if (flashbackDetected !== 'none') {
    state.retainedBounds = null;
    state.retainedUnsupportedFrames = 0;
    invalidatedReason = flashbackDetected;
  }

  // Atualizar marcadores de progressão (apenas com dados válidos; nunca apagar em pausas transitórias)
  if (hasGeom && obsBuckets > 0 && input.geomBounds) {
    state.lastObservedBuckets = obsBuckets;
    state.lastGeomBounds = {
      minX: input.geomBounds.minX,
      maxX: input.geomBounds.maxX,
      minZ: input.geomBounds.minZ,
      maxZ: input.geomBounds.maxZ,
      width: Math.max(0, input.geomBounds.maxX - input.geomBounds.minX),
      height: Math.max(0, input.geomBounds.maxZ - input.geomBounds.minZ),
    };
  }
  if (currLap > 0) {
    state.lastCurrentLap = currLap;
  }
  if (currSessionTime !== null) {
    state.lastSessionTime = currSessionTime;
  }
  if (currFrameId !== null) {
    state.lastFrameIdentifier = currFrameId;
  }

  if (!hasGeom || !input.geomBounds) {
    return {
      state,
      bounds: null,
      resolution: null,
      invalidatedReason,
    };
  }

  const resolution = resolveEffectiveTrackMapFramingBounds({
    geomBounds: input.geomBounds,
    closed: input.closed,
    coverage: input.coverage,
    source: input.source,
    trackLength: input.trackLength,
    activeCars: input.activeCars,
    retainedBounds: state.retainedBounds,
    retainedUnsupportedFrames: state.retainedUnsupportedFrames,
    advanceRetainedDecay: input.advanceRetainedDecay ?? true,
  });

  if (resolution) {
    state.retainedBounds = resolution.nextRetainedBounds;
    state.retainedUnsupportedFrames = resolution.nextRetainedUnsupportedFrames;
    if (resolution.recoveredFromStaleRetained && invalidatedReason === 'none') {
      invalidatedReason = 'stale_recovery';
    }
    return {
      state,
      bounds: resolution.bounds,
      resolution,
      invalidatedReason,
    };
  }

  return {
    state,
    bounds: input.geomBounds,
    resolution: null,
    invalidatedReason,
  };
}

/**
 * Calcula a transformação 2D determinística (mundo -> viewport SVG) preservando
 * rigorosamente a proporção real (aspect ratio 1:1), centragem simétrica, rotação
 * estável de apresentação (0°/90°), zoom visual opcional, suporte a coordenadas
 * negativas e proteção contra bounds degenerados / divisão por zero.
 */
export function computeTrackMapTransform(params: {
  bounds: F1TrackMapClientBounds | null | undefined;
  segments: F1TrackMapClientPoint[][] | null | undefined;
  viewportWidth: number;
  viewportHeight: number;
  padding?: number;
  trackLength?: number | null;
  closed?: boolean;
  coverage?: number;
  source?: string | null;
  activeCars?: ReadonlyArray<F1TrackMapFramingCarPoint> | null;
  retainedBounds?: F1TrackMapClientBounds | null;
  zoom?: number;
  preferredRotationDeg?: F1TrackMapRotationDeg | null;
  allowAutoRotate?: boolean;
}): F1TrackMapTransform | null {
  const {
    bounds,
    segments,
    viewportWidth,
    viewportHeight,
    padding = 24,
    trackLength = null,
    closed = false,
    coverage = 0,
    source = null,
    activeCars = null,
    retainedBounds = null,
    zoom = 1.0,
    preferredRotationDeg = null,
    allowAutoRotate = true,
  } = params;

  const safeW = Number.isFinite(viewportWidth) ? Math.max(40, viewportWidth) : 440;
  const safeH = Number.isFinite(viewportHeight) ? Math.max(40, viewportHeight) : 220;
  const safePad = Math.max(6, Math.min(padding, Math.min(safeW, safeH) * 0.24));
  const safeZoom = Number.isFinite(zoom) ? Math.min(1.5, Math.max(0.75, zoom)) : 1.0;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  if (
    bounds &&
    Number.isFinite(bounds.minX) &&
    Number.isFinite(bounds.maxX) &&
    Number.isFinite(bounds.minZ) &&
    Number.isFinite(bounds.maxZ) &&
    bounds.maxX >= bounds.minX &&
    bounds.maxZ >= bounds.minZ
  ) {
    minX = bounds.minX;
    maxX = bounds.maxX;
    minZ = bounds.minZ;
    maxZ = bounds.maxZ;
  } else if (Array.isArray(segments)) {
    for (const seg of segments) {
      if (!Array.isArray(seg)) continue;
      for (const pt of seg) {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) continue;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.z < minZ) minZ = pt.z;
        if (pt.z > maxZ) maxZ = pt.z;
      }
    }
  }

  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minZ) ||
    !Number.isFinite(maxZ)
  ) {
    return null;
  }

  // HF-2026-PIT-EXIT: enquadramento parcial estável com carros ativos válidos e bounds retidos
  if (
    (Array.isArray(activeCars) && activeCars.length > 0) ||
    retainedBounds !== null
  ) {
    const framing = resolveEffectiveTrackMapFramingBounds({
      geomBounds: {
        minX,
        maxX,
        minZ,
        maxZ,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxZ - minZ),
      },
      closed,
      coverage,
      source,
      trackLength,
      activeCars,
      retainedBounds,
    });
    if (framing) {
      minX = framing.bounds.minX;
      maxX = framing.bounds.maxX;
      minZ = framing.bounds.minZ;
      maxZ = framing.bounds.maxZ;
    }
  }

  const rawSpanX = Math.max(0, maxX - minX);
  const rawSpanZ = Math.max(0, maxZ - minZ);

  // Estabiliza a escala durante a construção inicial (<35% de cobertura) e evita
  // divisão por zero quando os pontos estão sobre uma reta perfeita (span == 0).
  const isEarlyPartial = !closed && (Number.isFinite(coverage) ? coverage : 0) < 0.35;
  const minSpanMeters = isEarlyPartial
    ? Math.max(
        20,
        typeof trackLength === 'number' &&
          Number.isFinite(trackLength) &&
          trackLength > 0
          ? Math.min(200, trackLength * 0.06)
          : 50
      )
    : 20;

  const safeSpanX = Math.max(rawSpanX, minSpanMeters);
  const safeSpanZ = Math.max(rawSpanZ, minSpanMeters);

  const innerW = Math.max(1, safeW - safePad * 2);
  const innerH = Math.max(1, safeH - safePad * 2);

  const rotationDeg = selectStableTrackMapRotation({
    safeSpanX,
    safeSpanZ,
    innerW,
    innerH,
    closed,
    coverage: Number.isFinite(coverage) ? coverage : 0,
    preferredRotationDeg,
    allowAutoRotate,
  });

  const effSpanH = rotationDeg === 90 ? safeSpanZ : safeSpanX;
  const effSpanV = rotationDeg === 90 ? safeSpanX : safeSpanZ;
  const baseScale = Math.min(innerW / effSpanH, innerH / effSpanV);
  const scale = baseScale * safeZoom;

  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }

  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    rawSpanX,
    rawSpanZ,
    safeSpanX,
    safeSpanZ,
    scale,
    baseScale,
    zoom: safeZoom,
    rotationDeg,
    viewportWidth: safeW,
    viewportHeight: safeH,
    padding: safePad,
  };
}

/**
 * Projeta uma coordenada real (worldX, worldZ) para o viewport aplicando a mesma
 * transformação (translação ao centro + rotação 0°/90° + escala uniforme 1:1)
 * tanto aos segmentos do circuito como a todos os 24 marcadores de carros.
 */
export function projectTrackPoint(
  worldX: number,
  worldZ: number,
  transform: F1TrackMapTransform
): F1TrackMapProjectedPoint | null {
  if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return null;
  const dx = worldX - transform.centerX;
  const dz = worldZ - transform.centerZ;
  const rx = transform.rotationDeg === 90 ? -dz : dx;
  const ry = transform.rotationDeg === 90 ? dx : dz;
  const sx = transform.viewportWidth / 2 + rx * transform.scale;
  const sy = transform.viewportHeight / 2 + ry * transform.scale;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
  return { sx, sy };
}

/**
 * Converte os segmentos reais em polilinhas independentes para SVG.
 * REGRA CRÍTICA DE INTEGRIDADE GEOMÉTRICA:
 * - NUNCA liga o fim de um segmento ao início de outro.
 * - SÓ fecha visualmente o circuito se `closed === true` E existir exatamente
 *   1 segmento contínuo (>= 3 pontos) cujos extremos reais estejam a <= 40 m.
 */
export function buildTrackRenderSegments(
  segments: F1TrackMapClientPoint[][] | null | undefined,
  transform: F1TrackMapTransform | null,
  closed: boolean
): {
  renderSegments: F1TrackMapRenderSegment[];
  startFinishMarker: F1TrackMapStartFinishMarker | null;
} {
  if (!transform || !Array.isArray(segments) || segments.length === 0) {
    return { renderSegments: [], startFinishMarker: null };
  }

  const validWorldSegments: F1TrackMapClientPoint[][] = [];
  for (const seg of segments) {
    if (!Array.isArray(seg) || seg.length === 0) continue;
    const cleanPts = seg.filter(
      (pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.z)
    );
    if (cleanPts.length > 0) {
      validWorldSegments.push(cleanPts);
    }
  }

  if (validWorldSegments.length === 0) {
    return { renderSegments: [], startFinishMarker: null };
  }

  const canCloseSingleLoop =
    Boolean(closed) &&
    validWorldSegments.length === 1 &&
    validWorldSegments[0].length >= 3;

  const renderSegments: F1TrackMapRenderSegment[] = [];
  let startFinishMarker: F1TrackMapStartFinishMarker | null = null;

  for (let sIdx = 0; sIdx < validWorldSegments.length; sIdx++) {
    const worldSeg = validWorldSegments[sIdx];
    const projected: F1TrackMapProjectedPoint[] = [];

    for (let i = 0; i < worldSeg.length; i++) {
      const pt = worldSeg[i];
      const sp = projectTrackPoint(pt.x, pt.z, transform);
      if (sp) projected.push(sp);
    }

    if (projected.length === 0) continue;

    let shouldCloseThisSegment = false;
    if (canCloseSingleLoop && sIdx === 0) {
      const firstWorld = worldSeg[0];
      const lastWorld = worldSeg[worldSeg.length - 1];
      const endpointGapM = Math.hypot(
        lastWorld.x - firstWorld.x,
        lastWorld.z - firstWorld.z
      );
      if (
        Number.isFinite(endpointGapM) &&
        endpointGapM <= F1_TRACK_MAP_CLOSURE_VISUAL_MAX_GAP_M
      ) {
        shouldCloseThisSegment = true;
      }
    }

    const coordTokens: string[] = new Array(
      projected.length + (shouldCloseThisSegment ? 1 : 0)
    );
    for (let i = 0; i < projected.length; i++) {
      coordTokens[i] = `${projected[i].sx.toFixed(1)},${projected[i].sy.toFixed(1)}`;
    }
    if (shouldCloseThisSegment) {
      coordTokens[projected.length] = `${projected[0].sx.toFixed(1)},${projected[0].sy.toFixed(1)}`;
    }

    renderSegments.push({
      pointsAttr: coordTokens.join(' '),
      pointCount: projected.length,
      firstScreen: projected[0],
      lastScreen: projected[projected.length - 1],
      closedLoop: shouldCloseThisSegment,
    });

    // Marca discreta da linha de meta apenas se existir ponto real próximo de 0 m
    if (!startFinishMarker && worldSeg.length >= 2) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < worldSeg.length; i++) {
        const d = worldSeg[i].lapDistanceM;
        if (Number.isFinite(d) && d >= 0 && d <= 15 && d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const p0 = projected[bestIdx];
        const nextIdx =
          bestIdx + 1 < projected.length
            ? bestIdx + 1
            : bestIdx > 0
            ? bestIdx - 1
            : -1;
        if (p0 && nextIdx >= 0 && projected[nextIdx]) {
          const p1 = projected[nextIdx];
          const dx = p1.sx - p0.sx;
          const dy = p1.sy - p0.sy;
          const len = Math.hypot(dx, dy);
          const nx = len > 1e-4 ? -dy / len : 0;
          const ny = len > 1e-4 ? dx / len : -1;
          const halfTick = 7;
          startFinishMarker = {
            x1: p0.sx - nx * halfTick,
            y1: p0.sy - ny * halfTick,
            x2: p0.sx + nx * halfTick,
            y2: p0.sy + ny * halfTick,
            cx: p0.sx,
            cy: p0.sy,
          };
        }
      }
    }
  }

  return { renderSegments, startFinishMarker };
}

/**
 * Resolve e deduplica os carros ativos da grelha (até 24 carros — F1 25 UDP 2026).
 * - Filtra slots vazios/inativos sem descartar carros ativos que passem em (0, 0).
 * - Nunca duplica o carro do jogador quando presente em `playerMotion` e `opponents[]`.
 * - Ordena o carro do jogador para o topo da camada visual.
 */
export function resolveActiveTrackMapCars(params: {
  opponents?: F1ClientOpponent[] | null;
  playerMotion?: F1ClientCarMotion | null;
  playerCarIndex?: number | null;
  playerPosition?: number | null;
  playerPitStatus?: number | null;
  sessionUID?: string | null;
  fallbackPlayerHex?: string;
}): F1TrackMapActiveCar[] {
  const {
    opponents,
    playerMotion,
    playerCarIndex = null,
    playerPosition = null,
    playerPitStatus = null,
    sessionUID = null,
    fallbackPlayerHex = '#00F3FF',
  } = params;

  const byCarIdx = new Map<number, F1TrackMapActiveCar>();
  const resolvedPlayerIdx =
    playerMotion &&
    Number.isInteger(playerMotion.carIdx) &&
    playerMotion.carIdx >= 0 &&
    playerMotion.carIdx < F1_TRACK_MAP_MAX_CARS
      ? playerMotion.carIdx
      : typeof playerCarIndex === 'number' &&
        Number.isInteger(playerCarIndex) &&
        playerCarIndex >= 0 &&
        playerCarIndex < F1_TRACK_MAP_MAX_CARS
      ? playerCarIndex
      : null;

  if (Array.isArray(opponents)) {
    for (const opp of opponents) {
      if (!opp || !Number.isInteger(opp.carIdx)) continue;
      if (opp.carIdx < 0 || opp.carIdx >= F1_TRACK_MAP_MAX_CARS) continue;

      if (
        sessionUID &&
        opp.sessionUID &&
        opp.sessionUID !== sessionUID
      ) {
        continue;
      }

      const isPlayer =
        Boolean(opp.isPlayer) ||
        (resolvedPlayerIdx !== null && opp.carIdx === resolvedPlayerIdx);

      if (opp.resultStatus === 0 || opp.resultStatus === 1) {
        continue;
      }

      const isEmptyGridSlot =
        !isPlayer &&
        (opp.teamId === 65535 || opp.teamId === null) &&
        (opp.raceNumber === 0 || opp.raceNumber === null) &&
        (opp.carPosition === null || opp.carPosition <= 0) &&
        (!opp.name || opp.name.trim().length === 0) &&
        (!opp.abbreviation || opp.abbreviation.trim().length === 0);
      if (isEmptyGridSlot) {
        continue;
      }

      if (
        !opp.motionAvailable ||
        typeof opp.worldPositionX !== 'number' ||
        typeof opp.worldPositionZ !== 'number' ||
        !Number.isFinite(opp.worldPositionX) ||
        !Number.isFinite(opp.worldPositionZ)
      ) {
        continue;
      }

      const isRetiredOrDsq =
        opp.resultStatus === 4 ||
        opp.resultStatus === 5 ||
        opp.resultStatus === 6 ||
        opp.resultStatus === 7;

      byCarIdx.set(opp.carIdx, {
        carIdx: opp.carIdx,
        isPlayer,
        abbreviation: sanitizeDriverAbbreviation(
          opp.abbreviation,
          opp.name,
          opp.carPosition,
          opp.carIdx,
          isPlayer
        ),
        name: opp.name || null,
        carPosition:
          typeof opp.carPosition === 'number' && opp.carPosition > 0
            ? opp.carPosition
            : null,
        worldPositionX: opp.worldPositionX,
        worldPositionZ: opp.worldPositionZ,
        colorHex: resolveF1CarColorHex({
          liveryColours: opp.liveryColours,
          teamId: opp.teamId,
          isPlayer,
          fallbackPlayerHex,
        }),
        inPit: typeof opp.pitStatus === 'number' && opp.pitStatus !== 0,
        isRetiredOrDsq,
        resultStatus: opp.resultStatus,
      });
    }
  }

  if (
    playerMotion &&
    Number.isFinite(playerMotion.worldPositionX) &&
    Number.isFinite(playerMotion.worldPositionZ)
  ) {
    const motionMatchesSession =
      !sessionUID ||
      !playerMotion.sessionUID ||
      playerMotion.sessionUID === sessionUID;

    if (motionMatchesSession) {
      const pIdx =
        Number.isInteger(playerMotion.carIdx) &&
        playerMotion.carIdx >= 0 &&
        playerMotion.carIdx < F1_TRACK_MAP_MAX_CARS
          ? playerMotion.carIdx
          : resolvedPlayerIdx !== null
          ? resolvedPlayerIdx
          : 0;

      const existing = byCarIdx.get(pIdx);
      if (existing) {
        byCarIdx.set(pIdx, {
          ...existing,
          isPlayer: true,
          worldPositionX: playerMotion.worldPositionX,
          worldPositionZ: playerMotion.worldPositionZ,
          carPosition:
            existing.carPosition ??
            (typeof playerPosition === 'number' && playerPosition > 0
              ? playerPosition
              : null),
          inPit:
            existing.inPit ||
            (typeof playerPitStatus === 'number' && playerPitStatus !== 0),
        });
      } else {
        for (const [k, rec] of byCarIdx.entries()) {
          if (rec.isPlayer && k !== pIdx) {
            byCarIdx.set(k, { ...rec, isPlayer: false });
          }
        }
        byCarIdx.set(pIdx, {
          carIdx: pIdx,
          isPlayer: true,
          abbreviation: sanitizeDriverAbbreviation(
            null,
            null,
            playerPosition,
            pIdx,
            true
          ),
          name: null,
          carPosition:
            typeof playerPosition === 'number' && playerPosition > 0
              ? playerPosition
              : null,
          worldPositionX: playerMotion.worldPositionX,
          worldPositionZ: playerMotion.worldPositionZ,
          colorHex: fallbackPlayerHex,
          inPit: typeof playerPitStatus === 'number' && playerPitStatus !== 0,
          isRetiredOrDsq: false,
          resultStatus: 2,
        });
      }
    }
  }

  const list = Array.from(byCarIdx.values());

  list.sort((a, b) => {
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? 1 : -1;
    if (a.isRetiredOrDsq !== b.isRetiredOrDsq) {
      return a.isRetiredOrDsq ? -1 : 1;
    }
    const posA = a.carPosition ?? 99;
    const posB = b.carPosition ?? 99;
    if (posA !== posB) return posB - posA;
    return a.carIdx - b.carIdx;
  });

  return list.slice(0, F1_TRACK_MAP_MAX_CARS);
}

interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect, margin = 1.5): boolean {
  return (
    a.x < b.x + b.w + margin &&
    a.x + a.w + margin > b.x &&
    a.y < b.y + b.h + margin &&
    a.y + a.h + margin > b.y
  );
}

/**
 * Gestão determinística de etiquetas em pelotão compacto (F1.4-C2):
 * - NUNCA altera a posição real (sx, sy) de qualquer marcador de carro.
 * - Prioriza: 1) Jogador, 2) Rivais diretos (P±1), 3) Líder (P1), 4) Rivais próximos (P±2 / Top 3),
 *   5) Carros nas boxes, 6) Restante pelotão por posição oficial.
 * - Testa 8 posições candidatas ao redor do marcador mantendo a etiqueta dentro do viewport.
 * - Se todas as posições colidirem numa zona densa, oculta seletivamente a etiqueta secundária
 *   mantendo o marcador do carro sempre visível.
 */
export function layoutTrackMapCarLabels(params: {
  cars: F1TrackMapActiveCar[];
  transform: F1TrackMapTransform;
  showAllLabels: boolean;
  compactMode?: boolean;
}): Map<number, F1TrackMapLabelPlacement> {
  const { cars, transform, showAllLabels, compactMode = false } = params;
  const placements = new Map<number, F1TrackMapLabelPlacement>();
  if (!Array.isArray(cars) || cars.length === 0) return placements;

  const playerCar = cars.find((c) => c.isPlayer) || null;
  const playerPos = playerCar?.carPosition ?? null;

  interface CandidateCar {
    car: F1TrackMapActiveCar;
    sx: number;
    sy: number;
    priority: number;
    text: string;
    boxW: number;
    boxH: number;
    radius: number;
  }

  const candidates: CandidateCar[] = [];
  const markerDots: Array<{ carIdx: number; x: number; y: number; r: number }> = [];

  for (const car of cars) {
    const pt = projectTrackPoint(car.worldPositionX, car.worldPositionZ, transform);
    if (!pt) continue;
    const radius = car.isPlayer ? (compactMode ? 4.8 : 5.6) : compactMode ? 3.0 : 3.6;
    markerDots.push({ carIdx: car.carIdx, x: pt.sx, y: pt.sy, r: radius + 1.5 });

    if (car.isRetiredOrDsq) continue;
    if (!showAllLabels && !car.isPlayer) continue;

    let priority = 100 - (car.carPosition ?? 30);
    if (car.isPlayer) {
      priority = 1000;
    } else if (
      playerPos !== null &&
      car.carPosition !== null &&
      Math.abs(car.carPosition - playerPos) === 1
    ) {
      priority = 800;
    } else if (car.carPosition === 1) {
      priority = 700;
    } else if (
      (playerPos !== null &&
        car.carPosition !== null &&
        Math.abs(car.carPosition - playerPos) === 2) ||
      (car.carPosition !== null && car.carPosition <= 3)
    ) {
      priority = 520 - (car.carPosition ?? 20);
    } else if (car.inPit) {
      priority = 300 - (car.carPosition ?? 20);
    }

    const text = car.inPit ? `${car.abbreviation} PIT` : car.abbreviation;
    const charW = car.isPlayer ? 6.0 : 5.3;
    const boxW = Math.round(text.length * charW + 8);
    const boxH = car.isPlayer ? 14 : 12.5;

    candidates.push({
      car,
      sx: pt.sx,
      sy: pt.sy,
      priority,
      text,
      boxW,
      boxH,
      radius,
    });
  }

  // Em modo compacto, limita etiquetas visíveis a jogador + rivais imediatos + P1 para evitar ruído
  const maxVisibleLabels = compactMode ? 4 : F1_TRACK_MAP_MAX_CARS;

  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.car.carIdx - b.car.carIdx;
  });

  const placedRects: LabelRect[] = [];
  const vpW = transform.viewportWidth;
  const vpH = transform.viewportHeight;
  const edgePad = 3;
  let visibleCount = 0;

  for (const item of candidates) {
    if (!item.car.isPlayer && visibleCount >= maxVisibleLabels) {
      placements.set(item.car.carIdx, {
        carIdx: item.car.carIdx,
        visible: false,
        priority: item.priority,
        text: item.text,
        anchorX: item.sx,
        anchorY: item.sy,
        boxX: item.sx,
        boxY: item.sy,
        boxW: item.boxW,
        boxH: item.boxH,
        markerX: item.sx,
        markerY: item.sy,
        showLeaderLine: false,
      });
      continue;
    }

    const gap = item.radius + 4;
    const offsets: Array<{ dx: number; dy: number; far: boolean }> = [
      { dx: gap, dy: -item.boxH / 2, far: false }, // direita
      { dx: gap, dy: -item.boxH - 2, far: false }, // topo-direita
      { dx: gap, dy: 2, far: false }, // fundo-direita
      { dx: -gap - item.boxW, dy: -item.boxH / 2, far: false }, // esquerda
      { dx: -gap - item.boxW, dy: -item.boxH - 2, far: false }, // topo-esquerda
      { dx: -gap - item.boxW, dy: 2, far: false }, // fundo-esquerda
      { dx: -item.boxW / 2, dy: -item.radius - item.boxH - 3, far: true }, // topo
      { dx: -item.boxW / 2, dy: item.radius + 3, far: true }, // fundo
    ];

    let chosen: { rect: LabelRect; far: boolean } | null = null;

    for (const off of offsets) {
      const rx = item.sx + off.dx;
      const ry = item.sy + off.dy;
      if (
        rx < edgePad ||
        ry < edgePad ||
        rx + item.boxW > vpW - edgePad ||
        ry + item.boxH > vpH - edgePad
      ) {
        continue;
      }

      const rect: LabelRect = { x: rx, y: ry, w: item.boxW, h: item.boxH };
      let collides = false;

      for (const prev of placedRects) {
        if (rectsOverlap(rect, prev, 1.5)) {
          collides = true;
          break;
        }
      }
      if (collides) continue;

      // Nunca cobrir o marcador do jogador com etiqueta de adversário
      if (!item.car.isPlayer && playerCar) {
        const pDot = markerDots.find((d) => d.carIdx === playerCar.carIdx);
        if (pDot) {
          const pRect: LabelRect = {
            x: pDot.x - pDot.r,
            y: pDot.y - pDot.r,
            w: pDot.r * 2,
            h: pDot.r * 2,
          };
          if (rectsOverlap(rect, pRect, 1)) {
            continue;
          }
        }
      }

      chosen = { rect, far: off.far };
      break;
    }

    // O jogador tem sempre etiqueta garantida (clampada ao viewport se encostado à borda)
    if (!chosen && item.car.isPlayer) {
      const clampedX = Math.min(
        Math.max(edgePad, item.sx + gap),
        Math.max(edgePad, vpW - item.boxW - edgePad)
      );
      const clampedY = Math.min(
        Math.max(edgePad, item.sy - item.boxH / 2),
        Math.max(edgePad, vpH - item.boxH - edgePad)
      );
      chosen = {
        rect: { x: clampedX, y: clampedY, w: item.boxW, h: item.boxH },
        far: false,
      };
    }

    if (chosen) {
      placedRects.push(chosen.rect);
      visibleCount += 1;
      placements.set(item.car.carIdx, {
        carIdx: item.car.carIdx,
        visible: true,
        priority: item.priority,
        text: item.text,
        anchorX: chosen.rect.x + 4,
        anchorY: chosen.rect.y + chosen.rect.h - 3.2,
        boxX: chosen.rect.x,
        boxY: chosen.rect.y,
        boxW: chosen.rect.w,
        boxH: chosen.rect.h,
        markerX: item.sx,
        markerY: item.sy,
        showLeaderLine: chosen.far,
      });
    } else {
      placements.set(item.car.carIdx, {
        carIdx: item.car.carIdx,
        visible: false,
        priority: item.priority,
        text: item.text,
        anchorX: item.sx,
        anchorY: item.sy,
        boxX: item.sx,
        boxY: item.sy,
        boxW: item.boxW,
        boxH: item.boxH,
        markerX: item.sx,
        markerY: item.sy,
        showLeaderLine: false,
      });
    }
  }

  return placements;
}

export function resolveTrackMapStatusMeta(
  trackMap: F1TrackMapClientSnapshot | null | undefined,
  telemetryActive: boolean
): {
  label: string;
  toneClass: string;
  dataAvailabilityLabel: string;
  isStale: boolean;
} {
  if (!telemetryActive && (!trackMap || !trackMap.available)) {
    return {
      label: 'SESSÃO INATIVA',
      toneClass: 'text-slate-400',
      dataAvailabilityLabel: 'SEM SINAL UDP',
      isStale: true,
    };
  }
  if (!trackMap || (!trackMap.available && trackMap.observedBuckets === 0)) {
    return {
      label: 'SEM GEOMETRIA',
      toneClass: 'text-amber-300',
      dataAvailabilityLabel: telemetryActive ? 'UDP ATIVO' : 'INDISPONÍVEL',
      isStale: false,
    };
  }
  if (!trackMap.freshness?.fresh) {
    return {
      label: 'DESATUALIZADO',
      toneClass: 'text-amber-300',
      dataAvailabilityLabel: 'DADOS DESATUALIZADOS',
      isStale: true,
    };
  }
  if (trackMap.closed && trackMap.source === 'player_confirmed') {
    return {
      label: 'CIRCUITO FECHADO',
      toneClass: 'text-emerald-300',
      dataAvailabilityLabel: 'GEOMETRIA CONFIRMADA',
      isStale: false,
    };
  }
  if (trackMap.source === 'player_confirmed') {
    return {
      label: 'CONFIRMADO (PARCIAL)',
      toneClass: 'text-cyan-200',
      dataAvailabilityLabel: 'DADOS REAIS',
      isStale: false,
    };
  }
  return {
    label: 'EM CONSTRUÇÃO',
    toneClass: 'text-amber-200',
    dataAvailabilityLabel: 'CAPTURA EM CURSO',
    isStale: false,
  };
}

// ============================================================================
// CAMADA 1 (MEMOIZADA): GEOMETRIA DO CIRCUITO
// ============================================================================

interface TrackGeometrySvgLayerProps {
  renderSegments: F1TrackMapRenderSegment[];
  startFinishMarker: F1TrackMapStartFinishMarker | null;
  palette: F1TrackMapThemePalette;
  isStale: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

const TrackGeometrySvgLayer = React.memo<TrackGeometrySvgLayerProps>(
  ({
    renderSegments,
    startFinishMarker,
    palette,
    isStale,
    viewportWidth,
    viewportHeight,
  }) => {
    const strokeMain = isStale ? palette.trackLineDim : palette.trackLine;

    return (
      <g className="f1-track-geometry-layer">
        {/* Grelha técnica subtil de referência */}
        <line
          x1={viewportWidth * 0.25}
          y1={8}
          x2={viewportWidth * 0.25}
          y2={viewportHeight - 8}
          stroke={palette.gridStroke}
          strokeWidth={1}
        />
        <line
          x1={viewportWidth * 0.5}
          y1={8}
          x2={viewportWidth * 0.5}
          y2={viewportHeight - 8}
          stroke={palette.gridStroke}
          strokeWidth={1}
        />
        <line
          x1={viewportWidth * 0.75}
          y1={8}
          x2={viewportWidth * 0.75}
          y2={viewportHeight - 8}
          stroke={palette.gridStroke}
          strokeWidth={1}
        />
        <line
          x1={8}
          y1={viewportHeight * 0.5}
          x2={viewportWidth - 8}
          y2={viewportHeight * 0.5}
          stroke={palette.gridStroke}
          strokeWidth={1}
        />

        {/* Segmentos reais do circuito — independentes, sem nunca ligar lacunas */}
        {renderSegments.map((seg, idx) =>
          seg.pointCount === 1 ? (
            <circle
              key={`seg-pt-${idx}`}
              cx={seg.firstScreen.sx}
              cy={seg.firstScreen.sy}
              r={2.8}
              fill={strokeMain}
            />
          ) : (
            <g key={`seg-${idx}`}>
              <polyline
                points={seg.pointsAttr}
                fill="none"
                stroke={palette.trackCasing}
                strokeWidth={9}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={seg.pointsAttr}
                fill="none"
                stroke="#0B1220"
                strokeWidth={5.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={seg.pointsAttr}
                fill="none"
                stroke={strokeMain}
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )
        )}

        {/* Marca discreta da linha de meta apenas quando observada em coordenadas reais */}
        {startFinishMarker && (
          <g>
            <line
              x1={startFinishMarker.x1}
              y1={startFinishMarker.y1}
              x2={startFinishMarker.x2}
              y2={startFinishMarker.y2}
              stroke="#FFFFFF"
              strokeWidth={3.4}
              strokeLinecap="round"
            />
            <line
              x1={startFinishMarker.x1}
              y1={startFinishMarker.y1}
              x2={startFinishMarker.x2}
              y2={startFinishMarker.y2}
              stroke={palette.startFinishStroke}
              strokeWidth={2}
              strokeLinecap="round"
            />
          </g>
        )}
      </g>
    );
  }
);
TrackGeometrySvgLayer.displayName = 'TrackGeometrySvgLayer';

// ============================================================================
// CAMADA 2 (ATUALIZAÇÃO LEVE): CARROS EM TEMPO REAL + ETIQUETAS PRIORITÁRIAS
// ============================================================================

interface TrackCarsSvgLayerProps {
  cars: F1TrackMapActiveCar[];
  transform: F1TrackMapTransform;
  palette: F1TrackMapThemePalette;
  showLabels: boolean;
  compactMode: boolean;
}

const TrackCarsSvgLayer = React.memo<TrackCarsSvgLayerProps>(
  ({ cars, transform, palette, showLabels, compactMode }) => {
    const labelPlacements = useMemo(
      () =>
        layoutTrackMapCarLabels({
          cars,
          transform,
          showAllLabels: showLabels,
          compactMode,
        }),
      [cars, transform, showLabels, compactMode]
    );

    return (
      <g className="f1-track-cars-layer">
        {/* Camada 2A: Marcadores de todos os carros nas suas coordenadas reais exatas */}
        {cars.map((car) => {
          const pt = projectTrackPoint(
            car.worldPositionX,
            car.worldPositionZ,
            transform
          );
          if (!pt) return null;

          const opacity = car.isRetiredOrDsq ? 0.3 : car.inPit ? 0.78 : 1;
          const radius = car.isPlayer
            ? compactMode
              ? 4.8
              : 5.6
            : compactMode
            ? 3.0
            : 3.6;

          return (
            <g
              key={`car-dot-${car.carIdx}`}
              transform={`translate(${pt.sx.toFixed(1)}, ${pt.sy.toFixed(1)})`}
              opacity={opacity}
            >
              {car.isPlayer && (
                <circle
                  r={radius + 3.6}
                  fill="none"
                  stroke={palette.playerRing}
                  strokeWidth={1.5}
                  strokeOpacity={0.92}
                />
              )}
              {car.inPit && (
                <circle
                  r={radius + 2.4}
                  fill="none"
                  stroke="#FBBF24"
                  strokeWidth={1.1}
                  strokeDasharray="2,1.5"
                />
              )}
              <circle
                r={radius}
                fill={car.colorHex}
                stroke={car.isPlayer ? palette.playerRing : '#020712'}
                strokeWidth={car.isPlayer ? 2.0 : 1.2}
              />
            </g>
          );
        })}

        {/* Camada 2B: Etiquetas legíveis posicionadas sem colisão acima dos marcadores */}
        {cars.map((car) => {
          const place = labelPlacements.get(car.carIdx);
          if (!place || !place.visible) return null;

          const boxCenterX = place.boxX + place.boxW / 2;
          const boxCenterY = place.boxY + place.boxH / 2;

          return (
            <g key={`car-lbl-${car.carIdx}`} pointerEvents="none">
              {place.showLeaderLine && (
                <line
                  x1={place.markerX.toFixed(1)}
                  y1={place.markerY.toFixed(1)}
                  x2={boxCenterX.toFixed(1)}
                  y2={boxCenterY.toFixed(1)}
                  stroke={car.isPlayer ? palette.playerRing : car.colorHex}
                  strokeWidth={0.8}
                  strokeOpacity={0.65}
                />
              )}
              <rect
                x={place.boxX.toFixed(1)}
                y={place.boxY.toFixed(1)}
                width={place.boxW}
                height={place.boxH}
                rx={2.5}
                fill={car.isPlayer ? palette.labelPlayerBg : palette.labelBg}
                stroke={car.isPlayer ? palette.playerRing : palette.labelBorder}
                strokeWidth={car.isPlayer ? 1.1 : 0.7}
              />
              <text
                x={place.anchorX.toFixed(1)}
                y={place.anchorY.toFixed(1)}
                fontSize={car.isPlayer ? 9.5 : 8.2}
                fontWeight={car.isPlayer ? 700 : 600}
                fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                fill={car.isPlayer ? '#FFFFFF' : '#E2E8F0'}
              >
                {place.text}
              </text>
            </g>
          );
        })}
      </g>
    );
  }
);
TrackCarsSvgLayer.displayName = 'TrackCarsSvgLayer';

// ============================================================================
// COMPONENTE PRINCIPAL: F1TrackMapPanel (STARK PIT WALL)
// ============================================================================

export interface F1TrackMapPanelProps {
  trackMap: F1TrackMapClientSnapshot | null;
  f1Telemetry: F1TrackMapTelemetryInput | null;
  hudTheme: F1TrackMapTheme;
  ecoMode?: boolean;
  variant?: F1TrackMapVariant;
  fillContainer?: boolean;
}

export const F1TrackMapPanel: React.FC<F1TrackMapPanelProps> = ({
  trackMap,
  f1Telemetry,
  hudTheme,
  variant = 'race',
  fillContainer = false,
}) => {
  const isCompact = variant === 'compact';
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stableRotationRef = useRef<{
    sessionKey: string;
    rotationDeg: F1TrackMapRotationDeg;
  } | null>(null);
  const framingRetentionRef = useRef<F1TrackMapFramingRetentionState>(
    createInitialTrackMapFramingRetentionState()
  );

  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: fillContainer ? 440 : 560,
    height: isCompact ? 104 : fillContainer ? 186 : 236,
  });
  const [showAllLabels, setShowAllLabels] = useState<boolean>(true);
  const [mapZoomIdx, setMapZoomIdx] = useState<number>(1); // 1.0x (100%)

  const mapZoom = F1_TRACK_MAP_ZOOM_STEPS[mapZoomIdx] ?? 1.0;

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(200, Math.round(rect.width));
      const nextH = Math.max(
        isCompact ? 92 : fillContainer ? 148 : 180,
        Math.round(rect.height)
      );
      setViewport((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH }
      );
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isCompact, fillContainer]);

  const palette = useMemo(() => resolveF1TrackMapPalette(hudTheme), [hudTheme]);
  const telemetryActive = Boolean(f1Telemetry?.active);

  const effectiveTrackId = trackMap?.trackId ?? f1Telemetry?.trackId ?? null;
  const effectiveTrackLength =
    trackMap?.trackLength ?? f1Telemetry?.trackLength ?? null;
  const trackName = useMemo(
    () => resolveF1TrackNamePt(effectiveTrackId),
    [effectiveTrackId]
  );

  const coveragePct = trackMap
    ? Math.min(100, Math.max(0, Math.round((trackMap.coverage || 0) * 100)))
    : 0;

  const statusMeta = useMemo(
    () => resolveTrackMapStatusMeta(trackMap, telemetryActive),
    [trackMap, telemetryActive]
  );

  const sessionKey = `${f1Telemetry?.sessionUID || 'nosess'}|${effectiveTrackId ?? 'notrk'}`;

  const activeCars = useMemo(() => {
    if (!telemetryActive && !f1Telemetry?.playerMotion) return [];
    return resolveActiveTrackMapCars({
      opponents: f1Telemetry?.opponents ?? null,
      playerMotion: f1Telemetry?.playerMotion ?? null,
      playerCarIndex: f1Telemetry?.playerCarIndex ?? null,
      playerPosition: f1Telemetry?.position ?? null,
      playerPitStatus: f1Telemetry?.pitStatus ?? null,
      sessionUID: f1Telemetry?.sessionUID ?? null,
      fallbackPlayerHex: palette.playerFill,
    });
  }, [
    telemetryActive,
    f1Telemetry?.opponents,
    f1Telemetry?.playerMotion,
    f1Telemetry?.playerCarIndex,
    f1Telemetry?.position,
    f1Telemetry?.pitStatus,
    f1Telemetry?.sessionUID,
    palette.playerFill,
  ]);

  // HF-2026-PIT-EXIT + HF-2026-PIT-EXIT.1:
  // Retenção visual determinística com invalidação em mudança de jogador e Flashback,
  // validação física + conectividade independente do nº de carros e recuperação automática.
  const effectiveFramingBounds = useMemo(() => {
    let baseGeomBounds: F1TrackMapClientBounds | null = trackMap?.bounds ?? null;
    if (
      !baseGeomBounds &&
      trackMap &&
      Array.isArray(trackMap.segments) &&
      trackMap.segments.length > 0
    ) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const seg of trackMap.segments) {
        if (!Array.isArray(seg)) continue;
        for (const pt of seg) {
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) continue;
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.z < minZ) minZ = pt.z;
          if (pt.z > maxZ) maxZ = pt.z;
        }
      }
      if (
        Number.isFinite(minX) &&
        Number.isFinite(maxX) &&
        Number.isFinite(minZ) &&
        Number.isFinite(maxZ)
      ) {
        baseGeomBounds = {
          minX,
          maxX,
          minZ,
          maxZ,
          width: Math.max(0, maxX - minX),
          height: Math.max(0, maxZ - minZ),
        };
      }
    }

    const hasSegments = Boolean(
      trackMap && Array.isArray(trackMap.segments) && trackMap.segments.length > 0
    );

    const stepRes = stepTrackMapFramingRetentionState(framingRetentionRef.current, {
      telemetryActive,
      sessionUID: f1Telemetry?.sessionUID ?? null,
      trackId: effectiveTrackId,
      trackLength: effectiveTrackLength,
      playerCarIndex: f1Telemetry?.playerCarIndex ?? null,
      playerMotionCarIdx: f1Telemetry?.playerMotion?.carIdx ?? null,
      playerSessionTime: f1Telemetry?.playerMotion?.sessionTime ?? null,
      playerFrameIdentifier: f1Telemetry?.playerMotion?.frameIdentifier ?? null,
      currentLap: f1Telemetry?.currentLap ?? null,
      trackMapAvailable: Boolean(trackMap?.available && hasSegments),
      geomBounds: hasSegments ? baseGeomBounds : null,
      observedBuckets: trackMap?.observedBuckets ?? 0,
      closed: trackMap?.closed ?? false,
      coverage: trackMap?.coverage ?? 0,
      source: trackMap?.source ?? null,
      referenceCarIdx: trackMap?.referenceCarIdx ?? null,
      activeCars,
      advanceRetainedDecay: true,
    });

    framingRetentionRef.current = stepRes.state;
    return stepRes.bounds;
  }, [
    telemetryActive,
    f1Telemetry?.sessionUID,
    f1Telemetry?.playerCarIndex,
    f1Telemetry?.playerMotion?.carIdx,
    f1Telemetry?.playerMotion?.sessionTime,
    f1Telemetry?.playerMotion?.frameIdentifier,
    f1Telemetry?.currentLap,
    effectiveTrackId,
    effectiveTrackLength,
    trackMap,
    activeCars,
  ]);

  const effectiveFramingSignature = effectiveFramingBounds
    ? `${Math.round(effectiveFramingBounds.minX)},${Math.round(effectiveFramingBounds.maxX)},${Math.round(effectiveFramingBounds.minZ)},${Math.round(effectiveFramingBounds.maxZ)}`
    : 'none';

  const geometrySignature = useMemo(() => {
    if (!trackMap) return 'none';
    const b = trackMap.bounds;
    const bKey = b
      ? `${b.minX.toFixed(1)},${b.maxX.toFixed(1)},${b.minZ.toFixed(1)},${b.maxZ.toFixed(1)}`
      : 'nobounds';
    return `${trackMap.trackId ?? 'n'}|${trackMap.source}|${trackMap.closed ? 1 : 0}|${trackMap.observedBuckets}|${trackMap.totalBuckets}|${trackMap.segments.length}|${bKey}|${trackMap.updatedAtMs ?? 0}`;
  }, [trackMap]);

  const geometryModel = useMemo(() => {
    if (!trackMap || !trackMap.segments || trackMap.segments.length === 0) {
      if (stableRotationRef.current?.sessionKey !== sessionKey) {
        stableRotationRef.current = null;
      }
      return {
        transform: null as F1TrackMapTransform | null,
        renderSegments: [] as F1TrackMapRenderSegment[],
        startFinishMarker: null as F1TrackMapStartFinishMarker | null,
      };
    }

    const prevRot =
      stableRotationRef.current?.sessionKey === sessionKey
        ? stableRotationRef.current.rotationDeg
        : null;

    const transform = computeTrackMapTransform({
      bounds: effectiveFramingBounds ?? trackMap.bounds,
      segments: trackMap.segments,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      padding: isCompact ? 14 : fillContainer ? 18 : 24,
      trackLength: effectiveTrackLength,
      closed: trackMap.closed,
      coverage: trackMap.coverage,
      source: trackMap.source,
      zoom: mapZoom,
      preferredRotationDeg: prevRot,
      allowAutoRotate: true,
    });

    if (transform) {
      stableRotationRef.current = {
        sessionKey,
        rotationDeg: transform.rotationDeg,
      };
    }

    const { renderSegments, startFinishMarker } = buildTrackRenderSegments(
      trackMap.segments,
      transform,
      trackMap.closed
    );

    return { transform, renderSegments, startFinishMarker };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    geometrySignature,
    effectiveFramingSignature,
    sessionKey,
    viewport.width,
    viewport.height,
    effectiveTrackLength,
    mapZoom,
    isCompact,
    fillContainer,
  ]);

  const lapMeta = useMemo(
    () =>
      formatF1SessionLapLabel({
        sessionType: f1Telemetry?.sessionType ?? null,
        currentLap: f1Telemetry?.currentLap ?? null,
        totalLaps: f1Telemetry?.totalLaps ?? null,
        active: telemetryActive,
      }),
    [
      f1Telemetry?.sessionType,
      f1Telemetry?.currentLap,
      f1Telemetry?.totalLaps,
      telemetryActive,
    ]
  );

  const hasRenderableGeometry =
    geometryModel.transform !== null && geometryModel.renderSegments.length > 0;

  return (
    <div
      className={`stark-card rounded-lg px-2 py-1.5 ${
        fillContainer ? 'h-full flex flex-col gap-1' : 'space-y-1'
      }`}
      data-testid="f1-live-track-map"
    >
      {/* Cabeçalho técnico limpo (sem cápsulas redundantes): Circuito · Progresso · Carros · Estado */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[9.5px] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-bold tracking-wider uppercase stark-text-primary shrink-0">
            MAPA DE PISTA
          </span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className="font-semibold stark-text-strong truncate">
            {trackName}
          </span>
          {geometryModel.transform?.rotationDeg === 90 && (
            <span className="text-[8.5px] stark-text-dim shrink-0">90°</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap tabular-nums text-[9px]">
          <span className="stark-text-muted">{lapMeta.compactLapText}</span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className="stark-text-strong font-bold">{coveragePct}%</span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className="stark-text-muted">
            {activeCars.length}/{F1_TRACK_MAP_MAX_CARS}
          </span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className={`font-bold tracking-wide uppercase ${statusMeta.toneClass}`}>
            {statusMeta.label}
          </span>
        </div>
      </div>

      {/* Palco SVG dominante e responsivo */}
      <div
        ref={stageRef}
        className={`relative w-full rounded-md border border-[var(--stark-border-subtle)] overflow-hidden ${
          isCompact
            ? 'h-[98px]'
            : fillContainer
            ? 'flex-1 min-h-[164px]'
            : 'h-48 sm:h-56'
        }`}
        style={{ backgroundColor: palette.stageBg }}
      >
        {hasRenderableGeometry && geometryModel.transform ? (
          <svg
            width="100%"
            height="100%"
            viewBox={`0 0 ${viewport.width} ${viewport.height}`}
            preserveAspectRatio="xMidYMid meet"
            className="block w-full h-full select-none"
            role="img"
            aria-label={`Mapa real do circuito ${trackName}`}
          >
            <TrackGeometrySvgLayer
              renderSegments={geometryModel.renderSegments}
              startFinishMarker={geometryModel.startFinishMarker}
              palette={palette}
              isStale={statusMeta.isStale}
              viewportWidth={viewport.width}
              viewportHeight={viewport.height}
            />
            <TrackCarsSvgLayer
              cars={activeCars}
              transform={geometryModel.transform}
              palette={palette}
              showLabels={showAllLabels}
              compactMode={isCompact}
            />
          </svg>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-center px-3 font-mono">
            <span className="text-[10.5px] font-bold tracking-widest uppercase stark-text-primary">
              {telemetryActive
                ? 'A RECONSTRUIR TRAÇADO REAL DO CIRCUITO...'
                : 'AGUARDANDO SESSÃO F1 25 (UDP 2026)'}
            </span>
            <span className="text-[9.5px] stark-text-dim mt-1">
              {telemetryActive
                ? 'Geometria gerada em tempo real a partir das coordenadas do monolugar.'
                : 'Sem coordenadas reais ativas. O circuito surgirá automaticamente em pista.'}
            </span>
          </div>
        )}

        {/* Rodapé técnico discreto com disponibilidade, controlo de escala visual do mapa e etiquetas */}
        <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between gap-2 pointer-events-none font-mono text-[9px]">
          <span className="px-1.5 py-0.5 rounded bg-[#020712]/80 border border-[var(--stark-border-subtle)] stark-text-muted tabular-nums">
            {statusMeta.dataAvailabilityLabel}
            {trackMap && trackMap.totalBuckets > 0
              ? ` · ${trackMap.observedBuckets}/${trackMap.totalBuckets} pts`
              : ''}
          </span>

          {hasRenderableGeometry && !isCompact && (
            <div className="flex items-center gap-1 pointer-events-auto">
              <button
                type="button"
                disabled={mapZoomIdx <= 0}
                onClick={() => setMapZoomIdx((i) => Math.max(0, i - 1))}
                className="px-1.5 py-0.5 rounded bg-[#020712]/88 border border-[var(--stark-border-subtle)] stark-text-muted hover:stark-text-strong disabled:opacity-40 transition-colors cursor-pointer"
                title="Reduzir escala visual do mapa"
                aria-label="Reduzir escala do mapa"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setMapZoomIdx(1)}
                className="px-1.5 py-0.5 rounded bg-[#020712]/88 border border-[var(--stark-border-subtle)] stark-text-strong tabular-nums hover:border-[var(--stark-primary)] transition-colors cursor-pointer"
                title="Repor escala visual do mapa para 100%"
              >
                {Math.round(mapZoom * 100)}%
              </button>
              <button
                type="button"
                disabled={mapZoomIdx >= F1_TRACK_MAP_ZOOM_STEPS.length - 1}
                onClick={() =>
                  setMapZoomIdx((i) =>
                    Math.min(F1_TRACK_MAP_ZOOM_STEPS.length - 1, i + 1)
                  )
                }
                className="px-1.5 py-0.5 rounded bg-[#020712]/88 border border-[var(--stark-border-subtle)] stark-text-muted hover:stark-text-strong disabled:opacity-40 transition-colors cursor-pointer"
                title="Ampliar escala visual do mapa"
                aria-label="Ampliar escala do mapa"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => setShowAllLabels((v) => !v)}
                className="px-1.5 py-0.5 rounded bg-[#020712]/88 border border-[var(--stark-border-subtle)] stark-text-muted hover:stark-text-strong transition-colors cursor-pointer whitespace-nowrap"
                title="Alternar siglas dos adversários no mapa"
              >
                {showAllLabels ? 'SIGLAS: AUTO' : 'SIGLAS: JOGADOR'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
