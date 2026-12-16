/**
 * J.A.R.V.I.S. — STARK OS | F1.6-A — INT-03: OPPONENT WATCH ENGINE
 *
 * Motor especializado e determinístico de monitorização de adversários em sessões F1.
 *
 * Princípios arquiteturais obrigatórios:
 * - Estado temporal explícito, limitado, associado à sessão (`sessionUID`), isolado por utilizador
 *   (`userKey`) e reinicializável.
 * - ZERO sockets, ZERO listeners, ZERO setInterval/setTimeout, ZERO polling paralelo,
 *   ZERO chamadas Gemini por pacote, ZERO novos endpoints, ZERO base de dados.
 * - Reutiliza exclusivamente contratos reais já extraídos pelo motor de telemetria UDP
 *   (`carParticipantsByIndex`, `carLapDataByIndex`, eventos `PENA`/`DTSV`/`SGSV`, `FLBK`,
 *   `sessionUID`, ciclo de vida da sessão e fila de rádio existente).
 * - Nunca inventa campos indisponíveis (sem tempos de volta de adversários, sem desgaste/dano de pneus
 *   ou danos estruturais de adversários, sem ERS/combustível de adversários).
 * - Nunca emite recomendações ofensivas (observação factual != autorização de ataque).
 * - Vocabulário PT-PT natural de engenheiro de pista: utiliza sempre "carro" (nunca "monolugar").
 */

import type {
  F1CarLapDataRecord,
  F1LiveTelemetryState,
  F1ParticipantRecord,
} from './f1TelemetryEngine';

// ============================================================================
// LIMITES EXPLÍCITOS E CONSTANTES DE POLÍTICA (Secções 10, 11, 18)
// ============================================================================

export const OPPONENT_WATCH_LIMITS = {
  /** Máximo de monitorizações ativas/suspensas em simultâneo por utilizador. */
  maxActivePerUser: 6,
  /** Máximo de condições por monitorização. */
  maxConditionsPerWatch: 5,
  /** Máximo de utilizadores simultâneos em memória. */
  maxUsers: 8,
  /** Histórico máximo de acontecimentos registados por monitorização. */
  maxRecentEventsPerWatch: 10,
  /** Tabela máxima de deduplicação PENA <-> LapData / eventos recentes. */
  maxDedupEntries: 64,
  /** Máximo de notificações pendentes de entrega/recuperação em memória (Secção 8). */
  maxPendingNotifications: 12,
  /** Máximo de registos estruturais de cancelamento retidos para reconciliação (HF02 Correção 01). */
  maxCancelledWatchRecords: 32,
  /** Validade máxima (ms) dos registos de cancelamento — estritamente superior ao TTL máximo de alertas (90s). */
  cancelledWatchRecordTtlMs: 95_000,
  /** Máximo de notificações pendentes recuperadas por ciclo de flush (evita inundação de rádio). */
  maxPendingRecoveredPerFlush: 1,
  /** Validade máxima (ms) de notificações pendentes por categoria de acontecimento. */
  pendingExpiryMsByKind: {
    pit_entry: 45_000,
    pit_exit: 35_000,
    pit_activity: 40_000,
    penalty_change: 90_000,
    proximity_below: 12_000,
    position_change: 25_000,
    terminal_state: 90_000,
    general: 35_000,
  },
  /** Histerese mínima (segundos) para rearmamento de proximidade em monitorização contínua. */
  proximityHysteresisMinSec: 0.35,
  /** Cooldown temporal mínimo (ms) entre notificações equivalentes (usando timestamps reais, zero timers). */
  eventCooldownMs: 6000,
  /** Janela de correlação temporal (ms) entre evento PENA/DTSV/SGSV e atualização LapData. */
  penaLapCorrelationWindowMs: 3500,
  /** Janela de correlação de frames entre PENA e LapData. */
  penaLapCorrelationMaxFrameDelta: 180,
  /** Mudança mínima de posição relevante em monitorização geral (fora pódio/líder/troca com jogador). */
  generalSignificantPositionDelta: 2,
} as const;

// ============================================================================
// TIPOS DO DOMÍNIO DE MONITORIZAÇÃO
// ============================================================================

export type OpponentWatchTargetMode =
  | 'fixed_driver'
  | 'fixed_position'
  | 'relative_ahead'
  | 'relative_behind';

export type OpponentWatchConditionKind =
  | 'general'
  | 'pit_entry'
  | 'pit_exit'
  | 'pit_activity'
  | 'penalty_change'
  | 'proximity_below'
  | 'position_change'
  | 'terminal_state';

export type OpponentWatchStatus =
  | 'active'
  | 'suspended'
  | 'completed'
  | 'cancelled';

export type OpponentWatchSuspendReason =
  | 'awaiting_telemetry'
  | 'post_flashback_pending'
  | 'participant_identity_changed'
  | 'relative_slot_empty';

export type OpponentWatchDeliveryStatus =
  | 'pending_delivery'
  | 'enqueued'
  | 'evicted_from_queue'
  | 'extracted_by_client'
  | 'expired'
  | 'cancelled'
  | 'rejected_queue_full'
  | 'suppressed_alerts_disabled'
  | 'suppressed_terminal_session'
  | 'deduplicated'
  | 'not_dispatched';

export type OpponentWatchEventSubkind =
  | 'pit_entry'
  | 'pit_exit'
  | 'penalty_time'
  | 'penalty_dt'
  | 'penalty_sg'
  | 'penalty_served'
  | 'proximity'
  | 'position'
  | 'terminal';

export interface OpponentWatchParticipantSignature {
  carIdx: number;
  driverId: number;
  raceNumber: number;
  teamId: number;
  normalizedName: string;
  displayName: string;
  abbreviation: string;
}

export interface OpponentWatchBaseline {
  carIdx: number;
  carPosition: number | null;
  currentLapNum: number | null;
  pitStatus: number | null;
  numPitStops: number | null;
  resultStatus: number | null;
  penaltiesAvailable: boolean;
  penaltiesSec: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  gapToPlayerSec: number | null;
  relativeSide: 'ahead' | 'behind' | 'same' | 'unknown';
  frameIdentifier: number;
  recordedAtMs: number;
}

export interface OpponentWatchConditionState {
  conditionId?: string;
  kind: OpponentWatchConditionKind;
  continuous: boolean;
  thresholdSec?: number;
  /** Em proximidade contínua: true enquanto o gap permanece dentro da banda armada após disparo. */
  proximityTriggeredLocked?: boolean;
  /** Última transição de boxes registada para permitir entrada -> saída imediata em `pit_activity` sem falso bloqueio por cooldown. */
  lastPitTransition?: 'entry' | 'exit';
  /** Condição one-shot já cumprida/detetada enquanto a notificação aguarda extração pelo cliente. */
  triggered?: boolean;
  /** Identificador estável da notificação pendente associada a esta condição. */
  pendingNotificationId?: string;
  completed: boolean;
  completedAtMs?: number;
  completedFrameIdentifier?: number;
  lastTriggeredAtMs?: number;
}

export interface OpponentWatchEventRecord {
  eventId: string;
  notificationId?: string;
  watchId: string;
  userKey: string;
  sessionUID: string;
  conditionKind: OpponentWatchConditionKind;
  targetLabelPt: string;
  textPt: string;
  detectedAtMs: number;
  frameIdentifier: number;
  deliveryStatus: OpponentWatchDeliveryStatus;
  deliveryReason?: string;
}

export interface OpponentWatchPendingNotification {
  notificationId: string;
  eventId: string;
  watchId: string;
  conditionId?: string;
  conditionIndex: number;
  conditionKind: OpponentWatchConditionKind;
  eventSubkind?: OpponentWatchEventSubkind;
  userKey: string;
  sessionUID: string;
  boundCarIdx: number | null;
  participantSignature: OpponentWatchParticipantSignature | null;
  targetLabelPt: string;
  originalTextPt: string;
  deliveredTextPt?: string;
  detectedAtMs: number;
  expiresAtMs: number;
  frameIdentifier: number;
  oneShotCondition: boolean;
  thresholdSec?: number;
  state:
    | 'pending_delivery'
    | 'enqueued'
    | 'evicted_from_queue'
    | 'suppressed_alerts_disabled'
    | 'extracted_by_client'
    | 'expired'
    | 'cancelled';
  lastAttemptAtMs: number;
  attemptCount: number;
}

export interface OpponentWatchEntry {
  id: string;
  userKey: string;
  sessionUID: string;
  targetMode: OpponentWatchTargetMode;
  /** Identidade estável para monitorização nominal ou carIdx atual resolvido. */
  boundCarIdx: number | null;
  /** Assinatura de identidade do participante para detetar reutilização/troca de slot (W54). */
  participantSignature: OpponentWatchParticipantSignature | null;
  /** Posição fixa alvo quando targetMode === 'fixed_position'. */
  fixedTargetPosition: number | null;
  /** Nome legível atual do alvo para comunicação em rádio. */
  targetLabelPt: string;
  conditions: OpponentWatchConditionState[];
  status: OpponentWatchStatus;
  suspendReason: OpponentWatchSuspendReason | null;
  continuous: boolean;
  createdAtMs: number;
  createdFrameIdentifier: number;
  updatedAtMs: number;
  completedAtMs: number | null;
  completedFrameIdentifier: number | null;
  baseline: OpponentWatchBaseline | null;
  lastEventTextPt: string | null;
  lastEventAtMs: number | null;
  recentEvents: OpponentWatchEventRecord[];
}

export interface OpponentWatchEnqueueOutcome {
  enqueued: boolean;
  reason:
    | 'enqueued'
    | 'empty'
    | 'terminal_blocked'
    | 'deduplicated'
    | 'combat_blocked'
    | 'dropped_queue_full';
}

export interface OpponentWatchDispatchMeta {
  notificationId?: string;
  watchId?: string;
  conditionId?: string;
  eventId?: string;
  isRecovery?: boolean;
  allowVerifiedRepeat?: boolean;
}

export type OpponentWatchRadioDispatcher = (
  text: string,
  nowMs: number,
  frameIdentifier: number,
  meta?: OpponentWatchDispatchMeta
) => OpponentWatchEnqueueOutcome;

export interface OpponentWatchCommandHandleResult {
  handled: boolean;
  reply: string;
  action:
    | 'created'
    | 'updated'
    | 'already_met_and_created'
    | 'already_met_completed'
    | 'capabilities'
    | 'listed'
    | 'cancelled_one'
    | 'cancelled_all'
    | 'disambiguation_needed'
    | 'not_found'
    | 'limit_reached'
    | 'unsupported_condition'
    | 'no_active_session'
    | 'none';
  watchId?: string;
  cancelledWatchIds?: string[];
}

interface PenaltyCorrelationDedupEntry {
  sessionUID: string;
  carIdx: number;
  participantKey?: string;
  kind: 'time' | 'drive_through' | 'stop_go' | 'served_dt' | 'served_sg';
  deltaValue: number;
  remainingToReconcile: number;
  source: 'PENA' | 'LAP_DATA';
  frameIdentifier: number;
  recordedAtMs: number;
  penaltyType?: number;
  infringementType?: number;
  otherVehicleIdx?: number;
  lapNum?: number;
  placesGained?: number;
}

// ============================================================================
// ESTADO INTERNO CONTROLADO E ISOLADO POR SESSÃO/UTILIZADOR
// ============================================================================

export interface CancelledOpponentWatchRecord {
  sessionUID: string;
  watchId: string;
  alertIds: Array<{ alertId: string; frameIdentifier: number }>;
  cancelledAtMs: number;
  expiresAtMs: number;
  cancelledAtFrameIdentifier: number;
  reason: 'user_cancelled';
}

const watchesByUser = new Map<string, OpponentWatchEntry[]>();
let activeSessionUID = '';
let watchSeq = 0;
let conditionSeq = 0;
let eventSeq = 0;
let notificationSeq = 0;
let activeWatchCountCache = 0;
let penaltyCorrelationDedup: PenaltyCorrelationDedupEntry[] = [];
let pendingNotifications: OpponentWatchPendingNotification[] = [];
const extractedNotificationIds = new Set<string>();
let cancelledWatchRecords: CancelledOpponentWatchRecord[] = [];
/**
 * HF03 (VF03): Marcador monotónico específico de `opponent_watch` incrementado exclusivamente
 * quando registos de cancelamento ainda não expirados são expulsos por saturação de capacidade
 * (`maxCancelledWatchRecords`), permitindo rejeição conservadora no cliente sem incrementar
 * `radioQueueEpoch` global nem afetar alertas não-`opponent_watch` ou alertas novos.
 */
let cancelledWatchOverflowEpoch = 0;

function nextConditionId(): string {
  conditionSeq += 1;
  return `ow_cond_${conditionSeq}`;
}

function pruneCancelledWatchRecords(
  sessionUID: string | null,
  nowMs: number
): void {
  if (cancelledWatchRecords.length === 0) return;
  cancelledWatchRecords = cancelledWatchRecords.filter((entry) => {
    if (nowMs > entry.expiresAtMs) return false;
    if (sessionUID && entry.sessionUID !== sessionUID) return false;
    return true;
  });
  if (cancelledWatchRecords.length > OPPONENT_WATCH_LIMITS.maxCancelledWatchRecords) {
    const evicted = cancelledWatchRecords.splice(
      0,
      cancelledWatchRecords.length - OPPONENT_WATCH_LIMITS.maxCancelledWatchRecords
    );
    if (
      evicted.some(
        (entry) =>
          entry.expiresAtMs > nowMs &&
          (!sessionUID || entry.sessionUID === sessionUID)
      )
    ) {
      cancelledWatchOverflowEpoch += 1;
    }
  }
}

function recomputeActiveWatchCount(): void {
  let count = 0;
  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.status === 'active' || w.status === 'suspended') {
        count += 1;
      }
    }
  }
  activeWatchCountCache = count;
}

export function getActiveOpponentWatchCount(): number {
  return activeWatchCountCache;
}

export function hasPendingOpponentWatchNotifications(): boolean {
  return pendingNotifications.length > 0;
}

export function getPendingOpponentWatchNotifications(
  userKey?: string
): readonly OpponentWatchPendingNotification[] {
  if (!userKey) return [...pendingNotifications];
  const key = normalizeUserKey(userKey);
  return pendingNotifications.filter((n) => n.userKey === key);
}

/**
 * Devolve os identificadores estruturais (`watchId`) de monitorizações canceladas voluntariamente
 * na sessão ativa e ainda dentro da janela de validade dos alertas (sem expor `userKey` nem usar texto).
 */
export function getCancelledOpponentWatchIds(
  sessionUID: string,
  nowMs = Date.now()
): string[] {
  if (!sessionUID) return [];
  pruneCancelledWatchRecords(sessionUID, nowMs);
  if (cancelledWatchRecords.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of cancelledWatchRecords) {
    if (entry.sessionUID === sessionUID && entry.watchId && !seen.has(entry.watchId)) {
      seen.add(entry.watchId);
      out.push(entry.watchId);
    }
  }
  return out;
}

/**
 * Devolve os identificadores estruturais (`alertId` / `notificationId`) associados a monitorizações
 * canceladas na sessão ativa (sem expor `userKey` nem depender do texto da locução).
 */
export function getCancelledOpponentWatchAlertIds(
  sessionUID: string,
  nowMs = Date.now()
): string[] {
  if (!sessionUID) return [];
  pruneCancelledWatchRecords(sessionUID, nowMs);
  if (cancelledWatchRecords.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of cancelledWatchRecords) {
    if (entry.sessionUID !== sessionUID) continue;
    for (const a of entry.alertIds) {
      if (a.alertId && !seen.has(a.alertId)) {
        seen.add(a.alertId);
        out.push(a.alertId);
      }
    }
  }
  return out;
}

export function getCancelledOpponentWatchRecordsSnapshot(
  sessionUID?: string,
  nowMs = Date.now()
): readonly CancelledOpponentWatchRecord[] {
  pruneCancelledWatchRecords(sessionUID || null, nowMs);
  return cancelledWatchRecords.map((r) => ({
    ...r,
    alertIds: r.alertIds.map((a) => ({ ...a })),
  }));
}

export function getCancelledOpponentWatchOverflowEpoch(
  sessionUID: string,
  nowMs = Date.now()
): number {
  if (!sessionUID) return 0;
  pruneCancelledWatchRecords(sessionUID, nowMs);
  return cancelledWatchOverflowEpoch;
}

export function isOpponentWatchAlertCancelled(
  sessionUID: string,
  watchId?: string,
  alertId?: string,
  nowMs = Date.now()
): boolean {
  if (!sessionUID || (!watchId && !alertId)) return false;
  pruneCancelledWatchRecords(sessionUID, nowMs);
  for (const entry of cancelledWatchRecords) {
    if (entry.sessionUID !== sessionUID) continue;
    if (watchId && entry.watchId === watchId) return true;
    if (alertId && entry.alertIds.some((a) => a.alertId === alertId)) return true;
  }
  if (watchId) {
    const existingWatch = findWatchById(watchId);
    if (
      existingWatch &&
      existingWatch.sessionUID === sessionUID &&
      existingWatch.status === 'cancelled'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Compatibilidade aditiva legada: o cancelamento autoritativo deixou de usar texto falado
 * (substituído por `getCancelledOpponentWatchIds` / `getCancelledOpponentWatchAlertIds`).
 */
export function getCancelledOpponentWatchAlertTexts(
  _sessionUID: string
): string[] {
  return [];
}

export function getOpponentWatchesForUser(
  userKey = 'default'
): readonly OpponentWatchEntry[] {
  const key = normalizeUserKey(userKey);
  return watchesByUser.get(key) ?? [];
}

export function getAllOpponentWatchesSnapshot(): OpponentWatchEntry[] {
  const all: OpponentWatchEntry[] = [];
  for (const list of watchesByUser.values()) {
    all.push(...list);
  }
  return all;
}

function normalizeUserKey(userKey?: string): string {
  const clean = String(userKey || 'default').trim();
  return clean || 'default';
}

function normalizeText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.,\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLookupToken(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsableParticipantName(
  name: string | null | undefined,
  part?: F1ParticipantRecord | null
): boolean {
  const clean = String(name || '').trim();
  if (clean.length < 2) return false;
  if (/^player$/i.test(clean) || /^piloto$/i.test(clean)) {
    return Boolean(part && part.aiControlled === 0);
  }
  if (/^driver\s*\d*$/i.test(clean) || /^car\s*\d*$/i.test(clean)) return false;
  return true;
}

function formatDriverDisplayName(rawName: string): string {
  const clean = String(rawName || '').trim();
  if (!clean) return 'o adversário';
  // Se o nome vier todo em MAIÚSCULAS (ex.: "HADJAR", "VERSTAPPEN"), converte para Title Case natural
  if (clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    return clean
      .split(/\s+/)
      .map((w) =>
        w.length <= 2
          ? w
          : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
      )
      .join(' ');
  }
  return clean;
}

function buildParticipantSignature(
  part: F1ParticipantRecord
): OpponentWatchParticipantSignature {
  const displayName = formatDriverDisplayName(part.name);
  return {
    carIdx: part.carIdx,
    driverId: part.driverId,
    raceNumber: part.raceNumber,
    teamId: part.teamId,
    normalizedName: normalizeLookupToken(part.name),
    displayName,
    abbreviation: normalizeLookupToken(part.abbreviation || ''),
  };
}

function isSameParticipantIdentity(
  sig: OpponentWatchParticipantSignature,
  part: F1ParticipantRecord
): boolean {
  const newNorm = normalizeLookupToken(part.name);
  // Slot vazio ou sem identidade válida nunca corresponde a um piloto monitorizado (W54)
  if (!newNorm && part.driverId <= 0 && part.raceNumber <= 0) {
    return false;
  }
  if (sig.normalizedName && !newNorm) {
    return false;
  }
  if (sig.driverId > 0 && part.driverId > 0 && sig.driverId !== part.driverId) {
    return false;
  }
  if (sig.normalizedName && newNorm && sig.normalizedName !== newNorm) {
    return false;
  }
  if (
    sig.raceNumber > 0 &&
    part.raceNumber > 0 &&
    sig.raceNumber !== part.raceNumber
  ) {
    return false;
  }
  const matchedByName = Boolean(sig.normalizedName && newNorm === sig.normalizedName);
  const matchedByDriverId = Boolean(sig.driverId > 0 && part.driverId === sig.driverId);
  return matchedByName || matchedByDriverId;
}

function formatGapPt(sec: number): string {
  const rounded = Math.max(0, Math.round(sec * 10) / 10);
  return rounded.toFixed(1).replace('.', ',');
}

function formatSecNaturalPt(sec: number): string {
  const rounded = Math.round(sec * 10) / 10;
  if (rounded === 1) return '1 segundo';
  if (Number.isInteger(rounded)) return `${rounded} segundos`;
  return `${rounded.toFixed(1).replace('.', ',')} segundos`;
}

// ============================================================================
// CÁLCULO SEGURO DE GAP TEMPORAL (NUNCA INVENTA GAP, NUNCA COMPARA DOBRADOS)
// ============================================================================

interface ComputedGapToPlayer {
  comparable: boolean;
  gapSec: number | null;
  side: 'ahead' | 'behind' | 'same' | 'unknown';
  reasonIfNotComparable?:
    | 'missing_lap'
    | 'inactive_or_retired'
    | 'different_lap'
    | 'missing_temporal_delta';
}

function computeComparableGapToPlayer(
  targetLap: F1CarLapDataRecord | undefined,
  playerLap: F1CarLapDataRecord | undefined,
  state: F1LiveTelemetryState
): ComputedGapToPlayer {
  if (!targetLap || !playerLap) {
    return {
      comparable: false,
      gapSec: null,
      side: 'unknown',
      reasonIfNotComparable: 'missing_lap',
    };
  }
  if (
    targetLap.carPosition < 1 ||
    playerLap.carPosition < 1 ||
    (targetLap.resultStatus !== null && targetLap.resultStatus !== 2) ||
    (playerLap.resultStatus !== null && playerLap.resultStatus !== 2)
  ) {
    return {
      comparable: false,
      gapSec: null,
      side: 'unknown',
      reasonIfNotComparable: 'inactive_or_retired',
    };
  }
  if (targetLap.carIdx === playerLap.carIdx) {
    return { comparable: false, gapSec: null, side: 'same' };
  }

  const side: 'ahead' | 'behind' =
    targetLap.carPosition < playerLap.carPosition ? 'ahead' : 'behind';

  // Carros dobrados / voltas diferentes: nunca comparar deltas em segundos como se estivessem na mesma volta!
  // Única exceção legítima: fronteira imediata da meta onde o carro exatamente à frente (pos - 1) acabou de cruzar
  // a meta e o próprio `deltaToCarAheadSec` do carro imediatamente atrás é fornecido diretamente pelo jogo.
  const lapDiff = Math.abs(targetLap.currentLapNum - playerLap.currentLapNum);
  if (lapDiff > 1) {
    return {
      comparable: false,
      gapSec: null,
      side,
      reasonIfNotComparable: 'different_lap',
    };
  }
  if (lapDiff === 1) {
    // Só aceita se for fronteira de meta direta (adjacente em pista E delta direto < 5s E distância coerente)
    const trackLen =
      typeof state.trackLength === 'number' && state.trackLength > 500
        ? state.trackLength
        : 5000;
    const isStartFinishBoundary =
      targetLap.lapDistance !== null &&
      playerLap.lapDistance !== null &&
      ((targetLap.currentLapNum > playerLap.currentLapNum &&
        targetLap.lapDistance < trackLen * 0.2 &&
        playerLap.lapDistance > trackLen * 0.8) ||
        (playerLap.currentLapNum > targetLap.currentLapNum &&
          playerLap.lapDistance < trackLen * 0.2 &&
          targetLap.lapDistance > trackLen * 0.8));

    if (!isStartFinishBoundary) {
      return {
        comparable: false,
        gapSec: null,
        side,
        reasonIfNotComparable: 'different_lap',
      };
    }
    if (
      side === 'ahead' &&
      playerLap.carPosition === targetLap.carPosition + 1 &&
      playerLap.deltaToCarAheadSec !== null &&
      Number.isFinite(playerLap.deltaToCarAheadSec) &&
      playerLap.deltaToCarAheadSec >= 0 &&
      playerLap.deltaToCarAheadSec <= 10
    ) {
      return {
        comparable: true,
        gapSec: Number(playerLap.deltaToCarAheadSec.toFixed(3)),
        side: 'ahead',
      };
    }
    if (
      side === 'behind' &&
      targetLap.carPosition === playerLap.carPosition + 1 &&
      targetLap.deltaToCarAheadSec !== null &&
      Number.isFinite(targetLap.deltaToCarAheadSec) &&
      targetLap.deltaToCarAheadSec >= 0 &&
      targetLap.deltaToCarAheadSec <= 10
    ) {
      return {
        comparable: true,
        gapSec: Number(targetLap.deltaToCarAheadSec.toFixed(3)),
        side: 'behind',
      };
    }
    return {
      comparable: false,
      gapSec: null,
      side,
      reasonIfNotComparable: 'different_lap',
    };
  }

  // Mesma volta competitiva (lapDiff === 0)
  // 1. Adjacente direto: usar `deltaToCarAheadSec` quando disponível (mais preciso)
  if (
    side === 'ahead' &&
    playerLap.carPosition === targetLap.carPosition + 1 &&
    playerLap.deltaToCarAheadSec !== null &&
    Number.isFinite(playerLap.deltaToCarAheadSec) &&
    playerLap.deltaToCarAheadSec >= 0
  ) {
    return {
      comparable: true,
      gapSec: Number(playerLap.deltaToCarAheadSec.toFixed(3)),
      side: 'ahead',
    };
  }
  if (
    side === 'behind' &&
    targetLap.carPosition === playerLap.carPosition + 1 &&
    targetLap.deltaToCarAheadSec !== null &&
    Number.isFinite(targetLap.deltaToCarAheadSec) &&
    targetLap.deltaToCarAheadSec >= 0
  ) {
    return {
      comparable: true,
      gapSec: Number(targetLap.deltaToCarAheadSec.toFixed(3)),
      side: 'behind',
    };
  }

  // 2. Não adjacente na mesma volta: usar diferença de `deltaToRaceLeaderSec` (P1 = 0)
  const targetLeaderDelta =
    targetLap.carPosition === 1 ? 0 : targetLap.deltaToRaceLeaderSec;
  const playerLeaderDelta =
    playerLap.carPosition === 1 ? 0 : playerLap.deltaToRaceLeaderSec;

  if (
    targetLeaderDelta !== null &&
    Number.isFinite(targetLeaderDelta) &&
    targetLeaderDelta >= 0 &&
    playerLeaderDelta !== null &&
    Number.isFinite(playerLeaderDelta) &&
    playerLeaderDelta >= 0
  ) {
    const diff = Math.abs(targetLeaderDelta - playerLeaderDelta);
    return {
      comparable: true,
      gapSec: Number(diff.toFixed(3)),
      side,
    };
  }

  return {
    comparable: false,
    gapSec: null,
    side,
    reasonIfNotComparable: 'missing_temporal_delta',
  };
}

// ============================================================================
// CICLO DE VIDA DA SESSÃO & FLASHBACK (Secções 12 e 13)
// ============================================================================

export function resetOpponentWatchesForSessionChange(
  _reason = 'session_reset',
  nextSessionUID = ''
): void {
  watchesByUser.clear();
  penaltyCorrelationDedup = [];
  pendingNotifications = [];
  extractedNotificationIds.clear();
  cancelledWatchRecords = [];
  cancelledWatchOverflowEpoch = 0;
  activeSessionUID = nextSessionUID;
  activeWatchCountCache = 0;
}

function recordCancelledWatchInvalidation(
  watch: OpponentWatchEntry,
  nowMs: number,
  frameIdentifier: number,
  state?: F1LiveTelemetryState
): void {
  pruneCancelledWatchRecords(watch.sessionUID || null, nowMs);

  const alertMap = new Map<string, number>();
  for (const ev of watch.recentEvents) {
    if (ev.notificationId) {
      alertMap.set(ev.notificationId, ev.frameIdentifier >>> 0);
    }
  }
  for (const n of pendingNotifications) {
    if (n.watchId === watch.id && n.notificationId) {
      alertMap.set(n.notificationId, n.frameIdentifier >>> 0);
    }
  }
  if (state && Array.isArray(state.pendingVoiceAlerts)) {
    for (const queued of state.pendingVoiceAlerts) {
      if (queued.opponentWatchWatchId === watch.id && queued.opponentWatchNotificationId) {
        alertMap.set(
          queued.opponentWatchNotificationId,
          (queued.frameIdentifier ?? frameIdentifier) >>> 0
        );
      }
    }
  }

  const alertIds = Array.from(alertMap.entries()).map(([alertId, frameId]) => ({
    alertId,
    frameIdentifier: frameId,
  }));

  const existingIdx = cancelledWatchRecords.findIndex(
    (r) => r.sessionUID === watch.sessionUID && r.watchId === watch.id
  );
  const record: CancelledOpponentWatchRecord = {
    sessionUID: watch.sessionUID,
    watchId: watch.id,
    alertIds,
    cancelledAtMs: nowMs,
    expiresAtMs: nowMs + OPPONENT_WATCH_LIMITS.cancelledWatchRecordTtlMs,
    cancelledAtFrameIdentifier: frameIdentifier >>> 0,
    reason: 'user_cancelled',
  };
  if (existingIdx >= 0) {
    cancelledWatchRecords[existingIdx] = record;
  } else {
    cancelledWatchRecords.push(record);
  }
  if (cancelledWatchRecords.length > OPPONENT_WATCH_LIMITS.maxCancelledWatchRecords) {
    const evicted = cancelledWatchRecords.splice(
      0,
      cancelledWatchRecords.length - OPPONENT_WATCH_LIMITS.maxCancelledWatchRecords
    );
    if (
      evicted.some(
        (entry) =>
          entry.expiresAtMs > nowMs &&
          (!watch.sessionUID || entry.sessionUID === watch.sessionUID)
      )
    ) {
      cancelledWatchOverflowEpoch += 1;
    }
  }

  // Purga imediatamente alertas desta monitorização já enfileirados no servidor,
  // preservando alertas de todas as outras monitorizações e SEM tocar em `radioQueueEpoch`!
  if (state && Array.isArray(state.pendingVoiceAlerts) && state.pendingVoiceAlerts.length > 0) {
    state.pendingVoiceAlerts = state.pendingVoiceAlerts.filter((item) => {
      if (item.opponentWatchWatchId && item.opponentWatchWatchId === watch.id) {
        return false;
      }
      if (
        item.opponentWatchNotificationId &&
        alertMap.has(item.opponentWatchNotificationId)
      ) {
        return false;
      }
      return true;
    });
  }
}

function invalidatePendingNotificationsForWatch(
  watchId: string,
  reason: 'cancelled' | 'identity_changed' | 'terminal_session' | 'flashback',
  nowMs: number
): void {
  const remaining: OpponentWatchPendingNotification[] = [];
  for (const n of pendingNotifications) {
    if (n.watchId !== watchId) {
      remaining.push(n);
      continue;
    }
    n.state = 'cancelled';
    const w = findWatchById(n.watchId);
    if (w) {
      const ev = w.recentEvents.find((e) => e.eventId === n.eventId);
      if (ev) {
        ev.deliveryStatus =
          reason === 'terminal_session'
            ? 'suppressed_terminal_session'
            : 'cancelled';
        ev.deliveryReason = reason;
      }
      const cond = w.conditions[n.conditionIndex];
      if (cond && cond.pendingNotificationId === n.notificationId) {
        cond.pendingNotificationId = undefined;
        if (reason === 'flashback') {
          cond.triggered = false;
        }
      }
      w.updatedAtMs = nowMs;
    }
  }
  pendingNotifications = remaining;
}

function findWatchById(watchId: string): OpponentWatchEntry | null {
  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.id === watchId) return w;
    }
  }
  return null;
}

function finalizeOneShotConditionOnNotificationEnd(
  watch: OpponentWatchEntry,
  conditionIndex: number,
  notif: OpponentWatchPendingNotification,
  nowMs: number
): void {
  const cond = watch.conditions[conditionIndex];
  if (!cond) return;
  if (cond.pendingNotificationId === notif.notificationId) {
    cond.pendingNotificationId = undefined;
  }
  if (!cond.continuous && notif.oneShotCondition) {
    cond.completed = true;
    cond.completedAtMs = notif.detectedAtMs;
    cond.completedFrameIdentifier = notif.frameIdentifier >>> 0;
    const allCompleted = watch.conditions.every((c) => c.completed);
    if (allCompleted && watch.status !== 'cancelled') {
      watch.status = 'completed';
      watch.suspendReason = null;
      watch.completedAtMs = notif.detectedAtMs;
      watch.completedFrameIdentifier = notif.frameIdentifier >>> 0;
      watch.updatedAtMs = nowMs;
      recomputeActiveWatchCount();
    }
  }
}

function isFrameUndoneByFlashback(
  eventFrame: number | null | undefined,
  targetFrame: number
): boolean {
  if (typeof eventFrame !== 'number' || !Number.isFinite(eventFrame)) {
    return true;
  }
  return (eventFrame >>> 0) > (targetFrame >>> 0);
}

/**
 * Chamado pelo motor central durante `handleF1FlashbackEvent`.
 * Suspende avaliações baseadas em dados invalidados, preserva a intenção do utilizador na mesma sessão,
 * limpa baselines obsoletos e reativa condições concluídas/pendentes num frame desfeito pelo Flashback (W30, W31, W32, A07).
 */
export function handleOpponentWatchesOnFlashback(
  sessionUID: string,
  targetFrame: number,
  nowMs = Date.now()
): void {
  if (!sessionUID) return;
  const normalizedTarget = targetFrame >>> 0;

  // Reconcilia registos de cancelamento perante Flashback:
  // remove entradas expiradas/de outras sessões e alerta-IDs desfeitos pela linha temporal,
  // preservando o registo de cancelamento voluntário do `watchId` (nunca reativa cancelamento voluntário).
  pruneCancelledWatchRecords(sessionUID, nowMs);
  for (const rec of cancelledWatchRecords) {
    if (rec.sessionUID === sessionUID && rec.alertIds.length > 0) {
      rec.alertIds = rec.alertIds.filter(
        (a) => !isFrameUndoneByFlashback(a.frameIdentifier, normalizedTarget)
      );
    }
  }

  // Purga entradas de deduplicação PENA <-> LapData posteriores ao ponto de retorno
  penaltyCorrelationDedup = penaltyCorrelationDedup.filter(
    (e) =>
      e.sessionUID === sessionUID &&
      !isFrameUndoneByFlashback(e.frameIdentifier, normalizedTarget)
  );

  // Invalida notificações pendentes cujo acontecimento foi desfeito pelo Flashback (A07)
  const keptPending: OpponentWatchPendingNotification[] = [];
  for (const n of pendingNotifications) {
    if (
      n.sessionUID !== sessionUID ||
      isFrameUndoneByFlashback(n.frameIdentifier, normalizedTarget)
    ) {
      n.state = 'cancelled';
      const w = findWatchById(n.watchId);
      if (w) {
        const ev = w.recentEvents.find((e) => e.eventId === n.eventId);
        if (ev) {
          ev.deliveryStatus = 'cancelled';
          ev.deliveryReason = 'flashback_undone';
        }
        const cond = w.conditions[n.conditionIndex];
        if (cond && cond.pendingNotificationId === n.notificationId) {
          cond.pendingNotificationId = undefined;
          cond.triggered = false;
        }
      }
    } else {
      keptPending.push(n);
    }
  }
  pendingNotifications = keptPending;

  if (activeWatchCountCache === 0 && watchesByUser.size === 0) {
    return;
  }

  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.sessionUID !== sessionUID) continue;
      if (w.status === 'cancelled') continue;

      const wasCompletedAfterTarget =
        w.status === 'completed' &&
        isFrameUndoneByFlashback(w.completedFrameIdentifier, normalizedTarget);

      if (w.status === 'active' || w.status === 'suspended' || wasCompletedAfterTarget) {
        w.status = 'suspended';
        w.suspendReason = 'post_flashback_pending';
        w.baseline = null;
        w.completedAtMs = null;
        w.completedFrameIdentifier = null;
        w.updatedAtMs = nowMs;

        for (const cond of w.conditions) {
          if (
            cond.completed &&
            isFrameUndoneByFlashback(
              cond.completedFrameIdentifier,
              normalizedTarget
            )
          ) {
            cond.completed = false;
            cond.completedAtMs = undefined;
            cond.completedFrameIdentifier = undefined;
            cond.triggered = false;
            cond.pendingNotificationId = undefined;
          }
          // Se havia condição one-shot com notificação pendente já cancelada acima, rearmar
          if (cond.triggered && !cond.pendingNotificationId && !cond.completed) {
            cond.triggered = false;
          }
          // Desarma cooldowns e lock de histerese desfeitos pelo Flashback para permitir novo disparo legítimo
          cond.proximityTriggeredLocked = false;
          cond.lastTriggeredAtMs = undefined;
        }
      }
    }
  }
  recomputeActiveWatchCount();
}

/**
 * Chamado quando o jogador entra em estado terminal (`PLAYER_FINISHED` ou `SESSION_ENDED`).
 * Encerra monitorizações ativas e invalida notificações pendentes sem tocar no resumo terminal (W34).
 */
export function handlePlayerTerminalSessionForOpponentWatches(
  nowMs = Date.now(),
  frameIdentifier = 0
): void {
  for (const n of pendingNotifications) {
    n.state = 'cancelled';
    const w = findWatchById(n.watchId);
    if (w) {
      const ev = w.recentEvents.find((e) => e.eventId === n.eventId);
      if (ev) {
        ev.deliveryStatus = 'suppressed_terminal_session';
        ev.deliveryReason = 'session_terminal';
      }
    }
  }
  pendingNotifications = [];

  if (activeWatchCountCache === 0) return;
  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.status === 'active' || w.status === 'suspended') {
        w.status = 'completed';
        w.suspendReason = null;
        w.completedAtMs = nowMs;
        w.completedFrameIdentifier = frameIdentifier >>> 0;
        w.updatedAtMs = nowMs;
        for (const cond of w.conditions) {
          cond.pendingNotificationId = undefined;
          if (!cond.completed) {
            cond.completed = true;
            cond.completedAtMs = nowMs;
            cond.completedFrameIdentifier = frameIdentifier >>> 0;
          }
        }
      }
    }
  }
  recomputeActiveWatchCount();
}

// ============================================================================
// DEDUPLICAÇÃO BIDIRECIONAL E CONTABILIZAÇÃO PENA <-> LAP_DATA (P2-05, D01–D15)
// ============================================================================

/**
 * Distingue rigorosamente retransmissão UDP do MESMO evento PENA/DTSV/SGSV
 * de dois acontecimentos legítimos distintos com o mesmo valor (ex.: dois +5s em frames ou infrações distintas — D01–D03).
 */
function resolveParticipantCorrelationKey(
  state: F1LiveTelemetryState,
  carIdx: number
): string | undefined {
  const part = state.carParticipantsByIndex[carIdx];
  if (!part || part.sessionUID !== state.sessionUID) return undefined;
  const normName = normalizeText(part.name || '');
  return `${part.driverId}:${part.raceNumber}:${normName}`;
}

function isDuplicateOpponentPenaEvent(params: {
  sessionUID: string;
  carIdx: number;
  participantKey?: string;
  kind: PenaltyCorrelationDedupEntry['kind'];
  deltaValue: number;
  frameIdentifier: number;
  nowMs: number;
  penaltyType?: number;
  infringementType?: number;
  otherVehicleIdx?: number;
  lapNum?: number;
  placesGained?: number;
}): boolean {
  for (let i = penaltyCorrelationDedup.length - 1; i >= 0; i--) {
    const e = penaltyCorrelationDedup[i];
    if (
      e.sessionUID !== params.sessionUID ||
      e.carIdx !== params.carIdx ||
      e.kind !== params.kind ||
      e.source !== 'PENA' ||
      e.deltaValue !== params.deltaValue
    ) {
      continue;
    }
    if (
      params.participantKey &&
      e.participantKey &&
      params.participantKey !== e.participantKey
    ) {
      continue;
    }

    const frameDelta = Math.abs(
      (params.frameIdentifier >>> 0) - (e.frameIdentifier >>> 0)
    );
    const timeDelta = Math.abs(params.nowMs - e.recordedAtMs);

    // Retransmissão UDP do mesmo evento ocorre no mesmo frame (ou no máximo ±2 frames e <= 1500ms)
    if (frameDelta > 2 || timeDelta > 1500) {
      continue;
    }

    // Se houver metadados reais divergentes (infração, outro carro, volta ou posições ganhas),
    // trata-se de acontecimento distinto e NUNCA deve ser suprimido!
    if (
      params.penaltyType !== undefined &&
      e.penaltyType !== undefined &&
      params.penaltyType !== e.penaltyType
    ) {
      continue;
    }
    if (
      params.infringementType !== undefined &&
      e.infringementType !== undefined &&
      params.infringementType !== e.infringementType
    ) {
      continue;
    }
    if (
      params.otherVehicleIdx !== undefined &&
      e.otherVehicleIdx !== undefined &&
      params.otherVehicleIdx !== e.otherVehicleIdx
    ) {
      continue;
    }
    if (
      params.lapNum !== undefined &&
      e.lapNum !== undefined &&
      params.lapNum !== e.lapNum
    ) {
      continue;
    }
    if (
      params.placesGained !== undefined &&
      e.placesGained !== undefined &&
      params.placesGained !== e.placesGained
    ) {
      continue;
    }

    return true;
  }
  return false;
}

/**
 * Reconcilia e consome contabilisticamente eventos já anunciados pela fonte oposta (`PENA` <-> `LAP_DATA`).
 * Suporta atualizações agregadas de LapData (ex.: dois PENA +5s reconciliados por um LapData +10s — D06)
 * sem que um único registo absorva indefinidamente múltiplos acontecimentos distintos.
 * Devolve o saldo remanescente ainda NÃO reconciliado (`0` se totalmente coberto).
 */
function reconcileCorrelatedOpponentPenalty(params: {
  sessionUID: string;
  carIdx: number;
  participantKey?: string;
  kind: PenaltyCorrelationDedupEntry['kind'];
  deltaValue: number;
  counterpartSource: 'PENA' | 'LAP_DATA';
  frameIdentifier: number;
  nowMs: number;
}): number {
  let unreconciled = params.deltaValue;
  if (unreconciled <= 0) return 0;

  for (let i = 0; i < penaltyCorrelationDedup.length && unreconciled > 0; i++) {
    const e = penaltyCorrelationDedup[i];
    if (
      e.sessionUID !== params.sessionUID ||
      e.carIdx !== params.carIdx ||
      e.kind !== params.kind ||
      e.source !== params.counterpartSource ||
      e.remainingToReconcile <= 0
    ) {
      continue;
    }
    if (
      params.participantKey &&
      e.participantKey &&
      params.participantKey !== e.participantKey
    ) {
      continue;
    }

    const frameDelta = Math.abs(
      (params.frameIdentifier >>> 0) - (e.frameIdentifier >>> 0)
    );
    const timeDelta = Math.abs(params.nowMs - e.recordedAtMs);
    if (
      frameDelta <= OPPONENT_WATCH_LIMITS.penaLapCorrelationMaxFrameDelta &&
      timeDelta <= OPPONENT_WATCH_LIMITS.penaLapCorrelationWindowMs
    ) {
      const consumed = Math.min(unreconciled, e.remainingToReconcile);
      e.remainingToReconcile -= consumed;
      unreconciled -= consumed;
    }
  }

  return unreconciled;
}

function recordOpponentPenaltyCorrelation(
  entry: Omit<PenaltyCorrelationDedupEntry, 'remainingToReconcile'> & {
    remainingToReconcile?: number;
  }
): void {
  penaltyCorrelationDedup.push({
    ...entry,
    remainingToReconcile:
      entry.remainingToReconcile !== undefined
        ? entry.remainingToReconcile
        : entry.deltaValue,
  });
  if (penaltyCorrelationDedup.length > OPPONENT_WATCH_LIMITS.maxDedupEntries) {
    penaltyCorrelationDedup.shift();
  }
}

export function getOpponentPenaltyCorrelationCount(): number {
  return penaltyCorrelationDedup.length;
}

// ============================================================================
// VALIDAÇÃO DE IDENTIDADE E RESOLUÇÃO DE ALVOS
// ============================================================================

function findRelativeTargetCarIdx(
  state: F1LiveTelemetryState,
  mode: 'relative_ahead' | 'relative_behind'
): number | null {
  const playerLap = state.carLapDataByIndex[state.playerCarIndex];
  if (!playerLap || playerLap.carPosition < 1) return null;
  const desiredPos =
    mode === 'relative_ahead'
      ? playerLap.carPosition - 1
      : playerLap.carPosition + 1;
  if (desiredPos < 1) return null;

  for (const key of Object.keys(state.carLapDataByIndex)) {
    const lap = state.carLapDataByIndex[Number(key)];
    if (
      lap &&
      lap.sessionUID === state.sessionUID &&
      lap.carIdx !== state.playerCarIndex &&
      lap.carPosition === desiredPos &&
      (lap.resultStatus === null || lap.resultStatus === 2 || lap.resultStatus === 3)
    ) {
      return lap.carIdx;
    }
  }
  return null;
}

function findFixedPositionCarIdx(
  state: F1LiveTelemetryState,
  position: number
): number | null {
  for (const key of Object.keys(state.carLapDataByIndex)) {
    const lap = state.carLapDataByIndex[Number(key)];
    if (
      lap &&
      lap.sessionUID === state.sessionUID &&
      lap.carIdx !== state.playerCarIndex &&
      lap.carPosition === position
    ) {
      return lap.carIdx;
    }
  }
  return null;
}

function buildBaselineForCar(
  carIdx: number,
  state: F1LiveTelemetryState,
  nowMs: number
): OpponentWatchBaseline | null {
  const lap = state.carLapDataByIndex[carIdx];
  if (!lap || lap.sessionUID !== state.sessionUID) return null;
  const playerLap = state.carLapDataByIndex[state.playerCarIndex];
  const gapInfo = computeComparableGapToPlayer(lap, playerLap, state);

  return {
    carIdx,
    carPosition: lap.carPosition >= 1 ? lap.carPosition : null,
    currentLapNum: lap.currentLapNum > 0 ? lap.currentLapNum : null,
    pitStatus: lap.pitStatus,
    numPitStops: lap.numPitStops,
    resultStatus: lap.resultStatus,
    penaltiesAvailable: lap.penaltiesAvailable,
    penaltiesSec: lap.penaltiesSec,
    unservedDriveThroughPens: lap.unservedDriveThroughPens,
    unservedStopGoPens: lap.unservedStopGoPens,
    gapToPlayerSec: gapInfo.comparable ? gapInfo.gapSec : null,
    relativeSide: gapInfo.side,
    frameIdentifier: lap.frameIdentifier >>> 0,
    recordedAtMs: nowMs,
  };
}

function resolveWatchTargetLabel(
  watch: OpponentWatchEntry,
  state: F1LiveTelemetryState,
  resolvedCarIdx: number | null
): string {
  if (watch.targetMode === 'fixed_driver' && watch.participantSignature) {
    return watch.participantSignature.displayName;
  }
  if (resolvedCarIdx !== null) {
    const part = state.carParticipantsByIndex[resolvedCarIdx];
    if (
      part &&
      part.sessionUID === state.sessionUID &&
      isUsableParticipantName(part.name, part)
    ) {
      return formatDriverDisplayName(part.name);
    }
  }
  if (watch.targetMode === 'relative_ahead') return 'o piloto da frente';
  if (watch.targetMode === 'relative_behind') return 'o piloto atrás';
  if (watch.targetMode === 'fixed_position' && watch.fixedTargetPosition) {
    return `o carro em P${watch.fixedTargetPosition}`;
  }
  return watch.targetLabelPt || 'o adversário';
}

function buildDelayedOpponentWatchTextPt(
  notif: OpponentWatchPendingNotification,
  state: F1LiveTelemetryState
): string {
  const targetLap =
    notif.boundCarIdx !== null
      ? state.carLapDataByIndex[notif.boundCarIdx]
      : undefined;
  const lapValid = Boolean(
    targetLap && targetLap.sessionUID === state.sessionUID
  );

  if (notif.eventSubkind === 'pit_entry' || notif.conditionKind === 'pit_entry') {
    if (lapValid && targetLap && targetLap.pitStatus === 0) {
      const posTxt =
        targetLap.carPosition >= 1 ? ` em P${targetLap.carPosition}` : '';
      return `${notif.targetLabelPt} entrou nas boxes há pouco e já regressou à pista${posTxt}.`;
    }
    return `${notif.targetLabelPt} entrou nas boxes há pouco.`;
  }

  if (notif.eventSubkind === 'pit_exit' || notif.conditionKind === 'pit_exit') {
    const posTxt =
      lapValid && targetLap && targetLap.carPosition >= 1
        ? ` e segue em P${targetLap.carPosition}`
        : '';
    return `${notif.targetLabelPt} saiu das boxes há pouco${posTxt}.`;
  }

  if (
    notif.eventSubkind === 'proximity' ||
    notif.conditionKind === 'proximity_below'
  ) {
    const playerLap = state.carLapDataByIndex[state.playerCarIndex];
    const gapInfo = lapValid
      ? computeComparableGapToPlayer(targetLap, playerLap, state)
      : null;
    if (
      gapInfo &&
      gapInfo.comparable &&
      gapInfo.gapSec !== null &&
      typeof notif.thresholdSec === 'number' &&
      gapInfo.gapSec <= notif.thresholdSec
    ) {
      const sideText =
        gapInfo.side === 'ahead'
          ? 'à nossa frente'
          : gapInfo.side === 'behind'
          ? 'atrás de nós'
          : 'de nós';
      return `${notif.targetLabelPt} está a ${formatGapPt(gapInfo.gapSec)} segundos ${sideText}.`;
    }
    return `Há pouco ${notif.targetLabelPt} aproximou-se abaixo do limite pedido, mas já voltou a afastar-se.`;
  }

  if (notif.originalTextPt.includes('acaba de entrar nas boxes')) {
    return `${notif.targetLabelPt} entrou nas boxes há pouco.`;
  }
  return `Há pouco: ${notif.originalTextPt}`;
}

/**
 * Chamado por `popNextValidF1VoiceAlert` quando o cliente extrai efetivamente o alerta da fila do servidor.
 * Marca a notificação como extraída (sem afirmar reprodução TTS — limitação reservada à INT-07) e conclui
 * definitivamente condições one-shot para nunca mais re-enfileirar o mesmo acontecimento (A05).
 */
export function notifyOpponentWatchAlertExtracted(
  notificationId: string | undefined,
  nowMs = Date.now()
): void {
  if (!notificationId) return;
  extractedNotificationIds.add(notificationId);
  if (extractedNotificationIds.size > 128) {
    const first = extractedNotificationIds.values().next().value;
    if (first) extractedNotificationIds.delete(first);
  }
  const idx = pendingNotifications.findIndex(
    (n) => n.notificationId === notificationId
  );
  if (idx < 0) return;
  const notif = pendingNotifications[idx];
  notif.state = 'extracted_by_client';
  pendingNotifications.splice(idx, 1);

  const watch = findWatchById(notif.watchId);
  if (!watch) return;
  const ev = watch.recentEvents.find((e) => e.eventId === notif.eventId);
  if (ev) {
    ev.deliveryStatus = 'extracted_by_client';
    ev.deliveryReason = undefined;
  }
  finalizeOneShotConditionOnNotificationEnd(
    watch,
    notif.conditionIndex,
    notif,
    nowMs
  );
}

/**
 * Chamado pelo motor de telemetria quando um alerta `opponent_watch` é removido da fila do servidor
 * antes de ser extraído pelo cliente (overflow, expiração, sessão, terminal ou cancelamento).
 * Distingue rigorosamente remoção recuperável (`queue_overflow`) de invalidação definitiva (A03, A04, A06–A10).
 */
export function notifyOpponentWatchAlertEvicted(
  notificationId: string | undefined,
  reason:
    | 'queue_overflow'
    | 'expired'
    | 'session_changed'
    | 'terminal_session'
    | 'flashback'
    | 'cancelled'
    | 'identity_changed',
  nowMs = Date.now()
): void {
  if (!notificationId) return;
  if (extractedNotificationIds.has(notificationId)) return;

  const idx = pendingNotifications.findIndex(
    (n) => n.notificationId === notificationId
  );
  if (idx < 0) return;
  const notif = pendingNotifications[idx];
  if (notif.state === 'extracted_by_client' || notif.state === 'cancelled') {
    return;
  }

  const watch = findWatchById(notif.watchId);
  const ev = watch?.recentEvents.find((e) => e.eventId === notif.eventId);

  if (reason === 'queue_overflow') {
    if (notif.state !== 'enqueued') return;
    notif.state = 'evicted_from_queue';
    if (ev) {
      ev.deliveryStatus = 'evicted_from_queue';
      ev.deliveryReason = 'queue_overflow';
    }
    return;
  }

  if (reason === 'expired') {
    notif.state = 'expired';
    pendingNotifications.splice(idx, 1);
    if (ev) {
      ev.deliveryStatus = 'expired';
      ev.deliveryReason = 'queue_ttl_expired';
    }
    if (watch) {
      finalizeOneShotConditionOnNotificationEnd(
        watch,
        notif.conditionIndex,
        notif,
        nowMs
      );
    }
    return;
  }

  // Invalidação definitiva (nunca recuperar)
  notif.state = 'cancelled';
  pendingNotifications.splice(idx, 1);
  if (ev) {
    ev.deliveryStatus =
      reason === 'terminal_session' ? 'suppressed_terminal_session' : 'cancelled';
    ev.deliveryReason = reason;
  }
  if (watch) {
    const cond = watch.conditions[notif.conditionIndex];
    if (cond && cond.pendingNotificationId === notif.notificationId) {
      cond.pendingNotificationId = undefined;
      if (reason === 'flashback') {
        cond.triggered = false;
      }
    }
  }
}

/**
 * Tenta recuperar notificações pendentes (`pending_delivery`, `evicted_from_queue`, `suppressed_alerts_disabled`)
 * usando apenas os ciclos existentes (ZERO timers, ZERO polling paralelo).
 * O(1) imediato quando não existem notificações pendentes.
 */
export function flushPendingOpponentWatchNotifications(
  state: F1LiveTelemetryState,
  nowMs: number,
  dispatcher: OpponentWatchRadioDispatcher,
  options?: { maxToEnqueue?: number; canEnqueue?: boolean }
): number {
  if (pendingNotifications.length === 0) return 0;

  const maxToEnqueue =
    options?.maxToEnqueue ?? OPPONENT_WATCH_LIMITS.maxPendingRecoveredPerFlush;
  const canEnqueue = options?.canEnqueue !== false;
  const isTerminal =
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED';

  // 1. Limpeza e expiração determinística antes de tentar qualquer entrega
  const surviving: OpponentWatchPendingNotification[] = [];
  for (const notif of pendingNotifications) {
    if (
      extractedNotificationIds.has(notif.notificationId) ||
      notif.state === 'extracted_by_client' ||
      notif.state === 'cancelled' ||
      notif.state === 'expired'
    ) {
      continue;
    }

    const watch = findWatchById(notif.watchId);
    const ev = watch?.recentEvents.find((e) => e.eventId === notif.eventId);

    if (
      !state.sessionUID ||
      notif.sessionUID !== state.sessionUID ||
      isTerminal ||
      !watch ||
      watch.status === 'cancelled'
    ) {
      notif.state = 'cancelled';
      if (ev) {
        ev.deliveryStatus = isTerminal
          ? 'suppressed_terminal_session'
          : 'cancelled';
        ev.deliveryReason = !watch
          ? 'watch_missing'
          : watch.status === 'cancelled'
          ? 'watch_cancelled'
          : isTerminal
          ? 'session_terminal'
          : 'session_changed';
      }
      continue;
    }

    if (
      watch.status === 'suspended' &&
      watch.suspendReason === 'participant_identity_changed'
    ) {
      notif.state = 'cancelled';
      if (ev) {
        ev.deliveryStatus = 'cancelled';
        ev.deliveryReason = 'participant_identity_changed';
      }
      continue;
    }
    if (notif.participantSignature && notif.boundCarIdx !== null) {
      const part = state.carParticipantsByIndex[notif.boundCarIdx];
      if (
        part &&
        part.sessionUID === state.sessionUID &&
        !isSameParticipantIdentity(notif.participantSignature, part)
      ) {
        notif.state = 'cancelled';
        if (ev) {
          ev.deliveryStatus = 'cancelled';
          ev.deliveryReason = 'participant_identity_changed';
        }
        continue;
      }
    }

    // Expiração definitiva (A10, A13): nunca emite mensagem obsoleta como se fosse atual!
    if (nowMs > notif.expiresAtMs && notif.state !== 'enqueued') {
      notif.state = 'expired';
      if (ev) {
        ev.deliveryStatus = 'expired';
        ev.deliveryReason = 'pending_ttl_expired';
      }
      finalizeOneShotConditionOnNotificationEnd(
        watch,
        notif.conditionIndex,
        notif,
        nowMs
      );
      continue;
    }

    surviving.push(notif);
  }
  pendingNotifications = surviving;

  if (!state.alertsEnabled || !canEnqueue || pendingNotifications.length === 0) {
    return 0;
  }

  let recoveredCount = 0;
  for (const notif of pendingNotifications) {
    if (recoveredCount >= maxToEnqueue) break;
    if (
      notif.state !== 'pending_delivery' &&
      notif.state !== 'evicted_from_queue' &&
      notif.state !== 'suppressed_alerts_disabled'
    ) {
      continue;
    }

    const delayedText = buildDelayedOpponentWatchTextPt(notif, state);
    const outcome = dispatcher(delayedText, nowMs, notif.frameIdentifier, {
      notificationId: notif.notificationId,
      watchId: notif.watchId,
      conditionId: notif.conditionId,
      eventId: notif.eventId,
      isRecovery: true,
    });
    notif.lastAttemptAtMs = nowMs;
    notif.attemptCount += 1;

    const watch = findWatchById(notif.watchId);
    const ev = watch?.recentEvents.find((e) => e.eventId === notif.eventId);

    if (outcome.enqueued) {
      notif.state = 'enqueued';
      notif.deliveredTextPt = delayedText;
      if (ev) {
        ev.deliveryStatus = 'enqueued';
        ev.deliveryReason = 'recovered_delivery';
        ev.textPt = delayedText;
      }
      if (watch) {
        watch.lastEventTextPt = delayedText;
        watch.updatedAtMs = nowMs;
      }
      recoveredCount += 1;
    } else if (outcome.reason === 'dropped_queue_full') {
      break;
    } else if (outcome.reason === 'terminal_blocked') {
      notif.state = 'cancelled';
      if (ev) {
        ev.deliveryStatus = 'suppressed_terminal_session';
        ev.deliveryReason = 'terminal_blocked';
      }
    }
  }

  return recoveredCount;
}

function recordAndDispatchWatchEvent(params: {
  watch: OpponentWatchEntry;
  condition: OpponentWatchConditionState;
  textPt: string;
  nowMs: number;
  frameIdentifier: number;
  state: F1LiveTelemetryState;
  dispatcher: OpponentWatchRadioDispatcher;
  markCompletedIfOneShot?: boolean;
  eventSubkind?: OpponentWatchEventSubkind;
  allowVerifiedRepeat?: boolean;
}): OpponentWatchEventRecord {
  const {
    watch,
    condition,
    textPt,
    nowMs,
    frameIdentifier,
    state,
    dispatcher,
    markCompletedIfOneShot = true,
    eventSubkind,
    allowVerifiedRepeat = false,
  } = params;

  const condIdx = Math.max(0, watch.conditions.indexOf(condition));
  const isOneShot = Boolean(markCompletedIfOneShot && !condition.continuous);

  eventSeq += 1;
  notificationSeq += 1;
  const eventId = `ow_ev_${eventSeq}`;
  const notificationId = `ow_notif_${notificationSeq}`;
  const expiryMs =
    OPPONENT_WATCH_LIMITS.pendingExpiryMsByKind[condition.kind] ?? 35_000;

  let deliveryStatus: OpponentWatchDeliveryStatus = 'not_dispatched';
  let deliveryReason: string | undefined;
  let pendingState: OpponentWatchPendingNotification['state'] | null = null;

  if (!condition.conditionId) {
    condition.conditionId = nextConditionId();
  }
  const conditionId = condition.conditionId;

  if (
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  ) {
    deliveryStatus = 'suppressed_terminal_session';
    deliveryReason = 'session_terminal';
  } else if (!state.alertsEnabled) {
    deliveryStatus = 'suppressed_alerts_disabled';
    deliveryReason = 'alerts_disabled';
    pendingState = 'suppressed_alerts_disabled';
  } else {
    const outcome = dispatcher(textPt, nowMs, frameIdentifier, {
      notificationId,
      watchId: watch.id,
      conditionId,
      eventId,
      isRecovery: false,
      allowVerifiedRepeat,
    });
    if (outcome.enqueued) {
      deliveryStatus = 'enqueued';
      pendingState = 'enqueued';
    } else if (outcome.reason === 'dropped_queue_full') {
      deliveryStatus = 'pending_delivery';
      deliveryReason = 'rejected_queue_full';
      pendingState = 'pending_delivery';
    } else if (outcome.reason === 'deduplicated') {
      deliveryStatus = 'deduplicated';
      deliveryReason = outcome.reason;
    } else if (outcome.reason === 'terminal_blocked') {
      deliveryStatus = 'suppressed_terminal_session';
      deliveryReason = outcome.reason;
    } else {
      deliveryStatus = 'not_dispatched';
      deliveryReason = outcome.reason;
    }
  }

  const ev: OpponentWatchEventRecord = {
    eventId,
    notificationId,
    watchId: watch.id,
    userKey: watch.userKey,
    sessionUID: watch.sessionUID,
    conditionKind: condition.kind,
    targetLabelPt: watch.targetLabelPt,
    textPt,
    detectedAtMs: nowMs,
    frameIdentifier: frameIdentifier >>> 0,
    deliveryStatus,
    ...(deliveryReason ? { deliveryReason } : {}),
  };

  watch.recentEvents.push(ev);
  if (watch.recentEvents.length > OPPONENT_WATCH_LIMITS.maxRecentEventsPerWatch) {
    watch.recentEvents.shift();
  }
  watch.lastEventTextPt = textPt;
  watch.lastEventAtMs = nowMs;
  watch.updatedAtMs = nowMs;
  condition.lastTriggeredAtMs = nowMs;

  if (pendingState !== null) {
    const notifRecord: OpponentWatchPendingNotification = {
      notificationId,
      eventId,
      watchId: watch.id,
      conditionId,
      conditionIndex: condIdx,
      conditionKind: condition.kind,
      eventSubkind,
      userKey: watch.userKey,
      sessionUID: watch.sessionUID,
      boundCarIdx: watch.boundCarIdx,
      participantSignature: watch.participantSignature
        ? { ...watch.participantSignature }
        : null,
      targetLabelPt: watch.targetLabelPt,
      originalTextPt: textPt,
      ...(pendingState === 'enqueued' ? { deliveredTextPt: textPt } : {}),
      detectedAtMs: nowMs,
      expiresAtMs: nowMs + expiryMs,
      frameIdentifier: frameIdentifier >>> 0,
      oneShotCondition: isOneShot,
      ...(typeof condition.thresholdSec === 'number'
        ? { thresholdSec: condition.thresholdSec }
        : {}),
      state: pendingState,
      lastAttemptAtMs: nowMs,
      attemptCount: pendingState === 'suppressed_alerts_disabled' ? 0 : 1,
    };

    pendingNotifications.push(notifRecord);
    while (
      pendingNotifications.length > OPPONENT_WATCH_LIMITS.maxPendingNotifications
    ) {
      const oldestNonEnqueuedIdx = pendingNotifications.findIndex(
        (n) => n.state !== 'enqueued'
      );
      const dropIdx = oldestNonEnqueuedIdx >= 0 ? oldestNonEnqueuedIdx : 0;
      const dropped = pendingNotifications.splice(dropIdx, 1)[0];
      if (dropped) {
        dropped.state = 'expired';
        const dw = findWatchById(dropped.watchId);
        if (dw) {
          const dev = dw.recentEvents.find((e) => e.eventId === dropped.eventId);
          if (dev) {
            dev.deliveryStatus = 'expired';
            dev.deliveryReason = 'pending_buffer_limit';
          }
          finalizeOneShotConditionOnNotificationEnd(
            dw,
            dropped.conditionIndex,
            dropped,
            nowMs
          );
        }
      }
    }

    if (isOneShot) {
      condition.triggered = true;
      condition.pendingNotificationId = notificationId;
    }
  } else if (isOneShot && deliveryStatus === 'deduplicated') {
    condition.completed = true;
    condition.completedAtMs = nowMs;
    condition.completedFrameIdentifier = frameIdentifier >>> 0;
    const allCompleted = watch.conditions.every((c) => c.completed);
    if (allCompleted) {
      watch.status = 'completed';
      watch.suspendReason = null;
      watch.completedAtMs = nowMs;
      watch.completedFrameIdentifier = frameIdentifier >>> 0;
      recomputeActiveWatchCount();
    }
  }

  return ev;
}

// ============================================================================
// AVALIAÇÃO REATIVA POR CATEGORIA DE PACOTE UDP (ZERO POLLING, O(1) QUANDO VAZIO)
// ============================================================================

/**
 * Validado em Packet 4 (Participants): garante que um `carIdx` reutilizado por outro piloto
 * nunca faz a monitorização acompanhar a identidade errada nem transfere notificações pendentes (W54, A09, D13).
 */
export function evaluateOpponentWatchesOnParticipants(
  state: F1LiveTelemetryState,
  nowMs = Date.now()
): void {
  if (!state.sessionUID) return;
  if (activeSessionUID && activeSessionUID !== state.sessionUID) {
    resetOpponentWatchesForSessionChange('session_uid_changed', state.sessionUID);
    return;
  }

  // D13: Limpar entradas de correlação de penalização cuja identidade no slot mudou, mesmo sem watcher ativo prévio
  if (penaltyCorrelationDedup.length > 0) {
    penaltyCorrelationDedup = penaltyCorrelationDedup.filter((e) => {
      if (e.sessionUID !== state.sessionUID || !e.participantKey) return true;
      const currentKey = resolveParticipantCorrelationKey(state, e.carIdx);
      return !currentKey || currentKey === e.participantKey;
    });
  }
  if (activeWatchCountCache === 0 && pendingNotifications.length === 0) return;

  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.sessionUID !== state.sessionUID) continue;
      if (w.status !== 'active' && w.status !== 'suspended') continue;
      if (w.targetMode !== 'fixed_driver' || !w.participantSignature) continue;

      const sig = w.participantSignature;
      const currentAtBound =
        w.boundCarIdx !== null
          ? state.carParticipantsByIndex[w.boundCarIdx]
          : undefined;

      if (
        currentAtBound &&
        currentAtBound.sessionUID === state.sessionUID &&
        isSameParticipantIdentity(sig, currentAtBound)
      ) {
        if (
          w.status === 'suspended' &&
          w.suspendReason === 'participant_identity_changed'
        ) {
          w.suspendReason = 'awaiting_telemetry';
          w.baseline = null;
        }
        continue;
      }

      let relocatedIdx: number | null = null;
      for (const k of Object.keys(state.carParticipantsByIndex)) {
        const idx = Number(k);
        if (idx === state.playerCarIndex) continue;
        const p = state.carParticipantsByIndex[idx];
        if (
          p &&
          p.sessionUID === state.sessionUID &&
          isSameParticipantIdentity(sig, p)
        ) {
          relocatedIdx = idx;
          break;
        }
      }

      if (relocatedIdx !== null) {
        w.boundCarIdx = relocatedIdx;
        w.participantSignature = {
          ...sig,
          carIdx: relocatedIdx,
        };
        w.baseline = null;
        w.updatedAtMs = nowMs;
      } else {
        const oldIdx = w.boundCarIdx;
        w.status = 'suspended';
        w.suspendReason = 'participant_identity_changed';
        w.baseline = null;
        w.updatedAtMs = nowMs;
        invalidatePendingNotificationsForWatch(w.id, 'identity_changed', nowMs);
        if (oldIdx !== null) {
          penaltyCorrelationDedup = penaltyCorrelationDedup.filter(
            (e) => !(e.sessionUID === state.sessionUID && e.carIdx === oldIdx)
          );
        }
      }
    }
  }
  recomputeActiveWatchCount();
}

/**
 * Validado em Packet 3 (EventData `PENA` / `DTSV` / `SGSV`) para carros adversários.
 * Evita duplicação com atualizações posteriores de Packet 2 (LapData).
 */
export function evaluateOpponentWatchesOnPenaltyEvent(params: {
  state: F1LiveTelemetryState;
  eventCode: 'PENA' | 'DTSV' | 'SGSV';
  vehicleIdx: number;
  penaltyType?: number;
  infringementType?: number;
  otherVehicleIdx?: number;
  timeSec?: number;
  lapNum?: number;
  placesGained?: number;
  frameIdentifier: number;
  nowMs: number;
  dispatcher: OpponentWatchRadioDispatcher;
}): OpponentWatchEventRecord[] {
  if (activeWatchCountCache === 0) return [];
  const {
    state,
    eventCode,
    vehicleIdx,
    penaltyType,
    infringementType,
    otherVehicleIdx,
    timeSec,
    lapNum,
    placesGained,
    frameIdentifier,
    nowMs,
    dispatcher,
  } = params;

  if (
    !state.sessionUID ||
    vehicleIdx === state.playerCarIndex ||
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  ) {
    return [];
  }
  if (activeSessionUID && activeSessionUID !== state.sessionUID) {
    resetOpponentWatchesForSessionChange('session_uid_changed', state.sessionUID);
    return [];
  }

  // Classificação estrita: ignorar sentinelas 255 / valores desconhecidos (D08)
  let kind: PenaltyCorrelationDedupEntry['kind'] | null = null;
  let deltaValue = 1;
  let buildMsg: ((name: string) => string) | null = null;

  if (eventCode === 'PENA') {
    if (penaltyType === 0) {
      kind = 'drive_through';
      deltaValue = 1;
      buildMsg = (name) => `${name} recebeu um Drive-Through.`;
    } else if (penaltyType === 1) {
      kind = 'stop_go';
      deltaValue = 1;
      buildMsg = (name) => `${name} recebeu um Stop-and-Go.`;
    } else if (penaltyType === 4) {
      if (typeof timeSec !== 'number' || timeSec <= 0 || timeSec >= 255) {
        return [];
      }
      kind = 'time';
      deltaValue = timeSec;
      buildMsg = (name) =>
        `${name} recebeu mais ${formatSecNaturalPt(timeSec)} de penalização.`;
    } else {
      // Advertências/voltas invalidadas não são sanções formais de corrida
      return [];
    }
  } else if (eventCode === 'DTSV') {
    kind = 'served_dt';
    deltaValue = 1;
    buildMsg = (name) => `${name} cumpriu o Drive-Through.`;
  } else if (eventCode === 'SGSV') {
    kind = 'served_sg';
    deltaValue = 1;
    buildMsg = (name) => `${name} cumpriu o Stop-and-Go.`;
  }

  if (!kind || !buildMsg) return [];

  const participantKey = resolveParticipantCorrelationKey(state, vehicleIdx);

  // 1. Evita re-disparo apenas por retransmissão UDP do MESMO evento PENA (frameDelta <= 2 + mesmos metadados — D01–D03)
  if (
    isDuplicateOpponentPenaEvent({
      sessionUID: state.sessionUID,
      carIdx: vehicleIdx,
      participantKey,
      kind,
      deltaValue,
      frameIdentifier,
      nowMs,
      penaltyType,
      infringementType,
      otherVehicleIdx,
      lapNum,
      placesGained,
    })
  ) {
    return [];
  }

  // 2. Reconciliação contabilística com LapData já processado (D05)
  const unreconciledDelta = reconcileCorrelatedOpponentPenalty({
    sessionUID: state.sessionUID,
    carIdx: vehicleIdx,
    participantKey,
    kind,
    deltaValue,
    counterpartSource: 'LAP_DATA',
    frameIdentifier,
    nowMs,
  });
  if (unreconciledDelta <= 0) {
    return [];
  }

  const emitted: OpponentWatchEventRecord[] = [];
  let recordedDedup = false;

  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.sessionUID !== state.sessionUID) continue;
      if (w.status !== 'active') continue;

      const resolvedIdx = resolveCurrentWatchCarIdx(w, state);
      if (resolvedIdx !== vehicleIdx) continue;

      // Validar identidade do participante se fixed_driver
      if (w.targetMode === 'fixed_driver' && w.participantSignature) {
        const part = state.carParticipantsByIndex[vehicleIdx];
        if (part && !isSameParticipantIdentity(w.participantSignature, part)) {
          continue;
        }
      }

      const cond = w.conditions.find(
        (c) =>
          !c.completed &&
          !c.triggered &&
          (c.kind === 'penalty_change' || c.kind === 'general')
      );
      if (!cond) continue;

      const label = resolveWatchTargetLabel(w, state, vehicleIdx);
      w.targetLabelPt = label;
      const textPt = buildMsg(label);
      const penSubkind: OpponentWatchEventSubkind =
        kind === 'time'
          ? 'penalty_time'
          : kind === 'drive_through'
          ? 'penalty_dt'
          : kind === 'stop_go'
          ? 'penalty_sg'
          : 'penalty_served';
      const ev = recordAndDispatchWatchEvent({
        watch: w,
        condition: cond,
        textPt,
        nowMs,
        frameIdentifier,
        state,
        dispatcher,
        eventSubkind: penSubkind,
        allowVerifiedRepeat: true,
      });
      emitted.push(ev);

      if (!recordedDedup) {
        recordOpponentPenaltyCorrelation({
          sessionUID: state.sessionUID,
          carIdx: vehicleIdx,
          participantKey,
          kind,
          deltaValue: unreconciledDelta,
          remainingToReconcile: unreconciledDelta,
          source: 'PENA',
          frameIdentifier,
          recordedAtMs: nowMs,
          penaltyType,
          infringementType,
          otherVehicleIdx,
          lapNum,
          placesGained,
        });
        recordedDedup = true;
      }
    }
  }

  return emitted;
}

function resolveCurrentWatchCarIdx(
  w: OpponentWatchEntry,
  state: F1LiveTelemetryState
): number | null {
  if (w.targetMode === 'fixed_driver') {
    return w.boundCarIdx;
  }
  if (w.targetMode === 'fixed_position' && w.fixedTargetPosition !== null) {
    return findFixedPositionCarIdx(state, w.fixedTargetPosition);
  }
  if (w.targetMode === 'relative_ahead' || w.targetMode === 'relative_behind') {
    return findRelativeTargetCarIdx(state, w.targetMode);
  }
  return null;
}

/**
 * Avaliado em Packet 2 (LapData) apenas quando existem monitorizações ativas/suspensas.
 * Hot-path O(1) quando `activeWatchCountCache === 0` (zero alocações).
 */
export function evaluateOpponentWatchesOnLapData(
  state: F1LiveTelemetryState,
  nowMs: number,
  frameIdentifier: number,
  dispatcher: OpponentWatchRadioDispatcher
): OpponentWatchEventRecord[] {
  if (activeWatchCountCache === 0 && pendingNotifications.length === 0) return [];
  if (
    !state.sessionUID ||
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  ) {
    return [];
  }
  if (activeSessionUID && activeSessionUID !== state.sessionUID) {
    resetOpponentWatchesForSessionChange('session_uid_changed', state.sessionUID);
    return [];
  }

  const emitted: OpponentWatchEventRecord[] = [];
  const playerLap = state.carLapDataByIndex[state.playerCarIndex];
  // Cache por passagem de Packet 2 para reconciliar PENA <-> LapData uma única vez por (carro, tipo, transição)
  const lapPenaltyPassCache = new Map<string, number>();

  for (const list of watchesByUser.values()) {
    for (const w of list) {
      if (w.sessionUID !== state.sessionUID) continue;
      if (w.status !== 'active' && w.status !== 'suspended') continue;

      // Se suspenso por troca de identidade de participante, nunca avaliar até Packet 4 reconfirmar!
      if (
        w.status === 'suspended' &&
        w.suspendReason === 'participant_identity_changed'
      ) {
        continue;
      }

      const resolvedIdx = resolveCurrentWatchCarIdx(w, state);
      if (resolvedIdx === null || resolvedIdx === state.playerCarIndex) {
        if (
          w.targetMode === 'relative_ahead' ||
          w.targetMode === 'relative_behind'
        ) {
          w.boundCarIdx = null;
          w.baseline = null;
          w.status = 'suspended';
          w.suspendReason = 'relative_slot_empty';
          w.updatedAtMs = nowMs;
        }
        continue;
      }

      // Validação adicional de identidade para fixed_driver
      if (w.targetMode === 'fixed_driver' && w.participantSignature) {
        const part = state.carParticipantsByIndex[resolvedIdx];
        if (
          part &&
          part.sessionUID === state.sessionUID &&
          !isSameParticipantIdentity(w.participantSignature, part)
        ) {
          w.status = 'suspended';
          w.suspendReason = 'participant_identity_changed';
          w.baseline = null;
          w.updatedAtMs = nowMs;
          continue;
        }
      }

      const targetLap = state.carLapDataByIndex[resolvedIdx];
      if (!targetLap || targetLap.sessionUID !== state.sessionUID) {
        continue;
      }

      const targetLabel = resolveWatchTargetLabel(w, state, resolvedIdx);
      w.targetLabelPt = targetLabel;

      const nextBaseline = buildBaselineForCar(resolvedIdx, state, nowMs);
      if (!nextBaseline) continue;

      // Caso 1: Recuperação de suspensão (Flashback, slot relativo vazio ou awaiting_telemetry)
      // OU troca de ocupante em monitorização dinâmica/posição fixa:
      // Estabelece novo baseline limpo SEM disparar falsos deltas entre carros/instantes diferentes!
      if (
        w.status === 'suspended' ||
        !w.baseline ||
        w.baseline.carIdx !== resolvedIdx
      ) {
        w.boundCarIdx = resolvedIdx;
        w.baseline = nextBaseline;
        w.status = 'active';
        w.suspendReason = null;
        w.updatedAtMs = nowMs;
        // Se for monitorização de proximidade num novo ocupante/baseline pós-Flashback,
        // verifica apenas se a condição já está limpa ou ainda fora do limiar
        for (const c of w.conditions) {
          if (
            c.kind === 'proximity_below' &&
            c.thresholdSec !== undefined &&
            nextBaseline.gapToPlayerSec !== null &&
            nextBaseline.gapToPlayerSec > c.thresholdSec
          ) {
            c.proximityTriggeredLocked = false;
          }
        }
        continue;
      }

      const prev = w.baseline;
      const gapInfo = computeComparableGapToPlayer(targetLap, playerLap, state);

      // ----------------------------------------------------------------------
      // 1. ESTADOS TERMINAIS DO ADVERSÁRIO (Secção 9.E & W24)
      // 3=FINISHED, 4=DNF, 5=DSQ, 6=NOT_CLASSIFIED, 7=RETIRED
      // ----------------------------------------------------------------------
      const prevRes = prev.resultStatus;
      const currRes = targetLap.resultStatus;
      if (
        currRes !== null &&
        currRes >= 3 &&
        currRes <= 7 &&
        (prevRes === null || prevRes < 3)
      ) {
        const termCond = w.conditions.find(
          (c) =>
            !c.completed &&
            !c.triggered &&
            (c.kind === 'terminal_state' || c.kind === 'general')
        );
        // INT03-P3-01: Distinguir rigorosamente FINISHED (3), DNF (4), DSQ (5), NOT_CLASSIFIED (6) e RETIRED (7)
        const terminalText =
          currRes === 3
            ? `${targetLabel} terminou a corrida${targetLap.carPosition >= 1 ? ` em P${targetLap.carPosition}` : ''}.`
            : currRes === 4
            ? `${targetLabel} abandonou a corrida.`
            : currRes === 5
            ? `${targetLabel} foi desclassificado da corrida.`
            : currRes === 6
            ? `${targetLabel} ficou sem classificação.`
            : `${targetLabel} retirou-se da corrida.`;

        if (termCond) {
          emitted.push(
            recordAndDispatchWatchEvent({
              watch: w,
              condition: termCond,
              textPt: terminalText,
              nowMs,
              frameIdentifier,
              state,
              dispatcher,
              markCompletedIfOneShot: false,
              eventSubkind: 'terminal',
            })
          );
        }

        // Para monitorizações fixas num piloto que terminou/abandonou/foi desclassificado,
        // encerra condições que deixaram de ser aplicáveis (Secção 13).
        if (w.targetMode === 'fixed_driver') {
          w.status = 'completed';
          w.suspendReason = null;
          w.completedAtMs = nowMs;
          w.completedFrameIdentifier = frameIdentifier >>> 0;
          for (const c of w.conditions) {
            if (!c.completed) {
              c.completed = true;
              c.completedAtMs = nowMs;
              c.completedFrameIdentifier = frameIdentifier >>> 0;
            }
          }
          w.baseline = nextBaseline;
          recomputeActiveWatchCount();
          continue;
        }
      }

      // ----------------------------------------------------------------------
      // 2. ENTRADA E SAÍDA DAS BOXES (Secção 9.B & W08, W09, W10)
      // pitStatus real EA F1: 0 = pista, 1 = pit lane (pitting), 2 = na box (in pit area)
      // ----------------------------------------------------------------------
      const enteredPit =
        prev.pitStatus === 0 &&
        (targetLap.pitStatus === 1 || targetLap.pitStatus === 2);
      const exitedPit =
        (prev.pitStatus === 1 || prev.pitStatus === 2) &&
        targetLap.pitStatus === 0;

      if (enteredPit) {
        const pitInCond = w.conditions.find(
          (c) =>
            !c.completed &&
            !c.triggered &&
            (c.kind === 'pit_entry' ||
              c.kind === 'pit_activity' ||
              c.kind === 'general')
        );
        const allowPitEntryCooldown =
          !pitInCond?.lastTriggeredAtMs ||
          pitInCond.lastPitTransition === 'exit' ||
          nowMs - pitInCond.lastTriggeredAtMs >=
            OPPONENT_WATCH_LIMITS.eventCooldownMs;
        if (pitInCond && allowPitEntryCooldown) {
          pitInCond.lastPitTransition = 'entry';
          // W10: Nunca afirmar troca de pneus nem reparação sem dados que o comprovem!
          emitted.push(
            recordAndDispatchWatchEvent({
              watch: w,
              condition: pitInCond,
              textPt: `${targetLabel} acaba de entrar nas boxes.`,
              nowMs,
              frameIdentifier,
              state,
              dispatcher,
              eventSubkind: 'pit_entry',
            })
          );
        }
      } else if (exitedPit) {
        const pitOutCond = w.conditions.find(
          (c) =>
            !c.completed &&
            !c.triggered &&
            (c.kind === 'pit_exit' ||
              c.kind === 'pit_activity' ||
              c.kind === 'general')
        );
        const allowPitExitCooldown =
          !pitOutCond?.lastTriggeredAtMs ||
          pitOutCond.lastPitTransition === 'entry' ||
          nowMs - pitOutCond.lastTriggeredAtMs >=
            OPPONENT_WATCH_LIMITS.eventCooldownMs;
        if (pitOutCond && allowPitExitCooldown) {
          pitOutCond.lastPitTransition = 'exit';
          const posSuffix =
            targetLap.carPosition >= 1
              ? `, regressando à pista em P${targetLap.carPosition}`
              : '';
          emitted.push(
            recordAndDispatchWatchEvent({
              watch: w,
              condition: pitOutCond,
              textPt: `${targetLabel} saiu das boxes${posSuffix}.`,
              nowMs,
              frameIdentifier,
              state,
              dispatcher,
              eventSubkind: 'pit_exit',
            })
          );
        }
      }

      // Se a monitorização acabou de concluir por notificação única, atualiza baseline e segue
      if (w.status !== 'active') {
        w.baseline = nextBaseline;
        continue;
      }

      // ----------------------------------------------------------------------
      // 3. PENALIZAÇÕES VIA LAPDATA COM CONTABILIZAÇÃO DE AGREGADOS (P2-05, D04–D11, W11–W14)
      // Nunca trata null/255 como 0; reconcilia deltas agregados sem absorção infinita!
      // ----------------------------------------------------------------------
      const penCond = w.conditions.find(
        (c) =>
          !c.completed &&
          !c.triggered &&
          (c.kind === 'penalty_change' || c.kind === 'general')
      );
      if (penCond && targetLap.penaltiesAvailable && prev.penaltiesAvailable) {
        // 3A. Penalização de tempo (suporta delta individual ou agregado de várias penalizações)
        if (
          prev.penaltiesSec !== null &&
          targetLap.penaltiesSec !== null &&
          targetLap.penaltiesSec > prev.penaltiesSec
        ) {
          const deltaSec = targetLap.penaltiesSec - prev.penaltiesSec;
          const passKey = `time:${resolvedIdx}:${prev.penaltiesSec}->${targetLap.penaltiesSec}`;
          let unreconciledSec = lapPenaltyPassCache.get(passKey);
          const lapParticipantKey = resolveParticipantCorrelationKey(state, resolvedIdx);
          if (unreconciledSec === undefined) {
            unreconciledSec = reconcileCorrelatedOpponentPenalty({
              sessionUID: state.sessionUID,
              carIdx: resolvedIdx,
              participantKey: lapParticipantKey,
              kind: 'time',
              deltaValue: deltaSec,
              counterpartSource: 'PENA',
              frameIdentifier,
              nowMs,
            });
            if (unreconciledSec > 0) {
              recordOpponentPenaltyCorrelation({
                sessionUID: state.sessionUID,
                carIdx: resolvedIdx,
                participantKey: lapParticipantKey,
                kind: 'time',
                deltaValue: unreconciledSec,
                remainingToReconcile: unreconciledSec,
                source: 'LAP_DATA',
                frameIdentifier,
                recordedAtMs: nowMs,
              });
            }
            lapPenaltyPassCache.set(passKey, unreconciledSec);
          }
          if (unreconciledSec > 0) {
            emitted.push(
              recordAndDispatchWatchEvent({
                watch: w,
                condition: penCond,
                textPt: `${targetLabel} recebeu mais ${formatSecNaturalPt(unreconciledSec)} de penalização (total de ${formatSecNaturalPt(targetLap.penaltiesSec)}).`,
                nowMs,
                frameIdentifier,
                state,
                dispatcher,
                eventSubkind: 'penalty_time',
                allowVerifiedRepeat: true,
              })
            );
          }
        }

        // 3B. Drive-Through novo ou cumprido
        if (
          w.status === 'active' &&
          prev.unservedDriveThroughPens !== null &&
          targetLap.unservedDriveThroughPens !== null &&
          targetLap.unservedDriveThroughPens !== prev.unservedDriveThroughPens
        ) {
          const isNewDt =
            targetLap.unservedDriveThroughPens > prev.unservedDriveThroughPens;
          const dtKind: PenaltyCorrelationDedupEntry['kind'] = isNewDt
            ? 'drive_through'
            : 'served_dt';
          const dtDelta = Math.abs(
            targetLap.unservedDriveThroughPens - prev.unservedDriveThroughPens
          );
          const passKey = `${dtKind}:${resolvedIdx}:${prev.unservedDriveThroughPens}->${targetLap.unservedDriveThroughPens}`;
          let unreconciledDt = lapPenaltyPassCache.get(passKey);
          const dtParticipantKey = resolveParticipantCorrelationKey(state, resolvedIdx);
          if (unreconciledDt === undefined) {
            unreconciledDt = reconcileCorrelatedOpponentPenalty({
              sessionUID: state.sessionUID,
              carIdx: resolvedIdx,
              participantKey: dtParticipantKey,
              kind: dtKind,
              deltaValue: dtDelta,
              counterpartSource: 'PENA',
              frameIdentifier,
              nowMs,
            });
            if (unreconciledDt > 0) {
              recordOpponentPenaltyCorrelation({
                sessionUID: state.sessionUID,
                carIdx: resolvedIdx,
                participantKey: dtParticipantKey,
                kind: dtKind,
                deltaValue: unreconciledDt,
                remainingToReconcile: unreconciledDt,
                source: 'LAP_DATA',
                frameIdentifier,
                recordedAtMs: nowMs,
              });
            }
            lapPenaltyPassCache.set(passKey, unreconciledDt);
          }
          if (unreconciledDt > 0) {
            emitted.push(
              recordAndDispatchWatchEvent({
                watch: w,
                condition: penCond,
                textPt: isNewDt
                  ? `${targetLabel} recebeu um Drive-Through.`
                  : `${targetLabel} cumpriu o Drive-Through.`,
                nowMs,
                frameIdentifier,
                state,
                dispatcher,
                eventSubkind: isNewDt ? 'penalty_dt' : 'penalty_served',
                allowVerifiedRepeat: true,
              })
            );
          }
        }

        // 3C. Stop-and-Go novo ou cumprido
        if (
          w.status === 'active' &&
          prev.unservedStopGoPens !== null &&
          targetLap.unservedStopGoPens !== null &&
          targetLap.unservedStopGoPens !== prev.unservedStopGoPens
        ) {
          const isNewSg =
            targetLap.unservedStopGoPens > prev.unservedStopGoPens;
          const sgKind: PenaltyCorrelationDedupEntry['kind'] = isNewSg
            ? 'stop_go'
            : 'served_sg';
          const sgDelta = Math.abs(
            targetLap.unservedStopGoPens - prev.unservedStopGoPens
          );
          const passKey = `${sgKind}:${resolvedIdx}:${prev.unservedStopGoPens}->${targetLap.unservedStopGoPens}`;
          let unreconciledSg = lapPenaltyPassCache.get(passKey);
          const sgParticipantKey = resolveParticipantCorrelationKey(state, resolvedIdx);
          if (unreconciledSg === undefined) {
            unreconciledSg = reconcileCorrelatedOpponentPenalty({
              sessionUID: state.sessionUID,
              carIdx: resolvedIdx,
              participantKey: sgParticipantKey,
              kind: sgKind,
              deltaValue: sgDelta,
              counterpartSource: 'PENA',
              frameIdentifier,
              nowMs,
            });
            if (unreconciledSg > 0) {
              recordOpponentPenaltyCorrelation({
                sessionUID: state.sessionUID,
                carIdx: resolvedIdx,
                participantKey: sgParticipantKey,
                kind: sgKind,
                deltaValue: unreconciledSg,
                remainingToReconcile: unreconciledSg,
                source: 'LAP_DATA',
                frameIdentifier,
                recordedAtMs: nowMs,
              });
            }
            lapPenaltyPassCache.set(passKey, unreconciledSg);
          }
          if (unreconciledSg > 0) {
            emitted.push(
              recordAndDispatchWatchEvent({
                watch: w,
                condition: penCond,
                textPt: isNewSg
                  ? `${targetLabel} recebeu um Stop-and-Go.`
                  : `${targetLabel} cumpriu o Stop-and-Go.`,
                nowMs,
                frameIdentifier,
                state,
                dispatcher,
                eventSubkind: isNewSg ? 'penalty_sg' : 'penalty_served',
                allowVerifiedRepeat: true,
              })
            );
          }
        }
      }

      if (w.status !== 'active') {
        w.baseline = nextBaseline;
        continue;
      }

      // ----------------------------------------------------------------------
      // 4. PROXIMIDADE TEMPORAL COM HISTERESE INDEPENDENTE POR LIMIAR (P2-03, C11–C14, W15–W22)
      // ----------------------------------------------------------------------
      const proxConds = w.conditions
        .filter(
          (c) =>
            !c.completed &&
            !c.triggered &&
            c.kind === 'proximity_below' &&
            typeof c.thresholdSec === 'number'
        )
        .sort((a, b) => (a.thresholdSec ?? 0) - (b.thresholdSec ?? 0));

      if (
        proxConds.length > 0 &&
        gapInfo.comparable &&
        gapInfo.gapSec !== null
      ) {
        const triggeredNow: OpponentWatchConditionState[] = [];
        for (const proxCond of proxConds) {
          const threshold = proxCond.thresholdSec as number;
          const rearmThreshold =
            threshold +
            Math.max(
              OPPONENT_WATCH_LIMITS.proximityHysteresisMinSec,
              threshold * 0.25
            );

          if (proxCond.proximityTriggeredLocked) {
            // Rearma independentemente por cada limiar quando o gap afasta acima da sua banda de histerese (W19, W22, C14)
            if (gapInfo.gapSec >= rearmThreshold) {
              proxCond.proximityTriggeredLocked = false;
            }
          } else if (gapInfo.gapSec <= threshold) {
            const cooldownOk =
              !proxCond.lastTriggeredAtMs ||
              nowMs - proxCond.lastTriggeredAtMs >=
                OPPONENT_WATCH_LIMITS.eventCooldownMs;
            if (cooldownOk) {
              triggeredNow.push(proxCond);
            }
          }
        }

        if (triggeredNow.length > 0) {
          const sideText =
            gapInfo.side === 'ahead'
              ? 'à nossa frente'
              : gapInfo.side === 'behind'
              ? 'atrás de nós'
              : 'de nós';
          // Puramente factual — nunca acrescenta "Ataca agora", "Usa ERS" ou "Defende agressivamente"!
          const primaryCond = triggeredNow[0];
          const textPt =
            triggeredNow.length === 1
              ? `${targetLabel} está agora a ${formatGapPt(gapInfo.gapSec)} segundos ${sideText}.`
              : `${targetLabel} está agora a ${formatGapPt(gapInfo.gapSec)} segundos ${sideText} (abaixo dos limites de ${triggeredNow.map((c) => formatSecNaturalPt(c.thresholdSec as number)).join(' e ')}).`;

          for (const c of triggeredNow) {
            c.proximityTriggeredLocked = true;
          }
          // Se múltiplos limites forem cumpridos no mesmo pacote, emite UMA só mensagem consolidada
          // e marca os restantes como disparados neste pacote para evitar spam redundante
          for (let i = 1; i < triggeredNow.length; i++) {
            const extra = triggeredNow[i];
            extra.lastTriggeredAtMs = nowMs;
            if (!extra.continuous) {
              extra.completed = true;
              extra.completedAtMs = nowMs;
              extra.completedFrameIdentifier = frameIdentifier >>> 0;
            }
          }
          emitted.push(
            recordAndDispatchWatchEvent({
              watch: w,
              condition: primaryCond,
              textPt,
              nowMs,
              frameIdentifier,
              state,
              dispatcher,
              eventSubkind: 'proximity',
            })
          );
        }
      }

      if (w.status !== 'active') {
        w.baseline = nextBaseline;
        continue;
      }

      // ----------------------------------------------------------------------
      // 5. MUDANÇA DE POSIÇÃO ESTRATEGICAMENTE RELEVANTE (Secção 9.A & W23)
      // Nunca classifica automaticamente como ultrapassagem em pista; distingue boxes.
      // ----------------------------------------------------------------------
      const posCond = w.conditions.find(
        (c) =>
          !c.completed &&
          !c.triggered &&
          (c.kind === 'position_change' || c.kind === 'general')
      );
      if (
        posCond &&
        prev.carPosition !== null &&
        targetLap.carPosition >= 1 &&
        targetLap.carPosition !== prev.carPosition &&
        !enteredPit &&
        !exitedPit
      ) {
        const delta = Math.abs(targetLap.carPosition - prev.carPosition);
        const playerPos =
          playerLap && playerLap.carPosition >= 1 ? playerLap.carPosition : null;
        const crossedPlayer =
          playerPos !== null &&
          ((prev.carPosition > playerPos && targetLap.carPosition < playerPos) ||
            (prev.carPosition < playerPos && targetLap.carPosition > playerPos));
        const becameAdjacentToPlayer =
          playerPos !== null &&
          Math.abs(targetLap.carPosition - playerPos) === 1 &&
          Math.abs(prev.carPosition - playerPos) > 1;
        const enteredOrLeftLeaderOrPodium =
          (prev.carPosition > 1 && targetLap.carPosition === 1) ||
          (prev.carPosition === 1 && targetLap.carPosition > 1) ||
          (prev.carPosition > 3 && targetLap.carPosition <= 3) ||
          (prev.carPosition <= 3 && targetLap.carPosition > 3);

        const isExplicitPosWatch = posCond.kind === 'position_change';
        const isStrategicallyRelevant =
          isExplicitPosWatch ||
          crossedPlayer ||
          becameAdjacentToPlayer ||
          enteredOrLeftLeaderOrPodium ||
          delta >= OPPONENT_WATCH_LIMITS.generalSignificantPositionDelta;

        const cooldownOk =
          !posCond.lastTriggeredAtMs ||
          nowMs - posCond.lastTriggeredAtMs >=
            OPPONENT_WATCH_LIMITS.eventCooldownMs;

        if (isStrategicallyRelevant && cooldownOk) {
          const directionVerb =
            targetLap.carPosition < prev.carPosition ? 'subiu' : 'caiu';
          const pitContext =
            targetLap.pitStatus === 1 || targetLap.pitStatus === 2
              ? ' durante passagem pelas boxes'
              : '';
          const playerRelationNote =
            playerPos !== null && targetLap.carPosition === playerPos - 1
              ? ' e ficou imediatamente à nossa frente'
              : playerPos !== null && targetLap.carPosition === playerPos + 1
              ? ' e ficou imediatamente atrás de nós'
              : '';
          emitted.push(
            recordAndDispatchWatchEvent({
              watch: w,
              condition: posCond,
              textPt: `${targetLabel} ${directionVerb} de P${prev.carPosition} para P${targetLap.carPosition}${pitContext}${playerRelationNote}.`,
              nowMs,
              frameIdentifier,
              state,
              dispatcher,
              eventSubkind: 'position',
            })
          );
        }
      }

      // Atualiza baseline com os dados mais recentes válidos
      w.baseline = nextBaseline;
    }
  }

  return emitted;
}

// ============================================================================
// PARSING DETERMINÍSTICO DE PEDIDOS PT-PT DE MONITORIZAÇÃO (Secções 7, 8, 11, 17)
// ============================================================================

function parseAllProximityThresholdsSecPt(normMsg: string): number[] {
  // Extrai TODOS os limiares explícitos de proximidade em segundos/décimos preservando a ordem da frase,
  // evitando sobreposição (ex.: "a 1 segundo e meio" -> apenas 1.5), reconhecendo construções naturais de
  // redução de distância temporal ("baixar de", "descer de", "descer abaixo de", "cair para menos de",
  // "ficar abaixo de", etc.) e ignorando números não ligados a gap (voltas, posições, penalizações, timers).
  const hits: Array<{ start: number; end: number; value: number }> = [];
  const overlapsExisting = (start: number, end: number): boolean =>
    hits.some((h) => start < h.end && end > h.start);

  const isDisallowedProximityContext = (
    start: number,
    end: number,
    matchedText: string
  ): boolean => {
    const leftCtx = normMsg.slice(Math.max(0, start - 32), start);
    const rightCtx = normMsg.slice(end, Math.min(normMsg.length, end + 28));
    if (/^\s+de\s+(?:penaliza|penalidade|sancao|stop|box|boxes|paragem)\b/.test(rightCtx)) {
      return true;
    }
    if (
      /\b(?:penaliza(?:cao|coes)?|penalidade(?:s)?|sancao|sancoes|stop[\s-]*(?:and[\s-]*)?go|drive[\s-]*through|temporizador|timer|alarme|despertador|daqui|aumentar|aumente|subir|suba|afastar(?:-?se)?|afaste(?:-?se)?)\s*(?:de\s+)?$/.test(
        leftCtx
      )
    ) {
      return true;
    }
    // Se a captura usou apenas preposição fraca ("a" ou "para") sem verbo de redução nem desigualdade explícita,
    // rejeita quando o contexto imediatamente anterior remete para boxes/paragem/penalização/volta.
    const isWeakPrepOnly = /^(?:para|a)\s+/.test(matchedText) && !/^a\s+menos\s+de\b/.test(matchedText);
    if (
      isWeakPrepOnly &&
      /\b(?:box|boxes|pit|parar|paragem|volta|voltas|p\d{1,2}|posicao|penaliza\w*|sancao)\s*$/.test(
        leftCtx
      )
    ) {
      return true;
    }
    return false;
  };

  const wordMap: Record<string, number> = {
    um: 1,
    uma: 1,
    dois: 2,
    duas: 2,
    tres: 3,
    quatro: 4,
    cinco: 5,
    seis: 6,
    sete: 7,
    oito: 8,
    nove: 9,
    dez: 10,
  };

  // Introdutores semânticos de redução de distância temporal e limiares inferiores
  const reductionVerbIntro =
    '(?:(?:baixar|baixe|descer|desca|cair|caia|reduzir|reduza)\\s+(?:para\\s+(?:menos\\s+de|abaixo\\s+de)|abaixo\\s+de|a\\s+menos\\s+de|menos\\s+de|para|de|a))';
  const directProxIntro =
    '(?:a\\s+menos\\s+de|menos\\s+de|abaixo\\s+de|inferior\\s+a|dentro\\s+de|para|a)';
  const proxIntro = `(?:${reductionVerbIntro}|${directProxIntro})`;

  // 1. Expressões compostas específicas primeiro para impedir captura parcial ("um segundo e meio" / "meio segundo")
  const halfAfterOneRe = new RegExp(
    `\\b(?:${proxIntro}\\s+)?(?:um|1)\\s+segundo\\s+e\\s+meio\\b`,
    'g'
  );
  for (const m of normMsg.matchAll(halfAfterOneRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (
      !overlapsExisting(start, end) &&
      !isDisallowedProximityContext(start, end, m[0])
    ) {
      hits.push({ start, end, value: 1.5 });
    }
  }

  const halfSecRe = new RegExp(
    `\\b(?:${proxIntro}\\s+)?meio\\s+segundo\\b`,
    'g'
  );
  for (const m of normMsg.matchAll(halfSecRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (
      !overlapsExisting(start, end) &&
      !isDisallowedProximityContext(start, end, m[0])
    ) {
      hits.push({ start, end, value: 0.5 });
    }
  }

  // 2. Valores numéricos explícitos em segundos com preposição ou verbo de redução de proximidade
  const numSecRe = new RegExp(
    `\\b${proxIntro}\\s+(\\d+(?:[.,]\\d+)?)\\s*(?:segundos?|seg\\b|s\\b)`,
    'g'
  );
  for (const m of normMsg.matchAll(numSecRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsExisting(start, end)) continue;
    if (isDisallowedProximityContext(start, end, m[0])) continue;
    const val = Number(m[1].replace(',', '.'));
    if (Number.isFinite(val) && val > 0 && val <= 60) {
      hits.push({ start, end, value: val });
    }
  }

  // 3. Décimos explícitos ("oito décimos", "baixar de oito décimos", "5 décimos")
  const decimosRe = new RegExp(
    `\\b(?:${proxIntro}\\s+)?(um|dois|tres|quatro|cinco|seis|sete|oito|nove|\\d+)\\s+decimos?\\b`,
    'g'
  );
  for (const m of normMsg.matchAll(decimosRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsExisting(start, end)) continue;
    if (isDisallowedProximityContext(start, end, m[0])) continue;
    const raw = m[1];
    const d = wordMap[raw] ?? Number(raw);
    if (Number.isFinite(d) && d >= 1 && d <= 9) {
      hits.push({ start, end, value: Number((d / 10).toFixed(1)) });
    }
  }

  // 4. Segundos por extenso com preposição ou verbo de redução de proximidade
  const wordSecRe = new RegExp(
    `\\b${proxIntro}\\s+(um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\\s+segundos?\\b`,
    'g'
  );
  for (const m of normMsg.matchAll(wordSecRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlapsExisting(start, end)) continue;
    if (isDisallowedProximityContext(start, end, m[0])) continue;
    const val = wordMap[m[1]];
    if (typeof val === 'number') {
      hits.push({ start, end, value: val });
    }
  }

  hits.sort((a, b) => a.start - b.start);

  // Deduplica limiares equivalentes (±0.05s) preservando ordem natural
  const result: number[] = [];
  for (const h of hits) {
    if (!result.some((existing) => Math.abs(existing - h.value) <= 0.05)) {
      result.push(h.value);
    }
  }
  return result;
}

function parseProximityThresholdSecPt(normMsg: string): number | null {
  const all = parseAllProximityThresholdsSecPt(normMsg);
  return all.length > 0 ? all[0] : null;
}

function parseExplicitPositionTargetPt(normMsg: string): number | null {
  const pMatch = normMsg.match(/\bp(\d{1,2})\b/);
  if (pMatch) {
    const n = Number(pMatch[1]);
    if (n >= 1 && n <= 22) return n;
  }
  if (/\b(?:o\s+)?lider\b|\bprimeiro(?:\s+classificado|\s+lugar)?\b/.test(normMsg)) {
    return 1;
  }
  if (/\bsegundo(?:\s+classificado|\s+lugar)\b|\b(?:ao|o)\s+segundo\b/.test(normMsg)) {
    return 2;
  }
  if (/\bterceiro(?:\s+classificado|\s+lugar)\b|\b(?:ao|o)\s+terceiro\b/.test(normMsg)) {
    return 3;
  }
  if (/\bquarto(?:\s+classificado|\s+lugar)\b/.test(normMsg)) {
    return 4;
  }
  if (/\bquinto(?:\s+classificado|\s+lugar)\b/.test(normMsg)) {
    return 5;
  }
  return null;
}

interface ResolvedDriverMatchResult {
  matches: F1ParticipantRecord[];
  matchedPlayer: boolean;
  /** Token nominal extraído caso o utilizador tenha mencionado um piloto que não existe na grelha. */
  unmatchedCandidateName: string | null;
  ambiguousMatches?: F1ParticipantRecord[];
}

const F1_DRIVER_FUZZY_STOPWORDS = new Set([
  'avisa',
  'avisar',
  'avises',
  'aviso',
  'avisos',
  'notifica',
  'notificar',
  'notifiques',
  'alerta',
  'alertar',
  'alertes',
  'alertas',
  'dizer',
  'digas',
  'informa',
  'informar',
  'informes',
  'chama',
  'chamar',
  'chames',
  'consegues',
  'consegue',
  'conseguimos',
  'podes',
  'pode',
  'podemos',
  'quero',
  'queres',
  'quando',
  'assim',
  'logo',
  'sempre',
  'caso',
  'fica',
  'ficar',
  'atento',
  'olho',
  'acompanha',
  'acompanhar',
  'acompanhamento',
  'acompanhamentos',
  'monitoriza',
  'monitorizar',
  'monitorizacao',
  'monitorizacoes',
  'vigia',
  'vigiar',
  'mantem',
  'cancela',
  'cancelar',
  'remove',
  'remover',
  'retira',
  'retirar',
  'apaga',
  'apagar',
  'elimina',
  'eliminar',
  'tira',
  'tirar',
  'desativa',
  'desativar',
  'para',
  'parar',
  'deixa',
  'deixar',
  'entrar',
  'entrarem',
  'entrada',
  'entradas',
  'sair',
  'sairem',
  'saida',
  'saidas',
  'boxes',
  'stop',
  'penalizacao',
  'penalizacoes',
  'penalidade',
  'penalidades',
  'sancao',
  'sancoes',
  'drive',
  'through',
  'piloto',
  'pilotos',
  'carro',
  'carros',
  'adversario',
  'adversarios',
  'lider',
  'primeiro',
  'segundo',
  'terceiro',
  'quarto',
  'quinto',
  'ultimo',
  'frente',
  'tras',
  'atras',
  'distancia',
  'diferenca',
  'intervalo',
  'tempo',
  'segundos',
  'decimos',
  'decimo',
  'meio',
  'menos',
  'abaixo',
  'acima',
  'perto',
  'proximo',
  'proximidade',
  'volta',
  'voltas',
  'corrida',
  'pista',
  'sessao',
  'pneu',
  'pneus',
  'motor',
  'caixa',
  'danos',
  'dano',
  'furo',
  'atacar',
  'ataca',
  'defender',
  'defende',
  'ultrapassar',
  'passar',
  'sobre',
  'esta',
  'estao',
  'estiver',
  'estiverem',
  'tiver',
  'tiverem',
  'receber',
  'receberem',
  'levar',
  'levarem',
  'sofrer',
  'sofrerem',
  'cumprir',
  'cumprirem',
  'houver',
  'jarvis',
  'junior',
  'chefe',
  'senhor',
  'pelo',
  'pela',
  'nesta',
  'neste',
  'essa',
  'esse',
  'isso',
  'tudo',
  'todos',
  'todas',
  'mais',
  'muito',
  'agora',
  'hoje',
  'aqui',
  'onde',
  'quem',
  'qual',
  'quais',
  'como',
  'quanto',
  'algum',
  'alguma',
  'nenhum',
  'nenhuma',
  'virtual',
  'posicao',
  'lugar',
  'podio',
  'vitoria',
  'ganhar',
  'vencer',
  'tarefa',
  'tarefas',
  'alarme',
  'alarmes',
  'temporizador',
  'timer',
  'lembrete',
  'minutos',
  'horas',
]);

function stripSilentLeadingH(token: string): string {
  return token.length >= 5 && token.startsWith('h') ? token.slice(1) : token;
}

function toF1DriverPhoneticSkeleton(rawToken: string): string {
  const clean = normalizeLookupToken(rawToken).replace(/[^a-z]/g, '');
  if (!clean) return '';
  let s = stripSilentLeadingH(clean);
  s = s
    .replace(/dj|dg/g, 'j')
    .replace(/g(?=[ei])/g, 'j')
    .replace(/qu(?=[ei])/g, 'c')
    .replace(/ck|k/g, 'c')
    .replace(/ph/g, 'f')
    .replace(/y/g, 'i')
    .replace(/w/g, 'v')
    .replace(/m(?=[bp])/g, 'n')
    .replace(/([a-z])\1+/g, '$1');
  return s;
}

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

export interface F1ConservativeDriverCandidate<T> {
  id: number;
  name: string;
  abbreviation?: string | null;
  isPlayer?: boolean;
  ref: T;
}

/**
 * Resolução conservadora de nomes de pilotos F1 estritamente contra os participantes reais da sessão ativa.
 * Ordem de prioridade:
 * 1. Correspondência exata (nome completo, apelido/token >= 3 letras, ou abreviatura segura de 3 letras)
 * 2. União conservadora de bigrama adjacente partido pelo ASR (ex.: "Pia Astri" -> "Piastri")
 * 3. Correspondência fonética/ortográfica conservadora (ex.: "Adjer"/"Adger" -> "Hadjar", "Ulkenberg" -> "Hülkenberg")
 * Nunca inventa pilotos fora da sessão e sinaliza ambiguidade quando mais de um piloto real empata.
 */
export function resolveF1DriverCandidatesConservatively<T>(
  normMsg: string,
  candidates: Array<F1ConservativeDriverCandidate<T>>
): {
  matches: T[];
  ambiguousMatches: T[];
  matchedPlayer: boolean;
  matchTier: 'exact' | 'bigram' | 'phonetic' | 'none';
} {
  const cleanQuery = normalizeLookupToken(normMsg);
  const padded = ` ${cleanQuery} `;
  const exactMatches: F1ConservativeDriverCandidate<T>[] = [];
  const seenExact = new Set<number>();
  let matchedPlayer = false;

  // Tier 1: Correspondência exata (preserva 100% o comportamento aprovado)
  for (const cand of candidates) {
    const normFull = normalizeLookupToken(cand.name);
    if (!normFull) continue;
    const tokens = normFull.split(' ').filter((t) => t.length >= 3);
    const abbr = normalizeLookupToken(cand.abbreviation || '');

    const fullHit = normFull.length >= 3 && padded.includes(` ${normFull} `);
    const tokenHit = tokens.some((tok) => padded.includes(` ${tok} `));
    const abbrHit =
      abbr.length === 3 &&
      !/^(?:box|ers|drs|lap|gas|pit|car|top|fim|nao|sim|por|com|que|dos|das|nos|mas|ver|vai|ate|sem|sob)$/.test(
        abbr
      ) &&
      padded.includes(` ${abbr} `);

    if (fullHit || tokenHit || abbrHit) {
      if (cand.isPlayer) {
        matchedPlayer = true;
        continue;
      }
      if (!seenExact.has(cand.id)) {
        seenExact.add(cand.id);
        exactMatches.push(cand);
      }
    }
  }

  if (exactMatches.length > 0) {
    if (exactMatches.length > 1) {
      const exactFull = exactMatches.filter((c) => {
        const nf = normalizeLookupToken(c.name);
        return nf.length >= 3 && padded.includes(` ${nf} `);
      });
      if (exactFull.length === 1) {
        return {
          matches: [exactFull[0].ref],
          ambiguousMatches: [],
          matchedPlayer,
          matchTier: 'exact',
        };
      }
    }
    return {
      matches: exactMatches.map((c) => c.ref),
      ambiguousMatches: [],
      matchedPlayer,
      matchTier: 'exact',
    };
  }

  // Preparar tokens de consulta para Tier 2 (bigrama partido) e Tier 3 (fonético)
  const rawWords = cleanQuery.split(' ').filter(Boolean);
  const nonPlayerCandidates = candidates
    .filter((c) => !c.isPlayer && normalizeLookupToken(c.name).length >= 3)
    .map((c) => {
      const normFull = normalizeLookupToken(c.name);
      const parts = normFull.split(' ').filter((p) => p.length >= 3);
      const surname = parts.length > 0 ? parts[parts.length - 1] : normFull;
      const surnameNoH = stripSilentLeadingH(surname);
      const surnameCollapsed = surname.replace(/([a-z])\1+/g, '$1');
      const surnameNoHCollapsed = surnameNoH.replace(/([a-z])\1+/g, '$1');
      const surnameSkel = toF1DriverPhoneticSkeleton(surname);
      const firstName = parts.length >= 2 && parts[0].length >= 5 ? parts[0] : '';
      const firstNameSkel = firstName ? toF1DriverPhoneticSkeleton(firstName) : '';
      return {
        cand: c,
        normFullNoSpace: normFull.replace(/\s+/g, ''),
        surname,
        surnameNoH,
        surnameCollapsed,
        surnameNoHCollapsed,
        surnameSkel,
        firstName,
        firstNameSkel,
      };
    });

  if (nonPlayerCandidates.length === 0) {
    return {
      matches: [],
      ambiguousMatches: [],
      matchedPlayer,
      matchTier: 'none',
    };
  }

  // Tier 2: União de bigrama adjacente partido pelo ASR (ex.: "Pia Astri" -> "Piastri")
  const bigramMatched = new Map<number, F1ConservativeDriverCandidate<T>>();
  for (let i = 0; i < rawWords.length - 1; i++) {
    const w1 = rawWords[i];
    const w2 = rawWords[i + 1];
    if (!/^[a-z]{2,}$/.test(w1) || !/^[a-z]{2,}$/.test(w2)) continue;
    if (F1_DRIVER_FUZZY_STOPWORDS.has(w1) && F1_DRIVER_FUZZY_STOPWORDS.has(w2)) {
      continue;
    }
    const joined = `${w1}${w2}`;
    if (joined.length < 5) continue;
    const joinedCollapsed = joined.replace(/([a-z])\1+/g, '$1');
    const joinedNoH = stripSilentLeadingH(joined);
    const joinedNoHCollapsed = joinedNoH.replace(/([a-z])\1+/g, '$1');

    for (const item of nonPlayerCandidates) {
      if (
        joined === item.surname ||
        joinedCollapsed === item.surnameCollapsed ||
        joinedNoH === item.surnameNoH ||
        joinedNoHCollapsed === item.surnameNoHCollapsed ||
        joined === item.normFullNoSpace ||
        joinedCollapsed === item.normFullNoSpace.replace(/([a-z])\1+/g, '$1')
      ) {
        bigramMatched.set(item.cand.id, item.cand);
      }
    }
  }

  if (bigramMatched.size > 0) {
    const list = Array.from(bigramMatched.values()).map((c) => c.ref);
    return {
      matches: list,
      ambiguousMatches: list.length > 1 ? list : [],
      matchedPlayer,
      matchTier: 'bigram',
    };
  }

  // Tier 3: Correspondência fonética/ortográfica conservadora contra participantes reais da sessão
  const candidateTokens: string[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    if (
      w.length >= 4 &&
      /^[a-z]+$/.test(w) &&
      !F1_DRIVER_FUZZY_STOPWORDS.has(w) &&
      !/^p\d{1,2}$/.test(w)
    ) {
      candidateTokens.push(w);
    }
    if (i < rawWords.length - 1) {
      const w2 = rawWords[i + 1];
      if (
        /^[a-z]{2,}$/.test(w) &&
        /^[a-z]{2,}$/.test(w2) &&
        !F1_DRIVER_FUZZY_STOPWORDS.has(w) &&
        !F1_DRIVER_FUZZY_STOPWORDS.has(w2)
      ) {
        const joined = `${w}${w2}`;
        if (joined.length >= 5) {
          candidateTokens.push(joined);
        }
      }
    }
  }

  const phoneticWinners = new Map<number, F1ConservativeDriverCandidate<T>>();
  const phoneticAmbiguous = new Map<number, F1ConservativeDriverCandidate<T>>();

  for (const qTok of candidateTokens) {
    const qSkel = toF1DriverPhoneticSkeleton(qTok);
    if (qSkel.length < 4) continue;

    const scored: Array<{
      cand: F1ConservativeDriverCandidate<T>;
      dist: number;
    }> = [];

    for (const item of nonPlayerCandidates) {
      const targets = [item.surnameSkel];
      if (item.firstNameSkel && item.firstNameSkel.length >= 5) {
        targets.push(item.firstNameSkel);
      }
      let bestCandDist = Infinity;
      for (const cSkel of targets) {
        if (cSkel.length < 4) continue;
        // Âncora inicial obrigatória (após remoção do 'h' mudo inicial)
        if (qSkel[0] !== cSkel[0]) continue;
        const maxLen = Math.max(qSkel.length, cSkel.length);
        const maxAllowedDist = maxLen >= 8 ? 2 : 1;
        if (Math.abs(qSkel.length - cSkel.length) > maxAllowedDist) continue;
        const dist = boundedLevenshtein(qSkel, cSkel, maxAllowedDist);
        if (dist <= maxAllowedDist && dist / maxLen <= 0.28) {
          if (dist < bestCandDist) bestCandDist = dist;
        }
      }
      if (Number.isFinite(bestCandDist)) {
        scored.push({ cand: item.cand, dist: bestCandDist });
      }
    }

    if (scored.length === 0) continue;
    scored.sort((a, b) => a.dist - b.dist);
    const bestDist = scored[0].dist;
    const tied = scored.filter((s) => s.dist === bestDist);
    // Se empatarem vários pilotos reais com a mesma distância (ou múltiplos com dist <= 1 quando bestDist === 1),
    // nunca adivinha arbitrariamente — marca como ambíguo.
    if (tied.length > 1) {
      for (const t of tied) {
        phoneticAmbiguous.set(t.cand.id, t.cand);
      }
      continue;
    }
    phoneticWinners.set(tied[0].cand.id, tied[0].cand);
  }

  if (phoneticAmbiguous.size > 0 && phoneticWinners.size === 0) {
    const ambList = Array.from(phoneticAmbiguous.values()).map((c) => c.ref);
    return {
      matches: ambList,
      ambiguousMatches: ambList,
      matchedPlayer,
      matchTier: 'phonetic',
    };
  }

  if (phoneticWinners.size > 0) {
    const winList = Array.from(phoneticWinners.values()).map((c) => c.ref);
    return {
      matches: winList,
      ambiguousMatches: [],
      matchedPlayer,
      matchTier: 'phonetic',
    };
  }

  return {
    matches: [],
    ambiguousMatches: [],
    matchedPlayer,
    matchTier: 'none',
  };
}

function resolveParticipantsMentionedInWatchQuery(
  normMsg: string,
  state: F1LiveTelemetryState
): ResolvedDriverMatchResult {
  const candidates: Array<F1ConservativeDriverCandidate<F1ParticipantRecord>> =
    [];

  for (const key of Object.keys(state.carParticipantsByIndex)) {
    const idx = Number(key);
    const part = state.carParticipantsByIndex[idx];
    if (
      !part ||
      part.sessionUID !== state.sessionUID ||
      !isUsableParticipantName(part.name, part)
    ) {
      continue;
    }
    candidates.push({
      id: idx,
      name: part.name,
      abbreviation: part.abbreviation,
      isPlayer: idx === state.playerCarIndex,
      ref: part,
    });
  }

  const resolved = resolveF1DriverCandidatesConservatively(normMsg, candidates);
  const matches = resolved.matches;
  const matchedPlayer = resolved.matchedPlayer;

  let unmatchedCandidateName: string | null = null;
  if (matches.length === 0) {
    // Tenta extrair um possível nome próprio mencionado após verbos de acompanhamento, notificação ou cancelamento
    const afterVerb = normMsg.match(
      /(?:(?:atento\s+a[os]?|acompanha(?:r)?\s+(?:o|a)|monitoriza(?:r)?\s+(?:o|a)|vigia(?:r)?\s+(?:o|a)|mantem\s+(?:o|a)|olho\s+n[oa]|(?:avisa(?:r)?(?:-?me)?|avises|notifica(?:r)?(?:-?me)?|notifiques|alerta(?:r)?(?:-?me)?|alertes|diz(?:er)?(?:-?me)?|digas|informa(?:r)?(?:-?me)?|informes)\s+(?:quando|sempre\s+que|assim\s+que|logo\s+que|se|caso)\s+(?:o|a)|sobre\s+(?:o|a))\s+|(?:monitorizacao|acompanhamento|aviso|alerta)\s+(?:sobre|do|da|dos|das|de|ao|a|no|na|para)\s+(?:o\s+|a\s+)?)([a-z]{3,20})(?:\s+([a-z]{3,20}))?/
    );
    if (afterVerb) {
      const candidate = afterVerb[1];
      const stopWords = new Set([
        'piloto',
        'carro',
        'adversario',
        'lider',
        'primeiro',
        'segundo',
        'terceiro',
        'quarto',
        'quinto',
        'tempo',
        'chuva',
        'pista',
        'corrida',
        'box',
        'boxes',
        'pneu',
        'pneus',
        'ritmo',
        'safety',
        'vsc',
        'bandeira',
        'todos',
        'todas',
        'meu',
        'nosso',
        'estiver',
        'entrar',
        'sair',
        'receber',
        'comecar',
        'houver',
        'tiver',
      ]);
      if (!stopWords.has(candidate) && !/^p\d{1,2}$/.test(candidate)) {
        unmatchedCandidateName = candidate;
      }
    }
  }

  return {
    matches,
    matchedPlayer,
    unmatchedCandidateName,
    ambiguousMatches: resolved.ambiguousMatches,
  };
}

/** Deteta consultas sobre as capacidades suportadas de monitorização de adversários (P2-01). */
export function isOpponentWatchCapabilitiesRequest(
  userMessage: string
): boolean {
  const norm = normalizeText(userMessage);
  if (
    /\b(monitorizacoes\s+(?:ativas|pendentes)|estas\s+a\s+(?:monitorizar|acompanhar|vigiar)|tenho\s+ativas?|minhas\s+monitorizacoes|avisos\s+(?:estao|tens)\s+ativos)\b/.test(
      norm
    )
  ) {
    return false;
  }
  return /\b((?:quais\s+(?:sao\s+)?(?:as\s+monitorizacoes|os\s+tipos?\s+de\s+monitoriza(?:cao|coes))|que\s+(?:tipos?\s+de\s+)?monitoriza(?:cao|coes))\s+(?:que\s+)?(?:(?:tu\s+)?(?:consegues|podes)\s+(?:fazer|criar|ativar|acompanhar)|suportas?|suportadas|disponiveis|possiveis)|que\s+monitorizacoes\s+suportas?|(?:o\s+que|que\s+(?:acontecimentos|eventos|situacoes|coisas))\s+(?:(?:d[eo]s?\s+)?(?:adversarios?|pilotos?|corrida)\s+)?(?:(?:e\s+que\s+)?(?:tu\s+)?(?:me\s+)?(?:consegues|podes)\s+(?:monitorizar|acompanhar|vigiar|avisar))|sobre\s+(?:o\s+que|que\s+(?:situacoes|acontecimentos|eventos|coisas))\s+(?:(?:d[eo]s?\s+)?(?:adversarios?|pilotos?|corrida)\s+)?(?:(?:tu\s+)?(?:me\s+)?(?:podes|consegues)\s+(?:avisar|notificar|alertar|monitorizar|acompanhar)))\b/.test(
    norm
  );
}

/** Deteta pedidos de listagem de monitorizações ativas (W25). */
export function isOpponentWatchListRequest(userMessage: string): boolean {
  if (isOpponentWatchCapabilitiesRequest(userMessage)) {
    return false;
  }
  const norm = normalizeText(userMessage);
  return /\b((?:quem|o\s+que)\s+(?:e\s+que\s+)?estas\s+a\s+(?:monitorizar|acompanhar|vigiar)|que\s+(?:pilotos?|carros?|adversarios?)\s+(?:e\s+que\s+)?estas\s+a\s+(?:monitorizar|acompanhar|vigiar)|(?:que|quais)\s+monitorizacoes\s+(?:tens|tenho|temos|estao)\s+ativas?|quais\s+(?:sao\s+)?(?:as\s+(?:minhas\s+|nossas\s+)?monitorizacoes(?:\s+ativas|\s+pendentes)?|os\s+pilotos?\s+(?:que\s+)?estas\s+a\s+(?:monitorizar|acompanhar)|os\s+avisos\s+(?:de\s+corrida\s+|f1\s+)?ativos)|que\s+avisos\s+(?:estao|tens|tenho)\s+ativos|lista\s+(?:as\s+)?monitorizacoes(?:\s+ativas)?|estado\s+das\s+monitorizacoes|monitorizacoes\s+(?:ativas|pendentes))\b/.test(
    norm
  );
}

/** Deteta pedidos explícitos de cancelamento de monitorizações F1 (W26, W27) sem sequestrar alarmes/timers/tarefas. */
export function isOpponentWatchCancelRequest(
  userMessage: string,
  state?: F1LiveTelemetryState
): { isCancel: boolean; cancelAll: boolean } {
  const norm = normalizeText(userMessage);

  // Nunca sequestrar cancelamento de alarmes, temporizadores, lembretes, tarefas ou comandos Windows
  if (
    /\b(alarme|despertador|temporizador|timer|cronometro|lembrete|tarefa|tarefas|musica|youtube|chrome|windows|nota|memoria|confirmacao)\b/.test(
      norm
    )
  ) {
    return { isCancel: false, cancelAll: false };
  }

  const cancelAllPattern =
    /\b((?:para|deixa)\s+de\s+(?:monitorizar|acompanhar|vigiar)\s+todos(?:\s+os\s+(?:pilotos?|carros?|adversarios?))?|(?:cancela(?:r)?|remove(?:r)?|retira(?:r)?|apaga(?:r)?|elimina(?:r)?)\s+tod[oa]s?\s+(?:as\s+(?:monitorizacoes|vigilancias)|os\s+acompanhamentos|os\s+avisos(?:\s+(?:da\s+corrida|de\s+pilotos?|f1))?)|limpa(?:r)?\s+(?:as\s+)?(?:monitorizacoes|vigilancias)(?:\s+da\s+corrida)?|desativa(?:r)?\s+tod[oa]s?\s+(?:as\s+(?:monitorizacoes|vigilancias)|os\s+avisos\s+de\s+pilotos?))\b/;
  if (cancelAllPattern.test(norm)) {
    return { isCancel: true, cancelAll: true };
  }

  const cancelSinglePattern =
    /\b((?:deixa|para)\s+de\s+(?:acompanhar|monitorizar|vigiar|seguir|ficar\s+de\s+olho\s+(?:no|na|em))\b|(?:cancela(?:r)?|remove(?:r)?|retira(?:r)?|apaga(?:r)?|elimina(?:r)?|tira(?:r)?|desativa(?:r)?|para(?:r)?)\s+(?:o\s+aviso|os\s+avisos|a\s+(?:monitorizacao|vigilancia)|as\s+(?:monitorizacoes|vigilancias)|o\s+acompanhamento|os\s+acompanhamentos|o\s+alerta)\s+(?:sobre|do|da|dos|das|de|ao|a|no|na|para)\b|(?:cancela(?:r)?|remove(?:r)?|retira(?:r)?|apaga(?:r)?|elimina(?:r)?|tira(?:r)?|desativa(?:r)?|para(?:r)?)\s+(?:a\s+(?:monitorizacao|vigilancia)|as\s+(?:monitorizacoes|vigilancias)|o\s+acompanhamento|os\s+acompanhamentos)\b|(?:tira(?:r)?|retira(?:r)?|remove(?:r)?)\s+(?:o\s+|a\s+)?[a-z]{3,20}\s+da\s+(?:vigilancia|monitorizacao|lista\s+de\s+monitorizacoes)|(?:ja\s+)?nao\s+(?:precisas|quero)(?:\s+mais)?\s+(?:de\s+)?(?:acompanhar|monitorizar|vigiar|ficar\s+atento|seguir))\b/;
  if (cancelSinglePattern.test(norm)) {
    return { isCancel: true, cancelAll: false };
  }

  // Também aceita "cancela o aviso / alerta / vigilância" quando há referência explícita a um piloto vigiado ou termo de corrida
  const hasCancelVerb =
    /\b(cancela(?:r)?|para(?:\s+(?:de|com))?|deixa\s+de|remove(?:r)?|retira(?:r)?|apaga(?:r)?|elimina(?:r)?|tira(?:r)?|desativa(?:r)?|esquece)\b/.test(
      norm
    );
  if (
    state &&
    hasCancelVerb &&
    /\b(monitorizacao|monitorizacoes|vigilancia|vigilancias|acompanhamento|aviso|avisos|alerta|alertas|atento|olho)\b/.test(
      norm
    )
  ) {
    const resolved = resolveParticipantsMentionedInWatchQuery(norm, state);
    if (
      resolved.matches.length > 0 ||
      Boolean(resolved.unmatchedCandidateName) ||
      /\b(piloto|carro|frente|tras|corrida|box|boxes|penaliza)\b/.test(norm)
    ) {
      return { isCancel: true, cancelAll: false };
    }
  }

  // INT-09 RE-11: Se existe uma monitorização ativa/suspensa para o piloto mencionado (incluindo correspondência fonética como Adger -> Hadjar)
  // e o operador usa verbo explícito de cancelamento dirigido a esse piloto (mesmo com STT imperfeito sem a palavra "monitorização"),
  // encaminha deterministicamente para cancelamento real em vez de deixar cair no Gemini.
  if (state && hasCancelVerb) {
    const resolved = resolveParticipantsMentionedInWatchQuery(norm, state);
    if (resolved.matches.length > 0) {
      const matchedIndices = new Set(resolved.matches.map((m) => m.carIdx));
      let matchesActiveWatch = false;
      for (const list of watchesByUser.values()) {
        for (const w of list) {
          if (
            (!state.sessionUID || w.sessionUID === state.sessionUID) &&
            (w.status === 'active' || w.status === 'suspended') &&
            w.boundCarIdx !== null &&
            matchedIndices.has(w.boundCarIdx)
          ) {
            matchesActiveWatch = true;
            break;
          }
        }
        if (matchesActiveWatch) break;
      }
      if (matchesActiveWatch) {
        return { isCancel: true, cancelAll: false };
      }
    }
  }

  return { isCancel: false, cancelAll: false };
}

/**
 * Guarda de isolamento de domínio (Bloco C): identifica comandos explícitos de monitorização/vigilância F1
 * que NUNCA podem ser redirecionados para tarefas pessoais, alarmes ou temporizadores do HUD.
 */
export function isExplicitF1MonitoringCommandForIsolation(
  userMessage: string,
  state?: F1LiveTelemetryState
): boolean {
  const norm = normalizeText(userMessage);
  if (
    /\b(alarme|despertador|temporizador|timer|cronometro|lembrete|tarefa|tarefas|lista\s+de\s+tarefas)\b/.test(
      norm
    )
  ) {
    return false;
  }
  if (isOpponentWatchListRequest(userMessage)) return true;
  if (isOpponentWatchCancelRequest(userMessage, state).isCancel) return true;
  if (isOpponentWatchCreationIntent(userMessage, state)) return true;
  if (/\b(monitorizacao|monitorizacoes|monitorizar|acompanhamento\s+(?:do|da|ao|de|sobre))\b/.test(norm)) {
    return true;
  }
  return false;
}

/** Deteta se uma mensagem é um pedido de criação de monitorização de adversário F1 (distinto de consulta factual no presente — W42). */
export function isOpponentWatchCreationIntent(
  userMessage: string,
  state?: F1LiveTelemetryState
): boolean {
  const norm = normalizeText(userMessage);

  // Nunca sequestrar alarmes/timers/lembretes/tarefas/Windows nem negações explícitas (W43, W44, W46)
  if (
    /\b(alarme|despertador|temporizador|timer|cronometro|lembrete|tarefa|tarefas|youtube|chrome|bloco\s+de\s+notas|notepad|calculadora|spotify|discord|email|download|processo|cpu|memoria\s+ram|temperatura\s+do\s+pc|windows)\b/.test(
      norm
    ) ||
    /\b(nao\s+(?:quero|precisas|preciso|me\s+avises|avises|me\s+digas|fiques\s+atento|acompanhes|monitorizes|vigies|cries)|esquece(?:\s+isso|\s+la)?|deixa\s+(?:para\s+)?la|nada\s+disso)\b/.test(
      norm
    )
  ) {
    return false;
  }

  // Nunca sequestrar consultas puramente factuais no presente sem verbo de vigilância contínua
  // Ex.: "O Hadjar tem alguma penalização?", "O Leclerc está nas boxes?", "Diz-me se o Leclerc tem alguma penalização"
  const explicitContinuousWatchVerb =
    /\b(fica\s+(?:atento|de\s+olho|a\s+(?:vigiar|monitorizar|acompanhar))|acompanha(?:-?me)?\s+(?:o|a|os|as)\b|mantem\s+(?:o|a|os|as)\s+.{1,35}\s+debaixo\s+de\s+olho|mantem\s+debaixo\s+de\s+olho|vai\s+(?:monitorizando|acompanhando|vigiando)|monitoriza(?:\s+automaticamente)?\s+(?:o|a|os|as)\b|vigia(?:\s+automaticamente)?\s+(?:o|a|os|as)\b)\b/.test(
      norm
    );
  // Substituição explícita de limite de proximidade numa monitorização existente (C15)
  const explicitThresholdReplaceVerb =
    /\b(substitu(?:i|ir|a)|altera(?:r)?|muda(?:r)?|troca(?:r)?|atualiza(?:r)?)\s+(?:o\s+)?(?:limite|limiar|aviso\s+de\s+proximidade)\b/.test(
      norm
    ) && /\b(segundos?|seg\b|s\b|decimos?|meio\s+segundo)\b/.test(norm);

  if (explicitContinuousWatchVerb || explicitThresholdReplaceVerb) {
    // Exige pista de domínio F1 (piloto conhecido, posição, boxes, penalização, adversário, carro, líder, frente/trás, ou apelido F1 comum)
    const hasF1Cue =
      /\b(piloto|carro|adversario|lider|segundo|terceiro|p\d{1,2}|box|boxes|entradas?|saidas?|penaliza(?:cao|coes)?|penalidade(?:s)?|sanc(?:ao|oes)|ritmo|pneus?|temperatura|combustivel|ers|bateria|drs|danos?|furo|setor|setores|frente|tras|corrida|pista|gap|proximidade|segundos?|decimos?|hadjar|verstappen|leclerc|norris|hamilton|russell|alonso|piastri|sainz|gasly|ocon|tsunoda|albon|stroll|hulkenberg|bottas|lawson|bearman|antonelli|bortoleto|doohan|colapinto|perez|magnussen|zhou)\b/.test(
        norm
      );
    if (hasF1Cue) return true;
    if (state) {
      const r = resolveParticipantsMentionedInWatchQuery(norm, state);
      if (r.matches.length > 0 || r.matchedPlayer) return true;
      // Em sessão F1 ativa, pedido explícito de vigilância sobre um nome próprio não encontrado na grelha
      // deve cair no caminho determinístico (W03) para recusar honestamente sem prometer monitorização.
      if (
        state.sessionLifecycleState === 'ACTIVE' &&
        Boolean(state.sessionUID) &&
        r.unmatchedCandidateName
      ) {
        return true;
      }
    }
    return false;
  }

  // Padrão de notificação futura PT-PT (imperativo, infinitivo e conjuntivo:
  // "avisa-me", "consegues-me avisar", "consegues avisar-me", "podes avisar-me", "podes-me avisar",
  // "quero que me avises", "diz-me", "informa-me", "notifica-me", "alerta-me")
  const hasNotifyVerb =
    /\b(avisa(?:r)?(?:-?me)?|avises|notifica(?:r)?(?:-?me)?|notifiques|alerta(?:r)?(?:-?me)?|alertes|diz(?:er)?(?:-?me)?|digas|informa(?:r)?(?:-?me)?|informes|chama(?:r)?(?:-?me)?|chames)\b/.test(
      norm
    );
  if (!hasNotifyVerb) return false;

  const hasTemporalTrigger = /\b(quando|assim\s+que|logo\s+que|sempre\s+que)\b/.test(norm);
  const hasConditionalTrigger = /\b(se|caso)\b/.test(norm);
  // Verbos de transição futura (subjuntivo/infinitivo futuro singular e plural — exclui presente factual "tem", "está", "é")
  const hasFutureEventVerb =
    /\b(entrar(?:em)?|sair(?:em)?|parar(?:em)?|ir(?:em)?\s+(?:as|a|para\s+as|para\s+a)\s+box(?:es)?|for(?:em)?\s+(?:para\s+)?(?:as|a)\s+box(?:es)?|va(?:o)?\s+(?:as|a)\s+box(?:es)?|regressar(?:em)?|voltar(?:em)?|receber(?:em)?|levar(?:em)?|apanhar(?:em)?|sofrer(?:em)?|cumprir(?:em)?|estiver(?:em)?|ficar(?:em)?|baixar(?:em)?|passar(?:em)?|ultrapassar(?:em)?|cair(?:em)?|subir(?:em)?|descer(?:em)?|mudar(?:em)?|trocar(?:em)?|colocar(?:em)?|montar(?:em)?|meter(?:em)?|abandonar(?:em)?|desistir(?:em)?|terminar(?:em)?|acabar(?:em)?|aquecer(?:em)?|sobreaquecer(?:em)?|ativar(?:em)?|abrir(?:em)?|bloquear(?:em)?|for(?:em)?\s+desclassificad[oa]s?|perder(?:em)?\s+ritmo|cair(?:em)?\s+de\s+ritmo|aproximar(?:em)?|afastar(?:em)?|tiver(?:em)?\s+(?:uma?\s+|alguma?\s+)?(?:penaliza(?:cao|coes)?|penalidade(?:s)?|sanc(?:ao|oes)|furo|dano|problema|desgaste))\b/.test(
      norm
    );
  // RV05: Pedidos nominais explícitos de acontecimento futuro único/novo (ex.: "Avisa-me apenas da próxima penalização do Hadjar")
  const hasExplicitFutureNounTrigger =
    /\b((?:proxima|seguinte|nova|novas|qualquer)\s+(?:penaliza(?:cao|coes)|penalidade(?:s)?|sanc(?:ao|oes)|entrada|saida|paragem|pit\s*stop))\b/.test(
      norm
    ) && !/\b(atuais?|atual|ja\s+tem|tem)\b/.test(norm);

  if (
    !hasTemporalTrigger &&
    !(hasConditionalTrigger && hasFutureEventVerb) &&
    !hasExplicitFutureNounTrigger
  ) {
    return false;
  }
  // Mesmo com "quando", exige contexto de adversário/evento de piloto (não Safety Car/VSC, tratado antes)
  const isRaceControlOnly =
    /\b(safety\s+car|vsc|bandeira\s+(?:verde|vermelha|amarela)|relancamento|recomeco|chuva|chover)\b/.test(
      norm
    ) &&
    !/\b(pilotos?|adversarios?|frente|tras|p\d{1,2}|box|boxes|penaliza(?:cao|coes)?|penalidade(?:s)?|sanc(?:ao|oes)|hadjar|verstappen|leclerc|norris|hamilton|russell|alonso|piastri|sainz)\b/.test(
      norm
    );
  if (isRaceControlOnly) return false;

  // RV02 (MICRO-HOTFIX 02): Classe semântica completa para penalizações/penalidades/sanções
  const hasOpponentOrRaceTargetCue =
    /\b(pilotos?|carros?\s+(?:da\s+frente|a\s+frente|de\s+tras|atras|em\s+p\d{1,2})|adversarios?|lider(?:es)?|segundo\s+classificado|terceiro\s+classificado|p\d{1,2}|box|boxes|pit|entradas?|saidas?|penaliza(?:cao|coes)?|penalidade(?:s)?|sanc(?:ao|oes)|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|menos\s+de|decimos?|segundos?|ritmo|pneus?|compostos?|temperatura|combustivel|gasolina|ers|bateria|drs|danos?|furo|setor|setores|abandonar(?:em)?|desistir(?:em)?|desclassificad[oa]s?|hadjar|verstappen|leclerc|norris|hamilton|russell|alonso|piastri|sainz|gasly|ocon|tsunoda|albon|stroll|hulkenberg|lawson|bearman|antonelli|bortoleto|doohan|colapinto)\b/.test(
      norm
    );
  if (hasOpponentOrRaceTargetCue) return true;
  if (state) {
    const r = resolveParticipantsMentionedInWatchQuery(norm, state);
    if (r.matches.length > 0 || r.matchedPlayer) return true;
    // RV02: Fallback determinístico em sessão F1 ativa para piloto ausente com verbo de evento de pista
    if (
      state.sessionLifecycleState === 'ACTIVE' &&
      Boolean(state.sessionUID) &&
      r.unmatchedCandidateName &&
      /\b(entrar(?:em)?|sair(?:em)?|parar(?:em)?|ultrapassar(?:em)?|receber(?:em)?|levar(?:em)?|apanhar(?:em)?|sofrer(?:em)?|cumprir(?:em)?|abandonar(?:em)?|desistir(?:em)?|trocar(?:em)?|mudar(?:em)?|montar(?:em)?|aproximar(?:em)?|afastar(?:em)?)\b/.test(
        norm
      )
    ) {
      return true;
    }
  }
  return false;
}

export function detectUnsupportedOpponentWatchConditionPt(
  normMsg: string
): string | null {
  // 1. Danos / furos / asa / motor de adversários (Packet 10 só existe para o jogador)
  if (
    /\b(dano|danos|danificar|partir\s+(?:a\s+)?asa|asa\s+(?:dianteira|traseira)|fundo\s+plano|difusor|motor\s+(?:partir|gripar|sobreaquecer)|furo|furos|furar(?:\s+(?:um\s+)?pneu)?|bolhas)\b/.test(
      normMsg
    )
  ) {
    return 'Não consigo monitorizar danos mecânicos ou furos de carros adversários porque a telemetria UDP só disponibiliza dados de danos do nosso próprio carro.';
  }
  // 2. Desgaste / temperatura / estado de pneus de adversários (com ou sem nome de piloto intercalado — C01, C02, B02)
  if (
    /\b(desgaste\b.{0,40}\bpneus?|pneus?\b.{0,40}\b(?:ficar(?:em)?\s+|estiver(?:em)?\s+|estao\s+|muito\s+)?(?:gastos?|desgastad[oa]s?|criticos?|acabarem|no\s+fim|no\s+limite|a\s+morrer|quentes?|frios?|sobreaquec(?:er(?:em)?|id[oa]s?)|aquecer(?:em)?|subir(?:em)?\s+de\s+temperatura)|temperatura\b.{0,40}\bpneus?|pneus?\b.{0,40}\btemperatura|estado\s+(?:dos?\s+)?pneus?|vida\s+(?:dos?\s+)?pneus?)\b/.test(
      normMsg
    )
  ) {
    return 'Não consigo monitorizar o desgaste nem a temperatura dos pneus de adversários porque a telemetria atual não disponibiliza esses valores para outros carros.';
  }
  // 3. ERS / bateria / combustível / modo motor / uso de DRS de adversários (C03, C04)
  if (
    /\b(combustivel|gasolina|ers|bateria|modo\s+(?:ultrapassagem|overtake|hotlap|motor)|drs\b.{0,30}\b(?:abrir|ativar|usar|avaria|disponivel|desativar|fechar)|(?:abrir|ativar|usar)\s+(?:o\s+)?drs)\b/.test(
      normMsg
    )
  ) {
    return 'Não consigo monitorizar a bateria ERS, o combustível nem o uso de DRS de adversários porque esses campos não estão disponíveis para outros carros na telemetria atual.';
  }
  // 4. Ritmo / tempos de volta / setores de adversários (Secção 6, 9.F, W55)
  if (
    /\b(ritmo|perder\s+ritmo|cair\s+de\s+ritmo|baixar\s+o\s+ritmo|tempo\s+de\s+volta|tempos\s+de\s+volta|volta\s+mais\s+rapida|setor|setores|pace)\b/.test(
      normMsg
    )
  ) {
    return 'Não consigo monitorizar com fiabilidade o ritmo, tempos de volta ou setores de adversários porque a telemetria atual não disponibiliza esses dados por piloto nos contratos existentes.';
  }
  // 5. Troca/mudança de pneus ou composto específica (W10, HF02 Correção 02):
  // Cobre toda a classe semântica ("trocar para pneus médios/duros", "mudar para pneus macios",
  // "colocar pneus intermédios", "montar pneus de chuva", "passar para outro composto", "fazer uma troca de pneus nas boxes")
  // sem bloquear pedidos puros de entrada/saída das boxes nem consultas factuais no presente.
  if (
    /\b((?:trocar|mudar|alterar|passar|colocar|montar|meter|por|calcar)(?:em)?(?:\s+(?:de|para|os|uns))?\s+(?:(?:outro|novo)\s+)?(?:pneus?|compostos?|jogo\s+de\s+pneus?)(?:\s+(?:macios?|medios?|duros?|intermedios?|de\s+chuva|chuva|novos?|frescos?|slicks?|wets?))?|(?:trocar|mudar|passar)(?:em)?\s+para\s+(?:outro\s+composto|(?:os\s+|uns\s+)?(?:macios?|medios?|duros?|intermedios?|de\s+chuva|chuva))|(?:fazer|faca|fizer|fizerem)\s+(?:uma\s+)?troca\s+de\s+(?:pneus?|composto)|troca\s+de\s+(?:pneus?|composto)|(?:colocar|montar|meter|por)(?:em)?\s+(?:os\s+|uns\s+)?(?:macios?|medios?|duros?|intermedios?|de\s+chuva)|composto\s+(?:macio|medio|duro|intermedio|de\s+chuva|chuva))\b/.test(
      normMsg
    )
  ) {
    return 'Não consigo confirmar automaticamente se um adversário trocou de pneus ou mudou de composto, mas posso avisar-te quando ele entrar ou sair das boxes se quiseres.';
  }
  return null;
}

function parseWatchConditionsFromQuery(normMsg: string): {
  conditions: OpponentWatchConditionState[];
  continuous: boolean;
  summaryPt: string;
  hasExplicitSupportedCondition: boolean;
  unrecognizedSpecificCondition: boolean;
} {
  // RV05 (MICRO-HOTFIX 02): Resolução rigorosa de frequência por condição,
  // dando prioridade a qualificadores explícitos de acontecimento único/contínuo
  // e aplicando pluralidade exclusivamente à condição de penalizações sem contaminar condições one-shot compostas.
  const globalContinuousVerbRe =
    /\b(continuamente|em\s+continuo|fica\s+(?:atento|de\s+olho|a\s+(?:vigiar|monitorizar|acompanhar))|acompanha|mantem\s+.{1,35}\s+debaixo\s+de\s+olho|vai\s+(?:monitorizando|acompanhando|vigiando)|monitoriza|vigia)\b/;
  const explicitSingleShotRe =
    /\b((?:apenas|so|somente)\s+(?:uma\s+vez|(?:d[ao]|n[ao]|a|para\s+a)\s+(?:proxima|primeira|seguinte)\b|(?:da|na)\s+proxima\s+vez)|uma\s+(?:so|unica)\s+vez|(?:apenas|so|somente)\s+(?:a\s+)?proxima\b|(?:na|da|pela)\s+proxima\s+(?:vez|penalizacao|penalidade|sancao|entrada|saida|paragem)\b|proxima\s+(?:penalizacao|penalidade|sancao|entrada|saida|paragem)\b)\b/;
  const sempreQueRe = /\bsempre\s+que\b/;

  const clauseParts = normMsg
    .split(
      /(?:,\s*|\s+)(?:e|ou)\s+(?=(?:quando|sempre\s+que|assim\s+que|logo\s+que|se|caso|fica\s+(?:atento|de\s+olho)|monitoriza|vigia|acompanha|apenas|so|somente)\b)|,\s+(?=(?:quando|sempre\s+que|assim\s+que|logo\s+que|fica\s+(?:atento|de\s+olho)|apenas|so|somente)\b)/
    )
    .map((c) => c.trim())
    .filter(Boolean);
  const hasMultipleClauses = clauseParts.length > 1;
  const hasGlobalContinuousVerb = globalContinuousVerbRe.test(normMsg);
  const hasAnySempreQue = sempreQueRe.test(normMsg);
  const wantsContinuous =
    !explicitSingleShotRe.test(normMsg) &&
    (hasGlobalContinuousVerb || hasAnySempreQue);

  const resolveConditionContinuity = (
    conditionMatcher: RegExp,
    options?: { allowPenaltyPlural?: boolean }
  ): boolean => {
    const matchedClauses = hasMultipleClauses
      ? clauseParts.filter((cl) => conditionMatcher.test(cl))
      : [normMsg];
    const scopeText =
      matchedClauses.length > 0 ? matchedClauses.join(' ') : normMsg;

    // 1. Qualificador explícito de acontecimento único nesta condição (ou global se cláusula única) tem prioridade máxima
    if (explicitSingleShotRe.test(scopeText)) {
      return false;
    }

    // 2. Qualificador explícito de continuidade na cláusula da condição
    if (sempreQueRe.test(scopeText) || globalContinuousVerbRe.test(scopeText)) {
      return true;
    }

    // 3. Em pedidos compostos onde uma cláusula pede "quando ..." (one-shot) e outra pede "sempre que ..." / "fica atento ...",
    // não contaminar a cláusula "quando ..." com a continuidade da outra cláusula!
    if (hasMultipleClauses && matchedClauses.length > 0) {
      const clauseHasExplicitOneShotTrigger =
        /\b(quando|assim\s+que|logo\s+que|se|caso)\b/.test(scopeText);
      if (options?.allowPenaltyPlural) {
        if (/\b(penalizacoes|penalidades|sancoes)\b/.test(scopeText)) {
          return true;
        }
      }
      if (clauseHasExplicitOneShotTrigger) {
        return false;
      }
      return hasGlobalContinuousVerb;
    }

    // 4. Pedido de cláusula única: plural explícito de penalizações ativa continuidade apenas em penalty_change
    if (
      options?.allowPenaltyPlural &&
      /\b(penalizacoes|penalidades|sancoes)\b/.test(scopeText)
    ) {
      return true;
    }

    return wantsContinuous;
  };

  const conditions: OpponentWatchConditionState[] = [];
  const summaryParts: string[] = [];

  const proxThresholds = parseAllProximityThresholdsSecPt(normMsg);
  if (proxThresholds.length > 0) {
    const proxMatcher =
      /\b(menos\s+de|abaixo\s+de|inferior\s+a|dentro\s+de|segundos?|seg\b|decimos?|meio\s+segundo|aproximar|encostar|chegar\s+perto|distancia|gap)\b/;
    const isContProx = resolveConditionContinuity(proxMatcher);
    for (const proxSec of proxThresholds) {
      conditions.push({
        conditionId: nextConditionId(),
        kind: 'proximity_below',
        continuous: isContProx,
        thresholdSec: proxSec,
        proximityTriggeredLocked: false,
        completed: false,
      });
      summaryParts.push(`proximidade abaixo de ${formatSecNaturalPt(proxSec)}`);
    }
  }

  // P2-02 (C07–C10): Reconhecimento explícito de entrada, saída e condições compostas de boxes
  const combinedPitRe =
    /\b(entrar\s+(?:ou|e)\s+sair\s+d[ao]s?\s+box(?:es)?|entradas?\s+(?:e|ou)\s+saidas?\s+d[ao]s?\s+box(?:es)?|entrar\s+(?:ou|e)\s+sair\s+do\s+pit|atividade\s+n[ao]s?\s+box(?:es)?)\b/;
  const pitEntryRe =
    /\b(entrar(?:em)?\s+n[ao]s?\s+box(?:es)?|entrada(?:s)?\s+n[ao]s?\s+box(?:es)?|parar(?:em)?\s+n[ao]s?\s+box(?:es)?|for(?:em)?\s+(?:para\s+)?(?:as|a)\s+box(?:es)?|ir(?:em)?\s+(?:as|a|para\s+as|para\s+a)\s+box(?:es)?|va(?:o)?\s+(?:as|a)\s+box(?:es)?|fizer(?:em)?\s+(?:uma\s+)?paragem|entrar(?:em)?\s+no\s+pit|pit\s*stop)\b/;
  const pitExitRe =
    /\b(sair(?:em)?\s+d[ao]s?\s+box(?:es)?|saida(?:s)?\s+d[ao]s?\s+box(?:es)?|sair(?:em)?\s+do\s+pit|regressar(?:em)?\s+a\s+pista|voltar(?:em)?\s+a\s+pista)\b/;
  const hasCombinedPit = combinedPitRe.test(normMsg);
  const asksPitEntry = hasCombinedPit || pitEntryRe.test(normMsg);
  const asksPitExit = hasCombinedPit || pitExitRe.test(normMsg);
  if (asksPitEntry && asksPitExit) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'pit_activity',
      continuous: resolveConditionContinuity(
        /\b(box|boxes|pit|paragem|pista)\b/
      ),
      completed: false,
    });
    summaryParts.push('entradas e saídas das boxes');
  } else if (asksPitEntry) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'pit_entry',
      continuous: resolveConditionContinuity(pitEntryRe),
      completed: false,
    });
    summaryParts.push('entrada nas boxes');
  } else if (asksPitExit) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'pit_exit',
      continuous: resolveConditionContinuity(pitExitRe),
      completed: false,
    });
    summaryParts.push('saída das boxes');
  }

  const penaltyRe =
    /\b(penaliza(?:cao|coes)|penalidade(?:s)?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|sancao|sancoes)\b/;
  const asksPenalty = penaltyRe.test(normMsg);
  if (asksPenalty) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'penalty_change',
      continuous: resolveConditionContinuity(penaltyRe, {
        allowPenaltyPlural: true,
      }),
      completed: false,
    });
    summaryParts.push('penalizações');
  }

  const asksTerminal =
    /\b(abandonar(?:em)?|desistir(?:em)?|desclassificad[oa]s?|terminar(?:em)?\s+a\s+corrida|dnf|dsq)\b/.test(
      normMsg
    );
  if (asksTerminal) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'terminal_state',
      continuous: false,
      completed: false,
    });
    summaryParts.push('abandono, desclassificação ou fim de corrida');
  }

  const positionRe =
    /\b(mudar(?:em)?\s+de\s+posicao|perder(?:em)?\s+posicao|ganhar(?:em)?\s+posicao|subir(?:em)?\s+de\s+posicao|cair(?:em)?\s+de\s+posicao|ultrapassar(?:em)?|for(?:em)?\s+ultrapassad[oa]s?)\b/;
  const asksPosition = positionRe.test(normMsg);
  if (asksPosition) {
    conditions.push({
      conditionId: nextConditionId(),
      kind: 'position_change',
      continuous: resolveConditionContinuity(positionRe),
      completed: false,
    });
    summaryParts.push('mudanças de posição');
  }

  if (conditions.length === 0) {
    // C05 / C06: Distinguir pedido geral legítimo ("Fica atento ao Leclerc", "Acompanha o Hadjar")
    // de um pedido futuro específico cuja condição não foi reconhecida ("Avisa-me quando o Leclerc bloquear as rodas").
    // Nunca fazer fallback silencioso para `general` quando o utilizador pediu uma condição específica!
    const hasSpecificFutureClause =
      /\b(quando|assim\s+que|logo\s+que|sempre\s+que|se\s+.{2,}|caso\s+.{2,})\b/.test(
        normMsg
      ) &&
      !/\b(acontecer\s+algo|houver\s+novidades|houver\s+alguma\s+coisa|algo\s+de\s+relevante|alguma\s+alteracao)\b/.test(
        normMsg
      );
    if (hasSpecificFutureClause) {
      return {
        conditions: [],
        continuous: false,
        summaryPt: '',
        hasExplicitSupportedCondition: false,
        unrecognizedSpecificCondition: true,
      };
    }

    conditions.push({
      conditionId: nextConditionId(),
      kind: 'general',
      continuous: true,
      completed: false,
    });
    return {
      conditions,
      continuous: true,
      summaryPt:
        'alterações relevantes de posição, penalizações, boxes ou estado terminal',
      hasExplicitSupportedCondition: false,
      unrecognizedSpecificCondition: false,
    };
  }

  const capped = conditions.slice(0, OPPONENT_WATCH_LIMITS.maxConditionsPerWatch);
  const cappedSummary = summaryParts.slice(0, capped.length);
  const anyContinuous = capped.some((c) => c.continuous);
  return {
    conditions: capped,
    continuous: anyContinuous,
    summaryPt: cappedSummary.join(', '),
    hasExplicitSupportedCondition: true,
    unrecognizedSpecificCondition: false,
  };
}

// ============================================================================
// PONTO DE ENTRADA DETERMINÍSTICO DE COMANDOS DE MONITORIZAÇÃO
// ============================================================================

export function tryHandleF1OpponentWatchCommand(params: {
  userMessage: string;
  userKey?: string;
  state: F1LiveTelemetryState;
  nowMs?: number;
  hasActiveSession: boolean;
  hasFreshParticipants: boolean;
  hasFreshLap: boolean;
}): OpponentWatchCommandHandleResult {
  const {
    userMessage,
    state,
    hasActiveSession,
    hasFreshParticipants,
    hasFreshLap,
  } = params;
  const nowMs = params.nowMs ?? Date.now();
  const userKey = normalizeUserKey(params.userKey);
  const normMsg = normalizeText(userMessage);

  // 0. CONSULTA DE CAPACIDADES DE MONITORIZAÇÃO SUPORTADAS (P2-01 + INT-09 RE-14)
  if (isOpponentWatchCapabilitiesRequest(userMessage)) {
    const baseReply =
      'Consigo acompanhar os teus adversários e avisar-te sobre entradas e saídas das boxes, novas penalizações (tempo, Drive-Through e Stop-and-Go), aproximação a uma distância definida, alterações de posição e estados de abandono ou outros estados terminais suportados. Posso monitorizar um acontecimento único ou acompanhar continuamente determinadas condições. Não consigo monitorizar ERS, combustível, desgaste de pneus nem danos de carros adversários, porque a telemetria UDP só disponibiliza esses dados para o nosso próprio carro.';
    const sessionScopeNote = !hasActiveSession
      ? ' Estas operações requerem uma sessão de Fórmula 1 ativa com telemetria ligada; fora da corrida não consigo criar nem ativar monitorizações.'
      : '';
    return {
      handled: true,
      action: 'capabilities',
      reply: `${baseReply}${sessionScopeNote}`,
    };
  }

  // 1. LISTAGEM DE MONITORIZAÇÕES ATIVAS E ACONTECIMENTOS PENDENTES (W25, A16)
  if (isOpponentWatchListRequest(userMessage)) {
    const userWatchesInSession = (watchesByUser.get(userKey) ?? []).filter(
      (w) => w.sessionUID === state.sessionUID
    );
    const list = userWatchesInSession.filter(
      (w) => w.status === 'active' || w.status === 'suspended'
    );
    const expiredUndelivered = userWatchesInSession.filter(
      (w) =>
        w.status === 'completed' &&
        w.recentEvents.some(
          (ev) =>
            ev.deliveryStatus === 'expired' ||
            ev.deliveryStatus === 'suppressed_alerts_disabled'
        )
    );
    if (!hasActiveSession || (list.length === 0 && expiredUndelivered.length === 0)) {
      return {
        handled: true,
        action: 'listed',
        reply: hasActiveSession
          ? 'Neste momento não tenho nenhuma monitorização ativa de adversários.'
          : 'Não há sessão de Fórmula 1 ativa nem monitorizações de pilotos em curso.',
      };
    }

    const activeWaitingDescriptions: string[] = [];
    const pendingDeliveryDescriptions: string[] = [];

    for (const w of list) {
      const watchPendingNotifs = pendingNotifications.filter(
        (n) =>
          n.watchId === w.id &&
          (n.state === 'pending_delivery' ||
            n.state === 'evicted_from_queue' ||
            n.state === 'suppressed_alerts_disabled' ||
            n.state === 'enqueued')
      );
      const modeTag =
        w.targetMode === 'relative_ahead'
          ? `piloto à frente — atualmente ${w.targetLabelPt}`
          : w.targetMode === 'relative_behind'
          ? `piloto atrás — atualmente ${w.targetLabelPt}`
          : w.targetLabelPt;

      const waitingConds = w.conditions.filter((c) => !c.completed && !c.triggered);
      const pendingConds = w.conditions.filter((c) => !c.completed && c.triggered);

      if (waitingConds.length > 0) {
        const conds = waitingConds.map((c) => formatConditionShortPt(c)).join(', ');
        const stateTag =
          w.status === 'suspended'
            ? ` (suspensa: ${formatSuspendReasonPt(w.suspendReason)})`
            : '';
        activeWaitingDescriptions.push(`${modeTag} [${conds}]${stateTag}`);
      }

      if (pendingConds.length > 0 || watchPendingNotifs.length > 0) {
        const latestNotif = watchPendingNotifs[watchPendingNotifs.length - 1];
        const statusDetail =
          latestNotif?.state === 'suppressed_alerts_disabled'
            ? 'acontecimento detetado, áudio suprimido por alertas desativados'
            : latestNotif?.state === 'enqueued'
            ? 'acontecimento detetado, notificação na fila de rádio'
            : 'acontecimento detetado, notificação pendente de entrega';
        const condNames =
          pendingConds.length > 0
            ? pendingConds.map((c) => formatConditionShortPt(c)).join(', ')
            : latestNotif
            ? formatConditionShortPt({
                kind: latestNotif.conditionKind,
                continuous: false,
                completed: false,
                thresholdSec: latestNotif.thresholdSec,
              })
            : 'aviso';
        pendingDeliveryDescriptions.push(
          `${modeTag} [${condNames} — ${statusDetail}]`
        );
      }
    }

    const parts: string[] = [];
    if (activeWaitingDescriptions.length > 0) {
      parts.push(
        `Tenho ${activeWaitingDescriptions.length} ${
          activeWaitingDescriptions.length === 1
            ? 'monitorização ativa a aguardar condição'
            : 'monitorizações ativas a aguardar condição'
        }: ${activeWaitingDescriptions.join('; ')}.`
      );
    }
    if (pendingDeliveryDescriptions.length > 0) {
      parts.push(
        `Acontecimentos já ocorridos com notificação pendente (${pendingDeliveryDescriptions.length}): ${pendingDeliveryDescriptions.join('; ')}.`
      );
    }
    if (
      activeWaitingDescriptions.length === 0 &&
      pendingDeliveryDescriptions.length === 0 &&
      expiredUndelivered.length > 0
    ) {
      const notes = expiredUndelivered
        .slice(-3)
        .map((w) => {
          const ev = w.recentEvents[w.recentEvents.length - 1];
          return `${w.targetLabelPt} (${ev?.textPt || 'acontecimento expirado sem emissão'})`;
        })
        .join('; ');
      parts.push(
        `Não há monitorizações ativas neste momento. Registo recente não emitido ou expirado: ${notes}.`
      );
    }

    const alertsNote = state.alertsEnabled
      ? ''
      : ' Nota: os alertas automáticos por voz estão desativados.';
    return {
      handled: true,
      action: 'listed',
      reply: `${parts.join(' ')}${alertsNote}`.trim(),
    };
  }

  // 2. CANCELAMENTO DE MONITORIZAÇÕES (W26, W27, A06, E11)
  const cancelCheck = isOpponentWatchCancelRequest(userMessage, state);
  if (cancelCheck.isCancel) {
    const userList = watchesByUser.get(userKey) ?? [];
    const activeInSession = userList.filter(
      (w) =>
        (!state.sessionUID || w.sessionUID === state.sessionUID) &&
        (w.status === 'active' || w.status === 'suspended')
    );

    if (cancelCheck.cancelAll) {
      if (activeInSession.length === 0) {
        return {
          handled: true,
          action: 'cancelled_all',
          reply: 'Não havia nenhuma monitorização ativa de adversários para cancelar.',
        };
      }
      const cancelledIds: string[] = [];
      for (const w of activeInSession) {
        recordCancelledWatchInvalidation(w, nowMs, state.frameIdentifier, state);
        invalidatePendingNotificationsForWatch(w.id, 'cancelled', nowMs);
        w.status = 'cancelled';
        w.suspendReason = null;
        w.updatedAtMs = nowMs;
        cancelledIds.push(w.id);
      }
      recomputeActiveWatchCount();
      return {
        handled: true,
        action: 'cancelled_all',
        cancelledWatchIds: cancelledIds,
        reply: `Entendido. Cancelei todas as ${activeInSession.length} monitorizações de adversários desta corrida.`,
      };
    }

    // Cancelamento de uma monitorização específica (HF02 Correção 05: suporta "piloto à frente", "carro à frente", "piloto atrás", etc.)
    const driverMatch = resolveParticipantsMentionedInWatchQuery(normMsg, state);
    const asksAhead =
      /\b((?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:da\s+frente|a\s+(?:(?:minha|nossa)\s+)?frente)|quem\s+esta\s+(?:imediatamente\s+)?a\s+(?:(?:minha|nossa)\s+)?frente)\b/.test(
        normMsg
      );
    const asksBehind =
      /\b((?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?)|quem\s+esta\s+(?:imediatamente\s+)?atras(?:\s+de\s+(?:mim|nos))?)\b/.test(
        normMsg
      );
    const posTarget = parseExplicitPositionTargetPt(normMsg);

    // Ambiguidade na resolução fonética/nominal do piloto ao cancelar -> nunca cancelar arbitrariamente
    if (driverMatch.ambiguousMatches && driverMatch.ambiguousMatches.length > 1) {
      const ambNames = driverMatch.ambiguousMatches
        .map((m) => m.name)
        .join(', ');
      return {
        handled: true,
        action: 'disambiguation_needed',
        reply: `A referência ao piloto é ambígua (${ambNames}). Indica o nome completo do piloto cuja monitorização queres cancelar.`,
      };
    }

    // Expressão ambígua sem alvo inequívoco -> solicitar identificação em vez de cancelar arbitrariamente
    if (
      (asksAhead && asksBehind) ||
      (driverMatch.matches.length === 0 &&
        !asksAhead &&
        !asksBehind &&
        posTarget === null &&
        !driverMatch.unmatchedCandidateName &&
        activeInSession.length > 0)
    ) {
      const options = activeInSession
        .map((w) =>
          w.targetMode === 'relative_ahead'
            ? `piloto à frente (${w.targetLabelPt})`
            : w.targetMode === 'relative_behind'
            ? `piloto atrás (${w.targetLabelPt})`
            : w.targetLabelPt
        )
        .join(', ');
      return {
        handled: true,
        action: 'disambiguation_needed',
        reply: `Indica-me qual a monitorização que queres cancelar: ${options}.`,
      };
    }

    const toCancel = activeInSession.filter((w) => {
      if (driverMatch.matches.length > 0) {
        return driverMatch.matches.some(
          (m) =>
            w.boundCarIdx === m.carIdx ||
            (w.participantSignature &&
              w.participantSignature.normalizedName ===
                normalizeLookupToken(m.name))
        );
      }
      if (asksAhead) return w.targetMode === 'relative_ahead';
      if (asksBehind) return w.targetMode === 'relative_behind';
      if (posTarget !== null) {
        return (
          w.fixedTargetPosition === posTarget ||
          w.baseline?.carPosition === posTarget
        );
      }
      return false;
    });

    if (toCancel.length === 0) {
      const notFoundReply =
        activeInSession.length === 0
          ? 'Não tenho nenhuma monitorização ativa para cancelar.'
          : driverMatch.unmatchedCandidateName
          ? `Não encontrei nenhuma monitorização ativa para "${driverMatch.unmatchedCandidateName}".`
          : 'Não encontrei nenhuma monitorização ativa para esse piloto.';
      return {
        handled: true,
        action: 'not_found',
        reply: notFoundReply,
      };
    }

    const names = Array.from(new Set(toCancel.map((w) => w.targetLabelPt)));
    const cancelledIds: string[] = [];
    for (const w of toCancel) {
      recordCancelledWatchInvalidation(w, nowMs, state.frameIdentifier, state);
      invalidatePendingNotificationsForWatch(w.id, 'cancelled', nowMs);
      w.status = 'cancelled';
      w.suspendReason = null;
      w.updatedAtMs = nowMs;
      cancelledIds.push(w.id);
    }
    recomputeActiveWatchCount();
    return {
      handled: true,
      action: 'cancelled_one',
      cancelledWatchIds: cancelledIds,
      reply: `Deixei de acompanhar ${names.join(' e ')}.`,
    };
  }

  // 3. CRIAÇÃO DE MONITORIZAÇÃO (W01–W07, W20, W28, W29, W39, W40, W55, W56)
  if (!isOpponentWatchCreationIntent(userMessage, state)) {
    return { handled: false, action: 'none', reply: '' };
  }

  // W56: Sem sessão F1 ativa -> nunca criar monitorização fictícia!
  if (
    !hasActiveSession ||
    !state.sessionUID ||
    state.sessionLifecycleState === 'INACTIVE' ||
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  ) {
    return {
      handled: true,
      action: 'no_active_session',
      reply:
        'Não há nenhuma sessão de Fórmula 1 ativa em curso neste momento, por isso não consigo criar monitorizações de adversários.',
    };
  }

  // W40 / W55 / P2-01 (C01–C05): Recusa honesta de condições não suportadas pelos contratos reais.
  // Se o pedido misturar condições suportadas e não suportadas, informa claramente quais podem ser criadas
  // sem aceitar nem substituir silenciosamente o pedido original!
  const unsupportedReason = detectUnsupportedOpponentWatchConditionPt(normMsg);
  if (unsupportedReason) {
    const partialParsed = parseWatchConditionsFromQuery(normMsg);
    if (partialParsed.hasExplicitSupportedCondition && partialParsed.summaryPt) {
      return {
        handled: true,
        action: 'unsupported_condition',
        reply: `${unsupportedReason} Das condições que pediste, consigo criar apenas: ${partialParsed.summaryPt}. Confirma se queres monitorizar apenas isso.`,
      };
    }
    return {
      handled: true,
      action: 'unsupported_condition',
      reply: unsupportedReason,
    };
  }

  // Sincroniza sessionUID ativo
  if (activeSessionUID && activeSessionUID !== state.sessionUID) {
    resetOpponentWatchesForSessionChange('session_uid_changed', state.sessionUID);
  }
  activeSessionUID = state.sessionUID;

  // Identificação do alvo
  const wantsRelativeAhead =
    /\b((?:o\s+)?(?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:da\s+frente|a\s+(?:(?:minha|nossa)\s+)?frente))\b/.test(
      normMsg
    );
  const wantsRelativeBehind =
    /\b((?:o\s+)?(?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?))\b/.test(
      normMsg
    );
  const explicitPos = parseExplicitPositionTargetPt(normMsg);
  const driverLookup = resolveParticipantsMentionedInWatchQuery(normMsg, state);

  // HF02 Correção 05: Recusa explícita de grupos plurais arbitrários sem criar watcher fictício
  const asksUnsupportedPluralGroup =
    driverLookup.matches.length === 0 &&
    !wantsRelativeAhead &&
    !wantsRelativeBehind &&
    /\b((?:os|as)\s+(?:primeir[oa]s?|ultim[oa]s?|melhores|piores|principais|tres\s+primeir[oa]s?|cinco\s+primeir[oa]s?|dez\s+primeir[oa]s?|\d+\s+primeir[oa]s?|outros|restantes|demais)\s+(?:pilotos?|carros?|adversarios?)|(?:os|as)\s+(?:pilotos?|carros?|adversarios?)\s+(?:da\s+frente|a\s+frente|de\s+tras|atras|do\s+podio|do\s+topo|da\s+cabeca|do\s+meio)|todos\s+os\s+(?:pilotos?|carros?|adversarios?)|qualquer\s+(?:piloto|carro|adversario)|varios\s+(?:pilotos?|carros?|adversarios?)|top\s*\d+|o\s+pelotao|toda\s+a\s+grelha|(?:os\s+)?lideres)\b/.test(
      normMsg
    );
  if (asksUnsupportedPluralGroup) {
    return {
      handled: true,
      action: 'unsupported_condition',
      reply:
        'Não consigo monitorizar grupos de pilotos ou vários carros em simultâneo. Indica-me um piloto ou um alvo individual identificável — por exemplo um nome, uma posição como P1 ou o piloto à frente — e não criei nenhuma monitorização.',
    };
  }

  let targetMode: OpponentWatchTargetMode = 'fixed_driver';
  let boundCarIdx: number | null = null;
  let participantSignature: OpponentWatchParticipantSignature | null = null;
  let fixedTargetPosition: number | null = null;
  let targetLabelPt = '';
  let semanticsNotePt = '';

  if (driverLookup.matches.length > 1) {
    // W04: Nome ambíguo -> pedir desambiguação sem escolher arbitrariamente!
    const optionsText = driverLookup.matches
      .map((p) => {
        const lap = state.carLapDataByIndex[p.carIdx];
        const pos = lap && lap.carPosition >= 1 ? ` (P${lap.carPosition})` : '';
        return `${formatDriverDisplayName(p.name)}${pos}`;
      })
      .join(' ou ');
    return {
      handled: true,
      action: 'disambiguation_needed',
      reply: `Encontrei mais do que um piloto correspondente na grelha: ${optionsText}. Qual deles queres que eu acompanhe?`,
    };
  }

  if (driverLookup.matches.length === 1) {
    const part = driverLookup.matches[0];
    targetMode = 'fixed_driver';
    boundCarIdx = part.carIdx;
    participantSignature = buildParticipantSignature(part);
    targetLabelPt = participantSignature.displayName;
  } else if (wantsRelativeAhead || wantsRelativeBehind) {
    // W07: Monitorização relativa dinâmica do piloto imediatamente à frente ou atrás
    targetMode = wantsRelativeAhead ? 'relative_ahead' : 'relative_behind';
    boundCarIdx = hasFreshLap
      ? findRelativeTargetCarIdx(state, targetMode)
      : null;
    const occPart =
      boundCarIdx !== null
        ? state.carParticipantsByIndex[boundCarIdx]
        : undefined;
    const occName =
      occPart &&
      occPart.sessionUID === state.sessionUID &&
      isUsableParticipantName(occPart.name, occPart)
        ? formatDriverDisplayName(occPart.name)
        : null;
    const occLap =
      boundCarIdx !== null ? state.carLapDataByIndex[boundCarIdx] : undefined;
    const occPos =
      occLap && occLap.carPosition >= 1 ? ` em P${occLap.carPosition}` : '';
    targetLabelPt =
      occName ||
      (targetMode === 'relative_ahead'
        ? 'o piloto da frente'
        : 'o piloto atrás');
    semanticsNotePt =
      targetMode === 'relative_ahead'
        ? occName
          ? ` (acompanhamento dinâmico de quem estiver imediatamente à frente; neste momento é ${occName}${occPos})`
          : ' (acompanhamento dinâmico de quem estiver imediatamente à frente)'
        : occName
        ? ` (acompanhamento dinâmico de quem estiver imediatamente atrás; neste momento é ${occName}${occPos})`
        : ' (acompanhamento dinâmico de quem estiver imediatamente atrás)';
  } else if (explicitPos !== null) {
    // W05: Piloto identificado por posição -> confirmar identidade e semântica explícita
    const playerLap = state.carLapDataByIndex[state.playerCarIndex];
    if (playerLap && playerLap.carPosition === explicitPos) {
      return {
        handled: true,
        action: 'not_found',
        reply: `Neste momento somos nós que estamos em P${explicitPos}; indica-me o adversário ou outra posição que queres acompanhar.`,
      };
    }
    const posCarIdx = hasFreshLap
      ? findFixedPositionCarIdx(state, explicitPos)
      : null;
    const posPart =
      posCarIdx !== null ? state.carParticipantsByIndex[posCarIdx] : undefined;
    const wantsPositionSlotExplicitly =
      /\b(posicao\s+p\d+|quem\s+estiver\s+em\s+p\d+|quem\s+estiver\s+na\s+lideranca)\b/.test(
        normMsg
      );

    if (
      !wantsPositionSlotExplicitly &&
      posCarIdx !== null &&
      posPart &&
      posPart.sessionUID === state.sessionUID &&
      isUsableParticipantName(posPart.name, posPart)
    ) {
      // Identifica o piloto real atualmente nessa posição e acompanha-o como piloto fixo com semântica explícita
      targetMode = 'fixed_driver';
      boundCarIdx = posCarIdx;
      participantSignature = buildParticipantSignature(posPart);
      targetLabelPt = participantSignature.displayName;
      semanticsNotePt = `, atualmente em P${explicitPos} (acompanhamento fixo neste piloto mesmo que mude de posição)`;
    } else {
      targetMode = 'fixed_position';
      fixedTargetPosition = explicitPos;
      boundCarIdx = posCarIdx;
      targetLabelPt = `o carro em P${explicitPos}`;
      semanticsNotePt = ` (acompanhamento fixo da posição P${explicitPos})`;
    }
  } else if (driverLookup.matchedPlayer) {
    return {
      handled: true,
      action: 'not_found',
      reply:
        'Esse nome corresponde ao nosso próprio carro. Indica-me o adversário que queres que eu monitorize.',
    };
  } else {
    // W03: Piloto inexistente ou sem lista de participantes -> nunca criar nem prometer monitorização!
    const missingName = driverLookup.unmatchedCandidateName
      ? formatDriverDisplayName(driverLookup.unmatchedCandidateName)
      : null;
    return {
      handled: true,
      action: 'not_found',
      reply: !hasFreshParticipants
        ? 'Ainda não tenho a lista de participantes desta sessão na telemetria, por isso não consigo criar essa monitorização agora.'
        : missingName
        ? `Não encontrei ${missingName} na lista de pilotos desta sessão; não criei nenhuma monitorização.`
        : 'Não consegui identificar qual o piloto adversário a monitorizar nesta sessão; não criei nenhuma monitorização.',
    };
  }

  // Analisa condições pedidas
  const parsedCond = parseWatchConditionsFromQuery(normMsg);
  if (parsedCond.unrecognizedSpecificCondition || parsedCond.conditions.length === 0) {
    return {
      handled: true,
      action: 'unsupported_condition',
      reply:
        'Não reconheci essa condição específica na telemetria de adversários e não criei nenhuma monitorização. Posso acompanhar entradas ou saídas das boxes, penalizações, proximidade em segundos, mudanças de posição ou abandono/desclassificação.',
    };
  }

  const wantsExplicitThresholdReplace =
    /\b(substitu(?:i|ir|a)|altera(?:r)?|muda(?:r)?|troca(?:r)?|atualiza(?:r)?)\s+(?:o\s+)?(?:limite|limiar|aviso\s+de\s+proximidade|proximidade)\b/.test(
      normMsg
    ) ||
    /\bem\s+vez\s+de\s+\d+(?:[.,]\d+)?\s*(?:segundos?|seg\b|s\b|decimos?)\b/.test(
      normMsg
    );

  const existingUserList = watchesByUser.get(userKey) ?? [];
  const activeUserWatches = existingUserList.filter(
    (w) =>
      w.sessionUID === state.sessionUID &&
      (w.status === 'active' || w.status === 'suspended')
  );

  // Deduplicação de pedidos repetidos (W28): reutiliza/atualiza monitorização existente para a mesma identidade!
  const duplicateWatch = activeUserWatches.find((w) => {
    if (w.targetMode !== targetMode) return false;
    if (targetMode === 'fixed_driver') {
      if (w.participantSignature && participantSignature) {
        // D13: Nunca fundir dois pilotos distintos que reutilizaram o mesmo carIdx!
        const sameId =
          w.participantSignature.driverId === participantSignature.driverId &&
          w.participantSignature.raceNumber === participantSignature.raceNumber &&
          w.participantSignature.normalizedName ===
            participantSignature.normalizedName;
        return sameId;
      }
      if (w.status === 'suspended' && w.suspendReason === 'participant_identity_changed') {
        return false;
      }
      return w.boundCarIdx === boundCarIdx;
    }
    if (targetMode === 'fixed_position') {
      return w.fixedTargetPosition === fixedTargetPosition;
    }
    return true; // relative_ahead / relative_behind
  });

  // Avalia baseline factual atual e verifica se uma condição única JÁ está cumprida (W20)!
  const baseline =
    hasFreshLap && boundCarIdx !== null
      ? buildBaselineForCar(boundCarIdx, state, nowMs)
      : null;

  const alreadyMetInfo = evaluateConditionAlreadyMetAtCreation(
    parsedCond.conditions,
    baseline,
    targetLabelPt
  );

  // Se é notificação única e já está cumprida neste momento (W20):
  // Comunica o estado atual de forma explícita sem gerar evento falso futuro!
  if (
    alreadyMetInfo.allSingleConditionsAlreadyMet &&
    !parsedCond.continuous &&
    !wantsExplicitThresholdReplace
  ) {
    return {
      handled: true,
      action: 'already_met_completed',
      reply: `${alreadyMetInfo.currentStateTextPt} Como a condição já está verificada neste momento, não criei um aviso futuro pendente.`,
    };
  }

  const alertsDisabledTail = state.alertsEnabled
    ? ''
    : ' Atenção: os alertas automáticos de rádio estão desativados, pelo que não vou emitir avisos por voz até os reativares.';

  // Se já existe watcher para a mesma identidade (W28, P2-03, C11, C15):
  // distingue explicitamente substituição de limiar vs acréscimo de nova condição!
  if (duplicateWatch) {
    let addedNewCondition = false;
    let replacedProximityThresholds: number[] = [];
    let newReplacedThreshold: number | null = null;
    const hadExistingProximity = duplicateWatch.conditions.some(
      (c) => !c.completed && c.kind === 'proximity_below'
    );

    for (const newC of parsedCond.conditions) {
      if (
        newC.kind === 'proximity_below' &&
        typeof newC.thresholdSec === 'number' &&
        wantsExplicitThresholdReplace &&
        hadExistingProximity
      ) {
        const oldProx = duplicateWatch.conditions.filter(
          (c) => !c.completed && c.kind === 'proximity_below'
        );
        replacedProximityThresholds = oldProx
          .map((c) => c.thresholdSec)
          .filter((v): v is number => typeof v === 'number');
        const preserveContinuous =
          newC.continuous || oldProx.some((c) => c.continuous);
        duplicateWatch.conditions = duplicateWatch.conditions.filter(
          (c) => !(c.kind === 'proximity_below' && !c.completed)
        );
        newC.continuous = preserveContinuous;
        if (
          baseline &&
          baseline.gapToPlayerSec !== null &&
          baseline.gapToPlayerSec <= newC.thresholdSec &&
          preserveContinuous
        ) {
          newC.proximityTriggeredLocked = true;
        }
        duplicateWatch.conditions.push(newC);
        newReplacedThreshold = newC.thresholdSec;
        continue;
      }

      const sameCond = duplicateWatch.conditions.find(
        (c) =>
          !c.completed &&
          c.kind === newC.kind &&
          (c.kind !== 'proximity_below' ||
            (typeof c.thresholdSec === 'number' &&
              typeof newC.thresholdSec === 'number' &&
              Math.abs(c.thresholdSec - newC.thresholdSec) <= 0.05))
      );
      if (
        !sameCond &&
        duplicateWatch.conditions.length <
          OPPONENT_WATCH_LIMITS.maxConditionsPerWatch
      ) {
        if (
          newC.kind === 'proximity_below' &&
          typeof newC.thresholdSec === 'number' &&
          baseline &&
          baseline.gapToPlayerSec !== null &&
          baseline.gapToPlayerSec <= newC.thresholdSec &&
          newC.continuous
        ) {
          newC.proximityTriggeredLocked = true;
        }
        duplicateWatch.conditions.push(newC);
        addedNewCondition = true;
      }
    }
    duplicateWatch.updatedAtMs = nowMs;
    if (baseline) {
      duplicateWatch.baseline = baseline;
      duplicateWatch.status = 'active';
      duplicateWatch.suspendReason = null;
    }
    recomputeActiveWatchCount();

    const prefix = alreadyMetInfo.currentStateTextPt
      ? `${alreadyMetInfo.currentStateTextPt} `
      : '';
    if (newReplacedThreshold !== null) {
      const oldTxt = replacedProximityThresholds
        .map((s) => formatSecNaturalPt(s))
        .join(' e ');
      return {
        handled: true,
        action: 'updated',
        watchId: duplicateWatch.id,
        reply: `${prefix}Substituí o limite de proximidade de ${targetLabelPt}${semanticsNotePt} de ${oldTxt} para ${formatSecNaturalPt(newReplacedThreshold)}.${alertsDisabledTail}`,
      };
    }
    return {
      handled: true,
      action: 'updated',
      watchId: duplicateWatch.id,
      reply: addedNewCondition
        ? `${prefix}Acrescentei ${parsedCond.summaryPt} à monitorização de ${targetLabelPt}${semanticsNotePt} (mantendo as condições anteriores).${alertsDisabledTail}`
        : `${prefix}Já estou a acompanhar ${targetLabelPt}${semanticsNotePt} (${parsedCond.summaryPt}).${alertsDisabledTail}`,
    };
  }

  // W29: Limite máximo de monitorizações simultâneas respeitado
  if (activeUserWatches.length >= OPPONENT_WATCH_LIMITS.maxActivePerUser) {
    return {
      handled: true,
      action: 'limit_reached',
      reply: `Já atingi o limite máximo de ${OPPONENT_WATCH_LIMITS.maxActivePerUser} monitorizações simultâneas nesta sessão. Cancela uma monitorização existente antes de adicionar ${targetLabelPt}.`,
    };
  }

  // Limite máximo de utilizadores em memória
  if (!watchesByUser.has(userKey) && watchesByUser.size >= OPPONENT_WATCH_LIMITS.maxUsers) {
    const oldestKey = watchesByUser.keys().next().value;
    if (oldestKey) watchesByUser.delete(oldestKey);
  }

  // Determina estado inicial honesto (operacional vs criado mas suspenso — Secção 8)
  const initialStatus: OpponentWatchStatus = baseline ? 'active' : 'suspended';
  const initialSuspendReason: OpponentWatchSuspendReason | null = baseline
    ? null
    : boundCarIdx === null &&
      (targetMode === 'relative_ahead' || targetMode === 'relative_behind')
    ? 'relative_slot_empty'
    : 'awaiting_telemetry';

  // Se uma condição contínua de proximidade já começa dentro do seu próprio limiar, arma o lock apenas nesse limiar
  if (baseline && baseline.gapToPlayerSec !== null) {
    for (const c of parsedCond.conditions) {
      if (
        c.kind === 'proximity_below' &&
        typeof c.thresholdSec === 'number' &&
        c.continuous &&
        baseline.gapToPlayerSec <= c.thresholdSec
      ) {
        c.proximityTriggeredLocked = true;
      }
    }
  }

  // CRIAÇÃO REAL DO ESTADO ANTES DE CONFIRMAR (W01, W02 — REGRA ABSOLUTA!)
  watchSeq += 1;
  const newWatch: OpponentWatchEntry = {
    id: `ow_${watchSeq}`,
    userKey,
    sessionUID: state.sessionUID,
    targetMode,
    boundCarIdx,
    participantSignature,
    fixedTargetPosition,
    targetLabelPt,
    conditions: parsedCond.conditions,
    status: initialStatus,
    suspendReason: initialSuspendReason,
    continuous: parsedCond.continuous,
    createdAtMs: nowMs,
    createdFrameIdentifier: state.frameIdentifier >>> 0,
    updatedAtMs: nowMs,
    completedAtMs: null,
    completedFrameIdentifier: null,
    baseline,
    lastEventTextPt: null,
    lastEventAtMs: null,
    recentEvents: [],
  };

  existingUserList.push(newWatch);
  // Mantém a lista do utilizador limitada (remove cancelados/concluídos antigos acima de 20)
  if (existingUserList.length > 20) {
    const idxOld = existingUserList.findIndex(
      (w) => w.status === 'cancelled' || w.status === 'completed'
    );
    if (idxOld >= 0) existingUserList.splice(idxOld, 1);
  }
  watchesByUser.set(userKey, existingUserList);
  recomputeActiveWatchCount();

  // Monta confirmação honesta refletindo exatamente o estado real criado
  const alreadyNote = alreadyMetInfo.currentStateTextPt
    ? `${alreadyMetInfo.currentStateTextPt} `
    : '';
  const statusNote =
    initialStatus === 'suspended'
      ? ` A monitorização foi criada mas está temporariamente suspensa (${formatSuspendReasonPt(initialSuspendReason)}) até receber dados válidos.`
      : '';
  const voiceActionPhrase = state.alertsEnabled
    ? `Aviso-te se houver ${parsedCond.summaryPt}.`
    : `Monitorização registada para ${parsedCond.summaryPt}, mas os alertas de rádio automáticos estão desativados — não vou emitir avisos por voz até os reativares.`;

  const isGeneral =
    parsedCond.conditions.length === 1 &&
    parsedCond.conditions[0].kind === 'general';
  const mainConfirmation = isGeneral
    ? `Estou atento a ${targetLabelPt}${semanticsNotePt}. ${voiceActionPhrase}`
    : `Monitorização ativa para ${targetLabelPt}${semanticsNotePt}. ${voiceActionPhrase}`;

  return {
    handled: true,
    action: alreadyMetInfo.currentStateTextPt
      ? 'already_met_and_created'
      : 'created',
    watchId: newWatch.id,
    reply: `${alreadyNote}${mainConfirmation}${statusNote}`.trim(),
  };
}

function evaluateConditionAlreadyMetAtCreation(
  conditions: OpponentWatchConditionState[],
  baseline: OpponentWatchBaseline | null,
  targetLabelPt: string
): {
  allSingleConditionsAlreadyMet: boolean;
  proximityAlreadyWithinThreshold: boolean;
  currentStateTextPt: string;
} {
  if (!baseline) {
    return {
      allSingleConditionsAlreadyMet: false,
      proximityAlreadyWithinThreshold: false,
      currentStateTextPt: '',
    };
  }

  const notes: string[] = [];
  let metCount = 0;
  let proximityAlreadyWithinThreshold = false;

  for (const c of conditions) {
    if (
      c.kind === 'pit_entry' &&
      (baseline.pitStatus === 1 || baseline.pitStatus === 2)
    ) {
      metCount += 1;
      notes.push(
        `${targetLabelPt} já está ${baseline.pitStatus === 2 ? 'na box' : 'no pit lane'} neste momento.`
      );
    } else if (
      c.kind === 'proximity_below' &&
      typeof c.thresholdSec === 'number' &&
      baseline.gapToPlayerSec !== null &&
      baseline.gapToPlayerSec <= c.thresholdSec
    ) {
      metCount += 1;
      proximityAlreadyWithinThreshold = true;
      const sideTxt =
        baseline.relativeSide === 'ahead'
          ? 'à nossa frente'
          : baseline.relativeSide === 'behind'
          ? 'atrás de nós'
          : 'de nós';
      notes.push(
        `Neste momento ${targetLabelPt} já está a ${formatGapPt(baseline.gapToPlayerSec)} segundos ${sideTxt}.`
      );
    } else if (
      c.kind === 'terminal_state' &&
      baseline.resultStatus !== null &&
      baseline.resultStatus >= 3
    ) {
      metCount += 1;
      notes.push(
        baseline.resultStatus === 3
          ? `${targetLabelPt} já terminou a corrida.`
          : baseline.resultStatus === 4
          ? `${targetLabelPt} já abandonou a corrida.`
          : baseline.resultStatus === 5
          ? `${targetLabelPt} já foi desclassificado.`
          : baseline.resultStatus === 6
          ? `${targetLabelPt} já ficou sem classificação.`
          : `${targetLabelPt} já se retirou da corrida.`
      );
    }
  }

  return {
    allSingleConditionsAlreadyMet:
      conditions.length > 0 && metCount === conditions.length,
    proximityAlreadyWithinThreshold,
    currentStateTextPt: notes.join(' '),
  };
}

function formatConditionShortPt(c: OpponentWatchConditionState): string {
  switch (c.kind) {
    case 'general':
      return 'acompanhamento geral';
    case 'pit_entry':
      return 'entrada nas boxes';
    case 'pit_exit':
      return 'saída das boxes';
    case 'pit_activity':
      return 'boxes';
    case 'penalty_change':
      return 'penalizações';
    case 'proximity_below':
      return `proximidade < ${formatSecNaturalPt(c.thresholdSec ?? 1)}`;
    case 'position_change':
      return 'posição';
    case 'terminal_state':
      return 'estado terminal';
  }
}

function formatSuspendReasonPt(
  reason: OpponentWatchSuspendReason | null
): string {
  switch (reason) {
    case 'post_flashback_pending':
      return 'a aguardar telemetria pós-Flashback';
    case 'participant_identity_changed':
      return 'identidade do piloto alterada no slot';
    case 'relative_slot_empty':
      return 'sem carro nessa posição relativa';
    default:
      return 'a aguardar telemetria fresca';
  }
}

// ============================================================================
// CONTEXTO COMPACTO GEMINI E GUARDA CONTRA FALSAS PROMESSAS (Secção 17 & W41)
// ============================================================================

export function buildOpponentWatchesLlmContextLine(
  state: F1LiveTelemetryState,
  userKey = 'default'
): string {
  const key = normalizeUserKey(userKey);
  const userList = (watchesByUser.get(key) ?? []).filter(
    (w) =>
      w.sessionUID === state.sessionUID &&
      (w.status === 'active' ||
        w.status === 'suspended' ||
        (w.status === 'completed' && w.lastEventTextPt))
  );

  if (userList.length === 0) {
    return '[Monitorizações de Adversários (INT-03)]: NENHUMA monitorização ativa registada. É ESTRITAMENTE PROIBIDO afirmar que estás atento a um piloto, que criaste um aviso futuro ou que vais avisar quando algo acontecer; só o motor determinístico pode criar monitorizações. Usa sempre "carro" e nunca "monolugar".';
  }

  const items = userList.slice(0, OPPONENT_WATCH_LIMITS.maxActivePerUser).map((w) => {
    const condTxt = w.conditions.map((c) => formatConditionShortPt(c)).join('+');
    const dataAvail = w.baseline ? 'dados_ok' : 'a_aguardar_dados';
    const lastEv = w.lastEventTextPt ? ` | último: "${w.lastEventTextPt}"` : '';
    return `${w.targetLabelPt} (${w.targetMode}, ${condTxt}, estado=${w.status}, ${dataAvail}${lastEv})`;
  });

  const alertsNote = state.alertsEnabled
    ? 'alertas_voz=ATIVOS'
    : 'alertas_voz=DESATIVADOS (não prometer avisos por voz)';

  return `[Monitorizações de Adversários (INT-03) — ${alertsNote}]: ${items.join(' ; ')}. NÃO inventes monitorizações fora desta lista nem prometas condições não suportadas (ritmo/desgaste/danos de adversários). Usa sempre "carro" e nunca "monolugar".`;
}

/**
 * Deteta promessas diretas e indiretas de monitorização futura F1 numa resposta LLM (Bloco B, P1-03, B09).
 */
export function promisesFutureOpponentWatchInLlmReply(rawReply: string): boolean {
  const norm = normalizeText(rawReply);
  if (!norm) return false;
  return /\b(?:(?:vou|irei|fico\s+a|estou\s+a|continuo\s+a)\s+(?:avisa|notifica|alerta|monitoriza|vigia|acompanha)(?:r(?:-?te)?|-(?:lo|la|los|las))|(?:estou|fico|vou\s+ficar|mantenho(?:-?me)?)\s+(?:atento|de\s+olho)\b|(?:eu\s+)?(?:aviso|notifico|alerto|digo|informo|chamo)(?:-?te)?(?:\s+(?:pelo\s+radio|no\s+radio|por\s+voz|aqui|logo|imediatamente)){0,2}\s+(?:assim\s+que|logo\s+que|quando|se|caso)\b|deixo(?:-?te)?\s+avisad[oa]\b|fica\s+descansad[oa].*(?:aviso|avisar|digo|atento)|(?:se|quando|assim\s+que|logo\s+que)\s+(?:isso\s+)?(?:acontecer|entrar|sair|receber|levar|baixar|descer|ficar|mudar|abandonar|subir|cair|desistir|terminar).{0,35}\b(?:aviso|digo|notifico|alerto|informo)(?:-?te)?\b|vou\s+monitorizar\s+(?:a\s+evolucao|o\s+|a\s+|os\s+|as\s+)|podes\s+deixar\s+(?:isso\s+)?comigo\b|(?:alerta|monitorizacao|acompanhamento)\s+(?:automatic[oa]\s+)?(?:criad[oa]|ativad[oa]|configurad[oa]|iniciad[oa]|ativ[oa])\b)\b/.test(
    norm
  );
}

/**
 * Permite respostas puramente factuais que descrevem uma monitorização realmente suspensa (B11),
 * desde que NÃO façam promessas de acompanhamento ativo nem de avisos futuros operacionais.
 */
export function isFactualSuspendedWatchReportPt(
  rawReply: string,
  state: F1LiveTelemetryState,
  userKey = 'default'
): boolean {
  const norm = normalizeText(rawReply);
  if (!/\bsuspens[oa]s?\b/.test(norm)) return false;
  if (promisesFutureOpponentWatchInLlmReply(rawReply)) return false;
  if (!state.sessionUID) return false;

  const key = normalizeUserKey(userKey);
  const suspendedWatches = (watchesByUser.get(key) ?? []).filter(
    (w) => w.sessionUID === state.sessionUID && w.status === 'suspended'
  );
  if (suspendedWatches.length === 0) return false;

  const mentionedDrivers = resolveParticipantsMentionedInWatchQuery(norm, state);
  if (mentionedDrivers.matches.length > 0) {
    return mentionedDrivers.matches.every((part) =>
      suspendedWatches.some(
        (w) =>
          w.participantSignature &&
          isSameParticipantIdentity(w.participantSignature, part)
      )
    );
  }
  // Também permite correspondência pelo nome registado na monitorização suspensa (ex.: após troca de identidade no slot!)
  const padded = ` ${normalizeLookupToken(rawReply)} `;
  const anySuspendedNameMatch = suspendedWatches.some((w) => {
    if (!w.participantSignature) return false;
    const nf = w.participantSignature.normalizedName;
    const tokens = nf.split(' ').filter((t) => t.length >= 3);
    return (
      (nf.length >= 3 && padded.includes(` ${nf} `)) ||
      tokens.some((tok) => padded.includes(` ${tok} `))
    );
  });
  return anySuspendedNameMatch || /\bmonitorizacao\b/.test(norm);
}

interface ParsedPromisedWatchConditions {
  hasExplicitCondition: boolean;
  proximityThresholdsSec: number[];
  mentionsGenericProximity: boolean;
  pitEntry: boolean;
  pitExit: boolean;
  pitBoth: boolean;
  penalty: boolean;
  position: boolean;
  terminal: boolean;
}

function extractPromisedWatchConditionsFromClause(
  normClause: string
): ParsedPromisedWatchConditions {
  const proximityThresholdsSec = parseAllProximityThresholdsSecPt(normClause);
  const mentionsGenericProximity =
    proximityThresholdsSec.length === 0 &&
    /\b(aproximar|chegar\s+perto|encostar|distancia\s+(?:baixar|diminuir|ficar\s+curta)|gap\s+baixar)\b/.test(
      normClause
    );

  const hasCombinedPit =
    /\b(entrar\s+(?:ou|e)\s+sair\s+d[ao]s?\s+box(?:es)?|entradas?\s+(?:e|ou)\s+saidas?\s+d[ao]s?\s+box(?:es)?)\b/.test(
      normClause
    );
  const pitEntry =
    hasCombinedPit ||
    /\b(entrar\s+n[ao]s?\s+box(?:es)?|entrada\s+n[ao]s?\s+box(?:es)?|parar\s+n[ao]s?\s+box(?:es)?|for\s+(?:as|a)\s+box(?:es)?|fizer\s+(?:uma\s+)?paragem|entrar\s+no\s+pit|pit\s*stop)\b/.test(
      normClause
    );
  const pitExit =
    hasCombinedPit ||
    /\b(sair\s+d[ao]s?\s+box(?:es)?|saida\s+d[ao]s?\s+box(?:es)?|sair\s+do\s+pit|regressar\s+a\s+pista)\b/.test(
      normClause
    );
  const pitBoth = pitEntry && pitExit;
  const penalty =
    /\b(penaliza(?:cao|coes)|penalidade(?:s)?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|sancao|sancoes)\b/.test(
      normClause
    );
  const position =
    /\b(mudar\s+de\s+posicao|mudanca(?:s)?\s+de\s+posicao|perder\s+posicao|ganhar\s+posicao|subir\s+de\s+posicao|cair\s+de\s+posicao|ultrapassar|for\s+ultrapassado)\b/.test(
      normClause
    );
  const terminal =
    /\b(abandonar|abandono|desistir|desclassificado|desclassificacao|terminar\s+a\s+corrida|dnf|dsq|sem\s+classificacao|retirar(?:-?se)?)\b/.test(
      normClause
    );

  const hasExplicitCondition =
    proximityThresholdsSec.length > 0 ||
    mentionsGenericProximity ||
    pitEntry ||
    pitExit ||
    penalty ||
    position ||
    terminal;

  return {
    hasExplicitCondition,
    proximityThresholdsSec,
    mentionsGenericProximity,
    pitEntry,
    pitExit,
    pitBoth,
    penalty,
    position,
    terminal,
  };
}

function doesWatchSatisfyPromisedConditions(
  w: OpponentWatchEntry,
  req: ParsedPromisedWatchConditions
): boolean {
  const activeConds = w.conditions.filter((c) => !c.completed);
  if (activeConds.length === 0) return false;

  const hasGeneral = activeConds.some((c) => c.kind === 'general');

  if (req.proximityThresholdsSec.length > 0) {
    // Um limiar explícito (ex.: 5s) só é satisfeito por uma condição proximity_below com limiar compatível (±0.05s)
    // Nunca validado por um limiar diferente (1s vs 5s — B03) nem por watcher general!
    for (const th of req.proximityThresholdsSec) {
      const ok = activeConds.some(
        (c) =>
          c.kind === 'proximity_below' &&
          typeof c.thresholdSec === 'number' &&
          Math.abs(c.thresholdSec - th) <= 0.05
      );
      if (!ok) return false;
    }
  } else if (req.mentionsGenericProximity) {
    const ok = activeConds.some(
      (c) => c.kind === 'proximity_below' || c.kind === 'general'
    );
    if (!ok) return false;
  }

  if (req.pitBoth) {
    const ok =
      hasGeneral ||
      activeConds.some((c) => c.kind === 'pit_activity') ||
      (activeConds.some((c) => c.kind === 'pit_entry') &&
        activeConds.some((c) => c.kind === 'pit_exit'));
    if (!ok) return false;
  } else if (req.pitEntry) {
    const ok =
      hasGeneral ||
      activeConds.some(
        (c) => c.kind === 'pit_entry' || c.kind === 'pit_activity'
      );
    if (!ok) return false;
  } else if (req.pitExit) {
    const ok =
      hasGeneral ||
      activeConds.some(
        (c) => c.kind === 'pit_exit' || c.kind === 'pit_activity'
      );
    if (!ok) return false;
  }

  if (req.penalty) {
    const ok =
      hasGeneral || activeConds.some((c) => c.kind === 'penalty_change');
    if (!ok) return false;
  }

  if (req.position) {
    const ok =
      hasGeneral || activeConds.some((c) => c.kind === 'position_change');
    if (!ok) return false;
  }

  if (req.terminal) {
    const ok =
      hasGeneral || activeConds.some((c) => c.kind === 'terminal_state');
    if (!ok) return false;
  }

  return true;
}

function matchWatchesForTextTarget(
  normText: string,
  activeWatches: OpponentWatchEntry[],
  state: F1LiveTelemetryState
): {
  hasExplicitTarget: boolean;
  matchingWatches: OpponentWatchEntry[];
  unmatchedDriverMentioned?: boolean;
} {
  const padded = ` ${normalizeLookupToken(normText)} `;

  // 1. Pilotos presentes na grelha mencionados no texto
  const resolvedDrivers = resolveParticipantsMentionedInWatchQuery(normText, state);
  if (resolvedDrivers.matches.length > 0) {
    // Se uma única cláusula mencionar múltiplos pilotos, TODOS devem ter monitorização ativa correspondente!
    const perDriverMatches = resolvedDrivers.matches.map((part) =>
      activeWatches.filter(
        (w) =>
          w.targetMode === 'fixed_driver' &&
          w.participantSignature !== null &&
          isSameParticipantIdentity(w.participantSignature, part)
      )
    );
    const anyMissing = perDriverMatches.some((list) => list.length === 0);
    if (anyMissing) {
      return {
        hasExplicitTarget: true,
        matchingWatches: [],
        unmatchedDriverMentioned: true,
      };
    }
    const flattened = Array.from(new Set(perDriverMatches.flat()));
    return { hasExplicitTarget: true, matchingWatches: flattened };
  }

  // 2. Pilotos mencionados pelo nome de uma monitorização ativa (fallback se Participants ainda não refrescou)
  const matchedByWatchName = activeWatches.filter((w) => {
    if (!w.participantSignature) return false;
    const nf = w.participantSignature.normalizedName;
    const tokens = nf.split(' ').filter((t) => t.length >= 3);
    return (
      (nf.length >= 3 && padded.includes(` ${nf} `)) ||
      tokens.some((tok) => padded.includes(` ${tok} `))
    );
  });
  if (matchedByWatchName.length > 0) {
    return { hasExplicitTarget: true, matchingWatches: matchedByWatchName };
  }

  // 3. Alvo relativo explícito
  if (
    /\b((?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:da\s+frente|a\s+(?:(?:minha|nossa)\s+)?frente)|quem\s+esta\s+(?:imediatamente\s+)?a\s+(?:(?:minha|nossa)\s+)?frente)\b/.test(
      normText
    )
  ) {
    return {
      hasExplicitTarget: true,
      matchingWatches: activeWatches.filter((w) => w.targetMode === 'relative_ahead'),
    };
  }
  if (
    /\b((?:piloto|carro|adversario)\s+(?:imediatamente\s+)?(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?)|quem\s+esta\s+(?:imediatamente\s+)?atras(?:\s+de\s+(?:mim|nos))?)\b/.test(
      normText
    )
  ) {
    return {
      hasExplicitTarget: true,
      matchingWatches: activeWatches.filter((w) => w.targetMode === 'relative_behind'),
    };
  }

  // 4. Posição fixa explícita (P1, P2, líder)
  const posTarget = parseExplicitPositionTargetPt(normText);
  if (posTarget !== null) {
    return {
      hasExplicitTarget: true,
      matchingWatches: activeWatches.filter(
        (w) =>
          w.targetMode === 'fixed_position' && w.fixedTargetPosition === posTarget
      ),
    };
  }

  // 5. Nome próprio não existente na grelha
  if (resolvedDrivers.unmatchedCandidateName) {
    return { hasExplicitTarget: true, matchingWatches: [] };
  }

  return { hasExplicitTarget: false, matchingWatches: [] };
}

/**
 * Usado por `guardF1StrategicLlmReply` (Bloco B, P1-03, B01–B16):
 * Validação semântica rigorosa por cláusula — verifica userKey, sessionUID, estado estritamente `active`,
 * identidade do alvo (incluindo contexto pronominal via `userMessage`), condição registada,
 * limiar de proximidade exato (±0.05s), rejeição de condições não suportadas (mesmo com watcher `general`)
 * e política de `alertsEnabled`.
 */
export function hasMatchingRealOpponentWatchForLlmReply(
  rawReply: string,
  state: F1LiveTelemetryState,
  userKey = 'default',
  userMessage = ''
): boolean {
  if (
    !state.sessionUID ||
    state.sessionLifecycleState === 'INACTIVE' ||
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  ) {
    return false;
  }

  const key = normalizeUserKey(userKey);
  // Estritamente `active`: NUNCA validar promessas operacionais para watchers suspensos, cancelados ou concluídos! (B04, B05, B06)
  const activeWatches = (watchesByUser.get(key) ?? []).filter(
    (w) =>
      w.userKey === key &&
      w.sessionUID === state.sessionUID &&
      w.status === 'active'
  );
  if (activeWatches.length === 0) {
    return false;
  }

  const normFull = normalizeText(rawReply);
  const normUser = normalizeText(userMessage);

  // B12: Se os alertas de rádio estiverem desativados, qualquer promessa de comunicação sonora sem ressalva explícita é bloqueada!
  if (
    !state.alertsEnabled &&
    /\b(aviso(?:-?te)?|vou\s+avisar|notifico|alerto|digo(?:-?te)?|deixo(?:-?te)?\s+avisad[oa]|chamo(?:-?te)?|podes\s+deixar\s+(?:isso\s+)?comigo)\b/.test(
      normFull
    ) &&
    !/\b(desativad|sem\s+avisos\s+por\s+voz|nao\s+vou\s+emitir)\b/.test(normFull)
  ) {
    return false;
  }

  // B02 / B16: Condições não suportadas (desgaste/temp pneus, danos, combustível, ERS, DRS, ritmo) NUNCA são validadas,
  // mesmo quando existe um watcher `general` ativo!
  const explicitRefusalFull =
    /\b(nao\s+(?:consigo|posso)\s+(?:monitorizar|acompanhar)|indisponivel|nao\s+disponibiliza)\b/.test(
      normFull
    );
  if (
    detectUnsupportedOpponentWatchConditionPt(normFull) !== null &&
    !explicitRefusalFull
  ) {
    return false;
  }
  if (
    normUser &&
    detectUnsupportedOpponentWatchConditionPt(normUser) !== null &&
    !explicitRefusalFull
  ) {
    return false;
  }

  // Dividir em frases e expandir TODAS as cláusulas coordenadas dependentes do mesmo verbo promissor (B13, HF02 Correção 02)
  // Ex.: "Aviso-te quando o Hadjar entrar nas boxes e quando o Leclerc receber uma penalização."
  // Ex.: "Aviso-te quando o Hadjar entrar nas boxes, ou se o Leclerc receber penalização, bem como quando o Norris abandonar."
  const rawSentences = String(rawReply || '')
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const coordinatedSplitRe =
    /(?:,\s*|\s+)(?:(?:e|ou)\s+(?:tamb[eé]m\s+)?(?=(?:quando|se|caso|assim\s+que|logo\s+que|sempre\s+que|aviso(?:-?te)?|vou\s+(?:avisar|ficar|monitorizar|acompanhar|notificar|alertar)|irei\s+|notifico|alerto|digo(?:-?te)?|informo(?:-?te)?|fico\s+(?:atento|de\s+olho)|estou\s+(?:atento|de\s+olho)|(?:o|a)\s+[a-z\u00C0-\u00FF]{2,}))|bem\s+como\s+(?:(?:quando|se|caso)\s+)?|tamb[eé]m\s+(?=(?:quando|se|caso|assim\s+que|logo\s+que)))|,\s+(?:tamb[eé]m\s+)?(?=(?:quando|se|caso|assim\s+que|logo\s+que|sempre\s+que|aviso(?:-?te)?|vou\s+(?:avisar|ficar|monitorizar|acompanhar|notificar|alertar)|notifico|alerto|digo(?:-?te)?|fico\s+(?:atento|de\s+olho)|receber|levar|sofrer|entrar|sair|estiver|ficar|baixar|passar|abandonar|desistir|mudar|trocar|colocar|montar|perder|ganhar|ultrapassar|(?:o|a)\s+[a-z\u00C0-\u00FF]{2,}))/i;

  const clausesToValidate: string[] = [];
  for (const s of rawSentences) {
    if (!promisesFutureOpponentWatchInLlmReply(s)) continue;
    const parts = s
      .split(coordinatedSplitRe)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const part of parts) {
      const normPart = normalizeText(part);
      // Ignora apenas partículas iniciais de confirmação pura sem alvo nem condição (ex.: "Entendido, aviso-te...")
      if (
        parts.length > 1 &&
        /^(?:entendido|certo|ok|claro|sim|com\s+certeza|chefe|combinado|perfeito|feito)$/.test(
          normPart
        )
      ) {
        continue;
      }
      clausesToValidate.push(part);
    }
  }
  if (clausesToValidate.length === 0) {
    clausesToValidate.push(rawReply);
  }

  const userTargetMatch = normUser
    ? matchWatchesForTextTarget(normUser, activeWatches, state)
    : { hasExplicitTarget: false, matchingWatches: [] };
  const userConditions = normUser
    ? extractPromisedWatchConditionsFromClause(normUser)
    : null;

  let lastMatchedWatch: OpponentWatchEntry | null = null;
  let validatedCount = 0;

  for (const clause of clausesToValidate) {
    const normClause = normalizeText(clause);
    if (!normClause) continue;

    // Se a cláusula menciona condição não suportada sem recusa explícita -> rejeitar!
    if (
      detectUnsupportedOpponentWatchConditionPt(normClause) !== null &&
      !/\b(nao\s+(?:consigo|posso)|indisponivel|nao\s+disponibiliza)\b/.test(
        normClause
      )
    ) {
      return false;
    }

    // 1. Resolver candidatos de monitorização para o alvo desta cláusula
    const clauseTarget = matchWatchesForTextTarget(
      normClause,
      activeWatches,
      state
    );
    let candidateWatches: OpponentWatchEntry[] = [];

    if (clauseTarget.hasExplicitTarget) {
      candidateWatches = clauseTarget.matchingWatches;
    } else if (lastMatchedWatch) {
      candidateWatches = [lastMatchedWatch];
    } else if (userTargetMatch.hasExplicitTarget) {
      // B14: Referência pronominal ("nele", "acompanhá-lo") herda o piloto/alvo do turno do utilizador;
      // se o piloto referido pelo utilizador NÃO estiver monitorizado, `matchingWatches` será [] e rejeita!
      candidateWatches = userTargetMatch.matchingWatches;
    } else if (activeWatches.length === 1) {
      candidateWatches = [activeWatches[0]];
    } else {
      candidateWatches = activeWatches;
    }

    if (candidateWatches.length === 0) {
      return false;
    }

    // 2. Resolver condições prometidas na cláusula (ou herdadas do turno do utilizador se a promessa for indireta/genérica)
    let reqConds = extractPromisedWatchConditionsFromClause(normClause);
    if (
      !reqConds.hasExplicitCondition &&
      userConditions &&
      userConditions.hasExplicitCondition
    ) {
      reqConds = userConditions;
    }

    // 3. Validar se existe uma monitorização ativa real que satisfaça alvo + todas as condições + limiar exato
    const matchedWatch = candidateWatches.find((w) =>
      doesWatchSatisfyPromisedConditions(w, reqConds)
    );
    if (!matchedWatch) {
      return false;
    }

    lastMatchedWatch = matchedWatch;
    validatedCount += 1;
  }

  return validatedCount > 0;
}

/**
 * Fallback factual conservador baseado exclusivamente nas monitorizações reais do utilizador (Secção 11).
 * Nunca cria watchers nem promete condições não registadas ou indisponíveis.
 */
export function buildFactualOpponentWatchGuardFallbackPt(
  state: F1LiveTelemetryState,
  userKey = 'default',
  userMessage = ''
): string | null {
  const normUser = normalizeText(userMessage);
  const unsupportedReason = normUser
    ? detectUnsupportedOpponentWatchConditionPt(normUser)
    : null;

  const key = normalizeUserKey(userKey);
  const realWatches = state.sessionUID
    ? (watchesByUser.get(key) ?? []).filter(
        (w) =>
          w.sessionUID === state.sessionUID &&
          (w.status === 'active' || w.status === 'suspended')
      )
    : [];

  const alertsDisabledNote =
    !state.alertsEnabled
      ? ' Os alertas automáticos de rádio por voz estão desativados neste momento.'
      : '';

  if (unsupportedReason) {
    if (realWatches.length > 0) {
      const summary = realWatches
        .map(
          (w) =>
            `${w.targetLabelPt} [${w.conditions.map((c) => formatConditionShortPt(c)).join(', ')} — ${w.status === 'suspended' ? 'suspensa' : 'ativa'}]`
        )
        .join('; ');
      return `${unsupportedReason} Monitorizações realmente registadas neste momento: ${summary}.${alertsDisabledNote}`;
    }
    return `${unsupportedReason}${alertsDisabledNote}`;
  }

  if (realWatches.length > 0) {
    const summary = realWatches
      .map((w) => {
        const conds = w.conditions
          .filter((c) => !c.completed)
          .map((c) => formatConditionShortPt(c))
          .join(', ');
        const stateTxt =
          w.status === 'suspended'
            ? `suspensa: ${formatSuspendReasonPt(w.suspendReason)}`
            : 'ativa';
        return `${w.targetLabelPt} [${conds || 'sem condições ativas'} — ${stateTxt}]`;
      })
      .join('; ');
    return `Neste momento apenas tenho registadas estas monitorizações: ${summary}. Não posso prometer avisos para outros pilotos, condições ou limites fora dessa lista.${alertsDisabledNote}`;
  }

  return null;
}

