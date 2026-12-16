/**
 * J.A.R.V.I.S. — STARK OS — F1.6-B (INT-05: RACE CONTROL INTELLIGENCE)
 *
 * Camada determinística e pura de interpretação avançada da Direção de Corrida (Race Control).
 * Reutiliza integralmente `F1RaceControlState`, `F1SafetyCarStatus` e as autorizações oficiais
 * (`combatStrategyAuthorized`, `raceControlCombatAuthorized`, `mechanicalCombatAuthorized`,
 * `drsOffensiveAuthorized`, `ersOffensiveAuthorized`) sem criar um segundo sistema concorrente.
 *
 * Regras absolutas:
 * - Nunca inventar bandeiras, abertura/fecho de boxes ou vantagens garantidas de paragem.
 * - Distinguir rigorosamente estado CONFIRMED, INFERRED e UNKNOWN (fail-closed).
 * - Distinguir SC_RETURNING, VSC_ENDING, RESTART_PENDING e GREEN/RESTART_CONFIRMED.
 * - Mapear restrições de bandeira amarela por setor sem generalizar indevidamente uma amarela local.
 * - Português de Portugal (PT-PT); utilizar sempre "carro" (nunca "monolugar").
 */

export type F1RaceControlCanonicalState =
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

export type F1RaceControlDetailedState =
  | 'GREEN'
  | 'RESTART_CONFIRMED'
  | 'BLUE_FLAG'
  | 'YELLOW_LOCAL'
  | 'YELLOW_WIDESPREAD'
  | 'RED_FLAG'
  | 'FULL_SAFETY_CAR'
  | 'SC_RETURNING'
  | 'VIRTUAL_SAFETY_CAR'
  | 'VSC_ENDING'
  | 'RESTART_PENDING'
  | 'FORMATION_LAP'
  | 'TERMINAL_FINISHED'
  | 'TERMINAL_RETIRED'
  | 'TERMINAL_DISQUALIFIED'
  | 'TERMINAL_DNF'
  | 'TERMINAL_CHEQUERED'
  | 'TERMINAL_SESSION_ENDED'
  | 'SESSION_INACTIVE'
  | 'UNKNOWN';

export type F1RaceControlConfidence = 'CONFIRMED' | 'INFERRED' | 'UNKNOWN';

export type F1RaceControlUnknownReason =
  | 'flashback_invalidation'
  | 'scar_contradiction'
  | 'session_stale_or_missing'
  | 'lap_stale_or_missing'
  | 'car_status_stale_or_missing'
  | 'unconfirmed_state'
  | null;

export interface F1RaceControlMarshalZoneInput {
  zoneStart: number;
  zoneFlag: number; // -1 = inválido/desconhecido, 0 = nenhuma, 1 = verde, 2 = azul, 3 = amarela
}

export interface F1RaceControlSectorAnalysis {
  sectorLocalizationConfirmed: boolean;
  playerSector: 1 | 2 | 3 | null;
  yellowSectors: Array<1 | 2 | 3>;
  blueSectors: Array<1 | 2 | 3>;
  yellowZoneCount: number;
  totalZoneCount: number;
  widespreadYellow: boolean;
  playerInYellowZone: boolean;
  playerInYellowSector: boolean;
  playerHasBlueFlag: boolean;
}

export interface F1NeutralizationPitAssessment {
  applicable: boolean;
  regime: 'FULL_SAFETY_CAR' | 'SC_RETURNING' | 'VIRTUAL_SAFETY_CAR' | 'VSC_ENDING' | null;
  recommendation:
    | 'URGENT_BOX'
    | 'CONSIDER_BOX'
    | 'STAY_OUT'
    | 'INSUFFICIENT_DATA'
    | 'NOT_APPLICABLE';
  factorsPt: string[];
  summaryPt: string;
}

export interface F1RaceControlIntelligenceInput {
  canonicalState: F1RaceControlCanonicalState;
  sessionLifecycleState:
    | 'INACTIVE'
    | 'ACTIVE'
    | 'CHEQUERED'
    | 'PLAYER_FINISHED'
    | 'SESSION_ENDED';
  playerResultStatus: number; // 2=ACTIVE, 3=FINISHED, 4=DNF, 5=DSQ, 6=NOT_CLASSIFIED, 7=RETIRED
  safetyCarStatus: number; // 0=NONE, 1=FULL_SC, 2=VSC, 3=FORMATION
  scarSafetyCarType: number | null;
  scarEventType: number | null; // 0=Deployed, 1=Returning/Ending, 2=Returned, 3=Resume
  restartPending: boolean;
  redFlagActive: boolean;
  raceStateInvalidatedByFlashback: boolean;
  scarContradictionActive: boolean;
  sessionFresh: boolean;
  lapFresh: boolean;
  carStatusFresh: boolean;
  carDamageFresh: boolean;
  vehicleFiaFlags: number | null; // -1=invalid, 0=none, 1=green, 2=blue, 3=yellow, 4=red
  vehicleFiaFlagSessionCoherent: boolean;
  marshalZones: F1RaceControlMarshalZoneInput[];
  trackLength: number | null;
  playerLapDistance: number | null;
  playerSectorZeroBased: number | null; // 0, 1, 2
  playerInLocalYellowZone: boolean;
  lastConfirmedRestartAtMs: number;
  nowMs: number;
  // Dados confirmados do próprio carro para avaliação condicional de boxes sob neutralização
  pitStatus: number | null;
  maxTyreWear: number | null;
  tyresAgeLaps: number | null;
  remainingLaps: number | null;
  fuelRemainingLaps: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  penaltiesSec: number | null;
  repairableMechanicalIssuesPt: string[];
  criticalMechanicalRisk: boolean;
  // Autorizações efetivas já calculadas pelo motor central
  combatStrategyAuthorized: boolean;
  raceControlCombatAuthorized: boolean;
  mechanicalCombatAuthorized: boolean;
  drsOffensiveAuthorized: boolean;
  ersOffensiveAuthorized: boolean;
}

export interface F1RaceControlIntelligenceReport {
  canonicalState: F1RaceControlCanonicalState;
  detailedState: F1RaceControlDetailedState;
  confidence: F1RaceControlConfidence;
  unknownReason: F1RaceControlUnknownReason;
  isNeutralized: boolean;
  isVscEnding: boolean;
  isScReturning: boolean;
  isRestartRecentlyConfirmed: boolean;
  combatStrategyAuthorized: boolean;
  raceControlCombatAuthorized: boolean;
  mechanicalCombatAuthorized: boolean;
  drsOffensiveAuthorized: boolean;
  ersOffensiveAuthorized: boolean;
  sectors: F1RaceControlSectorAnalysis;
  neutralizationPit: F1NeutralizationPitAssessment;
  labelPt: string;
}

function mapTrackFractionToSector(frac: number): 1 | 2 | 3 {
  const f = ((frac % 1) + 1) % 1;
  if (f < 1 / 3) return 1;
  if (f < 2 / 3) return 2;
  return 3;
}

export function analyzeF1MarshalZoneSectors(params: {
  sessionFresh: boolean;
  lapFresh: boolean;
  carStatusFresh: boolean;
  marshalZones: F1RaceControlMarshalZoneInput[];
  trackLength: number | null;
  playerLapDistance: number | null;
  playerSectorZeroBased: number | null;
  vehicleFiaFlags: number | null;
  vehicleFiaFlagSessionCoherent: boolean;
  playerInLocalYellowZone: boolean;
}): F1RaceControlSectorAnalysis {
  const playerSector: 1 | 2 | 3 | null =
    params.lapFresh &&
    params.playerSectorZeroBased !== null &&
    params.playerSectorZeroBased >= 0 &&
    params.playerSectorZeroBased <= 2
      ? ((params.playerSectorZeroBased + 1) as 1 | 2 | 3)
      : params.lapFresh &&
        params.trackLength !== null &&
        params.trackLength > 200 &&
        params.playerLapDistance !== null &&
        Number.isFinite(params.playerLapDistance)
      ? mapTrackFractionToSector(params.playerLapDistance / params.trackLength)
      : null;

  const yellowSet = new Set<1 | 2 | 3>();
  const blueSet = new Set<1 | 2 | 3>();
  let yellowZoneCount = 0;
  let validZoneCount = 0;

  if (params.sessionFresh && Array.isArray(params.marshalZones)) {
    for (const z of params.marshalZones) {
      if (!Number.isFinite(z.zoneStart) || z.zoneStart < 0 || z.zoneStart > 1) {
        continue;
      }
      if (z.zoneFlag === -1) continue;
      validZoneCount++;
      const sec = mapTrackFractionToSector(z.zoneStart);
      if (z.zoneFlag === 3) {
        yellowZoneCount++;
        yellowSet.add(sec);
      } else if (z.zoneFlag === 2) {
        blueSet.add(sec);
      }
    }
  }

  const yellowSectors = Array.from(yellowSet).sort((a, b) => a - b);
  const blueSectors = Array.from(blueSet).sort((a, b) => a - b);

  // Bandeira amarela generalizada só é confirmada quando existem >= 3 zonas válidas
  // e todos os 3 setores (ou >= 75% das zonas válidas) exibem bandeira amarela.
  const widespreadYellow =
    params.sessionFresh &&
    validZoneCount >= 3 &&
    (yellowSectors.length === 3 || yellowZoneCount / validZoneCount >= 0.75);

  const playerHasRedFlag = Boolean(
    params.carStatusFresh &&
      params.vehicleFiaFlagSessionCoherent &&
      params.vehicleFiaFlags === 4
  );

  const playerHasBlueFlag = Boolean(
    !playerHasRedFlag &&
      ((params.carStatusFresh &&
        params.vehicleFiaFlagSessionCoherent &&
        params.vehicleFiaFlags === 2) ||
        (playerSector !== null &&
          blueSet.has(playerSector) &&
          !params.playerInLocalYellowZone))
  );

  const playerInYellowSector = Boolean(
    playerSector !== null && yellowSet.has(playerSector)
  );

  return {
    sectorLocalizationConfirmed: params.sessionFresh && validZoneCount > 0,
    playerSector,
    yellowSectors,
    blueSectors,
    yellowZoneCount,
    totalZoneCount: validZoneCount,
    widespreadYellow,
    playerInYellowZone: params.playerInLocalYellowZone,
    playerInYellowSector,
    playerHasBlueFlag,
  };
}

export function evaluateNeutralizationPitOpportunity(
  input: F1RaceControlIntelligenceInput,
  regime: F1NeutralizationPitAssessment['regime']
): F1NeutralizationPitAssessment {
  if (!regime) {
    return {
      applicable: false,
      regime: null,
      recommendation: 'NOT_APPLICABLE',
      factorsPt: [],
      summaryPt: '',
    };
  }

  const regimeLabel =
    regime === 'FULL_SAFETY_CAR'
      ? 'Safety Car'
      : regime === 'SC_RETURNING'
      ? 'recolha do Safety Car'
      : regime === 'VSC_ENDING'
      ? 'encerramento do Safety Car Virtual'
      : 'Safety Car Virtual';

  if (input.pitStatus !== null && input.pitStatus > 0) {
    return {
      applicable: true,
      regime,
      recommendation: 'STAY_OUT',
      factorsPt: ['carro já na via das boxes'],
      summaryPt: `Já estás na via das boxes sob ${regimeLabel}. Conclui o serviço em segurança e respeita o limite de velocidade.`,
    };
  }

  const factors: string[] = [];
  const hasTyreWear = input.carDamageFresh && input.maxTyreWear !== null;
  const hasRepairable = input.carDamageFresh && input.repairableMechanicalIssuesPt.length > 0;
  const hasUnservedStopPen =
    input.lapFresh &&
    ((input.unservedDriveThroughPens ?? 0) > 0 || (input.unservedStopGoPens ?? 0) > 0);
  const hasTimePen = input.lapFresh && (input.penaltiesSec ?? 0) > 0;
  const hasRemainingLaps = input.sessionFresh && input.lapFresh && input.remainingLaps !== null;
  const hasFuel = input.carStatusFresh && input.fuelRemainingLaps !== null;

  if (hasRepairable) {
    factors.push(`danos reparáveis (${input.repairableMechanicalIssuesPt.join(', ')})`);
  }
  if (hasTyreWear) {
    factors.push(`desgaste máximo de pneus em ${Math.round(input.maxTyreWear!)}%`);
  }
  if (hasUnservedStopPen) {
    const dt = input.unservedDriveThroughPens ?? 0;
    const sg = input.unservedStopGoPens ?? 0;
    const penParts: string[] = [];
    if (dt > 0) penParts.push(`${dt} Drive-Through`);
    if (sg > 0) penParts.push(`${sg} Stop-and-Go`);
    factors.push(`penalização pendente nas boxes (${penParts.join(' e ')})`);
  } else if (hasTimePen) {
    factors.push(`penalização temporal acumulada de ${input.penaltiesSec}s`);
  }
  if (hasRemainingLaps) {
    factors.push(`${input.remainingLaps} ${input.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`);
  }
  if (hasFuel && input.fuelRemainingLaps! < 0) {
    factors.push(`margem de combustível negativa (${input.fuelRemainingLaps!.toFixed(1).replace('.', ',')} voltas)`);
  }

  // Sem dados mínimos de pneus/danos nem voltas, nunca afirmar vantagem de paragem!
  if (!hasTyreWear && !hasRepairable && !input.criticalMechanicalRisk && !hasUnservedStopPen) {
    return {
      applicable: true,
      regime,
      recommendation: 'INSUFFICIENT_DATA',
      factorsPt: factors,
      summaryPt: `Sob ${regimeLabel}, não tenho dados frescos suficientes de desgaste de pneus ou danos para avaliar com segurança se compensa parar nas boxes. Mantém o ritmo de neutralização e confirma as condições em pista.`,
    };
  }

  // 1. Paragem urgente: risco mecânico crítico reparável ou desgaste severo (>= 72%)
  if ((input.criticalMechanicalRisk && hasRepairable) || (hasTyreWear && input.maxTyreWear! >= 72)) {
    const endingWarning =
      regime === 'SC_RETURNING' || regime === 'VSC_ENDING'
        ? ' Atenção: a neutralização está a terminar, pelo que a janela pode fechar rapidamente.'
        : '';
    return {
      applicable: true,
      regime,
      recommendation: 'URGENT_BOX',
      factorsPt: factors,
      summaryPt: `Sob ${regimeLabel}, avalia seriamente parar nas boxes assim que for seguro e permitido em pista: ${factors.join('; ')}. Não consigo garantir a perda exata de tempo nas boxes nem que a entrada esteja regulamentarmente aberta, pelo que confirma a indicação no jogo.${endingWarning}`,
    };
  }

  // 2. Janela condicional a avaliar (desgaste moderado-alto >= 42% ou danos reparáveis ou penalização temporal + voltas suficientes)
  if (
    regime !== 'VSC_ENDING' &&
    ((hasTyreWear && input.maxTyreWear! >= 42 && (!hasRemainingLaps || input.remainingLaps! >= 3)) ||
      hasRepairable)
  ) {
    const endingCaution =
      regime === 'SC_RETURNING'
        ? ' Como o Safety Car já está a regressar às boxes, confirma no jogo se ainda tens margem antes do relançamento.'
        : '';
    const penNote = hasUnservedStopPen
      ? ' Tem em conta que existe Drive-Through ou Stop-and-Go pendente; confirma no jogo as regras de cumprimento sob neutralização.'
      : hasTimePen
      ? ` Lembra-te de que uma paragem pode incluir o cumprimento dos ${input.penaltiesSec}s de penalização temporal.`
      : '';
    return {
      applicable: true,
      regime,
      recommendation: 'CONSIDER_BOX',
      factorsPt: factors,
      summaryPt: `Sob ${regimeLabel}, pode existir uma janela condicional de paragem a considerar (${factors.join('; ')}). Como não tenho perda exata de tempo nas boxes nem confirmação de pista de boxes aberta, não posso garantir ganho líquido — decide conforme o tráfego e as indicações do jogo.${penNote}${endingCaution}`,
    };
  }

  // 3. Continuar em pista (pneus frescos / poucas voltas / VSC a terminar sem urgência)
  const vscEndNote =
    regime === 'VSC_ENDING'
      ? ' O Safety Car Virtual está em fase de encerramento, o que reduz fortemente a margem para parar.'
      : '';
  return {
    applicable: true,
    regime,
    recommendation: 'STAY_OUT',
    factorsPt: factors,
    summaryPt: `Com os dados confirmados do nosso carro (${factors.join('; ')}), não há indicação clara de urgência para parar sob ${regimeLabel}.${vscEndNote} Mantém a posição, controla o delta e prepara os pneus para o relançamento.`,
  };
}

export function evaluateF1RaceControlIntelligence(
  input: F1RaceControlIntelligenceInput
): F1RaceControlIntelligenceReport {
  const sectors = analyzeF1MarshalZoneSectors({
    sessionFresh: input.sessionFresh,
    lapFresh: input.lapFresh,
    carStatusFresh: input.carStatusFresh,
    marshalZones: input.marshalZones,
    trackLength: input.trackLength,
    playerLapDistance: input.playerLapDistance,
    playerSectorZeroBased: input.playerSectorZeroBased,
    vehicleFiaFlags: input.vehicleFiaFlags,
    vehicleFiaFlagSessionCoherent: input.vehicleFiaFlagSessionCoherent,
    playerInLocalYellowZone: input.playerInLocalYellowZone,
  });

  const isVscEnding =
    input.canonicalState === 'SAFETY_CAR_RETURNING' &&
    (input.safetyCarStatus === 2 || input.scarSafetyCarType === 2);
  const isScReturning =
    input.canonicalState === 'SAFETY_CAR_RETURNING' && !isVscEnding;

  const isRestartRecentlyConfirmed =
    input.canonicalState === 'GREEN' &&
    input.lastConfirmedRestartAtMs > 0 &&
    input.nowMs - input.lastConfirmedRestartAtMs >= 0 &&
    input.nowMs - input.lastConfirmedRestartAtMs <= 12000;

  let detailedState: F1RaceControlDetailedState = 'UNKNOWN';
  let confidence: F1RaceControlConfidence = 'CONFIRMED';
  let unknownReason: F1RaceControlUnknownReason = null;

  if (input.canonicalState === 'SESSION_INACTIVE') {
    detailedState = 'SESSION_INACTIVE';
    confidence = 'UNKNOWN';
  } else if (input.canonicalState === 'SESSION_TERMINAL') {
    if (input.playerResultStatus === 5) {
      detailedState = 'TERMINAL_DISQUALIFIED';
    } else if (input.playerResultStatus === 7) {
      detailedState = 'TERMINAL_RETIRED';
    } else if (input.playerResultStatus === 4) {
      detailedState = 'TERMINAL_DNF';
    } else if (input.playerResultStatus === 3 || input.sessionLifecycleState === 'PLAYER_FINISHED') {
      detailedState = 'TERMINAL_FINISHED';
    } else if (input.sessionLifecycleState === 'CHEQUERED') {
      detailedState = 'TERMINAL_CHEQUERED';
    } else {
      detailedState = 'TERMINAL_SESSION_ENDED';
    }
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'RED_FLAG') {
    detailedState = 'RED_FLAG';
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'UNKNOWN') {
    detailedState = 'UNKNOWN';
    confidence = 'UNKNOWN';
    if (input.raceStateInvalidatedByFlashback) {
      unknownReason = 'flashback_invalidation';
    } else if (input.scarContradictionActive) {
      unknownReason = 'scar_contradiction';
    } else if (!input.sessionFresh) {
      unknownReason = 'session_stale_or_missing';
    } else if (!input.lapFresh) {
      unknownReason = 'lap_stale_or_missing';
    } else if (!input.carStatusFresh) {
      unknownReason = 'car_status_stale_or_missing';
    } else {
      unknownReason = 'unconfirmed_state';
    }
  } else if (input.canonicalState === 'FORMATION_LAP') {
    detailedState = 'FORMATION_LAP';
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'FULL_SAFETY_CAR') {
    detailedState = 'FULL_SAFETY_CAR';
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'VIRTUAL_SAFETY_CAR') {
    detailedState = 'VIRTUAL_SAFETY_CAR';
    confidence = 'CONFIRMED';
  } else if (isVscEnding) {
    detailedState = 'VSC_ENDING';
    confidence = 'CONFIRMED';
  } else if (isScReturning) {
    detailedState = 'SC_RETURNING';
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'RESTART_PENDING') {
    detailedState = 'RESTART_PENDING';
    confidence = input.scarEventType === 2 ? 'CONFIRMED' : 'INFERRED';
  } else if (input.canonicalState === 'YELLOW_LOCAL') {
    detailedState = sectors.widespreadYellow ? 'YELLOW_WIDESPREAD' : 'YELLOW_LOCAL';
    confidence = 'CONFIRMED';
  } else if (input.canonicalState === 'GREEN') {
    if (sectors.playerHasBlueFlag) {
      detailedState = 'BLUE_FLAG';
      confidence = 'CONFIRMED';
    } else if (isRestartRecentlyConfirmed) {
      detailedState = 'RESTART_CONFIRMED';
      confidence = 'CONFIRMED';
    } else {
      detailedState = 'GREEN';
      confidence = 'CONFIRMED';
    }
  }

  const neutralizationRegime: F1NeutralizationPitAssessment['regime'] =
    detailedState === 'FULL_SAFETY_CAR'
      ? 'FULL_SAFETY_CAR'
      : detailedState === 'SC_RETURNING'
      ? 'SC_RETURNING'
      : detailedState === 'VIRTUAL_SAFETY_CAR'
      ? 'VIRTUAL_SAFETY_CAR'
      : detailedState === 'VSC_ENDING'
      ? 'VSC_ENDING'
      : null;

  const isNeutralized =
    neutralizationRegime !== null ||
    detailedState === 'RESTART_PENDING' ||
    detailedState === 'RED_FLAG';

  const neutralizationPit = evaluateNeutralizationPitOpportunity(
    input,
    neutralizationRegime
  );

  const labelPt = getDetailedRaceControlLabelPt(detailedState);

  return {
    canonicalState: input.canonicalState,
    detailedState,
    confidence,
    unknownReason,
    isNeutralized,
    isVscEnding,
    isScReturning,
    isRestartRecentlyConfirmed,
    combatStrategyAuthorized: input.combatStrategyAuthorized,
    raceControlCombatAuthorized: input.raceControlCombatAuthorized,
    mechanicalCombatAuthorized: input.mechanicalCombatAuthorized,
    drsOffensiveAuthorized: input.drsOffensiveAuthorized,
    ersOffensiveAuthorized: input.ersOffensiveAuthorized,
    sectors,
    neutralizationPit,
    labelPt,
  };
}

export function getDetailedRaceControlLabelPt(
  detailed: F1RaceControlDetailedState
): string {
  switch (detailed) {
    case 'GREEN':
      return 'Bandeira verde';
    case 'RESTART_CONFIRMED':
      return 'Relançamento autorizado (bandeira verde)';
    case 'BLUE_FLAG':
      return 'Bandeira azul';
    case 'YELLOW_LOCAL':
      return 'Bandeira amarela local';
    case 'YELLOW_WIDESPREAD':
      return 'Bandeira amarela generalizada';
    case 'RED_FLAG':
      return 'Bandeira vermelha';
    case 'FULL_SAFETY_CAR':
      return 'Safety Car em pista';
    case 'SC_RETURNING':
      return 'Safety Car a recolher às boxes';
    case 'VIRTUAL_SAFETY_CAR':
      return 'Safety Car Virtual (VSC)';
    case 'VSC_ENDING':
      return 'Safety Car Virtual em encerramento';
    case 'RESTART_PENDING':
      return 'Relançamento pendente';
    case 'FORMATION_LAP':
      return 'Volta de formação';
    case 'TERMINAL_FINISHED':
      return 'Corrida concluída';
    case 'TERMINAL_RETIRED':
      return 'Abandono registado';
    case 'TERMINAL_DISQUALIFIED':
      return 'Desclassificação registada';
    case 'TERMINAL_DNF':
      return 'Não concluído (DNF)';
    case 'TERMINAL_CHEQUERED':
      return 'Bandeira de xadrez';
    case 'TERMINAL_SESSION_ENDED':
      return 'Sessão terminada';
    case 'SESSION_INACTIVE':
      return 'Sessão inativa';
    case 'UNKNOWN':
    default:
      return 'Direção de corrida por confirmar';
  }
}

export function buildRaceControlStatusQueryReplyPt(
  report: F1RaceControlIntelligenceReport
): string {
  const { detailedState, sectors, unknownReason } = report;

  if (detailedState === 'RED_FLAG') {
    return 'Bandeira vermelha ativa: a corrida está suspensa pela direção de corrida. Reduz a velocidade e segue as instruções oficiais em pista.';
  }
  if (detailedState === 'FULL_SAFETY_CAR') {
    return 'Estamos sob Safety Car em pista. Ultrapassagens proibidas; respeita o delta, mantém a posição e conserva energia para o relançamento.';
  }
  if (detailedState === 'SC_RETURNING') {
    return 'O Safety Car está a recolher às boxes, mas a bandeira verde ainda não foi confirmada. Mantém a posição e prepara pneus e travões para o relançamento.';
  }
  if (detailedState === 'VIRTUAL_SAFETY_CAR') {
    return 'Estamos sob Safety Car Virtual. Mantém o delta positivo, conserva a posição e poupa energia e pneus.';
  }
  if (detailedState === 'VSC_ENDING') {
    return 'O Safety Car Virtual está em fase de encerramento, mas a bandeira verde ainda não foi confirmada. Mantém o delta positivo e aguarda o sinal oficial antes de atacar.';
  }
  if (detailedState === 'RESTART_PENDING') {
    return 'Relançamento pendente: a neutralização está a terminar, mas ainda não há confirmação oficial de bandeira verde. Mantém a posição até ao sinal verde.';
  }
  if (detailedState === 'YELLOW_WIDESPREAD') {
    return 'Bandeira amarela generalizada em pista nos vários setores. É proibido ultrapassar; levanta o pé e mantém a posição até confirmação de pista livre.';
  }
  if (detailedState === 'YELLOW_LOCAL') {
    const secInfo =
      sectors.yellowSectors.length > 0
        ? ` no ${sectors.yellowSectors.length === 1 ? `Setor ${sectors.yellowSectors[0]}` : `Setores ${sectors.yellowSectors.join(', ')}`}`
        : ' na tua zona';
    return `Bandeira amarela local confirmada${secInfo}. É proibido ultrapassar nesta zona; mantém a posição até sair do setor restrito.`;
  }
  if (detailedState === 'FORMATION_LAP') {
    return 'Estamos em volta de formação. Mantém a posição e aquece pneus e travões antes de alinhar na grelha.';
  }
  if (detailedState === 'BLUE_FLAG') {
    return 'Bandeira azul ativa para o nosso carro: prepara-te para facilitar a passagem ao carro mais rápido em segurança, mantendo o controlo da trajetória.';
  }
  if (detailedState === 'RESTART_CONFIRMED') {
    const mechNote = !report.mechanicalCombatAuthorized
      ? ' Contudo, o estado mecânico do carro restringe o combate agressivo.'
      : '';
    return `Relançamento confirmado com bandeira verde! Pista livre para ritmo de corrida.${mechNote}`;
  }
  if (detailedState === 'GREEN') {
    const distantYellows = sectors.yellowSectors.filter(
      (s) => s !== sectors.playerSector
    );
    const distantNote =
      distantYellows.length > 0
        ? ` Atenção: há bandeira amarela localizada no ${distantYellows.length === 1 ? `Setor ${distantYellows[0]}` : `Setores ${distantYellows.join(', ')}`}, fora da tua zona atual.`
        : '';
    const mechNote = !report.mechanicalCombatAuthorized
      ? ' Atenção: embora a pista esteja em verde, o estado mecânico do carro limita o ataque.'
      : !report.ersOffensiveAuthorized
      ? ' Nota: há indisponibilidade de ERS para uso ofensivo.'
      : !report.drsOffensiveAuthorized
      ? ' Nota: há avaria de DRS confirmada.'
      : '';
    return `Bandeira verde confirmada na tua zona.${distantNote}${mechNote}`;
  }
  if (detailedState.startsWith('TERMINAL_')) {
    return `${report.labelPt}. Não há regime de combate ativo em pista.`;
  }

  const reasonPt =
    unknownReason === 'flashback_invalidation'
      ? ' após Flashback recente'
      : unknownReason === 'scar_contradiction'
      ? ' devido a transição de Safety Car ainda em reconciliação'
      : ' por falta de pacotes frescos de direção de corrida';
  return `O estado da direção de corrida está temporariamente por confirmar${reasonPt}. Por segurança, mantém a posição e evita ultrapassagens até confirmação de bandeira verde.`;
}
