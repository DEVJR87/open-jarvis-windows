/**
 * J.A.R.V.I.S. — STARK OS — F1.6-B (INT-07: RADIO ARBITER INTELLIGENCE)
 *
 * Camada central e isolada de arbitragem das comunicações do engenheiro de pista.
 * Reutiliza integralmente a fila existente de `f1TelemetryEngine.ts` (zero filas paralelas
 * incompatíveis), adicionando:
 * 1. Escala coerente de 5 níveis de prioridade (`F1RadioArbiterTier` 1..5) alinhada com `F1AlertPriority` (1|2|3).
 * 2. Revalidação antes do despacho (Race Control, SC/VSC, danos críticos, ERS/DRS, mudança de posição,
 *    Flashback, sessão, cancelamento de monitorização, identidade do adversário e estado terminal).
 * 3. Gestão inteligente do silêncio (cooldowns semânticos limitados por tópico, supressão de ruído
 *    de baixa prioridade durante urgência crítica, sem nunca suprimir alertas críticos novos nem
 *    monitorizações estruturais com `notificationId` próprio).
 * 4. Ciclo de vida explícito de confirmação de entrega (`PENDING`, `QUEUED`, `EXTRACTED`, `ACCEPTED`,
 *    `PLAYING`, `PLAYED`, `INTERRUPTED`, `CANCELLED`, `EXPIRED`) com validação de geração/sessão
 *    e proteção idempotente contra confirmações duplicadas.
 * 5. Sinalização segura de interrupção (`interruptLowerPriority`) exclusivamente para alertas críticos F1
 *    sobre mensagens táticas F1 de baixa prioridade — nunca afetando respostas pessoais nem temporizadores.
 */

export type F1RadioArbiterTier = 1 | 2 | 3 | 4 | 5;

export type F1RadioSemanticTopic =
  | 'terminal_summary'
  | 'critical_safety'
  | 'race_control'
  | 'penalty'
  | 'opponent_watch'
  | 'pit_recommendation'
  | 'position_update'
  | 'fuel_warning'
  | 'tyre_wear'
  | 'ers_notice'
  | 'combat_drs'
  | 'combat_attack'
  | 'combat_defend'
  | 'radio_status'
  | 'race_start'
  | 'pace_ambient';

export type F1RadioDeliveryState =
  | 'PENDING'
  | 'QUEUED'
  | 'EXTRACTED'
  | 'ACCEPTED'
  | 'PLAYING'
  | 'PLAYED'
  | 'INTERRUPTED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface F1RadioDeliveryRecord {
  alertId: string;
  sessionUID: string;
  serverGenerationId: string;
  queueEpoch: number;
  category: string;
  tier: F1RadioArbiterTier;
  topic: F1RadioSemanticTopic;
  state: F1RadioDeliveryState;
  createdAtMs: number;
  updatedAtMs: number;
  extractedAtMs?: number;
  acceptedAtMs?: number;
  playingAtMs?: number;
  playedAtMs?: number;
  terminalReason?: string;
  ownerClientSessionId?: string;
}

export interface RadioArbiterAdmissionInput {
  text: string;
  priority: 1 | 2 | 3;
  category: string;
  isTerminalSummary: boolean;
  hasStructuralAlertId: boolean;
  allowVerifiedRepeat: boolean;
  nowMs: number;
  currentLap: number;
  existingQueueMaxTier: F1RadioArbiterTier | 0;
}

export interface RadioArbiterAdmissionDecision {
  admitted: boolean;
  reason?: string;
  tier: F1RadioArbiterTier;
  topic: F1RadioSemanticTopic;
  interruptLowerPriority: boolean;
}

export interface RadioArbiterRevalidationCandidate {
  alertId?: string;
  text: string;
  priority: 1 | 2 | 3;
  category: string;
  isTerminalSummary: boolean;
  createdAtMs: number;
  sessionUID: string;
  queueEpoch: number;
  arbiterTier?: F1RadioArbiterTier;
  snapshotPosition?: number;
  opponentWatchWatchId?: string;
  opponentWatchNotificationId?: string;
  opponentWatchCarIdx?: number;
  opponentWatchExpectedName?: string;
}

export interface RadioArbiterRevalidationContext {
  nowMs: number;
  maxTacticalAgeMs: number;
  currentSessionUID: string;
  currentQueueEpoch: number;
  isTerminalSession: boolean;
  currentPosition: number;
  currentPitStatus: number;
  isCombatBlockedForCategory: (category: string) => boolean;
  isWatchCancelled: (
    sessionUID: string,
    watchId?: string,
    notificationId?: string
  ) => boolean;
  resolveParticipantNameByCarIdx?: (carIdx: number) => string | null;
}

export interface RadioArbiterRevalidationResult {
  valid: boolean;
  reason?:
    | 'expired'
    | 'session_changed'
    | 'flashback_epoch_changed'
    | 'terminal_session'
    | 'combat_or_mechanical_blocked'
    | 'watch_cancelled'
    | 'opponent_identity_changed'
    | 'position_changed_obsolete';
}

export interface RadioArbiterClientAckInput {
  alertId: string;
  sessionUID?: string;
  serverGenerationId: string;
  state: 'ACCEPTED' | 'PLAYING' | 'PLAYED' | 'INTERRUPTED' | 'CANCELLED' | 'EXPIRED';
  reason?: string;
  nowMs?: number;
  clientSessionId?: string;
}

export interface RadioArbiterClientAckResult {
  accepted: boolean;
  duplicateIgnored?: boolean;
  reason?: string;
  record?: F1RadioDeliveryRecord;
}

export interface F1RadioArbiterStats {
  suppressedBySmartSilence: number;
  suppressedByHighUrgency: number;
  suppressedMidRaceStart: number;
  revalidationRejectedCount: number;
  clientAcksAccepted: number;
  clientAcksDuplicateIgnored: number;
  clientAcksRejected: number;
  trackedRecordsCount: number;
  reconciledExpiredCount: number;
}

const MAX_DELIVERY_RECORDS = 100;
const MAX_TOPIC_COOLDOWNS = 32;
// RE-16 / RE-18: Janelas limitadas para reconciliação de entregas extraídas/em reprodução sem ACK terminal
// (evita órfãos permanentes e desconexões silenciosas sem nunca marcar falsamente PLAYED nem ressuscitar alertas).
export const RADIO_UNCONFIRMED_EXTRACTED_TIMEOUT_MS = 20_000;
export const RADIO_UNCONFIRMED_PLAYING_TIMEOUT_MS = 45_000;

const TOPIC_COOLDOWN_MS: Partial<Record<F1RadioSemanticTopic, number>> = {
  pit_recommendation: 20_000,
  position_update: 10_000,
  fuel_warning: 30_000,
  tyre_wear: 25_000,
  ers_notice: 18_000,
  combat_drs: 8_000,
  combat_attack: 10_000,
  combat_defend: 10_000,
  radio_status: 15_000,
  pace_ambient: 20_000,
};

const DELIVERY_STATE_RANK: Record<F1RadioDeliveryState, number> = {
  PENDING: 0,
  QUEUED: 1,
  EXTRACTED: 2,
  ACCEPTED: 3,
  PLAYING: 4,
  PLAYED: 5,
  INTERRUPTED: 5,
  CANCELLED: 5,
  EXPIRED: 5,
};

const deliveryRecords = new Map<string, F1RadioDeliveryRecord>();
const topicLastAcceptedAtMs = new Map<
  F1RadioSemanticTopic,
  { atMs: number; priority: 1 | 2 | 3; tier: F1RadioArbiterTier }
>();

const arbiterStats: F1RadioArbiterStats = {
  suppressedBySmartSilence: 0,
  suppressedByHighUrgency: 0,
  suppressedMidRaceStart: 0,
  revalidationRejectedCount: 0,
  clientAcksAccepted: 0,
  clientAcksDuplicateIgnored: 0,
  clientAcksRejected: 0,
  trackedRecordsCount: 0,
  reconciledExpiredCount: 0,
};

function normalizeForTopic(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function classifyRadioSemanticTopic(
  text: string,
  category: string,
  isTerminalSummary: boolean,
  priority: 1 | 2 | 3
): F1RadioSemanticTopic {
  if (isTerminalSummary || category === 'terminal_summary') {
    return 'terminal_summary';
  }
  if (category === 'opponent_watch') {
    return 'opponent_watch';
  }
  if (category === 'penalty') {
    return 'penalty';
  }
  const norm = normalizeForTopic(text);
  if (/\b(radio\s+ligado|foco\s+no\s+arranque)\b/.test(norm)) {
    return 'race_start';
  }
  if (
    /\b(radio\s+(?:de\s+pista\s+)?reconectado|telemetria\s+(?:operacional|reconectada|restabelecida)|ligacao\s+restabelecida)\b/.test(
      norm
    )
  ) {
    return 'radio_status';
  }
  if (category === 'combat_drs') {
    return 'combat_drs';
  }
  if (category === 'combat_attack') {
    return 'combat_attack';
  }
  if (category === 'combat_defend') {
    return 'combat_defend';
  }
  if (category === 'combat_ers') {
    return 'ers_notice';
  }
  if (
    category === 'race_control' ||
    /\b(bandeira\s+vermelha|safety\s+car|vsc|bandeira\s+amarela|relancamento)\b/.test(
      norm
    )
  ) {
    if (
      priority === 3 &&
      /\b(bandeira\s+vermelha|dano\s+critico|aborta|nao\s+forces|encosta|imobiliza)\b/.test(
        norm
      )
    ) {
      return 'critical_safety';
    }
    return 'race_control';
  }
  if (category === 'damage') {
    if (
      priority === 3 ||
      /\b(critico|critica|terminal|furo|partiu|gripou|avaria|falha)\b/.test(norm)
    ) {
      return 'critical_safety';
    }
    return 'tyre_wear';
  }
  if (category === 'pit' || /\b(box(?:es)?|pit\s+lane|paragem)\b/.test(norm)) {
    return 'pit_recommendation';
  }
  if (/\b(combustivel|deposito|lift\s+and\s+coast)\b/.test(norm)) {
    return 'fuel_warning';
  }
  if (/\b(pneu|pneus|desgaste|borracha|bolhas)\b/.test(norm)) {
    return 'tyre_wear';
  }
  if (/\b(bateria|ers|ultrapassagem|hotlap)\b/.test(norm)) {
    return 'ers_notice';
  }
  if (/\b(ultrapassaste|perdeste\s+posicao|subimos\s+para\s+p|caimos\s+para\s+p|agora\s+em\s+p\d+)\b/.test(norm)) {
    return 'position_update';
  }
  return 'pace_ambient';
}

export function resolveRadioArbiterTier(
  text: string,
  priority: 1 | 2 | 3,
  category: string,
  isTerminalSummary: boolean,
  topic: F1RadioSemanticTopic
): F1RadioArbiterTier {
  if (isTerminalSummary || topic === 'terminal_summary') {
    return 5;
  }
  const norm = normalizeForTopic(text);

  // Nível 5 — Prioridade máxima: danos terminais, risco mecânico crítico, bandeira vermelha,
  // alterações críticas de Race Control e instruções urgentes de segurança.
  if (topic === 'critical_safety') {
    return 5;
  }
  if (
    priority === 3 &&
    (category === 'damage' ||
      /\b(bandeira\s+vermelha|desqualific|bandeira\s+preta|dano\s+critico|motor\s+partiu|motor\s+gripou|furo|falha\s+terminal|aborta\s+o\s+ataque)\b/.test(
        norm
      ))
  ) {
    return 5;
  }

  // Avisos operacionais de ligação/arranque não constituem crises críticas de urgência elevada (nível 4),
  // evitando suprimir alertas legítimos de DRS/ERS enquanto aguardam extração na fila.
  if (topic === 'radio_status' || topic === 'race_start') {
    return 2;
  }

  // Nível 4 — Prioridade elevada: Safety Car, VSC, penalizações, recomendações urgentes de boxes,
  // avarias importantes.
  if (
    priority === 3 ||
    category === 'race_control' ||
    category === 'penalty' ||
    (category === 'damage' && priority === 2) ||
    (category === 'pit' && priority >= 2)
  ) {
    return 4;
  }

  // Nível 3 — Prioridade intermédia: monitorizações de adversários e alterações estratégicas relevantes.
  if (
    category === 'opponent_watch' ||
    priority === 2 ||
    category === 'collision_inspection'
  ) {
    return 3;
  }

  // Nível 1 — Prioridade reduzida: comentários motivacionais / informativos não urgentes.
  if (
    category === 'tactical' &&
    priority === 1 &&
    /\b(bom\s+trabalho|continua\s+assim|muito\s+bem|foco\s+total|excelente\s+ritmo|mantem\s+a\s+calma)\b/.test(
      norm
    )
  ) {
    return 1;
  }

  // Nível 2 — Prioridade normal: gestão de pneus, combustível, ERS, ritmo e posição.
  return 2;
}

export function evaluateRadioArbiterAdmission(
  input: RadioArbiterAdmissionInput
): RadioArbiterAdmissionDecision {
  const topic = classifyRadioSemanticTopic(
    input.text,
    input.category,
    input.isTerminalSummary,
    input.priority
  );
  const tier = resolveRadioArbiterTier(
    input.text,
    input.priority,
    input.category,
    input.isTerminalSummary,
    topic
  );
  const interruptLowerPriority = tier === 5;

  // Nunca suprimir comunicados terminais, monitorizações estruturais ou alertas com repetição verificada
  if (
    input.isTerminalSummary ||
    input.hasStructuralAlertId ||
    input.allowVerifiedRepeat
  ) {
    return { admitted: true, tier, topic, interruptLowerPriority };
  }

  // Nunca anunciar mensagem de arranque a meio da corrida (RE-15 / Secção 23)
  if (topic === 'race_start' && input.currentLap > 1) {
    arbiterStats.suppressedMidRaceStart += 1;
    return {
      admitted: false,
      reason: 'mid_race_start_greeting_blocked',
      tier,
      topic,
      interruptLowerPriority: false,
    };
  }

  // Nunca suprimir alertas críticos ou de prioridade elevada (tier >= 4)
  if (tier >= 4) {
    recordTopicAccepted(topic, input.nowMs, input.priority, tier);
    return { admitted: true, tier, topic, interruptLowerPriority };
  }

  // Supressão de ruído de baixa prioridade (tier <= 2) quando há urgência crítica (tier >= 4) já em fila
  if (
    tier <= 2 &&
    input.existingQueueMaxTier >= 4 &&
    input.category !== 'opponent_watch'
  ) {
    arbiterStats.suppressedByHighUrgency += 1;
    return {
      admitted: false,
      reason: 'suppressed_by_high_urgency_in_queue',
      tier,
      topic,
      interruptLowerPriority: false,
    };
  }

  // Gestão inteligente do silêncio: cooldown semântico por tópico para mensagens de prioridade normal/baixa
  const cooldownMs = TOPIC_COOLDOWN_MS[topic];
  if (typeof cooldownMs === 'number' && cooldownMs > 0) {
    const prev = topicLastAcceptedAtMs.get(topic);
    if (
      prev &&
      input.nowMs - prev.atMs < cooldownMs &&
      tier <= prev.tier &&
      input.priority <= prev.priority
    ) {
      arbiterStats.suppressedBySmartSilence += 1;
      return {
        admitted: false,
        reason: `smart_silence_cooldown:${topic}`,
        tier,
        topic,
        interruptLowerPriority: false,
      };
    }
  }

  recordTopicAccepted(topic, input.nowMs, input.priority, tier);
  return { admitted: true, tier, topic, interruptLowerPriority };
}

function recordTopicAccepted(
  topic: F1RadioSemanticTopic,
  nowMs: number,
  priority: 1 | 2 | 3,
  tier: F1RadioArbiterTier
): void {
  if (
    !topicLastAcceptedAtMs.has(topic) &&
    topicLastAcceptedAtMs.size >= MAX_TOPIC_COOLDOWNS
  ) {
    const oldestKey = topicLastAcceptedAtMs.keys().next().value;
    if (oldestKey) topicLastAcceptedAtMs.delete(oldestKey);
  }
  topicLastAcceptedAtMs.set(topic, { atMs: nowMs, priority, tier });
}

export function revalidateRadioAlertCandidate(
  candidate: RadioArbiterRevalidationCandidate,
  ctx: RadioArbiterRevalidationContext
): RadioArbiterRevalidationResult {
  const isTerminalItem = candidate.isTerminalSummary === true;
  const effectiveMaxAgeMs = isTerminalItem
    ? Math.max(ctx.maxTacticalAgeMs, 120_000)
    : ctx.maxTacticalAgeMs;

  if (ctx.nowMs - candidate.createdAtMs > effectiveMaxAgeMs) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'expired' };
  }
  if (candidate.sessionUID !== ctx.currentSessionUID) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'session_changed' };
  }
  if (!isTerminalItem && candidate.queueEpoch !== ctx.currentQueueEpoch) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'flashback_epoch_changed' };
  }
  if (ctx.isTerminalSession && !isTerminalItem) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'terminal_session' };
  }
  if (!isTerminalItem && ctx.isCombatBlockedForCategory(candidate.category)) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'combat_or_mechanical_blocked' };
  }
  if (
    !isTerminalItem &&
    candidate.category === 'opponent_watch' &&
    ctx.isWatchCancelled(
      candidate.sessionUID,
      candidate.opponentWatchWatchId,
      candidate.opponentWatchNotificationId || candidate.alertId
    )
  ) {
    arbiterStats.revalidationRejectedCount += 1;
    return { valid: false, reason: 'watch_cancelled' };
  }
  if (
    !isTerminalItem &&
    candidate.category === 'opponent_watch' &&
    typeof candidate.opponentWatchCarIdx === 'number' &&
    candidate.opponentWatchCarIdx >= 0 &&
    candidate.opponentWatchExpectedName &&
    ctx.resolveParticipantNameByCarIdx
  ) {
    const liveName = ctx.resolveParticipantNameByCarIdx(
      candidate.opponentWatchCarIdx
    );
    if (
      liveName &&
      normalizeForTopic(liveName) !==
        normalizeForTopic(candidate.opponentWatchExpectedName)
    ) {
      arbiterStats.revalidationRejectedCount += 1;
      return { valid: false, reason: 'opponent_identity_changed' };
    }
  }
  // Revalidação por alteração relevante de posição ou entrada nas boxes para instruções de ataque
  if (
    !isTerminalItem &&
    (candidate.category === 'combat_attack' ||
      candidate.category === 'combat_drs' ||
      candidate.category === 'combat_ers')
  ) {
    if (ctx.currentPitStatus > 0) {
      arbiterStats.revalidationRejectedCount += 1;
      return { valid: false, reason: 'position_changed_obsolete' };
    }
    if (
      typeof candidate.snapshotPosition === 'number' &&
      candidate.snapshotPosition > 0 &&
      ctx.currentPosition > 0 &&
      ctx.currentPosition - candidate.snapshotPosition >= 2
    ) {
      arbiterStats.revalidationRejectedCount += 1;
      return { valid: false, reason: 'position_changed_obsolete' };
    }
  }

  // RE-23: Revalidação de direção para anúncios de posição ainda em fila — nunca despachar anúncio
  // cuja direção já foi invertida pela posição atual em pista.
  if (
    !isTerminalItem &&
    typeof candidate.snapshotPosition === 'number' &&
    candidate.snapshotPosition > 0 &&
    ctx.currentPosition > 0
  ) {
    const normCandText = normalizeForTopic(candidate.text);
    const isGainCallout =
      /\b(subimos\s+(?:de\s+p\d+\s+)?para\s+p\d+|ganhamos\s+posicao|assumimos\s+a\s+lideranca)\b/.test(
        normCandText
      );
    const isLossCallout =
      /\b(caimos\s+para\s+p\d+|descemos\s+(?:de\s+p\d+\s+)?para\s+p\d+)\b/.test(
        normCandText
      );
    if (isGainCallout && ctx.currentPosition > candidate.snapshotPosition) {
      arbiterStats.revalidationRejectedCount += 1;
      return { valid: false, reason: 'position_changed_obsolete' };
    }
    if (isLossCallout && ctx.currentPosition < candidate.snapshotPosition) {
      arbiterStats.revalidationRejectedCount += 1;
      return { valid: false, reason: 'position_changed_obsolete' };
    }
  }

  return { valid: true };
}

/**
 * RE-16 / RE-18: Reconciliação limitada e sem polling extra de entregas não confirmadas.
 * - Registos em `EXTRACTED`/`ACCEPTED` sem confirmação além de `RADIO_UNCONFIRMED_EXTRACTED_TIMEOUT_MS`
 *   transitam para `EXPIRED` (`ack_unconfirmed_timeout`), NUNCA para `PLAYED`.
 * - Registos em `PLAYING` sem ACK terminal além de `RADIO_UNCONFIRMED_PLAYING_TIMEOUT_MS`
 *   transitam para `EXPIRED` (`playing_ack_unconfirmed_timeout`), NUNCA para `PLAYED`.
 * - Registos não terminais em voo pertencentes a uma sessão UDP anterior transitam para `EXPIRED`
 *   (`session_changed_unconfirmed`).
 * - Preserva `ownerClientSessionId` (mantendo o Modelo B e rejeição 403 para terceiros) e nunca
 *   ressuscita nem reentrega alertas já extraídos, cancelados ou terminais.
 */
export function reconcileStaleRadioDeliveryRecords(
  nowMs = Date.now(),
  options?: { activeSessionUID?: string }
): number {
  let reconciled = 0;
  const activeUid = options?.activeSessionUID || '';
  for (const rec of deliveryRecords.values()) {
    if (DELIVERY_STATE_RANK[rec.state] >= 5) continue;
    if (rec.state === 'PENDING' || rec.state === 'QUEUED') continue;

    if (activeUid && rec.sessionUID && rec.sessionUID !== activeUid) {
      rec.state = 'EXPIRED';
      rec.updatedAtMs = nowMs;
      rec.terminalReason = 'session_changed_unconfirmed';
      arbiterStats.reconciledExpiredCount += 1;
      reconciled += 1;
      continue;
    }

    const ageMs = nowMs - rec.updatedAtMs;
    if (
      (rec.state === 'EXTRACTED' || rec.state === 'ACCEPTED') &&
      ageMs >= RADIO_UNCONFIRMED_EXTRACTED_TIMEOUT_MS
    ) {
      rec.state = 'EXPIRED';
      rec.updatedAtMs = nowMs;
      rec.terminalReason = 'ack_unconfirmed_timeout';
      arbiterStats.reconciledExpiredCount += 1;
      reconciled += 1;
      continue;
    }

    if (rec.state === 'PLAYING' && ageMs >= RADIO_UNCONFIRMED_PLAYING_TIMEOUT_MS) {
      rec.state = 'EXPIRED';
      rec.updatedAtMs = nowMs;
      rec.terminalReason = 'playing_ack_unconfirmed_timeout';
      arbiterStats.reconciledExpiredCount += 1;
      reconciled += 1;
    }
  }
  return reconciled;
}

export function registerRadioAlertQueued(params: {
  alertId: string;
  sessionUID: string;
  serverGenerationId: string;
  queueEpoch: number;
  category: string;
  tier: F1RadioArbiterTier;
  topic: F1RadioSemanticTopic;
  nowMs: number;
}): F1RadioDeliveryRecord {
  const rec: F1RadioDeliveryRecord = {
    alertId: params.alertId,
    sessionUID: params.sessionUID,
    serverGenerationId: params.serverGenerationId,
    queueEpoch: params.queueEpoch,
    category: params.category,
    tier: params.tier,
    topic: params.topic,
    state: 'QUEUED',
    createdAtMs: params.nowMs,
    updatedAtMs: params.nowMs,
  };
  reconcileStaleRadioDeliveryRecords(params.nowMs, {
    activeSessionUID: params.sessionUID,
  });
  if (deliveryRecords.size >= MAX_DELIVERY_RECORDS) {
    const oldestKey = deliveryRecords.keys().next().value;
    if (oldestKey) deliveryRecords.delete(oldestKey);
  }
  deliveryRecords.set(params.alertId, rec);
  arbiterStats.trackedRecordsCount = deliveryRecords.size;
  return rec;
}

export function transitionRadioAlertServerState(
  alertId: string | undefined,
  nextState: 'EXTRACTED' | 'CANCELLED' | 'EXPIRED',
  nowMs = Date.now(),
  reason?: string,
  ownerClientSessionId?: string
): void {
  reconcileStaleRadioDeliveryRecords(nowMs);
  if (!alertId) return;
  const rec = deliveryRecords.get(alertId);
  if (!rec) return;
  // Imutabilidade estrita de estados terminais (rank 5: PLAYED/INTERRUPTED/CANCELLED/EXPIRED)
  if (
    DELIVERY_STATE_RANK[rec.state] >= 5 ||
    DELIVERY_STATE_RANK[nextState] < DELIVERY_STATE_RANK[rec.state]
  ) {
    return;
  }
  rec.state = nextState;
  rec.updatedAtMs = nowMs;
  if (nextState === 'EXTRACTED') {
    rec.extractedAtMs = nowMs;
    if (
      ownerClientSessionId &&
      ownerClientSessionId !== 'local_default'
    ) {
      rec.ownerClientSessionId = ownerClientSessionId;
    }
  } else if (reason) {
    rec.terminalReason = reason;
  }
}

export function confirmRadioAlertClientDelivery(
  input: RadioArbiterClientAckInput,
  expectedServerGenerationId: string,
  activeSessionUID: string
): RadioArbiterClientAckResult {
  const nowMs = input.nowMs ?? Date.now();
  const alertId = String(input.alertId || '').trim();
  const genId = String(input.serverGenerationId || '').trim();
  if (!alertId || !genId) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'missing_alert_or_generation_id' };
  }
  if (genId !== expectedServerGenerationId) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'server_generation_mismatch' };
  }

  const rec = deliveryRecords.get(alertId);
  if (!rec) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'unknown_alert_id' };
  }
  // HF01 (P3-01 / Modelo B): Propriedade exclusiva da entrega por sessão HTTP autenticada.
  // Rejeita antes de reconciliar, expor ou mutar o estado quando outra sessão autenticada tenta confirmar o alerta.
  if (
    rec.ownerClientSessionId &&
    (!input.clientSessionId ||
      input.clientSessionId !== rec.ownerClientSessionId)
  ) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'client_session_mismatch' };
  }
  // RE-16 / RE-18: Reconcilia registos expirados antes de aplicar a transição do proprietário legítimo
  // (garantindo que um registo já expirado por timeout não seja falsamente promovido a PLAYED).
  reconcileStaleRadioDeliveryRecords(nowMs, { activeSessionUID });
  if (
    input.sessionUID &&
    rec.sessionUID &&
    input.sessionUID !== rec.sessionUID
  ) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'session_uid_mismatch' };
  }
  if (
    activeSessionUID &&
    rec.sessionUID &&
    rec.sessionUID !== activeSessionUID &&
    input.state !== 'CANCELLED' &&
    input.state !== 'EXPIRED'
  ) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'stale_session_ack' };
  }

  // Proteção idempotente contra confirmações duplicadas ou retrocessos de estado
  if (rec.state === input.state) {
    arbiterStats.clientAcksDuplicateIgnored += 1;
    return { accepted: true, duplicateIgnored: true, record: { ...rec } };
  }
  if (DELIVERY_STATE_RANK[rec.state] >= 5) {
    // Já está num estado terminal (PLAYED, INTERRUPTED, CANCELLED, EXPIRED)
    arbiterStats.clientAcksDuplicateIgnored += 1;
    return {
      accepted: true,
      duplicateIgnored: true,
      reason: `already_terminal:${rec.state}`,
      record: { ...rec },
    };
  }
  if (DELIVERY_STATE_RANK[input.state] < DELIVERY_STATE_RANK[rec.state]) {
    arbiterStats.clientAcksRejected += 1;
    return { accepted: false, reason: 'invalid_state_regression' };
  }

  rec.state = input.state;
  rec.updatedAtMs = nowMs;
  if (input.state === 'ACCEPTED') rec.acceptedAtMs = nowMs;
  if (input.state === 'PLAYING') rec.playingAtMs = nowMs;
  if (input.state === 'PLAYED') rec.playedAtMs = nowMs;
  if (input.reason) rec.terminalReason = String(input.reason).slice(0, 120);

  arbiterStats.clientAcksAccepted += 1;
  return { accepted: true, record: { ...rec } };
}

export function getRadioAlertDeliveryRecord(
  alertId: string,
  nowMs = Date.now()
): F1RadioDeliveryRecord | null {
  reconcileStaleRadioDeliveryRecords(nowMs);
  const rec = deliveryRecords.get(alertId);
  return rec ? { ...rec } : null;
}

export function getRadioArbiterStats(nowMs = Date.now()): F1RadioArbiterStats {
  reconcileStaleRadioDeliveryRecords(nowMs);
  return {
    ...arbiterStats,
    trackedRecordsCount: deliveryRecords.size,
  };
}

export function resetRadioArbiterTopicCooldowns(_reason = 'flashback'): void {
  topicLastAcceptedAtMs.clear();
}

export function resetRadioArbiterState(_reason = 'session_reset'): void {
  deliveryRecords.clear();
  topicLastAcceptedAtMs.clear();
  arbiterStats.trackedRecordsCount = 0;
}
