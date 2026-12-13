import type {
  F1RaceControlState,
  F1ResolvedOpponentEntry,
  F1StrategicFactsSnapshot,
} from './f1TelemetryEngine';

// ============================================================================
// J.A.R.V.I.S. — STARK OS | F1.6-A INT-02 — VIRTUAL RACE STRATEGY ENGINE
// Motor determinístico puro (sem efeitos secundários, sem caches independentes,
// sem chamadas Gemini, sem polling/timers/listeners) para classificação virtual
// condicionada e análise estratégica de corrida sobre telemetria real F1.
// ============================================================================

export const VIRTUAL_STRATEGY_TIE_EPSILON_SEC = 0.0005;

export type VirtualStrategyAvailability =
  | 'complete'
  | 'partial'
  | 'partial_player_unknown'
  | 'ambiguous_positions'
  | 'flashback_pending'
  | 'unavailable_or_stale';

export type VirtualEntryExclusionReason =
  | 'retired_or_inactive'
  | 'finished'
  | 'lapped'
  | 'unconfirmed_lap_relation'
  | 'ambiguous_position'
  | 'missing_gap'
  | 'missing_time_penalty'
  | 'missing_leader_reference';

export interface VirtualSanctionAlert {
  carIdx: number;
  isPlayer: boolean;
  carPosition: number;
  label: string;
  unservedDriveThroughPens: number;
  unservedStopGoPens: number;
  pitStopShouldServePen: number | null;
  summaryPt: string;
}

export interface VirtualStandingEntry {
  carIdx: number;
  isPlayer: boolean;
  actualPosition: number;
  name: string | null;
  abbreviation: string | null;
  nameAvailable: boolean;
  label: string;
  currentLapNum: number | null;
  lapsBehindLeader: number;
  relativeTimeToLeaderSec: number;
  timePenaltySec: number;
  virtualRelativeTimeSec: number;
  virtualRank: number;
  virtualDeltaToVirtualLeaderSec: number;
  virtualDeltaToPlayerSec: number | null;
  isTiedVirtually: boolean;
  tiedWithCarIdxs: number[];
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  hasPendingBoxSanction: boolean;
  boxSanctionUnknown: boolean;
  penaltiesComplete: boolean;
}

export interface VirtualExcludedEntry {
  carIdx: number;
  isPlayer: boolean;
  actualPosition: number;
  label: string;
  currentLapNum: number | null;
  lapsBehindLeader: number | null;
  relativeTimeToLeaderSec: number | null;
  timePenaltySec: number | null;
  minPossibleVirtualTimeSec: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  hasPendingBoxSanction: boolean;
  reason: VirtualEntryExclusionReason;
  canPotentiallyAffectPlayer: boolean;
}

export interface VirtualPositionRange {
  min: number;
  max: number;
}

export interface VirtualHeadToHeadComparison {
  target: VirtualStandingEntry | null;
  targetExcluded: VirtualExcludedEntry | null;
  comparable: boolean;
  playerAheadVirtually: boolean | null;
  isExactTie: boolean;
  /**
   * Margem positiva (> 0) = jogador à frente virtualmente;
   * valor negativo (< 0) = jogador atrás virtualmente;
   * 0 = empate exato; null = não comparável.
   */
  marginSec: number | null;
  playerHasPendingBoxSanction: boolean;
  targetHasPendingBoxSanction: boolean;
  playerBoxSanctionUnknown?: boolean;
  targetBoxSanctionUnknown?: boolean;
  reasonIfNotComparablePt: string | null;
}

export interface F1VirtualRaceStrategyEvaluation {
  sessionUID: string;
  nowMs: number;
  dataAvailability: VirtualStrategyAvailability;
  localComparisonValid: boolean;
  globalCoverageComplete: boolean;
  positionSecured: boolean;
  actualPosition: number | null;
  virtualPosition: number | null;
  virtualPositionRange: VirtualPositionRange | null;
  playerVirtualTimeSec: number | null;
  playerRelativeTimeToLeaderSec: number | null;
  playerTimePenaltySec: number | null;
  playerHasPendingBoxSanction: boolean;
  playerBoxSanctionUnknown: boolean;
  playerPenaltiesUnknown: boolean;
  playerLapsBehindLeader: number;
  playerLapRelationUnconfirmed: boolean;
  leadLapNum: number | null;
  comparableStandings: VirtualStandingEntry[];
  virtualLeader: VirtualStandingEntry | null;
  nearestVirtualThreat: VirtualStandingEntry | null;
  nearestVirtualCarAhead: VirtualStandingEntry | null;
  nearestVirtualCarBehind: VirtualStandingEntry | null;
  relevantOpponents: VirtualStandingEntry[];
  /** Margem temporal positiva para o adversário virtual imediatamente atrás (ou 0 em empate). */
  virtualMarginSec: number | null;
  /** Défice temporal positivo face ao líder virtual (0 se jogador é líder virtual ou em empate). */
  deficitToVirtualLeaderSec: number | null;
  /** Défice temporal positivo face ao P3 virtual (para consultas de pódio). */
  deficitToVirtualPodiumSec: number | null;
  /** Margem temporal positiva face ao P4 virtual (quando o jogador está no top 3 virtual). */
  marginOverVirtualP4Sec: number | null;
  isTiedWithVirtualLeader: boolean;
  isTiedWithNearestThreat: boolean;
  isVirtuallyInPodium: boolean | null;
  unresolvedSanctions: VirtualSanctionAlert[];
  potentiallyRelevantUnknowns: VirtualExcludedEntry[];
  distantIncompleteOpponents: VirtualExcludedEntry[];
  lappedEntries: VirtualExcludedEntry[];
  finishedEntries: VirtualExcludedEntry[];
  retiredEntries: VirtualExcludedEntry[];
  ambiguousEntries: VirtualExcludedEntry[];
  hasAmbiguousPositions: boolean;
  ambiguousPositions: number[];
  projectionLimitations: string[];
  raceControlState: F1RaceControlState;
  combatAuthorized: boolean;
}

export type VirtualStrategyQueryKind =
  | 'win_chance'
  | 'virtual_position'
  | 'virtual_leader'
  | 'biggest_threat'
  | 'required_margin'
  | 'podium_chance'
  | 'head_to_head';

function roundSec3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function formatVirtualSecPt(val: number): string {
  if (!Number.isFinite(val)) return '0,0';
  const absVal = Math.abs(val);
  const rounded3 = Math.round(absVal * 1000) / 1000;
  const fixed3 = rounded3.toFixed(3);
  if (fixed3.endsWith('00')) {
    return rounded3.toFixed(1).replace('.', ',');
  }
  if (fixed3.endsWith('0')) {
    return rounded3.toFixed(2).replace('.', ',');
  }
  return fixed3.replace('.', ',');
}

function formatDriverLabel(
  entry: Pick<
    F1ResolvedOpponentEntry,
    'isPlayer' | 'nameAvailable' | 'name' | 'carPosition'
  >
): string {
  if (entry.isPlayer) return 'Jogador';
  if (entry.nameAvailable && entry.name) return entry.name;
  return `P${entry.carPosition}`;
}

function formatBoxSanctionSummaryPt(dt: number, sg: number): string {
  const parts: string[] = [];
  if (dt > 0) {
    parts.push(
      `${dt} ${dt === 1 ? 'Drive-Through por cumprir' : 'Drive-Throughs por cumprir'}`
    );
  }
  if (sg > 0) {
    parts.push(
      `${sg} ${sg === 1 ? 'Stop and Go por cumprir' : 'Stop and Go por cumprir'}`
    );
  }
  return parts.join(' e ');
}

function formatPlayerPenaltyPartsPt(
  penSec: number | null,
  dt: number | null,
  sg: number | null
): string[] {
  const parts: string[] = [];
  if (dt !== null && dt > 0) {
    parts.push(
      `${dt} ${dt === 1 ? 'Drive-Through por cumprir' : 'Drive-Throughs por cumprir'}`
    );
  }
  if (sg !== null && sg > 0) {
    parts.push(
      `${sg} ${sg === 1 ? 'Stop and Go por cumprir' : 'Stop and Go por cumprir'}`
    );
  }
  if (penSec !== null && penSec > 0) {
    parts.push(`${penSec} segundos de penalização`);
  }
  return parts;
}

function formatMissingBoxFieldsPt(
  dt: number | null,
  sg: number | null
): string {
  if (dt === null && sg === null) return 'Drive-Through e Stop and Go';
  if (dt === null) return 'Drive-Through';
  if (sg === null) return 'Stop and Go';
  return '';
}

type CompetitiveLapRelationKind =
  | 'same_competitive_lap'
  | 'lap_boundary_same_lap'
  | 'genuinely_lapped'
  | 'unconfirmed_lap_relation';

interface CompetitiveLapRelationResult {
  kind: CompetitiveLapRelationKind;
  effectiveLapsBehind: number | null;
}

/**
 * Resolve a relação competitiva de voltas entre um carro e a referência da frente da corrida
 * sem inventar comprimento de pista nem limiares temporais arbitrários.
 *
 * Identidade exata independente do comprimento L > 0 do circuito (com lapDistance ∈ [0, L)):
 *   progresso(líder) - progresso(carro) = (leadLap - carLap) * L + (leadDist - carDist) >= L
 *   <=> (leadLap - carLap) + (leadDist - carDist) / L >= 1
 *
 * - rawLapDiff === 0 -> sempre na mesma volta competitiva (0 voltas de atraso).
 * - rawLapDiff >= 2 -> matematicamente dobrado em pelo menos (rawLapDiff - 1) >= 1 voltas.
 * - rawLapDiff === 1 ->
 *     * sem lapDistance válida (>= 0 e finita) em ambos, ou ambos exatamente 0 -> relação não confirmada;
 *     * leadDist < carDist -> o líder cruzou a meta antes do carro (mesma volta competitiva);
 *     * leadDist >= carDist (com leadDist > 0) -> matematicamente >= 1 volta completa de atraso (genuinamente dobrado).
 */
function resolveCompetitiveLapRelation(
  entry: F1ResolvedOpponentEntry,
  leadRefCarIdx: number | null,
  leadLapNum: number | null,
  leadLapDist: number | null
): CompetitiveLapRelationResult {
  if (leadRefCarIdx !== null && entry.carIdx === leadRefCarIdx) {
    return { kind: 'same_competitive_lap', effectiveLapsBehind: 0 };
  }
  if (
    leadLapNum === null ||
    entry.currentLapNum === null ||
    entry.currentLapNum < 1
  ) {
    return { kind: 'unconfirmed_lap_relation', effectiveLapsBehind: null };
  }

  const rawLapDiff = leadLapNum - entry.currentLapNum;
  if (rawLapDiff === 0) {
    return { kind: 'same_competitive_lap', effectiveLapsBehind: 0 };
  }
  if (rawLapDiff < 0) {
    return { kind: 'unconfirmed_lap_relation', effectiveLapsBehind: null };
  }

  const hasValidLeadDist =
    leadLapDist !== null && Number.isFinite(leadLapDist) && leadLapDist >= 0;
  const hasValidCarDist =
    entry.lapDistance !== null &&
    Number.isFinite(entry.lapDistance) &&
    entry.lapDistance >= 0;

  if (rawLapDiff >= 2) {
    const exactLaps =
      hasValidLeadDist && hasValidCarDist
        ? (leadLapDist as number) >= (entry.lapDistance as number)
          ? rawLapDiff
          : rawLapDiff - 1
        : rawLapDiff - 1;
    return {
      kind: 'genuinely_lapped',
      effectiveLapsBehind: Math.max(1, exactLaps),
    };
  }

  // rawLapDiff === 1: fronteira crítica da linha de meta
  if (!hasValidLeadDist || !hasValidCarDist) {
    return { kind: 'unconfirmed_lap_relation', effectiveLapsBehind: null };
  }
  if (
    (leadLapDist as number) === 0 &&
    (entry.lapDistance as number) === 0
  ) {
    return { kind: 'unconfirmed_lap_relation', effectiveLapsBehind: null };
  }
  if ((leadLapDist as number) < (entry.lapDistance as number)) {
    return { kind: 'lap_boundary_same_lap', effectiveLapsBehind: 0 };
  }
  return { kind: 'genuinely_lapped', effectiveLapsBehind: 1 };
}

function formatFinishedEntryBriefPt(entry: VirtualExcludedEntry): string {
  const posTxt = `P${entry.actualPosition}`;
  const penParts = formatPlayerPenaltyPartsPt(
    entry.timePenaltySec,
    entry.unservedDriveThroughPens,
    entry.unservedStopGoPens
  );
  if (entry.timePenaltySec === null) {
    const boxExtra = penParts.length > 0 ? `, ${penParts.join(' e ')}` : '';
    return `${entry.label} (${posTxt}, penalizações de tempo não confirmadas${boxExtra})`;
  }
  if (penParts.length > 0) {
    return `${entry.label} (${posTxt}, ${penParts.join(' e ')} confirmados)`;
  }
  const missingBox = formatMissingBoxFieldsPt(
    entry.unservedDriveThroughPens,
    entry.unservedStopGoPens
  );
  if (missingBox) {
    return `${entry.label} (${posTxt}, 0 segundos de tempo confirmados, ${missingBox} não confirmado)`;
  }
  return `${entry.label} (${posTxt}, 0 segundos de penalização confirmados)`;
}

function resolveRelativeTimeToLeaderSec(
  entry: F1ResolvedOpponentEntry,
  facts: F1StrategicFactsSnapshot,
  ambiguousSet: Set<number>
): number | null {
  if (ambiguousSet.has(entry.carPosition) || ambiguousSet.has(1)) {
    return null;
  }
  if (entry.carPosition === 1) {
    return 0;
  }
  if (
    entry.deltaToRaceLeaderSec !== null &&
    Number.isFinite(entry.deltaToRaceLeaderSec) &&
    entry.deltaToRaceLeaderSec > 0
  ) {
    return entry.deltaToRaceLeaderSec;
  }
  // Caso rigoroso: P2 único quando P1 é único -> deltaToCarAheadSec de P2 É a distância ao líder P1
  if (
    entry.carPosition === 2 &&
    !ambiguousSet.has(2) &&
    entry.deltaToCarAheadSec !== null &&
    Number.isFinite(entry.deltaToCarAheadSec) &&
    entry.deltaToCarAheadSec > 0
  ) {
    return entry.deltaToCarAheadSec;
  }
  // Fallback para o jogador se gapToLeaderSec foi confirmado em standings
  if (
    entry.isPlayer &&
    facts.standings.gapToLeaderSec !== null &&
    Number.isFinite(facts.standings.gapToLeaderSec) &&
    facts.standings.gapToLeaderSec > 0
  ) {
    return facts.standings.gapToLeaderSec;
  }
  return null;
}

function buildEmptyEvaluation(
  facts: F1StrategicFactsSnapshot,
  availability: VirtualStrategyAvailability,
  limitations: string[]
): F1VirtualRaceStrategyEvaluation {
  const ambiguousPositions = facts.standings.ambiguousPositions ?? [];
  return {
    sessionUID: facts.sessionUID,
    nowMs: facts.nowMs,
    dataAvailability: availability,
    localComparisonValid: false,
    globalCoverageComplete: false,
    positionSecured: false,
    actualPosition: facts.standings.playerPosition,
    virtualPosition: null,
    virtualPositionRange: null,
    playerVirtualTimeSec: null,
    playerRelativeTimeToLeaderSec: null,
    playerTimePenaltySec:
      facts.penalties.playerPenaltiesAvailable
        ? (facts.penalties.playerPenaltiesSec ?? null)
        : null,
    playerHasPendingBoxSanction: Boolean(
      facts.penalties.playerPenaltiesAvailable &&
        ((facts.penalties.playerUnservedDriveThroughPens ?? 0) > 0 ||
          (facts.penalties.playerUnservedStopGoPens ?? 0) > 0)
    ),
    playerBoxSanctionUnknown: Boolean(
      !facts.penalties.playerPenaltiesAvailable ||
        facts.penalties.playerUnservedDriveThroughPens === null ||
        facts.penalties.playerUnservedDriveThroughPens === undefined ||
        facts.penalties.playerUnservedStopGoPens === null ||
        facts.penalties.playerUnservedStopGoPens === undefined
    ),
    playerPenaltiesUnknown: Boolean(
      !facts.penalties.playerPenaltiesAvailable ||
        facts.penalties.playerPenaltiesSec === null ||
        facts.penalties.playerPenaltiesSec === undefined
    ),
    playerLapsBehindLeader: 0,
    playerLapRelationUnconfirmed: false,
    leadLapNum: null,
    comparableStandings: [],
    virtualLeader: null,
    nearestVirtualThreat: null,
    nearestVirtualCarAhead: null,
    nearestVirtualCarBehind: null,
    relevantOpponents: [],
    virtualMarginSec: null,
    deficitToVirtualLeaderSec: null,
    deficitToVirtualPodiumSec: null,
    marginOverVirtualP4Sec: null,
    isTiedWithVirtualLeader: false,
    isTiedWithNearestThreat: false,
    isVirtuallyInPodium: null,
    unresolvedSanctions: [],
    potentiallyRelevantUnknowns: [],
    distantIncompleteOpponents: [],
    lappedEntries: [],
    finishedEntries: [],
    retiredEntries: [],
    ambiguousEntries: [],
    hasAmbiguousPositions: Boolean(facts.standings.hasAmbiguousPositions),
    ambiguousPositions,
    projectionLimitations: limitations,
    raceControlState: facts.raceControl.state,
    combatAuthorized: facts.raceControl.combatAuthorized,
  };
}

/**
 * Avalia deterministicamente a classificação virtual condicionada e a estratégia de corrida
 * a partir de um snapshot `F1StrategicFactsSnapshot` (função pura sem efeitos secundários).
 */
export function evaluateVirtualRaceStrategy(
  facts: F1StrategicFactsSnapshot
): F1VirtualRaceStrategyEvaluation {
  if (facts.penalties.lapDataPendingPostFlashback) {
    return buildEmptyEvaluation(facts, 'flashback_pending', [
      'Dados de voltas e penalizações suspensos após Flashback; a aguardar novo Packet 2 válido.',
    ]);
  }

  if (
    !facts.standings.hasLapPacket ||
    !facts.standings.hasFreshLap ||
    facts.standings.playerPosition === null
  ) {
    return buildEmptyEvaluation(facts, 'unavailable_or_stale', [
      'Dados de voltas, posições ou intervalos indisponíveis ou desatualizados na telemetria UDP.',
    ]);
  }

  const ambiguousPositions = facts.standings.ambiguousPositions ?? [];
  const ambiguousSet = new Set<number>(ambiguousPositions);
  const hasAmbiguousPositions = ambiguousPositions.length > 0;

  if (ambiguousSet.has(1)) {
    const ambiguousEntries: VirtualExcludedEntry[] = facts.standings.standings
      .filter((e) => ambiguousSet.has(e.carPosition))
      .map((e) => ({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label: formatDriverLabel(e),
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: null,
        relativeTimeToLeaderSec: null,
        timePenaltySec: e.penaltiesAvailable ? e.penaltiesSec : null,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: e.penaltiesAvailable
          ? e.unservedDriveThroughPens
          : null,
        unservedStopGoPens: e.penaltiesAvailable ? e.unservedStopGoPens : null,
        hasPendingBoxSanction: Boolean(
          e.penaltiesAvailable &&
            ((e.unservedDriveThroughPens ?? 0) > 0 ||
              (e.unservedStopGoPens ?? 0) > 0)
        ),
        reason: 'ambiguous_position',
        canPotentiallyAffectPlayer: true,
      }));
    const evalAmb = buildEmptyEvaluation(facts, 'ambiguous_positions', [
      'A posição P1 (referência temporal do líder) surge ambígua na telemetria atual; não é possível calcular classificação virtual inequívoca.',
    ]);
    evalAmb.ambiguousEntries = ambiguousEntries;
    return evalAmb;
  }

  const standings = facts.standings.standings;
  const leaderEntry = facts.standings.leader;
  const playerEntry =
    standings.find((e) => e.isPlayer) ??
    standings.find((e) => e.carIdx === facts.standings.playerCarIdx) ??
    null;

  // Determinar a referência ativa da frente da corrida (líder ativo; se P1 já terminou, líder do pelotão ainda ativo)
  const activeRunningAll = standings.filter(
    (e) => !e.isRetiredOrInactive && !e.isFinished
  );
  const leadActiveRef: F1ResolvedOpponentEntry | null =
    leaderEntry &&
    !leaderEntry.isRetiredOrInactive &&
    !leaderEntry.isFinished &&
    leaderEntry.currentLapNum !== null &&
    leaderEntry.currentLapNum >= 1
      ? leaderEntry
      : activeRunningAll.find(
          (e) => e.currentLapNum !== null && e.currentLapNum >= 1
        ) ?? null;

  let leadLapNum: number | null = leadActiveRef?.currentLapNum ?? null;
  const leadLapDist: number | null =
    leadActiveRef &&
    leadActiveRef.lapDistance !== null &&
    Number.isFinite(leadActiveRef.lapDistance)
      ? leadActiveRef.lapDistance
      : null;
  if (leadLapNum === null) {
    const validLaps = activeRunningAll
      .map((e) => e.currentLapNum)
      .filter((l): l is number => l !== null && l >= 1);
    if (validLaps.length > 0) {
      leadLapNum = Math.max(...validLaps);
    }
  }

  // Extração rigorosa e anulável das penalizações do jogador (NUNCA usar escalar legado penaltiesSec!)
  const playerPenAvailable = Boolean(facts.penalties.playerPenaltiesAvailable);
  const playerTimePenaltySec: number | null = playerPenAvailable
    ? (facts.penalties.playerPenaltiesSec ?? null)
    : null;
  const playerDt: number | null = playerPenAvailable
    ? (facts.penalties.playerUnservedDriveThroughPens ?? null)
    : null;
  const playerSg: number | null = playerPenAvailable
    ? (facts.penalties.playerUnservedStopGoPens ?? null)
    : null;
  const playerShouldServe: number | null = playerPenAvailable
    ? (facts.penalties.playerPitStopShouldServePen ?? null)
    : null;
  const playerHasPendingBoxSanction =
    (playerDt !== null && playerDt > 0) ||
    (playerSg !== null && playerSg > 0);
  const playerBoxSanctionUnknown =
    !playerPenAvailable || playerDt === null || playerSg === null;
  const playerPenaltiesUnknown =
    !playerPenAvailable || playerTimePenaltySec === null;

  const comparableRaw: Array<{
    entry: F1ResolvedOpponentEntry;
    label: string;
    relativeTimeToLeaderSec: number;
    timePenaltySec: number;
    virtualRelativeTimeSec: number;
    dt: number | null;
    sg: number | null;
    hasPendingBoxSanction: boolean;
    boxSanctionUnknown: boolean;
    penaltiesComplete: boolean;
  }> = [];

  const unresolvedSanctions: VirtualSanctionAlert[] = [];
  const lappedEntries: VirtualExcludedEntry[] = [];
  const finishedEntries: VirtualExcludedEntry[] = [];
  const retiredEntries: VirtualExcludedEntry[] = [];
  const ambiguousEntries: VirtualExcludedEntry[] = [];
  const incompleteLeadLapCandidates: VirtualExcludedEntry[] = [];
  const limitations: string[] = [];

  let playerRelativeTimeToLeaderSec: number | null = null;
  let playerLapsBehindLeader = 0;
  let playerLapRelationUnconfirmed = false;
  const playerTrackPosition =
    playerEntry?.carPosition ?? facts.standings.playerPosition;
  const playerCurrentLap = playerEntry?.currentLapNum ?? facts.standings.playerLap;
  const playerConfirmedClean =
    playerPenAvailable &&
    playerTimePenaltySec === 0 &&
    playerDt === 0 &&
    playerSg === 0;

  let guaranteedAheadByFinishedCount = 0;
  let uncertainFinishedAffectingCount = 0;
  let finishedAheadAffectingCount = 0;

  for (const e of standings) {
    const label = formatDriverLabel(e);
    const penAvailable = e.isPlayer ? playerPenAvailable : e.penaltiesAvailable;
    const timePen = e.isPlayer
      ? playerTimePenaltySec
      : penAvailable
      ? e.penaltiesSec
      : null;
    const dt = e.isPlayer
      ? playerDt
      : penAvailable
      ? e.unservedDriveThroughPens
      : null;
    const sg = e.isPlayer
      ? playerSg
      : penAvailable
      ? e.unservedStopGoPens
      : null;
    const shouldServe = e.isPlayer
      ? playerShouldServe
      : penAvailable
      ? e.pitStopShouldServePen
      : null;
    const hasPendingBox = (dt !== null && dt > 0) || (sg !== null && sg > 0);
    const boxUnknown = !penAvailable || dt === null || sg === null;

    if (e.isRetiredOrInactive) {
      retiredEntries.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: null,
        relativeTimeToLeaderSec: null,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'retired_or_inactive',
        canPotentiallyAffectPlayer: false,
      });
      continue;
    }

    if (e.isFinished) {
      // HF-02 (P1-02): FINISHED (resultStatus = 3) NÃO significa eliminado da classificação!
      // Como Packet 2 não fornece tempos finais de corrida comparáveis com carros ainda ativos
      // em pista (gaps após a bandeira de xadrez podem congelar), nunca usamos o gap congelado
      // como tempo final confirmado, nem ignoramos pilotos FINISHED relevantes.
      const finishedAheadOfPlayer =
        !e.isPlayer &&
        playerTrackPosition !== null &&
        e.carPosition < playerTrackPosition;
      const finishedBehindPlayer =
        !e.isPlayer &&
        playerTrackPosition !== null &&
        e.carPosition > playerTrackPosition;
      const finishedConfirmedFewerLapsThanPlayer =
        finishedBehindPlayer &&
        playerCurrentLap !== null &&
        e.currentLapNum !== null &&
        e.currentLapNum < playerCurrentLap;

      let canAffectPlayer = false;
      if (!e.isPlayer && !playerEntry?.isFinished) {
        if (finishedAheadOfPlayer) {
          canAffectPlayer = true;
          finishedAheadAffectingCount += 1;
          // Se o piloto já terminou à frente do jogador ativo com penalização de tempo confirmada <= à do jogador
          // e sem sanções de box pendentes nem desconhecidas, é matematicamente impossível o jogador
          // (ainda em pista) ultrapassá-lo apenas por penalizações.
          const guaranteedAhead =
            timePen !== null &&
            playerTimePenaltySec !== null &&
            timePen <= playerTimePenaltySec &&
            !hasPendingBox &&
            !boxUnknown;
          if (guaranteedAhead) {
            guaranteedAheadByFinishedCount += 1;
          } else {
            uncertainFinishedAffectingCount += 1;
          }
        } else if (finishedBehindPlayer) {
          // Piloto FINISHED atrás do jogador: se tem menos voltas ou se o jogador está confirmado limpo (0s, 0 DT, 0 SG),
          // não pode afetar a classificação do jogador; caso contrário (jogador penalizado/desconhecido na mesma volta),
          // pode potencialmente afetar a classificação final sem tempos finais comparáveis.
          if (!finishedConfirmedFewerLapsThanPlayer && !playerConfirmedClean) {
            canAffectPlayer = true;
            uncertainFinishedAffectingCount += 1;
          }
        } else if (playerTrackPosition === null) {
          canAffectPlayer = true;
          uncertainFinishedAffectingCount += 1;
        }
      }

      if (canAffectPlayer && hasPendingBox) {
        unresolvedSanctions.push({
          carIdx: e.carIdx,
          isPlayer: e.isPlayer,
          carPosition: e.carPosition,
          label,
          unservedDriveThroughPens: dt ?? 0,
          unservedStopGoPens: sg ?? 0,
          pitStopShouldServePen: shouldServe,
          summaryPt: formatBoxSanctionSummaryPt(dt ?? 0, sg ?? 0),
        });
      }

      finishedEntries.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader:
          leadLapNum !== null && e.currentLapNum !== null
            ? Math.max(0, leadLapNum - e.currentLapNum)
            : null,
        relativeTimeToLeaderSec: null,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'finished',
        canPotentiallyAffectPlayer: canAffectPlayer,
      });
      continue;
    }

    // Carro ativo em corrida com sanção de box por cumprir
    if (hasPendingBox) {
      unresolvedSanctions.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        carPosition: e.carPosition,
        label,
        unservedDriveThroughPens: dt ?? 0,
        unservedStopGoPens: sg ?? 0,
        pitStopShouldServePen: shouldServe,
        summaryPt: formatBoxSanctionSummaryPt(dt ?? 0, sg ?? 0),
      });
    }

    // Posição duplicada / ambígua
    if (ambiguousSet.has(e.carPosition)) {
      ambiguousEntries.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader:
          leadLapNum !== null && e.currentLapNum !== null
            ? Math.max(0, leadLapNum - e.currentLapNum)
            : null,
        relativeTimeToLeaderSec: null,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'ambiguous_position',
        canPotentiallyAffectPlayer: !e.isPlayer,
      });
      continue;
    }

    // HF-01 (P1-01): Distinção rigorosa entre mesma volta competitiva, fronteira de linha de meta,
    // carro genuinamente dobrado e relação de voltas não confirmada.
    const lapRelation = resolveCompetitiveLapRelation(
      e,
      leadActiveRef?.carIdx ?? null,
      leadLapNum,
      leadLapDist
    );

    if (lapRelation.kind === 'genuinely_lapped') {
      const confirmedLapsBehind = lapRelation.effectiveLapsBehind ?? 1;
      if (e.isPlayer) {
        playerLapsBehindLeader = confirmedLapsBehind;
      }
      lappedEntries.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: confirmedLapsBehind,
        relativeTimeToLeaderSec: null,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'lapped',
        canPotentiallyAffectPlayer: false,
      });
      continue;
    }

    if (lapRelation.kind === 'unconfirmed_lap_relation') {
      // Sem lapDistance válida na fronteira de volta (rawLapDiff === 1) ou volta indisponível:
      // NUNCA descartar silenciosamente como dobrado nem assumir mesma volta apenas por gap pequeno.
      const relTimeMaybe = resolveRelativeTimeToLeaderSec(e, facts, ambiguousSet);
      if (e.isPlayer) {
        playerLapsBehindLeader = 0;
        playerLapRelationUnconfirmed = true;
        playerRelativeTimeToLeaderSec = relTimeMaybe;
      }
      const minPossibleIfSameLap =
        relTimeMaybe !== null
          ? roundSec3(relTimeMaybe + (timePen !== null ? timePen : 0))
          : null;
      incompleteLeadLapCandidates.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: null,
        relativeTimeToLeaderSec: relTimeMaybe,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: minPossibleIfSameLap,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'unconfirmed_lap_relation',
        canPotentiallyAffectPlayer: !e.isPlayer,
      });
      continue;
    }

    if (e.isPlayer) {
      playerLapsBehindLeader = 0;
    }

    // Carro na mesma volta competitiva do líder (mesmo currentLapNum ou fronteira de meta confirmada por lapDistance)
    const relTimeSec = resolveRelativeTimeToLeaderSec(e, facts, ambiguousSet);
    if (e.isPlayer) {
      playerRelativeTimeToLeaderSec = relTimeSec;
    }

    if (relTimeSec === null) {
      incompleteLeadLapCandidates.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: 0,
        relativeTimeToLeaderSec: null,
        timePenaltySec: timePen,
        minPossibleVirtualTimeSec: null,
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: leaderEntry ? 'missing_gap' : 'missing_leader_reference',
        canPotentiallyAffectPlayer: !e.isPlayer,
      });
      continue;
    }

    if (timePen === null) {
      // Penalização desconhecida: NUNCA converter em zero!
      // Como penalizações de tempo são >= 0, o limite inferior matemático é relTimeSec.
      incompleteLeadLapCandidates.push({
        carIdx: e.carIdx,
        isPlayer: e.isPlayer,
        actualPosition: e.carPosition,
        label,
        currentLapNum: e.currentLapNum,
        lapsBehindLeader: 0,
        relativeTimeToLeaderSec: relTimeSec,
        timePenaltySec: null,
        minPossibleVirtualTimeSec: roundSec3(relTimeSec),
        unservedDriveThroughPens: dt,
        unservedStopGoPens: sg,
        hasPendingBoxSanction: hasPendingBox,
        reason: 'missing_time_penalty',
        canPotentiallyAffectPlayer: true, // será refinado face ao jogador abaixo
      });
      continue;
    }

    const virtualTimeSec = roundSec3(relTimeSec + timePen);
    comparableRaw.push({
      entry: e,
      label,
      relativeTimeToLeaderSec: roundSec3(relTimeSec),
      timePenaltySec: timePen,
      virtualRelativeTimeSec: virtualTimeSec,
      dt,
      sg,
      hasPendingBoxSanction: hasPendingBox,
      boxSanctionUnknown: dt === null || sg === null,
      penaltiesComplete: Boolean(
        e.isPlayer ? facts.penalties.playerPenaltiesComplete : e.penaltiesComplete
      ),
    });
  }

  // Ordenar entradas comparáveis por tempo virtual crescente (tie-break determinístico apenas de exibição; empates marcados explicitamente)
  comparableRaw.sort((a, b) => {
    const diff = a.virtualRelativeTimeSec - b.virtualRelativeTimeSec;
    if (Math.abs(diff) > VIRTUAL_STRATEGY_TIE_EPSILON_SEC) {
      return diff;
    }
    if (a.entry.carPosition !== b.entry.carPosition) {
      return a.entry.carPosition - b.entry.carPosition;
    }
    return a.entry.carIdx - b.entry.carIdx;
  });

  // Atribuir virtualRank e detetar empates exatos (<= TIE_EPSILON_SEC)
  const playerComparableRaw =
    comparableRaw.find((c) => c.entry.isPlayer) ?? null;
  const playerVirtualTimeSec = playerComparableRaw
    ? playerComparableRaw.virtualRelativeTimeSec
    : null;
  const virtualLeaderTimeSec =
    comparableRaw.length > 0 ? comparableRaw[0].virtualRelativeTimeSec : null;

  const comparableStandings: VirtualStandingEntry[] = [];
  for (let i = 0; i < comparableRaw.length; i++) {
    const item = comparableRaw[i];
    let rank = 1;
    for (let j = 0; j < comparableRaw.length; j++) {
      if (
        comparableRaw[j].virtualRelativeTimeSec <
        item.virtualRelativeTimeSec - VIRTUAL_STRATEGY_TIE_EPSILON_SEC
      ) {
        rank += 1;
      }
    }
    const tiedWithCarIdxs: number[] = [];
    for (let j = 0; j < comparableRaw.length; j++) {
      if (j === i) continue;
      if (
        Math.abs(
          comparableRaw[j].virtualRelativeTimeSec - item.virtualRelativeTimeSec
        ) <= VIRTUAL_STRATEGY_TIE_EPSILON_SEC
      ) {
        tiedWithCarIdxs.push(comparableRaw[j].entry.carIdx);
      }
    }

    const deltaToVirtLeader =
      virtualLeaderTimeSec !== null
        ? Math.abs(item.virtualRelativeTimeSec - virtualLeaderTimeSec) <=
          VIRTUAL_STRATEGY_TIE_EPSILON_SEC
          ? 0
          : roundSec3(item.virtualRelativeTimeSec - virtualLeaderTimeSec)
        : 0;

    const deltaToPlayer =
      playerVirtualTimeSec !== null
        ? Math.abs(item.virtualRelativeTimeSec - playerVirtualTimeSec) <=
          VIRTUAL_STRATEGY_TIE_EPSILON_SEC
          ? 0
          : roundSec3(item.virtualRelativeTimeSec - playerVirtualTimeSec)
        : null;

    comparableStandings.push({
      carIdx: item.entry.carIdx,
      isPlayer: item.entry.isPlayer,
      actualPosition: item.entry.carPosition,
      name: item.entry.name,
      abbreviation: item.entry.abbreviation,
      nameAvailable: item.entry.nameAvailable,
      label: item.label,
      currentLapNum: item.entry.currentLapNum,
      lapsBehindLeader: 0,
      relativeTimeToLeaderSec: item.relativeTimeToLeaderSec,
      timePenaltySec: item.timePenaltySec,
      virtualRelativeTimeSec: item.virtualRelativeTimeSec,
      virtualRank: rank,
      virtualDeltaToVirtualLeaderSec: deltaToVirtLeader,
      virtualDeltaToPlayerSec: deltaToPlayer,
      isTiedVirtually: tiedWithCarIdxs.length > 0,
      tiedWithCarIdxs,
      unservedDriveThroughPens: item.dt,
      unservedStopGoPens: item.sg,
      hasPendingBoxSanction: item.hasPendingBoxSanction,
      boxSanctionUnknown: item.boxSanctionUnknown,
      penaltiesComplete: item.penaltiesComplete,
    });
  }

  // Classificar candidatos incompletos da mesma volta em potencialmente relevantes vs. distantes
  const potentiallyRelevantUnknowns: VirtualExcludedEntry[] = [];
  const distantIncompleteOpponents: VirtualExcludedEntry[] = [];

  for (const inc of incompleteLeadLapCandidates) {
    if (inc.isPlayer) {
      continue;
    }
    // Se tem gap confirmado e o seu limite inferior (relTime + 0s) já é estritamente superior
    // ao tempo virtual do jogador, NÃO pode matematicamente ultrapassar o jogador!
    if (
      playerVirtualTimeSec !== null &&
      inc.minPossibleVirtualTimeSec !== null &&
      inc.minPossibleVirtualTimeSec >
        playerVirtualTimeSec + VIRTUAL_STRATEGY_TIE_EPSILON_SEC
    ) {
      inc.canPotentiallyAffectPlayer = false;
      distantIncompleteOpponents.push(inc);
    } else {
      inc.canPotentiallyAffectPlayer = true;
      potentiallyRelevantUnknowns.push(inc);
    }
  }

  // Adicionar carros ambíguos (não-jogador) aos potencialmente relevantes
  const nonPlayerAmbiguousCount = ambiguousEntries.filter(
    (a) => !a.isPlayer
  ).length;

  const playerVirtualEntry =
    comparableStandings.find((e) => e.isPlayer) ?? null;

  const finishedAffectingPlayer = finishedEntries.filter(
    (f) => f.canPotentiallyAffectPlayer
  );
  const hasFinishedAheadAffecting = finishedAheadAffectingCount > 0;
  const hasFinishedAffectingPlayer = finishedAffectingPlayer.length > 0;

  // Líder virtual: se já existem pilotos FINISHED à frente do jogador ainda em pista,
  // não elegemos um carro ativo como "líder virtual da corrida" sem tempos finais comparáveis.
  const virtualLeader = hasFinishedAheadAffecting
    ? null
    : comparableStandings[0] ?? null;
  const virtualLeaderTiedEntries = hasFinishedAheadAffecting
    ? []
    : comparableStandings.filter((e) => e.virtualRank === 1);

  // Calcular posição virtual e intervalo matematicamente válido
  let virtualPosition: number | null = null;
  let virtualPositionRange: VirtualPositionRange | null = null;
  let isTiedWithVirtualLeader = false;
  let isTiedWithNearestThreat = false;
  let nearestVirtualThreat: VirtualStandingEntry | null = null;
  let nearestVirtualCarAhead: VirtualStandingEntry | null = null;
  let nearestVirtualCarBehind: VirtualStandingEntry | null = null;
  let virtualMarginSec: number | null = null;
  let deficitToVirtualLeaderSec: number | null = null;
  let deficitToVirtualPodiumSec: number | null = null;
  let marginOverVirtualP4Sec: number | null = null;
  let isVirtuallyInPodium: boolean | null = null;

  if (playerVirtualEntry !== null && playerVirtualTimeSec !== null) {
    const strictlyAhead = comparableStandings.filter(
      (e) =>
        !e.isPlayer &&
        e.virtualRelativeTimeSec <
          playerVirtualTimeSec - VIRTUAL_STRATEGY_TIE_EPSILON_SEC
    );
    const tiedPeers = comparableStandings.filter(
      (e) =>
        !e.isPlayer &&
        Math.abs(e.virtualRelativeTimeSec - playerVirtualTimeSec) <=
          VIRTUAL_STRATEGY_TIE_EPSILON_SEC
    );
    const strictlyBehind = comparableStandings.filter(
      (e) =>
        !e.isPlayer &&
        e.virtualRelativeTimeSec >
          playerVirtualTimeSec + VIRTUAL_STRATEGY_TIE_EPSILON_SEC
    );

    const unknownCouldBeatCount =
      potentiallyRelevantUnknowns.length +
      nonPlayerAmbiguousCount +
      uncertainFinishedAffectingCount;

    const minPos = 1 + strictlyAhead.length + guaranteedAheadByFinishedCount;
    const maxPos = minPos + tiedPeers.length + unknownCouldBeatCount;
    virtualPositionRange = { min: minPos, max: maxPos };

    // Quando existem pilotos FINISHED relevantes para a classificação do jogador sem tempos finais
    // comparáveis em Packet 2, não confirmamos uma posição virtual pontual final (virtualPosition = null),
    // mantendo apenas o intervalo matematicamente limitado em virtualPositionRange.
    virtualPosition = hasFinishedAffectingPlayer ? null : minPos;

    isTiedWithVirtualLeader =
      !hasFinishedAheadAffecting &&
      playerVirtualEntry.virtualRank === 1 &&
      virtualLeaderTiedEntries.length > 1;

    nearestVirtualCarAhead =
      strictlyAhead.length > 0 ? strictlyAhead[strictlyAhead.length - 1] : null;
    nearestVirtualCarBehind =
      strictlyBehind.length > 0 ? strictlyBehind[0] : null;

    if (tiedPeers.length > 0) {
      isTiedWithNearestThreat = true;
      nearestVirtualThreat = tiedPeers[0];
      virtualMarginSec = 0;
    } else if (strictlyAhead.length > 0) {
      nearestVirtualThreat = comparableStandings[0] ?? strictlyAhead[0];
      virtualMarginSec =
        nearestVirtualCarBehind !== null
          ? roundSec3(
              nearestVirtualCarBehind.virtualRelativeTimeSec -
                playerVirtualTimeSec
            )
          : null;
    } else if (nearestVirtualCarBehind !== null) {
      nearestVirtualThreat = nearestVirtualCarBehind;
      virtualMarginSec = roundSec3(
        nearestVirtualCarBehind.virtualRelativeTimeSec - playerVirtualTimeSec
      );
    }

    if (virtualLeader !== null) {
      if (playerVirtualEntry.virtualRank === 1) {
        deficitToVirtualLeaderSec = 0;
      } else {
        deficitToVirtualLeaderSec = roundSec3(
          playerVirtualTimeSec - virtualLeader.virtualRelativeTimeSec
        );
      }
    }

    // Avaliação de pódio (Top 3 virtual) considerando pilotos FINISHED relevantes
    const p3Comparable = !hasFinishedAffectingPlayer
      ? comparableStandings[2] ?? null
      : null;
    const p4Comparable = !hasFinishedAffectingPlayer
      ? comparableStandings[3] ?? null
      : null;
    if (maxPos <= 3) {
      isVirtuallyInPodium = true;
      if (p4Comparable && !p4Comparable.isPlayer) {
        const mP4 = roundSec3(
          p4Comparable.virtualRelativeTimeSec - playerVirtualTimeSec
        );
        marginOverVirtualP4Sec = mP4 > VIRTUAL_STRATEGY_TIE_EPSILON_SEC ? mP4 : 0;
      }
    } else if (minPos > 3) {
      isVirtuallyInPodium = false;
      if (p3Comparable && !p3Comparable.isPlayer) {
        const dP3 = roundSec3(
          playerVirtualTimeSec - p3Comparable.virtualRelativeTimeSec
        );
        deficitToVirtualPodiumSec =
          dP3 > VIRTUAL_STRATEGY_TIE_EPSILON_SEC ? dP3 : 0;
      }
    } else {
      // minPos <= 3 < maxPos -> pódio incerto por empate, dados parciais ou pilotos FINISHED
      isVirtuallyInPodium = null;
    }
  }

  // Adversários mais relevantes (líder virtual, ameaças próximas à frente/atrás e quem tem sanção)
  const relevantMap = new Map<number, VirtualStandingEntry>();
  for (const cand of [
    virtualLeader,
    nearestVirtualThreat,
    nearestVirtualCarAhead,
    nearestVirtualCarBehind,
    ...comparableStandings.slice(0, 5),
  ]) {
    if (cand && !cand.isPlayer) {
      relevantMap.set(cand.carIdx, cand);
    }
  }
  const relevantOpponents = Array.from(relevantMap.values()).sort(
    (a, b) => a.virtualRelativeTimeSec - b.virtualRelativeTimeSec
  );

  // Construção das limitações explícitas
  if (playerLapsBehindLeader > 0) {
    limitations.push(
      `O nosso carro está ${playerLapsBehindLeader} ${playerLapsBehindLeader === 1 ? 'volta' : 'voltas'} atrás da volta do líder; a classificação virtual temporal direta aplica-se apenas a carros na mesma volta.`
    );
  }
  if (playerLapRelationUnconfirmed) {
    limitations.push(
      'A relação de volta do nosso carro face ao líder não pôde ser confirmada na telemetria atual (distância na volta indisponível na fronteira de meta).'
    );
  }
  if (playerPenaltiesUnknown) {
    limitations.push(
      'As penalizações de tempo do nosso carro não estão confirmadas na telemetria atual (nunca assumidas como 0s).'
    );
  } else if (
    playerRelativeTimeToLeaderSec === null &&
    playerLapsBehindLeader === 0 &&
    !playerLapRelationUnconfirmed
  ) {
    limitations.push(
      'O intervalo temporal do nosso carro face ao líder não está confirmado na telemetria atual.'
    );
  }
  if (hasAmbiguousPositions) {
    limitations.push(
      `Existem posições temporariamente ambíguas na telemetria (${ambiguousPositions.map((p) => `P${p}`).join(', ')}).`
    );
  }
  if (potentiallyRelevantUnknowns.length > 0) {
    const names = potentiallyRelevantUnknowns
      .slice(0, 3)
      .map((u) => `${u.label} (P${u.actualPosition})`)
      .join(', ');
    const more =
      potentiallyRelevantUnknowns.length > 3
        ? ` e mais ${potentiallyRelevantUnknowns.length - 3}`
        : '';
    const hasUnconfirmedLapUnknown = potentiallyRelevantUnknowns.some(
      (u) => u.reason === 'unconfirmed_lap_relation'
    );
    limitations.push(
      hasUnconfirmedLapUnknown
        ? `Existem adversários potencialmente relevantes com dados ou relação de volta não confirmados (${names}${more}), pelo que a classificação virtual é parcial.`
        : `Existem adversários potencialmente relevantes com dados incompletos (${names}${more}), pelo que a classificação virtual é parcial.`
    );
  }
  if (distantIncompleteOpponents.length > 0) {
    limitations.push(
      `${distantIncompleteOpponents.length} ${distantIncompleteOpponents.length === 1 ? 'adversário distante tem' : 'adversários distantes têm'} penalizações ou relação de volta desconhecidas (sem impacto matemático imediato na luta atual, mas impedem cobertura global completa da grelha).`
    );
  }
  if (unresolvedSanctions.length > 0) {
    const sTxt = unresolvedSanctions
      .slice(0, 3)
      .map((s) => `${s.isPlayer ? 'o nosso carro' : s.label} (${s.summaryPt})`)
      .join(', ');
    limitations.push(
      `Sanções obrigatórias nas boxes por cumprir (${sTxt}) não são convertidas em segundos na projeção temporal.`
    );
  }
  if (lappedEntries.length > 0) {
    limitations.push(
      `${lappedEntries.length} ${lappedEntries.length === 1 ? 'carro com voltas de atraso foi excluído' : 'carros com voltas de atraso foram excluídos'} da ordenação temporal na volta do líder.`
    );
  }
  if (hasFinishedAffectingPlayer) {
    const fNames = finishedAffectingPlayer
      .slice(0, 3)
      .map((f) => formatFinishedEntryBriefPt(f))
      .join(', ');
    const fMore =
      finishedAffectingPlayer.length > 3
        ? ` e mais ${finishedAffectingPlayer.length - 3}`
        : '';
    limitations.push(
      `${finishedAffectingPlayer.length} ${finishedAffectingPlayer.length === 1 ? 'piloto relevante já terminou a corrida' : 'pilotos relevantes já terminaram a corrida'} (${fNames}${fMore}); sem tempos finais comparáveis na telemetria em curso, a classificação final não pode ser confirmada.`
    );
  } else if (finishedEntries.length > 0) {
    limitations.push(
      `${finishedEntries.length} ${finishedEntries.length === 1 ? 'piloto atrás de nós já terminou a corrida' : 'pilotos atrás de nós já terminaram a corrida'} sem impacto imediato na classificação do nosso carro.`
    );
  }

  const boxUnknownEntries = comparableStandings.filter(
    (e) => e.boxSanctionUnknown
  );
  if (boxUnknownEntries.length > 0) {
    limitations.push(
      `Campos de sanções de box (Drive-Through/Stop-and-Go) não totalmente confirmados para ${boxUnknownEntries.length} ${boxUnknownEntries.length === 1 ? 'carro comparável' : 'carros comparáveis'}.`
    );
  }

  const totalNonPlayerActiveLeadLap =
    comparableStandings.filter((e) => !e.isPlayer).length +
    potentiallyRelevantUnknowns.length +
    distantIncompleteOpponents.length +
    nonPlayerAmbiguousCount;

  const hasAnyIncompleteOrAmbiguous =
    potentiallyRelevantUnknowns.length > 0 ||
    distantIncompleteOpponents.length > 0 ||
    boxUnknownEntries.length > 0 ||
    hasAmbiguousPositions ||
    hasFinishedAffectingPlayer ||
    playerLapRelationUnconfirmed ||
    playerVirtualEntry === null;

  let dataAvailability: VirtualStrategyAvailability;
  if (playerPenaltiesUnknown) {
    dataAvailability = 'partial_player_unknown';
  } else if (playerVirtualEntry === null) {
    dataAvailability =
      comparableStandings.length > 0 || hasFinishedAffectingPlayer
        ? 'partial'
        : 'unavailable_or_stale';
  } else if (hasAnyIncompleteOrAmbiguous) {
    dataAvailability = 'partial';
  } else if (
    totalNonPlayerActiveLeadLap === 0 &&
    standings.filter((e) => !e.isPlayer && !e.isRetiredOrInactive && !e.isFinished)
      .length > 0
  ) {
    dataAvailability = 'partial';
  } else {
    dataAvailability = 'complete';
  }

  // Comparação local válida: jogador é comparável e existe pelo menos 1 adversário ativo comparável
  // (e sem pilotos FINISHED à frente que invalidem a liderança virtual dos carros ativos).
  const localComparisonValid = Boolean(
    playerVirtualEntry !== null &&
      !hasFinishedAheadAffecting &&
      comparableStandings.some((e) => !e.isPlayer)
  );

  const globalCoverageComplete = Boolean(
    dataAvailability === 'complete' &&
      !hasAmbiguousPositions &&
      !hasFinishedAffectingPlayer &&
      !playerLapRelationUnconfirmed &&
      potentiallyRelevantUnknowns.length === 0 &&
      distantIncompleteOpponents.length === 0 &&
      boxUnknownEntries.length === 0 &&
      playerVirtualEntry !== null
  );

  // Posição só pode ser considerada "sem ameaça desconhecida/pendente" se cobertura completa, sem empate, sem DT/SG por cumprir
  const positionSecured = Boolean(
    globalCoverageComplete &&
      !playerHasPendingBoxSanction &&
      !playerBoxSanctionUnknown &&
      unresolvedSanctions.length === 0 &&
      boxUnknownEntries.length === 0 &&
      !hasFinishedAffectingPlayer &&
      !isTiedWithVirtualLeader &&
      !isTiedWithNearestThreat &&
      playerVirtualEntry !== null &&
      (virtualMarginSec === null ||
        virtualMarginSec > VIRTUAL_STRATEGY_TIE_EPSILON_SEC)
  );

  return {
    sessionUID: facts.sessionUID,
    nowMs: facts.nowMs,
    dataAvailability,
    localComparisonValid,
    globalCoverageComplete,
    positionSecured,
    actualPosition: playerEntry?.carPosition ?? facts.standings.playerPosition,
    virtualPosition,
    virtualPositionRange,
    playerVirtualTimeSec,
    playerRelativeTimeToLeaderSec,
    playerTimePenaltySec,
    playerHasPendingBoxSanction,
    playerBoxSanctionUnknown,
    playerPenaltiesUnknown,
    playerLapsBehindLeader,
    playerLapRelationUnconfirmed,
    leadLapNum,
    comparableStandings,
    virtualLeader,
    nearestVirtualThreat,
    nearestVirtualCarAhead,
    nearestVirtualCarBehind,
    relevantOpponents,
    virtualMarginSec,
    deficitToVirtualLeaderSec,
    deficitToVirtualPodiumSec,
    marginOverVirtualP4Sec,
    isTiedWithVirtualLeader,
    isTiedWithNearestThreat,
    isVirtuallyInPodium,
    unresolvedSanctions,
    potentiallyRelevantUnknowns,
    distantIncompleteOpponents,
    lappedEntries,
    finishedEntries,
    retiredEntries,
    ambiguousEntries,
    hasAmbiguousPositions,
    ambiguousPositions,
    projectionLimitations: limitations,
    raceControlState: facts.raceControl.state,
    combatAuthorized: facts.raceControl.combatAuthorized,
  };
}

/**
 * Comparação direta virtual (head-to-head) entre o jogador e um adversário específico (`carIdx`).
 */
export function comparePlayerVirtuallyWithOpponent(
  evaluation: F1VirtualRaceStrategyEvaluation,
  targetCarIdx: number
): VirtualHeadToHeadComparison {
  const playerEntry =
    evaluation.comparableStandings.find((e) => e.isPlayer) ?? null;
  const targetComparable =
    evaluation.comparableStandings.find((e) => e.carIdx === targetCarIdx) ??
    null;

  if (targetComparable && playerEntry) {
    const diff = roundSec3(
      targetComparable.virtualRelativeTimeSec -
        playerEntry.virtualRelativeTimeSec
    );
    const isExactTie = Math.abs(diff) <= VIRTUAL_STRATEGY_TIE_EPSILON_SEC;
    return {
      target: targetComparable,
      targetExcluded: null,
      comparable: true,
      playerAheadVirtually: isExactTie ? null : diff > 0,
      isExactTie,
      marginSec: isExactTie ? 0 : diff,
      playerHasPendingBoxSanction: playerEntry.hasPendingBoxSanction,
      targetHasPendingBoxSanction: targetComparable.hasPendingBoxSanction,
      playerBoxSanctionUnknown: playerEntry.boxSanctionUnknown,
      targetBoxSanctionUnknown: targetComparable.boxSanctionUnknown,
      reasonIfNotComparablePt: null,
    };
  }

  const allExcluded = [
    ...evaluation.potentiallyRelevantUnknowns,
    ...evaluation.distantIncompleteOpponents,
    ...evaluation.lappedEntries,
    ...evaluation.finishedEntries,
    ...evaluation.retiredEntries,
    ...evaluation.ambiguousEntries,
  ];
  const targetEx = allExcluded.find((e) => e.carIdx === targetCarIdx) ?? null;

  let reasonPt =
    'Não existem dados temporais e de penalizações suficientes na telemetria atual para essa comparação virtual.';
  if (evaluation.dataAvailability === 'flashback_pending') {
    reasonPt =
      'Estou a aguardar dados de voltas e penalizações atualizados após o Flashback antes de comparar posições virtuais.';
  } else if (evaluation.playerPenaltiesUnknown) {
    reasonPt =
      'As nossas penalizações de tempo não estão confirmadas na telemetria atual, pelo que não posso assumir 0 segundos nem fechar essa comparação virtual.';
  } else if (evaluation.playerLapRelationUnconfirmed) {
    reasonPt =
      'A nossa relação de volta face ao líder não está confirmada na telemetria atual (distância na volta indisponível), pelo que não posso fechar essa comparação virtual.';
  } else if (targetEx) {
    if (targetEx.reason === 'retired_or_inactive') {
      reasonPt = `${targetEx.label} já está fora de corrida na telemetria atual.`;
    } else if (targetEx.reason === 'finished') {
      reasonPt = `${formatFinishedEntryBriefPt(targetEx)} já terminou a corrida; sem tempos finais comparáveis na telemetria enquanto ainda estamos em pista, não é possível confirmar a comparação virtual direta.`;
    } else if (targetEx.reason === 'lapped') {
      reasonPt = `${targetEx.label} (P${targetEx.actualPosition}) está ${targetEx.lapsBehindLeader ?? 1} ${(targetEx.lapsBehindLeader ?? 1) === 1 ? 'volta' : 'voltas'} atrás da volta do líder, não sendo comparável por gap direto na mesma volta.`;
    } else if (targetEx.reason === 'unconfirmed_lap_relation') {
      reasonPt = `A relação de volta de ${targetEx.label} (P${targetEx.actualPosition}) face ao líder não está confirmada na telemetria atual (distância na volta indisponível na fronteira de meta), pelo que não posso confirmar essa comparação virtual.`;
    } else if (targetEx.reason === 'ambiguous_position') {
      reasonPt = `A posição P${targetEx.actualPosition} de ${targetEx.label} surge temporariamente ambígua na telemetria atual.`;
    } else if (targetEx.reason === 'missing_time_penalty') {
      reasonPt = `As penalizações de tempo de ${targetEx.label} (P${targetEx.actualPosition}) não estão confirmadas na telemetria atual (não posso assumir 0 segundos).`;
    } else if (targetEx.reason === 'missing_gap') {
      reasonPt = `O intervalo temporal de ${targetEx.label} (P${targetEx.actualPosition}) face ao líder não está confirmado na telemetria atual.`;
    }
  } else if (evaluation.playerRelativeTimeToLeaderSec === null) {
    reasonPt =
      'O nosso intervalo temporal face ao líder não está confirmado na telemetria atual para calcular a comparação virtual.';
  }

  return {
    target: targetComparable,
    targetExcluded: targetEx,
    comparable: false,
    playerAheadVirtually: null,
    isExactTie: false,
    marginSec: null,
    playerHasPendingBoxSanction: evaluation.playerHasPendingBoxSanction,
    targetHasPendingBoxSanction: Boolean(targetEx?.hasPendingBoxSanction),
    playerBoxSanctionUnknown: evaluation.playerBoxSanctionUnknown,
    targetBoxSanctionUnknown: Boolean(
      targetEx &&
        (targetEx.unservedDriveThroughPens === null ||
          targetEx.unservedStopGoPens === null)
    ),
    reasonIfNotComparablePt: reasonPt,
  };
}

/**
 * Formata uma linha compacta, determinística e auditável para o contexto do LLM (Secção 12),
 * evitando consumo excessivo de tokens e impedindo contradições ou cálculos inventados.
 */
export function buildVirtualRaceStrategyLlmContextLine(
  evaluation: F1VirtualRaceStrategyEvaluation
): string | null {
  if (
    evaluation.dataAvailability === 'flashback_pending' ||
    evaluation.dataAvailability === 'unavailable_or_stale'
  ) {
    return null;
  }

  const covLabel =
    evaluation.dataAvailability === 'complete'
      ? 'COMPLETA'
      : evaluation.dataAvailability === 'partial_player_unknown'
      ? 'PARCIAL_JOGADOR_SEM_PENALIZACAO_CONFIRMADA'
      : evaluation.dataAvailability === 'ambiguous_positions'
      ? 'POSICOES_AMBIGUAS'
      : 'PARCIAL';

  const posTrack =
    evaluation.actualPosition !== null ? `P${evaluation.actualPosition}` : 'N/D';
  const posVirt =
    evaluation.virtualPositionRange !== null
      ? evaluation.virtualPositionRange.min === evaluation.virtualPositionRange.max
        ? `P${evaluation.virtualPositionRange.min}`
        : `P${evaluation.virtualPositionRange.min}-P${evaluation.virtualPositionRange.max}`
      : 'INDETERMINADA';

  const leaderTxt = evaluation.virtualLeader
    ? `${evaluation.virtualLeader.isPlayer ? 'JOGADOR' : evaluation.virtualLeader.label}(${formatVirtualSecPt(evaluation.virtualLeader.virtualRelativeTimeSec)}s)`
    : 'N/D';

  const threatTxt = evaluation.nearestVirtualThreat
    ? `${evaluation.nearestVirtualThreat.label}(P${evaluation.nearestVirtualThreat.actualPosition} pista, ${formatVirtualSecPt(evaluation.nearestVirtualThreat.virtualRelativeTimeSec)}s)`
    : 'N/D';

  const defTxt =
    evaluation.deficitToVirtualLeaderSec !== null
      ? `${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec)}s`
      : 'N/D';
  const marginTxt =
    evaluation.virtualMarginSec !== null
      ? `${formatVirtualSecPt(evaluation.virtualMarginSec)}s`
      : 'N/D';

  const topVirt = evaluation.comparableStandings
    .slice(0, 5)
    .map((e) => {
      const boxTag = e.hasPendingBoxSanction
        ? '[BOX-PEN]'
        : e.boxSanctionUnknown
        ? '[BOX-N/D]'
        : '';
      return `V${e.virtualRank}:${e.isPlayer ? 'JOGADOR' : e.label}(P${e.actualPosition},${formatVirtualSecPt(e.virtualRelativeTimeSec)}s${boxTag})`;
    })
    .join(' ');

  const boxSanctionsTxt =
    evaluation.unresolvedSanctions.length > 0
      ? ` | SancoesBoxPendentes=${evaluation.unresolvedSanctions.map((s) => `${s.isPlayer ? 'JOGADOR' : s.label}:${s.summaryPt}`).join(',')}`
      : '';

  const boxUnknownEntries = evaluation.comparableStandings.filter(
    (e) => e.boxSanctionUnknown
  );
  const boxUnknownTxt =
    boxUnknownEntries.length > 0
      ? ` | SancoesBoxNaoConfirmadas=${boxUnknownEntries
          .slice(0, 3)
          .map(
            (e) =>
              `${e.isPlayer ? 'JOGADOR' : e.label}:${formatMissingBoxFieldsPt(e.unservedDriveThroughPens, e.unservedStopGoPens) || 'DT/SG'}`
          )
          .join(',')}`
      : '';

  const finishedRelevant = evaluation.finishedEntries.filter(
    (f) => f.canPotentiallyAffectPlayer
  );
  const finishedTxt =
    finishedRelevant.length > 0
      ? ` | TerminadosRelevantes=${finishedRelevant
          .slice(0, 3)
          .map(
            (f) =>
              `${f.label}(P${f.actualPosition},pen=${f.timePenaltySec !== null ? `${f.timePenaltySec}s` : 'N/D'})`
          )
          .join(',')}`
      : '';

  const unkCount =
    evaluation.potentiallyRelevantUnknowns.length +
    evaluation.distantIncompleteOpponents.length;
  const unkTxt =
    unkCount > 0
      ? ` | AdversariosIncompletos=${unkCount}(relevantes=${evaluation.potentiallyRelevantUnknowns.length})`
      : '';

  const lapUnconfirmedTxt = evaluation.playerLapRelationUnconfirmed
    ? ' | RelacaoVoltaJogador=NAO_CONFIRMADA'
    : '';

  const securedTxt = ` | PosicaoAssegurada=${evaluation.positionSecured ? 'SIM' : 'NAO'}`;

  return `[Classificação Virtual Determinística (Cobertura=${covLabel})]: PosPista=${posTrack} | PosVirtual=${posVirt} | LíderVirtual=${leaderTxt} | DéficeLíderVirtual=${defTxt} | MargemVirtualAtrás=${marginTxt} | MaiorAmeaça=${threatTxt}${topVirt ? ` | TopVirtual=${topVirt}` : ''}${securedTxt}${boxSanctionsTxt}${boxUnknownTxt}${finishedTxt}${unkTxt}${lapUnconfirmedTxt} | REGRA: usar exatamente estes números sem inventar penalizações/gaps, sem converter DT/SG em segundos e sem garantir vitória`;
}

export interface VirtualStrategyReplyOptions {
  facts: F1StrategicFactsSnapshot;
  evaluation: F1VirtualRaceStrategyEvaluation;
  queryKind: VirtualStrategyQueryKind;
  rcNeutralSuffix: string;
  targetCarIdx?: number | null;
}

/**
 * Formata resposta determinística em PT-PT para consultas de classificação virtual e estratégia
 * de corrida, respeitando Race Control fail-closed, sanções de box não convertidas, dados parciais,
 * empates exatos e preservação total dos contratos validados da INT-01.
 */
export function buildVirtualStrategyReplyPt(
  opts: VirtualStrategyReplyOptions
): {
  reply: string;
  referencedEntry: VirtualStandingEntry | null;
} {
  const { facts, evaluation, queryKind, rcNeutralSuffix, targetCarIdx } = opts;

  if (evaluation.dataAvailability === 'flashback_pending') {
    return {
      reply:
        'Estou a aguardar dados de voltas e penalizações atualizados após o Flashback para avaliar a estratégia da corrida.',
      referencedEntry: null,
    };
  }

  if (
    evaluation.dataAvailability === 'unavailable_or_stale' &&
    (!facts.standings.hasLapPacket || !facts.standings.hasFreshLap)
  ) {
    return {
      reply:
        'Os dados de posição e intervalos estão indisponíveis ou desatualizados para avaliar a estratégia da corrida.',
      referencedEntry: null,
    };
  }

  if (evaluation.dataAvailability === 'ambiguous_positions') {
    return {
      reply: `A classificação em pista apresenta posições temporariamente ambíguas (${evaluation.ambiguousPositions.map((p) => `P${p}`).join(', ')}), pelo que não é possível calcular uma classificação virtual inequívoca neste momento.`,
      referencedEntry: null,
    };
  }

  const combatAuthorized = evaluation.combatAuthorized;
  const rcClause = !combatAuthorized ? ` ${rcNeutralSuffix}` : '';

  const remTxt = facts.session.isLastLap
    ? 'na última volta'
    : facts.session.remainingLaps !== null
    ? `com ${facts.session.remainingLaps} ${facts.session.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`
    : '';

  const fuelClause = !facts.fuel.available
    ? 'sem leitura fresca de combustível'
    : facts.fuel.isPhysicallyCritical || facts.fuel.marginKind === 'deficit'
    ? 'com défice de combustível que exige gestão imediata'
    : facts.fuel.marginKind === 'zero'
    ? 'com combustível no limite (margem zero)'
    : 'com combustível suficiente';

  const mechClause =
    facts.mechanical.fresh &&
    (facts.mechanical.nonRepairableIssuesPt.length > 0 ||
      facts.mechanical.repairableIssuesPt.length > 0)
      ? ` Atenção aos danos registados (${[
          ...facts.mechanical.repairableIssuesPt,
          ...facts.mechanical.nonRepairableIssuesPt,
        ].join(', ')}).`
      : '';

  const playerCompEntry =
    evaluation.comparableStandings.find((e) => e.isPlayer) ?? null;
  const playerMissingBoxFields = formatMissingBoxFieldsPt(
    playerCompEntry
      ? playerCompEntry.unservedDriveThroughPens
      : facts.penalties.playerPenaltiesAvailable
      ? (facts.penalties.playerUnservedDriveThroughPens ?? null)
      : null,
    playerCompEntry
      ? playerCompEntry.unservedStopGoPens
      : facts.penalties.playerPenaltiesAvailable
      ? (facts.penalties.playerUnservedStopGoPens ?? null)
      : null
  );
  const relevantRivalBoxUnknown = evaluation.comparableStandings.filter(
    (e) =>
      !e.isPlayer &&
      e.boxSanctionUnknown &&
      evaluation.relevantOpponents.some((r) => r.carIdx === e.carIdx)
  );
  const finishedRelevant = evaluation.finishedEntries.filter(
    (f) => f.canPotentiallyAffectPlayer
  );
  const hasBoxUnknownInPlay =
    evaluation.playerBoxSanctionUnknown || relevantRivalBoxUnknown.length > 0;

  const buildFinishedRelevantNoticePt = (): string => {
    if (finishedRelevant.length === 0) return '';
    const list = finishedRelevant
      .slice(0, 3)
      .map((f) => formatFinishedEntryBriefPt(f))
      .join(', ');
    const more =
      finishedRelevant.length > 3
        ? ` e mais ${finishedRelevant.length - 3}`
        : '';
    return `${list}${more} já ${finishedRelevant.length === 1 ? 'terminou' : 'terminaram'} a corrida; sem tempos finais comparáveis enquanto ainda estamos em pista, não é possível confirmar a classificação virtual final`;
  };

  const partialCaveat = (() => {
    const notes: string[] = [];
    if (evaluation.playerLapRelationUnconfirmed) {
      notes.push(
        'a relação de volta do nosso carro face ao líder não está confirmada na telemetria atual (distância na volta indisponível na fronteira de meta)'
      );
    }
    if (evaluation.playerBoxSanctionUnknown && !evaluation.playerPenaltiesUnknown) {
      notes.push(
        `a existência de sanções de boxes do nosso carro (${playerMissingBoxFields || 'Drive-Through/Stop and Go'}) não está confirmada na telemetria atual (nunca assumida como zero), pelo que a posição não está assegurada`
      );
    }
    if (relevantRivalBoxUnknown.length > 0) {
      const rList = relevantRivalBoxUnknown
        .slice(0, 2)
        .map(
          (r) =>
            `${r.label} (${formatMissingBoxFieldsPt(r.unservedDriveThroughPens, r.unservedStopGoPens) || 'Drive-Through/Stop and Go'})`
        )
        .join(' e ');
      notes.push(
        `sanções de boxes não confirmadas na telemetria para ${rList}`
      );
    }
    if (finishedRelevant.length > 0) {
      notes.push(buildFinishedRelevantNoticePt());
    }
    if (evaluation.potentiallyRelevantUnknowns.length > 0) {
      const list = evaluation.potentiallyRelevantUnknowns
        .slice(0, 2)
        .map((u) => `${u.label} (P${u.actualPosition})`)
        .join(' e ');
      const hasUnconfirmedLap = evaluation.potentiallyRelevantUnknowns.some(
        (u) => u.reason === 'unconfirmed_lap_relation'
      );
      notes.push(
        hasUnconfirmedLap
          ? `projeção parcial porque faltam dados ou confirmação da relação de volta para ${list}`
          : `projeção parcial porque faltam dados confirmados para ${list}`
      );
    } else if (evaluation.distantIncompleteOpponents.length > 0) {
      notes.push(
        'comparação local válida na luta atual, sem cobertura global completa porque existem carros distantes com penalizações desconhecidas'
      );
    }
    if (evaluation.hasAmbiguousPositions) {
      notes.push(
        `existem posições ambíguas (${evaluation.ambiguousPositions.map((p) => `P${p}`).join(', ')})`
      );
    }
    return notes.length > 0 ? ` Nota: ${notes.join('; ')}.` : '';
  })();

  const boxSanctionCaveat = (() => {
    const relevantBox = evaluation.unresolvedSanctions.filter(
      (s) =>
        s.isPlayer ||
        evaluation.relevantOpponents.some((r) => r.carIdx === s.carIdx) ||
        finishedRelevant.some((f) => f.carIdx === s.carIdx)
    );
    if (relevantBox.length === 0) return '';
    const desc = relevantBox
      .map((s) => `${s.isPlayer ? 'o nosso carro' : s.label} (${s.summaryPt})`)
      .join(' e ');
    return ` Atenção às sanções de box por cumprir: ${desc} — a projeção temporal não converte Drive-Through nem Stop and Go em segundos.`;
  })();

  const formatRangeLabelPt = (): string => {
    if (!evaluation.virtualPositionRange) return 'indeterminada';
    const { min, max } = evaluation.virtualPositionRange;
    if (min === max) return `P${min}`;
    return `entre P${min} e P${max}`;
  };

  // -------------------------------------------------------------------------
  // 1. HEAD-TO-HEAD VIRTUAL ("Estou virtualmente à frente do Leclerc?", "E o Verstappen?")
  // -------------------------------------------------------------------------
  if (queryKind === 'head_to_head' && typeof targetCarIdx === 'number') {
    const cmp = comparePlayerVirtuallyWithOpponent(evaluation, targetCarIdx);
    if (!cmp.comparable || !cmp.target) {
      return {
        reply: `${cmp.reasonIfNotComparablePt || 'Não há dados suficientes para essa comparação virtual.'}${rcClause}`,
        referencedEntry: null,
      };
    }
    const t = cmp.target;
    const tBoxNote = t.hasPendingBoxSanction
      ? ` ${t.label} tem ainda ${formatBoxSanctionSummaryPt(t.unservedDriveThroughPens ?? 0, t.unservedStopGoPens ?? 0)} (sem conversão para segundos).`
      : '';
    const pBoxNote = cmp.playerHasPendingBoxSanction
      ? ` Atenção: temos sanção obrigatória de box por cumprir (sem conversão para segundos), o que compromete a projeção apenas temporal.`
      : '';
    const pBoxUnkNote = cmp.playerBoxSanctionUnknown
      ? ` Atenção: a existência de sanções de boxes do nosso carro (${playerMissingBoxFields || 'Drive-Through/Stop and Go'}) não está confirmada na telemetria atual (nunca assumida como zero), pelo que a comparação é apenas temporal e não assegurada.`
      : '';
    const tBoxUnkNote = cmp.targetBoxSanctionUnknown
      ? ` As sanções de boxes de ${t.label} (${formatMissingBoxFieldsPt(t.unservedDriveThroughPens, t.unservedStopGoPens) || 'Drive-Through/Stop and Go'}) não estão totalmente confirmadas na telemetria.`
      : '';
    const partialTail =
      !evaluation.globalCoverageComplete &&
      evaluation.distantIncompleteOpponents.length > 0
        ? ' Comparação direta válida entre ambos, mas sem cobertura global completa da grelha.'
        : '';

    if (cmp.isExactTie) {
      return {
        reply: `Virtualmente estamos empatados com ${t.label} (P${t.actualPosition} em pista, ${formatVirtualSecPt(t.virtualRelativeTimeSec)} segundos virtuais cada). A igualdade temporal não garante ficar à frente — precisamos de margem positiva.${pBoxNote}${tBoxNote}${pBoxUnkNote}${tBoxUnkNote}${partialTail}${rcClause}`,
        referencedEntry: t,
      };
    }

    if (cmp.playerAheadVirtually && cmp.marginSec !== null) {
      const temporalQualifier =
        cmp.playerBoxSanctionUnknown || cmp.playerHasPendingBoxSanction
          ? ' na projeção apenas temporal'
          : '';
      return {
        reply: `Sim, virtualmente estamos à frente de ${t.label} (P${t.actualPosition} em pista)${temporalQualifier} por ${formatVirtualSecPt(cmp.marginSec)} segundos (nós em ${formatVirtualSecPt(evaluation.playerVirtualTimeSec ?? 0)}s virtuais contra ${formatVirtualSecPt(t.virtualRelativeTimeSec)}s dele).${pBoxNote}${tBoxNote}${pBoxUnkNote}${tBoxUnkNote}${partialTail}${rcClause}`,
        referencedEntry: t,
      };
    }

    const deficit = Math.abs(cmp.marginSec ?? 0);
    return {
      reply: `Não, virtualmente estamos atrás de ${t.label} (P${t.actualPosition} em pista) por ${formatVirtualSecPt(deficit)} segundos (ele em ${formatVirtualSecPt(t.virtualRelativeTimeSec)}s virtuais contra ${formatVirtualSecPt(evaluation.playerVirtualTimeSec ?? 0)}s nossos); precisamos de ganhar mais de ${formatVirtualSecPt(deficit)} segundos face a ${t.label}.${pBoxNote}${tBoxNote}${pBoxUnkNote}${tBoxUnkNote}${partialTail}${rcClause}`,
      referencedEntry: t,
    };
  }

  // -------------------------------------------------------------------------
  // 2. POSIÇÃO VIRTUAL ("Qual é a minha posição virtual?", "Se terminar agora...")
  // -------------------------------------------------------------------------
  if (queryKind === 'virtual_position') {
    if (evaluation.playerPenaltiesUnknown) {
      return {
        reply: `Em pista estamos em P${evaluation.actualPosition ?? '?'}, mas sem confirmação completa das nossas penalizações de tempo na telemetria atual — não posso assumir 0 segundos nem calcular a posição virtual confirmada.${rcClause}`,
        referencedEntry: null,
      };
    }
    if (evaluation.playerLapsBehindLeader > 0) {
      return {
        reply: `Estamos em P${evaluation.actualPosition ?? '?'} em pista, com ${evaluation.playerLapsBehindLeader} ${evaluation.playerLapsBehindLeader === 1 ? 'volta' : 'voltas'} de atraso face ao líder. A classificação virtual por tempo relativo na volta do líder não se aplica a carros dobrados.${rcClause}`,
        referencedEntry: null,
      };
    }
    if (evaluation.playerLapRelationUnconfirmed) {
      return {
        reply: `Em pista estamos em P${evaluation.actualPosition ?? '?'}, mas a relação de volta face ao líder não está confirmada na telemetria atual (distância na volta indisponível na fronteira de meta), pelo que não é possível confirmar a posição virtual.${rcClause}`,
        referencedEntry: null,
      };
    }
    if (finishedRelevant.length > 0) {
      const rangeSuffix = evaluation.virtualPositionRange
        ? ` (estimativa condicionada ${formatRangeLabelPt()}, não substitui a classificação oficial)`
        : ' (posição virtual final indeterminada)';
      return {
        reply: `Em pista estamos em P${evaluation.actualPosition ?? '?'}, mas ${buildFinishedRelevantNoticePt()}${rangeSuffix}.${boxSanctionCaveat}${rcClause}`,
        referencedEntry: null,
      };
    }
    if (evaluation.virtualPosition === null || evaluation.virtualPositionRange === null) {
      return {
        reply: `Em pista estamos em P${evaluation.actualPosition ?? '?'}, mas faltam intervalos temporais confirmados na telemetria para calcular a posição virtual.${rcClause}`,
        referencedEntry: null,
      };
    }

    const rangeLabel = formatRangeLabelPt();
    const isExactPos =
      evaluation.virtualPositionRange.min === evaluation.virtualPositionRange.max;
    const temporalOnlyTag =
      evaluation.playerBoxSanctionUnknown || evaluation.playerHasPendingBoxSanction
        ? ' na projeção apenas temporal'
        : '';
    const posClause = isExactPos
      ? `em P${evaluation.virtualPosition} virtual${temporalOnlyTag}`
      : `numa posição virtual estimada ${rangeLabel}${temporalOnlyTag}`;

    const tiedLeaderRival = evaluation.isTiedWithVirtualLeader
      ? evaluation.comparableStandings.find(
          (e) => !e.isPlayer && e.virtualRank === 1
        ) ?? null
      : null;

    const leaderTail = evaluation.isTiedWithVirtualLeader && tiedLeaderRival
      ? ` Estamos empatados no tempo virtual da liderança com ${tiedLeaderRival.label} (P${tiedLeaderRival.actualPosition} em pista, ${formatVirtualSecPt(tiedLeaderRival.virtualRelativeTimeSec)}s), sem margem positiva.`
      : evaluation.virtualLeader && !evaluation.virtualLeader.isPlayer
      ? ` O líder virtual é ${evaluation.virtualLeader.label} (P${evaluation.virtualLeader.actualPosition} em pista), com um défice de ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec ?? 0)} segundos para nós (precisamos de ganhar mais de ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec ?? 0)} segundos).`
      : evaluation.nearestVirtualCarBehind
      ? evaluation.positionSecured
        ? ` Mantemos ${formatVirtualSecPt(evaluation.virtualMarginSec ?? 0)} segundos de margem virtual sobre ${evaluation.nearestVirtualCarBehind.label} (P${evaluation.nearestVirtualCarBehind.actualPosition} em pista).`
        : ` Temos uma margem apenas temporal de ${formatVirtualSecPt(evaluation.virtualMarginSec ?? 0)} segundos sobre ${evaluation.nearestVirtualCarBehind.label} (P${evaluation.nearestVirtualCarBehind.actualPosition} em pista), sem garantia de posição assegurada.`
      : '';

    const statusKind = evaluation.globalCoverageComplete
      ? 'Projeção condicionada com penalizações de tempo atuais'
      : 'Projeção parcial condicionada';

    return {
      reply: `Em pista estamos em P${evaluation.actualPosition}, mas ${posClause} (${statusKind}, não substitui a classificação oficial).${leaderTail}${boxSanctionCaveat}${partialCaveat}${rcClause}`,
      referencedEntry:
        evaluation.virtualLeader && !evaluation.virtualLeader.isPlayer
          ? evaluation.virtualLeader
          : evaluation.nearestVirtualThreat,
    };
  }

  // -------------------------------------------------------------------------
  // 3. LÍDER VIRTUAL ("Quem está virtualmente na liderança?")
  // -------------------------------------------------------------------------
  if (queryKind === 'virtual_leader') {
    if (evaluation.playerPenaltiesUnknown) {
      return {
        reply: `Não consigo confirmar o líder virtual de forma inequívoca porque as nossas penalizações de tempo não estão confirmadas na telemetria atual (nunca assumidas como 0 segundos).${rcClause}`,
        referencedEntry: null,
      };
    }
    if (finishedRelevant.length > 0 && !evaluation.virtualLeader) {
      return {
        reply: `Não consigo confirmar o líder virtual final porque ${buildFinishedRelevantNoticePt()}.${boxSanctionCaveat}${rcClause}`,
        referencedEntry: null,
      };
    }
    if (!evaluation.virtualLeader) {
      return {
        reply: `Não há dados temporais e de penalizações suficientes na telemetria atual para determinar o líder virtual.${partialCaveat}${rcClause}`,
        referencedEntry: null,
      };
    }
    const vl = evaluation.virtualLeader;
    if (evaluation.isTiedWithVirtualLeader) {
      const tiedRival =
        evaluation.comparableStandings.find(
          (e) => !e.isPlayer && e.virtualRank === 1
        ) ?? vl;
      return {
        reply: `A liderança virtual está empatada exatamente em ${formatVirtualSecPt(vl.virtualRelativeTimeSec)} segundos entre o nosso carro e ${tiedRival.label} (P${tiedRival.actualPosition} em pista). A igualdade temporal não garante a liderança — é necessária margem positiva.${boxSanctionCaveat}${partialCaveat}${rcClause}`,
        referencedEntry: tiedRival,
      };
    }
    if (vl.isPlayer) {
      const marginLabel = evaluation.positionSecured
        ? 'de margem virtual'
        : 'de margem apenas temporal (posição não assegurada)';
      const marginTxt =
        evaluation.nearestVirtualCarBehind && evaluation.virtualMarginSec !== null
          ? ` com ${formatVirtualSecPt(evaluation.virtualMarginSec)} segundos ${marginLabel} sobre ${evaluation.nearestVirtualCarBehind.label} (P${evaluation.nearestVirtualCarBehind.actualPosition} em pista)`
          : '';
      return {
        reply: `Estamos nós virtualmente na liderança${hasBoxUnknownInPlay ? ' na projeção apenas temporal' : ''} (P${evaluation.actualPosition} em pista)${marginTxt}.${boxSanctionCaveat}${partialCaveat}${rcClause}`,
        referencedEntry: evaluation.nearestVirtualCarBehind,
      };
    }
    const defTxt =
      evaluation.deficitToVirtualLeaderSec !== null
        ? ` Estamos a ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec)} segundos virtuais de ${vl.label} (precisamos de ganhar mais de ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec)} segundos).`
        : '';
    return {
      reply: `O líder virtual é ${vl.label} (P${vl.actualPosition} em pista, ${formatVirtualSecPt(vl.virtualRelativeTimeSec)} segundos virtuais).${defTxt}${boxSanctionCaveat}${partialCaveat}${rcClause}`,
      referencedEntry: vl,
    };
  }

  // -------------------------------------------------------------------------
  // 4. MAIOR AMEAÇA ("Quem é a minha maior ameaça?")
  // -------------------------------------------------------------------------
  if (queryKind === 'biggest_threat') {
    if (evaluation.playerPenaltiesUnknown) {
      return {
        reply: `Sem confirmação completa das nossas penalizações de tempo na telemetria atual, não posso confirmar com segurança quem é a principal ameaça virtual.${rcClause}`,
        referencedEntry: null,
      };
    }
    const threat = evaluation.nearestVirtualThreat;
    if (!threat) {
      if (finishedRelevant.length > 0) {
        return {
          reply: `Não consigo fechar a principal ameaça virtual apenas entre carros ativos porque ${buildFinishedRelevantNoticePt()}.${boxSanctionCaveat}${rcClause}`,
          referencedEntry: null,
        };
      }
      return {
        reply: `Não há adversários comparáveis com dados completos suficientes na telemetria atual para identificar a maior ameaça virtual.${partialCaveat}${rcClause}`,
        referencedEntry: null,
      };
    }
    const cmp = comparePlayerVirtuallyWithOpponent(evaluation, threat.carIdx);
    const threatRelation = cmp.isExactTie
      ? `está empatado exatamente connosco no tempo virtual (${formatVirtualSecPt(threat.virtualRelativeTimeSec)}s), sem margem de segurança`
      : cmp.playerAheadVirtually === false
      ? `já está virtualmente à nossa frente por ${formatVirtualSecPt(Math.abs(cmp.marginSec ?? 0))} segundos (${formatVirtualSecPt(threat.virtualRelativeTimeSec)}s virtuais contra ${formatVirtualSecPt(evaluation.playerVirtualTimeSec ?? 0)}s nossos)`
      : `está atrás de nós virtualmente por ${formatVirtualSecPt(cmp.marginSec ?? 0)} segundos (${formatVirtualSecPt(threat.virtualRelativeTimeSec)}s virtuais contra ${formatVirtualSecPt(evaluation.playerVirtualTimeSec ?? 0)}s nossos)`;

    return {
      reply: `A nossa maior ameaça virtual${finishedRelevant.length > 0 ? ' entre os carros ativos' : ''} é ${threat.label} (P${threat.actualPosition} em pista, ${threat.timePenaltySec}s de penalização): ${threatRelation}.${boxSanctionCaveat}${partialCaveat}${rcClause}`,
      referencedEntry: threat,
    };
  }

  // -------------------------------------------------------------------------
  // 5. PÓDIO ("Consigo terminar no pódio?")
  // -------------------------------------------------------------------------
  if (queryKind === 'podium_chance') {
    if (evaluation.playerPenaltiesUnknown) {
      return {
        reply: `Estamos em P${evaluation.actualPosition ?? '?'} em pista, mas sem confirmação completa das nossas penalizações na telemetria atual para avaliar o pódio virtual.${rcClause}`,
        referencedEntry: null,
      };
    }
    if (evaluation.playerLapRelationUnconfirmed) {
      return {
        reply: `Estamos em P${evaluation.actualPosition ?? '?'} em pista, mas a relação de volta face ao líder não está confirmada na telemetria atual para projetar a luta pelo pódio.${rcClause}`,
        referencedEntry: null,
      };
    }
    if (evaluation.virtualPositionRange === null) {
      return {
        reply: `Estamos em P${evaluation.actualPosition ?? '?'} em pista, mas faltam intervalos confirmados na telemetria para projetar a luta pelo pódio.${partialCaveat}${rcClause}`,
        referencedEntry: null,
      };
    }
    const rangeLabel = formatRangeLabelPt();
    if (evaluation.isVirtuallyInPodium === true) {
      const p4 =
        finishedRelevant.length === 0
          ? evaluation.comparableStandings[3] ?? null
          : null;
      const p4Txt =
        p4 && !p4.isPlayer && evaluation.marginOverVirtualP4Sec !== null
          ? evaluation.marginOverVirtualP4Sec <= VIRTUAL_STRATEGY_TIE_EPSILON_SEC
            ? ` Contudo, estamos empatados no limite do pódio com ${p4.label} (sem margem positiva).`
            : ` Temos ${formatVirtualSecPt(evaluation.marginOverVirtualP4Sec)} segundos de margem ${evaluation.positionSecured ? 'virtual' : 'apenas temporal'} sobre ${p4.label} (P${p4.actualPosition} em pista, 4.º virtual).`
          : '';
      return {
        reply: `Neste momento estamos virtualmente no pódio${hasBoxUnknownInPlay ? ' na projeção apenas temporal' : ''} (${rangeLabel}, P${evaluation.actualPosition} em pista)${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}.${p4Txt}${boxSanctionCaveat}${partialCaveat} Sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
        referencedEntry: p4 && !p4.isPlayer ? p4 : evaluation.nearestVirtualThreat,
      };
    }
    if (evaluation.isVirtuallyInPodium === false) {
      const p3 =
        finishedRelevant.length === 0
          ? evaluation.comparableStandings[2] ?? null
          : null;
      const p3Txt =
        p3 && !p3.isPlayer && evaluation.deficitToVirtualPodiumSec !== null
          ? ` Faltam-nos mais de ${formatVirtualSecPt(evaluation.deficitToVirtualPodiumSec)} segundos face a ${p3.label} (P${p3.actualPosition} em pista, 3.º virtual).`
          : '';
      return {
        reply: `Neste momento estamos fora do pódio virtual (${rangeLabel}, P${evaluation.actualPosition} em pista)${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}.${p3Txt}${boxSanctionCaveat}${partialCaveat} Alcançar o pódio depende da evolução do ritmo e da corrida, sem garantias.${mechClause}${rcClause}`,
        referencedEntry: p3 && !p3.isPlayer ? p3 : evaluation.nearestVirtualThreat,
      };
    }
    return {
      reply: `A posição no pódio virtual está incerta (${rangeLabel}, P${evaluation.actualPosition} em pista)${remTxt ? ` ${remTxt}` : ''} devido a empate, pilotos já terminados ou dados parciais.${boxSanctionCaveat}${partialCaveat} Sem garantias até à meta.${mechClause}${rcClause}`,
      referencedEntry: evaluation.nearestVirtualThreat,
    };
  }

  // -------------------------------------------------------------------------
  // 6. VANTAGEM NECESSÁRIA / POSSIBILIDADE DE VITÓRIA (Secção 7C unificada)
  // -------------------------------------------------------------------------
  const pos = evaluation.actualPosition ?? facts.standings.playerPosition ?? 0;
  const playerPenAvailable = Boolean(facts.penalties.playerPenaltiesAvailable);
  const playerPenSec: number | null = playerPenAvailable
    ? (facts.penalties.playerPenaltiesSec ?? null)
    : null;
  const playerDt: number | null = playerPenAvailable
    ? (facts.penalties.playerUnservedDriveThroughPens ?? null)
    : null;
  const playerSg: number | null = playerPenAvailable
    ? (facts.penalties.playerUnservedStopGoPens ?? null)
    : null;
  const playerHasTimePen = playerPenSec !== null && playerPenSec > 0;
  const playerHasBoxPen =
    (playerDt !== null && playerDt > 0) ||
    (playerSg !== null && playerSg > 0);
  const playerPenConfirmedClean =
    playerPenAvailable &&
    playerPenSec === 0 &&
    playerDt === 0 &&
    playerSg === 0;
  const playerPenHasUnknowns =
    !playerPenAvailable ||
    playerPenSec === null ||
    playerDt === null ||
    playerSg === null;

  const advP2 = facts.standings.advantageOverP2Sec;
  const gapLeader = facts.standings.gapToLeaderSec;
  const p2Entry = facts.standings.p2;
  const p2Label =
    p2Entry?.nameAvailable && p2Entry.name ? p2Entry.name : 'o P2';
  const p2Sec =
    p2Entry && p2Entry.penaltiesAvailable ? p2Entry.penaltiesSec : null;
  const p2Dt =
    p2Entry && p2Entry.penaltiesAvailable
      ? p2Entry.unservedDriveThroughPens
      : null;
  const p2Sg =
    p2Entry && p2Entry.penaltiesAvailable ? p2Entry.unservedStopGoPens : null;
  const p2HasBoxPen =
    (p2Dt !== null && p2Dt > 0) || (p2Sg !== null && p2Sg > 0);
  const p2ConfirmedClean = p2Sec === 0 && p2Dt === 0 && p2Sg === 0;

  const buildP2PenaltyFactClause = (): string => {
    if (!p2Entry || !p2Entry.penaltiesAvailable) {
      return 'sem confirmação na telemetria de eventuais penalizações dos adversários';
    }
    if (p2ConfirmedClean) {
      return `com ${p2Label} sem penalizações registadas (0 segundos confirmados na telemetria)`;
    }
    const p2Parts = formatPlayerPenaltyPartsPt(p2Sec, p2Dt, p2Sg);
    if (p2Parts.length > 0) {
      const partialTail =
        p2Sec === null ? ' (penalizações de tempo não confirmadas)' : '';
      return `com ${p2Label} a registar ${p2Parts.join(' e ')} na telemetria${partialTail}`;
    }
    return `com leitura parcial das penalizações de ${p2Label} na telemetria (sem confirmação completa de eventuais penalizações de tempo)`;
  };
  const p2PenaltyClause = buildP2PenaltyFactClause();

  // Caso A: Jogador em P1 em pista
  if (pos === 1) {
    // 1. Sanção de box pendente do jogador tem prioridade absoluta (preserva R01, R02)
    if (playerHasBoxPen) {
      const playerBoxSummary = formatPlayerPenaltyPartsPt(
        playerPenSec,
        playerDt,
        playerSg
      ).join(' e ');
      const advClause =
        advP2 !== null
          ? `com ${formatVirtualSecPt(advP2)} segundos de vantagem em pista sobre ${p2Label}`
          : `sem intervalo temporal confirmado para ${p2Label}`;
      const partialTimeTail =
        playerPenSec === null
          ? ' (penalizações de tempo do nosso carro não confirmadas na telemetria)'
          : '';
      return {
        reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, ${advClause}. Contudo, temos ${playerBoxSummary}${partialTimeTail} — sanção de box obrigatória a cumprir na via das boxes (sem conversão para segundos), ${p2PenaltyClause}. A liderança fica comprometida até cumprir a sanção nas boxes; mantém ritmo limpo, sem garantias até à bandeira de xadrez.${partialCaveat}${mechClause}${rcClause}`,
        referencedEntry: evaluation.nearestVirtualThreat,
      };
    }

    // 2. Penalizações do jogador não confirmadas (preserva R11, V07)
    if (!playerPenConfirmedClean && playerPenHasUnknowns && !playerHasTimePen) {
      const advTxt =
        advP2 !== null
          ? ` com uma vantagem de ${formatVirtualSecPt(advP2)} segundos sobre ${p2Label}`
          : ' (sem intervalo temporal confirmado para o P2)';
      return {
        reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''}${advTxt}, ${fuelClause}, mas sem confirmação completa das nossas penalizações na telemetria atual (${p2PenaltyClause}). Sem essa confirmação não posso assumir ausência de penalizações nem calcular posição virtual confirmada; mantém ritmo consistente, sem garantias até à meta.${mechClause}${rcClause}`,
        referencedEntry: evaluation.nearestVirtualThreat,
      };
    }

    // 3. Jogador em P1 com penalização de tempo confirmada mas sem gap confirmado (preserva R03, V09)
    if (
      playerHasTimePen &&
      playerPenSec !== null &&
      advP2 === null &&
      !evaluation.localComparisonValid
    ) {
      return {
        reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, mas temos ${playerPenSec} segundos de penalização e não há intervalo temporal confirmado para ${p2Label} (${p2PenaltyClause}). Sem o intervalo confirmado face a ${p2Label}, não é possível avaliar a margem efetiva nem assumir cenário favorável — mantém ritmo limpo, sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
        referencedEntry: null,
      };
    }

    // 4. Jogador em P1 com classificação virtual comparável (multi-adversário — V01, V02, V03, V05, V06, V08, V10, V12, R05, R06, R07)
    if (
      evaluation.localComparisonValid &&
      evaluation.playerVirtualTimeSec !== null
    ) {
      const vl = evaluation.virtualLeader;
      const threat = evaluation.nearestVirtualThreat;

      // 4a. Outro adversário (ex.: Verstappen em P3 no cenário Monza V01, ou P2) lidera virtualmente!
      if (
        vl &&
        !vl.isPlayer &&
        evaluation.deficitToVirtualLeaderSec !== null &&
        evaluation.deficitToVirtualLeaderSec > VIRTUAL_STRATEGY_TIE_EPSILON_SEC
      ) {
        const rangeLabel = formatRangeLabelPt();
        const deficit = evaluation.deficitToVirtualLeaderSec;
        const neededTrackGap = roundSec3(
          (playerPenSec ?? 0) - vl.timePenaltySec
        );
        const rivalPenClause =
          vl.timePenaltySec > 0
            ? `${vl.timePenaltySec} segundos de penalização`
            : 'sem penalizações registadas (0 segundos confirmados)';
        const needGapTxt =
          neededTrackGap > 0
            ? ` (precisamos de abrir mais de ${formatVirtualSecPt(neededTrackGap)} segundos em pista sobre ${vl.label}, ou seja, recuperar mais de ${formatVirtualSecPt(deficit)} segundos face a ele)`
            : ` (faltam cerca de ${formatVirtualSecPt(deficit)} segundos face a ${vl.label})`;
        const alsoP2Note =
          p2Entry &&
          p2Entry.carIdx !== vl.carIdx &&
          evaluation.comparableStandings.some((e) => e.carIdx === p2Entry.carIdx)
            ? ` ${p2Label} (P2 em pista) surge atrás de nós na classificação virtual.`
            : '';

        return {
          reply: `Estamos em P1 em pista${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, mas com ${playerPenSec ?? 0} segundos de penalização descemos virtualmente para ${rangeLabel}. O líder virtual e maior ameaça é ${vl.label} (P${vl.actualPosition} em pista, +${formatVirtualSecPt(vl.relativeTimeToLeaderSec)}s, ${rivalPenClause}), com um défice de ${formatVirtualSecPt(deficit)} segundos para nós${needGapTxt}.${alsoP2Note}${boxSanctionCaveat}${partialCaveat} Mantém ritmo limpo, sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
          referencedEntry: vl,
        };
      }

      // 4b. Empate temporal exato no topo virtual (preserva R05, R06, V06)
      if (evaluation.isTiedWithVirtualLeader && threat && !threat.isPlayer) {
        const netPenDiff = Math.max(
          0,
          (playerPenSec ?? 0) - threat.timePenaltySec
        );
        const penComparisonTxt =
          threat.timePenaltySec > 0
            ? `Temos ${playerPenSec} segundos de penalização e ${threat.label} (P${threat.actualPosition} em pista) regista ${threat.timePenaltySec} segundos confirmados — a vantagem em pista iguala exatamente a diferença de penalizações (${netPenDiff} segundos), sem margem de segurança; precisamos de abrir vantagem positiva sobre ${threat.label}.`
            : `Contudo, temos ${playerPenSec} segundos de penalização e uma vantagem de exatamente ${formatVirtualSecPt(threat.relativeTimeToLeaderSec)} segundos sobre ${threat.label} (P${threat.actualPosition} em pista, 0 segundos confirmados). A vantagem em pista iguala exatamente a penalização, sem margem de segurança — precisamos de abrir vantagem acima de ${playerPenSec} segundos face a ${threat.label} para proteger o primeiro lugar.`;
        return {
          reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}. ${penComparisonTxt}${boxSanctionCaveat}${partialCaveat} Sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
          referencedEntry: threat,
        };
      }

      // 4c. Jogador lidera em pista E virtualmente (com ou sem penalização própria)
      if (playerHasTimePen && playerPenSec !== null && threat && !threat.isPlayer) {
        // Ameaça direta tem sanção de box por cumprir (preserva R07 caso 3 & V12)
        if (threat.hasPendingBoxSanction) {
          const tBoxParts = formatPlayerPenaltyPartsPt(
            threat.timePenaltySec,
            threat.unservedDriveThroughPens,
            threat.unservedStopGoPens
          );
          return {
            reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, com ${formatVirtualSecPt(threat.relativeTimeToLeaderSec)} segundos de vantagem em pista sobre ${threat.label} (P${threat.actualPosition}). Temos ${playerPenSec} segundos de penalização, mas ${threat.label} regista ${tBoxParts.join(' e ')} na telemetria (sem conversão para segundos).${partialCaveat} Mantém ritmo consistente, sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
            referencedEntry: threat,
          };
        }

        const margin = evaluation.virtualMarginSec ?? 0;
        const neededTrackGap = Math.max(
          0,
          playerPenSec - threat.timePenaltySec
        );
        const threatPenTxt =
          threat.timePenaltySec > 0
            ? `enquanto ${threat.label} (P${threat.actualPosition} em pista) regista ${threat.timePenaltySec} segundos confirmados na telemetria — corresponde a uma margem virtual de ${formatVirtualSecPt(margin)} segundos a nosso favor`
            : `com ${threat.label} (P${threat.actualPosition} em pista) sem penalizações registadas (0 segundos confirmados), o que nos dá uma margem virtual efetiva de ${formatVirtualSecPt(margin)} segundos a nosso favor`;
        const keepAdvTxt =
          queryKind === 'required_margin' && neededTrackGap > 0
            ? ` Precisamos de manter mais de ${formatVirtualSecPt(neededTrackGap)} segundos de vantagem em pista sobre ${threat.label}.`
            : '';
        const toneTxt =
          evaluation.positionSecured ||
          (evaluation.potentiallyRelevantUnknowns.length === 0 &&
            evaluation.unresolvedSanctions.length === 0 &&
            !hasBoxUnknownInPlay &&
            finishedRelevant.length === 0)
            ? `Mantendo consistência e sem incidentes, o cenário frente a ${threat.label} é favorável, mas a vitória nunca está garantida até à bandeira de xadrez.`
            : 'Mantém ritmo consistente — a posição não está assegurada devido às limitações atuais, sem garantias até à meta.';

        return {
          reply: `Estamos a liderar em P1 em pista e virtualmente${hasBoxUnknownInPlay ? ' na projeção apenas temporal' : ''}${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, com ${formatVirtualSecPt(threat.relativeTimeToLeaderSec)} segundos de vantagem em pista sobre ${threat.label}. Temos ${playerPenSec} segundos de penalização, ${threatPenTxt}.${keepAdvTxt}${boxSanctionCaveat}${partialCaveat} ${toneTxt}${mechClause}${rcClause}`,
          referencedEntry: threat,
        };
      }

      // 4d. Jogador em P1 confirmado limpo (0s, 0 DT, 0 SG) e líder virtual (V02, V08, V10)
      const threatBehind = evaluation.nearestVirtualCarBehind;
      const marginBehindTxt =
        threatBehind && evaluation.virtualMarginSec !== null
          ? ` com ${formatVirtualSecPt(evaluation.virtualMarginSec)} segundos de vantagem ${evaluation.positionSecured ? 'virtual' : 'apenas temporal'} sobre ${threatBehind.label} (P${threatBehind.actualPosition} em pista)`
          : advP2 !== null
          ? ` com uma vantagem de ${formatVirtualSecPt(advP2)} segundos sobre ${p2Label}`
          : ' (sem intervalo temporal confirmado para o P2)';
      const cautiousTail =
        evaluation.potentiallyRelevantUnknowns.length > 0 ||
        evaluation.unresolvedSanctions.length > 0 ||
        hasBoxUnknownInPlay ||
        finishedRelevant.length > 0
          ? ' Mantém ritmo consistente; com dados parciais ou sanções pendentes não assumimos a posição como assegurada, sem garantias até à meta.'
          : ' Mantendo consistência e sem incidentes, estamos em boa posição para lutar pela vitória, embora nada esteja garantido até à meta.';
      return {
        reply: `Estamos a liderar em P1 em pista e virtualmente${hasBoxUnknownInPlay ? ' na projeção apenas temporal' : ''}${remTxt ? ` ${remTxt}` : ''}${marginBehindTxt}, sem penalizações registadas e ${fuelClause}.${boxSanctionCaveat}${partialCaveat}${cautiousTail}${mechClause}${rcClause}`,
        referencedEntry: threatBehind,
      };
    }

    // 5. Fallback P1 quando penalizações dos adversários são desconhecidas (preserva V27 — Monza anterior!)
    if (playerHasTimePen && playerPenSec !== null && advP2 !== null) {
      if (Math.abs(advP2 - playerPenSec) <= VIRTUAL_STRATEGY_TIE_EPSILON_SEC) {
        return {
          reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}. Temos ${playerPenSec} segundos de penalização e uma vantagem de exatamente ${formatVirtualSecPt(advP2)} segundos sobre ${p2Label}, ${p2PenaltyClause}. A vantagem iguala exatamente a nossa penalização, sem margem de segurança caso ${p2Label} não tenha penalizações equivalentes — precisamos de abrir vantagem acima de ${playerPenSec} segundos para proteger o primeiro lugar, sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
          referencedEntry: null,
        };
      }
      if (advP2 < playerPenSec - VIRTUAL_STRATEGY_TIE_EPSILON_SEC) {
        return {
          reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}. Temos ${playerPenSec} segundos de penalização e uma vantagem de ${formatVirtualSecPt(advP2)} segundos sobre ${p2Label}, ${p2PenaltyClause}. Caso ${p2Label} não tenha penalizações equivalentes, precisaríamos de aumentar a vantagem para mais de ${playerPenSec} segundos para proteger o primeiro lugar, sem garantias até à bandeira de xadrez.${mechClause}${rcClause}`,
          referencedEntry: null,
        };
      }
      const netMarginMin = roundSec3(advP2 - playerPenSec);
      return {
        reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''} e ${fuelClause}, com ${formatVirtualSecPt(advP2)} segundos de vantagem sobre ${p2Label} e ${playerPenSec} segundos de penalização (margem mínima de ${formatVirtualSecPt(netMarginMin)} segundos assumindo ${p2Label} sem penalizações, ${p2PenaltyClause}). Mantendo consistência e sem incidentes, o cenário é favorável, mas a vitória nunca está garantida até à meta.${mechClause}${rcClause}`,
        referencedEntry: null,
      };
    }

    const advTxt =
      advP2 !== null
        ? ` com uma vantagem de ${formatVirtualSecPt(advP2)} segundos sobre ${p2Label}`
        : ' (sem intervalo temporal confirmado para o P2)';
    return {
      reply: `Estamos a liderar em P1${remTxt ? ` ${remTxt}` : ''}${advTxt}, sem penalizações registadas e ${fuelClause} (${p2PenaltyClause}). Mantendo consistência e sem incidentes, estamos em boa posição para lutar pela vitória, embora nada esteja garantido até à meta.${partialCaveat}${mechClause}${rcClause}`,
      referencedEntry: null,
    };
  }

  // Caso B: Jogador em posição diferente de P1 (P2, P3, P4+ — inclui V04, R04)
  const gapLeadTxt =
    gapLeader !== null
      ? ` a ${formatVirtualSecPt(gapLeader)} segundos do líder`
      : ' (sem distância confirmada ao líder)';
  const playerPartsNonP1 = formatPlayerPenaltyPartsPt(
    playerPenSec,
    playerDt,
    playerSg
  );
  const penNote =
    playerPartsNonP1.length > 0
      ? playerHasBoxPen
        ? ` Temos ainda ${playerPartsNonP1.join(' e ')} (sanção de box a cumprir na via das boxes, sem conversão para segundos).`
        : ` Temos ainda ${playerPartsNonP1.join(' e ')}.`
      : playerPenHasUnknowns
      ? ' As nossas penalizações não estão totalmente confirmadas na telemetria atual.'
      : '';

  // Se existem pilotos FINISHED relevantes à frente do jogador ainda ativo em pista (HF-02):
  if (finishedRelevant.length > 0) {
    const rangeNote = evaluation.virtualPositionRange
      ? ` A estimativa condicionada situa-nos em ${formatRangeLabelPt()} (não substitui a classificação oficial).`
      : '';
    return {
      reply: `Estamos em P${pos}${remTxt ? ` ${remTxt}` : ''}${gapLeadTxt}, ${fuelClause}.${penNote} ${buildFinishedRelevantNoticePt()}.${rangeNote}${boxSanctionCaveat}${mechClause}${rcClause}`,
      referencedEntry: null,
    };
  }

  // Se o jogador em P2+ ganhou posições virtuais (ex.: V04 — jogador P4 passa a virtual P1!)
  if (
    evaluation.localComparisonValid &&
    evaluation.virtualPosition !== null &&
    evaluation.virtualPositionRange !== null &&
    !playerHasBoxPen
  ) {
    const rangeLabel = formatRangeLabelPt();
    if (
      evaluation.virtualPosition === 1 &&
      evaluation.virtualLeader?.isPlayer &&
      !evaluation.isTiedWithVirtualLeader
    ) {
      const behind = evaluation.nearestVirtualCarBehind;
      const behindTxt =
        behind && evaluation.virtualMarginSec !== null
          ? ` com ${formatVirtualSecPt(evaluation.virtualMarginSec)} segundos de margem ${evaluation.positionSecured ? 'virtual' : 'apenas temporal'} sobre ${behind.label} (P${behind.actualPosition} em pista)`
          : '';
      return {
        reply: `Estamos em P${pos}${remTxt ? ` ${remTxt}` : ''}${gapLeadTxt}, ${fuelClause}.${penNote} Contudo, considerando as penalizações confirmadas dos adversários, subimos virtualmente para a liderança${hasBoxUnknownInPlay ? ' na projeção apenas temporal' : ''} (${rangeLabel})${behindTxt}.${boxSanctionCaveat}${partialCaveat} Mantém ritmo limpo — nada está garantido até à meta.${mechClause}${rcClause}`,
        referencedEntry: behind,
      };
    }

    const vl = evaluation.virtualLeader;
    const virtNote =
      vl && !vl.isPlayer && evaluation.deficitToVirtualLeaderSec !== null
        ? evaluation.deficitToVirtualLeaderSec <= VIRTUAL_STRATEGY_TIE_EPSILON_SEC
          ? ` Virtualmente estamos em ${rangeLabel}, empatados com ${vl.label} no tempo virtual (sem margem positiva).`
          : ` Virtualmente estamos em ${rangeLabel}, a ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec)} segundos do líder virtual ${vl.label} (P${vl.actualPosition} em pista) — precisamos de ganhar mais de ${formatVirtualSecPt(evaluation.deficitToVirtualLeaderSec)} segundos.`
        : ` Posição virtual estimada: ${rangeLabel}.`;

    return {
      reply: `Estamos em P${pos}${remTxt ? ` ${remTxt}` : ''}${gapLeadTxt}, ${fuelClause}.${penNote}${virtNote}${boxSanctionCaveat}${partialCaveat} Lutar pela vitória depende do ritmo e de como evoluir a corrida — não há garantias.${mechClause}${rcClause}`,
      referencedEntry: vl && !vl.isPlayer ? vl : evaluation.nearestVirtualThreat,
    };
  }

  // Fallback não-P1 (preserva R04 e casos sem cobertura virtual)
  const leaderEntry = facts.standings.leader;
  const leaderPenNote = (() => {
    if (!leaderEntry || leaderEntry.isPlayer || !leaderEntry.penaltiesAvailable) {
      return ' Sem confirmação de eventuais penalizações dos adversários,';
    }
    const lSec = leaderEntry.penaltiesSec;
    const lDt = leaderEntry.unservedDriveThroughPens;
    const lSg = leaderEntry.unservedStopGoPens;
    if (lSec === 0 && lDt === 0 && lSg === 0) {
      return ' O líder não tem penalizações registadas na telemetria (0 segundos confirmados).';
    }
    const lParts = formatPlayerPenaltyPartsPt(lSec, lDt, lSg);
    if (lParts.length === 0) {
      return ' Sem confirmação completa das penalizações do líder na telemetria,';
    }
    const partialLeadTail =
      lSec === null ? ' (penalizações de tempo não confirmadas)' : '';
    return ` O líder regista ${lParts.join(' e ')}${partialLeadTail}.`;
  })();
  const fightVerb = leaderPenNote.trimEnd().endsWith('.') ? 'Lutar' : 'lutar';

  return {
    reply: `Estamos em P${pos}${remTxt ? ` ${remTxt}` : ''}${gapLeadTxt}, ${fuelClause}.${penNote}${leaderPenNote} ${fightVerb} pela vitória depende do ritmo e de como evoluir a corrida — não há garantias.${partialCaveat}${mechClause}${rcClause}`,
    referencedEntry: evaluation.nearestVirtualThreat,
  };
}
