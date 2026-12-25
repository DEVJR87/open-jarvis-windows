/**
 * J.A.R.V.I.S. — STARK OS — F1.6-B (INT-06: STINT ADVISOR INTELLIGENCE)
 *
 * Camada determinística e isolada de gestão de stint (Pneus, Combustível, ERS e Boxes),
 * alimentada exclusivamente por dados confirmados do próprio carro.
 *
 * Princípios obrigatórios:
 * - Reutiliza integralmente `F1MechanicalSafetyEvaluation` e `F1RaceControlIntelligenceReport`
 *   para evitar diagnósticos ou limiares críticos concorrentes.
 * - Tendências com histórico limitado (ring buffer fixo, zero crescimento ilimitado de memória),
 *   invalidadas automaticamente após troca de pneus, paragem nas boxes, Flashback, mudança de
 *   sessão ou alteração relevante das condições meteorológicas (seco <-> molhado).
 * - Nunca garante que os pneus chegam ao fim nem inventa pit loss, compostos disponíveis,
 *   estratégias/desgaste de adversários ou previsões meteorológicas inexistentes.
 * - Consulta factual de ERS nunca resulta automaticamente em autorização ofensiva.
 * - Português de Portugal (PT-PT); usar sempre "carro" (nunca "monolugar").
 */

import type { F1MechanicalSafetyEvaluation } from './mechanicalSafetyEngine';
import {
  evaluatePitLanePresenceGuidance,
  formatPendingStopPenaltyLabelPt,
  type F1RaceControlIntelligenceReport,
} from './raceControlIntelligence';

export interface F1StintTyresFour {
  rl: number;
  rr: number;
  fl: number;
  fr: number;
}

export interface StintSampleInput {
  sessionUID: string;
  nowMs: number;
  currentLap: number;
  lapProgressFrac: number | null; // 0..1
  pitStatus: number; // 0=track, 1=pitting, 2=in pit area
  numPitStops: number;
  weatherStatus: number; // 0..2 dry, 3..5 wet
  safetyCarStatus: number; // 0=none, 1=SC, 2=VSC, 3=formation
  compound: string; // 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET' | ''
  compoundLabelPt: string;
  tyresAgeLaps: number | null;
  tyresWear: F1StintTyresFour | null;
  tyresDamage: F1StintTyresFour | null;
  tyreBlisters: F1StintTyresFour | null;
  tyresSurfaceTempC: F1StintTyresFour | null;
  tyresInnerTempC: F1StintTyresFour | null;
  fuelInTankKg: number | null;
  fuelRemainingLaps: number | null;
  ersBatteryPct: number | null;
  ersDeployMode: number | null;
}

export interface StintAdvisorEvalContext {
  nowMs: number;
  sessionUID: string;
  hasFreshSession: boolean;
  hasFreshLap: boolean;
  hasFreshCarStatus: boolean;
  hasFreshCarDamage: boolean;
  hasFreshCarTelemetry: boolean;
  lapDataInvalidatedByFlashback: boolean;
  carDamageInvalidatedByFlashback: boolean;
  currentLap: number;
  totalLaps: number;
  remainingLaps: number | null;
  isFixedDistanceRace: boolean;
  isLastLap?: boolean;
  pitStatus: number | null;
  pitStatusFresh?: boolean;
  driverStatus?: number | null;
  numPitStops: number | null;
  weatherStatus: number | null;
  trackTempC: number | null;
  compound: string;
  compoundLabelPt: string;
  tyresAgeLaps: number | null;
  tyresWear: F1StintTyresFour | null;
  maxTyreWear: number | null;
  mostWornTyreLabelPt: string;
  tyresDamage: F1StintTyresFour | null;
  tyreBlisters: F1StintTyresFour | null;
  tyresSurfaceTempC: F1StintTyresFour | null;
  tyresInnerTempC: F1StintTyresFour | null;
  fuelInTankKg: number | null;
  fuelRemainingLaps: number | null;
  ersBatteryPct: number | null;
  ersDeployMode: number | null;
  position: number | null;
  virtualPosition: number | null;
  gapToCarAheadSec: number | null;
  gapToCarBehindSec: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  pitStopShouldServePen?: number | null;
  penaltiesSec: number | null;
  hasTerminalEngineFailure?: boolean;
  terminalEngineFailureLabelPt?: string | null;
  mechanical: F1MechanicalSafetyEvaluation;
  raceControl: F1RaceControlIntelligenceReport;
}

export type TyreConditionClassification =
  | 'INSUFFICIENT_DATA'
  | 'NORMAL'
  | 'OVERHEATING'
  | 'ACCELERATED_DEGRADATION'
  | 'STRUCTURAL_DAMAGE'
  | 'PUNCTURE_RISK'
  | 'PIT_EVALUATION_NEEDED'
  | 'URGENT_PIT';

export interface TyreStintAdvice {
  available: boolean;
  classification: TyreConditionClassification;
  compoundLabelPt: string;
  ageLaps: number | null;
  maxWearPct: number | null;
  mostWornWheelPt: string;
  wearSpreadPct: number | null;
  maxTempC: number | null;
  isOverheating: boolean;
  maxStructuralDamagePct: number | null;
  maxBlisterPct: number | null;
  wearPerLapPct: number | null;
  projectedRemainingLapsMin: number | null;
  projectedRemainingLapsMax: number | null;
  projectionConfidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT_DATA';
  sampleCount: number;
  summaryPt: string;
}

export type FuelStatusClassification =
  | 'INSUFFICIENT_DATA'
  | 'COMFORTABLE'
  | 'MARGINAL'
  | 'DEFICIT'
  | 'CRITICAL_DEFICIT';

export interface FuelStintAdvice {
  available: boolean;
  classification: FuelStatusClassification;
  fuelInTankKg: number | null;
  fuelRemainingLaps: number | null;
  observedKgPerLap: number | null;
  needsFuelSaving: boolean;
  neutralizationSavingActive: boolean;
  summaryPt: string;
}

export type ErsAdvisoryKind =
  | 'UNAVAILABLE'
  | 'FAULT'
  | 'FACTUAL_ONLY'
  | 'CONSERVE'
  | 'BALANCED_MANAGEMENT'
  | 'OFFENSIVE_AUTHORIZED'
  | 'DEFENSIVE_AUTHORIZED';

export interface ErsStintAdvice {
  available: boolean;
  kind: ErsAdvisoryKind;
  batteryPct: number | null;
  deployModeLabelPt: string;
  chargeTrendPctDelta: number | null;
  ersFault: boolean;
  offensiveAuthorized: boolean;
  factualReplyPt: string;
  managementReplyPt: string;
}

export type PitDecisionLevel =
  | 'URGENT_BOX'
  | 'RECOMMENDED_BOX'
  | 'POTENTIAL_WINDOW'
  | 'CONTINUE_STINT'
  | 'INSUFFICIENT_DATA';

export interface PitWindowAdvice {
  decision: PitDecisionLevel;
  reasonsPt: string[];
  summaryPt: string;
}

export interface FullStintAdvisoryReport {
  tyres: TyreStintAdvice;
  fuel: FuelStintAdvice;
  ers: ErsStintAdvice;
  pit: PitWindowAdvice;
  overallStrategyReplyPt: string;
}

interface InternalTyreSample {
  lapFloat: number;
  nowMs: number;
  compound: string;
  wear: F1StintTyresFour;
  maxWear: number;
}

interface InternalFuelSample {
  lapFloat: number;
  nowMs: number;
  fuelKg: number;
  safetyCarStatus: number;
}

interface InternalErsSample {
  nowMs: number;
  batteryPct: number;
}

const MAX_STINT_SAMPLES = 40;
const STINT_WEAR_CRITICAL_TARGET_PCT = 70;

interface StintTrackerState {
  sessionUID: string;
  stintId: number;
  lastCompound: string;
  lastNumPitStops: number;
  lastPitStatus: number;
  lastWeatherWet: boolean | null;
  lastMaxWear: number | null;
  tyreSamples: InternalTyreSample[];
  fuelSamples: InternalFuelSample[];
  ersSamples: InternalErsSample[];
}

const tracker: StintTrackerState = {
  sessionUID: '',
  stintId: 1,
  lastCompound: '',
  lastNumPitStops: 0,
  lastPitStatus: 0,
  lastWeatherWet: null,
  lastMaxWear: null,
  tyreSamples: [],
  fuelSamples: [],
  ersSamples: [],
};

function isWetWeather(weatherStatus: number): boolean {
  return weatherStatus >= 3;
}

function getMaxFour(f: F1StintTyresFour): number {
  return Math.max(f.rl, f.rr, f.fl, f.fr);
}

function getMinFour(f: F1StintTyresFour): number {
  return Math.min(f.rl, f.rr, f.fl, f.fr);
}

function getErsDeployModeLabelPt(mode: number | null): string {
  switch (mode) {
    case 0:
      return 'Sem descarga (Nenhum)';
    case 1:
      return 'Médio';
    case 2:
      return 'Hotlap';
    case 3:
      return 'Ultrapassagem';
    default:
      return 'não confirmado';
  }
}

function fmtPt(n: number, decimals = 1): string {
  return n.toFixed(decimals).replace('.', ',');
}

export function resetStintAdvisorForSessionChange(_reason = 'session_reset'): void {
  tracker.sessionUID = '';
  tracker.stintId += 1;
  tracker.lastCompound = '';
  tracker.lastNumPitStops = 0;
  tracker.lastPitStatus = 0;
  tracker.lastWeatherWet = null;
  tracker.lastMaxWear = null;
  tracker.tyreSamples = [];
  tracker.fuelSamples = [];
  tracker.ersSamples = [];
}

export function resetStintAdvisorForFlashback(): void {
  tracker.tyreSamples = [];
  tracker.fuelSamples = [];
  tracker.ersSamples = [];
  tracker.lastMaxWear = null;
}

function resetTyreTrendOnly(): void {
  tracker.stintId += 1;
  tracker.tyreSamples = [];
  tracker.lastMaxWear = null;
}

/**
 * Regista uma amostra confirmada do carro do jogador no histórico limitado do stint.
 * Chamado nos pacotes UDP válidos (sem chamadas de rede, O(1) amortizado).
 */
export function recordStintAdvisorSample(sample: StintSampleInput): void {
  if (!sample.sessionUID) return;
  if (tracker.sessionUID && tracker.sessionUID !== sample.sessionUID) {
    resetStintAdvisorForSessionChange('session_uid_changed');
  }
  tracker.sessionUID = sample.sessionUID;

  const wetNow = isWetWeather(sample.weatherStatus);
  const enteredPit =
    sample.pitStatus > 0 ||
    (tracker.lastPitStatus > 0 && sample.pitStatus === 0) ||
    sample.numPitStops > tracker.lastNumPitStops;
  const compoundChanged =
    Boolean(sample.compound) &&
    Boolean(tracker.lastCompound) &&
    sample.compound !== tracker.lastCompound;
  const weatherRegimeChanged =
    tracker.lastWeatherWet !== null && tracker.lastWeatherWet !== wetNow;

  if (enteredPit || compoundChanged || weatherRegimeChanged) {
    resetTyreTrendOnly();
    if (enteredPit) {
      // Preserva combustível (não há reabastecimento em corrida), mas limpa amostras se houve mudança de regime
      tracker.ersSamples = [];
    }
  }

  tracker.lastPitStatus = sample.pitStatus;
  if (sample.numPitStops >= 0) tracker.lastNumPitStops = sample.numPitStops;
  if (sample.compound) tracker.lastCompound = sample.compound;
  tracker.lastWeatherWet = wetNow;

  const lapFloat =
    sample.currentLap >= 1
      ? sample.currentLap - 1 + Math.max(0, Math.min(0.999, sample.lapProgressFrac ?? 0))
      : 0;

  // Amostra de pneus (apenas em pista, fora das boxes)
  if (sample.pitStatus === 0 && sample.tyresWear && sample.currentLap >= 1) {
    const maxWear = getMaxFour(sample.tyresWear);
    // Queda abrupta de desgaste >= 15% indica troca de pneus concluída
    if (tracker.lastMaxWear !== null && tracker.lastMaxWear - maxWear >= 15) {
      resetTyreTrendOnly();
    }
    tracker.lastMaxWear = maxWear;

    const lastTyre = tracker.tyreSamples[tracker.tyreSamples.length - 1];
    if (
      !lastTyre ||
      lapFloat - lastTyre.lapFloat >= 0.25 ||
      sample.nowMs - lastTyre.nowMs >= 15000
    ) {
      if (!lastTyre || lapFloat >= lastTyre.lapFloat) {
        tracker.tyreSamples.push({
          lapFloat,
          nowMs: sample.nowMs,
          compound: sample.compound,
          wear: { ...sample.tyresWear },
          maxWear,
        });
        if (tracker.tyreSamples.length > MAX_STINT_SAMPLES) {
          tracker.tyreSamples.shift();
        }
      }
    }
  }

  // Amostra de combustível
  if (
    sample.fuelInTankKg !== null &&
    Number.isFinite(sample.fuelInTankKg) &&
    sample.fuelInTankKg >= 0 &&
    sample.currentLap >= 1
  ) {
    const lastFuel = tracker.fuelSamples[tracker.fuelSamples.length - 1];
    if (
      !lastFuel ||
      lapFloat - lastFuel.lapFloat >= 0.35 ||
      sample.nowMs - lastFuel.nowMs >= 20000
    ) {
      if (!lastFuel || lapFloat >= lastFuel.lapFloat) {
        tracker.fuelSamples.push({
          lapFloat,
          nowMs: sample.nowMs,
          fuelKg: sample.fuelInTankKg,
          safetyCarStatus: sample.safetyCarStatus,
        });
        if (tracker.fuelSamples.length > MAX_STINT_SAMPLES) {
          tracker.fuelSamples.shift();
        }
      }
    }
  }

  // Amostra de ERS
  if (
    sample.ersBatteryPct !== null &&
    Number.isFinite(sample.ersBatteryPct)
  ) {
    const lastErs = tracker.ersSamples[tracker.ersSamples.length - 1];
    if (!lastErs || sample.nowMs - lastErs.nowMs >= 5000) {
      tracker.ersSamples.push({
        nowMs: sample.nowMs,
        batteryPct: sample.ersBatteryPct,
      });
      if (tracker.ersSamples.length > MAX_STINT_SAMPLES) {
        tracker.ersSamples.shift();
      }
    }
  }
}

export function getStintAdvisorSampleCounts(): {
  tyreSamples: number;
  fuelSamples: number;
  ersSamples: number;
  stintId: number;
} {
  return {
    tyreSamples: tracker.tyreSamples.length,
    fuelSamples: tracker.fuelSamples.length,
    ersSamples: tracker.ersSamples.length,
    stintId: tracker.stintId,
  };
}

export function evaluateTyreStintAdvice(ctx: StintAdvisorEvalContext): TyreStintAdvice {
  const compoundLabelPt = ctx.compoundLabelPt || 'composto não confirmado';
  if (
    ctx.carDamageInvalidatedByFlashback ||
    !ctx.hasFreshCarDamage ||
    !ctx.tyresWear ||
    ctx.maxTyreWear === null
  ) {
    return {
      available: false,
      classification: 'INSUFFICIENT_DATA',
      compoundLabelPt,
      ageLaps: ctx.hasFreshCarStatus ? ctx.tyresAgeLaps : null,
      maxWearPct: null,
      mostWornWheelPt: '',
      wearSpreadPct: null,
      maxTempC: null,
      isOverheating: false,
      maxStructuralDamagePct: null,
      maxBlisterPct: null,
      wearPerLapPct: null,
      projectedRemainingLapsMin: null,
      projectedRemainingLapsMax: null,
      projectionConfidence: 'INSUFFICIENT_DATA',
      sampleCount: tracker.tyreSamples.length,
      summaryPt: ctx.carDamageInvalidatedByFlashback
        ? 'Ainda estou a aguardar dados atualizados de desgaste de pneus após o Flashback antes de avaliar o stint.'
        : 'Não tenho dados frescos suficientes de desgaste de pneus para avaliar a duração do stint.',
    };
  }

  const maxWearPct = Math.round(ctx.maxTyreWear);
  const minWearPct = Math.round(getMinFour(ctx.tyresWear));
  const wearSpreadPct = Math.max(0, maxWearPct - minWearPct);
  const maxStructuralDamagePct = ctx.tyresDamage
    ? Math.round(getMaxFour(ctx.tyresDamage))
    : 0;
  const maxBlisterPct = ctx.tyreBlisters
    ? Math.round(getMaxFour(ctx.tyreBlisters))
    : 0;

  let maxTempC: number | null = null;
  if (ctx.hasFreshCarTelemetry) {
    const temps: number[] = [];
    if (ctx.tyresSurfaceTempC) temps.push(getMaxFour(ctx.tyresSurfaceTempC));
    if (ctx.tyresInnerTempC) temps.push(getMaxFour(ctx.tyresInnerTempC));
    if (temps.length > 0) {
      maxTempC = Math.round(Math.max(...temps));
    }
  }
  const isOverheating = maxTempC !== null && maxTempC >= 108;

  // Cálculo de taxa de desgaste (requer >= 3 amostras comparáveis ao longo de >= 1.5 voltas)
  const comparableSamples = tracker.tyreSamples.filter(
    (s) => !ctx.compound || !s.compound || s.compound === ctx.compound
  );
  let wearPerLapPct: number | null = null;
  let projectedRemainingLapsMin: number | null = null;
  let projectedRemainingLapsMax: number | null = null;
  let projectionConfidence: TyreStintAdvice['projectionConfidence'] =
    'INSUFFICIENT_DATA';
  let acceleratedDegradation = false;

  if (comparableSamples.length >= 3) {
    const first = comparableSamples[0];
    const last = comparableSamples[comparableSamples.length - 1];
    const lapSpan = last.lapFloat - first.lapFloat;
    const wearDelta = last.maxWear - first.maxWear;

    if (lapSpan >= 1.5 && wearDelta > 0.2) {
      wearPerLapPct = Number((wearDelta / lapSpan).toFixed(2));
      // Deteção de aceleração comparando segunda metade com primeira metade
      if (comparableSamples.length >= 4) {
        const midIdx = Math.floor(comparableSamples.length / 2);
        const mid = comparableSamples[midIdx];
        const span1 = mid.lapFloat - first.lapFloat;
        const span2 = last.lapFloat - mid.lapFloat;
        if (span1 >= 0.7 && span2 >= 0.7) {
          const rate1 = (mid.maxWear - first.maxWear) / span1;
          const rate2 = (last.maxWear - mid.maxWear) / span2;
          if (rate2 >= 5.5 || (rate1 > 0.5 && rate2 / rate1 >= 1.35 && rate2 >= 3.5)) {
            acceleratedDegradation = true;
          }
        }
      }
      if (wearPerLapPct >= 6.0) {
        acceleratedDegradation = true;
      }

      const marginToTarget = Math.max(0, STINT_WEAR_CRITICAL_TARGET_PCT - maxWearPct);
      const rawEst = wearPerLapPct > 0.1 ? marginToTarget / wearPerLapPct : null;
      if (rawEst !== null && Number.isFinite(rawEst)) {
        const clamped = Math.min(80, Math.max(0, rawEst));
        const uncertaintyFactor = lapSpan >= 4 ? 0.15 : 0.25;
        projectedRemainingLapsMin = Math.max(0, Math.floor(clamped * (1 - uncertaintyFactor)));
        projectedRemainingLapsMax = Math.max(
          projectedRemainingLapsMin,
          Math.ceil(clamped * (1 + uncertaintyFactor))
        );
        projectionConfidence =
          lapSpan >= 5 && comparableSamples.length >= 6
            ? 'HIGH'
            : lapSpan >= 2.5
            ? 'MEDIUM'
            : 'LOW';
      }
    }
  }

  // Classificação coerente com o motor de segurança mecânica (INT-04 — MECHANICAL_SAFETY_THRESHOLDS)
  let classification: TyreConditionClassification = 'NORMAL';
  if (
    ctx.mechanical.pitUrgent &&
    (maxWearPct >= 80 || maxStructuralDamagePct >= 50)
  ) {
    classification = 'URGENT_PIT';
  } else if (
    maxWearPct >= 70 ||
    maxStructuralDamagePct >= 90 ||
    maxBlisterPct >= 60
  ) {
    classification = 'PUNCTURE_RISK';
  } else if (maxStructuralDamagePct >= 20) {
    classification = 'STRUCTURAL_DAMAGE';
  } else if (
    maxWearPct >= 50 ||
    (projectedRemainingLapsMax !== null &&
      projectedRemainingLapsMax <= 3 &&
      ctx.remainingLaps !== null &&
      ctx.remainingLaps > projectedRemainingLapsMax)
  ) {
    classification = 'PIT_EVALUATION_NEEDED';
  } else if (acceleratedDegradation) {
    classification = 'ACCELERATED_DEGRADATION';
  } else if (isOverheating) {
    classification = 'OVERHEATING';
  }

  const agePart =
    ctx.hasFreshCarStatus && ctx.tyresAgeLaps !== null
      ? ` com ${ctx.tyresAgeLaps} ${ctx.tyresAgeLaps === 1 ? 'volta' : 'voltas'}`
      : '';
  const wheelPart = ctx.mostWornTyreLabelPt
    ? ` (pneu limitante: ${ctx.mostWornTyreLabelPt})`
    : '';
  const spreadPart =
    wearSpreadPct >= 14
      ? ` Há assimetria de ${wearSpreadPct}% entre o pneu mais gasto e o menos gasto.`
      : '';
  const tempPart = isOverheating
    ? ` Temperatura elevada em ${maxTempC} °C — reduz a deslize em curva para controlar o sobreaquecimento.`
    : '';
  const structPart =
    maxStructuralDamagePct >= 90
      ? ` Atenção: dano estrutural crítico de ${maxStructuralDamagePct}% nos pneus (possível furo), distinto do desgaste normal.`
      : maxStructuralDamagePct >= 50
      ? ` Atenção: dano estrutural crítico de ${maxStructuralDamagePct}% nos pneus, distinto do desgaste normal.`
      : maxStructuralDamagePct >= 20
      ? ` Dano estrutural parcial de ${maxStructuralDamagePct}% nos pneus (distinto do desgaste normal).`
      : '';
  const blisterPart =
    maxBlisterPct >= 30 ? ` Formação de bolhas em ${maxBlisterPct}%.` : '';

  let projPart = '';
  if (
    projectionConfidence !== 'INSUFFICIENT_DATA' &&
    wearPerLapPct !== null &&
    projectedRemainingLapsMin !== null &&
    projectedRemainingLapsMax !== null
  ) {
    const confPt =
      projectionConfidence === 'HIGH'
        ? 'confiança alta'
        : projectionConfidence === 'MEDIUM'
        ? 'confiança média'
        : 'confiança baixa';
    const rangeStr =
      projectedRemainingLapsMin === projectedRemainingLapsMax
        ? `cerca de ${projectedRemainingLapsMin} ${projectedRemainingLapsMin === 1 ? 'volta' : 'voltas'}`
        : `entre ${projectedRemainingLapsMin} e ${projectedRemainingLapsMax} voltas`;
    const raceFinishCondNote =
      ctx.isFixedDistanceRace && ctx.remainingLaps !== null && ctx.remainingLaps > 0
        ? projectedRemainingLapsMax < ctx.remainingLaps
          ? ` Com ${ctx.remainingLaps} ${ctx.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}, a estimativa condicional aponta para necessidade de paragem antes da meta.`
          : projectedRemainingLapsMin < ctx.remainingLaps
          ? ` Com ${ctx.remainingLaps} ${ctx.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}, a margem até ao final é incerta e depende diretamente da gestão de ritmo.`
          : ` Com ${ctx.remainingLaps} ${ctx.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}, a projeção condicional é compatível com o restante da distância, mas sem garantia absoluta caso o ritmo, tráfego ou temperatura mudem.`
        : ' Trata-se de uma estimativa condicional, sem garantia absoluta caso o ritmo ou a pista mudem.';
    projPart = ` Ao ritmo observado (${fmtPt(wearPerLapPct, 1)}% por volta, ${confPt}), a estimativa é de ${rangeStr} até à zona crítica de desgaste (${STINT_WEAR_CRITICAL_TARGET_PCT}%).${raceFinishCondNote}`;
  } else {
    const lapSpanAvailable =
      comparableSamples.length >= 2
        ? comparableSamples[comparableSamples.length - 1].lapFloat -
          comparableSamples[0].lapFloat
        : 0;
    const reasonDetail =
      comparableSamples.length < 3
        ? `apenas ${comparableSamples.length} ${comparableSamples.length === 1 ? 'amostra recolhida' : 'amostras recolhidas'} neste stint`
        : lapSpanAvailable < 1.5
        ? 'menos de 1,5 voltas úteis observadas neste stint'
        : 'variação de desgaste ainda demasiado reduzida para extrapolar';
    projPart = ` Ainda não há dados suficientes neste stint (${reasonDetail}) para estimar quantas voltas restam aos pneus; não posso garantir que cheguem ao fim.`;
  }

  const mechSafetyPriorityNote =
    ctx.mechanical.hasTerminalFault
      ? ' Prioridade de segurança mecânica: existe falha terminal no motor; não forces o carro e encosta em zona segura.'
      : ctx.mechanical.status === 'CRITICAL' &&
        maxStructuralDamagePct < 50 &&
        maxWearPct < 70
      ? ` Prioridade de segurança mecânica: independentemente dos pneus, o carro está em estado mecânico crítico (${ctx.mechanical.primaryReasonPt}).`
      : '';

  const statusActionPt =
    classification === 'URGENT_PIT' || classification === 'PUNCTURE_RISK'
      ? ' Risco elevado de furo ou perda severa de aderência: recomenda-se paragem urgente nas boxes.'
      : classification === 'STRUCTURAL_DAMAGE'
      ? maxStructuralDamagePct >= 50
        ? ' Dano estrutural crítico nos pneus: reduz o ritmo e avalia entrada imediata nas boxes.'
        : ' Dano estrutural parcial nos pneus: evita corretores e monitoriza antes de decidir a paragem.'
      : classification === 'PIT_EVALUATION_NEEDED'
      ? ' Já vale a pena começar a avaliar a janela de paragem nas boxes.'
      : classification === 'ACCELERATED_DEGRADATION'
      ? ' A degradação está a acelerar neste stint; suaviza a tração e travagem para proteger o conjunto.'
      : '';

  const summaryPt = `Pneus ${compoundLabelPt}${agePart}: desgaste máximo em ${maxWearPct}%${wheelPart}.${spreadPart}${structPart}${blisterPart}${tempPart}${projPart}${statusActionPt}${mechSafetyPriorityNote}`;

  return {
    available: true,
    classification,
    compoundLabelPt,
    ageLaps: ctx.hasFreshCarStatus ? ctx.tyresAgeLaps : null,
    maxWearPct,
    mostWornWheelPt: ctx.mostWornTyreLabelPt,
    wearSpreadPct,
    maxTempC,
    isOverheating,
    maxStructuralDamagePct,
    maxBlisterPct,
    wearPerLapPct,
    projectedRemainingLapsMin,
    projectedRemainingLapsMax,
    projectionConfidence,
    sampleCount: comparableSamples.length,
    summaryPt,
  };
}

export function evaluateFuelStintAdvice(ctx: StintAdvisorEvalContext): FuelStintAdvice {
  if (!ctx.hasFreshCarStatus || ctx.fuelInTankKg === null || ctx.fuelRemainingLaps === null) {
    return {
      available: false,
      classification: 'INSUFFICIENT_DATA',
      fuelInTankKg: null,
      fuelRemainingLaps: null,
      observedKgPerLap: null,
      needsFuelSaving: false,
      neutralizationSavingActive: false,
      summaryPt:
        'Não tenho dados frescos suficientes de combustível para confirmar a margem até ao final.',
    };
  }

  let observedKgPerLap: number | null = null;
  const greenFuelSamples = tracker.fuelSamples.filter((s) => s.safetyCarStatus === 0);
  const srcSamples = greenFuelSamples.length >= 2 ? greenFuelSamples : tracker.fuelSamples;
  if (srcSamples.length >= 2) {
    const first = srcSamples[0];
    const last = srcSamples[srcSamples.length - 1];
    const lapSpan = last.lapFloat - first.lapFloat;
    const kgUsed = first.fuelKg - last.fuelKg;
    if (lapSpan >= 1.0 && kgUsed > 0.05) {
      observedKgPerLap = Number((kgUsed / lapSpan).toFixed(2));
    }
  }

  const margin = ctx.fuelRemainingLaps;
  const neutralizationSavingActive = ctx.raceControl.isNeutralized;
  let classification: FuelStatusClassification = 'COMFORTABLE';
  if (margin <= -0.6) {
    classification = 'CRITICAL_DEFICIT';
  } else if (margin < -0.1) {
    classification = 'DEFICIT';
  } else if (margin < 0.45) {
    classification = 'MARGINAL';
  }
  const needsFuelSaving =
    classification === 'DEFICIT' || classification === 'CRITICAL_DEFICIT';

  const kgStr = fmtPt(ctx.fuelInTankKg, 1);
  const marginAbs = fmtPt(Math.abs(margin), 1);
  const ratePart =
    observedKgPerLap !== null
      ? ` Consumo observado de cerca de ${fmtPt(observedKgPerLap, 2)} kg por volta.`
      : '';
  const neutPart = neutralizationSavingActive
    ? ' A neutralização atual ajuda a reduzir o consumo.'
    : '';
  const lapsRemPart =
    ctx.isFixedDistanceRace && ctx.remainingLaps !== null
      ? ` Faltam ${ctx.remainingLaps} ${ctx.remainingLaps === 1 ? 'volta' : 'voltas'}.`
      : '';

  let summaryPt = '';
  if (classification === 'CRITICAL_DEFICIT') {
    summaryPt = `Temos ${kgStr} kg no depósito com défice crítico de ${marginAbs} voltas.${lapsRemPart}${ratePart}${neutPart} É necessário poupar combustível já com Lift and Coast consistente nas travagens.`;
  } else if (classification === 'DEFICIT') {
    summaryPt = `Temos ${kgStr} kg no depósito com margem negativa de ${marginAbs} voltas.${lapsRemPart}${ratePart}${neutPart} Precisamos de poupar combustível levantando o pé antes das travagens para chegar ao fim.`;
  } else if (classification === 'MARGINAL') {
    summaryPt = `Temos ${kgStr} kg no depósito com margem curta (+${marginAbs} voltas).${lapsRemPart}${ratePart}${neutPart} Dá para terminar mantendo o consumo controlado, sem desperdícios desnecessários.`;
  } else {
    summaryPt = `Temos ${kgStr} kg no depósito com margem positiva de +${marginAbs} voltas.${lapsRemPart}${ratePart}${neutPart} A este ritmo temos combustível confortável para terminar.`;
  }

  return {
    available: true,
    classification,
    fuelInTankKg: ctx.fuelInTankKg,
    fuelRemainingLaps: margin,
    observedKgPerLap,
    needsFuelSaving,
    neutralizationSavingActive,
    summaryPt,
  };
}

export function evaluateErsStintAdvice(ctx: StintAdvisorEvalContext): ErsStintAdvice {
  const ersFault = ctx.mechanical.ersUnavailable;
  const deployModeLabelPt = getErsDeployModeLabelPt(ctx.ersDeployMode);

  if (!ctx.hasFreshCarStatus || ctx.ersBatteryPct === null) {
    const unavail =
      'Não tenho dados frescos da bateria ERS neste momento para confirmar a carga disponível.';
    return {
      available: false,
      kind: 'UNAVAILABLE',
      batteryPct: null,
      deployModeLabelPt,
      chargeTrendPctDelta: null,
      ersFault,
      offensiveAuthorized: false,
      factualReplyPt: unavail,
      managementReplyPt: unavail,
    };
  }

  const pct = Math.round(ctx.ersBatteryPct);
  let chargeTrendPctDelta: number | null = null;
  if (tracker.ersSamples.length >= 2) {
    chargeTrendPctDelta = Math.round(
      tracker.ersSamples[tracker.ersSamples.length - 1].batteryPct -
        tracker.ersSamples[0].batteryPct
    );
  }

  // REGRA ABSOLUTA (INT-06 / RE-12):
  // Consulta factual devolve APENAS carga, modo e eventual avaria/restrição factual — NUNCA autorização ofensiva indiscriminada!
  const faultNote = ersFault
    ? ' Atenção: há avaria ou indisponibilidade registada no sistema ERS.'
    : '';
  const factualReplyPt = `Temos ${pct}% de bateria ERS disponível, atualmente em modo ${deployModeLabelPt}.${faultNote}`;

  const offensiveAuthorized = ctx.raceControl.ersOffensiveAuthorized;

  let kind: ErsAdvisoryKind = 'BALANCED_MANAGEMENT';
  let managementReplyPt = '';

  if (ersFault) {
    kind = 'FAULT';
    managementReplyPt = `A bateria marca ${pct}%, mas existe avaria confirmada no sistema ERS. Não contes com potência elétrica para ataque ou defesa e gere o ritmo do carro em segurança.`;
  } else if (!ctx.raceControl.raceControlCombatAuthorized) {
    kind = 'CONSERVE';
    managementReplyPt = `Bateria ERS em ${pct}% (modo ${deployModeLabelPt}). Como a pista não está em bandeira verde confirmada (${ctx.raceControl.labelPt}), conserva a bateria e acumula carga para o relançamento.`;
  } else if (!ctx.raceControl.mechanicalCombatAuthorized) {
    kind = 'CONSERVE';
    managementReplyPt = `Bateria ERS em ${pct}% (modo ${deployModeLabelPt}). Devido ao estado mecânico do carro, evita usar ERS de forma ofensiva e conserva energia.`;
  } else if (pct <= 25) {
    kind = 'CONSERVE';
    managementReplyPt = `Bateria ERS baixa em ${pct}% (modo ${deployModeLabelPt}). Convém poupar energia e recuperar nas travagens para não ficares vulnerável nas retas.`;
  } else if (
    ctx.gapToCarBehindSec !== null &&
    ctx.gapToCarBehindSec > 0.1 &&
    ctx.gapToCarBehindSec <= 1.2 &&
    pct >= 30
  ) {
    kind = 'DEFENSIVE_AUTHORIZED';
    managementReplyPt = `Bateria ERS em ${pct}% (modo ${deployModeLabelPt}) com adversário atrás a ${fmtPt(ctx.gapToCarBehindSec, 1)}s. Pista livre e carro apto: reserva energia para defender nas zonas de reta.`;
  } else if (
    offensiveAuthorized &&
    ctx.gapToCarAheadSec !== null &&
    ctx.gapToCarAheadSec > 0.1 &&
    ctx.gapToCarAheadSec <= 1.5 &&
    pct >= 45
  ) {
    kind = 'OFFENSIVE_AUTHORIZED';
    managementReplyPt = `Bateria ERS em ${pct}% (modo ${deployModeLabelPt}) com carro à frente a ${fmtPt(ctx.gapToCarAheadSec, 1)}s. Bandeira verde e carro mecanicamente apto: tens margem autorizada para aplicar ERS na aproximação.`;
  } else {
    kind = 'BALANCED_MANAGEMENT';
    managementReplyPt = `Bateria ERS em ${pct}% (modo ${deployModeLabelPt}). Mantém uma gestão equilibrada em modo Médio para conservar reserva estratégica.`;
  }

  return {
    available: true,
    kind,
    batteryPct: pct,
    deployModeLabelPt,
    chargeTrendPctDelta,
    ersFault,
    offensiveAuthorized,
    factualReplyPt,
    managementReplyPt,
  };
}

export function evaluatePitWindowAdvice(
  ctx: StintAdvisorEvalContext,
  tyres: TyreStintAdvice
): PitWindowAdvice {
  const raceStateInvalidatedByFlashback =
    ctx.raceControl.unknownReason === 'flashback_invalidation';
  const formatFlashbackScopePt = (opts: {
    lap: boolean;
    race: boolean;
    damage: boolean;
  }): string => {
    const parts: string[] = [];
    if (opts.lap) parts.push('voltas');
    if (opts.race) parts.push('direção de corrida');
    if (opts.damage) parts.push('integridade do carro');
    if (parts.length === 0) return 'telemetria do carro';
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return `${parts[0]} e ${parts[1]}`;
    return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
  };

  // B4/D6: Nunca reutilizar danos pré-Flashback invalidados; identificar apenas domínios efetivamente invalidados
  // e preservar menção factual de penalização obrigatória se LapData já estiver fresco pós-Flashback.
  if (ctx.carDamageInvalidatedByFlashback) {
    const scopePt = formatFlashbackScopePt({
      lap: ctx.lapDataInvalidatedByFlashback,
      race: raceStateInvalidatedByFlashback,
      damage: true,
    });
    const pitFreshPostFb =
      !ctx.lapDataInvalidatedByFlashback && (ctx.pitStatusFresh ?? ctx.hasFreshLap);
    const penLabelPostFb = pitFreshPostFb
      ? formatPendingStopPenaltyLabelPt(
          ctx.unservedDriveThroughPens,
          ctx.unservedStopGoPens,
          ctx.pitStopShouldServePen
        )
      : null;
    if (penLabelPostFb) {
      return {
        decision: 'INSUFFICIENT_DATA',
        reasonsPt: [
          `dados de ${scopePt} invalidados após Flashback`,
          `penalização obrigatória nas boxes pendente (${penLabelPostFb})`,
        ],
        summaryPt: `Atenção: os dados frescos de voltas já indicam ${penLabelPostFb} pendente, mas ainda estou a aguardar dados atualizados de ${scopePt} após o Flashback antes de avaliar completamente a paragem nas boxes.`,
      };
    }
    return {
      decision: 'INSUFFICIENT_DATA',
      reasonsPt: [`dados de ${scopePt} invalidados após Flashback`],
      summaryPt: `A aguardar dados atualizados de ${scopePt} após o Flashback antes de recomendar qualquer paragem nas boxes.`,
    };
  }

  // 0. Falha terminal no motor (nunca reparável nas boxes; prevalece com CarDamage fresco e válido)
  if (
    ctx.hasFreshCarDamage &&
    (ctx.hasTerminalEngineFailure || ctx.mechanical.hasTerminalFault)
  ) {
    const termLabel = ctx.terminalEngineFailureLabelPt || 'falha terminal no motor';
    return {
      decision: 'CONTINUE_STINT',
      reasonsPt: [`falha terminal (${termLabel})`],
      summaryPt: `Falha terminal confirmada (${termLabel}), não reparável nas boxes. Não forces o ritmo; leva o carro em segurança para fora da trajetória e segue as instruções da direção de corrida.`,
    };
  }

  const hasUrgentRepairableRisk =
    ctx.hasFreshCarDamage &&
    (ctx.mechanical.pitUrgent ||
      ctx.mechanical.hasRepairableCriticalIssue ||
      tyres.classification === 'URGENT_PIT' ||
      tyres.classification === 'PUNCTURE_RISK');

  // B4/D6: Se LapData foi invalidado por Flashback mas há dano crítico reparável fresco pós-Flashback,
  // preservar aviso factual crítico identificando apenas os domínios efetivamente em reconciliação.
  if (ctx.lapDataInvalidatedByFlashback) {
    const scopePt = formatFlashbackScopePt({
      lap: true,
      race: raceStateInvalidatedByFlashback,
      damage: false,
    });
    if (hasUrgentRepairableRisk) {
      const critFactors: string[] = [];
      if (ctx.mechanical.repairableIssuesPt.length > 0) {
        critFactors.push(`danos reparáveis (${ctx.mechanical.repairableIssuesPt.join(', ')})`);
      }
      if (tyres.available && tyres.maxWearPct !== null) {
        critFactors.push(`desgaste máximo de pneus em ${tyres.maxWearPct}%`);
      }
      return {
        decision: 'URGENT_BOX',
        reasonsPt: [`dados de ${scopePt} em reconciliação após Flashback`, ...critFactors],
        summaryPt: `Os dados de ${scopePt} ainda estão em reconciliação após o Flashback, mas a telemetria fresca do carro confirma risco crítico (${critFactors.join('; ') || 'integridade crítica'}). Reduz o ritmo e avalia parar nas boxes apenas se for seguro e permitido segundo as indicações oficiais do jogo.`,
      };
    }
    return {
      decision: 'INSUFFICIENT_DATA',
      reasonsPt: [`dados de ${scopePt} invalidados após Flashback`],
      summaryPt: `A aguardar dados atualizados de ${scopePt} após o Flashback antes de recomendar qualquer paragem nas boxes.`,
    };
  }

  // Se estamos sob neutralização ou transição ativa (SC/VSC/VSC_ENDING/SC_RETURNING/RESTART_PENDING), delegar coerência canónica com INT-05
  if (ctx.raceControl.neutralizationPit.applicable) {
    const rec = ctx.raceControl.neutralizationPit.recommendation;
    const mapped: PitDecisionLevel =
      rec === 'URGENT_BOX'
        ? 'URGENT_BOX'
        : rec === 'CONSIDER_BOX'
        ? 'POTENTIAL_WINDOW'
        : rec === 'STAY_OUT'
        ? 'CONTINUE_STINT'
        : 'INSUFFICIENT_DATA';
    return {
      decision: mapped,
      reasonsPt: ctx.raceControl.neutralizationPit.factorsPt,
      summaryPt: ctx.raceControl.neutralizationPit.summaryPt,
    };
  }

  const reasons: string[] = [];
  const pitStatusFresh = ctx.pitStatusFresh ?? ctx.hasFreshLap;
  const hasUnservedStopPen =
    pitStatusFresh &&
    ((ctx.unservedDriveThroughPens ?? 0) > 0 ||
      (ctx.unservedStopGoPens ?? 0) > 0 ||
      ctx.pitStopShouldServePen === 1);
  const pendingStopPenLabelPt = hasUnservedStopPen
    ? formatPendingStopPenaltyLabelPt(
        ctx.unservedDriveThroughPens,
        ctx.unservedStopGoPens,
        ctx.pitStopShouldServePen
      )
    : null;
  if (hasUnservedStopPen && pendingStopPenLabelPt) {
    reasons.push(`penalização obrigatória nas boxes pendente (${pendingStopPenLabelPt})`);
  }
  if (ctx.hasFreshCarDamage && ctx.mechanical.repairableIssuesPt.length > 0) {
    reasons.push(`danos reparáveis (${ctx.mechanical.repairableIssuesPt.join(', ')})`);
  }
  if (ctx.hasFreshCarDamage && ctx.mechanical.nonRepairableIssuesPt.length > 0) {
    reasons.push(
      `danos não reparáveis nas boxes (${ctx.mechanical.nonRepairableIssuesPt.join(', ')})`
    );
  }
  if (tyres.available && tyres.maxWearPct !== null) {
    reasons.push(`desgaste máximo de pneus em ${tyres.maxWearPct}%`);
  }
  const isLastLap = Boolean(
    ctx.isFixedDistanceRace &&
      ctx.hasFreshSession &&
      ctx.hasFreshLap &&
      (ctx.isLastLap === true ||
        (ctx.remainingLaps !== null && ctx.remainingLaps === 0))
  );
  if (isLastLap) {
    reasons.push('última volta da corrida');
  } else if (ctx.isFixedDistanceRace && ctx.remainingLaps !== null) {
    reasons.push(
      `${ctx.remainingLaps} ${ctx.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`
    );
  }

  // Bandeira vermelha: nunca ordenar entrada estratégica; preservar alertas factuais críticos e remeter para direção de corrida
  if (ctx.raceControl.canonicalState === 'RED_FLAG') {
    const criticalNote =
      reasons.length > 0 ? ` Dados confirmados: ${reasons.join('; ')}.` : '';
    return {
      decision: 'CONTINUE_STINT',
      reasonsPt: ['bandeira vermelha', ...reasons],
      summaryPt: `A corrida está suspensa por bandeira vermelha.${criticalNote} Segue as instruções oficiais da direção de corrida.`,
    };
  }

  // Race Control UNKNOWN ou contraditório (inclui Flashback recente na direção de corrida):
  // nunca inventar SC/VSC, retorno a GREEN ou abertura das boxes; preservar risco crítico fresco.
  if (ctx.raceControl.canonicalState === 'UNKNOWN') {
    const unknownReasonPt =
      ctx.raceControl.unknownReason === 'scar_contradiction'
        ? 'contradição ou transição de direção de corrida ainda em reconciliação'
        : ctx.raceControl.unknownReason === 'flashback_invalidation'
        ? 'Flashback recente ainda em reconciliação na direção de corrida'
        : 'dados de direção de corrida desatualizados ou indisponíveis';
    if (hasUrgentRepairableRisk) {
      return {
        decision: 'URGENT_BOX',
        reasonsPt: [unknownReasonPt, ...reasons],
        summaryPt: `O estado da direção de corrida está por confirmar (${unknownReasonPt}), mas os dados atuais do carro confirmam risco crítico (${reasons.join('; ')}). Reduz o ritmo e avalia parar nas boxes apenas se for seguro e permitido segundo as indicações oficiais do jogo.`,
      };
    }
    const nonRepNote =
      ctx.hasFreshCarDamage && ctx.mechanical.nonRepairableIssuesPt.length > 0
        ? ` Nota: parar nas boxes não resolve os danos não reparáveis detetados (${ctx.mechanical.nonRepairableIssuesPt.join(', ')}).`
        : '';
    const factualNote =
      reasons.length > 0 ? ` Dados atuais do carro: ${reasons.join('; ')}.` : '';
    return {
      decision: 'INSUFFICIENT_DATA',
      reasonsPt: [unknownReasonPt, ...reasons],
      summaryPt: `O estado da direção de corrida está temporariamente por confirmar (${unknownReasonPt}), pelo que não devo recomendar uma paragem de oportunidade sem confirmar o regime de pista.${factualNote}${nonRepNote} Mantém prudência e segue as indicações oficiais do jogo.`,
    };
  }

  // Estado operacional da via das boxes (entrada, área das boxes, saída/out-lap, ou obsoleto/desconhecido)
  const pitPresence = evaluatePitLanePresenceGuidance({
    pitStatusFresh,
    pitStatus: ctx.pitStatus,
    driverStatus: ctx.driverStatus ?? null,
    contextSuffixPt: '',
    factorsPt: reasons,
    hasUrgentRepairableRisk,
    hasPendingStopPen: hasUnservedStopPen,
    pendingStopPenLabelPt,
    isNeutralization: false,
  });
  if (pitPresence.handled && pitPresence.recommendation !== null) {
    const mapped: PitDecisionLevel =
      pitPresence.recommendation === 'URGENT_BOX'
        ? 'URGENT_BOX'
        : pitPresence.recommendation === 'STAY_OUT'
        ? 'CONTINUE_STINT'
        : 'INSUFFICIENT_DATA';
    return {
      decision: mapped,
      reasonsPt: pitPresence.factorsPt,
      summaryPt: pitPresence.summaryPt,
    };
  }

  // D2: Nunca tratar CarDamage expirado (dataState === 'STALE') ou indisponível como dados confirmados para CONTINUE_STINT.
  // Preservar penalizações obrigatórias frescas independentes (seguem para URGENT_BOX com ressalva explícita).
  const hasFreshMechanicalData =
    ctx.hasFreshCarDamage &&
    ctx.mechanical.mechanicalDataFresh &&
    ctx.mechanical.dataState !== 'STALE' &&
    ctx.mechanical.dataState !== 'UNAVAILABLE';
  if (!hasFreshMechanicalData && !tyres.available && !hasUnservedStopPen) {
    const isStale = ctx.mechanical.dataState === 'STALE';
    return {
      decision: 'INSUFFICIENT_DATA',
      reasonsPt: [
        isStale
          ? 'dados de desgaste de pneus e danos do carro desatualizados'
          : 'dados de desgaste de pneus e danos do carro indisponíveis',
        ...reasons,
      ],
      summaryPt: isStale
        ? 'Os dados de desgaste de pneus e integridade do carro estão desatualizados. A aguardar telemetria atual para avaliar a janela de boxes.'
        : 'Não tenho dados frescos suficientes de pneus e integridade do carro para avaliar a janela de boxes.',
    };
  }

  // 1. Paragem urgente (penalização obrigatória em pista verde, dano reparável crítico ou risco de pneu)
  if (hasUnservedStopPen || hasUrgentRepairableRisk) {
    const missingDamageCaveat =
      hasUnservedStopPen && (!ctx.hasFreshCarDamage || !tyres.available)
        ? ' Os dados de desgaste de pneus e danos do carro estão indisponíveis ou desatualizados neste momento.'
        : '';
    const baseCause = hasUnservedStopPen
      ? `Existe ${pendingStopPenLabelPt || 'uma penalização obrigatória nas boxes'} pendente`
      : ctx.mechanical.repairableIssuesPt.length > 0
      ? `Danos reparáveis críticos (${ctx.mechanical.repairableIssuesPt.join(', ')})`
      : `Risco elevado de pneus (${tyres.maxWearPct}% de desgaste)`;
    return {
      decision: 'URGENT_BOX',
      reasonsPt: reasons,
      summaryPt: `Paragem urgente a considerar: ${baseCause}.${missingDamageCaveat} Avalia a entrada nas boxes em segurança assim que for permitido no jogo.`,
    };
  }

  // 1b. Danos não reparáveis nas boxes sem desgaste crítico nem dano reparável degradado/crítico
  if (
    ctx.hasFreshCarDamage &&
    ctx.mechanical.nonRepairableIssuesPt.length > 0 &&
    ctx.mechanical.repairableIssuesPt.length === 0 &&
    (!tyres.available || (tyres.maxWearPct ?? 0) < 65)
  ) {
    const minorRepairablePt = ctx.mechanical.minorIssues
      .filter((a) => a.repairableInPit)
      .map((a) => a.detailPt);
    const minorRepNote =
      minorRepairablePt.length > 0
        ? ` Nota: existe também dano reparável ligeiro (${minorRepairablePt.join(', ')}), atualmente sem urgência de paragem.`
        : '';
    return {
      decision: 'CONTINUE_STINT',
      reasonsPt: reasons,
      summaryPt: `Os danos detetados (${ctx.mechanical.nonRepairableIssuesPt.join(', ')}) não são reparáveis nas boxes, pelo que parar agora não resolve esse problema (${reasons.join('; ')}). Gere o carro com prudência em pista.${minorRepNote}`,
    };
  }

  // 1c. Última volta sem urgência crítica — nunca recomendar paragem de mera oportunidade
  if (isLastLap) {
    return {
      decision: 'CONTINUE_STINT',
      reasonsPt: reasons,
      summaryPt: `Estamos na última volta (${reasons.join('; ')}). Sem urgência mecânica reparável, permanece em pista até à meta.`,
    };
  }

  // 2. Paragem recomendada
  if (
    ctx.mechanical.pitRecommended ||
    tyres.classification === 'STRUCTURAL_DAMAGE' ||
    (tyres.available &&
      tyres.maxWearPct !== null &&
      tyres.maxWearPct >= 65 &&
      (!ctx.isFixedDistanceRace || ctx.remainingLaps === null || ctx.remainingLaps >= 2))
  ) {
    return {
      decision: 'RECOMMENDED_BOX',
      reasonsPt: reasons,
      summaryPt: `Paragem recomendada nas próximas voltas (${reasons.join('; ')}). Não tenho o tempo exato perdido nas boxes nem a estratégia dos adversários, pelo que não posso garantir ganho de posição — avalia o tráfego e as indicações do jogo antes de entrar.`,
    };
  }

  // 3. Janela potencial
  if (
    tyres.classification === 'PIT_EVALUATION_NEEDED' ||
    tyres.classification === 'ACCELERATED_DEGRADATION' ||
    (tyres.available &&
      tyres.maxWearPct !== null &&
      tyres.maxWearPct >= 48 &&
      (!ctx.isFixedDistanceRace || ctx.remainingLaps === null || ctx.remainingLaps >= 4))
  ) {
    return {
      decision: 'POTENTIAL_WINDOW',
      reasonsPt: reasons,
      summaryPt: `Estamos perto de uma janela potencial de boxes (${reasons.join('; ')}), mas sem dados de perda de tempo nas boxes nem do desgaste dos adversários não posso garantir ganho de posição. Podes estender mais um pouco se o ritmo estiver estável.`,
    };
  }

  // 4. Continuar stint
  const nonRepNote =
    ctx.mechanical.nonRepairableIssuesPt.length > 0
      ? ` Atenção: existem danos não reparáveis nas boxes (${ctx.mechanical.nonRepairableIssuesPt.join(', ')}), pelo que parar agora não resolve esse problema.`
      : '';
  const posNote =
    ctx.position !== null
      ? ` Em P${ctx.position}${ctx.virtualPosition !== null && ctx.virtualPosition !== ctx.position ? ` (P${ctx.virtualPosition} virtual)` : ''},`
      : '';
  return {
    decision: 'CONTINUE_STINT',
    reasonsPt: reasons,
    summaryPt: `Continua em pista.${posNote} os dados confirmados do carro (${reasons.join('; ') || 'sem alertas'}) não justificam uma paragem agora.${nonRepNote}`,
  };
}

export function evaluateFullStintAdvisory(
  ctx: StintAdvisorEvalContext
): FullStintAdvisoryReport {
  const tyres = evaluateTyreStintAdvice(ctx);
  const fuel = evaluateFuelStintAdvice(ctx);
  const ers = evaluateErsStintAdvice(ctx);
  const pit = evaluatePitWindowAdvice(ctx, tyres);

  const strategyParts: string[] = [];
  if (ctx.raceControl.isNeutralized && pit.decision !== 'URGENT_BOX') {
    strategyParts.push(`${ctx.raceControl.labelPt}: mantém a posição e respeita o ritmo de neutralização.`);
  }
  strategyParts.push(pit.summaryPt);
  if (fuel.available && fuel.needsFuelSaving) {
    strategyParts.push('Em paralelo, aplica gestão de combustível com Lift and Coast.');
  } else if (ers.available && ers.kind === 'CONSERVE' && !ctx.raceControl.isNeutralized) {
    strategyParts.push(`ERS em ${ers.batteryPct}%: conserva energia nas próximas curvas.`);
  }

  return {
    tyres,
    fuel,
    ers,
    pit,
    overallStrategyReplyPt: strategyParts.join(' '),
  };
}

export type StintAdvisorQueryKind =
  | 'tyre_life'
  | 'fuel_saving_or_finish'
  | 'ers_conserve'
  | 'pit_timing'
  | 'best_strategy_now'
  | null;

export function classifyStintAdvisorQueryPt(rawMsg: string): StintAdvisorQueryKind {
  const normMsg = String(rawMsg || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  // RE-25 (F1.6-B HF02 + HF03 P2-03): Cobertura natural PT-PT para previsão de duração/vida útil dos pneus
  if (
    /\b(quantas\s+voltas\s+(?:ainda\s+)?(?:consigo|conseguimos|posso|podemos|da\s+para)\s+(?:fazer|aguentar|dar|continuar|correr|ir)\s+(?:com\s+)?(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?|quantas\s+voltas\s+(?:ainda\s+|mais\s+)?(?:aguentam|duram|fazem|dao|restam\s+aos)\s+(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?|quantas\s+voltas\s+(?:ainda\s+)?aguentam|quanto\s+(?:tempo\s+|mais\s+)?(?:aguentam|duram)\s+(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?|ate\s+quando\s+(?:aguentam|duram|dao)\s+(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?|(?:duracao|autonomia|vida\s+util|previsao|estimativa)\s+d[eo]s?\s+pneus|(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?\s+(?:ainda\s+)?(?:aguentam|chegam|dao|duram)\s+(?:ate\s+(?:ao\s+fim|ao\s+final|a\s+meta)|para\s+(?:terminar|acabar|chegar\s+(?:ao\s+fim|a\s+meta)|fazer\s+o\s+resto\s+da\s+corrida|ir\s+ate\s+(?:ao\s+fim|a\s+meta)))|(?:consigo|conseguimos|posso|podemos|da\s+para)\s+(?:ir|chegar|aguentar|terminar|acabar)\s+(?:a\s+corrida|a\s+prova|ate\s+(?:ao\s+fim|ao\s+final|a\s+meta)(?:\s+da\s+corrida)?)\s+com\s+(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?|(?:preciso|precisamos|tenho|temos|vou\s+ter|vamos\s+ter)\s+de\s+(?:trocar|mudar)\s+(?:de\s+)?pneus\s+(?:antes\s+d[eo]\s+(?:fim|final|meta)|ate\s+(?:ao\s+fim|ao\s+final|a\s+meta)|ainda\s+nesta\s+corrida)|sera\s+que\s+(?:os\s+|est[ae]s?\s+|meus\s+|nossos\s+)?pneus(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|slicks?|atuais?))?\s+(?:ainda\s+)?(?:aguentam|chegam|duram|dao))\b/.test(
      normMsg
    )
  ) {
    return 'tyre_life';
  }
  if (
    !/\bpneus?\b/.test(normMsg) &&
    /\b(temos\s+combustivel\s+para\s+(?:terminar|acabar|chegar|o\s+fim)|precisamos\s+de\s+poupar\s+combustivel|estamos\s+a\s+gastar\s+(?:demasiado|muito)(?:\s+combustivel)?|quantas\s+voltas\s+(?:consigo|conseguimos)\s+fazer(?:\s+(?:de|com\s+este)\s+combustivel)?|devo\s+poupar\s+combustivel)\b/.test(
      normMsg
    )
  ) {
    return 'fuel_saving_or_finish';
  }
  if (
    /\b((?:devemos|devo|precisamos\s+de|convem)\s+poupar\s+(?:ers|bateria|energia)|como\s+gerir\s+o\s+ers)\b/.test(
      normMsg
    )
  ) {
    return 'ers_conserve';
  }
  if (
    /\b(quando\s+(?:devo|devemos|vamos)\s+(?:entrar\s+n[ao]s?\s+box(?:es)?|parar)|devemos\s+parar\s+agora)\b/.test(
      normMsg
    )
  ) {
    return 'pit_timing';
  }
  if (
    /\b(qual\s+(?:e\s+)?a\s+melhor\s+estrategia(?:\s+(?:neste\s+momento|agora))?|que\s+estrategia\s+(?:devemos|devo)\s+seguir|qual\s+(?:e\s+)?o\s+plano\s+de\s+corrida)\b/.test(
      normMsg
    )
  ) {
    return 'best_strategy_now';
  }
  return null;
}
