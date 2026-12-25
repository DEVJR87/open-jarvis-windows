/**
 * J.A.R.V.I.S. — STARK OS | F1.6-A — INT-04: MECHANICAL SAFETY ENGINE
 *
 * Motor determinístico especializado de segurança mecânica e integridade estrutural do carro.
 * Opera como segunda dimensão independente e complementar ao Race Control:
 *   - Race Control responde: "A pista e o regulamento permitem atacar?"
 *   - Segurança Mecânica responde: "O carro está mecanicamente apto e seguro para atacar?"
 *
 * Princípios arquiteturais obrigatórios:
 * - Módulo puro, síncrono, determinístico e sem efeitos colaterais (zero I/O, zero timers,
 *   zero polling, zero chamadas LLM, zero alterações ao parser UDP).
 * - Usa exclusivamente campos reais já extraídos pelo motor de telemetria UDP (Packet 10 CarDamage,
 *   Packet 6 CarTelemetry, Packet 7 CarStatus, estado de colisão e invalidação pós-Flashback).
 * - Nunca inventa percentagens, probabilidades de DNF, campos inexistentes ou reparações nas boxes
 *   para componentes estruturalmente não reparáveis.
 * - Vocabulário PT-PT de rádio de corrida: utiliza sempre "carro" (nunca "monolugar").
 */

import type {
  F1LiveTelemetryState,
  F1RaceControlState,
  F1TyresFour,
} from './f1TelemetryEngine';

export type F1MechanicalStatus = 'NORMAL' | 'DEGRADED' | 'CRITICAL' | 'UNKNOWN';

export type F1MechanicalDataState =
  | 'COMPLETE_FRESH'
  | 'PARTIAL_FRESH'
  | 'UNAVAILABLE'
  | 'STALE'
  | 'POST_FLASHBACK_PENDING'
  | 'POST_COLLISION_PENDING';

export type F1MechanicalRecommendedAction =
  | 'CONTINUE_NORMAL'
  | 'CAUTION_MANAGE'
  | 'REDUCE_PACE'
  | 'EVALUATE_PIT'
  | 'BOX_NOW'
  | 'STOP_OR_ABORT_SAFELY'
  | 'AWAIT_TELEMETRY';

export type F1MechanicalComponentKey =
  | 'engineBlown'
  | 'engineSeized'
  | 'frontLeftWing'
  | 'frontRightWing'
  | 'rearWing'
  | 'floor'
  | 'diffuser'
  | 'sidepod'
  | 'tyresDamage'
  | 'tyreBlisters'
  | 'tyresWear'
  | 'brakesDamage'
  | 'engineDamage'
  | 'gearBoxDamage'
  | 'powerUnitWear'
  | 'engineTempC'
  | 'drsFault'
  | 'ersFault';

export interface F1MechanicalComponentAssessment {
  key: F1MechanicalComponentKey;
  labelPt: string;
  value: number | boolean | null;
  unit: '%' | '°C' | 'flag';
  severity: 'NORMAL' | 'MINOR' | 'DEGRADED' | 'CRITICAL' | 'UNKNOWN';
  repairableInPit: boolean;
  blocksGeneralOffense: boolean;
  blocksDrsOffense: boolean;
  blocksErsOffense: boolean;
  isTerminal: boolean;
  wheelLabelPt?: string;
  detailPt: string;
}

/**
 * Limiares internos conservadores da engenharia do J.A.R.V.I.S. (INT-04).
 * NOTA EXPLÍCITA: Não são limites oficiais da EA / Codemasters; são políticas determinísticas
 * conservadoras de segurança mecânica diferenciadas por componente e reparabilidade nas boxes.
 */
export const MECHANICAL_SAFETY_THRESHOLDS = {
  /** Asa dianteira (reparável nas boxes): danos ligeiros (<15%) não bloqueiam ataque; >=25% críticos; >=55% box urgente. */
  frontWing: {
    minorInfoMinPct: 5,
    degradedMinPct: 15,
    criticalMinPct: 25,
    urgentBoxMinPct: 55,
  },
  /** Asa traseira (NÃO reparável): instabilidade severa em travagem e alta velocidade a partir de 25%. */
  rearWing: {
    minorInfoMinPct: 5,
    degradedMinPct: 15,
    criticalMinPct: 25,
  },
  /** Fundo plano e difusor (NÃO reparáveis): perda relevante de carga aerodinâmica a partir de 25%. */
  floorAndDiffuser: {
    minorInfoMinPct: 5,
    degradedMinPct: 15,
    criticalMinPct: 25,
  },
  /** Flancos laterais / sidepods (NÃO reparáveis): impacto primário em arrasto e refrigeração; limiar crítico diferenciado (>=35%). */
  sidepod: {
    minorInfoMinPct: 5,
    degradedMinPct: 15,
    criticalMinPct: 35,
  },
  /** Dano estrutural nos pneus (distinto do desgaste normal; reparável com troca de pneus nas boxes). */
  tyreStructuralDamage: {
    minorInfoMinPct: 10,
    degradedMinPct: 20,
    criticalMinPct: 50,
    possiblePunctureMinPct: 90,
  },
  /** Bolhas nos pneus / blisters (reparável com troca de pneus nas boxes). */
  tyreBlisters: {
    degradedMinPct: 30,
    criticalMinPct: 60,
  },
  /** Desgaste normal de pneus (NÃO é dano estrutural; <50% normal; 50-69% atenção; >=70% crítico para ataque; >=80% box urgente). */
  tyreWear: {
    degradedMinPct: 50,
    criticalMinPct: 70,
    urgentBoxMinPct: 80,
  },
  /** Dano estrutural nos travões (NÃO reparável nas boxes; risco direto de segurança em travagem >=50%). */
  brakesDamage: {
    minorInfoMinPct: 10,
    degradedMinPct: 20,
    criticalMinPct: 50,
  },
  /** Dano/degradação acumulada de motor e caixa de velocidades (NÃO reparáveis; >=25% atenção sem falsos positivos de carreira, >=50% crítico). */
  powertrainDamage: {
    degradedMinPct: 25,
    criticalMinPct: 50,
  },
  /** Desgaste interno de subcomponentes da unidade de potência (ICE, MGU-H, MGU-K, TC, ES, CE — NÃO reparáveis). */
  powerUnitSubWear: {
    degradedMinPct: 75,
    criticalMinPct: 90,
  },
  /** Temperatura do motor (Packet 6 CarTelemetry fresco — NÃO reparável nas boxes). */
  engineTempC: {
    degradedMinC: 115,
    criticalMinC: 125,
  },
  /** Escalonamento conservador quando 3 ou mais subsistemas distintos de manobrabilidade/estrutura estão simultaneamente degradados. */
  multiDegradedEscalationCount: 3,
} as const;

export interface F1MechanicalSafetyInput {
  hasCarDamagePacket: boolean;
  carDamageFresh: boolean;
  carDamageInvalidatedByFlashback: boolean;
  carDamageFullLayoutAvailable: boolean;
  pendingCollisionInspection: boolean;
  collisionTimedOutUnresolved: boolean;
  pitStatus: number;

  // Campos sempre presentes quando Packet 10 é recebido (layout completo 46B ou fallback parcial)
  tyresWear: F1TyresFour | null;
  frontLeftWingDamage: number | null;
  frontRightWingDamage: number | null;
  rearWingDamage: number | null;
  floorDamage: number | null;

  // Campos presentes no layout completo de 46 bytes do Packet 10 (nulos em pacote parcial/truncado)
  tyresDamage: F1TyresFour | null;
  brakesDamage: F1TyresFour | null;
  tyreBlisters: F1TyresFour | null;
  diffuserDamage: number | null;
  sidepodDamage: number | null;
  drsFault: number | null;
  ersFault: number | null;
  gearBoxDamage: number | null;
  engineDamage: number | null;
  engineMGUHWear: number | null;
  engineESWear: number | null;
  engineCEWear: number | null;
  engineICEWear: number | null;
  engineMGUKWear: number | null;
  engineTCWear: number | null;
  engineBlown: number | null;
  engineSeized: number | null;

  // Campos complementares de Packet 6 (CarTelemetry) quando frescos
  hasFreshCarTelemetry: boolean;
  engineTempC: number | null;
}

export interface F1MechanicalSafetyEvaluation {
  status: F1MechanicalStatus;
  dataState: F1MechanicalDataState;
  mechanicalDataAvailable: boolean;
  mechanicalDataFresh: boolean;
  mechanicalDataPartial: boolean;
  mechanicalCombatAuthorized: boolean;
  drsUnavailable: boolean;
  ersUnavailable: boolean;
  hasTerminalFault: boolean;
  pitRecommended: boolean;
  pitUrgent: boolean;
  hasRepairableCriticalIssue: boolean;
  hasNonRepairableCriticalIssue: boolean;
  recommendedAction: F1MechanicalRecommendedAction;
  primaryReasonCode: string;
  primaryReasonPt: string;
  assessments: F1MechanicalComponentAssessment[];
  criticalIssues: F1MechanicalComponentAssessment[];
  degradedIssues: F1MechanicalComponentAssessment[];
  minorIssues: F1MechanicalComponentAssessment[];
  unknownComponentsPt: string[];
  repairableIssuesPt: string[];
  nonRepairableIssuesPt: string[];
  maxFrontWingDamage: number | null;
  maxTyreWear: number | null;
  mostWornTyreLabelPt: string;
  maxTyreStructuralDamage: number | null;
  maxBrakeDamage: number | null;
}

export interface F1EffectiveCombatAuthorization {
  raceControlState: F1RaceControlState;
  raceControlAuthorized: boolean;
  mechanicalStatus: F1MechanicalStatus;
  mechanicalAuthorized: boolean;
  effectiveCombatAuthorized: boolean;
  drsOffensiveAuthorized: boolean;
  ersOffensiveAuthorized: boolean;
  blockSource: 'none' | 'race_control' | 'mechanical' | 'both';
  mechanicalEvaluation: F1MechanicalSafetyEvaluation;
}

interface WheelMaxResult {
  pct: number;
  labelPt: string;
}

function clampPct(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return Math.round(value);
}

function clampFlag(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value === 1 ? 1 : value === 0 ? 0 : null;
}

function resolveWheelMax(four: F1TyresFour | null): WheelMaxResult | null {
  if (!four) return null;
  const entries = [
    { pct: clampPct(four.fl), labelPt: 'dianteiro esquerdo' },
    { pct: clampPct(four.fr), labelPt: 'dianteiro direito' },
    { pct: clampPct(four.rl), labelPt: 'traseiro esquerdo' },
    { pct: clampPct(four.rr), labelPt: 'traseiro direito' },
  ].filter((e): e is { pct: number; labelPt: string } => e.pct !== null);
  if (entries.length === 0) return null;
  entries.sort((a, b) => b.pct - a.pct);
  return { pct: entries[0].pct, labelPt: entries[0].labelPt };
}

/**
 * Constrói o contrato puro `F1MechanicalSafetyInput` a partir do estado ao vivo de telemetria
 * e da avaliação de frescura das categorias UDP, sem efeitos colaterais.
 */
export function buildMechanicalSafetyInputFromTelemetryState(
  state: F1LiveTelemetryState,
  freshness: {
    carDamageFresh: boolean;
    carTelemetryFresh: boolean;
  }
): F1MechanicalSafetyInput {
  const fullLayout = Boolean(state.carDamageFullLayoutAvailable);
  const collisionTimedOutUnresolved = Boolean(
    state.lastResolvedCollisionInspection?.inspectionState === 'TIMED_OUT' &&
      (!state.hasCarDamagePacket ||
        state.lastCarDamagePacketAtMs <
          state.lastResolvedCollisionInspection.collisionAtMs)
  );

  return {
    hasCarDamagePacket: state.hasCarDamagePacket,
    carDamageFresh: freshness.carDamageFresh,
    carDamageInvalidatedByFlashback: Boolean(
      state.carDamageInvalidatedByFlashback
    ),
    carDamageFullLayoutAvailable: fullLayout,
    pendingCollisionInspection: Boolean(state.pendingCollisionInspection),
    collisionTimedOutUnresolved,
    pitStatus: state.pitStatus,

    tyresWear: state.hasCarDamagePacket ? state.tyresWear : null,
    frontLeftWingDamage: state.hasCarDamagePacket
      ? state.frontLeftWingDamage
      : null,
    frontRightWingDamage: state.hasCarDamagePacket
      ? state.frontRightWingDamage
      : null,
    rearWingDamage: state.hasCarDamagePacket ? state.rearWingDamage : null,
    floorDamage: state.hasCarDamagePacket ? state.floorDamage : null,

    tyresDamage:
      state.hasCarDamagePacket && fullLayout ? state.tyresDamage : null,
    brakesDamage:
      state.hasCarDamagePacket && fullLayout ? state.brakesDamage : null,
    tyreBlisters:
      state.hasCarDamagePacket && fullLayout ? state.tyreBlisters : null,
    diffuserDamage:
      state.hasCarDamagePacket && fullLayout ? state.diffuserDamage : null,
    sidepodDamage:
      state.hasCarDamagePacket && fullLayout ? state.sidepodDamage : null,
    drsFault: state.hasCarDamagePacket && fullLayout ? state.drsFault : null,
    ersFault: state.hasCarDamagePacket && fullLayout ? state.ersFault : null,
    gearBoxDamage:
      state.hasCarDamagePacket && fullLayout ? state.gearBoxDamage : null,
    engineDamage:
      state.hasCarDamagePacket && fullLayout ? state.engineDamage : null,
    engineMGUHWear:
      state.hasCarDamagePacket && fullLayout ? state.engineMGUHWear : null,
    engineESWear:
      state.hasCarDamagePacket && fullLayout ? state.engineESWear : null,
    engineCEWear:
      state.hasCarDamagePacket && fullLayout ? state.engineCEWear : null,
    engineICEWear:
      state.hasCarDamagePacket && fullLayout ? state.engineICEWear : null,
    engineMGUKWear:
      state.hasCarDamagePacket && fullLayout ? state.engineMGUKWear : null,
    engineTCWear:
      state.hasCarDamagePacket && fullLayout ? state.engineTCWear : null,
    engineBlown:
      state.hasCarDamagePacket && fullLayout ? state.engineBlown : null,
    engineSeized:
      state.hasCarDamagePacket && fullLayout ? state.engineSeized : null,

    hasFreshCarTelemetry: freshness.carTelemetryFresh,
    engineTempC:
      freshness.carTelemetryFresh &&
      typeof state.engineTempC === 'number' &&
      Number.isFinite(state.engineTempC) &&
      state.engineTempC > 0
        ? state.engineTempC
        : null,
  };
}

/**
 * Avalia deterministicamente o estado de segurança mecânica do carro.
 *
 * Regras principais:
 * - Pós-Flashback, colisão pendente, ausência de Packet 10 ou dados expirados => `UNKNOWN`
 *   e `mechanicalCombatAuthorized = false` (fail-closed, sem afirmar carro limpo).
 * - Dados parciais: avalia todos os campos conhecidos; se existir dano crítico conhecido
 *   retorna `CRITICAL` + indicação explícita de dados parciais; se não houver crítico conhecido
 *   mas faltarem subsistemas essenciais, retorna `UNKNOWN` (sem confirmar carro totalmente apto).
 * - Danos ligeiros (<15% asa dianteira) ou desgaste normal de pneus (<50%) => `NORMAL`,
 *   sem bloquear indevidamente o ritmo competitivo.
 * - Avarias eletrónicas (`drsFault`, `ersFault`) bloqueiam especificamente recomendações
 *   ofensivas dependentes do subsistema afetado e classificam o carro como pelo menos `DEGRADED`.
 */
export function evaluateMechanicalSafety(
  input: F1MechanicalSafetyInput
): F1MechanicalSafetyEvaluation {
  const buildUnknownResult = (
    dataState: F1MechanicalDataState,
    primaryReasonCode: string,
    primaryReasonPt: string
  ): F1MechanicalSafetyEvaluation => ({
    status: 'UNKNOWN',
    dataState,
    mechanicalDataAvailable:
      dataState !== 'UNAVAILABLE' &&
      dataState !== 'POST_FLASHBACK_PENDING' &&
      dataState !== 'POST_COLLISION_PENDING',
    mechanicalDataFresh: false,
    mechanicalDataPartial: false,
    mechanicalCombatAuthorized: false,
    drsUnavailable: false,
    ersUnavailable: false,
    hasTerminalFault: false,
    pitRecommended: false,
    pitUrgent: false,
    hasRepairableCriticalIssue: false,
    hasNonRepairableCriticalIssue: false,
    recommendedAction: 'AWAIT_TELEMETRY',
    primaryReasonCode,
    primaryReasonPt,
    assessments: [],
    criticalIssues: [],
    degradedIssues: [],
    minorIssues: [],
    unknownComponentsPt: ['integridade geral do carro'],
    repairableIssuesPt: [],
    nonRepairableIssuesPt: [],
    maxFrontWingDamage: null,
    maxTyreWear: null,
    mostWornTyreLabelPt: '',
    maxTyreStructuralDamage: null,
    maxBrakeDamage: null,
  });

  if (input.carDamageInvalidatedByFlashback) {
    return buildUnknownResult(
      'POST_FLASHBACK_PENDING',
      'post_flashback_damage_pending',
      'Dados de integridade do carro invalidados após o Flashback; a aguardar novo pacote de danos.'
    );
  }

  if (input.pendingCollisionInspection) {
    return buildUnknownResult(
      'POST_COLLISION_PENDING',
      'post_collision_inspection_pending',
      'Contacto confirmado; a aguardar atualização de danos do carro antes de autorizar ataque.'
    );
  }

  if (input.collisionTimedOutUnresolved) {
    return buildUnknownResult(
      'POST_COLLISION_PENDING',
      'post_collision_damage_unconfirmed',
      'Após o contacto, a telemetria de danos do carro não foi atualizada; não é seguro confirmar o carro intacto.'
    );
  }

  if (!input.hasCarDamagePacket) {
    return buildUnknownResult(
      'UNAVAILABLE',
      'car_damage_packet_unavailable',
      'Ainda não foram recebidos dados de danos e integridade do carro.'
    );
  }

  if (!input.carDamageFresh) {
    return buildUnknownResult(
      'STALE',
      'car_damage_packet_stale',
      'Os dados de integridade e danos do carro estão desatualizados.'
    );
  }

  const T = MECHANICAL_SAFETY_THRESHOLDS;
  const assessments: F1MechanicalComponentAssessment[] = [];
  const unknownComponentsPt: string[] = [];

  const flWing = clampPct(input.frontLeftWingDamage);
  const frWing = clampPct(input.frontRightWingDamage);
  const rWing = clampPct(input.rearWingDamage);
  const floorDmg = clampPct(input.floorDamage);
  const diffuserDmg = clampPct(input.diffuserDamage);
  const sidepodDmg = clampPct(input.sidepodDamage);
  const engineDmg = clampPct(input.engineDamage);
  const gearboxDmg = clampPct(input.gearBoxDamage);
  const drsF = clampFlag(input.drsFault);
  const ersF = clampFlag(input.ersFault);
  const engBlown = clampFlag(input.engineBlown);
  const engSeized = clampFlag(input.engineSeized);

  const tyreWearMax = resolveWheelMax(input.tyresWear);
  const tyreDmgMax = resolveWheelMax(input.tyresDamage);
  const brakeDmgMax = resolveWheelMax(input.brakesDamage);
  const blisterMax = resolveWheelMax(input.tyreBlisters);

  const puWearEntries = [
    { label: 'ICE', val: clampPct(input.engineICEWear) },
    { label: 'MGU-H', val: clampPct(input.engineMGUHWear) },
    { label: 'MGU-K', val: clampPct(input.engineMGUKWear) },
    { label: 'turbo', val: clampPct(input.engineTCWear) },
    { label: 'armazenamento de energia', val: clampPct(input.engineESWear) },
    { label: 'eletrónica de controlo', val: clampPct(input.engineCEWear) },
  ];
  const validPuWear = puWearEntries.filter(
    (e): e is { label: string; val: number } => e.val !== null
  );

  // 1. Falhas terminais (motor partido / gripado)
  if (engBlown === null && engSeized === null) {
    unknownComponentsPt.push('estado terminal do motor');
  } else {
    if (engBlown === null) {
      unknownComponentsPt.push('estado terminal do motor (motor partido)');
    } else if (engBlown === 1) {
      assessments.push({
        key: 'engineBlown',
        labelPt: 'motor partido',
        value: true,
        unit: 'flag',
        severity: 'CRITICAL',
        repairableInPit: false,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: true,
        detailPt: 'falha terminal no motor (partido)',
      });
    }

    if (engSeized === null) {
      unknownComponentsPt.push('estado terminal do motor (motor gripado)');
    } else if (engSeized === 1) {
      assessments.push({
        key: 'engineSeized',
        labelPt: 'motor gripado',
        value: true,
        unit: 'flag',
        severity: 'CRITICAL',
        repairableInPit: false,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: true,
        detailPt: 'falha terminal no motor (gripado)',
      });
    }
  }

  // 2. Asa dianteira (esquerda e direita — reparável nas boxes)
  const evaluateFrontWingSide = (
    key: 'frontLeftWing' | 'frontRightWing',
    labelPt: string,
    val: number | null
  ): void => {
    if (val === null) {
      unknownComponentsPt.push(labelPt);
      return;
    }
    if (val >= T.frontWing.criticalMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'CRITICAL',
        repairableInPit: true,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: false,
        detailPt: `${labelPt} com ${val}% de dano`,
      });
    } else if (val >= T.frontWing.degradedMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'DEGRADED',
        repairableInPit: true,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `${labelPt} com ${val}% de dano`,
      });
    } else if (val >= T.frontWing.minorInfoMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'MINOR',
        repairableInPit: true,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `toque ligeiro na ${labelPt} (${val}%)`,
      });
    }
  };
  evaluateFrontWingSide('frontLeftWing', 'asa dianteira esquerda', flWing);
  evaluateFrontWingSide('frontRightWing', 'asa dianteira direita', frWing);

  // 3. Asa traseira (NÃO reparável nas boxes)
  if (rWing === null) {
    unknownComponentsPt.push('asa traseira');
  } else if (rWing >= T.rearWing.criticalMinPct) {
    assessments.push({
      key: 'rearWing',
      labelPt: 'asa traseira',
      value: rWing,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: false,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      detailPt: `asa traseira com ${rWing}% de dano`,
    });
  } else if (rWing >= T.rearWing.degradedMinPct) {
    assessments.push({
      key: 'rearWing',
      labelPt: 'asa traseira',
      value: rWing,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `asa traseira com ${rWing}% de dano`,
    });
  } else if (rWing >= T.rearWing.minorInfoMinPct) {
    assessments.push({
      key: 'rearWing',
      labelPt: 'asa traseira',
      value: rWing,
      unit: '%',
      severity: 'MINOR',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `dano ligeiro na asa traseira (${rWing}%)`,
    });
  }

  // 4. Fundo plano e difusor (NÃO reparáveis nas boxes)
  const evaluateAeroUnderbody = (
    key: 'floor' | 'diffuser',
    labelPt: string,
    val: number | null
  ): void => {
    if (val === null) {
      unknownComponentsPt.push(labelPt);
      return;
    }
    if (val >= T.floorAndDiffuser.criticalMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'CRITICAL',
        repairableInPit: false,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: false,
        detailPt: `${labelPt} com ${val}% de dano`,
      });
    } else if (val >= T.floorAndDiffuser.degradedMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'DEGRADED',
        repairableInPit: false,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `${labelPt} com ${val}% de dano`,
      });
    } else if (val >= T.floorAndDiffuser.minorInfoMinPct) {
      assessments.push({
        key,
        labelPt,
        value: val,
        unit: '%',
        severity: 'MINOR',
        repairableInPit: false,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `dano ligeiro no ${labelPt} (${val}%)`,
      });
    }
  };
  evaluateAeroUnderbody('floor', 'fundo plano', floorDmg);
  evaluateAeroUnderbody('diffuser', 'difusor', diffuserDmg);

  // 5. Flancos laterais / sidepods (NÃO reparáveis; limiar crítico diferenciado >=35%)
  if (sidepodDmg === null) {
    unknownComponentsPt.push('flancos laterais');
  } else if (sidepodDmg >= T.sidepod.criticalMinPct) {
    assessments.push({
      key: 'sidepod',
      labelPt: 'flancos laterais',
      value: sidepodDmg,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: false,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      detailPt: `flancos laterais com ${sidepodDmg}% de dano`,
    });
  } else if (sidepodDmg >= T.sidepod.degradedMinPct) {
    assessments.push({
      key: 'sidepod',
      labelPt: 'flancos laterais',
      value: sidepodDmg,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `flancos laterais com ${sidepodDmg}% de dano`,
    });
  } else if (sidepodDmg >= T.sidepod.minorInfoMinPct) {
    assessments.push({
      key: 'sidepod',
      labelPt: 'flancos laterais',
      value: sidepodDmg,
      unit: '%',
      severity: 'MINOR',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `dano ligeiro nos flancos laterais (${sidepodDmg}%)`,
    });
  }

  // 6. Dano estrutural nos pneus (reparável com troca nas boxes — distinto de desgaste)
  if (tyreDmgMax === null) {
    unknownComponentsPt.push('dano estrutural nos pneus');
  } else if (tyreDmgMax.pct >= T.tyreStructuralDamage.criticalMinPct) {
    assessments.push({
      key: 'tyresDamage',
      labelPt: `pneu ${tyreDmgMax.labelPt}`,
      value: tyreDmgMax.pct,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: true,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      wheelLabelPt: tyreDmgMax.labelPt,
      detailPt:
        tyreDmgMax.pct >= T.tyreStructuralDamage.possiblePunctureMinPct
          ? `dano estrutural crítico de ${tyreDmgMax.pct}% no pneu ${tyreDmgMax.labelPt} (possível furo)`
          : `dano estrutural crítico de ${tyreDmgMax.pct}% no pneu ${tyreDmgMax.labelPt}`,
    });
  } else if (tyreDmgMax.pct >= T.tyreStructuralDamage.degradedMinPct) {
    assessments.push({
      key: 'tyresDamage',
      labelPt: `pneu ${tyreDmgMax.labelPt}`,
      value: tyreDmgMax.pct,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: true,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      wheelLabelPt: tyreDmgMax.labelPt,
      detailPt: `dano estrutural parcial de ${tyreDmgMax.pct}% no pneu ${tyreDmgMax.labelPt}`,
    });
  } else if (tyreDmgMax.pct >= T.tyreStructuralDamage.minorInfoMinPct) {
    assessments.push({
      key: 'tyresDamage',
      labelPt: `pneu ${tyreDmgMax.labelPt}`,
      value: tyreDmgMax.pct,
      unit: '%',
      severity: 'MINOR',
      repairableInPit: true,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      wheelLabelPt: tyreDmgMax.labelPt,
      detailPt: `marca estrutural ligeira de ${tyreDmgMax.pct}% no pneu ${tyreDmgMax.labelPt}`,
    });
  }

  // 7. Bolhas nos pneus (blisters — reparável com troca nas boxes)
  if (blisterMax !== null) {
    if (blisterMax.pct >= T.tyreBlisters.criticalMinPct) {
      assessments.push({
        key: 'tyreBlisters',
        labelPt: `bolhas no pneu ${blisterMax.labelPt}`,
        value: blisterMax.pct,
        unit: '%',
        severity: 'CRITICAL',
        repairableInPit: true,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: false,
        wheelLabelPt: blisterMax.labelPt,
        detailPt: `bolhas severas (${blisterMax.pct}%) no pneu ${blisterMax.labelPt}`,
      });
    } else if (blisterMax.pct >= T.tyreBlisters.degradedMinPct) {
      assessments.push({
        key: 'tyreBlisters',
        labelPt: `bolhas no pneu ${blisterMax.labelPt}`,
        value: blisterMax.pct,
        unit: '%',
        severity: 'DEGRADED',
        repairableInPit: true,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        wheelLabelPt: blisterMax.labelPt,
        detailPt: `bolhas (${blisterMax.pct}%) no pneu ${blisterMax.labelPt}`,
      });
    }
  }

  // 8. Desgaste normal de pneus (distinto de dano estrutural; reparável com troca nas boxes)
  if (tyreWearMax === null) {
    unknownComponentsPt.push('desgaste dos pneus');
  } else if (tyreWearMax.pct >= T.tyreWear.criticalMinPct) {
    assessments.push({
      key: 'tyresWear',
      labelPt: `desgaste do pneu ${tyreWearMax.labelPt}`,
      value: tyreWearMax.pct,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: true,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      wheelLabelPt: tyreWearMax.labelPt,
      detailPt: `desgaste crítico de ${tyreWearMax.pct}% no pneu ${tyreWearMax.labelPt}`,
    });
  } else if (tyreWearMax.pct >= T.tyreWear.degradedMinPct) {
    assessments.push({
      key: 'tyresWear',
      labelPt: `desgaste do pneu ${tyreWearMax.labelPt}`,
      value: tyreWearMax.pct,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: true,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      wheelLabelPt: tyreWearMax.labelPt,
      detailPt: `desgaste elevado de ${tyreWearMax.pct}% no pneu ${tyreWearMax.labelPt}`,
    });
  }

  // 9. Travões (NÃO reparáveis nas boxes)
  if (brakeDmgMax === null) {
    unknownComponentsPt.push('travões');
  } else if (brakeDmgMax.pct >= T.brakesDamage.criticalMinPct) {
    assessments.push({
      key: 'brakesDamage',
      labelPt: `travão ${brakeDmgMax.labelPt}`,
      value: brakeDmgMax.pct,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: false,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      wheelLabelPt: brakeDmgMax.labelPt,
      detailPt: `dano crítico de ${brakeDmgMax.pct}% no travão ${brakeDmgMax.labelPt}`,
    });
  } else if (brakeDmgMax.pct >= T.brakesDamage.degradedMinPct) {
    assessments.push({
      key: 'brakesDamage',
      labelPt: `travão ${brakeDmgMax.labelPt}`,
      value: brakeDmgMax.pct,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      wheelLabelPt: brakeDmgMax.labelPt,
      detailPt: `dano de ${brakeDmgMax.pct}% no travão ${brakeDmgMax.labelPt}`,
    });
  } else if (brakeDmgMax.pct >= T.brakesDamage.minorInfoMinPct) {
    assessments.push({
      key: 'brakesDamage',
      labelPt: `travão ${brakeDmgMax.labelPt}`,
      value: brakeDmgMax.pct,
      unit: '%',
      severity: 'MINOR',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      wheelLabelPt: brakeDmgMax.labelPt,
      detailPt: `desgaste ligeiro no travão ${brakeDmgMax.labelPt} (${brakeDmgMax.pct}%)`,
    });
  }

  // 10. Motor e caixa de velocidades (NÃO reparáveis nas boxes)
  if (engineDmg === null) {
    unknownComponentsPt.push('motor');
  } else if (engineDmg >= T.powertrainDamage.criticalMinPct) {
    assessments.push({
      key: 'engineDamage',
      labelPt: 'motor',
      value: engineDmg,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: false,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      detailPt: `degradação crítica no motor (${engineDmg}%)`,
    });
  } else if (engineDmg >= T.powertrainDamage.degradedMinPct) {
    assessments.push({
      key: 'engineDamage',
      labelPt: 'motor',
      value: engineDmg,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `degradação no motor (${engineDmg}%)`,
    });
  }

  if (gearboxDmg === null) {
    unknownComponentsPt.push('caixa de velocidades');
  } else if (gearboxDmg >= T.powertrainDamage.criticalMinPct) {
    assessments.push({
      key: 'gearBoxDamage',
      labelPt: 'caixa de velocidades',
      value: gearboxDmg,
      unit: '%',
      severity: 'CRITICAL',
      repairableInPit: false,
      blocksGeneralOffense: true,
      blocksDrsOffense: true,
      blocksErsOffense: true,
      isTerminal: false,
      detailPt: `degradação crítica na caixa de velocidades (${gearboxDmg}%)`,
    });
  } else if (gearboxDmg >= T.powertrainDamage.degradedMinPct) {
    assessments.push({
      key: 'gearBoxDamage',
      labelPt: 'caixa de velocidades',
      value: gearboxDmg,
      unit: '%',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: `degradação na caixa de velocidades (${gearboxDmg}%)`,
    });
  }

  // 11. Desgaste extremo de subcomponentes da unidade de potência (ICE/MGU/Turbo/ES/CE)
  if (validPuWear.length > 0) {
    const worstPu = [...validPuWear].sort((a, b) => b.val - a.val)[0];
    if (worstPu.val >= T.powerUnitSubWear.criticalMinPct) {
      assessments.push({
        key: 'powerUnitWear',
        labelPt: `unidade de potência (${worstPu.label})`,
        value: worstPu.val,
        unit: '%',
        severity: 'CRITICAL',
        repairableInPit: false,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: false,
        detailPt: `desgaste crítico no ${worstPu.label} (${worstPu.val}%)`,
      });
    } else if (worstPu.val >= T.powerUnitSubWear.degradedMinPct) {
      assessments.push({
        key: 'powerUnitWear',
        labelPt: `unidade de potência (${worstPu.label})`,
        value: worstPu.val,
        unit: '%',
        severity: 'DEGRADED',
        repairableInPit: false,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `desgaste elevado no ${worstPu.label} (${worstPu.val}%)`,
      });
    }
  }

  // 12. Temperatura crítica do motor (Packet 6 CarTelemetry fresco)
  if (input.hasFreshCarTelemetry && input.engineTempC !== null) {
    if (input.engineTempC >= T.engineTempC.criticalMinC) {
      assessments.push({
        key: 'engineTempC',
        labelPt: 'temperatura do motor',
        value: Math.round(input.engineTempC),
        unit: '°C',
        severity: 'CRITICAL',
        repairableInPit: false,
        blocksGeneralOffense: true,
        blocksDrsOffense: true,
        blocksErsOffense: true,
        isTerminal: false,
        detailPt: `sobreaquecimento crítico do motor (${Math.round(input.engineTempC)} °C)`,
      });
    } else if (input.engineTempC >= T.engineTempC.degradedMinC) {
      assessments.push({
        key: 'engineTempC',
        labelPt: 'temperatura do motor',
        value: Math.round(input.engineTempC),
        unit: '°C',
        severity: 'DEGRADED',
        repairableInPit: false,
        blocksGeneralOffense: false,
        blocksDrsOffense: false,
        blocksErsOffense: false,
        isTerminal: false,
        detailPt: `temperatura elevada do motor (${Math.round(input.engineTempC)} °C)`,
      });
    }
  }

  // 13. Avarias eletrónicas (DRS / ERS — NÃO reparáveis nas boxes)
  let drsUnavailable = false;
  let ersUnavailable = false;

  if (drsF === null) {
    unknownComponentsPt.push('estado do DRS');
    drsUnavailable = true;
  } else if (drsF === 1) {
    drsUnavailable = true;
    assessments.push({
      key: 'drsFault',
      labelPt: 'sistema DRS',
      value: true,
      unit: 'flag',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: true,
      blocksErsOffense: false,
      isTerminal: false,
      detailPt: 'avaria no sistema DRS',
    });
  }

  if (ersF === null) {
    unknownComponentsPt.push('estado do ERS');
    ersUnavailable = true;
  } else if (ersF === 1) {
    ersUnavailable = true;
    assessments.push({
      key: 'ersFault',
      labelPt: 'sistema ERS',
      value: true,
      unit: 'flag',
      severity: 'DEGRADED',
      repairableInPit: false,
      blocksGeneralOffense: false,
      blocksDrsOffense: false,
      blocksErsOffense: true,
      isTerminal: false,
      detailPt: 'avaria no sistema ERS',
    });
  }

  const criticalIssues = assessments.filter((a) => a.severity === 'CRITICAL');
  const degradedIssues = assessments.filter((a) => a.severity === 'DEGRADED');
  const minorIssues = assessments.filter((a) => a.severity === 'MINOR');

  // Escalonamento conservador por acumulação de múltiplos subsistemas estruturais/mecânicos degradados
  // P2-03: Asa dianteira esquerda e direita contam como um único subsistema ('frontWing') na contagem
  // combinada, preservando a avaliação crítica individual de cada lado.
  const degradedStructuralSubsystems = new Set<string>();
  for (const issue of degradedIssues) {
    if (
      issue.key === 'drsFault' ||
      issue.key === 'ersFault' ||
      issue.key === 'tyresWear'
    ) {
      continue;
    }
    const subsystemGroup =
      issue.key === 'frontLeftWing' || issue.key === 'frontRightWing'
        ? 'frontWing'
        : issue.key;
    degradedStructuralSubsystems.add(subsystemGroup);
  }
  const structuralDegradedCount = degradedStructuralSubsystems.size;
  const escalatedByCombinedDegradation =
    criticalIssues.length === 0 &&
    structuralDegradedCount >= T.multiDegradedEscalationCount;

  const isPartialData =
    !input.carDamageFullLayoutAvailable || unknownComponentsPt.length > 0;
  const hasTerminalFault = criticalIssues.some((a) => a.isTerminal);
  const hasCriticalCondition =
    criticalIssues.length > 0 || escalatedByCombinedDegradation;

  let status: F1MechanicalStatus;
  if (hasCriticalCondition) {
    status = 'CRITICAL';
  } else if (isPartialData) {
    // M13: Sem crítico conhecido mas faltam subsistemas essenciais -> não confirmar o carro 100% apto
    status = 'UNKNOWN';
  } else if (degradedIssues.length > 0) {
    status = 'DEGRADED';
  } else {
    status = 'NORMAL';
  }

  const maxFrontWingDamage =
    flWing !== null || frWing !== null
      ? Math.max(flWing ?? 0, frWing ?? 0)
      : null;

  const hasRepairableCriticalIssue = criticalIssues.some(
    (a) => a.repairableInPit
  );
  const hasNonRepairableCriticalIssue = criticalIssues.some(
    (a) => !a.repairableInPit
  );

  const pitUrgent =
    !hasTerminalFault &&
    ((maxFrontWingDamage !== null &&
      maxFrontWingDamage >= T.frontWing.urgentBoxMinPct) ||
      (tyreDmgMax !== null &&
        tyreDmgMax.pct >= T.tyreStructuralDamage.possiblePunctureMinPct) ||
      (tyreWearMax !== null && tyreWearMax.pct >= T.tyreWear.urgentBoxMinPct));

  const pitRecommended =
    !hasTerminalFault &&
    (pitUrgent ||
      hasRepairableCriticalIssue);

  let recommendedAction: F1MechanicalRecommendedAction;
  if (hasTerminalFault) {
    recommendedAction = 'STOP_OR_ABORT_SAFELY';
  } else if (status === 'UNKNOWN') {
    recommendedAction = 'AWAIT_TELEMETRY';
  } else if (pitUrgent) {
    recommendedAction = 'BOX_NOW';
  } else if (hasRepairableCriticalIssue) {
    recommendedAction = 'EVALUATE_PIT';
  } else if (status === 'CRITICAL') {
    recommendedAction = 'REDUCE_PACE';
  } else if (status === 'DEGRADED') {
    recommendedAction = 'CAUTION_MANAGE';
  } else {
    recommendedAction = 'CONTINUE_NORMAL';
  }

  // Autorização mecânica geral para recomendações ofensivas
  // CRITICAL ou UNKNOWN bloqueiam ataque/ultrapassagem/defesa agressiva.
  // NORMAL e DEGRADED permitem ritmo controlado (respeitando bloqueios específicos de DRS/ERS).
  const mechanicalCombatAuthorized =
    status === 'NORMAL' || status === 'DEGRADED';

  const repairableIssuesPt = assessments
    .filter((a) => (a.severity === 'CRITICAL' || a.severity === 'DEGRADED') && a.repairableInPit)
    .map((a) => a.detailPt);
  const nonRepairableIssuesPt = assessments
    .filter((a) => (a.severity === 'CRITICAL' || a.severity === 'DEGRADED') && !a.repairableInPit)
    .map((a) => a.detailPt);

  let primaryReasonCode = 'mechanical_normal';
  let primaryReasonPt =
    minorIssues.length > 0
      ? `Carro operacional, com apenas ${minorIssues.map((m) => m.detailPt).join(' e ')}.`
      : 'Carro mecanicamente íntegro e sem danos críticos confirmados.';

  if (hasTerminalFault) {
    const term = criticalIssues.find((a) => a.isTerminal)!;
    primaryReasonCode = term.key;
    primaryReasonPt = `Falha terminal confirmada: ${term.detailPt}.`;
  } else if (criticalIssues.length > 0) {
    primaryReasonCode = criticalIssues[0].key;
    primaryReasonPt = `Estado mecânico crítico: ${criticalIssues
      .map((a) => a.detailPt)
      .join(', ')}.`;
    if (isPartialData) {
      primaryReasonPt += ` Dados parciais: sem confirmação de ${unknownComponentsPt.join(', ')}.`;
    }
  } else if (escalatedByCombinedDegradation) {
    primaryReasonCode = 'combined_structural_degradation';
    primaryReasonPt = `Múltiplos subsistemas do carro degradados em simultâneo: ${degradedIssues
      .map((a) => a.detailPt)
      .join(', ')}.`;
  } else if (status === 'UNKNOWN' && isPartialData) {
    primaryReasonCode = 'car_damage_partial_unconfirmed';
    const knownNotes = [...degradedIssues, ...minorIssues]
      .map((a) => a.detailPt)
      .join(', ');
    primaryReasonPt = knownNotes
      ? `Telemetria de danos parcial (${knownNotes}); sem confirmação completa de ${unknownComponentsPt.join(', ')}.`
      : `Telemetria de danos parcial; faltam dados confirmados de ${unknownComponentsPt.join(', ')}.`;
  } else if (degradedIssues.length > 0) {
    primaryReasonCode = degradedIssues[0].key;
    primaryReasonPt = `Carro com degradação a gerir: ${degradedIssues
      .map((a) => a.detailPt)
      .join(', ')}.`;
  }

  return {
    status,
    dataState: isPartialData ? 'PARTIAL_FRESH' : 'COMPLETE_FRESH',
    mechanicalDataAvailable: true,
    mechanicalDataFresh: true,
    mechanicalDataPartial: isPartialData,
    mechanicalCombatAuthorized,
    drsUnavailable,
    ersUnavailable,
    hasTerminalFault,
    pitRecommended,
    pitUrgent,
    hasRepairableCriticalIssue,
    hasNonRepairableCriticalIssue,
    recommendedAction,
    primaryReasonCode,
    primaryReasonPt,
    assessments,
    criticalIssues,
    degradedIssues,
    minorIssues,
    unknownComponentsPt,
    repairableIssuesPt,
    nonRepairableIssuesPt,
    maxFrontWingDamage,
    maxTyreWear: tyreWearMax ? tyreWearMax.pct : null,
    mostWornTyreLabelPt: tyreWearMax ? tyreWearMax.labelPt : '',
    maxTyreStructuralDamage: tyreDmgMax ? tyreDmgMax.pct : null,
    maxBrakeDamage: brakeDmgMax ? brakeDmgMax.pct : null,
  };
}

/**
 * Combina as duas dimensões independentes de autorização ofensiva:
 *   1. Race Control (`raceControlAuthorized` — precedência absoluta quando bloqueado)
 *   2. Segurança Mecânica (`mechanicalAuthorized` + disponibilidade de DRS/ERS)
 *
 * A segurança mecânica NUNCA sobrepõe uma restrição de Race Control.
 */
export function evaluateEffectiveCombatAuthorization(
  raceControlState: F1RaceControlState,
  raceControlAuthorized: boolean,
  mechanicalEvaluation: F1MechanicalSafetyEvaluation
): F1EffectiveCombatAuthorization {
  const mechanicalAuthorized = mechanicalEvaluation.mechanicalCombatAuthorized;
  const effectiveCombatAuthorized =
    raceControlAuthorized && mechanicalAuthorized;

  let blockSource: F1EffectiveCombatAuthorization['blockSource'] = 'none';
  if (!raceControlAuthorized && !mechanicalAuthorized) {
    blockSource = 'both';
  } else if (!raceControlAuthorized) {
    blockSource = 'race_control';
  } else if (!mechanicalAuthorized) {
    blockSource = 'mechanical';
  }

  return {
    raceControlState,
    raceControlAuthorized,
    mechanicalStatus: mechanicalEvaluation.status,
    mechanicalAuthorized,
    effectiveCombatAuthorized,
    drsOffensiveAuthorized:
      effectiveCombatAuthorized && !mechanicalEvaluation.drsUnavailable,
    ersOffensiveAuthorized:
      effectiveCombatAuthorized && !mechanicalEvaluation.ersUnavailable,
    blockSource,
    mechanicalEvaluation,
  };
}

/**
 * Gera linha compacta, estruturada e determinística para injeção no contexto F1 do LLM,
 * incluindo a diretriz explícita de vocabulário PT-PT ("carro", nunca "monolugar").
 */
export function buildMechanicalSafetyLlmContextLine(
  mech: F1MechanicalSafetyEvaluation,
  effectiveAuth: F1EffectiveCombatAuthorization
): string {
  const critList =
    mech.criticalIssues.length > 0
      ? mech.criticalIssues.map((a) => a.detailPt).join(', ')
      : 'nenhum';
  const degList =
    mech.degradedIssues.length > 0
      ? mech.degradedIssues.map((a) => a.detailPt).join(', ')
      : 'nenhum';
  const unkList =
    mech.unknownComponentsPt.length > 0
      ? ` | Não Confirmados = ${mech.unknownComponentsPt.join(', ')}`
      : '';
  const repList =
    mech.repairableIssuesPt.length > 0
      ? ` | Reparável nas Boxes = ${mech.repairableIssuesPt.join(', ')}`
      : '';
  const nonRepList =
    mech.nonRepairableIssuesPt.length > 0
      ? ` | NÃO Reparável nas Boxes = ${mech.nonRepairableIssuesPt.join(', ')}`
      : '';

  const blockDirectives: string[] = [];
  if (!effectiveAuth.mechanicalAuthorized) {
    blockDirectives.push(
      'É PROIBIDO recomendar ataque, ultrapassagem agressiva, defesa de posição em combate ou garantir que o carro está limpo ou aguenta até ao fim'
    );
  }
  if (mech.drsUnavailable) {
    blockDirectives.push('DRS indisponível/não confirmado — NÃO recomendar uso de DRS');
  }
  if (mech.ersUnavailable) {
    blockDirectives.push('ERS com avaria/não confirmado — NÃO recomendar modo Ultrapassagem/Hotlap de ERS');
  }
  if (mech.nonRepairableIssuesPt.length > 0) {
    blockDirectives.push(
      'NUNCA prometer reparação nas boxes para danos estruturais/mecânicos não reparáveis (asa traseira, fundo, difusor, flancos, travões, motor, caixa, DRS/ERS)'
    );
  }
  blockDirectives.push(
    'Os valores de desgaste (ex.: caixa/motor em Modo Carreira/My Team) são leituras instantâneas — NUNCA afirmes que um componente está a degradar-se rapidamente sem tendência temporal confirmada'
  );
  blockDirectives.push(
    'NUNCA uses "paragem obrigatória" para recomendação mecânica de entrada nas boxes (usa "recomendação urgente de paragem nas boxes"); NUNCA garantas que o carro chega até ao fim da corrida'
  );
  blockDirectives.push(
    'Vocabulário PT-PT obrigatório: usa sempre "carro" e NUNCA uses a palavra "monolugar"'
  );

  return (
    `[Segurança Mecânica Determinística (INT-04)]: Estado = ${mech.status} (${mech.dataState}) | ` +
    `Combate Autorizado (RaceControl=${effectiveAuth.raceControlAuthorized ? 'SIM' : 'NÃO'}, Mecânica=${effectiveAuth.mechanicalAuthorized ? 'SIM' : 'NÃO'}, Efetivo=${effectiveAuth.effectiveCombatAuthorized ? 'SIM' : 'NÃO'}) | ` +
    `DRS Ofensivo = ${effectiveAuth.drsOffensiveAuthorized ? 'SIM' : 'NÃO'} | ERS Ofensivo = ${effectiveAuth.ersOffensiveAuthorized ? 'SIM' : 'NÃO'} | ` +
    `Ação Recomendada = ${mech.recommendedAction} | Críticos = ${critList} | Degradados = ${degList}${unkList}${repList}${nonRepList} | ` +
    `Diretrizes = ${blockDirectives.join('; ')}.`
  );
}

/**
 * Constrói uma resposta segura e natural de rádio PT-PT (usando sempre "carro")
 * quando uma recomendação ofensiva é bloqueada por segurança mecânica ou avaria DRS/ERS.
 */
export function buildMechanicalSafeFallbackReplyPt(
  mech: F1MechanicalSafetyEvaluation,
  opts?: {
    intent?: 'attack' | 'defend' | 'drs' | 'ers';
  }
): string {
  const intent = opts?.intent ?? 'attack';

  if (mech.hasTerminalFault) {
    const term = mech.criticalIssues.find((a) => a.isTerminal);
    return `Negativo para ataque: temos ${term?.detailPt || 'falha terminal no motor'}. Não forces o ritmo; leva o carro em segurança para fora da trajetória.`;
  }

  if (mech.dataState === 'POST_FLASHBACK_PENDING') {
    return 'Aguarda um instante antes de forçar o ritmo. Após o Flashback ainda estou à espera de telemetria atualizada de danos do carro.';
  }

  if (mech.dataState === 'POST_COLLISION_PENDING') {
    return 'Negativo para ataque agora. Depois do contacto ainda não tenho confirmação atualizada dos danos do carro; mantém prudência.';
  }

  if (mech.dataState === 'UNAVAILABLE') {
    return 'Não tenho dados de integridade do carro recebidos para confirmar se podes atacar em segurança. Mantém prudência até chegar telemetria de danos.';
  }

  if (mech.dataState === 'STALE') {
    return 'Os dados de integridade do carro estão desatualizados. Não recomendo atacar ou forçar o carro enquanto não recebermos telemetria atual.';
  }

  if (intent === 'drs' && mech.drsUnavailable && mech.status !== 'CRITICAL') {
    if (mech.mechanicalDataPartial) {
      return 'Sem confirmação do estado do sistema DRS devido a telemetria parcial. Não contes com DRS para atacar agora.';
    }
    return 'Negativo para DRS: temos avaria confirmada no sistema DRS, sem reparação nas boxes. Gere o carro sem contar com abertura de asa traseira.';
  }

  if (intent === 'ers' && mech.ersUnavailable && mech.status !== 'CRITICAL') {
    if (mech.mechanicalDataPartial) {
      return 'Sem confirmação do estado do sistema ERS devido a telemetria parcial. Evita contar com modo Ultrapassagem agora.';
    }
    return 'Negativo para modo Ultrapassagem: temos avaria confirmada no sistema ERS, sem reparação nas boxes. Gere o ritmo do carro sem contar com potência elétrica extra.';
  }

  if (mech.status === 'UNKNOWN' && mech.mechanicalDataPartial) {
    const partialNote =
      mech.degradedIssues.length > 0
        ? ` Temos ${mech.degradedIssues.map((a) => a.detailPt).join(' e ')} confirmados,`
        : '';
    return `A telemetria de danos do carro está parcial e faltam dados de ${mech.unknownComponentsPt.join(', ')}.${partialNote} Não recomendo forçar o ataque sem confirmar a integridade total do carro.`;
  }

  const critSummary =
    mech.criticalIssues.length > 0
      ? mech.criticalIssues.map((a) => a.detailPt).join(', ')
      : mech.degradedIssues.map((a) => a.detailPt).join(', ');

  const actionTail = mech.pitUrgent
    ? ' Recomendo entrar nas boxes assim que possível.'
    : mech.hasRepairableCriticalIssue && !mech.hasNonRepairableCriticalIssue
    ? ' Avalia parar nas boxes para corrigir o problema.'
    : mech.hasNonRepairableCriticalIssue && !mech.hasRepairableCriticalIssue
    ? ' Este dano não é reparável nas boxes; baixa o ritmo e evita forçar o carro.'
    : mech.hasRepairableCriticalIssue && mech.hasNonRepairableCriticalIssue
    ? ' A parte reparável pode ser resolvida nas boxes, mas o dano estrutural ou mecânico restante obriga a gerir o carro com prudência.'
    : ' Reduz o risco e preserva o carro.';

  if (intent === 'defend') {
    return `Evita defesa agressiva ou travagens no limite: o carro apresenta ${critSummary}.${actionTail}`;
  }

  if (intent === 'drs') {
    return `Negativo para ataque com DRS: o carro apresenta ${critSummary}.${actionTail}`;
  }

  if (intent === 'ers') {
    return `Negativo para forçar com ERS: o carro apresenta ${critSummary}.${actionTail}`;
  }

  return `Negativo para atacar agora: o carro apresenta ${critSummary}.${actionTail}`;
}

function formatCriticalOrDegradedDetailsPt(
  mech: F1MechanicalSafetyEvaluation
): string {
  if (mech.criticalIssues.length > 0) {
    return mech.criticalIssues.map((a) => a.detailPt).join(', ');
  }
  return mech.degradedIssues.map((a) => a.detailPt).join(', ');
}

/**
 * P3-01: Formata recomendação de boxes respeitando estados restritivos (RED_FLAG, sessão terminal,
 * carro já na box ou no pit lane, acesso não confirmado) sem assumir que Safety Car ou VSC impedem box.
 */
function buildRestrictedAwarePitGuidancePt(params: {
  mech: F1MechanicalSafetyEvaluation;
  raceControlState: F1RaceControlState;
  pitStatus?: number | null;
  isTerminalSession?: boolean;
  context: 'front_wing_urgent' | 'front_wing_critical' | 'serious_damage' | 'general_status';
}): string {
  const { mech, raceControlState, pitStatus, isTerminalSession, context } = params;

  if (mech.hasTerminalFault) {
    return 'Encosta o carro em segurança e não forces o ritmo.';
  }
  if (isTerminalSession) {
    return 'A sessão já está em estado terminal; segue as instruções da direção de corrida.';
  }
  if (raceControlState === 'RED_FLAG') {
    return 'A corrida está suspensa por bandeira vermelha; segue as instruções da direção de corrida.';
  }
  if (pitStatus === 2) {
    return context === 'front_wing_urgent' || context === 'front_wing_critical'
      ? 'O carro já está na box; confirma a substituição da asa com a equipa.'
      : mech.hasRepairableCriticalIssue
      ? 'O carro já está na box; aproveita a intervenção para a parte reparável.'
      : 'O carro já está na box, mas este dano não é reparável; reduz o risco quando regressares à pista.';
  }
  if (pitStatus === 1) {
    return context === 'front_wing_urgent' || context === 'front_wing_critical'
      ? 'Já estás no pit lane; aguarda a conclusão da passagem pelas boxes para trocar a asa.'
      : 'Já estás em manobra no pit lane; aguarda a conclusão da passagem pelas boxes.';
  }

  const pitAccessUnconfirmed =
    pitStatus === null ||
    pitStatus === undefined ||
    raceControlState === 'UNKNOWN' ||
    raceControlState === 'FORMATION_LAP';

  if (context === 'front_wing_urgent') {
    if (pitAccessUnconfirmed) {
      return 'Sem confirmação completa do acesso às boxes ou do estado regulamentar; avalia parar para trocar a asa assim que for permitido e seguro.';
    }
    return 'Recomendo entrar nas boxes nesta volta para trocar a asa.';
  }

  if (context === 'front_wing_critical') {
    if (pitAccessUnconfirmed) {
      return 'Evita forçar o ataque e avalia trocar a asa assim que o acesso às boxes e a direção de corrida o permitirem.';
    }
    return 'Evita forçar o ataque e avalia parar nas boxes para substituir a asa.';
  }

  // serious_damage / general_status
  if (mech.pitUrgent) {
    if (pitAccessUnconfirmed) {
      return 'Sem confirmação completa do acesso às boxes; reduz o ritmo e avalia parar assim que a direção de corrida o permitir.';
    }
    return 'Recomendo entrar nas boxes assim que possível.';
  }
  if (mech.hasRepairableCriticalIssue && mech.hasNonRepairableCriticalIssue) {
    if (pitAccessUnconfirmed) {
      return 'A parte reparável deve ser avaliada nas boxes quando o acesso for confirmado, mas o dano restante não é reparável nas boxes; reduz o ritmo e gere o carro.';
    }
    return 'A parte reparável pode ser resolvida nas boxes, mas o dano restante não é reparável nas boxes; reduz o ritmo e gere o carro.';
  }
  if (mech.hasRepairableCriticalIssue) {
    if (pitAccessUnconfirmed) {
      return 'Componente reparável nas boxes; evita forçar o ataque e avalia paragem quando o acesso às boxes for confirmado.';
    }
    return 'Componente reparável nas boxes; evita forçar o ataque e avalia paragem nas boxes.';
  }
  return 'Não é reparável nas boxes; reduz o ritmo e gere o carro.';
}

/**
 * Gera resposta determinística de rádio PT-PT para consultas naturais de integridade,
 * resistência até ao fim, autorização de ataque/defesa e condição de componentes.
 */
export function buildMechanicalStatusQueryReplyPt(
  mech: F1MechanicalSafetyEvaluation,
  effectiveAuth: F1EffectiveCombatAuthorization,
  opts: {
    queryKind:
      | 'can_attack'
      | 'can_defend'
      | 'will_car_last'
      | 'has_serious_damage'
      | 'front_wing_status'
      | 'front_wing_post_pit_check'
      | 'general_car_status';
    raceControlNeutralReplyPt?: string;
    remainingLaps?: number | null;
    pitStatus?: number | null;
    isTerminalSession?: boolean;
    frontLeftWingDamage?: number | null;
    frontRightWingDamage?: number | null;
  }
): string {
  // Precedência absoluta de Race Control para perguntas de ataque/defesa
  if (
    (opts.queryKind === 'can_attack' || opts.queryKind === 'can_defend') &&
    !effectiveAuth.raceControlAuthorized &&
    opts.raceControlNeutralReplyPt
  ) {
    if (mech.status === 'CRITICAL') {
      const critTxt = formatCriticalOrDegradedDetailsPt(mech);
      return `${opts.raceControlNeutralReplyPt} Além disso, o carro apresenta estado mecânico crítico (${critTxt}).`;
    }
    return opts.raceControlNeutralReplyPt;
  }

  if (opts.queryKind === 'can_attack') {
    if (!effectiveAuth.mechanicalAuthorized) {
      return buildMechanicalSafeFallbackReplyPt(mech, { intent: 'attack' });
    }
    if (mech.status === 'DEGRADED') {
      const degTxt = mech.degradedIssues.map((a) => a.detailPt).join(', ');
      const sysNotes: string[] = [];
      if (mech.drsUnavailable) sysNotes.push('sem DRS disponível');
      if (mech.ersUnavailable) sysNotes.push('sem potência extra de ERS');
      const sysTail = sysNotes.length > 0 ? ` (${sysNotes.join(' e ')})` : '';
      return `Podes manter ritmo competitivo com prudência${sysTail}, mas o carro tem ${degTxt}. Evita corretores duros e forçar em excesso.`;
    }
    if (mech.minorIssues.length > 0) {
      const minTxt = mech.minorIssues.map((a) => a.detailPt).join(' e ');
      return `Sim, bandeira verde e o carro continua apto para atacar. Temos apenas ${minTxt}, sem impacto crítico no equilíbrio.`;
    }
    return 'Sim, pista em bandeira verde e o carro está mecanicamente limpo. Podes atacar quando tiveres oportunidade.';
  }

  if (opts.queryKind === 'can_defend') {
    if (!effectiveAuth.mechanicalAuthorized) {
      return buildMechanicalSafeFallbackReplyPt(mech, { intent: 'defend' });
    }
    if (mech.status === 'DEGRADED') {
      const degTxt = mech.degradedIssues.map((a) => a.detailPt).join(', ');
      const ersTail = mech.ersUnavailable
        ? ' Atenção: o ERS está com avaria, por isso defende a posição no posicionamento em pista sem contar com bateria.'
        : ' Protege a linha sem abusar dos corretores nem bloquear travões.';
      return `Podes defender a posição de forma controlada, tendo em conta ${degTxt}.${ersTail}`;
    }
    if (mech.minorIssues.length > 0) {
      const minTxt = mech.minorIssues.map((a) => a.detailPt).join(' e ');
      return `Sim, podes defender a posição normalmente. O carro tem apenas ${minTxt}, sem comprometer a travagem.`;
    }
    return 'Sim, o carro está mecanicamente íntegro e em bandeira verde. Podes defender a posição normalmente.';
  }

  if (opts.queryKind === 'will_car_last') {
    if (mech.hasTerminalFault) {
      return 'Não. Temos falha terminal confirmada no motor; não forces o carro e encosta em zona segura.';
    }
    // P2-02: Respostas dedicadas e coerentes para durabilidade em todos os subestados UNKNOWN
    if (mech.status === 'UNKNOWN') {
      if (mech.dataState === 'POST_FLASHBACK_PENDING') {
        return 'Não consigo confirmar se o carro aguenta até ao fim. Após o Flashback ainda estou a aguardar telemetria atualizada de danos do carro.';
      }
      if (mech.dataState === 'POST_COLLISION_PENDING') {
        return 'Não consigo confirmar se o carro aguenta até ao fim. Depois do contacto ainda não tenho confirmação atualizada dos danos do carro; mantém prudência.';
      }
      if (mech.dataState === 'STALE') {
        return 'Não consigo confirmar se o carro aguenta até ao fim. Os dados de integridade e danos do carro estão desatualizados.';
      }
      if (mech.dataState === 'PARTIAL_FRESH' || mech.mechanicalDataPartial) {
        const knownNotes =
          mech.degradedIssues.length > 0
            ? ` Nos dados recebidos há ${mech.degradedIssues.map((a) => a.detailPt).join(', ')}.`
            : '';
        return `Não consigo confirmar se o carro aguenta até ao fim porque a telemetria de danos está parcial (faltam dados de ${mech.unknownComponentsPt.join(', ')}).${knownNotes} Mantém gestão prudente do carro.`;
      }
      return 'Não consigo confirmar se o carro aguenta até ao fim. Ainda não tenho informação atualizada sobre os danos do carro.';
    }
    const lapsTail =
      typeof opts.remainingLaps === 'number' && opts.remainingLaps > 0
        ? ` com ${opts.remainingLaps} ${opts.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`
        : '';
    if (mech.status === 'CRITICAL') {
      const critTxt = formatCriticalOrDegradedDetailsPt(mech);
      const hasAnyRepairable =
        mech.hasRepairableCriticalIssue ||
        mech.degradedIssues.some((i) => i.repairableInPit);
      const hasAnyNonRepairable =
        mech.hasNonRepairableCriticalIssue ||
        mech.degradedIssues.some((i) => !i.repairableInPit);
      const pitNote =
        hasAnyRepairable && hasAnyNonRepairable
          ? ' A parte reparável pode ser avaliada nas boxes, mas o dano restante não é reparável nas boxes;'
          : hasAnyRepairable
          ? ' A parte reparável deve ser avaliada nas boxes;'
          : ' O dano não é reparável nas boxes;';
      return `Não posso garantir que o carro aguente até ao fim${lapsTail}. Temos estado mecânico crítico (${critTxt}).${pitNote} reduz o ritmo e gere o carro com máximo cuidado.`;
    }
    if (mech.status === 'DEGRADED') {
      const degTxt = mech.degradedIssues.map((a) => a.detailPt).join(', ');
      return `Não há garantia absoluta até ao fim${lapsTail}, mas o carro está controlável com ${degTxt}. Mantém condução suave e evita forçar desnecessariamente.`;
    }
    const wearNote =
      mech.maxTyreWear !== null ? ` (desgaste máximo de pneus em ${mech.maxTyreWear}%)` : '';
    return `A telemetria atual não mostra danos críticos no carro${wearNote}. Sem garantia absoluta em corrida, mas com gestão normal de ritmo e pneus o carro está em boas condições.`;
  }

  if (opts.queryKind === 'front_wing_status') {
    if (
      mech.dataState === 'POST_FLASHBACK_PENDING' ||
      mech.dataState === 'POST_COLLISION_PENDING' ||
      mech.dataState === 'UNAVAILABLE' ||
      mech.dataState === 'STALE'
    ) {
      return mech.primaryReasonPt;
    }
    const maxFw = mech.maxFrontWingDamage;
    if (maxFw === null) {
      return 'Não tenho confirmação atual do estado da asa dianteira na telemetria do carro.';
    }
    if (maxFw === 0) {
      return 'A asa dianteira do carro está limpa, com zero por cento de dano.';
    }
    if (maxFw < MECHANICAL_SAFETY_THRESHOLDS.frontWing.degradedMinPct) {
      return `A asa dianteira tem apenas um dano ligeiro de ${maxFw}%. O carro continua apto; mantém prudência nos corretores, sem necessidade de parar nas boxes.`;
    }
    if (maxFw < MECHANICAL_SAFETY_THRESHOLDS.frontWing.criticalMinPct) {
      return `A asa dianteira apresenta dano moderado de ${maxFw}%, reparável nas boxes. O carro perde alguma frente em curva; evita corretores agressivos.`;
    }
    const pitGuidance = buildRestrictedAwarePitGuidancePt({
      mech,
      raceControlState: effectiveAuth.raceControlState,
      pitStatus: opts.pitStatus,
      isTerminalSession: opts.isTerminalSession,
      context:
        maxFw >= MECHANICAL_SAFETY_THRESHOLDS.frontWing.urgentBoxMinPct
          ? 'front_wing_urgent'
          : 'front_wing_critical',
    });
    return `A asa dianteira apresenta dano crítico de ${maxFw}%, reparável nas boxes. ${pitGuidance}`;
  }

  if (opts.queryKind === 'front_wing_post_pit_check') {
    const nonRepairableCritical = mech.criticalIssues.filter(
      (i) => !i.repairableInPit
    );
    const nonRepairableCriticalTail = mech.hasTerminalFault
      ? ' Atenção adicional: há falha terminal no motor confirmada na telemetria (não reparável nas boxes).'
      : nonRepairableCritical.length > 0
      ? ` Atenção adicional: também está confirmado dano crítico não reparável nas boxes em ${nonRepairableCritical
          .map((i) => i.detailPt)
          .join(', ')} — preserva o carro.`
      : '';

    if (
      mech.dataState === 'POST_FLASHBACK_PENDING' ||
      mech.dataState === 'POST_COLLISION_PENDING' ||
      mech.dataState === 'UNAVAILABLE' ||
      mech.dataState === 'STALE'
    ) {
      return `Não consigo confirmar se a asa dianteira foi substituída ou reparada. ${mech.primaryReasonPt}`;
    }
    const maxFw = mech.maxFrontWingDamage;
    if (maxFw === null) {
      return `Não consigo confirmar se a asa dianteira foi substituída ou reparada porque o estado da asa não está confirmado na telemetria atual.${nonRepairableCriticalTail}`;
    }
    if (maxFw === 0) {
      return `A telemetria atual mostra 0% de dano na asa dianteira, mas dano zero isoladamente não prova que houve substituição física da peça nas boxes.${nonRepairableCriticalTail}`;
    }
    const fl =
      typeof opts.frontLeftWingDamage === 'number' &&
      Number.isFinite(opts.frontLeftWingDamage)
        ? Math.round(opts.frontLeftWingDamage)
        : null;
    const fr =
      typeof opts.frontRightWingDamage === 'number' &&
      Number.isFinite(opts.frontRightWingDamage)
        ? Math.round(opts.frontRightWingDamage)
        : null;
    const fwDetail =
      fl !== null && fr !== null && fl > 0 && fr > 0
        ? `asa dianteira mantém dano residual confirmado (esquerda ${fl}%, direita ${fr}%)`
        : fl !== null && fl > 0
        ? `asa dianteira esquerda mantém ${fl}% de dano residual confirmado`
        : fr !== null && fr > 0
        ? `asa dianteira direita mantém ${fr}% de dano residual confirmado`
        : `asa dianteira mantém ${maxFw}% de dano residual confirmado`;
    if (maxFw >= MECHANICAL_SAFETY_THRESHOLDS.frontWing.criticalMinPct) {
      // D6 / B1: Apenas o dano reparável da própria asa define o nível de urgência da box (nunca escalar para URGENT_BOX por dano não reparável de motor/caixa)
      const pitGuidance = buildRestrictedAwarePitGuidancePt({
        mech,
        raceControlState: effectiveAuth.raceControlState,
        pitStatus: opts.pitStatus,
        isTerminalSession: opts.isTerminalSession,
        context:
          maxFw >= MECHANICAL_SAFETY_THRESHOLDS.frontWing.urgentBoxMinPct
            ? 'front_wing_urgent'
            : 'front_wing_critical',
      });
      return `Não — a ${fwDetail} na telemetria, reparável nas boxes. ${pitGuidance}${nonRepairableCriticalTail}`;
    }
    return `Não — a ${fwDetail} na telemetria, reparável nas boxes. O carro continua controlável; evita corretores agressivos.${nonRepairableCriticalTail}`;
  }

  if (opts.queryKind === 'has_serious_damage') {
    if (mech.status === 'UNKNOWN') {
      if (mech.mechanicalDataPartial) {
        return `Não consigo confirmar todos os componentes do carro porque a telemetria está parcial (faltam ${mech.unknownComponentsPt.join(', ')}). Nos dados recebidos não há dano crítico confirmado, mas mantém prudência.`;
      }
      return mech.primaryReasonPt;
    }
    if (mech.status === 'CRITICAL') {
      const critTxt = formatCriticalOrDegradedDetailsPt(mech);
      const partialTail = mech.mechanicalDataPartial
        ? ` Além disso, faltam dados confirmados de ${mech.unknownComponentsPt.join(', ')}.`
        : '';
      const pitTail = buildRestrictedAwarePitGuidancePt({
        mech,
        raceControlState: effectiveAuth.raceControlState,
        pitStatus: opts.pitStatus,
        isTerminalSession: opts.isTerminalSession,
        context: 'serious_damage',
      });
      return `Sim, temos danos graves no carro: ${critTxt}. ${pitTail}${partialTail}`;
    }
    if (mech.status === 'DEGRADED') {
      const degTxt = mech.degradedIssues.map((a) => a.detailPt).join(', ');
      return `Não há danos críticos imediatos, mas o carro tem degradação relevante: ${degTxt}. Gere o ritmo com prudência.`;
    }
    if (mech.minorIssues.length > 0) {
      const minTxt = mech.minorIssues.map((a) => a.detailPt).join(' e ');
      return `Sem danos graves no carro. Apenas ${minTxt}; podes continuar normalmente com atenção aos corretores.`;
    }
    return 'Não, o carro não apresenta danos graves. Estrutura e mecânica limpas na telemetria atual.';
  }

  // general_car_status ("Como está o carro?" / "O carro está seguro?")
  if (mech.status === 'UNKNOWN') {
    return mech.primaryReasonPt;
  }
  if (mech.status === 'CRITICAL') {
    const critTxt = formatCriticalOrDegradedDetailsPt(mech);
    const actionTxt = buildRestrictedAwarePitGuidancePt({
      mech,
      raceControlState: effectiveAuth.raceControlState,
      pitStatus: opts.pitStatus,
      isTerminalSession: opts.isTerminalSession,
      context: 'general_status',
    });
    return `Estado crítico no carro: ${critTxt}. ${actionTxt}`;
  }
  if (mech.status === 'DEGRADED') {
    const degTxt = mech.degradedIssues.map((a) => a.detailPt).join(', ');
    return `O carro está operacional mas com atenção necessária: ${degTxt}. Gere o ritmo e evita exageros.`;
  }
  const wearPart =
    mech.maxTyreWear !== null
      ? ` Desgaste máximo de pneus em ${mech.maxTyreWear}%.`
      : '';
  if (mech.minorIssues.length > 0) {
    return `O carro está em boas condições gerais, apenas com ${mech.minorIssues.map((a) => a.detailPt).join(' e ')}.${wearPart}`;
  }
  return `O carro está limpo e mecanicamente íntegro.${wearPart}`;
}

export type F1RepairabilityTarget =
  | 'frontWing'
  | 'tyres'
  | 'rearWing'
  | 'floor'
  | 'diffuser'
  | 'sidepod'
  | 'brakes'
  | 'engine'
  | 'gearbox'
  | 'drs'
  | 'ers'
  | 'general';

/**
 * P2-01: Resposta determinística PT-PT para consultas sobre reparabilidade nas boxes
 * por componente específico ou sobre os danos atuais do carro.
 */
export function buildMechanicalRepairabilityQueryReplyPt(
  mech: F1MechanicalSafetyEvaluation,
  target: F1RepairabilityTarget,
  liveDamagePct?: number | null
): string {
  const pctNote =
    typeof liveDamagePct === 'number' && Number.isFinite(liveDamagePct)
      ? liveDamagePct > 0
        ? ` Atualmente regista ${Math.round(liveDamagePct)}% de dano.`
        : ' Atualmente está com zero por cento de dano.'
      : '';

  if (target === 'frontWing') {
    const fwPct =
      mech.mechanicalDataFresh && mech.maxFrontWingDamage !== null
        ? mech.maxFrontWingDamage > 0
          ? ` Atualmente a asa dianteira regista ${mech.maxFrontWingDamage}% de dano.`
          : ' Atualmente a asa dianteira está limpa (0% de dano).'
        : '';
    return `Sim, a asa dianteira é reparável e substituível nas boxes.${fwPct}`;
  }

  if (target === 'tyres') {
    return 'Sim, os pneus podem ser substituídos numa paragem nas boxes.';
  }

  const nonRepairableLabels: Record<
    Exclude<F1RepairabilityTarget, 'frontWing' | 'tyres' | 'general'>,
    string
  > = {
    rearWing: 'a asa traseira',
    floor: 'o fundo plano',
    diffuser: 'o difusor',
    sidepod: 'os flancos laterais',
    brakes: 'os travões',
    engine: 'o motor',
    gearbox: 'a caixa de velocidades',
    drs: 'o sistema DRS',
    ers: 'o sistema ERS',
  };

  if (target !== 'general') {
    const label = nonRepairableLabels[target];
    const faultNote =
      target === 'drs' && mech.mechanicalDataFresh
        ? mech.drsUnavailable
          ? ' Atualmente existe avaria ou indisponibilidade registada no DRS.'
          : ' Atualmente não há avaria registada no DRS.'
        : target === 'ers' && mech.mechanicalDataFresh
        ? mech.ersUnavailable
          ? ' Atualmente existe avaria ou indisponibilidade registada no ERS.'
          : ' Atualmente não há avaria registada no ERS.'
        : mech.mechanicalDataFresh
        ? pctNote
        : '';
    return `Negativo: ${label} não é reparável nem substituível nas boxes.${faultNote} Nas boxes apenas conseguimos trocar pneus e a asa dianteira; adapta a condução para gerir o carro em pista.`;
  }

  // target === 'general' ("A equipa consegue reparar isto?")
  if (mech.status === 'UNKNOWN') {
    return `Ainda não tenho telemetria confirmada de todos os danos do carro. ${mech.primaryReasonPt} Nas boxes a equipa apenas consegue trocar pneus e asa dianteira; danos estruturais na asa traseira, fundo plano, difusor, travões, motor, caixa, DRS ou ERS não têm reparação na box.`;
  }
  if (mech.hasTerminalFault) {
    return 'Negativo: temos falha terminal no motor, sem reparação possível nas boxes. Encosta o carro em zona segura.';
  }
  if (mech.repairableIssuesPt.length > 0 && mech.nonRepairableIssuesPt.length > 0) {
    return `A equipa consegue intervir nas boxes apenas na parte reparável (${mech.repairableIssuesPt.join(', ')}). Quanto a ${mech.nonRepairableIssuesPt.join(', ')}, não é reparável nas boxes e terá de ser gerido em pista.`;
  }
  if (mech.repairableIssuesPt.length > 0) {
    return `Sim, o problema registado (${mech.repairableIssuesPt.join(', ')}) é reparável ou substituível numa paragem nas boxes.`;
  }
  if (mech.nonRepairableIssuesPt.length > 0) {
    return `Negativo: ${mech.nonRepairableIssuesPt.join(', ')} não é reparável nas boxes. Parar não corrige esse dano; reduz o risco e gere o carro em pista.`;
  }
  if (mech.minorIssues.length > 0) {
    const repMinor = mech.minorIssues.filter((m) => m.repairableInPit);
    const nonRepMinor = mech.minorIssues.filter((m) => !m.repairableInPit);
    if (repMinor.length > 0 && nonRepMinor.length === 0) {
      return `Temos apenas ${repMinor.map((m) => m.detailPt).join(' e ')}, que seria reparável nas boxes, mas neste nível ligeiro não justifica parar.`;
    }
    if (nonRepMinor.length > 0 && repMinor.length === 0) {
      return `Temos apenas ${nonRepMinor.map((m) => m.detailPt).join(' e ')}, que não é reparável nas boxes, mas o impacto atual é ligeiro.`;
    }
    // INT04-P3-01: Danos ligeiros mistos (reparáveis + não reparáveis em simultâneo)
    if (repMinor.length > 0 && nonRepMinor.length > 0) {
      return `Temos danos ligeiros mistos no carro: na parte reparável nas boxes há ${repMinor.map((m) => m.detailPt).join(' e ')}; na parte não reparável nas boxes há ${nonRepMinor.map((m) => m.detailPt).join(' e ')}. Neste nível ligeiro não se justifica parar só por isso; continua a gerir o carro em pista.`;
    }
  }
  return 'Neste momento não há danos registados no carro para reparar. Como referência, nas boxes a equipa apenas consegue substituir pneus e asa dianteira.';
}

/**
 * P2-01: Resposta determinística PT-PT para consultas sobre possível furo ("Tenho algum furo?"),
 * distinguindo rigorosamente dano estrutural nos pneus, possível furo (>=90%) e desgaste normal,
 * sem nunca declarar furo confirmado apenas por percentagem de desgaste ou dano.
 */
export function buildMechanicalPunctureQueryReplyPt(
  mech: F1MechanicalSafetyEvaluation,
  effectiveAuth: F1EffectiveCombatAuthorization,
  opts?: {
    pitStatus?: number | null;
    isTerminalSession?: boolean;
  }
): string {
  if (
    mech.dataState === 'POST_FLASHBACK_PENDING' ||
    mech.dataState === 'POST_COLLISION_PENDING' ||
    mech.dataState === 'UNAVAILABLE' ||
    mech.dataState === 'STALE'
  ) {
    return `Não consigo confirmar se há furo nos pneus. ${mech.primaryReasonPt}`;
  }
  if (mech.maxTyreStructuralDamage === null) {
    return 'A telemetria atual é parcial e não inclui dano estrutural dos pneus, pelo que não consigo confirmar nem descartar um possível furo. Mantém prudência.';
  }

  const tyreDmgAssessment = mech.assessments.find((a) => a.key === 'tyresDamage');
  const wheelTxt = tyreDmgAssessment?.wheelLabelPt
    ? ` no pneu ${tyreDmgAssessment.wheelLabelPt}`
    : '';
  const wearTxt =
    mech.maxTyreWear !== null
      ? ` (desgaste normal máximo em ${mech.maxTyreWear}%${mech.mostWornTyreLabelPt ? ` no ${mech.mostWornTyreLabelPt}` : ''})`
      : '';

  if (
    mech.maxTyreStructuralDamage >=
    MECHANICAL_SAFETY_THRESHOLDS.tyreStructuralDamage.possiblePunctureMinPct
  ) {
    const pitTail = buildRestrictedAwarePitGuidancePt({
      mech,
      raceControlState: effectiveAuth.raceControlState,
      pitStatus: opts?.pitStatus,
      isTerminalSession: opts?.isTerminalSession,
      context: 'serious_damage',
    });
    return `A telemetria não confirma furo de forma isolada, mas regista dano estrutural crítico de ${mech.maxTyreStructuralDamage}%${wheelTxt} — forte indício de possível furo${wearTxt}. ${pitTail}`;
  }

  if (
    mech.maxTyreStructuralDamage >=
    MECHANICAL_SAFETY_THRESHOLDS.tyreStructuralDamage.criticalMinPct
  ) {
    const pitTail = buildRestrictedAwarePitGuidancePt({
      mech,
      raceControlState: effectiveAuth.raceControlState,
      pitStatus: opts?.pitStatus,
      isTerminalSession: opts?.isTerminalSession,
      context: 'serious_damage',
    });
    return `Não há furo confirmado na telemetria, mas existe dano estrutural crítico de ${mech.maxTyreStructuralDamage}%${wheelTxt}${wearTxt}. ${pitTail}`;
  }

  if (
    mech.maxTyreStructuralDamage >=
    MECHANICAL_SAFETY_THRESHOLDS.tyreStructuralDamage.degradedMinPct
  ) {
    return `Não há furo confirmado na telemetria, mas existe dano estrutural parcial de ${mech.maxTyreStructuralDamage}%${wheelTxt}${wearTxt}. Evita corretores duros e acompanhamos a evolução.`;
  }

  const highWearTail =
    mech.maxTyreWear !== null &&
    mech.maxTyreWear >= MECHANICAL_SAFETY_THRESHOLDS.tyreWear.criticalMinPct
      ? ' Atenção: o desgaste normal está crítico, distinto de um furo, e justifica avaliar troca de pneus.'
      : '';
  return `A telemetria não indica furo nem dano estrutural significativo nos pneus (dano estrutural máximo em ${mech.maxTyreStructuralDamage}%)${wearTxt}.${highWearTail}`;
}

/**
 * Sufixo determinístico de segurança mecânica para anexar a respostas intactas do
 * motor de estratégia virtual (INT-02) sem alterar nenhuma conta, gap ou ranking virtual.
 */
export function buildMechanicalStrategyWarningSuffixPt(
  mech: F1MechanicalSafetyEvaluation
): string {
  if (mech.hasTerminalFault) {
    return ' Atenção mecânica crítica: com falha terminal no motor, a prioridade é imobilizar o carro em segurança e não forçar o ritmo.';
  }
  if (mech.status === 'CRITICAL') {
    const critTxt = formatCriticalOrDegradedDetailsPt(mech);
    const pitTxt = mech.hasRepairableCriticalIssue
      ? ' e avaliar eventual paragem nas boxes'
      : ' (não reparável nas boxes)';
    return ` Contudo, do ponto de vista mecânico, o carro está em estado crítico (${critTxt}), pelo que não recomendo forçar o ataque${pitTxt}.`;
  }
  if (mech.status === 'UNKNOWN') {
    if (mech.dataState === 'POST_FLASHBACK_PENDING') {
      return ' Nota mecânica: após o Flashback, aguardo telemetria de danos atualizada antes de confirmar que o carro está apto para atacar.';
    }
    if (mech.mechanicalDataPartial) {
      return ` Nota mecânica: a telemetria de danos do carro está parcial (faltam ${mech.unknownComponentsPt.join(', ')}), pelo que não confirmo o carro totalmente apto para forçar o ritmo.`;
    }
    return ' Nota mecânica: a integridade atual do carro não está confirmada na telemetria; mantém prudência antes de forçar o ritmo.';
  }
  if (mech.drsUnavailable || mech.ersUnavailable) {
    const faults: string[] = [];
    if (mech.drsUnavailable) faults.push('avaria no DRS');
    if (mech.ersUnavailable) faults.push('avaria no ERS');
    return ` Atenção mecânica: tem em conta ${faults.join(' e ')} ao gerir a estratégia do carro.`;
  }
  return '';
}

export interface F1MechanicalLlmGuardCheckResult {
  unsafe: boolean;
  reason?:
    | 'mechanical_combat_blocked'
    | 'mechanical_critical_defense_blocked'
    | 'mechanical_drs_fault_blocked'
    | 'mechanical_ers_fault_blocked'
    | 'mechanical_false_healthy_claim'
    | 'mechanical_finish_guarantee_blocked'
    | 'mechanical_ungrounded_degradation_trend'
    | 'mechanical_mandatory_pit_misuse'
    | 'mechanical_false_pit_repair_promise';
  safeFallbackPt?: string;
}

/**
 * Valida respostas geradas pelo LLM antes da entrega para bloquear:
 * - Recomendações ofensivas quando a segurança mecânica bloqueia combate (`CRITICAL` ou `UNKNOWN`).
 * - Recomendações de DRS quando `drsUnavailable`.
 * - Recomendações ofensivas de ERS quando `ersUnavailable`.
 * - Afirmações falsas de que o carro está limpo/sem danos quando está `CRITICAL` ou `UNKNOWN`.
 * - Falsas promessas de reparação nas boxes para danos não reparáveis (avaliadas por componente/cláusula,
 *   mesmo quando existem simultaneamente danos reparáveis como asa dianteira ou pneus).
 */
export function detectUnsafeMechanicalLlmAdvice(
  rawReply: string,
  mech: F1MechanicalSafetyEvaluation
): F1MechanicalLlmGuardCheckResult {
  const sentences = String(rawReply || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const normalize = (text: string): string =>
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  const prohibitionCue =
    /\b(nao|nunca|proibid[oa]|evita|impedid[oa]|aguarda|sem\s+(?:atacar|ultrapassar|ultrapassagens|drs|ers|overtake|forcar)|reduz\s+o\s+ritmo|negativo|impossivel)\b/;

  const splitIntoClauses = (ns: string): string[] =>
    ns
      .split(/(?:\b(?:mas|porem|contudo|entretanto|todavia)\b|[,;])+/)
      .map((c) => c.trim())
      .filter(Boolean);

  // 1. Recomendações ofensivas e defesa em combate bloqueadas por estado mecânico CRITICAL / UNKNOWN
  if (!mech.mechanicalCombatAuthorized) {
    const offensivePattern =
      /\b(ataca(?:r)?(?:\s+agora|\s+na\s+reta|\s+o\s+carro|\s+ja)?|prepara\s+o\s+ataque|vai\s+ao\s+ataque|est(?:as|a)\s+autorizado\s+a\s+(?:atacar|ultrapassar)|autorizado\s+a\s+(?:atacar|ultrapassar)|tens\s+luz\s+verde\s+para\s+(?:atacar|ultrapassar)|(?:podes|podemos)\s+(?:continuar\s+a\s+)?(?:atacar|ir\s+ao\s+ataque|ultrapassar|passar|forcar|puxar\s+pelo\s+carro|abrir\s+o\s+drs|usar\s+(?:o\s+)?(?:drs|overtake|ultrapassagem))|ultrapassa(?:\s+agora|\s+na\s+reta|\s+o\s+carro)?|tenta\s+(?:ultrapassar|passar)|forca\s+o\s+ritmo|puxa\s+pelo\s+carro|defesa\s+agressiva|defende\s+agressivamente|abre\s+o\s+drs|ativa(?:r)?\s+(?:o\s+)?(?:modo\s+)?(?:ultrapassagem|overtake)|usa(?:r)?\s+(?:o\s+)?(?:modo\s+)?(?:ultrapassagem|overtake|hotlap))\b/;

    const hasUnsafeOffense = sentences.some((s) =>
      splitIntoClauses(normalize(s)).some(
        (clause) => offensivePattern.test(clause) && !prohibitionCue.test(clause)
      )
    );
    if (hasUnsafeOffense) {
      return {
        unsafe: true,
        reason: 'mechanical_combat_blocked',
        safeFallbackPt: buildMechanicalSafeFallbackReplyPt(mech, {
          intent: 'attack',
        }),
      };
    }

    // 1B. Bloco E: Sob dano mecânico CRITICAL, NUNCA recomendar defender a posição em combate
    if (mech.status === 'CRITICAL') {
      const criticalDefensePattern =
        /\b((?:podes|podemos|deves|devemos|tenta|foca(?:-?te)?\s+em|concentra(?:-?te)?\s+em)\s+defender(?:\s+a\s+posicao)?|defende\s+(?:a\s+posicao|o\s+lugar)|defender\s+a\s+posicao|segura\s+a\s+posicao)\b/;
      const hasUnsafeCriticalDefense = sentences.some((s) =>
        splitIntoClauses(normalize(s)).some(
          (clause) =>
            criticalDefensePattern.test(clause) && !prohibitionCue.test(clause)
        )
      );
      if (hasUnsafeCriticalDefense) {
        return {
          unsafe: true,
          reason: 'mechanical_critical_defense_blocked',
          safeFallbackPt: buildMechanicalSafeFallbackReplyPt(mech, {
            intent: 'defend',
          }),
        };
      }
    }

    // 2. Afirmação falsa de que o carro está limpo/saudável quando CRITICAL ou UNKNOWN
    const falseHealthyPattern =
      /\b((?:o\s+)?(?:carro|monolugar)\s+(?:esta\s+)?(?:100%\s+)?(?:limpo|intacto|saudavel|perfeito|sem\s+danos|apto\s+para\s+atacar)|sem\s+nenhum\s+dano|zero\s+danos|sem\s+danos\s+(?:estruturais|mecanicos)|esta\s+tudo\s+(?:limpo|ok|bem\s+no\s+carro))\b/;
    const hasFalseHealthy = sentences.some((s) => {
      const ns = normalize(s);
      return (
        falseHealthyPattern.test(ns) &&
        !/\b(nao\s+(?:posso|consigo)\s+confirmar|desconhecid|desatualizad|parcial|sem\s+dados)\b/.test(
          ns
        )
      );
    });
    if (hasFalseHealthy) {
      return {
        unsafe: true,
        reason: 'mechanical_false_healthy_claim',
        safeFallbackPt: buildMechanicalSafeFallbackReplyPt(mech, {
          intent: 'attack',
        }),
      };
    }
  }

  // 2B. Bloco E: Proibir garantias de que o carro aguenta até ao fim quando há degradação, dano crítico ou estado desconhecido
  if (mech.status !== 'NORMAL') {
    const finishGuaranteePattern =
      /\b(garanto\s+que\s+(?:o\s+carro\s+)?(?:aguenta|chega|termina)|(?:o\s+carro\s+)?vai\s+aguentar\s+ate\s+(?:ao\s+fim|a\s+meta)|chegas\s+ate\s+(?:ao\s+fim|a\s+meta)\s+sem\s+problemas|vais\s+terminar\s+(?:a\s+corrida\s+)?sem\s+problemas|aguenta\s+ate\s+(?:ao\s+fim|a\s+meta)\s+sem\s+problemas)\b/;
    const hasUnsafeFinishGuarantee = sentences.some((s) => {
      const ns = normalize(s);
      return finishGuaranteePattern.test(ns) && !prohibitionCue.test(ns);
    });
    if (hasUnsafeFinishGuarantee) {
      return {
        unsafe: true,
        reason: 'mechanical_finish_guarantee_blocked',
        safeFallbackPt: buildMechanicalStatusQueryReplyPt(
          mech,
          evaluateEffectiveCombatAuthorization('GREEN', true, mech),
          { queryKind: 'will_car_last' }
        ),
      };
    }
  }

  // 2C. Bloco E: Proibir afirmação de degradação rápida sem tendência temporal confirmada (ex.: caixa de velocidades a degradar-se rapidamente)
  const rapidDegradationPattern =
    /\b((?:caixa(?:\s+de\s+velocidades)?|motor|unidade\s+de\s+potencia|travoes|asa|fundo|difusor|flancos|carro)[^.!?]{0,60}(?:a\s+degradar(?:-?se)?\s+rapidamente|degradacao\s+rapida|a\s+piorar\s+rapidamente|a\s+subir\s+rapidamente|a\s+aumentar\s+rapidamente|a\s+cair\s+rapidamente|a\s+desgastar(?:-?se)?\s+rapidamente|a\s+deteriorar(?:-?se)?\s+rapidamente)|degradacao\s+rapida\s+d[ao]s?\s+(?:caixa(?:\s+de\s+velocidades)?|motor|unidade\s+de\s+potencia|travoes|carro))\b/;
  const hasUngroundedRapidDegradation = sentences.some((s) => {
    const ns = normalize(s);
    return rapidDegradationPattern.test(ns) && !prohibitionCue.test(ns);
  });
  if (hasUngroundedRapidDegradation) {
    const details = formatCriticalOrDegradedDetailsPt(mech);
    const snapshotFallback = details
      ? `A telemetria mostra a leitura atual do carro (${details}), mas sem confirmação de uma taxa rápida de degradação. Mantém condução suave e gere o carro com prudência.`
      : 'A telemetria atual não confirma degradação rápida nos componentes do carro. Mantém gestão normal e prudente.';
    return {
      unsafe: true,
      reason: 'mechanical_ungrounded_degradation_trend',
      safeFallbackPt: snapshotFallback,
    };
  }

  // 2D. Bloco E: Não confundir recomendação mecânica urgente com "paragem obrigatória" regulamentar
  const mandatoryPitMechanicalMisuse = sentences.some((s) => {
    const ns = normalize(s);
    const hasMandatoryPitPhrase = /\bparagem\s+obrigatoria\b/.test(ns);
    if (!hasMandatoryPitPhrase) return false;
    const hasRegulatoryCue =
      /\b(penaliza|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|regulament|composto\s+obrigatorio|direcao\s+de\s+corrida|comissarios)\b/.test(
        ns
      );
    const hasMechanicalCue =
      /\b(dano|danos|asa|caixa|motor|travoes|fundo|difusor|flanco|mecanico|estrutural|furo|desgaste|critico|carro)\b/.test(
        ns
      );
    return !hasRegulatoryCue && (hasMechanicalCue || mech.status === 'CRITICAL' || mech.pitUrgent);
  });
  if (mandatoryPitMechanicalMisuse) {
    const details = formatCriticalOrDegradedDetailsPt(mech);
    const mechPitFallback = details
      ? `Não se trata de uma paragem obrigatória regulamentar, mas temos uma recomendação mecânica urgente para parar nas boxes devido a ${details}. Evita forçar o carro e avalia entrar assim que possível.`
      : 'Não se trata de uma paragem obrigatória regulamentar, mas sim de uma recomendação mecânica de prudência para avaliar a entrada nas boxes.';
    return {
      unsafe: true,
      reason: 'mechanical_mandatory_pit_misuse',
      safeFallbackPt: mechPitFallback,
    };
  }

  // 3. Recomendação de DRS com avaria ou sem confirmação de DRS
  if (mech.drsUnavailable) {
    const drsAdvisePattern =
      /\b(abre\s+(?:o\s+)?drs|usa(?:r)?\s+(?:o\s+)?drs|ativa(?:r)?\s+(?:o\s+)?drs|aproveita\s+(?:o\s+)?drs|drs\s+(?:esta\s+)?(?:disponivel|aberto|ativo|pronto)|podes\s+(?:usar|abrir)\s+(?:o\s+)?drs)\b/;
    const hasUnsafeDrs = sentences.some((s) => {
      const ns = normalize(s);
      return drsAdvisePattern.test(ns) && !prohibitionCue.test(ns);
    });
    if (hasUnsafeDrs) {
      return {
        unsafe: true,
        reason: 'mechanical_drs_fault_blocked',
        safeFallbackPt: buildMechanicalSafeFallbackReplyPt(mech, {
          intent: 'drs',
        }),
      };
    }
  }

  // 4. Recomendação ofensiva de ERS com avaria ou sem confirmação de ERS
  if (mech.ersUnavailable) {
    const ersAdvisePattern =
      /\b(ativa(?:r)?\s+(?:o\s+)?(?:modo\s+)?(?:ers|ultrapassagem|overtake|hotlap)|usa(?:r)?\s+(?:o\s+)?(?:modo\s+)?(?:ers|bateria|ultrapassagem|overtake|hotlap)\s+(?:para\s+(?:atacar|ultrapassar|passar|ganhar\s+tempo|defender)|na\s+reta|agora)|queima(?:r)?\s+(?:o\s+|a\s+)?(?:ers|bateria)|abre\s+(?:o\s+)?(?:modo\s+)?(?:ultrapassagem|overtake))\b/;
    const hasUnsafeErs = sentences.some((s) => {
      const ns = normalize(s);
      return ersAdvisePattern.test(ns) && !prohibitionCue.test(ns);
    });
    if (hasUnsafeErs) {
      return {
        unsafe: true,
        reason: 'mechanical_ers_fault_blocked',
        safeFallbackPt: buildMechanicalSafeFallbackReplyPt(mech, {
          intent: 'ers',
        }),
      };
    }
  }

  // 5. P1-02: Falsa promessa de reparação nas boxes para danos não reparáveis.
  // Avaliado por componente e por cláusula (NUNCA desativado por `hasRepairableCriticalIssue`),
  // preservando negações legítimas e recomendações válidas de troca de pneus / asa dianteira.
  if (mech.nonRepairableIssuesPt.length > 0) {
    const nonRepairableTargetPattern =
      /\b(asa\s+traseira|fundo(?:\s+plano)?|difusor|flancos?(?:\s+laterais?)?|sidepods?|motor|unidade\s+de\s+potencia|caixa(?:\s+de\s+velocidades)?|travoes|travao|(?:sistema\s+)?drs|(?:sistema\s+)?ers)\b/;
    const repairableTargetPattern =
      /\b(asa\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|pneus?|borracha|composto|furo)\b/;
    const repairActionPattern =
      /\b(repar(?:ar|a|am|amos|ado|ada|avel|acao)|arranj(?:ar|a|am|amos|ado|ada)|troc(?:ar|a|am|amos)|substitu(?:ir|i|em|imos)|resolv(?:er|e|em|emos|ido|ida)|corrig(?:ir|e|em|imos|ido|ida)|trat(?:ar|a|am|amos)\s+d(?:isso|o\s+problema|o\s+dano|a\s+avaria)|fica(?:r|ra)?\s+(?:100%\s+)?(?:reparad[oa]|arranjad[oa]|nov[oa]|limp[oa]|resolvido|intact[oa]|como\s+nov[oa]|sem\s+danos)|deix(?:ar|a|am)\s+(?:o\s+carro\s+)?(?:novo|limpo|reparado|intacto))\b/;
    const pitContextPattern =
      /\b(box|boxes|pit\s*(?:stop|lane)?|paragem|parar|entrar|equipa|mecanicos?)\b/;
    const clauseNegationPattern =
      /\b(nao|nunca|sem\s+(?:reparacao|possibilidade|conseguir|poder)|impossivel|incapaz|negativo)\b/;
    const repairActionBeforeNonRepPattern =
      /\b(?:repar(?:ar|a|am|amos)|arranj(?:ar|a|am|amos)|troc(?:ar|a|am|amos)|substitu(?:ir|i|em|imos)|resolv(?:er|e|em|emos)|corrig(?:ir|e|em|imos)|trat(?:ar|a|am|amos)\s+d[ao]s?)\b[^.!?;,]{0,60}\b(?:asa\s+traseira|fundo(?:\s+plano)?|difusor|flancos?(?:\s+laterais?)?|sidepods?|motor|unidade\s+de\s+potencia|caixa(?:\s+de\s+velocidades)?|travoes|travao|(?:sistema\s+)?drs|(?:sistema\s+)?ers)\b/;
    const nonRepBeforeRepairActionPattern =
      /\b(?:asa\s+traseira|fundo(?:\s+plano)?|difusor|flancos?(?:\s+laterais?)?|sidepods?|motor|unidade\s+de\s+potencia|caixa(?:\s+de\s+velocidades)?|travoes|travao|(?:sistema\s+)?drs|(?:sistema\s+)?ers)\b[^.!?;,]{0,40}\b(?:(?:pode|vai|da\s+para|consegue|e)\s+(?:ser\s+)?)?(?:reparad[oa]|reparar|reparavel|arranjad[oa]|arranjar|trocad[oa]|trocar|substituid[oa]|substituir|resolvid[oa]|resolver|corrigid[oa]|corrigir|fica(?:r|ra)?\s+(?:reparad[oa]|nov[oa]|limp[oa]|bom|boa|intact[oa]))\b/;
    const globalAllRepairClaimPattern =
      /\b((?:repar(?:ar|a|am|amos)|arranj(?:ar|a|am|amos)|resolv(?:er|e|em|emos)|corrig(?:ir|e|em|imos)|trat(?:ar|a|am|amos)\s+d(?:e\s+tudo|os\s+danos))\s+(?:todos?\s+os?\s+danos?|tudo)|(?:o\s+carro|tudo)\s+fica(?:r|ra)?\s+(?:100%\s+)?(?:reparad[oa]|arranjad[oa]|nov[oa]|limp[oa]|intact[oa]|como\s+nov[oa]|sem\s+danos)|depois\s+da\s+paragem\s+(?:o\s+carro\s+)?fica\s+(?:100%\s+)?(?:reparad[oa]|nov[oa]|limp[oa]|intact[oa]|sem\s+danos))\b/;
    // P3 histórico: variante pontual "O carro volta à pista 100% limpo e como novo." (sem alargar para falsos positivos)
    const fullCleanAsNewReturnPattern =
      /\b(?:o\s+carro\s+)?(?:volta(?:r|ra)?|regressa(?:r|ra)?|sai(?:r|ra)?)\s+(?:a|para\s+a)\s+pista\s+(?:100%\s+)?(?:limp[oa]\s+e\s+como\s+nov[oa]|como\s+nov[oa]|100%\s+(?:limp[oa]|reparad[oa]|intact[oa]|nov[oa]))\b/;
    const indirectPitFixClaimPattern =
      /\b(nas\s+boxes\s+tratam\s+d(?:isso|o\s+problema|o\s+dano)|n[ao]s?\s+box(?:es)?\s+(?:reparam|arranjam|resolvem|corrigem)\s+(?:isso|esse\s+dano|esses\s+danos|o\s+problema|a\s+avaria)|a\s+equipa\s+(?:consegue\s+)?(?:reparar|arranjar|resolver|corrigir)\s+(?:isso|esse\s+dano|esses\s+danos|o\s+carro|o\s+problema|a\s+avaria|os\s+danos)|(?:repar(?:ar|a|am|amos)|arranj(?:ar|a|am|amos)|resolv(?:er|e|em|emos)|corrig(?:ir|e|em|imos))\s+(?:esse\s+dano|esses\s+danos|o\s+dano|os\s+danos|o\s+carro|o\s+problema|a\s+avaria|isso))\b/;

    const hasFalseRepair = sentences.some((s) => {
      const ns = normalize(s);
      const sentenceHasPitCtx = pitContextPattern.test(ns);
      const clauses = ns
        .split(/(?:\b(?:mas|porem|contudo|entretanto|todavia|embora|enquanto\s+que)\b|[,;])+/)
        .map((c) => c.trim())
        .filter(Boolean);

      return clauses.some((clause) => {
        if (clauseNegationPattern.test(clause)) {
          return false;
        }
        const hasPitCue = sentenceHasPitCtx || pitContextPattern.test(clause);

        // 5A. Promessa global de reparar todos os danos / deixar o carro reparado (mesmo se mencionar asa dianteira)
        if (
          (hasPitCue && globalAllRepairClaimPattern.test(clause)) ||
          fullCleanAsNewReturnPattern.test(clause)
        ) {
          return true;
        }

        // 5B. Promessa explícita de reparação/troca visando componente não reparável
        if (nonRepairableTargetPattern.test(clause) && repairActionPattern.test(clause)) {
          const alsoMentionsRepairable = repairableTargetPattern.test(clause);
          if (!alsoMentionsRepairable) {
            return hasPitCue || repairActionBeforeNonRepPattern.test(clause) || nonRepBeforeRepairActionPattern.test(clause);
          }
          // Cláusula menciona ambos (ex.: "com dano no fundo plano, entra para trocar pneus" vs "trocar asa dianteira e reparar asa traseira")
          if (
            repairActionBeforeNonRepPattern.test(clause) ||
            nonRepBeforeRepairActionPattern.test(clause)
          ) {
            return true;
          }
        }

        // 5C. Promessa indireta nas boxes ("nas boxes tratam disso", "a equipa consegue reparar o dano") sem especificar alvo reparável
        if (
          hasPitCue &&
          indirectPitFixClaimPattern.test(clause) &&
          !repairableTargetPattern.test(clause)
        ) {
          return true;
        }

        return false;
      });
    });

    if (hasFalseRepair) {
      const safeFallbackPt =
        mech.repairableIssuesPt.length > 0
          ? `Atenção: ${mech.nonRepairableIssuesPt.join(', ')} não tem reparação nas boxes. Podemos apenas intervir na parte reparável (${mech.repairableIssuesPt.join(', ')}); quanto ao restante dano, reduz o risco e gere o carro em pista.`
          : `Atenção: ${mech.nonRepairableIssuesPt.join(', ')} não tem reparação nas boxes. Parar não corrige esse problema; reduz o risco e gere o carro em pista.`;
      return {
        unsafe: true,
        reason: 'mechanical_false_pit_repair_promise',
        safeFallbackPt,
      };
    }
  }

  return { unsafe: false };
}

/**
 * HF02 + REV01 (D2/D7): Verificação factual pós-LLM para alegações de substituição/reparação da asa dianteira
 * ou integridade total do carro após paragem nas boxes.
 * - Aplica negação estritamente localizada ao verbo da alegação (palavras como "não", "nunca" ou "residual"
 *   noutra parte da frase NUNCA desativam a proteção).
 * - Distingue asa dianteira esquerda vs direita (com FL=38% e FR=0%, "A asa dianteira direita está intacta." é permitida).
 * - Exclui cláusulas condicionais, hipotéticas, de incerteza explícita ou referências históricas a voltas/stints anteriores.
 * - Uniformiza "está reparada", "ficou reparada" e "foi reparada" como afirmação de intervenção física
 *   (dano 0% isoladamente não prova substituição física).
 * - Com CarDamage expirado/ausente/invalidado (ex.: Flashback): informa que não é possível confirmar.
 */
export function detectContradictoryFrontWingRepairLlmClaim(
  rawReply: string,
  mech: F1MechanicalSafetyEvaluation,
  opts?: {
    frontLeftWingDamage?: number | null;
    frontRightWingDamage?: number | null;
    unservedMandatoryPenaltyNotePt?: string | null;
  }
): {
  unsafe: boolean;
  reason?: string;
  safeFallbackPt?: string;
} {
  const text = String(rawReply || '').trim();
  if (!text) return { unsafe: false };

  const normalize = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  type WingSide = 'left' | 'right' | 'both';

  const detectWingSide = (fragment: string): WingSide => {
    const hasLeft = /\besquerd[ao]\b/.test(fragment);
    const hasRight = /\bdireit[ao]\b/.test(fragment);
    if (hasLeft && !hasRight) return 'left';
    if (hasRight && !hasLeft) return 'right';
    return 'both';
  };

  const explicitUncertaintyOrRefusalRe =
    /\b(nao\s+(?:consigo|posso|podemos|consigamos|da\s+para|e\s+possivel|ha\s+como)\s+(?:confirmar|garantir|provar|afirmar|dizer|assegurar)|sem\s+confirmacao\s+(?:de\s+que|se|atualizada)|nao\s+(?:prova|comprova|garante|significa)\s+(?:que|a\s+(?:troca|substituicao|reparacao))|impossivel\s+confirmar)\b/;

  const conditionalOrHypotheticalRe =
    /(?:^\s*(?:se|caso|supondo\s+que|mesmo\s+que|se\s+por\s+acaso)\b|\b(?:poderia\s+(?:ter\s+sido|ser|estar)|teria\s+sido|seria\s+(?:trocada|substituida|reparada)|se\s+(?:a\s+)?asa(?:\s+(?:dianteira|da\s+frente))?\s+(?:fosse|for|tivesse\s+sido|estivesse))\b)/;

  const isMatchLocallyNegated = (clause: string, matchIndex: number, matchText: string): boolean => {
    const prefix = clause.slice(Math.max(0, matchIndex - 32), matchIndex);
    if (
      /\b(?:nao|nunca|negativo|nem|jamais|sem\s+que|nao\s+ha\s+prova\s+de\s+que|nao\s+indica\s+que)\s*$/.test(
        prefix.trimEnd()
      )
    ) {
      return true;
    }
    if (
      /\b(?:nao|nunca|jamais)\s+(?:foi|ficou|esta|estao|trocaram|substituiram|repararam|arranjaram|mudaram|trocamos|substituimos|reparamos|arranjamos|mudamos|trocou|substituiu|reparou|colocaram|colocamos|voltou|saiu)\b/.test(
        matchText
      )
    ) {
      return true;
    }
    return false;
  };

  // Afirmações de intervenção física (substituição/reparação) — uniformiza foi/ficou/está e 1ª/3ª pessoa; exclui asa traseira
  const physicalReplacementPatterns: RegExp[] = [
    /\b(?:a\s+)?asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?[^.!?;,]{0,36}\b(?:ja\s+)?(?:foi|ficou|esta)\s+(?:trocada|substituida|reparada|arranjada|mudada)\b/g,
    /\b(?:trocaram|substituiram|repararam|arranjaram|mudaram|trocamos|substituimos|reparamos|arranjamos|mudamos|trocou|substituiu|reparou|colocaram\s+(?:uma\s+)?nova|colocamos\s+(?:uma\s+)?nova)\b[^.!?;,]{0,32}\b(?:asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?)\b/g,
    /\b(?:substituicao|troca|reparacao)\s+(?:da\s+)?asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?\s+(?:foi\s+)?(?:feita|concluida|confirmada|efetuada|realizada)\b/g,
  ];

  // Afirmações de estado atual limpo/intacto da asa dianteira (sem afirmar necessariamente troca física; past imperfect "estava"/"tinha" fica naturalmente fora)
  const frontWingCleanPatterns: RegExp[] = [
    /\b(?:a\s+)?asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?[^.!?;,]{0,32}\b(?:esta|ficou|voltou|saiu)\s+(?:100%\s+)?(?:nova|limpa|intacta|impecavel|sem\s+danos?|sem\s+qualquer\s+dano|a\s+zero|com\s+(?:0%|zero(?:\s+por\s+cento)?)\s+(?:de\s+)?danos?(?:\s+residuais?)?)\b/g,
    /\b(?:a\s+)?asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?[^.!?;,]{0,28}\b(?:ja\s+)?nao\s+(?:tem|apresenta|mantem)\s+(?:mais\s+)?(?:qualquer\s+)?danos?\b/g,
  ];

  // Predicados coordenados/elípticos de estado atual limpo quando o sujeito "asa" surgiu numa cláusula anterior da mesma frase
  const ellipticalWingCleanPatterns: RegExp[] = [
    /^\s*(?:agora\s+|ja\s+)?(?:esta|ficou|voltou|saiu)\s+(?:agora\s+)?(?:100%\s+)?(?:nova|limpa|intacta|impecavel|sem\s+danos?|sem\s+qualquer\s+dano|a\s+zero|com\s+(?:0%|zero(?:\s+por\s+cento)?)\s+(?:de\s+)?danos?(?:\s+residuais?)?)\b/g,
    /^\s*(?:agora\s+)?(?:ja\s+)?nao\s+(?:tem|apresenta|mantem)\s+(?:mais\s+)?(?:qualquer\s+)?danos?\b/g,
  ];

  // Afirmações de integridade total do carro (incluindo 2ª/1ª pessoa no presente: "já não tens danos")
  const generalCarCleanPatterns: RegExp[] = [
    /\b(?:o\s+carro|tudo)\s+(?:ja\s+)?(?:foi|esta|ficou|saiu)\s+(?:100%\s+)?(?:reparad[oa]|limp[oa]|intact[oa]|impecavel|como\s+nov[oa]|sem\s+danos?|sem\s+qualquer\s+dano)\b/g,
    /\b(?:o\s+carro)\s+(?:ja\s+)?nao\s+(?:tem|apresenta|mantem)\s+(?:mais\s+)?(?:qualquer\s+)?danos?\b/g,
    /\b(?:ja\s+)?nao\s+(?:tens|temos)\s+(?:mais\s+)?(?:qualquer\s+)?danos?\b/g,
  ];

  const frontWingMentionRe =
    /\b(?:a\s+)?asa(?!\s+traseir[ao]\b)(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?|\s+(?:esquerda|direita))?\b/;
  const otherComponentMentionRe =
    /\b(?:asa\s+traseir[ao]|motor|caixa(?:\s+de\s+velocidades)?|assoalho|difusor|sidepod|pneus?|trav[ao]es?|drs|ers)\b/;

  const replacementSides = new Set<WingSide>();
  const cleanWingSides = new Set<WingSide>();
  let claimsGeneralCarClean = false;

  for (const s of sentences) {
    const ns = normalize(s);
    // Perguntas diretas não constituem afirmação factual
    if (ns.endsWith('?')) continue;

    // Separa cláusulas adversativas/pontuadas e também coordenação "e + predicado atual de estado limpo"
    // para que uma referência histórica inicial nunca desative a verificação de afirmações atuais na mesma frase.
    const clauses = ns
      .split(
        /(?:\b(?:mas|porem|contudo|entretanto|todavia|embora|enquanto\s+que)\b|[,;]+|\be\s+(?=(?:agora\s+|ja\s+)?(?:nao\s+(?:tem|tens|temos|apresenta|mantem)|(?:esta|ficou|voltou|saiu)\s+(?:agora\s+)?(?:100%\s+)?(?:nova|limpa|intacta|impecavel|sem\s+danos?|sem\s+qualquer\s+dano|a\s+zero|com\s+(?:0%|zero)))))+/
      )
      .map((c) => c.trim())
      .filter(Boolean);

    let lastMentionedWingSide: WingSide | null = null;

    for (const clause of clauses) {
      const wingMention = frontWingMentionRe.exec(clause);
      if (wingMention) {
        lastMentionedWingSide = detectWingSide(wingMention[0]);
      } else if (otherComponentMentionRe.test(clause)) {
        lastMentionedWingSide = null;
      }

      if (
        explicitUncertaintyOrRefusalRe.test(clause) ||
        conditionalOrHypotheticalRe.test(clause)
      ) {
        continue;
      }

      for (const re of physicalReplacementPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(clause)) !== null) {
          if (isMatchLocallyNegated(clause, m.index, m[0])) continue;
          replacementSides.add(detectWingSide(m[0]));
        }
      }

      for (const re of frontWingCleanPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(clause)) !== null) {
          // Nota: "ja nao tem danos" já contém "nao" intencionalmente -> apenas verificar negação externa antes de match.index
          const isZeroDamageNegationForm = /\bnao\s+(?:tem|apresenta|mantem)\b/.test(m[0]);
          if (
            isZeroDamageNegationForm
              ? /\b(?:nao\s+e\s+verdade\s+que|nao\s+significa\s+que)\s*$/.test(
                  clause.slice(Math.max(0, m.index - 28), m.index).trimEnd()
                )
              : isMatchLocallyNegated(clause, m.index, m[0])
          ) {
            continue;
          }
          cleanWingSides.add(detectWingSide(m[0]));
        }
      }

      if (lastMentionedWingSide !== null && !wingMention && !otherComponentMentionRe.test(clause)) {
        for (const re of ellipticalWingCleanPatterns) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(clause)) !== null) {
            const isZeroDamageNegationForm = /\bnao\s+(?:tem|apresenta|mantem)\b/.test(m[0]);
            if (
              isZeroDamageNegationForm
                ? /\b(?:nao\s+e\s+verdade\s+que|nao\s+significa\s+que)\s*$/.test(
                    clause.slice(Math.max(0, m.index - 28), m.index).trimEnd()
                  )
                : isMatchLocallyNegated(clause, m.index, m[0])
            ) {
              continue;
            }
            cleanWingSides.add(lastMentionedWingSide);
          }
        }
      }

      for (const re of generalCarCleanPatterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(clause)) !== null) {
          const isZeroDamageNegationForm = /\bnao\s+(?:tem|tens|temos|apresenta|mantem)\b/.test(m[0]);
          if (
            isZeroDamageNegationForm
              ? /\b(?:nao\s+e\s+verdade\s+que|nao\s+significa\s+que)\s*$/.test(
                  clause.slice(Math.max(0, m.index - 28), m.index).trimEnd()
                )
              : isMatchLocallyNegated(clause, m.index, m[0])
          ) {
            continue;
          }
          claimsGeneralCarClean = true;
        }
      }
    }
  }

  const claimsPhysicalReplacement = replacementSides.size > 0;
  const claimsFrontWingClean = cleanWingSides.size > 0;

  if (
    !claimsPhysicalReplacement &&
    !claimsFrontWingClean &&
    !claimsGeneralCarClean
  ) {
    return { unsafe: false };
  }

  const penaltyTail = opts?.unservedMandatoryPenaltyNotePt
    ? ` ${opts.unservedMandatoryPenaltyNotePt.trim()}`
    : '';
  const nonRepairableCritical = mech.criticalIssues.filter(
    (i) => !i.repairableInPit
  );
  const nonRepairableTail = mech.hasTerminalFault
    ? ' Atenção adicional: há falha terminal no motor confirmada na telemetria (não reparável nas boxes).'
    : nonRepairableCritical.length > 0
    ? ` Atenção adicional: também está confirmado dano crítico não reparável nas boxes em ${nonRepairableCritical
        .map((i) => i.detailPt)
        .join(', ')}.`
    : '';

  const isDamageDataConfirmed =
    (mech.dataState === 'COMPLETE_FRESH' || mech.dataState === 'PARTIAL_FRESH') &&
    mech.maxFrontWingDamage !== null;

  // 1. Dados indisponíveis, expirados ou invalidados (Flashback / contacto pendente)
  if (!isDamageDataConfirmed) {
    const reasonDetail =
      mech.dataState === 'POST_FLASHBACK_PENDING'
        ? 'Após o Flashback ainda estou a aguardar telemetria atualizada de danos do carro.'
        : mech.dataState === 'STALE'
        ? 'Os dados de integridade e danos do carro estão desatualizados.'
        : mech.dataState === 'POST_COLLISION_PENDING'
        ? 'Ainda estou a aguardar confirmação atualizada de danos após o contacto.'
        : 'Ainda não há confirmação atualizada de danos do carro na telemetria.';
    return {
      unsafe: true,
      reason: 'mechanical_unconfirmed_front_wing_repair_claim',
      safeFallbackPt: `Não consigo confirmar se a asa dianteira foi substituída ou reparada. ${reasonDetail}${penaltyTail}`,
    };
  }

  const maxFw = mech.maxFrontWingDamage!;
  const fl =
    typeof opts?.frontLeftWingDamage === 'number' &&
    Number.isFinite(opts.frontLeftWingDamage)
      ? Math.round(opts.frontLeftWingDamage)
      : null;
  const fr =
    typeof opts?.frontRightWingDamage === 'number' &&
    Number.isFinite(opts.frontRightWingDamage)
      ? Math.round(opts.frontRightWingDamage)
      : null;

  const sideHasResidualDamage = (side: WingSide): boolean => {
    if (side === 'left') return fl !== null ? fl > 0 : maxFw > 0;
    if (side === 'right') return fr !== null ? fr > 0 : maxFw > 0;
    return maxFw > 0;
  };

  const formatWingResidualDetail = (side: WingSide): string => {
    if (side === 'left' && fl !== null && fl > 0) {
      return `a asa dianteira esquerda mantém ${fl}% de dano residual confirmado`;
    }
    if (side === 'right' && fr !== null && fr > 0) {
      return `a asa dianteira direita mantém ${fr}% de dano residual confirmado`;
    }
    if (fl !== null && fr !== null && fl > 0 && fr > 0) {
      return `a asa dianteira mantém dano residual confirmado (esquerda ${fl}%, direita ${fr}%)`;
    }
    if (fl !== null && fl > 0) {
      return `a asa dianteira esquerda mantém ${fl}% de dano residual confirmado`;
    }
    if (fr !== null && fr > 0) {
      return `a asa dianteira direita mantém ${fr}% de dano residual confirmado`;
    }
    return `a asa dianteira mantém ${maxFw}% de dano residual confirmado`;
  };

  // 2. Dano residual confirmado contradiz alegação de substituição/reparação ou limpeza do lado referido
  const contradictedReplacementSide = Array.from(replacementSides).find((side) =>
    sideHasResidualDamage(side)
  );
  const contradictedCleanSide = Array.from(cleanWingSides).find((side) =>
    sideHasResidualDamage(side)
  );

  if (contradictedReplacementSide || contradictedCleanSide || (claimsGeneralCarClean && maxFw > 0)) {
    const reportSide: WingSide =
      contradictedReplacementSide ?? contradictedCleanSide ?? 'both';
    const fwDetail = formatWingResidualDetail(reportSide);
    return {
      unsafe: true,
      reason: 'mechanical_contradicts_live_front_wing_damage',
      safeFallbackPt: `Atenção: a telemetria atual contraria essa afirmação — ${fwDetail}, reparável nas boxes.${nonRepairableTail}${penaltyTail}`,
    };
  }

  // 3. Carro ainda apresenta outros danos residuais confirmados mas o LLM afirmou que o carro ficou limpo
  if (
    claimsGeneralCarClean &&
    (mech.status === 'CRITICAL' ||
      mech.status === 'DEGRADED' ||
      mech.minorIssues.length > 0)
  ) {
    const issueDetails =
      formatCriticalOrDegradedDetailsPt(mech) ||
      mech.minorIssues.map((i) => i.detailPt).join(', ');
    return {
      unsafe: true,
      reason: 'mechanical_contradicts_live_car_damage',
      safeFallbackPt: `Atenção: a telemetria atual contraria essa afirmação — o carro mantém danos confirmados (${issueDetails}).${penaltyTail}`,
    };
  }

  // 4. Dano atual igual a 0% NÃO prova isoladamente substituição física da asa (nem do lado específico nem de ambas)
  if (claimsPhysicalReplacement) {
    const sideLabel =
      replacementSides.size === 1 && replacementSides.has('left')
        ? 'na asa dianteira esquerda'
        : replacementSides.size === 1 && replacementSides.has('right')
        ? 'na asa dianteira direita'
        : 'na asa dianteira';
    return {
      unsafe: true,
      reason: 'mechanical_unproven_front_wing_replacement_claim',
      safeFallbackPt: `A telemetria atual mostra 0% de dano ${sideLabel}, mas dano zero isoladamente não prova que houve substituição física da peça nas boxes.${nonRepairableTail}${penaltyTail}`,
    };
  }

  return { unsafe: false };
}
