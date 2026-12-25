import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { jarvisFetch } from '../services/jarvisAuthFetch';
import {
  F1TrackMapPanel,
  F1TrackMapClientSnapshot,
  F1ClientCarMotion,
  F1ClientOpponent,
  formatF1SessionLapLabel,
  resolveF1TrackMapPalette,
} from './F1TrackMapPanel';

export type { F1TrackMapClientSnapshot };

export type F1ClientTyresFour = { rl: number; rr: number; fl: number; fr: number };
export type F1ClientTyreCorner = 'fl' | 'fr' | 'rl' | 'rr';

export type F1ClientRaceControlState =
  | 'GREEN'
  | 'FULL_SAFETY_CAR'
  | 'VIRTUAL_SAFETY_CAR'
  | 'SAFETY_CAR_RETURNING'
  | 'RESTART_PENDING'
  | 'YELLOW_LOCAL'
  | 'RED_FLAG'
  | 'FORMATION_LAP'
  | 'UNKNOWN'
  | 'SESSION_INACTIVE'
  | 'SESSION_TERMINAL';

export interface F1ClientTelemetryData {
  active: boolean;
  sessionState?: string;
  position: number;
  currentLap: number;
  totalLaps?: number | null;
  sessionType?: number | null;
  speedKmh: number;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  drsAllowedAvailable?: boolean;
  gapToCarAheadSec: number | null;
  gapToCarBehindSec?: number | null;
  gapToRaceLeaderSec?: number | null;
  visualTyreCompound: string;
  visualTyreLabelPt: string;
  tyresAgeLaps: number | null;
  tyresWear: F1ClientTyresFour | null;
  maxTyreWear: number | null;
  mostWornTyreLabelPt: string;
  tyresDamage?: F1ClientTyresFour | null;
  brakesDamage?: F1ClientTyresFour | null;
  tyreBlisters?: F1ClientTyresFour | null;
  tyresSurfaceTempC: F1ClientTyresFour | null;
  tyresInnerTempC: F1ClientTyresFour | null;
  brakesTempC?: F1ClientTyresFour | null;
  tyresPressurePsi?: F1ClientTyresFour | null;
  engineTempC?: number | null;
  trackTempC?: number | null;
  airTempC?: number | null;
  weatherStatus?: number | null;
  fuelInTankKg: number | null;
  fuelRemainingLaps: number | null;
  fuelMix: number | null;
  ersBatteryPct: number | null;
  ersDeployMode: number | null;
  frontLeftWingDamage: number | null;
  frontRightWingDamage: number | null;
  rearWingDamage: number | null;
  floorDamage: number | null;
  diffuserDamage?: number | null;
  sidepodDamage?: number | null;
  drsFault?: number | null;
  ersFault?: number | null;
  gearBoxDamage?: number | null;
  engineDamage?: number | null;
  engineBlown?: number | null;
  engineSeized?: number | null;
  penaltiesSec?: number;
  cornerWarnings?: number;
  totalWarnings?: number;
  currentLapInvalid?: number;
  unservedDriveThroughPens?: number;
  unservedStopGoPens?: number;
  alertsEnabled: boolean;
  // Campos C1.4.1 / C1.5 / F1.4-A1 já expostos por GET /api/jarvis/telemetry
  sessionUID?: string;
  playerCarIndex?: number | null;
  trackId?: number | null;
  trackLength?: number | null;
  pitStatus?: number | null;
  safetyCarStatus?: number | null;
  safetyCarDeltaSec?: number | null;
  raceControlState?: F1ClientRaceControlState | string;
  raceControlIntelligence?: {
    detailedState?: string;
    isVscEnding?: boolean;
    isScReturning?: boolean;
  } | null;
  combatStrategyAuthorized?: boolean;
  vehicleFiaFlag?: number | null;
  localYellowFlagActive?: boolean;
  redFlagActive?: boolean;
  mechanicalUrgencyLevel?: 'critical' | 'warning' | 'normal';
  fuel?: {
    available: boolean;
    inTankKg: number | null;
    remainingLaps: number | null;
    mix: number | null;
  };
  ers?: {
    available: boolean;
    batteryPct: number | null;
    deployMode: number | null;
  };
  temperatures?: {
    available: boolean;
    tyresAvailable?: boolean;
    brakesC: F1ClientTyresFour | null;
    tyresSurfaceC: F1ClientTyresFour | null;
    tyresInnerC: F1ClientTyresFour | null;
    engineC: number | null;
    trackC: number | null;
    airC: number | null;
  };
  tyres?: {
    available: boolean;
    visualCompound: string | null;
    visualLabelPt: string | null;
    ageLaps: number | null;
    pressurePsi: F1ClientTyresFour | null;
  };
  wear?: {
    available: boolean;
    tyres: F1ClientTyresFour | null;
    blisters: F1ClientTyresFour | null;
    maxTyreWear: number | null;
    mostWornTyreLabelPt: string | null;
  };
  puWear?: {
    available: boolean;
    mguh: number | null;
    es: number | null;
    ce: number | null;
    ice: number | null;
    mguk: number | null;
    tc: number | null;
  };
  damage?: {
    available: boolean;
    tyres: F1ClientTyresFour | null;
    brakes: F1ClientTyresFour | null;
    frontLeftWing: number | null;
    frontRightWing: number | null;
    rearWing: number | null;
    floor: number | null;
    diffuser: number | null;
    sidepod: number | null;
    gearBox: number | null;
    engine: number | null;
  };
  faults?: {
    available: boolean;
    drsFault: number | null;
    ersFault: number | null;
    engineBlown: number | null;
    engineSeized: number | null;
  };
  freshness?: {
    nowMs?: number;
    sessionUID?: string;
    motion?: { received: boolean; fresh: boolean; ageMs: number | null };
    session?: { received: boolean; fresh: boolean; ageMs: number | null };
    lap?: { received: boolean; fresh: boolean; ageMs: number | null };
    carTelemetry?: { received: boolean; fresh: boolean; ageMs: number | null };
    carStatus?: { received: boolean; fresh: boolean; ageMs: number | null };
    carDamage?: { received: boolean; fresh: boolean; ageMs: number | null };
  };
  playerMotion?: F1ClientCarMotion | null;
  opponents?: F1ClientOpponent[];
  // HF02: Indicadores explícitos de disponibilidade e expiração parcial por categoria
  lapDataAvailable?: boolean;
  carTelemetryAvailable?: boolean;
  speedAvailable?: boolean;
  gearAvailable?: boolean;
  rpmAvailable?: boolean;
  sessionDataAvailable?: boolean;
  carStatusAvailable?: boolean;
  motionDataAvailable?: boolean;
  telemetryPartiallyStale?: boolean;
  dataStale?: boolean;
}

export type F1OverlayModeId = 'compact' | 'race' | 'engineer';

export interface F1OverlayRadioMeta {
  text: string;
  category: string | null;
  atMs: number | null;
  active: boolean;
}

export type F1OverlayLifecycleState =
  | 'STOPPED'
  | 'STARTING'
  | 'READY'
  | 'ACTIVE'
  | 'ERROR';

export interface F1OverlayAppliedStateSnapshot {
  revision: number;
  mode: F1OverlayModeId;
  locked: boolean;
  scale: number;
  width: number;
  height: number;
  x: number;
  y: number;
  opacity: number;
  theme: 'cyan' | 'gold' | 'crimson' | 'emerald';
  appliedAtMs: number;
}

export interface F1OverlayStatusSnapshot {
  supported: boolean;
  running: boolean;
  ready: boolean;
  lifecycleState?: F1OverlayLifecycleState;
  pid: number | null;
  requestedRevision?: number;
  appliedRevision?: number;
  appliedConfig?: F1OverlayAppliedStateSnapshot | null;
  hasSessionCustomization?: boolean;
  circuitTripped: boolean;
  lastError: string | null;
  lastRadio?: F1OverlayRadioMeta | null;
  config: {
    enabled: boolean;
    mode: F1OverlayModeId;
    locked: boolean;
    opacity: number;
    scale: number;
    x: number;
    y: number;
    customWidth?: number | null;
    customHeight?: number | null;
    theme: 'cyan' | 'gold' | 'crimson' | 'emerald';
    ecoMode: boolean;
  };
}

export interface F1OverlayPersistedPrefs {
  mode: F1OverlayModeId;
  locked: boolean;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  customWidth: number | null;
  customHeight: number | null;
}

export const F1_OVERLAY_PREFS_STORAGE_KEY = 'stark_f1_overlay_prefs_v1';

const VALID_OVERLAY_MODES = new Set<F1OverlayModeId>(['compact', 'race', 'engineer']);

function clampHudNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Reutiliza o mecanismo de persistência local existente (`localStorage`) para restaurar
 * posição, dimensões/escala, modo, bloqueio e opacidade sem criar novos ficheiros de
 * configuração e mantendo sempre `enabled: false` (fail-closed).
 */
export function loadPersistedF1OverlayPrefs(): F1OverlayPersistedPrefs | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(F1_OVERLAY_PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<F1OverlayPersistedPrefs>;
    if (!parsed || typeof parsed !== 'object') return null;

    const mode: F1OverlayModeId =
      typeof parsed.mode === 'string' && VALID_OVERLAY_MODES.has(parsed.mode as F1OverlayModeId)
        ? (parsed.mode as F1OverlayModeId)
        : 'race';
    const locked = typeof parsed.locked === 'boolean' ? parsed.locked : true;
    const opacity = Number(clampHudNumber(parsed.opacity, 0.35, 1.0, 0.9).toFixed(2));
    const scale = Number(clampHudNumber(parsed.scale, 0.75, 1.5, 1.0).toFixed(2));
    const x = Math.round(clampHudNumber(parsed.x, -3840, 7680, 40));
    const y = Math.round(clampHudNumber(parsed.y, -2160, 4320, 40));
    const customWidth =
      typeof parsed.customWidth === 'number' && Number.isFinite(parsed.customWidth) && parsed.customWidth >= 480
        ? Math.round(clampHudNumber(parsed.customWidth, 480, 2560, 860))
        : null;
    const customHeight =
      typeof parsed.customHeight === 'number' && Number.isFinite(parsed.customHeight) && parsed.customHeight >= 150
        ? Math.round(clampHudNumber(parsed.customHeight, 150, 1440, 388))
        : null;

    return {
      mode,
      locked,
      opacity,
      scale,
      x,
      y,
      customWidth: customWidth !== null && customHeight !== null ? customWidth : null,
      customHeight: customWidth !== null && customHeight !== null ? customHeight : null,
    };
  } catch {
    return null;
  }
}

export function savePersistedF1OverlayPrefs(
  cfg: Pick<
    F1OverlayStatusSnapshot['config'],
    'mode' | 'locked' | 'opacity' | 'scale' | 'x' | 'y' | 'customWidth' | 'customHeight'
  >
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const payload: F1OverlayPersistedPrefs = {
      mode: VALID_OVERLAY_MODES.has(cfg.mode) ? cfg.mode : 'race',
      locked: Boolean(cfg.locked),
      opacity: Number(clampHudNumber(cfg.opacity, 0.35, 1.0, 0.9).toFixed(2)),
      scale: Number(clampHudNumber(cfg.scale, 0.75, 1.5, 1.0).toFixed(2)),
      x: Math.round(clampHudNumber(cfg.x, -3840, 7680, 40)),
      y: Math.round(clampHudNumber(cfg.y, -2160, 4320, 40)),
      customWidth:
        typeof cfg.customWidth === 'number' && Number.isFinite(cfg.customWidth)
          ? Math.round(clampHudNumber(cfg.customWidth, 480, 2560, 860))
          : null,
      customHeight:
        typeof cfg.customHeight === 'number' && Number.isFinite(cfg.customHeight)
          ? Math.round(clampHudNumber(cfg.customHeight, 150, 1440, 388))
          : null,
    };
    window.localStorage.setItem(F1_OVERLAY_PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Silencioso se o storage estiver indisponível
  }
}

/**
 * Funde patches rápidos de configuração de forma determinística sem perder atributos
 * durante sequências rápidas de cliques (BUG-08 / CTRL18).
 */
export function coalesceF1OverlayPatch(
  pending: Partial<F1OverlayStatusSnapshot['config']> | null,
  incoming: Partial<F1OverlayStatusSnapshot['config']>
): Partial<F1OverlayStatusSnapshot['config']> {
  const merged: Partial<F1OverlayStatusSnapshot['config']> = {
    ...(pending || {}),
    ...incoming,
  };
  if (
    incoming.scale !== undefined &&
    incoming.customWidth === undefined &&
    incoming.customHeight === undefined
  ) {
    merged.customWidth = null;
    merged.customHeight = null;
  }
  return merged;
}

export type F1DamageSeverity =
  | 'unavailable'
  | 'healthy'
  | 'minor'
  | 'moderate'
  | 'high'
  | 'critical';

export interface F1ComponentDamageVisual {
  severity: F1DamageSeverity;
  pct: number | null;
  pctText: string;
  labelPt: string;
  fillHex: string;
  strokeHex: string;
  textClass: string;
  borderClass: string;
}

export interface F1RaceControlVisual {
  state: F1ClientRaceControlState;
  labelPt: string;
  shortLabelPt: string;
  bannerClass: string;
  accentHex: string;
  isNeutralized: boolean;
  isCriticalBanner: boolean;
}

export interface F1FuelVisual {
  available: boolean;
  tankKgText: string;
  secondaryValueText: string;
  secondaryLabelPt: string;
  statusLabelPt: string;
  toneClass: string;
  cardClass: string;
}

export interface F1ErsVisual {
  available: boolean;
  pct: number | null;
  pctText: string;
  modeText: string;
  barWidthPct: number;
  barClass: string;
}

export interface F1GapsVisual {
  aheadText: string;
  behindText: string;
  leaderText: string;
  isLeader: boolean;
  isLast: boolean;
}

export interface F1TyreCornerVisual {
  code: 'FL' | 'FR' | 'RL' | 'RR';
  corner: F1ClientTyreCorner;
  wearPct: number | null;
  damagePct: number | null;
  innerTempC: number | null;
  surfaceTempC: number | null;
  brakeTempC: number | null;
  brakeDamagePct: number | null;
  pressurePsi: number | null;
  wearSeverity: F1DamageSeverity;
  damageSeverity: F1DamageSeverity;
  combinedSeverity: F1DamageSeverity;
  cardClass: string;
  barClass: string;
  fillHex: string;
  strokeHex: string;
}

export interface F1ValidRadioVisual {
  visible: boolean;
  text: string;
  categoryLabelPt: string;
  isActive: boolean;
}

// ============================================================================
// FUNÇÕES PURAS DE SEMÂNTICA VISUAL STARK PIT WALL (F1.4-C2)
// ============================================================================

export function classifyF1ComponentDamage(
  pct: number | null | undefined,
  hasData: boolean
): F1ComponentDamageVisual {
  if (!hasData || typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0) {
    return {
      severity: 'unavailable',
      pct: null,
      pctText: '--',
      labelPt: 'N/D',
      fillHex: '#1E293B',
      strokeHex: '#475569',
      textClass: 'text-slate-400',
      borderClass: 'border-slate-600/50 bg-slate-900/60',
    };
  }
  const clamped = Math.min(100, Math.max(0, Math.round(pct)));
  if (clamped >= 65) {
    return {
      severity: 'critical',
      pct: clamped,
      pctText: `${clamped}%`,
      labelPt: 'CRÍTICO',
      fillHex: '#5B111C',
      strokeHex: '#F87171',
      textClass: 'text-red-300',
      borderClass: 'border-red-500/70 bg-red-950/50',
    };
  }
  if (clamped >= 35) {
    return {
      severity: 'high',
      pct: clamped,
      pctText: `${clamped}%`,
      labelPt: 'ELEVADO',
      fillHex: '#4A1F0A',
      strokeHex: '#FB923C',
      textClass: 'text-orange-300',
      borderClass: 'border-orange-500/65 bg-orange-950/45',
    };
  }
  if (clamped >= 15) {
    return {
      severity: 'moderate',
      pct: clamped,
      pctText: `${clamped}%`,
      labelPt: 'MODERADO',
      fillHex: '#422B08',
      strokeHex: '#FBBF24',
      textClass: 'text-amber-300',
      borderClass: 'border-amber-400/65 bg-amber-950/40',
    };
  }
  if (clamped >= 1) {
    return {
      severity: 'minor',
      pct: clamped,
      pctText: `${clamped}%`,
      labelPt: 'REDUZIDO',
      fillHex: '#1F3310',
      strokeHex: '#A3E635',
      textClass: 'text-lime-300',
      borderClass: 'border-lime-400/55 bg-lime-950/35',
    };
  }
  return {
    severity: 'healthy',
    pct: 0,
    pctText: '0%',
    labelPt: 'OK',
    fillHex: '#063226',
    strokeHex: '#34D399',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-500/50 bg-emerald-950/30',
  };
}

function classifyTyreWearSeverity(
  wearPct: number | null,
  hasData: boolean
): F1DamageSeverity {
  if (!hasData || wearPct === null || !Number.isFinite(wearPct) || wearPct < 0) {
    return 'unavailable';
  }
  if (wearPct >= 75) return 'critical';
  if (wearPct >= 60) return 'high';
  if (wearPct >= 45) return 'moderate';
  if (wearPct >= 25) return 'minor';
  return 'healthy';
}

const SEVERITY_RANK: Record<F1DamageSeverity, number> = {
  unavailable: 0,
  healthy: 1,
  minor: 2,
  moderate: 3,
  high: 4,
  critical: 5,
};

function severityToColors(sev: F1DamageSeverity): {
  fillHex: string;
  strokeHex: string;
  cardClass: string;
  barClass: string;
} {
  switch (sev) {
    case 'critical':
      return {
        fillHex: '#5B111C',
        strokeHex: '#F87171',
        cardClass: 'border-red-500/70 bg-red-950/45 text-red-200',
        barClass: 'stark-meter-fill-crit',
      };
    case 'high':
      return {
        fillHex: '#4A1F0A',
        strokeHex: '#FB923C',
        cardClass: 'border-orange-500/65 bg-orange-950/40 text-orange-200',
        barClass: 'stark-meter-fill-crit',
      };
    case 'moderate':
      return {
        fillHex: '#422B08',
        strokeHex: '#FBBF24',
        cardClass: 'border-amber-400/60 bg-amber-950/35 text-amber-200',
        barClass: 'stark-meter-fill-warn',
      };
    case 'minor':
      return {
        fillHex: '#132A24',
        strokeHex: '#34D399',
        cardClass: 'stark-card stark-text-strong',
        barClass: 'stark-meter-fill',
      };
    case 'healthy':
      return {
        fillHex: '#063226',
        strokeHex: '#34D399',
        cardClass: 'stark-card stark-text-strong',
        barClass: 'stark-meter-fill',
      };
    default:
      return {
        fillHex: '#1E293B',
        strokeHex: '#475569',
        cardClass: 'border-slate-600/45 bg-slate-900/50 text-slate-400',
        barClass: 'stark-meter-fill',
      };
  }
}

/**
 * Mapeia exclusivamente o estado oficial da máquina Race Control C1.4.1.
 * - NUNCA faz fallback para "PISTA LIMPA" quando o estado está ausente, inativo ou desconhecido.
 * - NUNCA interpreta `safetyCarStatus === 0` como autorização automática de ultrapassagem.
 */
export function resolveF1RaceControlVisual(
  telemetry: F1ClientTelemetryData | null
): F1RaceControlVisual {
  if (!telemetry || !telemetry.active) {
    return {
      state: 'SESSION_INACTIVE',
      labelPt: 'SESSÃO INATIVA',
      shortLabelPt: 'INATIVA',
      bannerClass: 'border-slate-500/50 bg-slate-900/75 text-slate-300',
      accentHex: '#94A3B8',
      isNeutralized: true,
      isCriticalBanner: false,
    };
  }

  const raw = telemetry.raceControlState;
  switch (raw) {
    case 'GREEN':
      return {
        state: 'GREEN',
        labelPt: 'PISTA LIMPA · BANDEIRA VERDE',
        shortLabelPt: 'PISTA LIMPA',
        bannerClass: 'border-emerald-400/60 bg-emerald-950/45 text-emerald-200',
        accentHex: '#34D399',
        isNeutralized: false,
        isCriticalBanner: false,
      };
    case 'FULL_SAFETY_CAR':
      return {
        state: 'FULL_SAFETY_CAR',
        labelPt: 'SAFETY CAR NA PISTA · SEM ULTRAPASSAGENS',
        shortLabelPt: 'SAFETY CAR',
        bannerClass: 'border-amber-400 bg-amber-500/25 text-amber-100',
        accentHex: '#FBBF24',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'VIRTUAL_SAFETY_CAR':
      return {
        state: 'VIRTUAL_SAFETY_CAR',
        labelPt: 'VIRTUAL SAFETY CAR · CONTROLAR DELTA',
        shortLabelPt: 'VSC',
        bannerClass: 'border-amber-400/90 bg-amber-500/20 text-amber-100',
        accentHex: '#FBBF24',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'SAFETY_CAR_RETURNING': {
      const isVscEnding =
        telemetry.raceControlIntelligence?.detailedState === 'VSC_ENDING' ||
        telemetry.raceControlIntelligence?.isVscEnding === true ||
        telemetry.safetyCarStatus === 2;
      if (isVscEnding) {
        return {
          state: 'SAFETY_CAR_RETURNING',
          labelPt: 'VSC A TERMINAR · AGUARDAR BANDEIRA VERDE',
          shortLabelPt: 'VSC A TERMINAR',
          bannerClass: 'border-amber-300 bg-amber-500/25 text-amber-100',
          accentHex: '#FCD34D',
          isNeutralized: true,
          isCriticalBanner: true,
        };
      }
      return {
        state: 'SAFETY_CAR_RETURNING',
        labelPt: 'SAFETY CAR A RECOLHER · AGUARDAR RELANÇAMENTO',
        shortLabelPt: 'SC A RECOLHER',
        bannerClass: 'border-amber-300 bg-amber-500/25 text-amber-100',
        accentHex: '#FCD34D',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    }
    case 'RESTART_PENDING':
      return {
        state: 'RESTART_PENDING',
        labelPt: 'RELANÇAMENTO PENDENTE · SEM ATAQUE ATÉ VERDE',
        shortLabelPt: 'RELANÇAMENTO',
        bannerClass: 'border-orange-400 bg-orange-500/25 text-orange-100',
        accentHex: '#FB923C',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'YELLOW_LOCAL':
      return {
        state: 'YELLOW_LOCAL',
        labelPt: 'BANDEIRA AMARELA LOCAL · PROIBIDO ULTRAPASSAR',
        shortLabelPt: 'AMARELA LOCAL',
        bannerClass: 'border-yellow-400/90 bg-yellow-500/20 text-yellow-100',
        accentHex: '#FACC15',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'RED_FLAG':
      return {
        state: 'RED_FLAG',
        labelPt: 'BANDEIRA VERMELHA · SESSÃO INTERROMPIDA',
        shortLabelPt: 'BANDEIRA VERMELHA',
        bannerClass: 'border-red-500 bg-red-600/30 text-red-100',
        accentHex: '#EF4444',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'FORMATION_LAP':
      return {
        state: 'FORMATION_LAP',
        labelPt: 'VOLTA DE FORMAÇÃO · AQUECER PNEUS E TRAVÕES',
        shortLabelPt: 'FORMAÇÃO',
        bannerClass: 'border-sky-400/80 bg-sky-500/20 text-sky-100',
        accentHex: '#38BDF8',
        isNeutralized: true,
        isCriticalBanner: true,
      };
    case 'SESSION_TERMINAL':
      return {
        state: 'SESSION_TERMINAL',
        labelPt: 'SESSÃO TERMINADA · BANDEIRA XADREZ',
        shortLabelPt: 'TERMINADA',
        bannerClass: 'border-slate-300/70 bg-slate-800/80 text-white',
        accentHex: '#E2E8F0',
        isNeutralized: true,
        isCriticalBanner: false,
      };
    case 'SESSION_INACTIVE':
      return {
        state: 'SESSION_INACTIVE',
        labelPt: 'SESSÃO INATIVA',
        shortLabelPt: 'INATIVA',
        bannerClass: 'border-slate-500/50 bg-slate-900/75 text-slate-300',
        accentHex: '#94A3B8',
        isNeutralized: true,
        isCriticalBanner: false,
      };
    case 'UNKNOWN':
    default:
      return {
        state: 'UNKNOWN',
        labelPt: 'RACE CONTROL DESCONHECIDO · SEM CONFIRMAÇÃO',
        shortLabelPt: 'DESCONHECIDO',
        bannerClass: 'border-slate-400/60 bg-slate-800/75 text-slate-200',
        accentHex: '#94A3B8',
        isNeutralized: true,
        isCriticalBanner: false,
      };
  }
}

export function isF1TelemetryStale(telemetry: F1ClientTelemetryData | null): boolean {
  if (!telemetry || !telemetry.active) return false;
  if (typeof telemetry.dataStale === 'boolean') {
    return telemetry.dataStale;
  }
  const f = telemetry.freshness;
  if (!f) return false;
  const checks = [f.lap, f.carTelemetry, f.carStatus, f.session].filter(Boolean);
  if (checks.length === 0) return false;
  const anyReceived = checks.some((c) => c?.received);
  const anyFresh = checks.some((c) => c?.fresh);
  return anyReceived && !anyFresh;
}

export function isF1TelemetryPartiallyStale(
  telemetry: F1ClientTelemetryData | null
): boolean {
  if (!telemetry || !telemetry.active) return false;
  if (isF1TelemetryStale(telemetry)) return false;
  if (typeof telemetry.telemetryPartiallyStale === 'boolean') {
    return telemetry.telemetryPartiallyStale;
  }
  const f = telemetry.freshness;
  if (!f) return false;
  const core = [f.lap, f.carTelemetry, f.carStatus, f.session].filter(Boolean);
  const withMotion = [...core, f.motion].filter(Boolean);
  const anyCoreReceived = core.some((c) => c?.received);
  const anyCoreFresh = core.some((c) => c?.fresh);
  const anyReceivedStale = withMotion.some((c) => c?.received && !c?.fresh);
  return anyCoreReceived && anyCoreFresh && anyReceivedStale;
}

export interface F1SpeedGearRpmVisual {
  carTelemetryAvailable: boolean;
  speedAvailable: boolean;
  gearAvailable: boolean;
  rpmAvailable: boolean;
  speedText: string;
  gearText: string;
  rpmText: string;
  drsActive: boolean;
}

/**
 * HF02 REV01 (D1): Distingue rigorosamente velocidade/RPM/mudança 0 reais (carro parado com CarTelemetry fresco)
 * de telemetria indisponível ou expirada (`-- KM/H · M- · ---- RPM`), em paridade com o overlay nativo.
 */
export function resolveF1SpeedGearRpmDisplay(
  telemetry: F1ClientTelemetryData | null
): F1SpeedGearRpmVisual {
  const isLive = Boolean(telemetry?.active);
  if (!isLive || !telemetry) {
    return {
      carTelemetryAvailable: false,
      speedAvailable: false,
      gearAvailable: false,
      rpmAvailable: false,
      speedText: '--',
      gearText: '-',
      rpmText: '----',
      drsActive: false,
    };
  }

  const defaultCarTelemAvail =
    typeof telemetry.carTelemetryAvailable === 'boolean'
      ? telemetry.carTelemetryAvailable
      : telemetry.freshness?.carTelemetry
      ? Boolean(telemetry.freshness.carTelemetry.fresh)
      : !isF1TelemetryStale(telemetry);
  const speedAvailable =
    typeof telemetry.speedAvailable === 'boolean'
      ? telemetry.speedAvailable
      : defaultCarTelemAvail;
  const gearAvailable =
    typeof telemetry.gearAvailable === 'boolean'
      ? telemetry.gearAvailable
      : defaultCarTelemAvail;
  const rpmAvailable =
    typeof telemetry.rpmAvailable === 'boolean'
      ? telemetry.rpmAvailable
      : defaultCarTelemAvail;

  const speedText =
    speedAvailable &&
    typeof telemetry.speedKmh === 'number' &&
    Number.isFinite(telemetry.speedKmh)
      ? `${telemetry.speedKmh}`
      : '--';
  const gearText =
    gearAvailable &&
    typeof telemetry.gear === 'number' &&
    Number.isFinite(telemetry.gear)
      ? telemetry.gear === 0
        ? 'N'
        : telemetry.gear === -1
        ? 'R'
        : String(telemetry.gear)
      : '-';
  const rpmText =
    rpmAvailable &&
    typeof telemetry.engineRpm === 'number' &&
    Number.isFinite(telemetry.engineRpm)
      ? `${telemetry.engineRpm}`
      : '----';

  return {
    carTelemetryAvailable: defaultCarTelemAvail,
    speedAvailable,
    gearAvailable,
    rpmAvailable,
    speedText,
    gearText,
    rpmText,
    drsActive: defaultCarTelemAvail && Boolean(telemetry.drsActive),
  };
}

/**
 * HF02 REV02 (Defeito #3): Distingue ausência de confirmação de falhas (`faults.available === false` -> `N/D`)
 * de ausência confirmada de avarias (`faults.available === true` sem falhas -> `NENHUMA`).
 */
export function resolveF1FaultsDisplayLabel(
  telemetry: F1ClientTelemetryData | null
): string {
  const isLive = Boolean(telemetry?.active);
  if (!isLive || !telemetry) {
    return 'N/D';
  }
  const hasFaultsData = telemetry.faults
    ? Boolean(telemetry.faults.available)
    : typeof telemetry.drsFault === 'number' ||
      typeof telemetry.ersFault === 'number' ||
      typeof telemetry.engineBlown === 'number' ||
      typeof telemetry.engineSeized === 'number';
  if (!hasFaultsData) {
    return 'N/D';
  }
  const engineFault = telemetry.faults
    ? Boolean(telemetry.faults.engineBlown || telemetry.faults.engineSeized)
    : Boolean(telemetry.engineBlown || telemetry.engineSeized);
  if (engineFault) {
    return 'MOTOR CRÍTICO';
  }
  const drsFault = telemetry.faults
    ? Boolean(telemetry.faults.drsFault)
    : Boolean(telemetry.drsFault);
  const ersFault = telemetry.faults
    ? Boolean(telemetry.faults.ersFault)
    : Boolean(telemetry.ersFault);
  if (drsFault || ersFault) {
    return `${drsFault ? 'DRS ' : ''}${ersFault ? 'ERS' : ''}`.trim();
  }
  return 'NENHUMA';
}

export interface F1UdpStatusBadgeVisual {
  text: string;
  isStale: boolean;
  isPartiallyStale: boolean;
}

/**
 * HF02 REV01 (D1): Distingue atividade do socket UDP da validade efetiva de todas as categorias
 * de telemetria (UDP INATIVO / DADOS DESATUALIZADOS / TELEMETRIA PARCIAL / UDP 20777 ATIVO).
 */
export function resolveF1UdpStatusBadge(
  telemetry: F1ClientTelemetryData | null
): F1UdpStatusBadgeVisual {
  const isLive = Boolean(telemetry?.active);
  if (!isLive) {
    return {
      text: 'UDP INATIVO',
      isStale: false,
      isPartiallyStale: false,
    };
  }
  const stale = isF1TelemetryStale(telemetry);
  if (stale) {
    return {
      text: 'DADOS DESATUALIZADOS',
      isStale: true,
      isPartiallyStale: false,
    };
  }
  const partial = isF1TelemetryPartiallyStale(telemetry);
  if (partial) {
    return {
      text: 'TELEMETRIA PARCIAL',
      isStale: false,
      isPartiallyStale: true,
    };
  }
  return {
    text: 'UDP 20777 ATIVO',
    isStale: false,
    isPartiallyStale: false,
  };
}

/**
 * Semântica visual de Combustível alinhada com C1.5:
 * - Corrida/Sprint: distingue depósito (kg) e MARGEM FIM DE CORRIDA (+X,XX / -X,XX voltas),
 *   NUNCA apresentando margem como autonomia total.
 * - Qualificação/Treinos/CR: apresenta depósito (kg) e ESTIMATIVA SAÍDA (~X,X voltas).
 */
export function resolveF1FuelDisplay(
  telemetry: F1ClientTelemetryData | null
): F1FuelVisual {
  const isLive = Boolean(telemetry?.active);
  const fuelBlock = telemetry?.fuel;
  const rawTankKg = fuelBlock
    ? fuelBlock.available
      ? fuelBlock.inTankKg
      : null
    : telemetry?.fuelInTankKg ?? null;
  const rawRemLaps = fuelBlock
    ? fuelBlock.available
      ? fuelBlock.remainingLaps
      : null
    : telemetry?.fuelRemainingLaps ?? null;
  const hasTank =
    isLive && typeof rawTankKg === 'number' && Number.isFinite(rawTankKg);
  const hasRem =
    isLive && typeof rawRemLaps === 'number' && Number.isFinite(rawRemLaps);

  if ((!hasTank && !hasRem) || !telemetry) {
    return {
      available: false,
      tankKgText: '-- kg',
      secondaryValueText: '--',
      secondaryLabelPt: 'INDISPONÍVEL',
      statusLabelPt: 'SEM DADOS COMB.',
      toneClass: 'text-slate-400',
      cardClass: 'border-slate-600/45 bg-slate-900/50 text-slate-300',
    };
  }

  const tankKgText = hasTank
    ? `${rawTankKg.toFixed(1).replace('.', ',')} kg`
    : '-- kg';

  const lapMeta = formatF1SessionLapLabel({
    sessionType: telemetry.sessionType ?? null,
    currentLap: telemetry.currentLap,
    totalLaps: telemetry.totalLaps ?? null,
    active: true,
  });

  const isTimed =
    lapMeta.sessionKind === 'QUALIFYING' ||
    lapMeta.sessionKind === 'PRACTICE' ||
    lapMeta.sessionKind === 'TIME_TRIAL';

  if (isTimed) {
    const estVal =
      hasRem && rawRemLaps >= 0
        ? `~${rawRemLaps.toFixed(1).replace('.', ',')} V`
        : '--';
    const isLowQualy =
      (hasTank && rawTankKg <= 1.5) || (hasRem && rawRemLaps <= 1.0);
    return {
      available: true,
      tankKgText,
      secondaryValueText: estVal,
      secondaryLabelPt: 'ESTIMATIVA SAÍDA',
      statusLabelPt: isLowQualy
        ? 'NÍVEL BAIXO NA SAÍDA'
        : hasTank
        ? 'DEPÓSITO OK'
        : 'DEPÓSITO N/D',
      toneClass: isLowQualy ? 'text-amber-300' : 'stark-text-primary',
      cardClass: isLowQualy
        ? 'border-amber-400/60 bg-amber-950/35 text-amber-100'
        : 'stark-card stark-text-strong',
    };
  }

  // Corrida / Sprint / desconhecido com margem oficial
  if (!hasRem) {
    return {
      available: true,
      tankKgText,
      secondaryValueText: '--',
      secondaryLabelPt: 'MARGEM CORRIDA',
      statusLabelPt: 'MARGEM N/D',
      toneClass: 'text-slate-400',
      cardClass: 'stark-card stark-text-strong',
    };
  }

  const sign = rawRemLaps >= 0 ? '+' : '-';
  const marginText = `${sign}${Math.abs(rawRemLaps).toFixed(2).replace('.', ',')} V`;
  const isNegative = rawRemLaps < 0;
  const isTight = !isNegative && rawRemLaps < 0.4;

  return {
    available: true,
    tankKgText,
    secondaryValueText: marginText,
    secondaryLabelPt: 'MARGEM FIM CORRIDA',
    statusLabelPt: isNegative
      ? 'DÉFICE · POUPAR'
      : isTight
      ? 'MARGEM CURTA'
      : 'MARGEM POSITIVA',
    toneClass: isNegative
      ? 'text-red-300'
      : isTight
      ? 'text-amber-300'
      : 'text-emerald-300',
    cardClass: isNegative
      ? 'border-red-500/70 bg-red-950/45 text-red-100'
      : isTight
      ? 'border-amber-400/60 bg-amber-950/35 text-amber-100'
      : 'stark-card stark-text-strong',
  };
}

/**
 * Semântica visual de ERS: nunca gera recomendações ofensivas na camada visual,
 * nunca apresenta 0% falso quando `ers.batteryPct` não está disponível e preserva modo válido individualmente.
 */
export function resolveF1ErsDisplay(
  telemetry: F1ClientTelemetryData | null
): F1ErsVisual {
  const isLive = Boolean(telemetry?.active);
  const ersBlock = telemetry?.ers;
  const rawBatteryPct = ersBlock
    ? ersBlock.available
      ? ersBlock.batteryPct
      : null
    : telemetry?.ersBatteryPct ?? null;
  const rawDeployMode = ersBlock
    ? ersBlock.available
      ? ersBlock.deployMode
      : null
    : telemetry?.ersDeployMode ?? null;

  const hasBattery =
    isLive &&
    typeof rawBatteryPct === 'number' &&
    Number.isFinite(rawBatteryPct);
  const modeLabels = ['OFF', 'MÉDIO', 'HOTLAP', 'OVERTAKE'];
  const hasMode =
    isLive &&
    typeof rawDeployMode === 'number' &&
    Number.isFinite(rawDeployMode) &&
    rawDeployMode >= 0 &&
    rawDeployMode < modeLabels.length;

  if ((!hasBattery && !hasMode) || !telemetry) {
    return {
      available: false,
      pct: null,
      pctText: '--%',
      modeText: 'INDISPONÍVEL',
      barWidthPct: 0,
      barClass: 'stark-meter-fill',
    };
  }

  const modeText = hasMode ? modeLabels[rawDeployMode] : 'N/D';
  if (!hasBattery) {
    return {
      available: false,
      pct: null,
      pctText: '--%',
      modeText,
      barWidthPct: 0,
      barClass: 'stark-meter-fill',
    };
  }

  const pct = Math.min(100, Math.max(0, Math.round(rawBatteryPct)));
  return {
    available: true,
    pct,
    pctText: `${pct}%`,
    modeText,
    barWidthPct: pct,
    barClass: pct <= 15 ? 'stark-meter-fill-crit' : 'stark-meter-fill-accent',
  };
}

/**
 * Distinção rigorosa de Gaps (Frente / Atrás / Líder).
 * Nunca converte null/ausente em 0,0s; usa "—" quando não existe adversário nessa posição.
 */
export function resolveF1GapsDisplay(
  telemetry: F1ClientTelemetryData | null
): F1GapsVisual {
  if (!telemetry || !telemetry.active) {
    return {
      aheadText: '—',
      behindText: '—',
      leaderText: '—',
      isLeader: false,
      isLast: false,
    };
  }

  const pos = typeof telemetry.position === 'number' ? telemetry.position : 0;
  const isLeader = pos === 1;

  // Determina última posição real a partir de opponents[] se disponível
  let maxActivePos = 0;
  if (Array.isArray(telemetry.opponents) && telemetry.opponents.length > 0) {
    for (const opp of telemetry.opponents) {
      if (!opp) continue;
      if (opp.resultStatus === 0 || opp.resultStatus === 1) continue;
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
  const isLast = pos > 0 && maxActivePos > 0 && pos >= maxActivePos;

  const fmtGap = (val: number | null | undefined, sign: '+' | '-'): string => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0.0005) {
      return '—';
    }
    return `${sign}${val.toFixed(1).replace('.', ',')}s`;
  };

  const aheadText = isLeader ? '—' : fmtGap(telemetry.gapToCarAheadSec, '+');
  const behindText = isLast ? '—' : fmtGap(telemetry.gapToCarBehindSec, '-');
  const leaderText = isLeader
    ? 'LÍDER'
    : fmtGap(telemetry.gapToRaceLeaderSec, '+');

  return {
    aheadText,
    behindText,
    leaderText,
    isLeader,
    isLast,
  };
}

export function resolveF1TyreCornerVisual(
  corner: F1ClientTyreCorner,
  telemetry: F1ClientTelemetryData | null
): F1TyreCornerVisual {
  const code = corner.toUpperCase() as 'FL' | 'FR' | 'RL' | 'RR';
  const isLive = Boolean(telemetry?.active);

  const hasWearData =
    isLive &&
    (telemetry?.wear
      ? Boolean(telemetry.wear.available && telemetry.wear.tyres)
      : Boolean(telemetry?.tyresWear));
  const hasDamageData =
    isLive &&
    (telemetry?.damage
      ? Boolean(telemetry.damage.available)
      : Boolean(telemetry?.tyresDamage));
  const hasTempsData =
    isLive &&
    (telemetry?.temperatures
      ? Boolean(
          typeof telemetry.temperatures.tyresAvailable === 'boolean'
            ? telemetry.temperatures.tyresAvailable
            : telemetry.temperatures.available
        )
      : Boolean(telemetry?.tyresInnerTempC));

  const wearPct =
    hasWearData && telemetry
      ? telemetry.wear
        ? telemetry.wear.tyres?.[corner] ?? null
        : telemetry.tyresWear?.[corner] ?? null
      : null;
  const damagePct =
    hasDamageData && telemetry
      ? telemetry.damage
        ? telemetry.damage.tyres?.[corner] ?? null
        : telemetry.tyresDamage?.[corner] ?? null
      : null;
  const innerTempC =
    hasTempsData && telemetry
      ? telemetry.temperatures
        ? telemetry.temperatures.tyresInnerC?.[corner] ?? null
        : telemetry.tyresInnerTempC?.[corner] ?? null
      : null;
  const surfaceTempC =
    hasTempsData && telemetry
      ? telemetry.temperatures
        ? telemetry.temperatures.tyresSurfaceC?.[corner] ?? null
        : telemetry.tyresSurfaceTempC?.[corner] ?? null
      : null;
  const brakeTempC =
    hasTempsData && telemetry
      ? telemetry.temperatures
        ? telemetry.temperatures.brakesC?.[corner] ?? null
        : telemetry.brakesTempC?.[corner] ?? null
      : null;
  const brakeDamagePct =
    hasDamageData && telemetry
      ? telemetry.damage?.brakes?.[corner] ?? telemetry.brakesDamage?.[corner] ?? null
      : null;
  const pressurePsi =
    isLive && telemetry
      ? telemetry.tyres?.pressurePsi?.[corner] ??
        telemetry.tyresPressurePsi?.[corner] ??
        null
      : null;

  const wearSeverity = classifyTyreWearSeverity(wearPct, hasWearData);
  const damageSeverity = classifyF1ComponentDamage(damagePct, hasDamageData).severity;

  // Regra crítica (CAR09): nunca classificar um pneu como saudável se existir dano estrutural!
  const combinedSeverity =
    SEVERITY_RANK[damageSeverity] > SEVERITY_RANK[wearSeverity]
      ? damageSeverity
      : wearSeverity;

  const colors = severityToColors(combinedSeverity);

  return {
    code,
    corner,
    wearPct: typeof wearPct === 'number' && Number.isFinite(wearPct) ? Math.round(wearPct) : null,
    damagePct:
      typeof damagePct === 'number' && Number.isFinite(damagePct) ? Math.round(damagePct) : null,
    innerTempC:
      typeof innerTempC === 'number' && Number.isFinite(innerTempC) ? Math.round(innerTempC) : null,
    surfaceTempC:
      typeof surfaceTempC === 'number' && Number.isFinite(surfaceTempC)
        ? Math.round(surfaceTempC)
        : null,
    brakeTempC:
      typeof brakeTempC === 'number' && Number.isFinite(brakeTempC) ? Math.round(brakeTempC) : null,
    brakeDamagePct:
      typeof brakeDamagePct === 'number' && Number.isFinite(brakeDamagePct)
        ? Math.round(brakeDamagePct)
        : null,
    pressurePsi:
      typeof pressurePsi === 'number' && Number.isFinite(pressurePsi) ? pressurePsi : null,
    wearSeverity,
    damageSeverity,
    combinedSeverity,
    cardClass: colors.cardClass,
    barClass: colors.barClass,
    fillHex: colors.fillHex,
    strokeHex: colors.strokeHex,
  };
}

const COMBAT_RADIO_CATEGORIES = new Set([
  'combat_attack',
  'combat_defend',
  'combat_ers',
  'combat_drs',
]);

const COMBAT_TEXT_PATTERN =
  /\b(?:prepara\s+o\s+ataque|ativa\s+(?:o\s+)?(?:modo\s+)?ultrapassagem|ultrapassagem\s+na\s+reta|podes\s+atacar|ataca\s+na\s+reta|atacar\s+o\s+p\d|drs\s+disponivel\s+para\s+atacar|janela\s+de\s+ultrapassagem)\b/i;

const TERMINAL_TEXT_PATTERN =
  /\b(?:bandeira\s+de\s+xadrez|corrida\s+terminada|sessao\s+terminada|fim\s+de\s+corrida|terminaste\s+em\s+p\d)\b/i;

/**
 * Filtra a última instrução de rádio do engenheiro antes de apresentar na camada visual:
 * - Preserva neutralização Race Control (nunca reintroduz mensagens ofensivas sob SC/VSC/Yellow/Red/Formation/Restart).
 * - Preserva proteção pós-Flashback (nunca mostra mensagens terminais quando a sessão não está em estado terminal).
 * - Respeita expiração (máx. 60s).
 */
export function filterValidF1RadioDisplay(
  radio: F1OverlayRadioMeta | null | undefined,
  telemetry: F1ClientTelemetryData | null,
  nowMs = Date.now()
): F1ValidRadioVisual {
  const isLive = Boolean(telemetry?.active);
  if (!isLive || !radio || !radio.text || !radio.text.trim()) {
    return {
      visible: false,
      text: isLive
        ? 'Canal de rádio em escuta. Sem instruções ativas.'
        : 'Aguardando telemetria F1 25 (UDP 20777).',
      categoryLabelPt: isLive ? 'ESCUTA' : 'STANDBY',
      isActive: false,
    };
  }

  if (typeof radio.atMs === 'number' && radio.atMs > 0 && nowMs - radio.atMs > 60000) {
    return {
      visible: false,
      text: 'Canal de rádio em escuta. Última instrução expirada.',
      categoryLabelPt: 'ESCUTA',
      isActive: false,
    };
  }

  const normalized = radio.text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const rc = resolveF1RaceControlVisual(telemetry);
  const combatAllowed =
    telemetry?.combatStrategyAuthorized === true && !rc.isNeutralized;
  const isCombatMsg =
    (radio.category !== null && COMBAT_RADIO_CATEGORIES.has(radio.category)) ||
    COMBAT_TEXT_PATTERN.test(normalized);

  if (isCombatMsg && !combatAllowed) {
    return {
      visible: false,
      text: `Instrução ofensiva suprimida (${rc.shortLabelPt}).`,
      categoryLabelPt: rc.shortLabelPt,
      isActive: false,
    };
  }

  const isTerminalMsg =
    radio.category === 'terminal_summary' ||
    radio.category === 'session_end' ||
    TERMINAL_TEXT_PATTERN.test(normalized);
  const sessionIsTerminal =
    rc.state === 'SESSION_TERMINAL' ||
    telemetry?.sessionState === 'PLAYER_FINISHED' ||
    telemetry?.sessionState === 'SESSION_ENDED';

  if (isTerminalMsg && !sessionIsTerminal) {
    return {
      visible: false,
      text: 'Canal de rádio sincronizado após reinício/Flashback.',
      categoryLabelPt: 'ESCUTA',
      isActive: false,
    };
  }

  const catMap: Record<string, string> = {
    safety_car: 'RACE CONTROL',
    vsc: 'RACE CONTROL',
    red_flag: 'BANDEIRA VERMELHA',
    yellow_flag: 'AMARELA',
    damage: 'DANOS',
    fuel: 'COMBUSTÍVEL',
    tyres: 'PNEUS',
    pit: 'ESTRATÉGIA BOX',
    penalty: 'PENALIZAÇÃO',
    combat_attack: 'ATAQUE',
    combat_defend: 'DEFESA',
    combat_ers: 'ERS',
    combat_drs: 'DRS',
    terminal_summary: 'FIM SESSÃO',
  };

  return {
    visible: true,
    text: radio.text.trim(),
    categoryLabelPt:
      (radio.category && catMap[radio.category]) || 'ENGENHEIRO',
    isActive: Boolean(radio.active),
  };
}

// ============================================================================
// MONOLUGAR F1 PROFISSIONAL VETORIAL SVG (TOP-DOWN, ESCALÁVEL, ZERO IMAGENS REMOTAS)
// ============================================================================

interface F1CarDamageDiagramSvgProps {
  hudTheme: 'cyan' | 'gold' | 'crimson' | 'emerald';
  hasDamageData: boolean;
  flWing: F1ComponentDamageVisual;
  frWing: F1ComponentDamageVisual;
  rearWing: F1ComponentDamageVisual;
  floor: F1ComponentDamageVisual;
  diffuser: F1ComponentDamageVisual;
  sidepod: F1ComponentDamageVisual;
  engine: F1ComponentDamageVisual;
  gearbox: F1ComponentDamageVisual;
  tyreFl: F1TyreCornerVisual;
  tyreFr: F1TyreCornerVisual;
  tyreRl: F1TyreCornerVisual;
  tyreRr: F1TyreCornerVisual;
  brakeFl: F1ComponentDamageVisual;
  brakeFr: F1ComponentDamageVisual;
  brakeRl: F1ComponentDamageVisual;
  brakeRr: F1ComponentDamageVisual;
  drsActive: boolean;
  compact?: boolean;
}

const F1CarDamageDiagramSvg: React.FC<F1CarDamageDiagramSvgProps> = React.memo(
  ({
    hudTheme,
    flWing,
    frWing,
    rearWing,
    floor,
    diffuser,
    sidepod,
    engine,
    gearbox,
    tyreFl,
    tyreFr,
    tyreRl,
    tyreRr,
    brakeFl,
    brakeFr,
    brakeRl,
    brakeRr,
    drsActive,
    compact = false,
  }) => {
    const palette = resolveF1TrackMapPalette(hudTheme);
    const chassisFill =
      hudTheme === 'gold'
        ? '#261A07'
        : hudTheme === 'crimson'
        ? '#280A10'
        : hudTheme === 'emerald'
        ? '#072419'
        : '#091B2A';

    return (
      <svg
        viewBox="0 0 220 310"
        className={`w-full select-none ${compact ? 'max-w-[116px] h-[156px]' : 'max-w-[152px] h-[206px]'}`}
        role="img"
        aria-label="Diagrama vetorial top-down de integridade do monolugar F1"
      >
        {/* Linha de eixo longitudinal */}
        <line
          x1="110"
          y1="8"
          x2="110"
          y2="302"
          stroke={palette.gridStroke}
          strokeWidth="1"
          strokeDasharray="3,4"
        />

        {/* 1. ASA DIANTEIRA ESQUERDA & DIREITA (Multi-elemento + endplates) */}
        <g>
          <path
            d="M 22,38 L 24,20 Q 62,12 106,19 L 106,33 Q 64,30 28,42 Z"
            fill={flWing.fillHex}
            stroke={flWing.strokeHex}
            strokeWidth="1.6"
          />
          <path
            d="M 27,24 Q 65,18 105,24"
            fill="none"
            stroke={flWing.strokeHex}
            strokeWidth="0.8"
            strokeOpacity="0.65"
          />
          <rect
            x="20"
            y="18"
            width="4"
            height="24"
            rx="1.5"
            fill={flWing.strokeHex}
            fillOpacity="0.7"
          />

          <path
            d="M 114,19 Q 158,12 196,20 L 198,38 L 192,42 Q 156,30 114,33 Z"
            fill={frWing.fillHex}
            stroke={frWing.strokeHex}
            strokeWidth="1.6"
          />
          <path
            d="M 115,24 Q 155,18 193,24"
            fill="none"
            stroke={frWing.strokeHex}
            strokeWidth="0.8"
            strokeOpacity="0.65"
          />
          <rect
            x="196"
            y="18"
            width="4"
            height="24"
            rx="1.5"
            fill={frWing.strokeHex}
            fillOpacity="0.7"
          />
        </g>

        {/* 2. SUSPENSÃO DIANTEIRA (Duplo triângulo — neutro estrutural, nunca inventa dano) */}
        <g stroke="#64748B" strokeWidth="1.7" strokeLinecap="round">
          <line x1="56" y1="68" x2="98" y2="62" />
          <line x1="56" y1="84" x2="96" y2="82" />
          <line x1="56" y1="76" x2="97" y2="72" strokeWidth="1.1" strokeOpacity="0.75" />
          <line x1="164" y1="68" x2="122" y2="62" />
          <line x1="164" y1="84" x2="124" y2="82" />
          <line x1="164" y1="76" x2="123" y2="72" strokeWidth="1.1" strokeOpacity="0.75" />
        </g>

        {/* 3. RODAS DIANTEIRAS FL / FR + DISCOS DE TRAVÃO */}
        <g>
          {/* FL */}
          <rect
            x="18"
            y="52"
            width="34"
            height="52"
            rx="8"
            fill={tyreFl.fillHex}
            stroke={tyreFl.strokeHex}
            strokeWidth="2"
          />
          <rect
            x="53"
            y="64"
            width="5"
            height="28"
            rx="2"
            fill={brakeFl.fillHex}
            stroke={brakeFl.strokeHex}
            strokeWidth="1.3"
          />
          <text
            x="35"
            y="81"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="700"
            fontFamily="ui-monospace, monospace"
            fill="#F8FAFC"
          >
            FL
          </text>

          {/* FR */}
          <rect
            x="168"
            y="52"
            width="34"
            height="52"
            rx="8"
            fill={tyreFr.fillHex}
            stroke={tyreFr.strokeHex}
            strokeWidth="2"
          />
          <rect
            x="162"
            y="64"
            width="5"
            height="28"
            rx="2"
            fill={brakeFr.fillHex}
            stroke={brakeFr.strokeHex}
            strokeWidth="1.3"
          />
          <text
            x="185"
            y="81"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="700"
            fontFamily="ui-monospace, monospace"
            fill="#F8FAFC"
          >
            FR
          </text>
        </g>

        {/* 4. FUNDO / PISO VENTURI (Floor Damage) */}
        <path
          d="M 88,92 L 132,92 Q 154,102 162,126 L 164,204 L 146,246 L 74,246 L 56,204 L 58,126 Q 66,102 88,92 Z"
          fill={floor.fillHex}
          stroke={floor.strokeHex}
          strokeWidth="1.6"
        />

        {/* 5. SIDEPODS ESCULPIDOS (Sidepod Damage) */}
        <path
          d="M 92,108 Q 74,104 68,122 Q 62,158 72,194 L 88,224 L 96,220 L 96,120 Z"
          fill={sidepod.fillHex}
          stroke={sidepod.strokeHex}
          strokeWidth="1.4"
        />
        <path
          d="M 128,108 Q 146,104 152,122 Q 158,158 148,194 L 132,224 L 124,220 L 124,120 Z"
          fill={sidepod.fillHex}
          stroke={sidepod.strokeHex}
          strokeWidth="1.4"
        />

        {/* 6. DIFUSOR TRASEIRO (Diffuser Damage) */}
        <path
          d="M 78,244 L 142,244 L 136,266 L 84,266 Z"
          fill={diffuser.fillHex}
          stroke={diffuser.strokeHex}
          strokeWidth="1.5"
        />
        <g stroke={diffuser.strokeHex} strokeWidth="0.9" strokeOpacity="0.65">
          <line x1="94" y1="246" x2="94" y2="264" />
          <line x1="110" y1="246" x2="110" y2="264" />
          <line x1="126" y1="246" x2="126" y2="264" />
        </g>

        {/* 7. SUSPENSÃO TRASEIRA (Neutro estrutural) */}
        <g stroke="#64748B" strokeWidth="1.7" strokeLinecap="round">
          <line x1="58" y1="210" x2="94" y2="206" />
          <line x1="58" y1="230" x2="96" y2="232" />
          <line x1="162" y1="210" x2="126" y2="206" />
          <line x1="162" y1="230" x2="124" y2="232" />
        </g>

        {/* 8. RODAS TRASEIRAS RL / RR + DISCOS DE TRAVÃO */}
        <g>
          {/* RL */}
          <rect
            x="14"
            y="192"
            width="38"
            height="56"
            rx="8"
            fill={tyreRl.fillHex}
            stroke={tyreRl.strokeHex}
            strokeWidth="2"
          />
          <rect
            x="53"
            y="206"
            width="5"
            height="28"
            rx="2"
            fill={brakeRl.fillHex}
            stroke={brakeRl.strokeHex}
            strokeWidth="1.3"
          />
          <text
            x="33"
            y="223"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="700"
            fontFamily="ui-monospace, monospace"
            fill="#F8FAFC"
          >
            RL
          </text>

          {/* RR */}
          <rect
            x="168"
            y="192"
            width="38"
            height="56"
            rx="8"
            fill={tyreRr.fillHex}
            stroke={tyreRr.strokeHex}
            strokeWidth="2"
          />
          <rect
            x="162"
            y="206"
            width="5"
            height="28"
            rx="2"
            fill={brakeRr.fillHex}
            stroke={brakeRr.strokeHex}
            strokeWidth="1.3"
          />
          <text
            x="187"
            y="223"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="700"
            fontFamily="ui-monospace, monospace"
            fill="#F8FAFC"
          >
            RR
          </text>
        </g>

        {/* 9. NARIZ + MONOCOQUE CENTRAL + CAPOT DO MOTOR */}
        <path
          d="M 106,12 Q 110,5 114,12 L 119,44 L 123,88 L 128,128 L 126,184 L 121,248 L 99,248 L 94,184 L 92,128 L 97,88 L 101,44 Z"
          fill={chassisFill}
          stroke={palette.primaryHex}
          strokeWidth="1.4"
        />

        {/* 10. COCKPIT & HALO DE TITÂNIO */}
        <path
          d="M 110,98 C 122,98 123,136 110,144 C 97,136 98,98 110,98 Z"
          fill="#020712"
          stroke={palette.primaryHex}
          strokeWidth="1.2"
        />
        <path
          d="M 110,101 L 110,126 M 99,122 C 99,102 121,102 121,122 M 101,128 L 110,118 L 119,128"
          fill="none"
          stroke={palette.primaryHex}
          strokeWidth="1.6"
          strokeLinecap="round"
        />

        {/* 11. ZONA DO MOTOR (ICE/PU) E CAIXA DE VELOCIDADES */}
        <rect
          x="97"
          y="156"
          width="26"
          height="42"
          rx="4"
          fill={engine.fillHex}
          stroke={engine.strokeHex}
          strokeWidth="1.5"
        />
        <text
          x="110"
          y="175"
          textAnchor="middle"
          fontSize="7.2"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill="#F8FAFC"
        >
          MOT
        </text>
        <text
          x="110"
          y="186"
          textAnchor="middle"
          fontSize="7.5"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill={engine.strokeHex}
        >
          {engine.pctText}
        </text>

        <rect
          x="100"
          y="204"
          width="20"
          height="32"
          rx="3"
          fill={gearbox.fillHex}
          stroke={gearbox.strokeHex}
          strokeWidth="1.4"
        />
        <text
          x="110"
          y="219"
          textAnchor="middle"
          fontSize="6.8"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill="#F8FAFC"
        >
          CX
        </text>
        <text
          x="110"
          y="229"
          textAnchor="middle"
          fontSize="7.2"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill={gearbox.strokeHex}
        >
          {gearbox.pctText}
        </text>

        {/* 12. ASA TRASEIRA DUPLO ELEMENTO + FLAP DRS */}
        <path
          d="M 48,274 Q 110,268 172,274 L 170,296 Q 110,290 50,296 Z"
          fill={rearWing.fillHex}
          stroke={rearWing.strokeHex}
          strokeWidth="1.7"
        />
        <path
          d="M 54,280 Q 110,275 166,280"
          fill="none"
          stroke={drsActive ? '#34D399' : rearWing.strokeHex}
          strokeWidth={drsActive ? '2.0' : '1.0'}
          strokeDasharray={drsActive ? '4,2' : undefined}
        />
        <rect
          x="45"
          y="272"
          width="4"
          height="26"
          rx="1.5"
          fill={rearWing.strokeHex}
          fillOpacity="0.75"
        />
        <rect
          x="171"
          y="272"
          width="4"
          height="26"
          rx="1.5"
          fill={rearWing.strokeHex}
          fillOpacity="0.75"
        />

        {/* Rótulos compactos de asas diretamente alinhados */}
        <text
          x="64"
          y="12"
          textAnchor="middle"
          fontSize="8"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill={flWing.strokeHex}
        >
          E {flWing.pctText}
        </text>
        <text
          x="156"
          y="12"
          textAnchor="middle"
          fontSize="8"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill={frWing.strokeHex}
        >
          D {frWing.pctText}
        </text>
        <text
          x="110"
          y="307"
          textAnchor="middle"
          fontSize="8"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
          fill={rearWing.strokeHex}
        >
          ASA T {rearWing.pctText}
        </text>
      </svg>
    );
  }
);
F1CarDamageDiagramSvg.displayName = 'F1CarDamageDiagramSvg';

// ============================================================================
// COMPONENTE PRINCIPAL: F1TelemetryHudPanel — STARK PIT WALL (F1.4-C2)
// ============================================================================

interface F1TelemetryHudPanelProps {
  f1Telemetry: F1ClientTelemetryData | null;
  trackMap?: F1TrackMapClientSnapshot | null;
  f1HudPinned: boolean;
  hudTheme?: 'cyan' | 'gold' | 'crimson' | 'emerald';
  ecoMode?: boolean;
  overlaySyncTick?: number;
}

const WEATHER_LABELS_PT = [
  'Seco',
  'Nuvens leves',
  'Nublado',
  'Chuva leve',
  'Chuva forte',
  'Tempestade',
];

export const F1TelemetryHudPanel: React.FC<F1TelemetryHudPanelProps> = ({
  f1Telemetry,
  trackMap = null,
  f1HudPinned,
  hudTheme = 'cyan',
  ecoMode = false,
  overlaySyncTick = 0,
}) => {
  const isLive = Boolean(f1Telemetry?.active);
  const [overlayStatus, setOverlayStatus] = useState<F1OverlayStatusSnapshot | null>(null);
  const [isUpdatingOverlay, setIsUpdatingOverlay] = useState<boolean>(false);
  const [httpError, setHttpError] = useState<string | null>(null);
  const lastSyncedThemeRef = useRef<string | null>(null);
  const lastSyncedEcoRef = useRef<boolean | null>(null);
  const isFlushingQueueRef = useRef<boolean>(false);
  const pendingPatchRef = useRef<Partial<F1OverlayStatusSnapshot['config']> | null>(null);
  const latestThemeRef = useRef<'cyan' | 'gold' | 'crimson' | 'emerald'>(hudTheme);
  const latestEcoRef = useRef<boolean>(ecoMode);
  const prefsRestoredRef = useRef<boolean>(false);
  const configSeqRef = useRef<number>(0);

  latestThemeRef.current = hudTheme;
  latestEcoRef.current = ecoMode;

  const flushOverlayConfigQueue = useCallback(async () => {
    if (isFlushingQueueRef.current) return;
    isFlushingQueueRef.current = true;
    setIsUpdatingOverlay(true);

    try {
      while (pendingPatchRef.current !== null) {
        const nextPatch = pendingPatchRef.current;
        pendingPatchRef.current = null;
        const seq = ++configSeqRef.current;

        const effectiveTheme = nextPatch.theme ?? latestThemeRef.current;
        const effectiveEco = nextPatch.ecoMode ?? latestEcoRef.current;

        try {
          const res = await jarvisFetch('/api/jarvis/f1-overlay/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...nextPatch,
              theme: effectiveTheme,
              ecoMode: effectiveEco,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as F1OverlayStatusSnapshot;
            if (data && data.config && seq === configSeqRef.current) {
              lastSyncedThemeRef.current = data.config.theme;
              lastSyncedEcoRef.current = data.config.ecoMode;
              setOverlayStatus(data);
              setHttpError(null);
              savePersistedF1OverlayPrefs(data.config);
            }
          } else {
            setHttpError(
              res.status === 404
                ? 'Endpoint /api/jarvis/f1-overlay/config indisponível (HTTP 404). Reinicie o servidor J.A.R.V.I.S.'
                : `Falha HTTP ${res.status} ao configurar a STARK F1 OVERLAY.`
            );
          }
        } catch {
          setHttpError('Erro de rede ao contactar /api/jarvis/f1-overlay/config.');
        }
      }
    } finally {
      isFlushingQueueRef.current = false;
      setIsUpdatingOverlay(pendingPatchRef.current !== null);
      if (pendingPatchRef.current !== null) {
        void flushOverlayConfigQueue();
      }
    }
  }, []);

  const applyOverlayConfig = useCallback(
    (patch: Partial<F1OverlayStatusSnapshot['config']>) => {
      pendingPatchRef.current = coalesceF1OverlayPatch(pendingPatchRef.current, patch);
      setOverlayStatus((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          config: {
            ...prev.config,
            ...pendingPatchRef.current,
          },
        };
      });
      void flushOverlayConfigQueue();
    },
    [flushOverlayConfigQueue]
  );

  const fetchOverlayStatus = useCallback(async () => {
    if (isFlushingQueueRef.current || pendingPatchRef.current !== null) return;
    const seqAtStart = configSeqRef.current;
    try {
      const res = await jarvisFetch('/api/jarvis/f1-overlay/status');
      if (
        isFlushingQueueRef.current ||
        pendingPatchRef.current !== null ||
        seqAtStart !== configSeqRef.current
      ) {
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as F1OverlayStatusSnapshot;
        if (data && data.config) {
          setOverlayStatus(data);
          setHttpError(null);

          // Restaura posição/dimensões/modo/bloqueio/opacidade guardados localmente na primeira ligação
          // caso a sessão do servidor ainda esteja no estado inicial (nunca força enabled: true).
          if (!prefsRestoredRef.current) {
            prefsRestoredRef.current = true;
            if (!data.hasSessionCustomization) {
              const saved = loadPersistedF1OverlayPrefs();
              if (saved) {
                const differs =
                  saved.mode !== data.config.mode ||
                  saved.locked !== data.config.locked ||
                  Math.abs(saved.opacity - data.config.opacity) > 0.02 ||
                  Math.abs(saved.scale - data.config.scale) > 0.02 ||
                  saved.x !== data.config.x ||
                  saved.y !== data.config.y ||
                  saved.customWidth !== (data.config.customWidth ?? null) ||
                  saved.customHeight !== (data.config.customHeight ?? null);
                if (differs) {
                  applyOverlayConfig({
                    mode: saved.mode,
                    locked: saved.locked,
                    opacity: saved.opacity,
                    scale: saved.scale,
                    x: saved.x,
                    y: saved.y,
                    customWidth: saved.customWidth,
                    customHeight: saved.customHeight,
                  });
                  return;
                }
              }
            }
          }

          if (data.hasSessionCustomization) {
            savePersistedF1OverlayPrefs(data.config);
          }
        }
      } else {
        setHttpError(
          res.status === 404
            ? 'Rota /api/jarvis/f1-overlay não encontrada (HTTP 404). Reinicie o J.A.R.V.I.S. para carregar o motor da Overlay.'
            : `Falha HTTP ${res.status} ao consultar estado da Overlay F1.`
        );
      }
    } catch {
      setHttpError('Falha de comunicação HTTP com o servidor local do J.A.R.V.I.S.');
    }
  }, [applyOverlayConfig]);

  useEffect(() => {
    void fetchOverlayStatus();
  }, [fetchOverlayStatus, overlaySyncTick, isLive, f1HudPinned]);

  useEffect(() => {
    if (!isLive && !f1HudPinned && !overlayStatus?.config.enabled) return;
    const isStartingOrPendingAck =
      Boolean(overlayStatus?.config.enabled) &&
      (!overlayStatus?.ready ||
        (typeof overlayStatus?.requestedRevision === 'number' &&
          typeof overlayStatus?.appliedRevision === 'number' &&
          overlayStatus.appliedRevision < overlayStatus.requestedRevision));
    const intervalMs = isStartingOrPendingAck ? 650 : 2200;
    const timer = window.setInterval(() => {
      void fetchOverlayStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    isLive,
    f1HudPinned,
    overlayStatus?.config.enabled,
    overlayStatus?.ready,
    overlayStatus?.requestedRevision,
    overlayStatus?.appliedRevision,
    fetchOverlayStatus,
  ]);

  useEffect(() => {
    if (isFlushingQueueRef.current || pendingPatchRef.current !== null) return;
    const themeChangedLocally = lastSyncedThemeRef.current !== hudTheme;
    const ecoChangedLocally = lastSyncedEcoRef.current !== ecoMode;
    const backendThemeMismatch =
      overlayStatus !== null && overlayStatus.config.theme !== hudTheme;
    const backendEcoMismatch =
      overlayStatus !== null && overlayStatus.config.ecoMode !== ecoMode;
    if (
      !themeChangedLocally &&
      !ecoChangedLocally &&
      !backendThemeMismatch &&
      !backendEcoMismatch
    ) {
      return;
    }
    applyOverlayConfig({ theme: hudTheme, ecoMode });
  }, [hudTheme, ecoMode, overlayStatus, applyOverlayConfig]);

  const ovCfg = overlayStatus?.config ?? {
    enabled: false,
    mode: 'race' as F1OverlayModeId,
    locked: true,
    opacity: 0.9,
    scale: 1.0,
    x: 40,
    y: 40,
    customWidth: null,
    customHeight: null,
    theme: hudTheme,
    ecoMode,
  };

  const activeMode: F1OverlayModeId = ovCfg.mode || 'race';

  const raceControl = useMemo(
    () => resolveF1RaceControlVisual(f1Telemetry),
    [f1Telemetry]
  );
  const lapMeta = useMemo(
    () =>
      formatF1SessionLapLabel({
        sessionType: f1Telemetry?.sessionType ?? null,
        currentLap: f1Telemetry?.currentLap ?? null,
        totalLaps: f1Telemetry?.totalLaps ?? null,
        active: isLive,
      }),
    [f1Telemetry?.sessionType, f1Telemetry?.currentLap, f1Telemetry?.totalLaps, isLive]
  );
  const gaps = useMemo(() => resolveF1GapsDisplay(f1Telemetry), [f1Telemetry]);
  const fuelVisual = useMemo(() => resolveF1FuelDisplay(f1Telemetry), [f1Telemetry]);
  const ersVisual = useMemo(() => resolveF1ErsDisplay(f1Telemetry), [f1Telemetry]);
  const dataStale = useMemo(() => isF1TelemetryStale(f1Telemetry), [f1Telemetry]);
  const udpStatusBadge = useMemo(
    () => resolveF1UdpStatusBadge(f1Telemetry),
    [f1Telemetry]
  );
  const speedGearRpm = useMemo(
    () => resolveF1SpeedGearRpmDisplay(f1Telemetry),
    [f1Telemetry]
  );
  const lapDataAvailable = Boolean(
    isLive &&
      f1Telemetry &&
      (typeof f1Telemetry.lapDataAvailable === 'boolean'
        ? f1Telemetry.lapDataAvailable
        : f1Telemetry.freshness?.lap
        ? f1Telemetry.freshness.lap.fresh
        : !dataStale)
  );

  const hasDamageData = Boolean(
    isLive &&
      (f1Telemetry?.damage ? f1Telemetry.damage.available : f1Telemetry !== null)
  );

  const flWing = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.frontLeftWing : f1Telemetry?.frontLeftWingDamage,
    hasDamageData
  );
  const frWing = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.frontRightWing : f1Telemetry?.frontRightWingDamage,
    hasDamageData
  );
  const rearWing = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.rearWing : f1Telemetry?.rearWingDamage,
    hasDamageData
  );
  const floorDmg = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.floor : f1Telemetry?.floorDamage,
    hasDamageData
  );
  const diffuserDmg = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.diffuser : f1Telemetry?.diffuserDamage,
    hasDamageData
  );
  const sidepodDmg = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.sidepod : f1Telemetry?.sidepodDamage,
    hasDamageData
  );
  const engineDmg = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.engine : f1Telemetry?.engineDamage,
    hasDamageData
  );
  const gearboxDmg = classifyF1ComponentDamage(
    f1Telemetry?.damage ? f1Telemetry.damage.gearBox : f1Telemetry?.gearBoxDamage,
    hasDamageData
  );

  const tyreFl = resolveF1TyreCornerVisual('fl', f1Telemetry);
  const tyreFr = resolveF1TyreCornerVisual('fr', f1Telemetry);
  const tyreRl = resolveF1TyreCornerVisual('rl', f1Telemetry);
  const tyreRr = resolveF1TyreCornerVisual('rr', f1Telemetry);

  const brakeFl = classifyF1ComponentDamage(tyreFl.brakeDamagePct, hasDamageData);
  const brakeFr = classifyF1ComponentDamage(tyreFr.brakeDamagePct, hasDamageData);
  const brakeRl = classifyF1ComponentDamage(tyreRl.brakeDamagePct, hasDamageData);
  const brakeRr = classifyF1ComponentDamage(tyreRr.brakeDamagePct, hasDamageData);

  const radioVisual = useMemo(
    () => filterValidF1RadioDisplay(overlayStatus?.lastRadio ?? null, f1Telemetry),
    [overlayStatus?.lastRadio, f1Telemetry]
  );

  if (!isLive && !f1HudPinned && !overlayStatus?.config.enabled) {
    return null;
  }

  const lifecycleState: F1OverlayLifecycleState =
    overlayStatus?.lifecycleState ??
    (overlayStatus?.circuitTripped || overlayStatus?.lastError
      ? 'ERROR'
      : ovCfg.enabled && overlayStatus?.ready
      ? isLive
        ? 'ACTIVE'
        : 'READY'
      : ovCfg.enabled
      ? 'STARTING'
      : 'STOPPED');

  const isOverlayConfirmedReady =
    lifecycleState === 'READY' || lifecycleState === 'ACTIVE';
  const isOverlayStarting = lifecycleState === 'STARTING';
  const hasEngineError = Boolean(overlayStatus?.lastError) || lifecycleState === 'ERROR';
  const hasAnyError = Boolean(httpError || hasEngineError);
  const isPendingWpfAck =
    isOverlayConfirmedReady &&
    typeof overlayStatus?.requestedRevision === 'number' &&
    typeof overlayStatus?.appliedRevision === 'number' &&
    overlayStatus.appliedRevision < overlayStatus.requestedRevision;

  const appliedCfg = overlayStatus?.appliedConfig ?? null;
  const displayedScale = appliedCfg ? appliedCfg.scale : Number(ovCfg.scale || 1.0);
  const displayedLocked = appliedCfg ? appliedCfg.locked : Boolean(ovCfg.locked);
  const appliedDimLabel = appliedCfg
    ? `${appliedCfg.width}×${appliedCfg.height} · ${Math.round(appliedCfg.scale * 100)}%`
    : ovCfg.customWidth && ovCfg.customHeight
    ? `${ovCfg.customWidth}×${ovCfg.customHeight} · ${Math.round(displayedScale * 100)}%`
    : `${Math.round(displayedScale * 100)}%`;

  const rawCompound =
    (isLive &&
      (f1Telemetry?.tyres
        ? f1Telemetry.tyres.visualCompound ?? ''
        : f1Telemetry?.visualTyreCompound ?? '')) ||
    '';
  const rawCompoundLabelPt =
    (isLive &&
      (f1Telemetry?.tyres
        ? f1Telemetry.tyres.visualLabelPt ?? ''
        : f1Telemetry?.visualTyreLabelPt ?? '')) ||
    '';
  const rawTyreAge =
    isLive && f1Telemetry
      ? f1Telemetry.tyres
        ? f1Telemetry.tyres.ageLaps
        : f1Telemetry.tyresAgeLaps ?? null
      : null;
  const tyreAge =
    typeof rawTyreAge === 'number' && Number.isFinite(rawTyreAge)
      ? rawTyreAge
      : null;

  const compoundToneClass = !rawCompound
    ? 'text-slate-400'
    : rawCompound === 'SOFT'
    ? 'text-red-300'
    : rawCompound === 'MEDIUM'
    ? 'text-amber-300'
    : rawCompound === 'HARD'
    ? 'text-slate-100'
    : rawCompound === 'INTER'
    ? 'text-emerald-300'
    : 'text-sky-300';

  const gearDisplay = speedGearRpm.gearText;

  const modeButtons: Array<{ id: F1OverlayModeId; label: string; title: string }> = [
    {
      id: 'compact',
      label: 'COMPACTO',
      title: 'Modo Compacto (Posição, Volta, Gaps, Race Control, Pneus essenciais, Combustível, ERS, Rádio e Mapa compacto)',
    },
    {
      id: 'race',
      label: 'CORRIDA',
      title: 'Modo Corrida STARK PIT WALL (2 colunas sem scroll: Mapa + Monolugar/4 Pneus + Combustível/ERS/Rádio)',
    },
    {
      id: 'engineer',
      label: 'ENGENHEIRO',
      title: 'Modo Engenheiro sem scroll (Diagnóstico técnico completo de componentes, travões, temperaturas e unidade motriz)',
    },
  ];

  const scalePresets: Array<{ value: number; label: string }> = [
    { value: 0.75, label: '75%' },
    { value: 1.0, label: '100%' },
    { value: 1.25, label: '125%' },
    { value: 1.5, label: '150%' },
  ];

  const currentScale = Number(ovCfg.scale || 1.0);
  const effectiveUiTheme = hudTheme || ovCfg.theme || 'cyan';
  const activeThemeLabel =
    effectiveUiTheme === 'crimson'
      ? 'CRIMSON F1'
      : effectiveUiTheme === 'gold'
      ? 'MARK 85 GOLD'
      : effectiveUiTheme === 'emerald'
      ? 'EMERALD STEALTH'
      : 'STARK CYAN';

  const renderTyreCard = (tyre: F1TyreCornerVisual) => (
    <div
      key={tyre.code}
      className={`px-2 py-1 rounded-md border flex flex-col justify-between gap-0.5 font-mono ${tyre.cardClass}`}
    >
      <div className="flex items-center justify-between text-[9px] font-bold leading-tight">
        <span>{tyre.code}</span>
        <span className="tabular-nums opacity-90">
          {tyre.innerTempC !== null ? `${tyre.innerTempC}°C` : '--°C'}
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-1 leading-tight">
        <span className="text-[8.5px] opacity-75">DESG</span>
        <span className="text-[11px] font-extrabold tabular-nums">
          {tyre.wearPct !== null ? `${tyre.wearPct}%` : '--%'}
        </span>
      </div>

      <div className="stark-meter-track">
        <div
          className={tyre.barClass}
          style={{
            width:
              tyre.wearPct !== null
                ? `${Math.min(100, Math.max(0, tyre.wearPct))}%`
                : '0%',
          }}
        />
      </div>

      <div className="flex items-center justify-between text-[8px] tabular-nums pt-0.5 border-t border-white/10 leading-tight">
        <span
          className={
            tyre.damagePct !== null && tyre.damagePct > 0
              ? 'text-red-300 font-bold'
              : 'opacity-70'
          }
        >
          DANO {tyre.damagePct !== null ? `${tyre.damagePct}%` : '--'}
        </span>
        <span className="opacity-80">
          TRV {tyre.brakeTempC !== null ? `${tyre.brakeTempC}°` : '--'}
        </span>
      </div>
    </div>
  );

  const weatherIdx = f1Telemetry?.weatherStatus;
  const weatherLabel =
    isLive &&
    typeof weatherIdx === 'number' &&
    weatherIdx >= 0 &&
    weatherIdx < WEATHER_LABELS_PT.length
      ? WEATHER_LABELS_PT[weatherIdx]
      : '--';

  const ersFaultActive = Boolean(
    isLive &&
      (f1Telemetry?.faults
        ? f1Telemetry.faults.available && f1Telemetry.faults.ersFault
        : f1Telemetry?.ersFault)
  );
  const faultsDisplayLabel = resolveF1FaultsDisplayLabel(f1Telemetry);

  return (
    <div
      className="relative z-30 isolate pointer-events-auto w-full max-w-5xl mb-1.5 px-3 py-2 rounded-xl hud-panel space-y-1.5 shadow-2xl"
      style={{ backgroundColor: 'rgba(3, 11, 23, 0.94)' }}
      role="region"
      aria-label="Telemetria F1 25"
      data-testid="stark-pit-wall"
      data-mode={activeMode}
      data-theme={effectiveUiTheme}
      data-lifecycle={lifecycleState}
    >
      {/* 1. FAIXA PRIORITÁRIA RACE CONTROL + ESTADO UDP + CICLO DE VIDA WIN32 */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 rounded-lg border font-mono text-[10px] ${raceControl.bannerClass}`}
        data-testid="f1-race-control-banner"
        data-rc-state={raceControl.state}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: raceControl.accentHex }}
            aria-hidden="true"
          />
          <span className="font-extrabold tracking-wider uppercase truncate">
            STARK PIT WALL · {raceControl.labelPt}
          </span>
        </div>

        <div className="flex items-center gap-2 text-[9px] font-bold shrink-0 tabular-nums">
          {isLive &&
            typeof f1Telemetry?.safetyCarDeltaSec === 'number' &&
            Number.isFinite(f1Telemetry.safetyCarDeltaSec) &&
            (raceControl.state === 'FULL_SAFETY_CAR' ||
              raceControl.state === 'VIRTUAL_SAFETY_CAR' ||
              raceControl.state === 'SAFETY_CAR_RETURNING') && (
              <span>
                DELTA {f1Telemetry.safetyCarDeltaSec >= 0 ? '+' : ''}
                {f1Telemetry.safetyCarDeltaSec.toFixed(2).replace('.', ',')}s
              </span>
            )}
          <span
            className={
              udpStatusBadge.isStale || udpStatusBadge.isPartiallyStale
                ? 'text-amber-300'
                : ''
            }
          >
            {udpStatusBadge.text}
          </span>
          <span className="opacity-50" aria-hidden="true">
            |
          </span>
          <span className="stark-text-primary">{appliedDimLabel}</span>
        </div>
      </div>

      {/* 2. SEGUNDA FAIXA TÁCTICA: POSIÇÃO · VOLTA · FRENTE / ATRÁS / LÍDER · VEL/M/RPM · DRS */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--stark-border-subtle)] font-mono">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-base font-extrabold stark-text-strong tabular-nums leading-none">
            {isLive && f1Telemetry && f1Telemetry.position > 0
              ? `P${f1Telemetry.position}`
              : 'P--'}
          </span>
          <span
            className="text-[11px] font-bold stark-text-primary tabular-nums"
            data-testid="f1-lap-label"
          >
            {lapMeta.lapText}
          </span>
          <span className="text-[10px] stark-text-dim" aria-hidden="true">
            ·
          </span>
          <div className="flex items-center gap-2 text-[10px] tabular-nums">
            <span className="stark-text-muted">
              FRT <strong className="stark-text-strong">{gaps.aheadText}</strong>
            </span>
            <span className="stark-text-dim" aria-hidden="true">
              /
            </span>
            <span className="stark-text-muted">
              TRS <strong className="stark-text-strong">{gaps.behindText}</strong>
            </span>
            <span className="stark-text-dim hidden sm:inline" aria-hidden="true">
              /
            </span>
            <span className="stark-text-muted hidden sm:inline">
              LÍD <strong className="stark-text-primary">{gaps.leaderText}</strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10px] tabular-nums">
          <span className="font-bold stark-text-strong">
            {speedGearRpm.speedText}{' '}
            <span className="text-[8.5px] stark-text-muted font-normal">KM/H</span>
          </span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className="font-bold stark-text-primary">M{gearDisplay}</span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span className="stark-text-muted">
            {speedGearRpm.rpmText}{' '}
            <span className="text-[8.5px]">RPM</span>
          </span>
          <span className="stark-text-dim" aria-hidden="true">
            ·
          </span>
          <span
            className={`font-extrabold ${
              !isLive || !f1Telemetry
                ? 'text-slate-400'
                : speedGearRpm.drsActive
                ? 'text-emerald-300'
                : f1Telemetry.drsAllowed
                ? 'stark-text-accent'
                : 'stark-text-dim'
            }`}
          >
            {!isLive || !f1Telemetry
              ? 'DRS --'
              : speedGearRpm.drsActive
              ? 'DRS ATIVO'
              : f1Telemetry.drsAllowed
              ? 'DRS PRONTO'
              : f1Telemetry.drsAllowedAvailable === false ||
                !speedGearRpm.carTelemetryAvailable
              ? 'DRS --'
              : 'DRS OFF'}
          </span>
        </div>
      </div>

      {/* 3. BARRA DE CONTROLO NATIVO WIN32/WPF (ISOLADA ACIMA DO NÚCLEO, SEM BLOQUEIO DE CLIQUES, FILA SERIALIZADA) */}
      <div
        className="flex flex-col gap-1 px-2 py-1 rounded-lg stark-card font-mono text-[9px]"
        role="group"
        aria-label="Controlo da STARK F1 Overlay sobre o jogo"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => applyOverlayConfig({ enabled: !ovCfg.enabled })}
              title={
                ovCfg.enabled
                  ? 'Desativar STARK F1 OVERLAY sobre o jogo (Voz: "Jarvis, desativa a overlay F1 25")'
                  : 'Ativar STARK F1 OVERLAY transparente sobre o F1 25 (Voz: "Jarvis, ativa a overlay F1 25")'
              }
              className={`px-2 py-0.5 rounded border font-bold tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
                isOverlayConfirmedReady
                  ? 'border-emerald-400/80 bg-emerald-500/20 text-emerald-300'
                  : isOverlayStarting
                  ? 'border-amber-400/80 bg-amber-500/20 text-amber-300'
                  : hasAnyError
                  ? 'border-red-500/70 bg-red-500/15 text-red-300'
                  : 'stark-btn'
              }`}
            >
              {isOverlayConfirmedReady
                ? '● OVERLAY: ATIVA'
                : isOverlayStarting
                ? '◐ OVERLAY: A INICIAR...'
                : '○ OVERLAY: OFF'}
            </button>

            <div className="flex items-center gap-1">
              {modeButtons.map((m) => {
                const isSelected = activeMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() =>
                      applyOverlayConfig({
                        mode: m.id,
                        customWidth: null,
                        customHeight: null,
                      })
                    }
                    title={`${m.title} (Voz: "Jarvis, ativa o modo ${m.label.toLowerCase()} da overlay")`}
                    className={`px-1.5 py-0.5 rounded border font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      isSelected && isOverlayConfirmedReady
                        ? 'stark-btn-active'
                        : isSelected
                        ? 'border-[var(--stark-border-strong)] stark-text-primary bg-[var(--stark-card-elevated)]'
                        : 'stark-btn opacity-80 hover:opacity-100'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => applyOverlayConfig({ locked: !displayedLocked })}
              title={
                displayedLocked
                  ? 'Posição travada e 100% Click-Through durante a condução. Clique para desbloquear movimentação e redimensionamento livre.'
                  : 'Modo Edição ativo: arraste a janela pelo cabeçalho ou redimensione pelos cantos/bordas. Clique para voltar a travar (Click-Through).'
              }
              className={`px-1.5 py-0.5 rounded border font-bold transition-colors cursor-pointer whitespace-nowrap ${
                displayedLocked
                  ? 'stark-btn'
                  : 'border-amber-400/80 bg-amber-500/20 text-amber-300'
              }`}
            >
              {displayedLocked ? 'FIXA · CLICK-THROUGH' : 'MOVER & REDIMENSIONAR'}
            </button>

            <button
              type="button"
              onClick={() => {
                const nextOpacity =
                  ovCfg.opacity >= 0.95 ? 0.72 : ovCfg.opacity < 0.8 ? 0.88 : 1.0;
                applyOverlayConfig({ opacity: nextOpacity });
              }}
              title="Alternar opacidade da STARK F1 OVERLAY (72% / 88% / 100%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold tabular-nums cursor-pointer whitespace-nowrap"
            >
              OPAC {Math.round((ovCfg.opacity || 0.88) * 100)}%
            </button>

            <span
              className={`font-bold whitespace-nowrap ${
                httpError || overlayStatus?.circuitTripped || hasEngineError
                  ? 'text-red-300'
                  : isPendingWpfAck || isUpdatingOverlay
                  ? 'text-amber-300'
                  : isOverlayConfirmedReady
                  ? 'text-emerald-300'
                  : isOverlayStarting
                  ? 'text-amber-300'
                  : 'stark-text-dim'
              }`}
              title={
                httpError
                  ? `Erro HTTP: ${httpError}`
                  : overlayStatus?.lastError
                  ? `Diagnóstico Win32: ${overlayStatus.lastError}`
                  : `Estado Win32/WPF: ${lifecycleState}`
              }
            >
              {httpError
                ? 'ERRO HTTP'
                : overlayStatus?.circuitTripped
                ? 'WIN32 PAUSADO'
                : isPendingWpfAck || isUpdatingOverlay
                ? 'A APLICAR...'
                : isOverlayConfirmedReady
                ? 'WIN32 TOPMOST OK'
                : hasEngineError
                ? 'WIN32 FALHA'
                : isOverlayStarting
                ? 'WIN32 ARRANQUE...'
                : 'WIN32 STANDBY'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-[var(--stark-border-subtle)]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="stark-text-muted font-bold mr-0.5">TAMANHO:</span>
            <button
              type="button"
              disabled={currentScale <= 0.75 && !ovCfg.customWidth}
              onClick={() =>
                applyOverlayConfig({
                  scale: Number(Math.max(0.75, currentScale - 0.1).toFixed(2)),
                  customWidth: null,
                  customHeight: null,
                })
              }
              title="Diminuir tamanho da STARK F1 OVERLAY (-10%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              −
            </button>

            {scalePresets.map((preset) => {
              const isPresetActive =
                !ovCfg.customWidth && Math.abs(displayedScale - preset.value) < 0.04;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    applyOverlayConfig({
                      scale: preset.value,
                      customWidth: null,
                      customHeight: null,
                    })
                  }
                  title={`Redimensionar STARK F1 OVERLAY para ${preset.label} ao vivo`}
                  className={`px-1.5 py-0.5 rounded border font-bold tabular-nums transition-colors cursor-pointer ${
                    isPresetActive
                      ? 'stark-btn-active'
                      : 'stark-btn opacity-80 hover:opacity-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}

            <button
              type="button"
              disabled={currentScale >= 1.5 && !ovCfg.customWidth}
              onClick={() =>
                applyOverlayConfig({
                  scale: Number(Math.min(1.5, currentScale + 0.1).toFixed(2)),
                  customWidth: null,
                  customHeight: null,
                })
              }
              title="Aumentar tamanho da STARK F1 OVERLAY (+10%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              +
            </button>

            <button
              type="button"
              onClick={() =>
                applyOverlayConfig({
                  scale: 1.0,
                  customWidth: null,
                  customHeight: null,
                })
              }
              title="Repor dimensões de referência (100%) sem alterar a posição, modo ou tema atuais"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer whitespace-nowrap"
            >
              REPOR TAMANHO
            </button>
          </div>

          <span className="stark-text-primary font-bold whitespace-nowrap">
            TEMA: {activeThemeLabel}
          </span>
        </div>

        {(httpError || overlayStatus?.lastError) && (
          <div
            className="flex items-center justify-between gap-2 px-2 py-0.5 rounded border border-red-500/50 bg-red-500/10 text-red-300 text-[8.5px]"
            role="status"
          >
            <span className="truncate">
              {httpError
                ? `[FALHA HTTP] ${httpError}`
                : `[DIAGNÓSTICO WIN32] ${overlayStatus?.lastError}`}
            </span>
            <button
              type="button"
              onClick={() => applyOverlayConfig({ enabled: true })}
              className="px-1.5 py-0.5 rounded border border-red-400/60 bg-red-500/20 hover:bg-red-500/30 text-red-200 font-bold shrink-0 cursor-pointer"
            >
              TENTAR NOVAMENTE
            </button>
          </div>
        )}
      </div>

      {/* 4. CORPO RESPONSIVO ZERO-SCROLL ADAPTADO AOS 3 MODOS: COMPACTO | CORRIDA | ENGENHEIRO */}
      {activeMode === 'compact' ? (
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono text-[9.5px]">
            {[tyreFl, tyreFr, tyreRl, tyreRr].map((t) => (
              <div
                key={t.code}
                className={`px-2 py-1 rounded-md border flex items-center justify-between tabular-nums ${t.cardClass}`}
              >
                <span className="font-bold">{t.code}</span>
                <span>
                  {t.wearPct !== null ? `${t.wearPct}%` : '--%'}
                  {t.damagePct !== null && t.damagePct > 0 ? (
                    <span className="text-red-300 font-bold ml-1">
                      D{t.damagePct}%
                    </span>
                  ) : null}
                </span>
                <span className="text-[8.5px] opacity-80">
                  {t.innerTempC !== null ? `${t.innerTempC}°` : '--°'}
                </span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 font-mono text-[9.5px]">
            <div className={`px-2 py-1 rounded-md border flex items-center justify-between ${fuelVisual.cardClass}`}>
              <span className="stark-text-muted">COMB {fuelVisual.tankKgText}</span>
              <span className={`font-bold tabular-nums ${fuelVisual.toneClass}`}>
                {fuelVisual.secondaryValueText}
              </span>
            </div>
            <div className="px-2 py-1 rounded-md stark-card flex items-center justify-between">
              <span className="stark-text-muted">ERS ({ersVisual.modeText})</span>
              <span className="font-bold stark-text-accent tabular-nums">
                {ersVisual.pctText}
              </span>
            </div>
            <div
              className="px-2 py-1 rounded-md stark-card flex items-center justify-between gap-2 min-w-0"
              data-testid="f1-engineer-radio"
            >
              <span className="font-bold stark-text-primary shrink-0">RÁDIO</span>
              <span className="truncate stark-text-strong font-sans text-[9.5px]">
                {radioVisual.text}
              </span>
            </div>
          </div>

          <F1TrackMapPanel
            trackMap={trackMap}
            f1Telemetry={f1Telemetry}
            hudTheme={hudTheme}
            ecoMode={ecoMode}
            variant="compact"
          />
        </div>
      ) : (
        <div className="space-y-1.5">
          {/* ÁREA CENTRAL EM DUAS COLUNAS (LARGA) OU EMPILHAMENTO RESPONSIVO (ESTREITA), SEM SCROLL */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-1.5 items-stretch">
            {/* COLUNA ESQUERDA (6 cols): LIVE TRACK MAP PROPORCIONAL */}
            <div className="lg:col-span-6 min-w-0">
              <F1TrackMapPanel
                trackMap={trackMap}
                f1Telemetry={f1Telemetry}
                hudTheme={hudTheme}
                ecoMode={ecoMode}
                variant={activeMode}
                fillContainer
              />
            </div>

            {/* COLUNA DIREITA (6 cols): MONOLUGAR VETORIAL + 4 PNEUS ALINHADOS ÀS RODAS */}
            <div className="lg:col-span-6 stark-card rounded-lg p-1.5 flex flex-col justify-between gap-1">
              <div className="flex items-center justify-between font-mono text-[9px] pb-0.5 border-b border-[var(--stark-border-subtle)]">
                <span className="font-bold tracking-wider uppercase stark-text-primary">
                  MONOLUGAR &amp; PNEUS
                </span>
                <span className={`font-bold tabular-nums ${compoundToneClass}`}>
                  {rawCompound
                    ? `${rawCompound} · ${(rawCompoundLabelPt || rawCompound).toUpperCase()} · ${
                        tyreAge !== null ? `${tyreAge}V` : 'N/D'
                      }`
                    : tyreAge !== null
                    ? `COMPOSTO N/D · ${tyreAge}V`
                    : 'COMPOSTO N/D'}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5 items-center flex-1">
                {/* FL (topo) + RL (fundo) */}
                <div className="flex flex-col justify-between gap-1.5 h-full">
                  {renderTyreCard(tyreFl)}
                  {renderTyreCard(tyreRl)}
                </div>

                {/* Centro: Monolugar Vetorial Top-Down */}
                <div className="flex items-center justify-center">
                  <F1CarDamageDiagramSvg
                    hudTheme={effectiveUiTheme}
                    hasDamageData={hasDamageData}
                    flWing={flWing}
                    frWing={frWing}
                    rearWing={rearWing}
                    floor={floorDmg}
                    diffuser={diffuserDmg}
                    sidepod={sidepodDmg}
                    engine={engineDmg}
                    gearbox={gearboxDmg}
                    tyreFl={tyreFl}
                    tyreFr={tyreFr}
                    tyreRl={tyreRl}
                    tyreRr={tyreRr}
                    brakeFl={brakeFl}
                    brakeFr={brakeFr}
                    brakeRl={brakeRl}
                    brakeRr={brakeRr}
                    drsActive={speedGearRpm.drsActive}
                    compact
                  />
                </div>

                {/* FR (topo) + RR (fundo) */}
                <div className="flex flex-col justify-between gap-1.5 h-full">
                  {renderTyreCard(tyreFr)}
                  {renderTyreCard(tyreRr)}
                </div>
              </div>

              {/* Linha compacta de integridade estrutural sob o monolugar */}
              <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5 border-t border-[var(--stark-border-subtle)] font-mono text-[8.5px] tabular-nums">
                <span className={floorDmg.textClass}>FUNDO {floorDmg.pctText}</span>
                <span className={diffuserDmg.textClass}>DIF {diffuserDmg.pctText}</span>
                <span className={sidepodDmg.textClass}>SIDEPOD {sidepodDmg.pctText}</span>
                <span className={engineDmg.textClass}>MOT {engineDmg.pctText}</span>
                <span className={gearboxDmg.textClass}>CX {gearboxDmg.pctText}</span>
              </div>
            </div>
          </div>

          {/* FAIXA INFERIOR HORIZONTAL: COMBUSTÍVEL (C1.5) | ERS | RÁDIO DO ENGENHEIRO */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 font-mono">
            {/* COMBUSTÍVEL */}
            <div
              className={`px-2 py-1.5 rounded-lg border flex flex-col justify-between gap-0.5 ${fuelVisual.cardClass}`}
              data-testid="f1-fuel-panel"
            >
              <div className="flex items-center justify-between text-[9px]">
                <span className="font-bold tracking-wider uppercase stark-text-muted">
                  COMBUSTÍVEL
                </span>
                <span className="font-bold tabular-nums stark-text-strong">
                  {fuelVisual.tankKgText}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <span className="text-[8.5px] stark-text-dim uppercase truncate">
                  {fuelVisual.secondaryLabelPt}
                </span>
                <span className={`text-xs font-extrabold tabular-nums ${fuelVisual.toneClass}`}>
                  {fuelVisual.secondaryValueText}
                </span>
              </div>
              <div className={`text-[8.5px] font-bold ${fuelVisual.toneClass}`}>
                {fuelVisual.statusLabelPt}
              </div>
            </div>

            {/* ERS */}
            <div
              className="px-2 py-1.5 rounded-lg stark-card flex flex-col justify-between gap-1"
              data-testid="f1-ers-panel"
            >
              <div className="flex items-center justify-between text-[9px]">
                <span className="font-bold tracking-wider uppercase stark-text-muted truncate">
                  ERS · {ersVisual.modeText}
                </span>
                <span className="text-xs font-extrabold stark-text-accent tabular-nums">
                  {ersVisual.pctText}
                </span>
              </div>
              <div className="stark-meter-track">
                <div
                  className={ersVisual.barClass}
                  style={{ width: `${ersVisual.barWidthPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[8.5px] stark-text-dim">
                <span>BATERIA</span>
                <span>
                  {ersFaultActive
                    ? 'FALHA ERS'
                    : ersVisual.available
                    ? 'SINCRONIZADO'
                    : 'INDISPONÍVEL'}
                </span>
              </div>
            </div>

            {/* RÁDIO DO ENGENHEIRO */}
            <div
              className="px-2 py-1.5 rounded-lg stark-card flex flex-col justify-between gap-0.5"
              data-testid="f1-engineer-radio"
            >
              <div className="flex items-center justify-between text-[8.5px]">
                <span className="font-bold tracking-wider uppercase stark-text-primary">
                  RÁDIO ENGENHEIRO
                </span>
                <span
                  className={`font-bold ${
                    radioVisual.visible
                      ? 'stark-text-accent'
                      : 'stark-text-dim'
                  }`}
                >
                  {radioVisual.categoryLabelPt}
                </span>
              </div>
              <p className="text-[9.5px] leading-snug stark-text-strong line-clamp-2 font-sans">
                {radioVisual.text}
              </p>
            </div>
          </div>

          {/* MODO ENGENHEIRO: FAIXA TÉCNICA COMPACTA (SEM SCROLL) */}
          {activeMode === 'engineer' && (
            <div
              className="stark-card rounded-lg px-2 py-1.5 space-y-1 font-mono text-[9px]"
              data-testid="f1-engineer-diagnostics"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-0.5 border-b border-[var(--stark-border-subtle)]">
                <span className="font-bold tracking-wider uppercase stark-text-primary">
                  ENGENHARIA · INTEGRIDADE &amp; TÉRMICAS
                </span>
                <span className="stark-text-muted tabular-nums">
                  PISTA{' '}
                  {isLive && typeof f1Telemetry?.trackTempC === 'number'
                    ? `${Math.round(f1Telemetry.trackTempC)}°C`
                    : '--°C'}{' '}
                  · AR{' '}
                  {isLive && typeof f1Telemetry?.airTempC === 'number'
                    ? `${Math.round(f1Telemetry.airTempC)}°C`
                    : '--°C'}{' '}
                  · {weatherLabel.toUpperCase()}
                </span>
              </div>

              <div className="grid grid-cols-5 sm:grid-cols-10 gap-1 tabular-nums">
                {[
                  { name: 'AE', item: flWing },
                  { name: 'AD', item: frWing },
                  { name: 'AT', item: rearWing },
                  { name: 'FND', item: floorDmg },
                  { name: 'DIF', item: diffuserDmg },
                  { name: 'SDP', item: sidepodDmg },
                  { name: 'MOT', item: engineDmg },
                  { name: 'CX', item: gearboxDmg },
                  {
                    name: 'T.FR',
                    item:
                      brakeFl.pct !== null && brakeFr.pct !== null
                        ? classifyF1ComponentDamage(Math.max(brakeFl.pct, brakeFr.pct), true)
                        : brakeFl,
                  },
                  {
                    name: 'T.TR',
                    item:
                      brakeRl.pct !== null && brakeRr.pct !== null
                        ? classifyF1ComponentDamage(Math.max(brakeRl.pct, brakeRr.pct), true)
                        : brakeRl,
                  },
                ].map((row) => (
                  <div
                    key={row.name}
                    className={`px-1 py-0.5 rounded border flex items-center justify-between gap-0.5 ${row.item.borderClass}`}
                  >
                    <span className="text-[8px] opacity-85">{row.name}</span>
                    <span className={`font-bold text-[8.5px] ${row.item.textClass}`}>
                      {row.item.pctText}
                    </span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[8.5px] tabular-nums">
                <div className="px-2 py-1 rounded bg-[var(--stark-card-elevated)] border border-[var(--stark-border-subtle)] flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                  <span className="stark-text-muted">
                    SUP: FL {tyreFl.surfaceTempC ?? '--'}° FR {tyreFr.surfaceTempC ?? '--'}° RL{' '}
                    {tyreRl.surfaceTempC ?? '--'}° RR {tyreRr.surfaceTempC ?? '--'}°
                  </span>
                  <span className="stark-text-strong">
                    TRV: FL {tyreFl.brakeTempC ?? '--'}° FR {tyreFr.brakeTempC ?? '--'}° RL{' '}
                    {tyreRl.brakeTempC ?? '--'}° RR {tyreRr.brakeTempC ?? '--'}°
                  </span>
                </div>

                <div className="px-2 py-1 rounded bg-[var(--stark-card-elevated)] border border-[var(--stark-border-subtle)] flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                  <span className="stark-text-strong">
                    MOT:{' '}
                    {isLive && typeof f1Telemetry?.engineTempC === 'number'
                      ? `${Math.round(f1Telemetry.engineTempC)}°C`
                      : '--°C'}{' '}
                    · PEN:{' '}
                    {lapDataAvailable && typeof f1Telemetry?.penaltiesSec === 'number'
                      ? `${f1Telemetry.penaltiesSec}s`
                      : '--'}{' '}
                    · AV:{' '}
                    {lapDataAvailable && typeof f1Telemetry?.cornerWarnings === 'number'
                      ? f1Telemetry.cornerWarnings
                      : '--'}
                  </span>
                  <span className="stark-text-muted">
                    FALHAS: {faultsDisplayLabel}
                    {f1Telemetry?.puWear?.available &&
                    typeof f1Telemetry.puWear.ice === 'number'
                      ? ` · ICE ${f1Telemetry.puWear.ice}% / MGUK ${f1Telemetry.puWear.mguk ?? '--'}%`
                      : ''}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
