import React, { useEffect, useMemo, useRef, useState } from 'react';

// ============================================================================
// FASE F1.4-C1 — LIVE TRACK MAP (COMPONENTE VISUAL REACT + SVG)
// Âmbito exclusivo: F1 25 · UDP Format 2026 · 24 Carros
// - Consome exclusivamente geometria real produzida pela F1.4-A2.2 (`trackMap`)
//   e posições reais dos carros (`playerMotion` + `opponents[]`).
// - Zero bibliotecas gráficas externas, zero chamadas HTTP extra, zero polígonos
//   inventados, zero união artificial entre segmentos disjuntos.
// ============================================================================

export type F1TrackMapTheme = 'cyan' | 'gold' | 'crimson' | 'emerald';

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

export interface F1TrackMapThemePalette {
  trackCasing: string;
  trackLine: string;
  trackLineDim: string;
  gridStroke: string;
  startFinishStroke: string;
  playerRing: string;
  playerFill: string;
  badgeBg: string;
  badgeBorder: string;
  accentHex: string;
  primaryHex: string;
}

export const F1_TRACK_MAP_MAX_CARS = 24;
export const F1_TRACK_MAP_CLOSURE_VISUAL_MAX_GAP_M = 40;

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
    trackCasing: 'rgba(0, 243, 255, 0.22)',
    trackLine: '#00F3FF',
    trackLineDim: 'rgba(0, 243, 255, 0.42)',
    gridStroke: 'rgba(0, 243, 255, 0.08)',
    startFinishStroke: '#FF9900',
    playerRing: '#FFFFFF',
    playerFill: '#00F3FF',
    badgeBg: 'rgba(0, 243, 255, 0.12)',
    badgeBorder: 'rgba(0, 243, 255, 0.38)',
    accentHex: '#FF9900',
    primaryHex: '#00F3FF',
  },
  gold: {
    trackCasing: 'rgba(251, 191, 36, 0.24)',
    trackLine: '#FBBF24',
    trackLineDim: 'rgba(251, 191, 36, 0.44)',
    gridStroke: 'rgba(251, 191, 36, 0.09)',
    startFinishStroke: '#00E5FF',
    playerRing: '#FFFBEB',
    playerFill: '#FBBF24',
    badgeBg: 'rgba(251, 191, 36, 0.14)',
    badgeBorder: 'rgba(251, 191, 36, 0.40)',
    accentHex: '#00E5FF',
    primaryHex: '#FBBF24',
  },
  crimson: {
    trackCasing: 'rgba(248, 113, 113, 0.24)',
    trackLine: '#F87171',
    trackLineDim: 'rgba(248, 113, 113, 0.44)',
    gridStroke: 'rgba(248, 113, 113, 0.09)',
    startFinishStroke: '#FBBF24',
    playerRing: '#FFF1F2',
    playerFill: '#F87171',
    badgeBg: 'rgba(248, 113, 113, 0.14)',
    badgeBorder: 'rgba(248, 113, 113, 0.40)',
    accentHex: '#FBBF24',
    primaryHex: '#F87171',
  },
  emerald: {
    trackCasing: 'rgba(52, 211, 153, 0.22)',
    trackLine: '#34D399',
    trackLineDim: 'rgba(52, 211, 153, 0.44)',
    gridStroke: 'rgba(52, 211, 153, 0.08)',
    startFinishStroke: '#38BDF8',
    playerRing: '#ECFDF5',
    playerFill: '#34D399',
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
 * Calcula a transformação 2D determinística (mundo -> viewport SVG) preservando
 * rigorosamente a proporção real (aspect ratio 1:1), centragem simétrica, suporte
 * a coordenadas negativas e proteção contra bounds degenerados / divisão por zero.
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
}): F1TrackMapTransform | null {
  const {
    bounds,
    segments,
    viewportWidth,
    viewportHeight,
    padding = 18,
    trackLength = null,
    closed = false,
    coverage = 0,
  } = params;

  const safeW = Number.isFinite(viewportWidth) ? Math.max(40, viewportWidth) : 320;
  const safeH = Number.isFinite(viewportHeight) ? Math.max(40, viewportHeight) : 180;
  const safePad = Math.max(4, Math.min(padding, Math.min(safeW, safeH) * 0.25));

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
  const scale = Math.min(innerW / safeSpanX, innerH / safeSpanZ);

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
    viewportWidth: safeW,
    viewportHeight: safeH,
    padding: safePad,
  };
}

export function projectTrackPoint(
  worldX: number,
  worldZ: number,
  transform: F1TrackMapTransform
): F1TrackMapProjectedPoint | null {
  if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return null;
  const sx = transform.viewportWidth / 2 + (worldX - transform.centerX) * transform.scale;
  const sy = transform.viewportHeight / 2 + (worldZ - transform.centerZ) * transform.scale;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
  return { sx, sy };
}

/**
 * Converte os segmentos reais em polilinhas independentes para SVG.
 * REGRA CRÍTICA (T04 / T05):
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
          const halfTick = 6;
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
 * - Filtra slots vazios/inativos (`resultStatus === 0 | 1`, `teamId === 65535 && raceNumber === 0 && carPosition === null`, sem motion válido).
 * - Nunca descarta um carro ativo apenas por passar em `(0, 0)`.
 * - Nunca duplica o carro do jogador quando presente simultaneamente em `playerMotion` e `opponents[]`.
 * - Ordena o carro do jogador para o fim do array (topo da camada visual).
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

      // Filtra slots inválidos ou inativos (0 = Invalid, 1 = Inactive)
      if (opp.resultStatus === 0 || opp.resultStatus === 1) {
        continue;
      }

      // Filtra slots vazios de grelha 24 carros sem participante real nem posição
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

  // Reconcilia playerMotion sem NUNCA duplicar o carro do jogador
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
        // Garante que nenhum outro slot ficou marcado como isPlayer por erro de índice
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

  // Z-order determinístico: retirados no fundo -> adversários ativos -> jogador sempre no topo
  list.sort((a, b) => {
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? 1 : -1;
    if (a.isRetiredOrDsq !== b.isRetiredOrDsq) {
      return a.isRetiredOrDsq ? -1 : 1;
    }
    const posA = a.carPosition ?? 99;
    const posB = b.carPosition ?? 99;
    if (posA !== posB) return posB - posA; // P1 desenhado acima de P20
    return a.carIdx - b.carIdx;
  });

  return list.slice(0, F1_TRACK_MAP_MAX_CARS);
}

export function resolveTrackMapStatusMeta(
  trackMap: F1TrackMapClientSnapshot | null | undefined,
  telemetryActive: boolean
): {
  label: string;
  toneClass: string;
  isStale: boolean;
} {
  if (!telemetryActive && (!trackMap || !trackMap.available)) {
    return {
      label: 'SESSÃO INATIVA',
      toneClass: 'text-slate-400 border-slate-500/35 bg-slate-900/50',
      isStale: true,
    };
  }
  if (!trackMap || (!trackMap.available && trackMap.observedBuckets === 0)) {
    return {
      label: 'SEM GEOMETRIA',
      toneClass: 'text-amber-300 border-amber-400/35 bg-amber-500/10',
      isStale: false,
    };
  }
  if (!trackMap.freshness?.fresh) {
    return {
      label: 'DESATUALIZADO',
      toneClass: 'text-amber-300 border-amber-400/40 bg-amber-500/10',
      isStale: true,
    };
  }
  if (trackMap.closed && trackMap.source === 'player_confirmed') {
    return {
      label: 'CIRCUITO FECHADO',
      toneClass: 'text-emerald-300 border-emerald-400/45 bg-emerald-500/15',
      isStale: false,
    };
  }
  if (trackMap.source === 'player_confirmed') {
    return {
      label: 'CONFIRMADO (PARCIAL)',
      toneClass: 'text-cyan-200 border-cyan-400/40 bg-cyan-500/15',
      isStale: false,
    };
  }
  return {
    label: 'EM CONSTRUÇÃO',
    toneClass: 'text-amber-200 border-amber-400/40 bg-amber-500/10',
    isStale: false,
  };
}

// ============================================================================
// CAMADA 1 (MEMOIZADA): GEOMETRIA DO CIRCUITO
// Só redesenha quando a geometria/bounds/estado/dimensões ou tema mudam.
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
        {/* Grelha tática subtil de telemetria */}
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
              r={2.5}
              fill={strokeMain}
            />
          ) : (
            <g key={`seg-${idx}`}>
              <polyline
                points={seg.pointsAttr}
                fill="none"
                stroke={palette.trackCasing}
                strokeWidth={7}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={seg.pointsAttr}
                fill="none"
                stroke={strokeMain}
                strokeWidth={2.4}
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
              stroke={palette.startFinishStroke}
              strokeWidth={2.4}
              strokeLinecap="round"
            />
            <circle
              cx={startFinishMarker.cx}
              cy={startFinishMarker.cy}
              r={2}
              fill={palette.startFinishStroke}
            />
          </g>
        )}
      </g>
    );
  }
);
TrackGeometrySvgLayer.displayName = 'TrackGeometrySvgLayer';

// ============================================================================
// CAMADA 2 (ATUALIZAÇÃO LEVE): CARROS EM TEMPO REAL (ATÉ 24 CARROS)
// ============================================================================

interface TrackCarsSvgLayerProps {
  cars: F1TrackMapActiveCar[];
  transform: F1TrackMapTransform;
  palette: F1TrackMapThemePalette;
  showLabels: boolean;
}

const TrackCarsSvgLayer = React.memo<TrackCarsSvgLayerProps>(
  ({ cars, transform, palette, showLabels }) => {
    return (
      <g className="f1-track-cars-layer">
        {cars.map((car) => {
          const pt = projectTrackPoint(
            car.worldPositionX,
            car.worldPositionZ,
            transform
          );
          if (!pt) return null;

          const opacity = car.isRetiredOrDsq ? 0.32 : car.inPit ? 0.78 : 1;
          const radius = car.isPlayer ? 5.2 : 3.5;

          return (
            <g
              key={`car-${car.carIdx}`}
              transform={`translate(${pt.sx.toFixed(1)}, ${pt.sy.toFixed(1)})`}
              opacity={opacity}
            >
              {car.isPlayer && (
                <circle
                  r={8.5}
                  fill="none"
                  stroke={palette.playerRing}
                  strokeWidth={1.3}
                  strokeOpacity={0.85}
                />
              )}
              {car.inPit && (
                <circle
                  r={radius + 2.4}
                  fill="none"
                  stroke="#FBBF24"
                  strokeWidth={1}
                  strokeDasharray="2,1.5"
                />
              )}
              <circle
                r={radius}
                fill={car.colorHex}
                stroke={car.isPlayer ? palette.playerRing : '#020712'}
                strokeWidth={car.isPlayer ? 1.8 : 1.1}
              />
              {(showLabels || car.isPlayer) && !car.isRetiredOrDsq && (
                <g transform={`translate(${radius + 3.5}, 3)`}>
                  <text
                    x={0}
                    y={0}
                    fontSize={car.isPlayer ? 9.5 : 8}
                    fontWeight={car.isPlayer ? 700 : 600}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                    fill="#020712"
                    stroke="#020712"
                    strokeWidth={2.6}
                    paintOrder="stroke"
                  >
                    {car.abbreviation}
                    {car.inPit ? ' PIT' : ''}
                  </text>
                  <text
                    x={0}
                    y={0}
                    fontSize={car.isPlayer ? 9.5 : 8}
                    fontWeight={car.isPlayer ? 700 : 600}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                    fill={car.isPlayer ? '#FFFFFF' : '#E2E8F0'}
                  >
                    {car.abbreviation}
                    {car.inPit ? ' PIT' : ''}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </g>
    );
  }
);
TrackCarsSvgLayer.displayName = 'TrackCarsSvgLayer';

// ============================================================================
// COMPONENTE PRINCIPAL: F1TrackMapPanel
// ============================================================================

export interface F1TrackMapPanelProps {
  trackMap: F1TrackMapClientSnapshot | null;
  f1Telemetry: F1TrackMapTelemetryInput | null;
  hudTheme: F1TrackMapTheme;
  ecoMode?: boolean;
}

export const F1TrackMapPanel: React.FC<F1TrackMapPanelProps> = ({
  trackMap,
  f1Telemetry,
  hudTheme,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: 440,
    height: 176,
  });
  const [showAllLabels, setShowAllLabels] = useState<boolean>(true);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(220, Math.round(rect.width));
      const nextH = Math.max(140, Math.round(rect.height));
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
  }, []);

  const palette = useMemo(() => resolveF1TrackMapPalette(hudTheme), [hudTheme]);
  const telemetryActive = Boolean(f1Telemetry?.active);

  const effectiveTrackId =
    trackMap?.trackId ?? f1Telemetry?.trackId ?? null;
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

  // Assinatura estável de geometria para evitar reconstrução do traçado quando só os carros mexem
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
      return {
        transform: null as F1TrackMapTransform | null,
        renderSegments: [] as F1TrackMapRenderSegment[],
        startFinishMarker: null as F1TrackMapStartFinishMarker | null,
      };
    }

    const transform = computeTrackMapTransform({
      bounds: trackMap.bounds,
      segments: trackMap.segments,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      padding: 18,
      trackLength: trackMap.trackLength ?? f1Telemetry?.trackLength ?? null,
      closed: trackMap.closed,
      coverage: trackMap.coverage,
    });

    const { renderSegments, startFinishMarker } = buildTrackRenderSegments(
      trackMap.segments,
      transform,
      trackMap.closed
    );

    return { transform, renderSegments, startFinishMarker };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    geometrySignature,
    viewport.width,
    viewport.height,
    f1Telemetry?.trackLength,
  ]);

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

  const currentLap = f1Telemetry?.currentLap ?? 0;
  const totalLaps = f1Telemetry?.totalLaps ?? null;
  const lapLabel =
    currentLap > 0
      ? totalLaps && totalLaps > 0
        ? `Volta ${currentLap}/${totalLaps}`
        : `Volta ${currentLap}`
      : 'Volta --';

  const hasRenderableGeometry =
    geometryModel.transform !== null && geometryModel.renderSegments.length > 0;

  return (
    <div
      className="stark-card rounded-lg px-2.5 py-2 space-y-1.5"
      data-testid="f1-live-track-map"
    >
      {/* Cabeçalho tático: LIVE TRACK MAP · Circuito · Volta · Cobertura · Estado */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[9.5px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-bold tracking-wider uppercase stark-text-primary shrink-0">
            LIVE TRACK MAP
          </span>
          <span className="stark-text-dim">·</span>
          <span className="font-semibold stark-text-strong truncate">
            {trackName}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="stark-text-muted tabular-nums">{lapLabel}</span>
          <span className="stark-text-dim">·</span>
          <span className="stark-text-strong font-semibold tabular-nums">
            {coveragePct}%
          </span>
          <span
            className={`px-1.5 py-0.5 rounded border text-[8.5px] font-bold tracking-wider uppercase ${statusMeta.toneClass}`}
          >
            {statusMeta.label}
          </span>
        </div>
      </div>

      {/* Palco SVG responsivo com separação de camadas (Geometria memoizada vs Carros ao vivo) */}
      <div
        ref={stageRef}
        className="relative w-full h-44 rounded-md border border-[var(--stark-border-subtle)] bg-[#020712]/80 overflow-hidden"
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
            />
          </svg>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-center px-3 font-mono">
            <span className="text-[10px] font-bold tracking-widest uppercase stark-text-primary">
              {telemetryActive
                ? 'A RECONSTRUIR TRAÇADO REAL DO CIRCUITO...'
                : 'AGUARDANDO SESSÃO F1 25 (UDP 2026)'}
            </span>
            <span className="text-[9px] stark-text-dim mt-1">
              {telemetryActive
                ? 'Geometria gerada em tempo real a partir das coordenadas do monolugar.'
                : 'Sem coordenadas reais ativas. O circuito surgirá automaticamente em pista.'}
            </span>
          </div>
        )}

        {/* Rodapé discreto interno com contagem da grelha e alternância de etiquetas */}
        <div className="absolute bottom-1 left-1.5 right-1.5 flex items-center justify-between pointer-events-none font-mono text-[8.5px]">
          <span className="px-1.5 py-0.5 rounded bg-[#020712]/80 border border-[var(--stark-border-subtle)] stark-text-muted tabular-nums">
            {activeCars.length}/{F1_TRACK_MAP_MAX_CARS} CARROS
            {trackMap && trackMap.totalBuckets > 0
              ? ` · ${trackMap.observedBuckets}/${trackMap.totalBuckets} PTS`
              : ''}
          </span>
          {hasRenderableGeometry && (
            <button
              type="button"
              onClick={() => setShowAllLabels((v) => !v)}
              className="pointer-events-auto px-1.5 py-0.5 rounded bg-[#020712]/85 border border-[var(--stark-border-subtle)] stark-text-muted hover:stark-text-strong transition-colors"
              title="Alternar abreviaturas dos adversários no mapa"
            >
              {showAllLabels ? 'SIGLAS: ON' : 'SIGLAS: JOGADOR'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
