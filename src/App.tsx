import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  MicOff,
  Radio,
  Volume2,
  VolumeX,
  Settings,
  Send,
  ShieldCheck,
  Eye,
  EyeOff,
  Cpu,
  Filter,
  LayoutGrid,
  Sparkles,
  Maximize2,
  Minimize2,
  Keyboard,
  AlertTriangle,
  Check,
  X,
} from 'lucide-react';
import { ensureJarvisSession, jarvisFetch } from './services/jarvisAuthFetch';
import { applyTaskVoiceAction, type TaskVoiceAction } from './taskVoiceResponsePt';
import {
  INITIAL_QUICK_LAUNCH_ITEMS,
  INITIAL_ROUTINES,
  INITIAL_HOLOGRAPHIC_PANEL,
  INITIAL_TIMERS,
  INITIAL_TASKS,
  INITIAL_CHAT_HISTORY,
  INITIAL_SYSTEM_LOGS,
  INITIAL_EVOLUTIONARY_MEMORIES,
  HOLOGRAPHIC_VOICE_PROMPTS,
} from './data/jarvisCatalogPtBr';
import {
  QuickLaunchItem,
  PcRoutine,
  HolographicPanelData,
  HudTimer,
  HudTask,
  ChatMessage,
  SystemLogEntry,
  VoiceEngineState,
  FunctionCallRecord,
  EvolutionaryMemoryItem,
} from './types/jarvisPtBr';
import {
  ElevenLabsVoiceConfig,
  loadElevenLabsConfig,
  saveElevenLabsConfig,
  synthesizeElevenLabsSpeechBlob,
  playBlobThroughAnalyser,
} from './services/elevenLabsTts';
import { prepareTextForSpeechPt } from './shared/speechTextPrepPt';
import { StarkAudioReactorCanvas } from './components/StarkAudioReactorCanvas';
import { LeftHudWing } from './components/LeftHudWing';
import { RightHudWing } from './components/RightHudWing';
import { LocalBridgeModal } from './components/LocalBridgeModal';
import {
  ElevenLabsVoiceModal,
  MicDeviceOption,
  mouseButtonToPttCode,
  HudThemeId,
} from './components/ElevenLabsVoiceModal';
import {
  F1TelemetryHudPanel,
  F1ClientTelemetryData,
  F1TrackMapClientSnapshot,
  type F1OverlayStatusSnapshot,
} from './components/F1TelemetryHudPanel';
import {
  hasWakeWordPhonetic,
  stripLeadingWakeWord,
  normalizeWakeWordCommand,
  sanitizeChefeTextWithMemories,
} from './voice/wakeWordFilter';
import {
  useJarvisMicrophone,
  normalizeVoiceCommandPreservingTrailingWakeWord,
} from './voice/useJarvisMicrophone';

export interface F1ClientVoiceQueueItem {
  alertId?: string;
  watchId?: string;
  conditionId?: string;
  eventId?: string;
  serverGenerationId?: string;
  opponentWatchCancelEpoch?: number;
  text: string;
  priority: number;
  createdAtMs: number;
  sessionUID: string;
  queueEpoch: number;
  combatEpoch?: number;
  drsEpoch?: number;
  ersEpoch?: number;
  isTerminal?: boolean;
  category?: string;
  arbiterTier?: number;
  interruptLowerPriority?: boolean;
  source: 'f1_tactical' | 'f1_terminal' | 'system_timer';
}

export interface F1ClientRadioInvalidationState {
  serverGenerationId?: string;
  sessionUID: string;
  timelineEpoch: number;
  sessionState: string;
  combatAuthorized: boolean;
  combatAuthUpdatedAtMs: number;
  combatEpoch: number;
  drsAuthorized: boolean;
  drsEpoch: number;
  ersAuthorized: boolean;
  ersEpoch: number;
  cancelledWatchIds?: string[];
  cancelledAlertIds?: string[];
  /** HF03 (VF03): Marcador monotónico de saturação da lista de cancelamentos `opponent_watch`. */
  opponentWatchCancelEpoch?: number;
  /** Compatibilidade aditiva legada (nunca usada como identidade autoritativa). */
  cancelledWatchAlertTexts?: string[];
}

export interface F1ClientCombatAuthMetaState {
  updatedAtMs: number;
  serverGenerationId: string;
  retiredServerGenerations: string[];
  sessionUID?: string;
  combatEpoch: number;
  drsEpoch: number;
  ersEpoch: number;
  drsAuthorized: boolean;
  ersAuthorized: boolean;
  cancelledWatchIds: string[];
  cancelledAlertIds: string[];
  opponentWatchCancelEpoch?: number;
}

export interface F1ClientCombatAuthPollInput {
  serverGenerationId?: string | null;
  sessionUID?: string | null;
  combatEpoch?: number;
  drsEpoch?: number;
  ersEpoch?: number;
  cancelledWatchIds?: unknown;
  cancelledAlertIds?: unknown;
  opponentWatchCancelEpoch?: number;
  combatAuthorized: boolean;
  drsAuthorized: boolean;
  ersAuthorized: boolean;
}

/**
 * HF02 (Correções 01 & 04): Reconcilia a geração do servidor e as epochs táticas no cliente.
 * - Dentro da mesma geração: preserva `Math.max` contra regressão fora de ordem.
 * - Em nova geração (reinício do servidor, mesmo com a mesma `sessionUID`): reinicializa epochs
 *   coerentemente para a nova geração e regista a geração anterior como reformada.
 * - Snapshot atrasado de uma geração já reformada: rejeitado para nunca restaurar geração antiga.
 */
export function reconcileF1ClientCombatAuthMeta(
  prevMeta: F1ClientCombatAuthMetaState,
  incoming: F1ClientCombatAuthPollInput,
  nowPollMs: number
): {
  nextMeta: F1ClientCombatAuthMetaState;
  generationChanged: boolean;
  ignoredStaleGeneration: boolean;
} {
  const incomingGenId =
    typeof incoming.serverGenerationId === 'string' &&
    incoming.serverGenerationId.trim().length > 0
      ? incoming.serverGenerationId.trim()
      : '';

  if (
    incomingGenId &&
    prevMeta.retiredServerGenerations.includes(incomingGenId)
  ) {
    return {
      nextMeta: prevMeta,
      generationChanged: false,
      ignoredStaleGeneration: true,
    };
  }

  const generationChanged = Boolean(
    incomingGenId &&
      prevMeta.serverGenerationId &&
      incomingGenId !== prevMeta.serverGenerationId
  );

  const nextRetired = generationChanged
    ? [...prevMeta.retiredServerGenerations, prevMeta.serverGenerationId].slice(
        -16
      )
    : prevMeta.retiredServerGenerations;

  const nextServerGenId = incomingGenId || prevMeta.serverGenerationId;

  const cleanWatchIds = Array.isArray(incoming.cancelledWatchIds)
    ? incoming.cancelledWatchIds.filter(
        (id: unknown): id is string =>
          typeof id === 'string' && id.trim().length > 0
      )
    : [];
  const cleanAlertIds = Array.isArray(incoming.cancelledAlertIds)
    ? incoming.cancelledAlertIds.filter(
        (id: unknown): id is string =>
          typeof id === 'string' && id.trim().length > 0
      )
    : [];

  const incomingSessionUid =
    typeof incoming.sessionUID === 'string' && incoming.sessionUID.trim().length > 0
      ? incoming.sessionUID.trim()
      : '';
  const sessionChanged = Boolean(
    incomingSessionUid &&
      prevMeta.sessionUID &&
      incomingSessionUid !== prevMeta.sessionUID
  );
  const nextSessionUid = incomingSessionUid || prevMeta.sessionUID;
  const prevCancelEpoch =
    typeof prevMeta.opponentWatchCancelEpoch === 'number'
      ? prevMeta.opponentWatchCancelEpoch
      : 0;
  const incomingCancelEpoch =
    typeof incoming.opponentWatchCancelEpoch === 'number'
      ? incoming.opponentWatchCancelEpoch
      : 0;

  const nextMeta: F1ClientCombatAuthMetaState = {
    updatedAtMs: incoming.combatAuthorized ? nowPollMs : 0,
    serverGenerationId: nextServerGenId,
    retiredServerGenerations: nextRetired,
    ...(nextSessionUid ? { sessionUID: nextSessionUid } : {}),
    combatEpoch: generationChanged
      ? typeof incoming.combatEpoch === 'number'
        ? incoming.combatEpoch
        : 0
      : typeof incoming.combatEpoch === 'number'
      ? Math.max(prevMeta.combatEpoch, incoming.combatEpoch)
      : prevMeta.combatEpoch,
    drsEpoch: generationChanged
      ? typeof incoming.drsEpoch === 'number'
        ? incoming.drsEpoch
        : 0
      : typeof incoming.drsEpoch === 'number'
      ? Math.max(prevMeta.drsEpoch, incoming.drsEpoch)
      : prevMeta.drsEpoch,
    ersEpoch: generationChanged
      ? typeof incoming.ersEpoch === 'number'
        ? incoming.ersEpoch
        : 0
      : typeof incoming.ersEpoch === 'number'
      ? Math.max(prevMeta.ersEpoch, incoming.ersEpoch)
      : prevMeta.ersEpoch,
    drsAuthorized: incoming.drsAuthorized,
    ersAuthorized: incoming.ersAuthorized,
    cancelledWatchIds: cleanWatchIds,
    cancelledAlertIds: cleanAlertIds,
    opponentWatchCancelEpoch:
      generationChanged || sessionChanged
        ? incomingCancelEpoch
        : Math.max(prevCancelEpoch, incomingCancelEpoch),
  };

  return {
    nextMeta,
    generationChanged,
    ignoredStaleGeneration: false,
  };
}

/**
 * P2-06 / HF02: Validação seletiva pura da fila local de alertas de rádio F1.
 * Distingue rigorosamente geração do servidor (`serverGenerationId`), sessão/linha temporal
 * (`timelineEpoch` / `sessionUID`), cancelamento estrutural (`watchId` / `alertId`, nunca texto)
 * e invalidação tática seletiva (`combatEpoch` / `drsEpoch` / `ersEpoch`), preservando
 * temporizadores pessoais, resumos terminais válidos e alertas factuais legítimos.
 */
export function evaluateF1ClientVoiceQueueItemValidity(
  item: F1ClientVoiceQueueItem,
  state: F1ClientRadioInvalidationState,
  nowMs = Date.now()
): boolean {
  if (!item || !item.text || !item.text.trim()) return false;
  // Alarmes e temporizadores pessoais do utilizador nunca expiram pelo ciclo F1 nem por reinício do servidor (E13 / HF02-32)
  if (item.source === 'system_timer') return true;
  // Reinício do servidor (nova geração) invalida alertas F1 antigos pertencentes à instância anterior (HF02-24..26)
  if (
    state.serverGenerationId &&
    item.serverGenerationId &&
    item.serverGenerationId !== state.serverGenerationId
  ) {
    return false;
  }
  const isTerminalItem =
    Boolean(item.isTerminal) || item.source === 'f1_terminal';
  // Mudança de sessionUID invalida todas as comunicações F1 da sessão anterior (E10)
  if (state.sessionUID && item.sessionUID && item.sessionUID !== state.sessionUID) {
    return false;
  }
  // Comunicado terminal nunca expira pelo TTL tático de 10s (E14),
  // mas invalida-se se a sessão regressar a ACTIVE após Flashback (E09)
  if (isTerminalItem) {
    const isSessionStillTerminal =
      state.sessionState === 'PLAYER_FINISHED' ||
      state.sessionState === 'SESSION_ENDED';
    if (!isSessionStillTerminal && item.queueEpoch !== state.timelineEpoch) {
      return false;
    }
    return true;
  }
  // TTL máximo de 10 segundos para comunicações táticas F1 (E12)
  if (nowMs - item.createdAtMs > 10000) return false;
  // Invalidação temporal/sessão (Flashback, reset, limpeza manual — E09)
  if (item.queueEpoch !== state.timelineEpoch) {
    return false;
  }
  // Quando a sessão está em estado terminal, apenas o comunicado final é válido
  if (
    state.sessionState === 'PLAYER_FINISHED' ||
    state.sessionState === 'SESSION_ENDED'
  ) {
    return false;
  }
  // HF02 Correção 01 + HF03 (VF03): Cancelamento voluntário elimina exclusivamente por identidade
  // estrutural (`watchId` / `alertId`, nunca por texto) e aplica rejeição conservadora específica de
  // `opponent_watch` quando o marcador monotónico `opponentWatchCancelEpoch` indica saturação de registos.
  if (item.category === 'opponent_watch') {
    const stateCancelEpoch =
      typeof state.opponentWatchCancelEpoch === 'number'
        ? state.opponentWatchCancelEpoch
        : 0;
    if (
      stateCancelEpoch > 0 &&
      (typeof item.opponentWatchCancelEpoch !== 'number' ||
        item.opponentWatchCancelEpoch < stateCancelEpoch)
    ) {
      return false;
    }
    if (
      item.watchId &&
      Array.isArray(state.cancelledWatchIds) &&
      state.cancelledWatchIds.includes(item.watchId)
    ) {
      return false;
    }
    if (
      item.alertId &&
      Array.isArray(state.cancelledAlertIds) &&
      state.cancelledAlertIds.includes(item.alertId)
    ) {
      return false;
    }
  }
  // Invalidação tática seletiva exclusivamente para categorias ofensivas (`combat_*`)
  const isCombatItem =
    item.category === 'combat_attack' ||
    item.category === 'combat_defend' ||
    item.category === 'combat_ers' ||
    item.category === 'combat_drs';
  if (isCombatItem) {
    const isCombatAuthFresh =
      state.combatAuthUpdatedAtMs > 0 &&
      nowMs - state.combatAuthUpdatedAtMs <= 5000;
    if (!state.combatAuthorized || !isCombatAuthFresh) {
      return false;
    }
    // E15 / E20: Transição rápida CRITICAL -> NORMAL entre polls não ressuscita combate anterior
    if (
      typeof item.combatEpoch === 'number' &&
      state.combatEpoch > item.combatEpoch
    ) {
      return false;
    }
    // E01: Avaria isolada de DRS invalida apenas recomendações `combat_drs`
    if (
      item.category === 'combat_drs' &&
      (!state.drsAuthorized ||
        (typeof item.drsEpoch === 'number' && state.drsEpoch > item.drsEpoch))
    ) {
      return false;
    }
    // E02: Avaria isolada de ERS invalida apenas recomendações `combat_ers`
    if (
      item.category === 'combat_ers' &&
      (!state.ersAuthorized ||
        (typeof item.ersEpoch === 'number' && state.ersEpoch > item.ersEpoch))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * F1.6-B HF01 (P2-03): Classifica de forma pura se um descarte na fila local corresponde a
 * expiração temporal (`EXPIRED`) ou cancelamento/evicção/invalidação (`CANCELLED`).
 */
export function resolveClientF1DiscardAckState(
  item: { createdAtMs: number; isTerminal?: boolean; source?: string },
  nowMs: number,
  reason: string
): 'EXPIRED' | 'CANCELLED' {
  const isTerminal =
    Boolean(item.isTerminal) || item.source === 'f1_terminal';
  if (
    /expired/i.test(reason) ||
    (!isTerminal && nowMs - item.createdAtMs > 10000)
  ) {
    return 'EXPIRED';
  }
  return 'CANCELLED';
}

/**
 * F1.6-B HF01 (P2-03): Política pura de interrupção segura da locução ativa no cliente.
 * - NUNCA interrompe respostas pessoais (`assistant`), alarmes/temporizadores (`system_timer`)
 *   nem confirmações de segurança.
 * - Permite que avisos críticos F1 de nível 5 interrompam comunicações táticas F1 de prioridade
 *   inferior (níveis 1, 2 e 3, incluindo `opponent_watch`), protegendo níveis 4 e 5.
 */
export function evaluateClientF1SpeechInterruption(
  currentMeta: {
    source: 'assistant' | 'f1_tactical' | 'f1_terminal' | 'system_timer';
    isTerminal?: boolean;
    category?: string;
    arbiterTier?: number;
  } | null,
  reason: string,
  options?: { isSessionStillTerminal?: boolean; incomingTier?: number }
): {
  shouldInterrupt: boolean;
  ackState: 'INTERRUPTED' | 'CANCELLED' | null;
} {
  if (!currentMeta) {
    return { shouldInterrupt: false, ackState: null };
  }
  // NUNCA cancelar 'assistant' ou 'system_timer'
  if (
    currentMeta.source !== 'f1_tactical' &&
    currentMeta.source !== 'f1_terminal'
  ) {
    return { shouldInterrupt: false, ackState: null };
  }

  const isTerminalActive =
    Boolean(currentMeta.isTerminal) || currentMeta.source === 'f1_terminal';
  if (isTerminalActive) {
    const isSessionStillTerminal = Boolean(options?.isSessionStillTerminal);
    const shouldCancelTerminal =
      reason === 'session_uid_changed' ||
      (reason === 'queue_epoch_increased' && !isSessionStillTerminal);
    if (!shouldCancelTerminal) {
      return { shouldInterrupt: false, ackState: null };
    }
    return { shouldInterrupt: true, ackState: 'CANCELLED' };
  }

  if (reason === 'incoming_critical_f1_alert') {
    const currentTier = currentMeta.arbiterTier ?? 2;
    const incomingTier = options?.incomingTier ?? 5;
    // Nível 5 pode interromper táticas F1 até nível 3 (incluindo opponent_watch), nunca nível 4 ou 5
    if (incomingTier < 5 || currentTier > 3 || incomingTier <= currentTier) {
      return { shouldInterrupt: false, ackState: null };
    }
    return { shouldInterrupt: true, ackState: 'INTERRUPTED' };
  }

  if (reason === 'incoming_terminal_alert') {
    return { shouldInterrupt: true, ackState: 'INTERRUPTED' };
  }

  if (reason === 'combat_neutralized') {
    const isCombatActive =
      currentMeta.category === 'combat_attack' ||
      currentMeta.category === 'combat_defend' ||
      currentMeta.category === 'combat_ers' ||
      currentMeta.category === 'combat_drs';
    if (!isCombatActive) {
      return { shouldInterrupt: false, ackState: null };
    }
    return { shouldInterrupt: true, ackState: 'CANCELLED' };
  }

  return { shouldInterrupt: true, ackState: 'CANCELLED' };
}

export type ClientF1PlaybackOutcome =
  | 'started'
  | 'played'
  | 'playback_error'
  | 'tts_unavailable'
  | 'pt_pt_voice_unavailable'
  | 'watchdog_timeout';

/**
 * F1.6-B HF01 (P2-03): Mapeia de forma pura o desfecho real de reprodução TTS para o estado
 * exato de confirmação ao servidor, garantindo que falhas, watchdog ou TTS desligado NUNCA
 * enviem `PLAYED` falso.
 */
export function resolveClientF1PlaybackAckTransition(params: {
  ttsEnabled: boolean;
  outcome: ClientF1PlaybackOutcome;
}): {
  state: 'PLAYING' | 'PLAYED' | 'CANCELLED' | 'EXPIRED';
  reason?: string;
} {
  if (!params.ttsEnabled) {
    return { state: 'CANCELLED', reason: 'tts_disabled' };
  }
  switch (params.outcome) {
    case 'started':
      return { state: 'PLAYING' };
    case 'played':
      return { state: 'PLAYED' };
    case 'watchdog_timeout':
      return { state: 'EXPIRED', reason: 'speech_watchdog_timeout' };
    case 'tts_unavailable':
      return { state: 'CANCELLED', reason: 'tts_unavailable' };
    case 'pt_pt_voice_unavailable':
      return { state: 'CANCELLED', reason: 'tts_pt_pt_voice_unavailable' };
    case 'playback_error':
    default:
      return { state: 'CANCELLED', reason: 'tts_playback_error' };
  }
}

export interface LocalF1OverlayConfirmationOutcome {
  ok: boolean;
  timedOut?: boolean;
  httpStatus?: number;
  status?: Partial<F1OverlayStatusSnapshot> | null;
}

export interface LocalF1OverlayConfirmationResult {
  reply: string;
  logLevel: 'INFO' | 'WARN';
  logDetail: string;
}

/**
 * HOTFIX 01-B (Correção 01): Gera confirmação verbal rigorosamente verdadeira
 * para os ramos locais de telemetria F1, reutilizando os contratos do HOTFIX 01
 * (`lifecycleState`, `ready`, `requestedRevision`, `appliedRevision`, `appliedConfig`, `lastError`).
 */
export function buildLocalF1OverlayConfirmationMessage(
  intent: 'show' | 'hide',
  outcome: LocalF1OverlayConfirmationOutcome
): LocalF1OverlayConfirmationResult {
  if (outcome.timedOut) {
    return intent === 'hide'
      ? {
          reply:
            'Não foi possível confirmar o encerramento da overlay F1 dentro do tempo limite, chefe.',
          logLevel: 'WARN',
          logDetail:
            'Timeout HTTP ao confirmar encerramento da STARK F1 OVERLAY.',
        }
      : {
          reply:
            'Painel interno aberto no HUD, mas não foi possível confirmar o arranque da overlay nativa dentro do tempo limite, chefe.',
          logLevel: 'WARN',
          logDetail:
            'Timeout HTTP ao aguardar confirmação da STARK F1 OVERLAY.',
        };
  }

  if (!outcome.ok) {
    return intent === 'hide'
      ? {
          reply:
            'Painel interno recolhido, mas não foi possível confirmar o encerramento da overlay nativa devido a falha de comunicação com o servidor, chefe.',
          logLevel: 'WARN',
          logDetail: `Falha HTTP (${outcome.httpStatus ?? 'rede'}) ao encerrar STARK F1 OVERLAY.`,
        }
      : {
          reply:
            'Painel interno aberto no HUD, mas não foi possível confirmar a operação da overlay nativa devido a falha de comunicação com o servidor, chefe.',
          logLevel: 'WARN',
          logDetail: `Falha HTTP (${outcome.httpStatus ?? 'rede'}) ao configurar STARK F1 OVERLAY.`,
        };
  }

  const st = outcome.status ?? null;

  if (intent === 'hide') {
    if (st?.running) {
      return {
        reply:
          'Pedido de encerramento enviado para a overlay F1; a janela nativa ainda está a encerrar, chefe.',
        logLevel: 'INFO',
        logDetail:
          'Pedido de encerramento enviado à STARK F1 OVERLAY (processo ainda em curso).',
      };
    }
    return {
      reply: 'Telemetria F1 25 recolhida e overlay desativada, chefe.',
      logLevel: 'INFO',
      logDetail:
        'Painel interno e STARK F1 OVERLAY encerrados e confirmados (STOPPED).',
    };
  }

  // intent === 'show'
  if (st && st.supported === false) {
    return {
      reply:
        'Painel interno de telemetria F1 25 aberto no HUD; a overlay nativa requer Windows 11, chefe.',
      logLevel: 'WARN',
      logDetail:
        'Painel interno aberto; overlay nativa indisponível fora de Windows 11.',
    };
  }

  if (!st || st.lifecycleState === 'ERROR') {
    const errSuffix = st?.lastError ? ` Motivo: ${st.lastError}` : '';
    return {
      reply: `Painel interno de telemetria F1 25 aberto no HUD, mas a janela nativa da overlay não conseguiu arrancar, chefe.${errSuffix}`,
      logLevel: 'WARN',
      logDetail: `Falha no arranque da STARK F1 OVERLAY (ERROR${st?.lastError ? `: ${st.lastError}` : ''}).`,
    };
  }

  if (st.lifecycleState === 'STOPPED' || st.config?.enabled === false) {
    return {
      reply:
        'Painel interno aberto no HUD, mas a overlay nativa permanece parada e não está ativa, chefe.',
      logLevel: 'WARN',
      logDetail:
        'STARK F1 OVERLAY permanece em STOPPED após pedido de abertura.',
    };
  }

  if (st.lifecycleState === 'STARTING' || !st.ready) {
    return {
      reply:
        'Comando recebido, chefe. Painel interno aberto e overlay nativa F1 25 a iniciar; aguardo confirmação READY da janela.',
      logLevel: 'INFO',
      logDetail:
        'Comando recebido; STARK F1 OVERLAY em STARTING (a aguardar sinal READY).',
    };
  }

  // lifecycleState === 'READY' || 'ACTIVE' com ready === true
  const hasRevisionPending =
    typeof st.requestedRevision === 'number' &&
    typeof st.appliedRevision === 'number' &&
    st.appliedRevision < st.requestedRevision;
  const hasAppliedEvidence =
    !hasRevisionPending &&
    (st.appliedConfig !== null && st.appliedConfig !== undefined
      ? true
      : typeof st.requestedRevision !== 'number' ||
        typeof st.appliedRevision !== 'number');

  if (!hasAppliedEvidence) {
    return {
      reply:
        'Overlay nativa F1 25 operacional e configuração solicitada; aguardo confirmação de aplicação da revisão atual, chefe.',
      logLevel: 'INFO',
      logDetail: `STARK F1 OVERLAY READY mas revisão aplicada (${st.appliedRevision ?? 0}) < solicitada (${st.requestedRevision ?? 0}).`,
    };
  }

  return {
    reply:
      'Telemetria de pista F1 25 ativa e confirmada no HUD e na overlay nativa, chefe!',
    logLevel: 'INFO',
    logDetail: `STARK F1 OVERLAY confirmada (${st.lifecycleState}, rev=${st.appliedRevision ?? 0}).`,
  };
}

const STORAGE_KEY_CATALOG = 'stark_hud_catalog_real_v4';
const STORAGE_KEY_MEMORIES = 'stark_hud_evolutionary_memory_v1';
const STORAGE_KEY_DELETED_PC_ITEMS = 'stark_hud_deleted_pc_items_v1';
const STORAGE_KEY_HUD_VISIBLE = 'stark_hud_visible_v1';
const STORAGE_KEY_ECO_MODE = 'stark_hud_eco_mode_v1';
const STORAGE_KEY_TTS_ENABLED = 'stark_hud_tts_enabled_v1';
const STORAGE_KEY_F1_PINNED = 'stark_hud_f1_pinned_v1';
const STORAGE_KEY_PREFS_PRE_MIGRATION = 'stark_hud_prefs_pre_migration_v5b3c';
const STORAGE_KEY_PREFS_MIGRATED = 'stark_hud_prefs_migration_done_v5b3c';

const LOCAL_STORAGE_PREF_KEYS_V5B3C = [
  'stark_hud_speech_lang_v1',
  'stark_hud_wake_word_only_v1',
  'stark_hud_ptt_mode_v1',
  'stark_hud_ptt_key_code_v1',
  'stark_hud_ptt_key_label_v1',
  'stark_hud_mic_device_id_v1',
  'stark_hud_theme_v1',
  STORAGE_KEY_HUD_VISIBLE,
  STORAGE_KEY_ECO_MODE,
  STORAGE_KEY_TTS_ENABLED,
  STORAGE_KEY_F1_PINNED,
  STORAGE_KEY_DELETED_PC_ITEMS,
  'stark_elevenlabs_voice_config_v1',
  'stark_hud_elevenlabs_v2',
] as const;

interface PersistedVoiceProfilePreferencesClient {
  enabled: boolean;
  voiceId: string;
  voiceName: string;
  modelId: string;
  stability: number;
  similarityBoost: number;
  styleExaggeration: number;
  useSpeakerBoost: boolean;
}

interface PersistedUserPreferencesClient {
  speechLang: 'pt-PT' | 'pt-BR';
  wakeWordOnly: boolean;
  pushToTalkMode: boolean;
  pttKeyCode: string;
  pttKeyLabel: string;
  selectedMicDeviceId: string;
  hudTheme: HudThemeId;
  hudVisible: boolean;
  ecoMode: boolean;
  ttsEnabled: boolean;
  f1HudPinned: boolean;
  deletedPcItemIds: string[];
  voiceProfile: PersistedVoiceProfilePreferencesClient;
}

function detectPreExistingLocalStoragePreferences(): boolean {
  try {
    return LOCAL_STORAGE_PREF_KEYS_V5B3C.some(
      (k) => localStorage.getItem(k) !== null
    );
  } catch {
    return false;
  }
}

function sanitizeClientPreferencesSnapshot(input: {
  speechLang: 'pt-PT' | 'pt-BR';
  wakeWordOnly: boolean;
  pushToTalkMode: boolean;
  pttKeyCode: string;
  pttKeyLabel: string;
  selectedMicDeviceId: string;
  hudTheme: HudThemeId;
  hudVisible: boolean;
  ecoMode: boolean;
  ttsEnabled: boolean;
  f1HudPinned: boolean;
  deletedPcItemIds: string[];
  elevenLabsConfig: ElevenLabsVoiceConfig;
}): PersistedUserPreferencesClient {
  const uniqueDeletedIds: string[] = [];
  const seenDel = new Set<string>();
  for (const rawId of input.deletedPcItemIds || []) {
    const id = String(rawId || '').trim();
    if (!id || seenDel.has(id)) continue;
    seenDel.add(id);
    uniqueDeletedIds.push(id);
  }
  const cfg = input.elevenLabsConfig;
  // C-RISK-01: NUNCA inclui cfg.apiKey, GEMINI_API_KEY ou qualquer segredo no payload de preferências!
  return {
    speechLang: input.speechLang === 'pt-BR' ? 'pt-BR' : 'pt-PT',
    wakeWordOnly: Boolean(input.wakeWordOnly),
    pushToTalkMode: Boolean(input.pushToTalkMode),
    pttKeyCode: String(input.pttKeyCode || 'Space').trim() || 'Space',
    pttKeyLabel: String(input.pttKeyLabel || 'ESPAÇO').trim() || 'ESPAÇO',
    selectedMicDeviceId: String(input.selectedMicDeviceId || '').trim(),
    hudTheme:
      input.hudTheme === 'gold' ||
      input.hudTheme === 'crimson' ||
      input.hudTheme === 'emerald'
        ? input.hudTheme
        : 'cyan',
    hudVisible: Boolean(input.hudVisible),
    ecoMode: Boolean(input.ecoMode),
    ttsEnabled: Boolean(input.ttsEnabled),
    f1HudPinned: Boolean(input.f1HudPinned),
    deletedPcItemIds: uniqueDeletedIds,
    voiceProfile: {
      enabled: Boolean(cfg?.enabled ?? true),
      voiceId:
        String(cfg?.voiceId || 'edge_duarte_neural').trim() ||
        'edge_duarte_neural',
      voiceName:
        String(
          cfg?.voiceName || 'Duarte Neural (100% Grátis & Ilimitado - PT-PT)'
        ).trim() || 'Duarte Neural (100% Grátis & Ilimitado - PT-PT)',
      modelId:
        String(cfg?.modelId || 'eleven_multilingual_v2').trim() ||
        'eleven_multilingual_v2',
      stability: Number.isFinite(Number(cfg?.stability))
        ? Math.min(1, Math.max(0, Number(cfg.stability)))
        : 0.58,
      similarityBoost: Number.isFinite(Number(cfg?.similarityBoost))
        ? Math.min(1, Math.max(0, Number(cfg.similarityBoost)))
        : 0.84,
      styleExaggeration: Number.isFinite(Number(cfg?.style))
        ? Math.min(1, Math.max(0, Number(cfg.style)))
        : 0.22,
      useSpeakerBoost: Boolean(cfg?.useSpeakerBoost ?? true),
    },
  };
}

const LEGACY_FACTORY_ITEM_IDS = new Set([
  'game-cs2',
  'game-cyberpunk',
  'app-obs',
  'app-discord',
  'app-vscode',
]);

function isLegacyDemoTaskClient(t: HudTask): boolean {
  const id = String(t?.id || '').trim();
  const title = String(t?.title || '').toLowerCase();
  return (
    id === 'task-1' ||
    id === 'task-2' ||
    title.includes('testar iniciar-jarvis.bat') ||
    title.includes('ensinar uma preferência nova') ||
    title.includes('ensinar uma preferencia nova')
  );
}

function isLegacyDemoMemoryClient(m: EvolutionaryMemoryItem): boolean {
  const r = String(m?.fatoOuRegra || '').toLowerCase();
  return (
    r.includes('tratando o operador como "chefe"') ||
    r.includes("tratando o operador como 'chefe'") ||
    r.includes('(cs2 / cyberpunk 2077)')
  );
}

export const STARTUP_GREETING_TTL_MS = 60_000;
export const STARTUP_AUDIO_PROBE_TIMEOUT_MS = 150;

export interface StartupGreetingPendingMeta {
  id: number;
  createdAtMs: number;
  expiresAtMs: number;
  cancelled: boolean;
  played: boolean;
}

export interface StartupAudioProbeResult {
  state: 'running' | 'suspended' | 'unavailable';
  rejectedByPolicy: boolean;
}

const NON_UNLOCK_MODIFIER_KEYS = new Set<string>([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'AltGraph',
  'OS',
]);

export function isLegitimateStartupUnlockKey(ev: {
  key?: string;
  repeat?: boolean;
}): boolean {
  if (!ev || ev.repeat) return false;
  if (typeof ev.key !== 'string' || ev.key.length === 0) return false;
  if (ev.key === ' ') return true;
  const key = ev.key.trim();
  if (!key) return false;
  return !NON_UNLOCK_MODIFIER_KEYS.has(key);
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"]')
    );
  }
  return false;
}

export function isStartupGreetingPendingValid(
  text: string | null,
  meta: StartupGreetingPendingMeta | null,
  nowMs = Date.now()
): boolean {
  if (!text || !text.trim()) return false;
  if (!meta) return false;
  if (meta.cancelled || meta.played) return false;
  return nowMs <= meta.expiresAtMs;
}

/**
 * RE-17: Guarda determinística de geração de fala para o watchdog de áudio.
 * Garante que um timeout atrasado de uma geração anterior nunca cancela, limpa
 * nem emite ACK `EXPIRED` para uma nova fala em curso (F1, assistente ou temporizador).
 */
export function shouldAudioWatchdogFire(
  callbackSpeechGen: number,
  currentSpeechGen: number,
  isSpeaking: boolean
): boolean {
  return isSpeaking && callbackSpeechGen === currentSpeechGen;
}

/**
 * SV-06: Política de fallback local (window.speechSynthesis) independente do idioma STT do microfone.
 * - Quando Duarte PT-PT está selecionado (ou default): fallback estritamente restrito a pt-PT.
 * - Quando António PT-BR está explicitamente selecionado: respeita pt-BR.
 * - Outras vozes (ex.: ElevenLabs): mantém proteção pt-PT estrita sem cair silenciosamente para pt-BR.
 */
export function resolveBrowserSpeechFallbackPolicy(params: {
  requestedVoiceId?: string | null;
}): {
  isExplicitPtBrVoice: boolean;
  isStrictPtPtMode: boolean;
  utterLang: 'pt-PT' | 'pt-BR';
} {
  const voiceLower = String(params.requestedVoiceId || '')
    .trim()
    .toLowerCase();
  if (
    voiceLower === 'edge_antonio_neural' ||
    voiceLower === 'pt-br-antonioneural'
  ) {
    return {
      isExplicitPtBrVoice: true,
      isStrictPtPtMode: false,
      utterLang: 'pt-BR',
    };
  }
  return {
    isExplicitPtBrVoice: false,
    isStrictPtPtMode: true,
    utterLang: 'pt-PT',
  };
}

export function isAutoplayPolicyError(err: unknown): boolean {
  if (!err) return false;
  const name =
    typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /NotAllowedError/i.test(name) ||
    /notallowederror|autoplay|user gesture|audio.*suspend|play\(\).*not allowed/i.test(
      msg
    )
  );
}

export async function probeAudioContextForStartupPlayback(
  getOrCreateCtx: () => {
    state: string;
    resume: () => Promise<void>;
  } | null,
  timeoutMs = STARTUP_AUDIO_PROBE_TIMEOUT_MS
): Promise<StartupAudioProbeResult> {
  const ctx = getOrCreateCtx();
  if (!ctx || ctx.state === 'closed') {
    return { state: 'unavailable', rejectedByPolicy: false };
  }
  if (ctx.state === 'running') {
    return { state: 'running', rejectedByPolicy: false };
  }

  let rejectedByPolicy = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const resumePromise = Promise.resolve(ctx.resume()).catch((err: unknown) => {
      if (isAutoplayPolicyError(err) || err !== undefined) {
        rejectedByPolicy = true;
      }
    });
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(20, timeoutMs));
    });
    await Promise.race([resumePromise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    state: ctx.state === 'running' ? 'running' : 'suspended',
    rejectedByPolicy,
  };
}

export default function App() {
  const hasPreExistingLocalStoragePrefsRef = useRef<boolean>(
    detectPreExistingLocalStoragePreferences()
  );

  // 1. ESTADO PADRÃO: TELA 100% LIMPA (MODO PURO J.A.R.V.I.S. / FURTIVO) — Hidratado sem piscar do cache local
  const [hudVisible, setHudVisible] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_HUD_VISIBLE);
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return false;
  });
  const [onDemandWing, setOnDemandWing] = useState<'none' | 'left' | 'right'>(
    'none'
  );
  const [subtitleVisible, setSubtitleVisible] = useState<boolean>(false);

  // Configuração de Voz Neural ElevenLabs + Estado de Áudio Real na Esfera
  const [elevenLabsConfig, setElevenLabsConfig] =
    useState<ElevenLabsVoiceConfig>(() => loadElevenLabsConfig());
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState<boolean>(false);
  const [realTtsAudioActive, setRealTtsAudioActive] = useState<boolean>(false);

  const [clockStr, setClockStr] = useState<string>('14:00:00');
  const [dateStr, setDateStr] = useState<string>('SEX // 13 NOV 2026');
  const [telemetry, setTelemetry] = useState<{
    cpu: number | null;
    ram: number | null;
    totalRamGb: number | null;
    micAmp: number;
    isNativeWindows: boolean;
    hasLiveTelemetry: boolean;
    authStatus: 'checking' | 'authorized' | 'unauthorized' | 'offline';
  }>({
    cpu: null,
    ram: null,
    totalRamGb: null,
    micAmp: 0,
    isNativeWindows: false,
    hasLiveTelemetry: false,
    authStatus: 'checking',
  });

  const [ecoMode, setEcoMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_ECO_MODE);
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return true;
  });
  const [hudTheme, setHudTheme] = useState<HudThemeId>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_theme_v1');
      if (
        saved === 'cyan' ||
        saved === 'gold' ||
        saved === 'crimson' ||
        saved === 'emerald'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'cyan';
  });
  const handleChangeHudTheme = useCallback((nextTheme: HudThemeId) => {
    setHudTheme(nextTheme);
    try {
      localStorage.setItem('stark_hud_theme_v1', nextTheme);
    } catch {
      // ignore
    }
  }, []);
  const [wakeWordOnly, setWakeWordOnly] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_wake_word_only_v1');
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return true;
  });
  const [speechLang, setSpeechLang] = useState<'pt-PT' | 'pt-BR'>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_speech_lang_v1');
      if (saved === 'pt-BR' || saved === 'pt-PT') return saved;
    } catch {
      // ignore
    }
    return 'pt-PT';
  });
  const [pushToTalkMode, setPushToTalkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_ptt_mode_v1');
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return true;
  });
  const [pttKeyCode, setPttKeyCode] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_ptt_key_code_v1');
      if (saved) return saved;
    } catch {
      // ignore
    }
    return 'Space';
  });
  const [pttKeyLabel, setPttKeyLabel] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('stark_hud_ptt_key_label_v1');
      if (saved) return saved;
    } catch {
      // ignore
    }
    return 'ESPAÇO';
  });
  const [isPttKeyPressed, setIsPttKeyPressed] = useState<boolean>(false);
  const [globalPttStatus, setGlobalPttStatus] = useState<{
    supported: boolean;
    running: boolean;
  }>({ supported: false, running: false });
  const globalPttRunningRef = useRef<boolean>(false);
  globalPttRunningRef.current = globalPttStatus.running;
  const isVoiceModalOpenRef = useRef<boolean>(isVoiceModalOpen);
  isVoiceModalOpenRef.current = isVoiceModalOpen;
  const isBridgeModalOpenRef = useRef<boolean>(false);
  const [selectedMicDeviceId, setSelectedMicDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem('stark_hud_mic_device_id_v1') || '';
    } catch {
      return '';
    }
  });
  const [availableMicDevices, setAvailableMicDevices] = useState<
    MicDeviceOption[]
  >([]);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Entra automaticamente em Tela Cheia (escondendo as abas do navegador) logo no 1º clique na tela!
  useEffect(() => {
    const triggerAutoFullscreenOnFirstInteraction = () => {
      if (autoFullscreenTriggeredRef.current) return;
      autoFullscreenTriggeredRef.current = true;
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener(
      'pointerdown',
      triggerAutoFullscreenOnFirstInteraction,
      { once: true }
    );
    return () => {
      window.removeEventListener(
        'pointerdown',
        triggerAutoFullscreenOnFirstInteraction
      );
    };
  }, []);

  const [items, setItems] = useState<QuickLaunchItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_CATALOG);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (it: QuickLaunchItem) =>
              it?.id && !LEGACY_FACTORY_ITEM_IDS.has(it.id)
          );
          if (filtered.length > 0) return filtered;
        }
      }
    } catch {
      // ignore
    }
    return INITIAL_QUICK_LAUNCH_ITEMS;
  });
  const [isScanningPc, setIsScanningPc] = useState<boolean>(false);
  const [routines] = useState<PcRoutine[]>(INITIAL_ROUTINES);
  const [memories, setMemories] = useState<EvolutionaryMemoryItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_MEMORIES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const cleaned = parsed.filter(
            (m: EvolutionaryMemoryItem) => !isLegacyDemoMemoryClient(m)
          );
          if (cleaned.length > 0) return cleaned;
        }
      }
    } catch {
      // ignore
    }
    return INITIAL_EVOLUTIONARY_MEMORIES;
  });

  const [activePanel, setActivePanel] = useState<HolographicPanelData>(
    INITIAL_HOLOGRAPHIC_PANEL
  );
  const [panelHistory, setPanelHistory] = useState<HolographicPanelData[]>([
    INITIAL_HOLOGRAPHIC_PANEL,
  ]);
  const lastSearchGroundingsRef = useRef<{
    query: string;
    reply: string;
    sources: { title: string; uri: string }[];
    timestamp: string;
  } | null>(null);
  const [timers, setTimers] = useState<HudTimer[]>(INITIAL_TIMERS);
  const [tasks, setTasks] = useState<HudTask[]>(INITIAL_TASKS);

  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_CHAT_HISTORY);
  const [logs, setLogs] = useState<SystemLogEntry[]>(INITIAL_SYSTEM_LOGS);
  const [voiceState, setVoiceState] = useState<VoiceEngineState>('idle');
  const [alwaysListening, setAlwaysListening] = useState<boolean>(false);
  const [micStreamActive, setMicStreamActive] = useState<boolean>(false);
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TTS_ENABLED);
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return true;
  });
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [filteredPreviewText, setFilteredPreviewText] = useState<string>('');
  const [lastSpokenText, setLastSpokenText] = useState<string>('');
  const [commandInput, setCommandInput] = useState<string>('');

  const [isBridgeModalOpen, setIsBridgeModalOpen] = useState<boolean>(false);
  const [f1HudPinned, setF1HudPinned] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_F1_PINNED);
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return false;
  });
  const [deletedPcItemIds, setDeletedPcItemIds] = useState<string[]>(() => {
    try {
      const rawDel = localStorage.getItem(STORAGE_KEY_DELETED_PC_ITEMS);
      if (rawDel) {
        const parsed = JSON.parse(rawDel);
        if (Array.isArray(parsed)) {
          return parsed
            .map((x) => String(x || '').trim())
            .filter(Boolean);
        }
      }
    } catch {
      // ignore
    }
    return [];
  });
  const deletedPcItemIdsRef = useRef<string[]>(deletedPcItemIds);
  deletedPcItemIdsRef.current = deletedPcItemIds;
  const [f1Telemetry, setF1Telemetry] =
    useState<F1ClientTelemetryData | null>(null);
  const [f1TrackMap, setF1TrackMap] =
    useState<F1TrackMapClientSnapshot | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    confirmToken: string;
    operation: string;
    label: string;
    expiresAt: number;
  } | null>(null);
  const pendingConfirmationRef = useRef<{
    confirmToken: string;
    operation: string;
    label: string;
    expiresAt: number;
  } | null>(null);
  pendingConfirmationRef.current = pendingConfirmation;
  const isResolvingConfirmationRef = useRef<boolean>(false);

  // Singleton Refs para Áudio, Reconhecimento de Voz, Anti-Eco e Lock Anti-429
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const activeTtsSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const subtitleTimeoutRef = useRef<number | null>(null);
  const isJarvisSpeakingRef = useRef<boolean>(false);
  const isProcessingCommandRef = useRef<boolean>(false);
  const lastCommandMetaRef = useRef<{ text: string; time: number }>({
    text: '',
    time: 0,
  });
  const screenUploadInputRef = useRef<HTMLInputElement | null>(null);

  const alwaysListeningRef = useRef<boolean>(alwaysListening);
  alwaysListeningRef.current = alwaysListening;
  const wakeWordOnlyRef = useRef<boolean>(wakeWordOnly);
  wakeWordOnlyRef.current = wakeWordOnly;
  const speechLangRef = useRef<'pt-PT' | 'pt-BR'>(speechLang);
  speechLangRef.current = speechLang;
  const pushToTalkModeRef = useRef<boolean>(pushToTalkMode);
  pushToTalkModeRef.current = pushToTalkMode;
  const isPttKeyPressedRef = useRef<boolean>(isPttKeyPressed);
  isPttKeyPressedRef.current = isPttKeyPressed;
  const selectedMicDeviceIdRef = useRef<string>(selectedMicDeviceId);
  selectedMicDeviceIdRef.current = selectedMicDeviceId;
  const lastSpokenJarvisTextRef = useRef<string>('');
  const hudVisibleRef = useRef<boolean>(hudVisible);
  hudVisibleRef.current = hudVisible;
  const hudThemeRef = useRef<HudThemeId>(hudTheme);
  hudThemeRef.current = hudTheme;
  const ecoModeRef = useRef<boolean>(ecoMode);
  ecoModeRef.current = ecoMode;
  const ttsEnabledRef = useRef<boolean>(ttsEnabled);
  ttsEnabledRef.current = ttsEnabled;
  const f1HudPinnedRef = useRef<boolean>(f1HudPinned);
  f1HudPinnedRef.current = f1HudPinned;
  const [f1OverlaySyncTick, setF1OverlaySyncTick] = useState<number>(0);
  const pttKeyCodeRef = useRef<string>(pttKeyCode);
  pttKeyCodeRef.current = pttKeyCode;
  const pttKeyLabelRef = useRef<string>(pttKeyLabel);
  pttKeyLabelRef.current = pttKeyLabel;
  const elevenLabsConfigRef = useRef<ElevenLabsVoiceConfig>(elevenLabsConfig);
  elevenLabsConfigRef.current = elevenLabsConfig;
  const autoFullscreenTriggeredRef = useRef<boolean>(false);
  const speakingSafetyTimerRef = useRef<number | null>(null);
  const lastCommandStartMsRef = useRef<number>(0);
  const lastSpeechStartMsRef = useRef<number>(0);
  const lastSpeechEndMsRef = useRef<number>(0);
  const speechTailGuardTimerRef = useRef<number | null>(null);
  const activeSpeechMetaRef = useRef<{
    source: 'f1_tactical' | 'f1_terminal' | 'assistant' | 'system_timer';
    alertId?: string;
    serverGenerationId?: string;
    arbiterTier?: number;
    sessionUID?: string;
    queueEpoch?: number;
    isTerminal?: boolean;
    category?: string;
  } | null>(null);
  const f1AlertLifecycleLogRef = useRef<
    Array<{
      text: string;
      source: 'f1_tactical' | 'f1_terminal' | 'system_timer';
      status: 'received' | 'spoken' | 'discarded';
      reason?: string;
      atMs: number;
    }>
  >([]);
  const speakWithJarvisRef = useRef<
    | ((
        text: string,
        overrideConfig?: ElevenLabsVoiceConfig,
        speechMeta?: {
          source: 'f1_tactical' | 'f1_terminal' | 'assistant' | 'system_timer';
          alertId?: string;
          serverGenerationId?: string;
          arbiterTier?: number;
          sessionUID?: string;
          queueEpoch?: number;
          isTerminal?: boolean;
          category?: string;
          isStartupGreeting?: boolean;
          fromStartupGesture?: boolean;
        }
      ) => void)
    | null
  >(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const memoriesRef = useRef<EvolutionaryMemoryItem[]>(memories);
  memoriesRef.current = memories;
  const itemsRef = useRef<QuickLaunchItem[]>(items);
  itemsRef.current = items;
  const tasksRef = useRef<HudTask[]>(tasks);
  tasksRef.current = tasks;
  const processUserCommandRef = useRef<
    ((rawText: string, viaVoice?: boolean) => Promise<void>) | null
  >(null);
  const expectingQuestionReplyRef = useRef<boolean>(false);
  const queuedVoiceCommandRef = useRef<{ text: string; viaVoice: boolean } | null>(null);
  const pendingF1VoiceAlertsQueueRef = useRef<F1ClientVoiceQueueItem[]>([]);
  const lastF1SessionUidRef = useRef<string>('');
  const lastF1QueueEpochRef = useRef<number>(0);
  const lastF1SessionStateRef = useRef<string>('INACTIVE');
  // DEF-06 / P2-06: Cliente React fail-closed — inicia bloqueado até receber snapshot válido;
  // armazena epochs táticas seletivas (combat/DRS/ERS) e cancelamentos sem criar novos hooks React.
  const lastF1CombatAuthorizedRef = useRef<boolean>(false);
  const lastF1CombatAuthMetaRef = useRef<F1ClientCombatAuthMetaState>({
    updatedAtMs: 0,
    serverGenerationId: '',
    retiredServerGenerations: [],
    combatEpoch: 0,
    drsEpoch: 0,
    ersEpoch: 0,
    drsAuthorized: false,
    ersAuthorized: false,
    cancelledWatchIds: [],
    cancelledAlertIds: [],
    opponentWatchCancelEpoch: 0,
  });
  const f1TelemetryPollSeqRef = useRef<number>(0);
  const lastAppliedF1TelemetryPollSeqRef = useRef<number>(0);
  const sentRadioDeliveryAcksRef = useRef<Set<string>>(new Set());

  const recordF1AlertLifecycle = useCallback(
    (
      text: string,
      source: 'f1_tactical' | 'f1_terminal' | 'system_timer',
      status: 'received' | 'spoken' | 'discarded',
      reason?: string
    ) => {
      f1AlertLifecycleLogRef.current.push({
        text,
        source,
        status,
        ...(reason ? { reason } : {}),
        atMs: Date.now(),
      });
      if (f1AlertLifecycleLogRef.current.length > 120) {
        f1AlertLifecycleLogRef.current.splice(
          0,
          f1AlertLifecycleLogRef.current.length - 120
        );
      }
    },
    []
  );

  const isClientVoiceQueueItemValid = useCallback(
    (item: F1ClientVoiceQueueItem, nowMs = Date.now()): boolean => {
      const meta = lastF1CombatAuthMetaRef.current;
      return evaluateF1ClientVoiceQueueItemValidity(
        item,
        {
          serverGenerationId: meta.serverGenerationId,
          sessionUID: lastF1SessionUidRef.current,
          timelineEpoch: lastF1QueueEpochRef.current,
          sessionState: lastF1SessionStateRef.current,
          combatAuthorized: lastF1CombatAuthorizedRef.current,
          combatAuthUpdatedAtMs: meta.updatedAtMs,
          combatEpoch: meta.combatEpoch,
          drsAuthorized: meta.drsAuthorized,
          drsEpoch: meta.drsEpoch,
          ersAuthorized: meta.ersAuthorized,
          ersEpoch: meta.ersEpoch,
          cancelledWatchIds: meta.cancelledWatchIds,
          cancelledAlertIds: meta.cancelledAlertIds,
          opponentWatchCancelEpoch: meta.opponentWatchCancelEpoch ?? 0,
        },
        nowMs
      );
    },
    []
  );

  const sendF1RadioDeliveryAck = useCallback(
    (
      meta: {
        alertId?: string;
        sessionUID?: string;
        serverGenerationId?: string;
        source?: string;
      } | null | undefined,
      state: 'ACCEPTED' | 'PLAYING' | 'PLAYED' | 'INTERRUPTED' | 'CANCELLED' | 'EXPIRED',
      reason?: string
    ) => {
      if (
        !meta?.alertId ||
        (meta.source !== 'f1_tactical' && meta.source !== 'f1_terminal')
      ) {
        return;
      }
      const serverGenerationId =
        meta.serverGenerationId ||
        lastF1CombatAuthMetaRef.current.serverGenerationId;
      if (!serverGenerationId) return;

      const dedupKey = `${serverGenerationId}:${meta.alertId}:${state}`;
      if (sentRadioDeliveryAcksRef.current.has(dedupKey)) {
        return;
      }
      if (sentRadioDeliveryAcksRef.current.size >= 120) {
        const oldestKey = sentRadioDeliveryAcksRef.current.values().next().value;
        if (oldestKey) sentRadioDeliveryAcksRef.current.delete(oldestKey);
      }
      sentRadioDeliveryAcksRef.current.add(dedupKey);

      const payload = JSON.stringify({
        alertId: meta.alertId,
        sessionUID: meta.sessionUID || lastF1SessionUidRef.current || undefined,
        serverGenerationId,
        state,
        reason,
      });

      const MAX_ACK_RETRIES = 2;
      const dispatchAck = (attempt: number) => {
        void jarvisFetch('/api/jarvis/f1/radio-ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        })
          .then((res) => {
            if (res.status >= 500 && attempt < MAX_ACK_RETRIES) {
              const backoffMs = attempt === 0 ? 400 : 1200;
              window.setTimeout(() => dispatchAck(attempt + 1), backoffMs);
            }
          })
          .catch(() => {
            if (attempt < MAX_ACK_RETRIES) {
              const backoffMs = attempt === 0 ? 400 : 1200;
              window.setTimeout(() => dispatchAck(attempt + 1), backoffMs);
            }
          });
      };
      dispatchAck(0);
    },
    []
  );

  const reconcileClientVoiceAlertsQueue = useCallback(
    (nowMs = Date.now()) => {
      const kept: typeof pendingF1VoiceAlertsQueueRef.current = [];
      for (const item of pendingF1VoiceAlertsQueueRef.current) {
        if (isClientVoiceQueueItemValid(item, nowMs)) {
          kept.push(item);
        } else {
          sendF1RadioDeliveryAck(
            item,
            resolveClientF1DiscardAckState(
              item,
              nowMs,
              'queue_reconcile_invalid_or_expired'
            ),
            'queue_reconcile_invalid_or_expired'
          );
          recordF1AlertLifecycle(
            item.text,
            item.source,
            'discarded',
            'queue_reconcile_invalid_or_expired'
          );
        }
      }
      pendingF1VoiceAlertsQueueRef.current = kept;
    },
    [
      isClientVoiceQueueItemValid,
      recordF1AlertLifecycle,
      sendF1RadioDeliveryAck,
    ]
  );

  const shiftNextValidClientVoiceAlert = useCallback(
    (nowMs = Date.now()) => {
      reconcileClientVoiceAlertsQueue(nowMs);
      while (pendingF1VoiceAlertsQueueRef.current.length > 0) {
        const nextItem = pendingF1VoiceAlertsQueueRef.current.shift();
        if (nextItem && isClientVoiceQueueItemValid(nextItem, nowMs)) {
          return nextItem;
        }
        if (nextItem) {
          sendF1RadioDeliveryAck(
            nextItem,
            resolveClientF1DiscardAckState(
              nextItem,
              nowMs,
              'shift_invalid_or_expired'
            ),
            'shift_invalid_or_expired'
          );
          recordF1AlertLifecycle(
            nextItem.text,
            nextItem.source,
            'discarded',
            'shift_invalid_or_expired'
          );
        }
      }
      return null;
    },
    [
      isClientVoiceQueueItemValid,
      reconcileClientVoiceAlertsQueue,
      recordF1AlertLifecycle,
      sendF1RadioDeliveryAck,
    ]
  );

  const enqueueClientF1VoiceAlert = useCallback(
    (newItem: {
      alertId?: string;
      watchId?: string;
      conditionId?: string;
      eventId?: string;
      serverGenerationId?: string;
      opponentWatchCancelEpoch?: number;
      arbiterTier?: number;
      interruptLowerPriority?: boolean;
      text: string;
      priority: number;
      createdAtMs: number;
      sessionUID: string;
      queueEpoch: number;
      combatEpoch?: number;
      drsEpoch?: number;
      ersEpoch?: number;
      isTerminal?: boolean;
      category?: string;
      source?: 'f1_tactical' | 'f1_terminal';
    }) => {
      const nowMs = Date.now();
      reconcileClientVoiceAlertsQueue(nowMs);
      const cleanText = newItem.text.trim();
      if (!cleanText) return;

      const isTerminal =
        Boolean(newItem.isTerminal) || newItem.source === 'f1_terminal';
      const resolvedSource: 'f1_tactical' | 'f1_terminal' = isTerminal
        ? 'f1_terminal'
        : 'f1_tactical';

      const candidate = {
        ...newItem,
        text: cleanText,
        isTerminal,
        priority: isTerminal ? Math.max(3, newItem.priority) : newItem.priority,
        source: resolvedSource,
      };
      if (!isClientVoiceQueueItemValid(candidate, nowMs)) {
        sendF1RadioDeliveryAck(
          candidate,
          resolveClientF1DiscardAckState(candidate, nowMs, 'rejected_on_enqueue'),
          'rejected_on_enqueue'
        );
        recordF1AlertLifecycle(
          cleanText,
          resolvedSource,
          'discarded',
          'rejected_on_enqueue'
        );
        return;
      }

      const existing = pendingF1VoiceAlertsQueueRef.current;
      if (
        existing.some((item) => {
          if (item.source !== 'f1_tactical' && item.source !== 'f1_terminal') {
            return false;
          }
          if (candidate.alertId && item.alertId) {
            return item.alertId === candidate.alertId;
          }
          return item.text === cleanText;
        })
      ) {
        return;
      }

      const timerItems = existing.filter(
        (item) => item.source === 'system_timer'
      );
      let f1Items = existing.filter(
        (item) =>
          item.source === 'f1_tactical' || item.source === 'f1_terminal'
      );

      // Se entrar comunicado terminal, descarta qualquer alerta tático residual.
      // Alertas desportivos de prioridade 1 (ex.: lap_invalid, warning) coexistem com prioridades 2 e 3,
      // sendo ordenados por prioridade decrescente (3 > 2 > 1) e descartados apenas em overflow (> 4).
      if (isTerminal) {
        for (const oldItem of f1Items) {
          if (!oldItem.isTerminal && oldItem.source !== 'f1_terminal') {
            sendF1RadioDeliveryAck(
              oldItem,
              'CANCELLED',
              'superseded_by_terminal_alert'
            );
            recordF1AlertLifecycle(
              oldItem.text,
              oldItem.source,
              'discarded',
              'superseded_by_terminal_alert'
            );
          }
        }
        f1Items = f1Items.filter(
          (item) => Boolean(item.isTerminal) || item.source === 'f1_terminal'
        );
      }

      f1Items.push(candidate);
      f1Items.sort((a, b) => {
        const aTerm = Boolean(a.isTerminal) || a.source === 'f1_terminal' ? 1 : 0;
        const bTerm = Boolean(b.isTerminal) || b.source === 'f1_terminal' ? 1 : 0;
        if (bTerm !== aTerm) return bTerm - aTerm;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.createdAtMs - b.createdAtMs;
      });

      if (f1Items.length > 4) {
        const dropped = f1Items.slice(4);
        for (const d of dropped) {
          sendF1RadioDeliveryAck(d, 'CANCELLED', 'queue_capacity_overflow');
          recordF1AlertLifecycle(
            d.text,
            d.source,
            'discarded',
            'queue_capacity_overflow'
          );
        }
        f1Items = f1Items.slice(0, 4);
      }

      // Preserva alarmes do sistema na frente da fila
      pendingF1VoiceAlertsQueueRef.current = [...timerItems, ...f1Items];
    },
    [
      isClientVoiceQueueItemValid,
      reconcileClientVoiceAlertsQueue,
      recordF1AlertLifecycle,
      sendF1RadioDeliveryAck,
    ]
  );

  // Inicia a reprodução efetiva de um item da fila (F1 ou system_timer),
  // registando no histórico de mensagens APENAS quando a fala realmente começa (RADIO15).
  // O ACK PLAYING é emitido dentro de `speakWithJarvis` após validar `ttsEnabled`, evitando
  // transições `PLAYING` falsas quando o TTS está desligado.
  const startQueuedVoiceAlertPlayback = useCallback(
    (item: F1ClientVoiceQueueItem) => {
      if (item.source === 'f1_tactical' || item.source === 'f1_terminal') {
        setMessages((prev) => [
          {
            id: `f1-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            sender: 'jarvis',
            text: item.text,
            timestamp: new Date().toTimeString().slice(0, 8),
          },
          ...prev,
        ]);
      }
      recordF1AlertLifecycle(item.text, item.source, 'spoken');
      speakWithJarvisRef.current?.(item.text, undefined, {
        source: item.source,
        alertId: item.alertId,
        serverGenerationId: item.serverGenerationId,
        arbiterTier: item.arbiterTier,
        sessionUID: item.sessionUID,
        queueEpoch: item.queueEpoch,
        isTerminal: item.isTerminal,
        category: item.category,
      });
    },
    [recordF1AlertLifecycle]
  );

  // Cancelamento seletivo da fala F1 quando a sessão entra em estado terminal,
  // quando f1QueueEpoch aumenta (incluindo Flashback que desfaz estado terminal),
  // quando f1SessionUID muda, quando a estratégia de combate fica neutralizada
  // ou quando chega um alerta crítico F1 de nível 5 durante fala tática F1 de prioridade inferior (níveis 1..3).
  const cancelActiveF1TacticalSpeechIfObsolete = useCallback(
    (reason: string, incomingTier?: number) => {
      const currentMeta = activeSpeechMetaRef.current;
      if (!isJarvisSpeakingRef.current || !currentMeta) {
        return false;
      }
      const isSessionStillTerminal =
        lastF1SessionStateRef.current === 'PLAYER_FINISHED' ||
        lastF1SessionStateRef.current === 'SESSION_ENDED';
      const decision = evaluateClientF1SpeechInterruption(currentMeta, reason, {
        isSessionStillTerminal,
        incomingTier,
      });
      if (
        !decision.shouldInterrupt ||
        !decision.ackState ||
        (currentMeta.source !== 'f1_tactical' &&
          currentMeta.source !== 'f1_terminal')
      ) {
        return false;
      }

      speechGenerationIdRef.current += 1;
      sendF1RadioDeliveryAck(currentMeta, decision.ackState, reason);
      recordF1AlertLifecycle(
        lastSpokenJarvisTextRef.current || `(${currentMeta.source})`,
        currentMeta.source,
        'discarded',
        `active_speech_cancelled:${reason}`
      );

      if (speakingSafetyTimerRef.current) {
        window.clearTimeout(speakingSafetyTimerRef.current);
        speakingSafetyTimerRef.current = null;
      }
      if (speechTailGuardTimerRef.current) {
        window.clearTimeout(speechTailGuardTimerRef.current);
        speechTailGuardTimerRef.current = null;
      }

      if (activeTtsSourceRef.current) {
        try {
          activeTtsSourceRef.current.onended = null;
          activeTtsSourceRef.current.stop();
          activeTtsSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        activeTtsSourceRef.current = null;
      } else if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window
      ) {
        // Só cancela speechSynthesis porque confirmámos que a fala ativa era f1_tactical em fallback Web Speech
        window.speechSynthesis.cancel();
      }

      activeSpeechMetaRef.current = null;
      activeSpeechDeadlineMsRef.current = 0;
      isJarvisSpeakingRef.current = false;
      lastSpeechEndMsRef.current = Date.now();
      setRealTtsAudioActive(false);
      setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
      return true;
    },
    [recordF1AlertLifecycle, sendF1RadioDeliveryAck]
  );

  const liveTranscriptRef = useRef<string>('');
  liveTranscriptRef.current = liveTranscript;
  const hasGreetedSessionRef = useRef<boolean>(false);
  // Contrato imutável com useJarvisMicrophone.ts (protegido): permanece React.MutableRefObject<string | null>
  const pendingStartupGreetingRef = useRef<string | null>(null);
  const pendingStartupGreetingMetaRef = useRef<StartupGreetingPendingMeta | null>(null);
  const startupGreetingExpiryTimerRef = useRef<number | null>(null);
  const startupGreetingSupersededRef = useRef<boolean>(false);
  const hadLegitimateUserGestureRef = useRef<boolean>(false);
  const startupGreetingInitSeqRef = useRef<number>(0);
  const startupGreetingUnlockInFlightRef = useRef<boolean>(false);
  const startupUnlockListenersCleanupRef = useRef<(() => void) | null>(null);
  const startupAttachListenersRef = useRef<(() => void) | null>(null);
  const startupTryUnlockRef = useRef<(() => void) | null>(null);
  const [startupGreetingAwaitingInteraction, setStartupGreetingAwaitingInteraction] =
    useState<boolean>(false);
  const speechGenerationIdRef = useRef<number>(0);
  const activeSpeechDeadlineMsRef = useRef<number>(0);
  const commandRequestGenerationIdRef = useRef<number>(0);

  const cancelPendingStartupGreeting = useCallback(
    (markSuperseded = true) => {
      pendingStartupGreetingRef.current = null;
      if (pendingStartupGreetingMetaRef.current) {
        pendingStartupGreetingMetaRef.current = {
          ...pendingStartupGreetingMetaRef.current,
          cancelled: true,
        };
      }
      if (markSuperseded) {
        startupGreetingSupersededRef.current = true;
      }
      if (startupGreetingExpiryTimerRef.current !== null) {
        window.clearTimeout(startupGreetingExpiryTimerRef.current);
        startupGreetingExpiryTimerRef.current = null;
      }
      setStartupGreetingAwaitingInteraction(false);
      if (startupUnlockListenersCleanupRef.current) {
        startupUnlockListenersCleanupRef.current();
        startupUnlockListenersCleanupRef.current = null;
      }
    },
    []
  );

  const queuePendingStartupGreeting = useCallback(
    (greetTxt: string, existingMeta?: StartupGreetingPendingMeta | null) => {
      const clean = String(greetTxt || '').trim();
      if (!clean) return;
      if (
        startupGreetingSupersededRef.current ||
        isJarvisSpeakingRef.current ||
        isProcessingCommandRef.current ||
        isPttKeyPressedRef.current
      ) {
        cancelPendingStartupGreeting(true);
        return;
      }

      const nowMs = Date.now();
      const meta: StartupGreetingPendingMeta =
        existingMeta && !existingMeta.cancelled && !existingMeta.played
          ? existingMeta
          : {
              id: ++startupGreetingInitSeqRef.current,
              createdAtMs: nowMs,
              expiresAtMs: nowMs + STARTUP_GREETING_TTL_MS,
              cancelled: false,
              played: false,
            };

      const remainingMs = meta.expiresAtMs - nowMs;
      if (remainingMs <= 0) {
        cancelPendingStartupGreeting(true);
        return;
      }

      pendingStartupGreetingRef.current = clean;
      pendingStartupGreetingMetaRef.current = meta;
      setStartupGreetingAwaitingInteraction(true);
      startupAttachListenersRef.current?.();

      if (startupGreetingExpiryTimerRef.current !== null) {
        window.clearTimeout(startupGreetingExpiryTimerRef.current);
      }
      startupGreetingExpiryTimerRef.current = window.setTimeout(() => {
        startupGreetingExpiryTimerRef.current = null;
        cancelPendingStartupGreeting(true);
      }, remainingMs);
    },
    [cancelPendingStartupGreeting]
  );

  const handleSaveElevenLabsConfig = useCallback(
    (next: ElevenLabsVoiceConfig) => {
      setElevenLabsConfig(next);
      elevenLabsConfigRef.current = next;
      saveElevenLabsConfig(next);
    },
    []
  );

  // Exibe a legenda holográfica temporariamente e oculta após silêncio
  const triggerSubtitleBriefly = useCallback((durationMs = 5500) => {
    setSubtitleVisible(true);
    if (subtitleTimeoutRef.current) {
      window.clearTimeout(subtitleTimeoutRef.current);
    }
    subtitleTimeoutRef.current = window.setTimeout(() => {
      if (!isJarvisSpeakingRef.current && !isProcessingCommandRef.current) {
        setSubtitleVisible(false);
      }
    }, durationMs);
  }, []);

  const getOrCreateAudioContext = useCallback((): AudioContext | null => {
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) return null;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new Ctor();
      }
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  // Garante que o AnalyserNode único exista tanto para o Microfone quanto para o Áudio Real da ElevenLabs
  const getOrCreateAnalyser = useCallback((): {
    ctx: AudioContext;
    analyser: AnalyserNode;
  } | null => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return null;
    if (!analyserRef.current) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      analyserRef.current = analyser;
    }
    return { ctx, analyser: analyserRef.current };
  }, [getOrCreateAudioContext]);

  const setTelemetryMicAmp = useCallback((amp: number) => {
    setTelemetry((prev) => {
      if (prev.micAmp === amp) return prev;
      if (amp > 0 && Math.abs(prev.micAmp - amp) < 6) return prev;
      return { ...prev, micAmp: amp };
    });
  }, []);

  const refreshAvailableMicDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microfone #${idx + 1}`,
        }));
      setAvailableMicDevices(mics);
    } catch {
      // ignore
    }
  }, []);

  const {
    recognitionRef,
    isRecognitionRunningRef,
    interimCommitTimerRef,
    pendingInterimRef,
    accumulatedFinalRef,
    lastDraftTextRef,
    activeConversationUntilRef,
    startVoiceEngineRef,
    isWakeWordOrFollowUpActive,
    startAudioAndVoiceEngine,
    stopAudioAndVoiceEngine,
    startPttHold,
    stopPttHoldAndCommit,
    handleToggleCoreListening,
    handleToggleAlwaysListening,
    handleVolumeLevelUpdate,
  } = useJarvisMicrophone({
    voiceState,
    setVoiceState,
    setAlwaysListening,
    setMicStreamActive,
    setRealTtsAudioActive,
    setLiveTranscript,
    setFilteredPreviewText,
    setTelemetryMicAmp,
    audioCtxRef,
    activeTtsSourceRef,
    alwaysListeningRef,
    wakeWordOnlyRef,
    speechLangRef,
    pushToTalkModeRef,
    isPttKeyPressedRef,
    setIsPttKeyPressed,
    selectedMicDeviceIdRef,
    onMicPermissionGranted: refreshAvailableMicDevices,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    lastSpokenJarvisTextRef,
    lastSpeechStartMsRef,
    lastSpeechEndMsRef,
    lastCommandStartMsRef,
    speakingSafetyTimerRef,
    speechTailGuardTimerRef,
    speechGenerationIdRef,
    activeSpeechDeadlineMsRef,
    pendingStartupGreetingRef,
    queuedVoiceCommandRef,
    liveTranscriptRef,
    processUserCommandRef,
    getOrCreateAnalyser,
    triggerSubtitleBriefly,
  });

  useEffect(() => {
    refreshAvailableMicDevices();
    navigator.mediaDevices?.addEventListener?.(
      'devicechange',
      refreshAvailableMicDevices
    );
    return () => {
      navigator.mediaDevices?.removeEventListener?.(
        'devicechange',
        refreshAvailableMicDevices
      );
    };
  }, [refreshAvailableMicDevices]);

  const handleTogglePushToTalkMode = useCallback(
    (enabled: boolean) => {
      setPushToTalkMode(enabled);
      pushToTalkModeRef.current = enabled;
      try {
        localStorage.setItem('stark_hud_ptt_mode_v1', String(enabled));
      } catch {
        // ignore
      }
      if (enabled) {
        stopAudioAndVoiceEngine();
      }
    },
    [stopAudioAndVoiceEngine]
  );

  const handleChangePttKey = useCallback((code: string, label: string) => {
    setPttKeyCode(code);
    setPttKeyLabel(label);
    try {
      localStorage.setItem('stark_hud_ptt_key_code_v1', code);
      localStorage.setItem('stark_hud_ptt_key_label_v1', label);
    } catch {
      // ignore
    }
  }, []);

  const handleSelectMicDevice = useCallback(
    (deviceId: string) => {
      setSelectedMicDeviceId(deviceId);
      selectedMicDeviceIdRef.current = deviceId;
      try {
        localStorage.setItem('stark_hud_mic_device_id_v1', deviceId);
      } catch {
        // ignore
      }
      if (alwaysListeningRef.current) {
        startAudioAndVoiceEngine();
      }
    },
    [startAudioAndVoiceEngine]
  );

  // C-RISK-02: Se o selectedMicDeviceId guardado deixou de existir entre os dispositivos enumerados com deviceId concreto,
  // reverte de forma segura para o microfone padrão ('') sem loops de atualização nem bloqueio de captura.
  useEffect(() => {
    if (!selectedMicDeviceId) return;
    const concreteDeviceIds = availableMicDevices
      .map((d) => String(d?.deviceId || '').trim())
      .filter((id) => id.length > 0);
    if (concreteDeviceIds.length === 0) return;
    if (!concreteDeviceIds.includes(selectedMicDeviceId)) {
      selectedMicDeviceIdRef.current = '';
      setSelectedMicDeviceId('');
      try {
        localStorage.setItem('stark_hud_mic_device_id_v1', '');
      } catch {
        // ignore
      }
    }
  }, [availableMicDevices, selectedMicDeviceId]);

  const hasLoadedDiskStateRef = useRef<boolean>(false);
  const hydrationPhaseRef = useRef<
    'idle' | 'awaiting_react_commit' | 'committed' | 'failed'
  >('idle');
  const hydrationTokenRef = useRef<string | null>(null);
  const stateRevisionRef = useRef<number | null>(null);
  const pendingHydrationCommitRef = useRef<{
    stateRevision: number;
    hydrationToken: string;
    serverMemoriesJson: string;
    serverTasksJson: string;
    serverTimersJson: string;
    serverCustomItemsJson: string;
    serverPreferencesJson: string;
  } | null>(null);
  const lastConfirmedServerSnapshotRef = useRef<{
    stateRevision: number;
    hydrationToken: string;
    memoriesJson: string;
    tasksJson: string;
    timersJson: string;
    customItemsJson: string;
    preferencesJson: string;
  } | null>(null);
  const syncPausedByRevisionConflictRef = useRef<boolean>(false);
  const pendingUnsavedConflictRef = useRef<Record<string, unknown> | null>(
    null
  );
  const hydrationRetryTimerRef = useRef<number | null>(null);
  const pendingReplaceMemoriesRef = useRef<boolean>(false);
  const pendingMigrateLocalPreferencesRef = useRef<boolean>(false);
  const isSyncPostInFlightRef = useRef<boolean>(false);
  const hasQueuedSyncPostRef = useRef<boolean>(false);
  const needsImmediatePostHydrationSyncRef = useRef<boolean>(false);
  const pendingSessionStorageClearAfterSyncRef = useRef<boolean>(false);

  const buildCurrentPreferencesClient =
    useCallback((): PersistedUserPreferencesClient => {
      return sanitizeClientPreferencesSnapshot({
        speechLang: speechLangRef.current,
        wakeWordOnly: wakeWordOnlyRef.current,
        pushToTalkMode: pushToTalkModeRef.current,
        pttKeyCode: pttKeyCodeRef.current,
        pttKeyLabel: pttKeyLabelRef.current,
        selectedMicDeviceId: selectedMicDeviceIdRef.current,
        hudTheme: hudThemeRef.current,
        hudVisible: hudVisibleRef.current,
        ecoMode: ecoModeRef.current,
        ttsEnabled: ttsEnabledRef.current,
        f1HudPinned: f1HudPinnedRef.current,
        deletedPcItemIds: deletedPcItemIdsRef.current,
        elevenLabsConfig: elevenLabsConfigRef.current,
      });
    }, []);

  const applyPersistedPreferencesToClient = useCallback(
    (prefs: PersistedUserPreferencesClient) => {
      const prevSpeechLang = speechLangRef.current;
      speechLangRef.current = prefs.speechLang;
      setSpeechLang(prefs.speechLang);
      if (prefs.speechLang !== prevSpeechLang && alwaysListeningRef.current) {
        startVoiceEngineRef.current?.();
      }

      wakeWordOnlyRef.current = prefs.wakeWordOnly;
      setWakeWordOnly(prefs.wakeWordOnly);

      pushToTalkModeRef.current = prefs.pushToTalkMode;
      setPushToTalkMode(prefs.pushToTalkMode);

      pttKeyCodeRef.current = prefs.pttKeyCode;
      setPttKeyCode(prefs.pttKeyCode);

      pttKeyLabelRef.current = prefs.pttKeyLabel;
      setPttKeyLabel(prefs.pttKeyLabel);

      selectedMicDeviceIdRef.current = prefs.selectedMicDeviceId;
      setSelectedMicDeviceId(prefs.selectedMicDeviceId);

      hudThemeRef.current = prefs.hudTheme;
      setHudTheme(prefs.hudTheme);

      hudVisibleRef.current = prefs.hudVisible;
      setHudVisible(prefs.hudVisible);

      ecoModeRef.current = prefs.ecoMode;
      setEcoMode(prefs.ecoMode);

      ttsEnabledRef.current = prefs.ttsEnabled;
      setTtsEnabled(prefs.ttsEnabled);

      f1HudPinnedRef.current = prefs.f1HudPinned;
      setF1HudPinned(prefs.f1HudPinned);

      deletedPcItemIdsRef.current = prefs.deletedPcItemIds;
      setDeletedPcItemIds([...prefs.deletedPcItemIds]);

      // Preserva apiKey local do utilizador (C-RISK-01: o servidor nunca armazena nem devolve apiKey)
      const validModelId =
        prefs.voiceProfile.modelId === 'eleven_flash_v2_5' ||
        prefs.voiceProfile.modelId === 'eleven_turbo_v2_5' ||
        prefs.voiceProfile.modelId === 'eleven_multilingual_v2'
          ? prefs.voiceProfile.modelId
          : 'eleven_multilingual_v2';
      const nextElevenConfig: ElevenLabsVoiceConfig = {
        ...elevenLabsConfigRef.current,
        enabled: prefs.voiceProfile.enabled,
        voiceId: prefs.voiceProfile.voiceId,
        voiceName: prefs.voiceProfile.voiceName,
        modelId: validModelId,
        stability: prefs.voiceProfile.stability,
        similarityBoost: prefs.voiceProfile.similarityBoost,
        style: prefs.voiceProfile.styleExaggeration,
        useSpeakerBoost: prefs.voiceProfile.useSpeakerBoost,
      };
      elevenLabsConfigRef.current = nextElevenConfig;
      setElevenLabsConfig(nextElevenConfig);
      saveElevenLabsConfig(nextElevenConfig);

      try {
        localStorage.setItem('stark_hud_speech_lang_v1', prefs.speechLang);
        localStorage.setItem(
          'stark_hud_wake_word_only_v1',
          String(prefs.wakeWordOnly)
        );
        localStorage.setItem(
          'stark_hud_ptt_mode_v1',
          String(prefs.pushToTalkMode)
        );
        localStorage.setItem('stark_hud_ptt_key_code_v1', prefs.pttKeyCode);
        localStorage.setItem('stark_hud_ptt_key_label_v1', prefs.pttKeyLabel);
        localStorage.setItem(
          'stark_hud_mic_device_id_v1',
          prefs.selectedMicDeviceId
        );
        localStorage.setItem('stark_hud_theme_v1', prefs.hudTheme);
        localStorage.setItem(STORAGE_KEY_HUD_VISIBLE, String(prefs.hudVisible));
        localStorage.setItem(STORAGE_KEY_ECO_MODE, String(prefs.ecoMode));
        localStorage.setItem(STORAGE_KEY_TTS_ENABLED, String(prefs.ttsEnabled));
        localStorage.setItem(STORAGE_KEY_F1_PINNED, String(prefs.f1HudPinned));
        localStorage.setItem(
          STORAGE_KEY_DELETED_PC_ITEMS,
          JSON.stringify(prefs.deletedPcItemIds)
        );
      } catch {
        // ignore
      }
    },
    []
  );

  const sanitizeChefeTextClient = useCallback((rawText: string): string => {
    return sanitizeChefeTextWithMemories(rawText, memoriesRef.current || []);
  }, []);

  const syncRealPcCatalog = useCallback(async (forceRefresh = false) => {
    setIsScanningPc(true);
    try {
      const res = await jarvisFetch(
        forceRefresh
          ? '/api/jarvis/pc-catalog?refresh=1'
          : '/api/jarvis/pc-catalog'
      );
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.items)) {
          let deletedIds = new Set<string>(deletedPcItemIdsRef.current || []);
          try {
            const rawDel = localStorage.getItem(STORAGE_KEY_DELETED_PC_ITEMS);
            if (rawDel) {
              const arr = JSON.parse(rawDel);
              if (Array.isArray(arr)) {
                for (const id of arr) {
                  const cleanId = String(id || '').trim();
                  if (cleanId) deletedIds.add(cleanId);
                }
              }
            }
          } catch {
            // ignore
          }
          // Se o utilizador clicou explicitamente em "LER PC" (forceRefresh), limpa os ocultos para reexibir tudo o que está no PC
          if (forceRefresh) {
            deletedIds.clear();
            deletedPcItemIdsRef.current = [];
            setDeletedPcItemIds([]);
            try {
              localStorage.removeItem(STORAGE_KEY_DELETED_PC_ITEMS);
            } catch {
              // ignore
            }
          }
          setItems((prev) => {
            const customUserItems = prev.filter(
              (it) =>
                it?.id &&
                !LEGACY_FACTORY_ITEM_IDS.has(it.id) &&
                !it.id.startsWith('pc-') &&
                !it.id.startsWith('folder-') &&
                it.id !== 'app-edge-google' &&
                !deletedIds.has(it.id)
            );
            const scannedItems = (data.items as QuickLaunchItem[]).filter(
              (it) =>
                it?.id &&
                !LEGACY_FACTORY_ITEM_IDS.has(it.id) &&
                !deletedIds.has(it.id)
            );
            const seenKeys = new Set<string>();
            const combined: QuickLaunchItem[] = [];
            for (const item of [...customUserItems, ...scannedItems]) {
              const key = `${item.category}:${item.name.trim().toLowerCase()}`;
              if (!seenKeys.has(key)) {
                seenKeys.add(key);
                combined.push(item);
              }
            }
            itemsRef.current = combined;
            return combined;
          });
        }
      }
    } catch {
      // ignore
    } finally {
      setIsScanningPc(false);
    }
  }, []);

  const handleDeleteCatalogItem = useCallback((id: string) => {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    if (!cleanId.startsWith('custom-')) {
      setDeletedPcItemIds((prev) => {
        if (prev.includes(cleanId)) return prev;
        const next = [...prev, cleanId];
        deletedPcItemIdsRef.current = next;
        try {
          localStorage.setItem(
            STORAGE_KEY_DELETED_PC_ITEMS,
            JSON.stringify(next)
          );
        } catch {
          // ignore
        }
        return next;
      });
    }
    setItems((prev) => {
      const next = prev.filter((item) => item.id !== cleanId);
      itemsRef.current = next;
      return next;
    });
  }, []);

  const extractCustomCatalogItemsClient = useCallback(
    (list: QuickLaunchItem[]): QuickLaunchItem[] => {
      if (!Array.isArray(list)) return [];
      return list.filter(
        (it) =>
          Boolean(it?.id) &&
          String(it.id).startsWith('custom-') &&
          !LEGACY_FACTORY_ITEM_IDS.has(it.id)
      );
    },
    []
  );

  const reconcileStateOnHttp409Client = useCallback(
    (conflictPayload: Record<string, unknown> | null) => {
      const currentState = conflictPayload?.currentState as
        | {
            stateRevision?: number;
            hydrationToken?: string;
            memories?: EvolutionaryMemoryItem[] | null;
            tasks?: HudTask[] | null;
            items?: QuickLaunchItem[] | null;
            timers?: HudTimer[] | null;
            preferences?: PersistedUserPreferencesClient | null;
          }
        | undefined;
      if (
        !currentState ||
        typeof currentState.stateRevision !== 'number' ||
        typeof currentState.hydrationToken !== 'string'
      ) {
        return;
      }

      const baseline = lastConfirmedServerSnapshotRef.current;
      const localMem = memoriesRef.current || [];
      const localTasks = tasksRef.current || [];
      const localTimers = timersRef.current || [];
      const localCustom = extractCustomCatalogItemsClient(
        itemsRef.current || []
      );
      const localPrefs = buildCurrentPreferencesClient();

      const serverMem: EvolutionaryMemoryItem[] = Array.isArray(
        currentState.memories
      )
        ? currentState.memories.filter(
            (m) => m?.fatoOuRegra && !isLegacyDemoMemoryClient(m)
          )
        : [];
      const serverTasks: HudTask[] = Array.isArray(currentState.tasks)
        ? (currentState.tasks as HudTask[]).filter(
            (t) => !isLegacyDemoTaskClient(t)
          )
        : [];
      const nowMs = Date.now();
      const serverTimers: HudTimer[] = Array.isArray(currentState.timers)
        ? currentState.timers
            .filter((tm: HudTimer) => !tm.completed)
            .map((tm: HudTimer) => {
              if (tm.running && tm.targetTimestampMs) {
                const rem = Math.ceil((tm.targetTimestampMs - nowMs) / 1000);
                if (rem <= 0) {
                  return {
                    ...tm,
                    remainingSeconds: 0,
                    running: false,
                    completed: true,
                  };
                }
                return { ...tm, remainingSeconds: rem };
              }
              return tm;
            })
            .filter((tm: HudTimer) => !tm.completed)
        : [];
      const serverCustom = extractCustomCatalogItemsClient(
        Array.isArray(currentState.items)
          ? (currentState.items as QuickLaunchItem[])
          : []
      );
      const serverPrefs: PersistedUserPreferencesClient | null =
        currentState.preferences &&
        typeof currentState.preferences === 'object'
          ? currentState.preferences
          : null;

      const localMemJson = JSON.stringify(localMem);
      const localTasksJson = JSON.stringify(localTasks);
      const localTimersJson = JSON.stringify(localTimers);
      const localCustomJson = JSON.stringify(localCustom);
      const localPrefsJson = JSON.stringify(localPrefs);

      const serverMemJson = JSON.stringify(serverMem);
      const serverTasksJson = JSON.stringify(serverTasks);
      const serverTimersJson = JSON.stringify(serverTimers);
      const serverCustomJson = JSON.stringify(serverCustom);
      const serverPrefsJson = serverPrefs ? JSON.stringify(serverPrefs) : '';

      const dirtyMemories = baseline
        ? localMemJson !== baseline.memoriesJson &&
          localMemJson !== serverMemJson
        : localMem.length > 0 && localMemJson !== serverMemJson;
      const dirtyTasks = baseline
        ? localTasksJson !== baseline.tasksJson &&
          localTasksJson !== serverTasksJson
        : localTasks.length > 0 && localTasksJson !== serverTasksJson;
      const dirtyTimers = baseline
        ? localTimersJson !== baseline.timersJson &&
          localTimersJson !== serverTimersJson
        : localTimers.length > 0 && localTimersJson !== serverTimersJson;
      const dirtyCustom = baseline
        ? localCustomJson !== baseline.customItemsJson &&
          localCustomJson !== serverCustomJson
        : localCustom.length > 0 && localCustomJson !== serverCustomJson;
      const dirtyPreferences = baseline
        ? localPrefsJson !== baseline.preferencesJson &&
          (serverPrefs === null || localPrefsJson !== serverPrefsJson)
        : serverPrefs !== null && localPrefsJson !== serverPrefsJson;

      const hasPendingLocalChanges =
        dirtyMemories ||
        dirtyTasks ||
        dirtyTimers ||
        dirtyCustom ||
        dirtyPreferences;

      // Atualiza apenas coleções sem alterações locais pendentes; preserva trabalho local não guardado
      if (!dirtyMemories) {
        memoriesRef.current = serverMem;
        setMemories([...serverMem]);
      }
      if (!dirtyTasks) {
        tasksRef.current = serverTasks;
        setTasks([...serverTasks]);
      }
      if (!dirtyTimers) {
        timersRef.current = serverTimers;
        setTimers([...serverTimers]);
      }
      if (!dirtyCustom) {
        setItems((prev) => {
          const nonCustom = prev.filter(
            (it) => !String(it?.id || '').startsWith('custom-')
          );
          const merged = [...serverCustom, ...nonCustom];
          itemsRef.current = merged;
          return merged;
        });
      }
      if (!dirtyPreferences && serverPrefs) {
        applyPersistedPreferencesToClient(serverPrefs);
      }

      if (hasPendingLocalChanges) {
        syncPausedByRevisionConflictRef.current = true;
        let parsedBaseSnapshot: Record<string, unknown> | undefined;
        if (baseline) {
          try {
            parsedBaseSnapshot = {
              memories: JSON.parse(baseline.memoriesJson || '[]'),
              tasks: JSON.parse(baseline.tasksJson || '[]'),
              timers: JSON.parse(baseline.timersJson || '[]'),
              customItems: JSON.parse(baseline.customItemsJson || '[]'),
              preferences: baseline.preferencesJson
                ? JSON.parse(baseline.preferencesJson)
                : null,
            };
          } catch {
            parsedBaseSnapshot = undefined;
          }
        }
        const conflictRecord = {
          detectedAt: new Date().toISOString(),
          baseRevision: baseline?.stateRevision ?? -1,
          serverRevision: currentState.stateRevision,
          dirtyCollections: {
            memories: dirtyMemories,
            tasks: dirtyTasks,
            timers: dirtyTimers,
            customItems: dirtyCustom,
            preferences: dirtyPreferences,
          },
          baseSnapshot: parsedBaseSnapshot,
          pendingLocal: {
            memories: localMem,
            tasks: localTasks,
            timers: localTimers,
            customItems: localCustom,
            preferences: localPrefs,
          },
        };
        pendingUnsavedConflictRef.current = conflictRecord;
        try {
          sessionStorage.setItem(
            'jarvis_pending_conflict_v5b3b2',
            JSON.stringify(conflictRecord)
          );
        } catch {
          // ignore
        }
        setLogs((prev) => [
          {
            id: `log-409-${Date.now()}`,
            timestamp: new Date().toTimeString().slice(0, 8),
            level: 'WARN',
            command: 'STATE_SYNC',
            detail: `Conflito de revisão HTTP 409 (rev ${currentState.stateRevision}): alterações locais pendentes preservadas e sincronização automática pausada.`,
            latencyMs: 0,
          },
          ...prev.slice(0, 49),
        ]);
      } else {
        syncPausedByRevisionConflictRef.current = false;
        pendingUnsavedConflictRef.current = null;
        stateRevisionRef.current = currentState.stateRevision;
        hydrationTokenRef.current = currentState.hydrationToken;
        lastConfirmedServerSnapshotRef.current = {
          stateRevision: currentState.stateRevision,
          hydrationToken: currentState.hydrationToken,
          memoriesJson: serverMemJson,
          tasksJson: serverTasksJson,
          timersJson: serverTimersJson,
          customItemsJson: serverCustomJson,
          preferencesJson: serverPrefsJson || localPrefsJson,
        };
        try {
          sessionStorage.removeItem('jarvis_pending_conflict_v5b3b2');
          sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
        } catch {
          // ignore
        }
      }
    },
    [
      applyPersistedPreferencesToClient,
      buildCurrentPreferencesClient,
      extractCustomCatalogItemsClient,
    ]
  );

  // Grupo C (B3-DEF-05 + B3-RISK-02 + V5-B3-C): Fluxo único e controlado de POST /api/jarvis/state com semáforo in-flight
  const executeControlledStateSyncPost = useCallback(
    (options?: { keepalive?: boolean }) => {
      if (
        !hasLoadedDiskStateRef.current ||
        hydrationPhaseRef.current !== 'committed' ||
        !hydrationTokenRef.current ||
        stateRevisionRef.current === null ||
        syncPausedByRevisionConflictRef.current
      ) {
        return;
      }

      if (isSyncPostInFlightRef.current && !options?.keepalive) {
        hasQueuedSyncPostRef.current = true;
        return;
      }

      const currentMemories = memoriesRef.current || [];
      const currentTasks = tasksRef.current || [];
      const currentItems = itemsRef.current || [];
      const currentTimers = timersRef.current || [];
      const currentCustom = extractCustomCatalogItemsClient(currentItems);
      const currentPrefs = buildCurrentPreferencesClient();

      const baseline = lastConfirmedServerSnapshotRef.current;
      const curMemJson = JSON.stringify(currentMemories);
      const curTasksJson = JSON.stringify(currentTasks);
      const curTimersJson = JSON.stringify(currentTimers);
      const curCustomJson = JSON.stringify(currentCustom);
      const curPrefsJson = JSON.stringify(currentPrefs);

      if (
        baseline &&
        !needsImmediatePostHydrationSyncRef.current &&
        !pendingReplaceMemoriesRef.current &&
        !pendingMigrateLocalPreferencesRef.current &&
        curMemJson === baseline.memoriesJson &&
        curTasksJson === baseline.tasksJson &&
        curTimersJson === baseline.timersJson &&
        curCustomJson === baseline.customItemsJson &&
        curPrefsJson === baseline.preferencesJson
      ) {
        try {
          sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
        } catch {
          // ignore
        }
        return;
      }

      const replaceMemFlag = pendingReplaceMemoriesRef.current;
      const migrateLocalPrefsFlag = pendingMigrateLocalPreferencesRef.current;
      if (!options?.keepalive) {
        isSyncPostInFlightRef.current = true;
      }

      jarvisFetch('/api/jarvis/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: Boolean(options?.keepalive),
        body: JSON.stringify({
          memories: currentMemories,
          tasks: currentTasks,
          items: currentItems,
          timers: currentTimers,
          preferences: currentPrefs,
          migratingLocalPreferences: migrateLocalPrefsFlag,
          replaceMemories: replaceMemFlag,
          hydrationToken: hydrationTokenRef.current,
          baseRevision: stateRevisionRef.current,
          clientHydrated: true,
          confirmEmptyCollections: {
            memories: currentMemories.length === 0,
            tasks: currentTasks.length === 0,
            timers: currentTimers.length === 0,
            customItems: currentCustom.length === 0,
          },
        }),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => null);
          if (res.status === 409) {
            reconcileStateOnHttp409Client(data);
            return;
          }
          if (
            res.ok &&
            data?.ok === true &&
            typeof data.stateRevision === 'number' &&
            typeof data.hydrationToken === 'string'
          ) {
            stateRevisionRef.current = data.stateRevision;
            hydrationTokenRef.current = data.hydrationToken;
            pendingReplaceMemoriesRef.current = false;
            pendingMigrateLocalPreferencesRef.current = false;
            needsImmediatePostHydrationSyncRef.current = false;

            let confirmedMemories = currentMemories;
            if (Array.isArray(data.memories)) {
              const serverMergedMemories = (
                data.memories as EvolutionaryMemoryItem[]
              ).filter((m) => m?.fatoOuRegra && !isLegacyDemoMemoryClient(m));
              if (
                JSON.stringify(serverMergedMemories) !==
                JSON.stringify(currentMemories)
              ) {
                confirmedMemories = serverMergedMemories;
                memoriesRef.current = serverMergedMemories;
                setMemories([...serverMergedMemories]);
              }
            }

            let confirmedPrefsJson = curPrefsJson;
            if (data.preferences && typeof data.preferences === 'object') {
              confirmedPrefsJson = JSON.stringify(data.preferences);
            }

            const confirmedMemJson = JSON.stringify(confirmedMemories);
            lastConfirmedServerSnapshotRef.current = {
              stateRevision: data.stateRevision,
              hydrationToken: data.hydrationToken,
              memoriesJson: confirmedMemJson,
              tasksJson: curTasksJson,
              timersJson: curTimersJson,
              customItemsJson: curCustomJson,
              preferencesJson: confirmedPrefsJson,
            };

            try {
              localStorage.setItem(STORAGE_KEY_MEMORIES, confirmedMemJson);
              localStorage.setItem(
                STORAGE_KEY_CATALOG,
                JSON.stringify(currentItems)
              );
              localStorage.setItem(STORAGE_KEY_PREFS_MIGRATED, 'true');
              sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
              if (pendingSessionStorageClearAfterSyncRef.current) {
                sessionStorage.removeItem('jarvis_pending_conflict_v5b3b2');
                pendingSessionStorageClearAfterSyncRef.current = false;
                pendingUnsavedConflictRef.current = null;
              }
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!options?.keepalive) {
            isSyncPostInFlightRef.current = false;
            if (
              hasQueuedSyncPostRef.current &&
              !syncPausedByRevisionConflictRef.current
            ) {
              hasQueuedSyncPostRef.current = false;
              executeControlledStateSyncPost();
            }
          }
        });
    },
    [
      buildCurrentPreferencesClient,
      extractCustomCatalogItemsClient,
      reconcileStateOnHttp409Client,
    ]
  );

  // B3-DEF-05: handleDeleteMemoryRule nunca faz chamada HTTP dentro do updater setMemories;
  // sinaliza pendingReplaceMemoriesRef = true e delega ao fluxo único e controlado de POST!
  const handleDeleteMemoryRule = useCallback((id: string) => {
    pendingReplaceMemoriesRef.current = true;
    setMemories((prev) => {
      const next = prev.filter((m) => m.id !== id);
      memoriesRef.current = next;
      return next;
    });
  }, []);

  // Carrega estado persistido em disco (jarvis-memory.json) + barreira real de hidratação V5-B3-B2/B3/C
  useEffect(() => {
    let unmounted = false;

    const hydrateFromServer = () => {
      jarvisFetch('/api/jarvis/state')
        .then((r) => (r.ok ? r.json() : null))
        .then((disk) => {
          if (unmounted) return;
          if (
            !disk ||
            disk.ok !== true ||
            typeof disk.hydrationToken !== 'string' ||
            !disk.hydrationToken.trim() ||
            typeof disk.stateRevision !== 'number'
          ) {
            // Barreira V5-B3-B2: GET falhou ou devolveu envelope incompleto -> NUNCA autoriza POST!
            hasLoadedDiskStateRef.current = false;
            hydrationPhaseRef.current = 'failed';
            hydrationTokenRef.current = null;
            stateRevisionRef.current = null;
            syncRealPcCatalog(false);
            if (hydrationRetryTimerRef.current) {
              window.clearTimeout(hydrationRetryTimerRef.current);
            }
            hydrationRetryTimerRef.current = window.setTimeout(() => {
              if (!unmounted && hydrationPhaseRef.current !== 'committed') {
                hydrateFromServer();
              }
            }, 2500);
            return;
          }

          const isServerAuthoritative = disk.stateRevision >= 1;

          // B3-DEF-02: Quando stateRevision >= 1, o servidor é a única fonte autoritativa!
          // Memórias ou atalhos custom-* apagados no servidor NUNCA ressuscitam a partir do localStorage.
          const cleanServerMemories: EvolutionaryMemoryItem[] = [];
          const seenServerMem = new Set<string>();
          const rawMemSource: EvolutionaryMemoryItem[] = isServerAuthoritative
            ? Array.isArray(disk.memories)
              ? disk.memories
              : []
            : Array.isArray(disk.memories) && disk.memories.length > 0
            ? disk.memories
            : memoriesRef.current || [];

          for (const m of rawMemSource) {
            const rule = String(m?.fatoOuRegra || '').trim();
            if (!rule || isLegacyDemoMemoryClient(m)) continue;
            const key = rule.toLowerCase();
            if (!seenServerMem.has(key)) {
              seenServerMem.add(key);
              cleanServerMemories.push(m);
            }
          }

          const cleanServerTasks: HudTask[] = isServerAuthoritative
            ? Array.isArray(disk.tasks)
              ? (disk.tasks as HudTask[]).filter(
                  (t) => !isLegacyDemoTaskClient(t)
                )
              : []
            : Array.isArray(disk.tasks) && disk.tasks.length > 0
            ? (disk.tasks as HudTask[]).filter(
                (t) => !isLegacyDemoTaskClient(t)
              )
            : (tasksRef.current || []).filter(
                (t) => !isLegacyDemoTaskClient(t)
              );

          // B3-DEF-07: Trata alarmes/temporizadores expirados enquanto o Jarvis esteve fechado
          // sem agendar remainingSeconds = 1 (evita disparo sonoro tardio e repetição a cada F5)
          const nowMs = Date.now();
          const expiredDuringDowntime: HudTimer[] = [];
          const cleanServerTimers: HudTimer[] = [];
          let needsTimerCleanupSync = false;
          const rawTimersSource: HudTimer[] = isServerAuthoritative
            ? Array.isArray(disk.timers)
              ? disk.timers
              : []
            : Array.isArray(disk.timers) && disk.timers.length > 0
            ? disk.timers
            : timersRef.current || [];

          for (const tm of rawTimersSource) {
            if (!tm || typeof tm !== 'object') continue;
            if (tm.completed) {
              needsTimerCleanupSync = true;
              continue;
            }
            if (tm.running) {
              if (
                typeof tm.targetTimestampMs === 'number' &&
                Number.isFinite(tm.targetTimestampMs) &&
                tm.targetTimestampMs > 0
              ) {
                const diffSec = Math.ceil((tm.targetTimestampMs - nowMs) / 1000);
                if (diffSec <= 0) {
                  expiredDuringDowntime.push({
                    ...tm,
                    remainingSeconds: 0,
                    running: false,
                    completed: true,
                  });
                  needsTimerCleanupSync = true;
                  continue;
                }
                cleanServerTimers.push({
                  ...tm,
                  remainingSeconds: diffSec,
                });
              } else {
                const safeRem = Math.max(
                  1,
                  Math.floor(Number(tm.remainingSeconds) || 1)
                );
                cleanServerTimers.push({
                  ...tm,
                  remainingSeconds: safeRem,
                  targetTimestampMs: nowMs + safeRem * 1000,
                });
              }
            } else {
              cleanServerTimers.push({ ...tm });
            }
          }

          if (expiredDuringDowntime.length > 0) {
            const labels = expiredDuringDowntime
              .map((t) => `"${t.label}"`)
              .join(', ');
            setLogs((prev) => [
              {
                id: `log-expired-timer-${Date.now()}`,
                timestamp: new Date().toTimeString().slice(0, 8),
                level: 'INFO',
                command: 'TIMER_EXPIRED_OFFLINE',
                detail: `Temporizador/alarme concluído enquanto o Jarvis esteve encerrado: ${labels}.`,
                latencyMs: 0,
              },
              ...prev.slice(0, 49),
            ]);
          }

          const cleanServerCustomItems = isServerAuthoritative
            ? extractCustomCatalogItemsClient(
                Array.isArray(disk.items)
                  ? (disk.items as QuickLaunchItem[])
                  : []
              )
            : extractCustomCatalogItemsClient(
                Array.isArray(disk.items) && disk.items.length > 0
                  ? (disk.items as QuickLaunchItem[])
                  : itemsRef.current || []
              );

          const cleanServerPreferences: PersistedUserPreferencesClient | null =
            disk.preferences && typeof disk.preferences === 'object'
              ? (disk.preferences as PersistedUserPreferencesClient)
              : null;

          const currentLocalPreferences = buildCurrentPreferencesClient();
          let finalMemories = cleanServerMemories;
          let finalTasks = cleanServerTasks;
          let finalTimers = cleanServerTimers;
          let finalCustomItems = cleanServerCustomItems;
          let finalPreferences: PersistedUserPreferencesClient =
            cleanServerPreferences || currentLocalPreferences;

          // C-DEF-02: Se o servidor/cofre ainda não possui preferências (disk.preferences === null),
          // verifica se existiam preferências válidas no localStorage antes da montagem para migração única e segura.
          if (!cleanServerPreferences) {
            let alreadyMigrated = false;
            try {
              alreadyMigrated =
                localStorage.getItem(STORAGE_KEY_PREFS_MIGRATED) === 'true';
            } catch {
              alreadyMigrated = false;
            }
            if (
              hasPreExistingLocalStoragePrefsRef.current &&
              !alreadyMigrated
            ) {
              try {
                if (!localStorage.getItem(STORAGE_KEY_PREFS_PRE_MIGRATION)) {
                  localStorage.setItem(
                    STORAGE_KEY_PREFS_PRE_MIGRATION,
                    JSON.stringify({
                      capturedAt: new Date().toISOString(),
                      preferences: currentLocalPreferences,
                    })
                  );
                }
              } catch {
                // ignore
              }
              pendingMigrateLocalPreferencesRef.current = true;
              needsImmediatePostHydrationSyncRef.current = true;
            }
          }

          if (needsTimerCleanupSync) {
            needsImmediatePostHydrationSyncRef.current = true;
          }

          // B3-DEF-01 + B3-DEF-06 + V5-B3-C: Recuperação 3-way de alterações locais pendentes em sessionStorage após F5
          let rawPendingSession: string | null = null;
          try {
            rawPendingSession =
              sessionStorage.getItem('jarvis_pending_conflict_v5b3b2') ||
              sessionStorage.getItem('jarvis_pending_journal_v5b3b3');
          } catch {
            rawPendingSession = null;
          }

          if (rawPendingSession) {
            try {
              const parsedPending = JSON.parse(rawPendingSession) as {
                baseRevision?: number;
                dirtyCollections?: {
                  memories?: boolean;
                  tasks?: boolean;
                  timers?: boolean;
                  customItems?: boolean;
                  preferences?: boolean;
                };
                baseSnapshot?: {
                  memories?: EvolutionaryMemoryItem[];
                  tasks?: HudTask[];
                  timers?: HudTimer[];
                  customItems?: QuickLaunchItem[];
                  preferences?: PersistedUserPreferencesClient | null;
                };
                pendingLocal?: {
                  memories?: EvolutionaryMemoryItem[];
                  tasks?: HudTask[];
                  timers?: HudTimer[];
                  customItems?: QuickLaunchItem[];
                  preferences?: PersistedUserPreferencesClient | null;
                };
              };

              if (parsedPending && parsedPending.pendingLocal) {
                let hasAmbiguousConflict = false;
                let hadLocalMemoryDeletion = false;

                const reconcile3WayClient = <T,>(
                  baseList: T[] | undefined,
                  localList: T[],
                  serverList: T[],
                  isDirtyFlag: boolean,
                  getKey: (it: T) => string,
                  getComparableJson: (it: T) => string
                ): {
                  reconciled: T[];
                  hadLocalDeletion: boolean;
                  changedVsServer: boolean;
                } => {
                  if (!isDirtyFlag) {
                    return {
                      reconciled: serverList,
                      hadLocalDeletion: false,
                      changedVsServer: false,
                    };
                  }
                  const effectiveBase =
                    baseList !== undefined
                      ? baseList
                      : parsedPending.baseRevision === disk.stateRevision
                      ? serverList
                      : undefined;

                  if (!effectiveBase) {
                    const lJson = JSON.stringify(
                      localList.map(getComparableJson)
                    );
                    const sJson = JSON.stringify(
                      serverList.map(getComparableJson)
                    );
                    if (lJson !== sJson) {
                      hasAmbiguousConflict = true;
                    }
                    return {
                      reconciled: localList,
                      hadLocalDeletion: localList.length < serverList.length,
                      changedVsServer: lJson !== sJson,
                    };
                  }

                  const baseMap = new Map<string, T>();
                  for (const it of effectiveBase) {
                    const k = getKey(it);
                    if (k) baseMap.set(k, it);
                  }
                  const localMap = new Map<string, T>();
                  for (const it of localList) {
                    const k = getKey(it);
                    if (k) localMap.set(k, it);
                  }
                  const serverMap = new Map<string, T>();
                  for (const it of serverList) {
                    const k = getKey(it);
                    if (k) serverMap.set(k, it);
                  }

                  const orderedKeys: string[] = [];
                  const seenK = new Set<string>();
                  for (const it of [
                    ...localList,
                    ...serverList,
                    ...effectiveBase,
                  ]) {
                    const k = getKey(it);
                    if (k && !seenK.has(k)) {
                      seenK.add(k);
                      orderedKeys.push(k);
                    }
                  }

                  const reconciled: T[] = [];
                  let hadLocalDeletion = false;

                  for (const k of orderedKeys) {
                    const bIt = baseMap.get(k);
                    const lIt = localMap.get(k);
                    const sIt = serverMap.get(k);

                    const bJ = bIt !== undefined ? getComparableJson(bIt) : null;
                    const lJ = lIt !== undefined ? getComparableJson(lIt) : null;
                    const sJ = sIt !== undefined ? getComparableJson(sIt) : null;

                    const localChanged = bJ !== lJ;
                    const serverChanged = bJ !== sJ;

                    if (!localChanged) {
                      if (sIt !== undefined) reconciled.push(sIt);
                    } else if (!serverChanged) {
                      if (lIt !== undefined) {
                        reconciled.push(lIt);
                      } else if (bIt !== undefined) {
                        hadLocalDeletion = true;
                      }
                    } else if (lJ === sJ) {
                      if (lIt !== undefined) {
                        reconciled.push(lIt);
                      } else if (bIt !== undefined) {
                        hadLocalDeletion = true;
                      }
                    } else {
                      hasAmbiguousConflict = true;
                      if (lIt !== undefined) {
                        reconciled.push(lIt);
                      } else if (sIt !== undefined) {
                        reconciled.push(sIt);
                      }
                    }
                  }

                  const recJ = JSON.stringify(
                    reconciled.map(getComparableJson)
                  );
                  const srvJ = JSON.stringify(
                    serverList.map(getComparableJson)
                  );
                  return {
                    reconciled,
                    hadLocalDeletion,
                    changedVsServer: recJ !== srvJ,
                  };
                };

                const bSnap = parsedPending.baseSnapshot;
                const dFlags = parsedPending.dirtyCollections || {
                  memories: true,
                  tasks: true,
                  timers: true,
                  customItems: true,
                };

                const mem3 = reconcile3WayClient<EvolutionaryMemoryItem>(
                  bSnap?.memories,
                  Array.isArray(parsedPending.pendingLocal.memories)
                    ? parsedPending.pendingLocal.memories
                    : cleanServerMemories,
                  cleanServerMemories,
                  Boolean(dFlags.memories),
                  (m) =>
                    String(m?.fatoOuRegra || m?.id || '')
                      .trim()
                      .toLowerCase(),
                  (m) =>
                    JSON.stringify({
                      categoria: String(m?.categoria || 'preferencia').trim(),
                      fatoOuRegra: String(m?.fatoOuRegra || '')
                        .trim()
                        .toLowerCase(),
                    })
                );

                const task3 = reconcile3WayClient<HudTask>(
                  bSnap?.tasks,
                  Array.isArray(parsedPending.pendingLocal.tasks)
                    ? parsedPending.pendingLocal.tasks
                    : cleanServerTasks,
                  cleanServerTasks,
                  Boolean(dFlags.tasks),
                  (t) => String(t?.id || t?.title || '').trim(),
                  (t) =>
                    JSON.stringify({
                      id: t?.id,
                      title: t?.title,
                      done: Boolean(t?.done),
                    })
                );

                const timer3 = reconcile3WayClient<HudTimer>(
                  bSnap?.timers,
                  Array.isArray(parsedPending.pendingLocal.timers)
                    ? parsedPending.pendingLocal.timers
                    : cleanServerTimers,
                  cleanServerTimers,
                  Boolean(dFlags.timers),
                  (tm) => String(tm?.id || tm?.label || '').trim(),
                  (tm) =>
                    JSON.stringify({
                      id: tm?.id,
                      label: tm?.label,
                      totalSeconds: tm?.totalSeconds,
                      running: Boolean(tm?.running),
                      completed: Boolean(tm?.completed),
                      targetTimestampMs: tm?.targetTimestampMs,
                    })
                );

                const custom3 = reconcile3WayClient<QuickLaunchItem>(
                  bSnap?.customItems,
                  Array.isArray(parsedPending.pendingLocal.customItems)
                    ? parsedPending.pendingLocal.customItems
                    : cleanServerCustomItems,
                  cleanServerCustomItems,
                  Boolean(dFlags.customItems),
                  (it) => String(it?.id || '').trim(),
                  (it) =>
                    JSON.stringify({
                      id: it?.id,
                      name: it?.name,
                      targetPath: it?.targetPath,
                    })
                );

                let prefsChangedVsServer = false;
                if (
                  dFlags.preferences &&
                  parsedPending.pendingLocal.preferences
                ) {
                  const pLocal = parsedPending.pendingLocal.preferences;
                  const pBase =
                    bSnap?.preferences !== undefined
                      ? bSnap.preferences
                      : parsedPending.baseRevision === disk.stateRevision
                      ? cleanServerPreferences
                      : undefined;
                  if (!cleanServerPreferences) {
                    finalPreferences = pLocal;
                    prefsChangedVsServer = true;
                  } else if (!pBase) {
                    if (
                      JSON.stringify(pLocal) !==
                      JSON.stringify(cleanServerPreferences)
                    ) {
                      hasAmbiguousConflict = true;
                      finalPreferences = pLocal;
                      prefsChangedVsServer = true;
                    }
                  } else {
                    const mergedPrefs: PersistedUserPreferencesClient = {
                      ...cleanServerPreferences,
                      voiceProfile: { ...cleanServerPreferences.voiceProfile },
                    };
                    const topFields: (keyof Omit<
                      PersistedUserPreferencesClient,
                      'voiceProfile'
                    >)[] = [
                      'speechLang',
                      'wakeWordOnly',
                      'pushToTalkMode',
                      'pttKeyCode',
                      'pttKeyLabel',
                      'selectedMicDeviceId',
                      'hudTheme',
                      'hudVisible',
                      'ecoMode',
                      'ttsEnabled',
                      'f1HudPinned',
                      'deletedPcItemIds',
                    ];
                    for (const f of topFields) {
                      const bV = JSON.stringify(pBase[f]);
                      const lV = JSON.stringify(pLocal[f]);
                      const sV = JSON.stringify(cleanServerPreferences[f]);
                      if (bV !== lV && bV === sV) {
                        (mergedPrefs as unknown as Record<string, unknown>)[f] =
                          pLocal[f];
                      } else if (bV !== lV && bV !== sV && lV !== sV) {
                        hasAmbiguousConflict = true;
                        (mergedPrefs as unknown as Record<string, unknown>)[f] =
                          pLocal[f];
                      }
                    }
                    const vpFields: (keyof PersistedVoiceProfilePreferencesClient)[] =
                      [
                        'enabled',
                        'voiceId',
                        'voiceName',
                        'modelId',
                        'stability',
                        'similarityBoost',
                        'styleExaggeration',
                        'useSpeakerBoost',
                      ];
                    for (const vf of vpFields) {
                      const bV = JSON.stringify(pBase.voiceProfile?.[vf]);
                      const lV = JSON.stringify(pLocal.voiceProfile?.[vf]);
                      const sV = JSON.stringify(
                        cleanServerPreferences.voiceProfile?.[vf]
                      );
                      if (bV !== lV && bV === sV) {
                        (
                          mergedPrefs.voiceProfile as unknown as Record<
                            string,
                            unknown
                          >
                        )[vf] = pLocal.voiceProfile[vf];
                      } else if (bV !== lV && bV !== sV && lV !== sV) {
                        hasAmbiguousConflict = true;
                        (
                          mergedPrefs.voiceProfile as unknown as Record<
                            string,
                            unknown
                          >
                        )[vf] = pLocal.voiceProfile[vf];
                      }
                    }
                    finalPreferences = mergedPrefs;
                    prefsChangedVsServer =
                      JSON.stringify(mergedPrefs) !==
                      JSON.stringify(cleanServerPreferences);
                  }
                }

                finalMemories = mem3.reconciled;
                finalTasks = task3.reconciled;
                finalTimers = timer3.reconciled;
                finalCustomItems = custom3.reconciled;
                hadLocalMemoryDeletion = mem3.hadLocalDeletion;

                const hasPendingToSync =
                  mem3.changedVsServer ||
                  task3.changedVsServer ||
                  timer3.changedVsServer ||
                  custom3.changedVsServer ||
                  prefsChangedVsServer;

                if (hasAmbiguousConflict) {
                  syncPausedByRevisionConflictRef.current = true;
                  pendingUnsavedConflictRef.current =
                    parsedPending as unknown as Record<string, unknown>;
                } else if (hasPendingToSync) {
                  if (hadLocalMemoryDeletion) {
                    pendingReplaceMemoriesRef.current = true;
                  }
                  needsImmediatePostHydrationSyncRef.current = true;
                  pendingSessionStorageClearAfterSyncRef.current = true;
                } else {
                  try {
                    sessionStorage.removeItem('jarvis_pending_conflict_v5b3b2');
                    sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
                  } catch {
                    // ignore
                  }
                }
              }
            } catch {
              // ignore malformed sessionStorage record
            }
          }

          if (
            cleanServerPreferences ||
            JSON.stringify(finalPreferences) !==
              JSON.stringify(currentLocalPreferences)
          ) {
            applyPersistedPreferencesToClient(finalPreferences);
          }

          const activeDeletedPcSet = new Set<string>(
            finalPreferences.deletedPcItemIds || []
          );

          // Constrói a lista completa do catálogo sem ressuscitar atalhos custom-* nem itens PC ocultados
          const existingNonCustom = (itemsRef.current || []).filter(
            (it) =>
              !String(it?.id || '').startsWith('custom-') &&
              !activeDeletedPcSet.has(String(it?.id || ''))
          );
          const hydratedItems = [...finalCustomItems, ...existingNonCustom];

          const baselinePreferencesJson = cleanServerPreferences
            ? JSON.stringify(cleanServerPreferences)
            : pendingMigrateLocalPreferencesRef.current
            ? ''
            : JSON.stringify(finalPreferences);

          pendingHydrationCommitRef.current = {
            stateRevision: disk.stateRevision,
            hydrationToken: disk.hydrationToken,
            serverMemoriesJson: JSON.stringify(cleanServerMemories),
            serverTasksJson: JSON.stringify(cleanServerTasks),
            serverTimersJson: JSON.stringify(cleanServerTimers),
            serverCustomItemsJson: JSON.stringify(cleanServerCustomItems),
            serverPreferencesJson: baselinePreferencesJson,
          };
          hydrationPhaseRef.current = 'awaiting_react_commit';

          memoriesRef.current = finalMemories;
          tasksRef.current = finalTasks;
          timersRef.current = finalTimers;
          itemsRef.current = hydratedItems;

          setMemories([...finalMemories]);
          setTasks([...finalTasks]);
          setTimers([...finalTimers]);
          setItems([...hydratedItems]);

          syncRealPcCatalog(false);
        })
        .catch(() => {
          if (unmounted) return;
          // Barreira V5-B3-B2: erro de rede ou timeout no GET -> NUNCA define hasLoadedDiskStateRef = true!
          hasLoadedDiskStateRef.current = false;
          hydrationPhaseRef.current = 'failed';
          hydrationTokenRef.current = null;
          stateRevisionRef.current = null;
          syncRealPcCatalog(false);
          if (hydrationRetryTimerRef.current) {
            window.clearTimeout(hydrationRetryTimerRef.current);
          }
          hydrationRetryTimerRef.current = window.setTimeout(() => {
            if (!unmounted && hydrationPhaseRef.current !== 'committed') {
              hydrateFromServer();
            }
          }, 2500);
        });
    };

    hydrateFromServer();

    return () => {
      unmounted = true;
      if (hydrationRetryTimerRef.current) {
        window.clearTimeout(hydrationRetryTimerRef.current);
      }
    };
  }, [
    applyPersistedPreferencesToClient,
    buildCurrentPreferencesClient,
    extractCustomCatalogItemsClient,
    syncRealPcCatalog,
  ]);

  // Salva no localStorage + journal pré-600ms em sessionStorage + sincroniza com jarvis-memory.json
  useEffect(() => {
    // Estágio 3 da Barreira V5-B3-B2/B3/C: Confirma o commit efetivo do React antes de desbloquear POST
    if (
      hydrationPhaseRef.current === 'awaiting_react_commit' &&
      pendingHydrationCommitRef.current !== null
    ) {
      const pending = pendingHydrationCommitRef.current;
      hydrationTokenRef.current = pending.hydrationToken;
      stateRevisionRef.current = pending.stateRevision;
      lastConfirmedServerSnapshotRef.current = {
        stateRevision: pending.stateRevision,
        hydrationToken: pending.hydrationToken,
        memoriesJson: pending.serverMemoriesJson,
        tasksJson: pending.serverTasksJson,
        timersJson: pending.serverTimersJson,
        customItemsJson: pending.serverCustomItemsJson,
        preferencesJson: pending.serverPreferencesJson,
      };
      pendingHydrationCommitRef.current = null;
      hydrationPhaseRef.current = 'committed';
      hasLoadedDiskStateRef.current = true;
      try {
        localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(items));
        localStorage.setItem(STORAGE_KEY_MEMORIES, JSON.stringify(memories));
        localStorage.setItem(STORAGE_KEY_HUD_VISIBLE, String(hudVisible));
        localStorage.setItem(STORAGE_KEY_ECO_MODE, String(ecoMode));
        localStorage.setItem(STORAGE_KEY_TTS_ENABLED, String(ttsEnabled));
        localStorage.setItem(STORAGE_KEY_F1_PINNED, String(f1HudPinned));
        localStorage.setItem(
          STORAGE_KEY_DELETED_PC_ITEMS,
          JSON.stringify(deletedPcItemIds)
        );
      } catch {
        // ignore
      }
      if (
        needsImmediatePostHydrationSyncRef.current &&
        !syncPausedByRevisionConflictRef.current
      ) {
        executeControlledStateSyncPost();
      }
      return;
    }

    if (
      !hasLoadedDiskStateRef.current ||
      hydrationPhaseRef.current !== 'committed'
    ) {
      return;
    }

    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(items));
      localStorage.setItem(STORAGE_KEY_MEMORIES, JSON.stringify(memories));
      localStorage.setItem('stark_hud_speech_lang_v1', speechLang);
      localStorage.setItem('stark_hud_wake_word_only_v1', String(wakeWordOnly));
      localStorage.setItem('stark_hud_ptt_mode_v1', String(pushToTalkMode));
      localStorage.setItem('stark_hud_ptt_key_code_v1', pttKeyCode);
      localStorage.setItem('stark_hud_ptt_key_label_v1', pttKeyLabel);
      localStorage.setItem('stark_hud_mic_device_id_v1', selectedMicDeviceId);
      localStorage.setItem('stark_hud_theme_v1', hudTheme);
      localStorage.setItem(STORAGE_KEY_HUD_VISIBLE, String(hudVisible));
      localStorage.setItem(STORAGE_KEY_ECO_MODE, String(ecoMode));
      localStorage.setItem(STORAGE_KEY_TTS_ENABLED, String(ttsEnabled));
      localStorage.setItem(STORAGE_KEY_F1_PINNED, String(f1HudPinned));
      localStorage.setItem(
        STORAGE_KEY_DELETED_PC_ITEMS,
        JSON.stringify(deletedPcItemIds)
      );
    } catch {
      // ignore
    }

    const currentCustom = extractCustomCatalogItemsClient(items);
    const currentPrefs = sanitizeClientPreferencesSnapshot({
      speechLang,
      wakeWordOnly,
      pushToTalkMode,
      pttKeyCode,
      pttKeyLabel,
      selectedMicDeviceId,
      hudTheme,
      hudVisible,
      ecoMode,
      ttsEnabled,
      f1HudPinned,
      deletedPcItemIds,
      elevenLabsConfig,
    });
    const baseline = lastConfirmedServerSnapshotRef.current;
    const curMemJson = JSON.stringify(memories);
    const curTasksJson = JSON.stringify(tasks);
    const curTimersJson = JSON.stringify(timers);
    const curCustomJson = JSON.stringify(currentCustom);
    const curPrefsJson = JSON.stringify(currentPrefs);

    const isDirtyVsBaseline =
      !baseline ||
      curMemJson !== baseline.memoriesJson ||
      curTasksJson !== baseline.tasksJson ||
      curTimersJson !== baseline.timersJson ||
      curCustomJson !== baseline.customItemsJson ||
      curPrefsJson !== baseline.preferencesJson;

    // B3-DEF-06 + V5-B3-C: Regista imediatamente (0ms) no journal sessionStorage antes da janela de debounce de 600ms,
    // protegendo criações, edições, eliminações e preferências caso o utilizador faça F5 antes do POST terminar!
    if (isDirtyVsBaseline && baseline) {
      try {
        const journalRecord = {
          baseRevision: baseline.stateRevision,
          dirtyCollections: {
            memories: curMemJson !== baseline.memoriesJson,
            tasks: curTasksJson !== baseline.tasksJson,
            timers: curTimersJson !== baseline.timersJson,
            customItems: curCustomJson !== baseline.customItemsJson,
            preferences: curPrefsJson !== baseline.preferencesJson,
          },
          baseSnapshot: {
            memories: JSON.parse(baseline.memoriesJson || '[]'),
            tasks: JSON.parse(baseline.tasksJson || '[]'),
            timers: JSON.parse(baseline.timersJson || '[]'),
            customItems: JSON.parse(baseline.customItemsJson || '[]'),
            preferences: baseline.preferencesJson
              ? JSON.parse(baseline.preferencesJson)
              : null,
          },
          pendingLocal: {
            memories,
            tasks,
            timers,
            customItems: currentCustom,
            preferences: currentPrefs,
          },
        };
        sessionStorage.setItem(
          'jarvis_pending_journal_v5b3b3',
          JSON.stringify(journalRecord)
        );
      } catch {
        // ignore
      }
    } else if (
      !isDirtyVsBaseline &&
      !pendingSessionStorageClearAfterSyncRef.current
    ) {
      try {
        sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
      } catch {
        // ignore
      }
      return;
    }

    const syncTimer = window.setTimeout(() => {
      executeControlledStateSyncPost();
    }, 600);
    return () => window.clearTimeout(syncTimer);
  }, [
    deletedPcItemIds,
    ecoMode,
    elevenLabsConfig,
    executeControlledStateSyncPost,
    extractCustomCatalogItemsClient,
    f1HudPinned,
    hudTheme,
    hudVisible,
    items,
    memories,
    pttKeyCode,
    pttKeyLabel,
    pushToTalkMode,
    selectedMicDeviceId,
    speechLang,
    tasks,
    timers,
    ttsEnabled,
    wakeWordOnly,
  ]);

  // B3-DEF-06: Flush com keepalive=true em pagehide/beforeunload caso exista alteração pendente na janela de 600ms
  useEffect(() => {
    const handlePageHideFlush = () => {
      if (
        !hasLoadedDiskStateRef.current ||
        hydrationPhaseRef.current !== 'committed' ||
        syncPausedByRevisionConflictRef.current
      ) {
        return;
      }
      executeControlledStateSyncPost({ keepalive: true });
    };
    window.addEventListener('pagehide', handlePageHideFlush);
    window.addEventListener('beforeunload', handlePageHideFlush);
    return () => {
      window.removeEventListener('pagehide', handlePageHideFlush);
      window.removeEventListener('beforeunload', handlePageHideFlush);
    };
  }, [executeControlledStateSyncPost]);

  // Cleanup completo no desmonte do componente (Zero Memory Leaks)
  useEffect(() => {
    return () => {
      if (speechTailGuardTimerRef.current) {
        window.clearTimeout(speechTailGuardTimerRef.current);
      }
      if (subtitleTimeoutRef.current) {
        window.clearTimeout(subtitleTimeoutRef.current);
      }
      if (activeTtsSourceRef.current) {
        try {
          activeTtsSourceRef.current.stop();
          activeTtsSourceRef.current.disconnect();
        } catch {
          // ignore
        }
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const isFetchingTelemetryRef = useRef<boolean>(false);

  // Relógio a cada 1s e Telemetria Real com Polling Dinâmico sem Sobreposição (250ms / 500ms / 2500ms)
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClockStr(now.toTimeString().slice(0, 8));
      setDateStr(
        now
          .toLocaleDateString('pt-BR', {
            weekday: 'short',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
          .toUpperCase()
      );
    };
    updateClock();
    const clockTimer = setInterval(updateClock, 1000);

    let isUnmounted = false;
    let telemetryTimeoutId: number | null = null;

    const resolveDynamicTelemetryPollMs = (
      f1Active: boolean,
      sessionState: string
    ): number => {
      if (!f1Active || sessionState === 'INACTIVE' || sessionState === 'SESSION_ENDED') {
        return 2500;
      }
      if (sessionState === 'ACTIVE' || sessionState === 'CHEQUERED') {
        return 250;
      }
      if (sessionState === 'PLAYER_FINISHED') {
        return 500;
      }
      return 2500;
    };

    const scheduleNextTelemetryPoll = (delayMs: number) => {
      if (isUnmounted) return;
      if (telemetryTimeoutId !== null) {
        window.clearTimeout(telemetryTimeoutId);
      }
      telemetryTimeoutId = window.setTimeout(() => {
        telemetryTimeoutId = null;
        void fetchTelemetry();
      }, delayMs);
    };

    const fetchTelemetry = async () => {
      if (isUnmounted) return;
      if (isFetchingTelemetryRef.current) {
        scheduleNextTelemetryPoll(250);
        return;
      }
      isFetchingTelemetryRef.current = true;
      let nextPollDelayMs = 2500;

      const pollSeq = ++f1TelemetryPollSeqRef.current;

      try {
        const res = await jarvisFetch('/api/jarvis/telemetry');
        if (res.ok) {
          const data = await res.json();
          // DEF-06 / HF02: Descarta respostas HTTP atrasadas, fora de ordem ou de gerações reformadas do servidor
          if (pollSeq < lastAppliedF1TelemetryPollSeqRef.current) {
            return;
          }
          const incomingGenTop =
            typeof data.f1Telemetry?.radioInvalidation?.serverGenerationId ===
            'string'
              ? data.f1Telemetry.radioInvalidation.serverGenerationId.trim()
              : '';
          if (
            incomingGenTop &&
            lastF1CombatAuthMetaRef.current.retiredServerGenerations.includes(
              incomingGenTop
            )
          ) {
            return;
          }
          lastAppliedF1TelemetryPollSeqRef.current = pollSeq;

          setTelemetry((prev) => ({
            ...prev,
            cpu: typeof data.cpuPct === 'number' ? data.cpuPct : null,
            ram: typeof data.ramPct === 'number' ? data.ramPct : null,
            totalRamGb:
              typeof data.totalRamGb === 'number' ? data.totalRamGb : prev.totalRamGb,
            isNativeWindows: Boolean(data.isNativeWindows),
            hasLiveTelemetry: true,
            authStatus: 'authorized',
          }));
          setF1Telemetry((prevF1) => {
            if (!data.f1Telemetry) {
              return prevF1 === null ? null : null;
            }
            return data.f1Telemetry;
          });
          setF1TrackMap((prevMap) => {
            if (!data.trackMap) {
              return prevMap === null ? null : null;
            }
            return data.trackMap as F1TrackMapClientSnapshot;
          });

          const nowPollMs = Date.now();
          const prevSessionUid = lastF1SessionUidRef.current;
          const prevQueueEpoch = lastF1QueueEpochRef.current;
          const prevSessionState = lastF1SessionStateRef.current;

          if (typeof data.f1SessionUID === 'string') {
            lastF1SessionUidRef.current = data.f1SessionUID;
          }
          if (typeof data.f1QueueEpoch === 'number') {
            lastF1QueueEpochRef.current = data.f1QueueEpoch;
          }
          if (typeof data.f1SessionState === 'string') {
            lastF1SessionStateRef.current = data.f1SessionState;
          }

          // DEF-06: Autorização fail-closed estrita baseada exclusivamente em `combatStrategyAuthorized === true`
          // de um snapshot ativo, coerente e da sessão correta (sem fallback por `safetyCarStatus === 0`).
          const snapshotSessionUid =
            typeof data.f1Telemetry?.sessionUID === 'string'
              ? data.f1Telemetry.sessionUID
              : typeof data.f1SessionUID === 'string'
              ? data.f1SessionUID
              : '';
          const topSessionUid =
            typeof data.f1SessionUID === 'string' ? data.f1SessionUID : '';
          const sessionCoherent =
            !snapshotSessionUid ||
            !topSessionUid ||
            snapshotSessionUid === topSessionUid;
          const snapshotFresh =
            typeof data.f1Telemetry?.freshness?.nowMs === 'number'
              ? Math.abs(nowPollMs - data.f1Telemetry.freshness.nowMs) <= 10000
              : true;
          const explicitCombatAuthorized =
            Boolean(data.f1Active) &&
            sessionCoherent &&
            snapshotFresh &&
            data.f1Telemetry?.combatStrategyAuthorized === true;
          const explicitDrsAuthorized =
            typeof data.f1Telemetry?.drsOffensiveAuthorized === 'boolean'
              ? Boolean(data.f1Active) &&
                sessionCoherent &&
                snapshotFresh &&
                data.f1Telemetry.drsOffensiveAuthorized
              : explicitCombatAuthorized;
          const explicitErsAuthorized =
            typeof data.f1Telemetry?.ersOffensiveAuthorized === 'boolean'
              ? Boolean(data.f1Active) &&
                sessionCoherent &&
                snapshotFresh &&
                data.f1Telemetry.ersOffensiveAuthorized
              : explicitCombatAuthorized;
          const inv = data.f1Telemetry?.radioInvalidation;
          const prevMeta = lastF1CombatAuthMetaRef.current;
          const authReconcile = reconcileF1ClientCombatAuthMeta(
            prevMeta,
            {
              serverGenerationId: inv?.serverGenerationId,
              sessionUID: snapshotSessionUid || topSessionUid || undefined,
              combatEpoch: inv?.combatEpoch,
              drsEpoch: inv?.drsEpoch,
              ersEpoch: inv?.ersEpoch,
              cancelledWatchIds: inv?.cancelledWatchIds,
              cancelledAlertIds: inv?.cancelledAlertIds,
              opponentWatchCancelEpoch: inv?.opponentWatchCancelEpoch,
              combatAuthorized: explicitCombatAuthorized,
              drsAuthorized: explicitDrsAuthorized,
              ersAuthorized: explicitErsAuthorized,
            },
            nowPollMs
          );
          if (authReconcile.ignoredStaleGeneration) {
            return;
          }
          lastF1CombatAuthorizedRef.current = explicitCombatAuthorized;
          lastF1CombatAuthMetaRef.current = authReconcile.nextMeta;

          const currentSessionUid = lastF1SessionUidRef.current;
          const currentQueueEpoch = lastF1QueueEpochRef.current;
          const currentSessionState = lastF1SessionStateRef.current;
          const isF1ActiveNow = Boolean(data.f1Active);

          nextPollDelayMs = resolveDynamicTelemetryPollMs(
            isF1ActiveNow,
            currentSessionState
          );

          const sessionUidChanged =
            Boolean(prevSessionUid) &&
            Boolean(currentSessionUid) &&
            prevSessionUid !== currentSessionUid;
          const queueEpochIncreased = currentQueueEpoch > prevQueueEpoch;
          const enteredTerminalState =
            (currentSessionState === 'PLAYER_FINISHED' ||
              currentSessionState === 'SESSION_ENDED') &&
            prevSessionState !== currentSessionState;

          if (
            authReconcile.generationChanged ||
            sessionUidChanged ||
            queueEpochIncreased ||
            enteredTerminalState ||
            currentSessionState === 'PLAYER_FINISHED' ||
            currentSessionState === 'SESSION_ENDED'
          ) {
            const cancelReason = authReconcile.generationChanged
              ? 'server_generation_changed'
              : sessionUidChanged
              ? 'session_uid_changed'
              : enteredTerminalState
              ? `entered_${currentSessionState}`
              : queueEpochIncreased
              ? 'queue_epoch_increased'
              : `terminal_state_${currentSessionState}`;
            cancelActiveF1TacticalSpeechIfObsolete(cancelReason);
          } else if (!lastF1CombatAuthorizedRef.current) {
            cancelActiveF1TacticalSpeechIfObsolete('combat_neutralized');
          }

          reconcileClientVoiceAlertsQueue(nowPollMs);

          // Se houver alerta de rádio F1 na fila e o piloto NÃO estiver a falar agora (incluindo Mouse5 PTT premido antes da 1.ª sílaba), reproduz!
          const isUserSpeakingNow = Boolean(
            isPttKeyPressedRef.current ||
              liveTranscriptRef.current.trim() ||
              accumulatedFinalRef.current.trim() ||
              pendingInterimRef.current.trim()
          );
          if (
            typeof data.f1VoiceAlert === 'string' &&
            data.f1VoiceAlert.trim()
          ) {
            const alertText = data.f1VoiceAlert.trim();
            const alertCreatedAtMs =
              typeof data.f1VoiceAlertCreatedAtMs === 'number' &&
              data.f1VoiceAlertCreatedAtMs > 0
                ? data.f1VoiceAlertCreatedAtMs
                : nowPollMs;
            const alertPriority =
              typeof data.f1VoiceAlertPriority === 'number' &&
              data.f1VoiceAlertPriority > 0
                ? data.f1VoiceAlertPriority
                : 1;
            const alertIsTerminal =
              Boolean(data.f1VoiceAlertIsTerminal) ||
              data.f1VoiceAlertSource === 'f1_terminal';
            const alertSource: 'f1_tactical' | 'f1_terminal' = alertIsTerminal
              ? 'f1_terminal'
              : 'f1_tactical';
            const alertCategory =
              typeof data.f1VoiceAlertCategory === 'string'
                ? data.f1VoiceAlertCategory
                : undefined;
            const dispatchedMeta = inv?.dispatchedAlertMeta;
            const dispatchedMatchesAlert = Boolean(
              dispatchedMeta &&
                typeof dispatchedMeta.alertId === 'string' &&
                dispatchedMeta.createdAtMs === alertCreatedAtMs &&
                (!alertCategory ||
                  !dispatchedMeta.category ||
                  dispatchedMeta.category === alertCategory)
            );

            const resolvedAlertId =
              (dispatchedMatchesAlert && dispatchedMeta?.alertId) ||
              (typeof data.f1VoiceAlertId === 'string' && data.f1VoiceAlertId.trim()
                ? data.f1VoiceAlertId.trim()
                : undefined);
            const resolvedArbiterTier =
              typeof data.f1VoiceAlertArbiterTier === 'number'
                ? data.f1VoiceAlertArbiterTier
                : typeof dispatchedMeta?.arbiterTier === 'number'
                ? dispatchedMeta.arbiterTier
                : undefined;
            const resolvedInterruptLower =
              Boolean(data.f1VoiceAlertInterruptLowerPriority) ||
              Boolean(dispatchedMeta?.interruptLowerPriority);

            const incomingCandidate: F1ClientVoiceQueueItem & {
              source: 'f1_tactical' | 'f1_terminal';
            } = {
              ...(resolvedAlertId ? { alertId: resolvedAlertId } : {}),
              ...(dispatchedMatchesAlert && dispatchedMeta
                ? {
                    ...(typeof dispatchedMeta.watchId === 'string'
                      ? { watchId: dispatchedMeta.watchId }
                      : {}),
                    ...(typeof dispatchedMeta.conditionId === 'string'
                      ? { conditionId: dispatchedMeta.conditionId }
                      : {}),
                    ...(typeof dispatchedMeta.eventId === 'string'
                      ? { eventId: dispatchedMeta.eventId }
                      : {}),
                  }
                : {}),
              serverGenerationId:
                (dispatchedMatchesAlert &&
                typeof dispatchedMeta?.serverGenerationId === 'string'
                  ? dispatchedMeta.serverGenerationId
                  : lastF1CombatAuthMetaRef.current.serverGenerationId) ||
                undefined,
              ...(alertCategory === 'opponent_watch'
                ? {
                    opponentWatchCancelEpoch:
                      dispatchedMatchesAlert &&
                      typeof dispatchedMeta?.opponentWatchCancelEpoch ===
                        'number'
                        ? dispatchedMeta.opponentWatchCancelEpoch
                        : lastF1CombatAuthMetaRef.current
                            .opponentWatchCancelEpoch ?? 0,
                  }
                : {}),
              text: alertText,
              priority: alertPriority,
              ...(resolvedArbiterTier !== undefined
                ? { arbiterTier: resolvedArbiterTier }
                : {}),
              ...(resolvedInterruptLower
                ? { interruptLowerPriority: true }
                : {}),
              createdAtMs: alertCreatedAtMs,
              sessionUID: String(
                data.f1VoiceAlertSessionUID ||
                  data.f1SessionUID ||
                  lastF1SessionUidRef.current ||
                  ''
              ),
              queueEpoch:
                typeof data.f1VoiceAlertQueueEpoch === 'number'
                  ? data.f1VoiceAlertQueueEpoch
                  : typeof data.f1QueueEpoch === 'number'
                  ? data.f1QueueEpoch
                  : lastF1QueueEpochRef.current,
              combatEpoch: lastF1CombatAuthMetaRef.current.combatEpoch,
              drsEpoch: lastF1CombatAuthMetaRef.current.drsEpoch,
              ersEpoch: lastF1CombatAuthMetaRef.current.ersEpoch,
              isTerminal: alertIsTerminal,
              category: alertCategory,
              source: alertSource,
            };

            recordF1AlertLifecycle(
              alertText,
              alertSource,
              'received',
              alertCategory
            );

            // Se chegou um comunicado terminal ou alerta crítico F1 de nível 5 durante fala tática F1 menos prioritária, interrompe-a
            if (alertIsTerminal) {
              cancelActiveF1TacticalSpeechIfObsolete('incoming_terminal_alert');
            } else if (resolvedInterruptLower) {
              cancelActiveF1TacticalSpeechIfObsolete(
                'incoming_critical_f1_alert',
                resolvedArbiterTier
              );
            }

            if (isClientVoiceQueueItemValid(incomingCandidate, nowPollMs)) {
              sendF1RadioDeliveryAck(incomingCandidate, 'ACCEPTED');
              if (
                !isJarvisSpeakingRef.current &&
                !isProcessingCommandRef.current &&
                !isUserSpeakingNow
              ) {
                startQueuedVoiceAlertPlayback(incomingCandidate);
              } else {
                enqueueClientF1VoiceAlert(incomingCandidate);
              }
            } else {
              sendF1RadioDeliveryAck(
                incomingCandidate,
                resolveClientF1DiscardAckState(
                  incomingCandidate,
                  nowPollMs,
                  'invalid_on_arrival'
                ),
                'invalid_on_arrival'
              );
              recordF1AlertLifecycle(
                alertText,
                alertSource,
                'discarded',
                'invalid_on_arrival'
              );
            }
          } else if (
            pendingF1VoiceAlertsQueueRef.current.length > 0 &&
            !isJarvisSpeakingRef.current &&
            !isProcessingCommandRef.current &&
            !isUserSpeakingNow
          ) {
            const deferredAlert = shiftNextValidClientVoiceAlert(nowPollMs);
            if (deferredAlert) {
              startQueuedVoiceAlertPlayback(deferredAlert);
            }
          }
        } else if (res.status === 401 || res.status === 403) {
          // DEF-06: Falha de autenticação revoga autorização de combate e cancela locuções ofensivas obsoletas
          lastF1CombatAuthorizedRef.current = false;
          lastF1CombatAuthMetaRef.current = {
            ...lastF1CombatAuthMetaRef.current,
            updatedAtMs: 0,
            drsAuthorized: false,
            ersAuthorized: false,
          };
          cancelActiveF1TacticalSpeechIfObsolete('combat_neutralized');
          reconcileClientVoiceAlertsQueue(Date.now());
          setTelemetry((prev) => ({
            ...prev,
            cpu: null,
            ram: null,
            hasLiveTelemetry: false,
            authStatus: 'unauthorized',
          }));
          setF1Telemetry(null);
        } else {
          // DEF-06: Falha HTTP revoga autorização de combate e purga fila ofensiva local
          lastF1CombatAuthorizedRef.current = false;
          lastF1CombatAuthMetaRef.current = {
            ...lastF1CombatAuthMetaRef.current,
            updatedAtMs: 0,
            drsAuthorized: false,
            ersAuthorized: false,
          };
          cancelActiveF1TacticalSpeechIfObsolete('combat_neutralized');
          reconcileClientVoiceAlertsQueue(Date.now());
          setTelemetry((prev) => ({
            ...prev,
            cpu: null,
            ram: null,
            hasLiveTelemetry: false,
            authStatus: 'offline',
          }));
          setF1Telemetry(null);
        }
      } catch {
        // DEF-06: Perda de ligação ao servidor revoga autorização de combate (fail-closed)
        lastF1CombatAuthorizedRef.current = false;
        lastF1CombatAuthMetaRef.current = {
          ...lastF1CombatAuthMetaRef.current,
          updatedAtMs: 0,
          drsAuthorized: false,
          ersAuthorized: false,
        };
        cancelActiveF1TacticalSpeechIfObsolete('combat_neutralized');
        reconcileClientVoiceAlertsQueue(Date.now());
        setTelemetry((prev) => ({
          ...prev,
          cpu: null,
          ram: null,
          hasLiveTelemetry: false,
          authStatus: 'offline',
        }));
        setF1Telemetry(null);
      } finally {
        isFetchingTelemetryRef.current = false;
        scheduleNextTelemetryPoll(nextPollDelayMs);
      }
    };
    void fetchTelemetry();

    // Saudação Automática Inicial com Hora Humana + Temperatura e Clima Local Real (HOTFIX 02 — BUG-01)
    const detachStartupUnlockListeners = () => {
      window.removeEventListener('pointerdown', handleStartupPointerUnlock);
      window.removeEventListener('keydown', handleStartupKeyUnlock);
      if (startupUnlockListenersCleanupRef.current === detachStartupUnlockListeners) {
        startupUnlockListenersCleanupRef.current = null;
      }
    };

    const tryConsumeAndSpeakPendingGreeting = async () => {
      if (isUnmounted || startupGreetingUnlockInFlightRef.current) return;

      // Sincroniza cancelamento externo efetuado pelo hook protegido useJarvisMicrophone.ts (Mouse5/PTT)
      if (
        pendingStartupGreetingMetaRef.current &&
        pendingStartupGreetingRef.current === null
      ) {
        cancelPendingStartupGreeting(true);
        return;
      }

      if (!pendingStartupGreetingRef.current) {
        // Interação ocorreu antes de a resposta HTTP chegar: preserva listeners para o caso de AudioContext continuar suspenso
        return;
      }

      if (
        !isStartupGreetingPendingValid(
          pendingStartupGreetingRef.current,
          pendingStartupGreetingMetaRef.current,
          Date.now()
        )
      ) {
        cancelPendingStartupGreeting(true);
        return;
      }

      if (
        startupGreetingSupersededRef.current ||
        isPttKeyPressedRef.current ||
        isProcessingCommandRef.current
      ) {
        cancelPendingStartupGreeting(true);
        return;
      }

      if (isJarvisSpeakingRef.current || alwaysListeningRef.current) {
        return;
      }

      startupGreetingUnlockInFlightRef.current = true;
      try {
        const probe = await probeAudioContextForStartupPlayback(
          getOrCreateAudioContext,
          STARTUP_AUDIO_PROBE_TIMEOUT_MS
        );
        if (isUnmounted) return;

        if (
          startupGreetingSupersededRef.current ||
          isPttKeyPressedRef.current ||
          isProcessingCommandRef.current ||
          !isStartupGreetingPendingValid(
            pendingStartupGreetingRef.current,
            pendingStartupGreetingMetaRef.current,
            Date.now()
          )
        ) {
          cancelPendingStartupGreeting(true);
          return;
        }

        if (
          probe.state === 'running' &&
          !isJarvisSpeakingRef.current &&
          !alwaysListeningRef.current
        ) {
          const txt = pendingStartupGreetingRef.current;
          pendingStartupGreetingRef.current = null;
          if (pendingStartupGreetingMetaRef.current) {
            pendingStartupGreetingMetaRef.current = {
              ...pendingStartupGreetingMetaRef.current,
              played: true,
            };
          }
          if (startupGreetingExpiryTimerRef.current !== null) {
            window.clearTimeout(startupGreetingExpiryTimerRef.current);
            startupGreetingExpiryTimerRef.current = null;
          }
          setStartupGreetingAwaitingInteraction(false);
          detachStartupUnlockListeners();
          if (txt) {
            speakWithJarvisRef.current?.(txt, undefined, {
              source: 'assistant',
              isStartupGreeting: true,
              fromStartupGesture: true,
            });
          }
        }
      } finally {
        startupGreetingUnlockInFlightRef.current = false;
      }
    };

    const handleStartupPointerUnlock = (ev: PointerEvent) => {
      if (isUnmounted) return;
      // Botões laterais de rato (Mouse4/Mouse5 PTT) têm prioridade absoluta sobre a saudação
      if (ev.button === 3 || ev.button === 4) {
        cancelPendingStartupGreeting(true);
        return;
      }
      const target = ev.target as HTMLElement | null;
      // Se o clique foi na Esfera ou botão de microfone, prioriza a escuta sem interromper com a saudação
      if (target?.closest('[data-jarvis-mic-trigger="true"]')) {
        cancelPendingStartupGreeting(true);
        return;
      }
      hadLegitimateUserGestureRef.current = true;
      // Cria/reativa AudioContext sincronamente dentro do gesto legítimo do utilizador
      getOrCreateAudioContext();
      void tryConsumeAndSpeakPendingGreeting();
    };

    const handleStartupKeyUnlock = (ev: KeyboardEvent) => {
      if (isUnmounted) return;
      if (!isLegitimateStartupUnlockKey(ev)) return;
      hadLegitimateUserGestureRef.current = true;
      getOrCreateAudioContext();
      // Se o operador está a escrever um comando num campo de texto, não dispara a saudação por cima da digitação
      if (isEditableKeyboardTarget(ev.target)) {
        return;
      }
      void tryConsumeAndSpeakPendingGreeting();
    };

    const attachStartupUnlockListeners = () => {
      if (isUnmounted || startupGreetingSupersededRef.current) return;
      if (startupUnlockListenersCleanupRef.current === detachStartupUnlockListeners) {
        return;
      }
      startupUnlockListenersCleanupRef.current?.();
      window.addEventListener('pointerdown', handleStartupPointerUnlock);
      window.addEventListener('keydown', handleStartupKeyUnlock);
      startupUnlockListenersCleanupRef.current = detachStartupUnlockListeners;
    };

    startupAttachListenersRef.current = attachStartupUnlockListeners;
    startupTryUnlockRef.current = () => {
      void tryConsumeAndSpeakPendingGreeting();
    };

    // Regista listeners sem `{ once: true }` para não perder o desbloqueio caso o primeiro clique
    // ocorra antes da chegada da resposta HTTP `/api/jarvis/greeting`; remove assim que concluir/cancelar/desmontar.
    if (!hasGreetedSessionRef.current && !startupGreetingSupersededRef.current) {
      attachStartupUnlockListeners();
    }

    const fetchInitialGreeting = async () => {
      if (isUnmounted || hasGreetedSessionRef.current) return;
      const myInitSeq = ++startupGreetingInitSeqRef.current;
      try {
        const res = await jarvisFetch('/api/jarvis/greeting');
        if (
          isUnmounted ||
          hasGreetedSessionRef.current ||
          myInitSeq !== startupGreetingInitSeqRef.current
        ) {
          return;
        }
        if (res.ok) {
          const data = await res.json();
          if (
            isUnmounted ||
            hasGreetedSessionRef.current ||
            myInitSeq !== startupGreetingInitSeqRef.current
          ) {
            return;
          }
          if (data?.greeting) {
            hasGreetedSessionRef.current = true;
            const greetTxt = String(data.greeting).trim();
            if (!greetTxt) {
              detachStartupUnlockListeners();
              return;
            }
            setMessages((prev) => [
              {
                id: `greet-${Date.now()}`,
                sender: 'jarvis',
                text: greetTxt,
                timestamp: new Date().toTimeString().slice(0, 8),
              },
              ...prev,
            ]);
            setLastSpokenText(greetTxt);
            triggerSubtitleBriefly(9000);

            if (
              startupGreetingSupersededRef.current ||
              isJarvisSpeakingRef.current ||
              isProcessingCommandRef.current ||
              isPttKeyPressedRef.current ||
              alwaysListeningRef.current
            ) {
              cancelPendingStartupGreeting(true);
              return;
            }

            // Sonda ativa e limitada do AudioContext real via getOrCreateAudioContext()
            const probe = await probeAudioContextForStartupPlayback(
              getOrCreateAudioContext,
              STARTUP_AUDIO_PROBE_TIMEOUT_MS
            );
            if (isUnmounted) return;

            if (
              startupGreetingSupersededRef.current ||
              isJarvisSpeakingRef.current ||
              isProcessingCommandRef.current ||
              isPttKeyPressedRef.current ||
              alwaysListeningRef.current
            ) {
              cancelPendingStartupGreeting(true);
              return;
            }

            if (probe.state === 'running') {
              pendingStartupGreetingRef.current = null;
              pendingStartupGreetingMetaRef.current = {
                id: myInitSeq,
                createdAtMs: Date.now(),
                expiresAtMs: Date.now() + STARTUP_GREETING_TTL_MS,
                cancelled: false,
                played: true,
              };
              setStartupGreetingAwaitingInteraction(false);
              detachStartupUnlockListeners();
              speakWithJarvisRef.current?.(greetTxt, undefined, {
                source: 'assistant',
                isStartupGreeting: true,
                fromStartupGesture: hadLegitimateUserGestureRef.current,
              });
            } else {
              // Navegador suspendeu legitimamente o AudioContext: guarda com TTL de 60s + indicador discreto
              queuePendingStartupGreeting(greetTxt);
            }
          }
        }
      } catch {
        // Falha de rede silenciosa sem comprometer o arranque nem deixar listeners órfãos caso desmontado
      }
    };
    const greetTimer = window.setTimeout(fetchInitialGreeting, 700);

    return () => {
      isUnmounted = true;
      clearInterval(clockTimer);
      if (telemetryTimeoutId !== null) {
        window.clearTimeout(telemetryTimeoutId);
        telemetryTimeoutId = null;
      }
      clearTimeout(greetTimer);
      if (startupGreetingExpiryTimerRef.current !== null) {
        window.clearTimeout(startupGreetingExpiryTimerRef.current);
        startupGreetingExpiryTimerRef.current = null;
      }
      if (startupAttachListenersRef.current === attachStartupUnlockListeners) {
        startupAttachListenersRef.current = null;
      }
      startupTryUnlockRef.current = null;
      detachStartupUnlockListeners();
    };
  }, [
    cancelActiveF1TacticalSpeechIfObsolete,
    cancelPendingStartupGreeting,
    enqueueClientF1VoiceAlert,
    getOrCreateAudioContext,
    isClientVoiceQueueItemValid,
    queuePendingStartupGreeting,
    reconcileClientVoiceAlertsQueue,
    recordF1AlertLifecycle,
    shiftNextValidClientVoiceAlert,
    startQueuedVoiceAlertPlayback,
    triggerSubtitleBriefly,
  ]);

  const playStarkAlarm = useCallback(() => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;

    [880, 1174.66, 1567.98].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.14);
      gain.gain.setValueAtTime(0.15, ctx.currentTime + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        ctx.currentTime + idx * 0.14 + 0.35
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.14);
      osc.stop(ctx.currentTime + idx * 0.14 + 0.36);
    });
  }, [getOrCreateAudioContext]);

  const timersRef = useRef<HudTimer[]>(timers);
  timersRef.current = timers;

  useEffect(() => {
    const timerInterval = setInterval(() => {
      const currentList = timersRef.current;
      if (!currentList.some((t) => t.running && !t.completed)) return;

      const triggeredAlerts: HudTimer[] = [];
      const nowMs = Date.now();

      for (const tm of currentList) {
        if (!tm.running || tm.completed) continue;
        const nextRemaining = tm.targetTimestampMs
          ? Math.max(0, Math.round((tm.targetTimestampMs - nowMs) / 1000))
          : tm.remainingSeconds - 1;
        if (nextRemaining <= 0) {
          triggeredAlerts.push(tm);
        }
      }

      setTimers((prev) =>
        prev.map((tm) => {
          if (!tm.running || tm.completed) return tm;
          const nextRemaining = tm.targetTimestampMs
            ? Math.max(0, Math.round((tm.targetTimestampMs - nowMs) / 1000))
            : tm.remainingSeconds - 1;

          if (nextRemaining <= 0) {
            return {
              ...tm,
              remainingSeconds: 0,
              running: false,
              completed: true,
            };
          }
          return { ...tm, remainingSeconds: nextRemaining };
        })
      );

      if (triggeredAlerts.length > 0) {
        playStarkAlarm();
        const first = triggeredAlerts[0];
        const cleanReason = first.label
          .replace(/^\d{1,2}:\d{2}\s*[—-]\s*/, '')
          .trim();
        const rawSpokenAlert = first.targetTimeHHMM
          ? `Chefe, com licença! Já são ${first.targetTimeHHMM}, conforme você me pediu para avisar${cleanReason && cleanReason.toLowerCase() !== 'aviso agendado' ? `: ${cleanReason}` : ''}.`
          : `Chefe, com licença! O seu temporizador para ${cleanReason || first.label} acabou de terminar.`;
        const spokenAlert = sanitizeChefeTextClient(rawSpokenAlert);

        setMessages((prev) => [
          {
            id: `al-${Date.now()}`,
            sender: 'jarvis',
            text: spokenAlert,
            timestamp: new Date().toTimeString().slice(0, 8),
          },
          ...prev,
        ]);
        const isUserSpeakingOnAlarm = Boolean(
          liveTranscriptRef.current.trim() ||
            accumulatedFinalRef.current.trim() ||
            pendingInterimRef.current.trim()
        );
        if (
          !isJarvisSpeakingRef.current &&
          !isProcessingCommandRef.current &&
          !isUserSpeakingOnAlarm
        ) {
          setVoiceState('critical');
          window.setTimeout(() => {
            const isSpeakingNow = Boolean(
              liveTranscriptRef.current.trim() ||
                accumulatedFinalRef.current.trim() ||
                pendingInterimRef.current.trim()
            );
            if (
              !isJarvisSpeakingRef.current &&
              !isProcessingCommandRef.current &&
              !isSpeakingNow
            ) {
              speakWithJarvisRef.current?.(spokenAlert, undefined, {
                source: 'system_timer',
              });
            } else {
              pendingF1VoiceAlertsQueueRef.current.unshift({
                text: spokenAlert,
                priority: 3,
                createdAtMs: Date.now(),
                sessionUID: '',
                queueEpoch: 0,
                source: 'system_timer',
              });
            }
          }, 450);
        } else {
          pendingF1VoiceAlertsQueueRef.current.unshift({
            text: spokenAlert,
            priority: 3,
            createdAtMs: Date.now(),
            sessionUID: '',
            queueEpoch: 0,
            source: 'system_timer',
          });
        }
      }
    }, 1000);
    return () => clearInterval(timerInterval);
  }, [playStarkAlarm, sanitizeChefeTextClient]);

  const appendLog = useCallback(
    (
      level: SystemLogEntry['level'],
      command: string,
      detail: string,
      latencyMs = 4
    ) => {
      const now = new Date().toTimeString().slice(0, 8);
      setLogs((prev) => [
        {
          id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          level,
          command,
          detail,
          latencyMs,
        },
        ...prev.slice(0, 49),
      ]);
    },
    []
  );

  // ============================================================================
  // MOTOR DE VOZ PRINCIPAL: ELEVENLABS NEURAL TTS (COM CACHE + ANALYSER REAL)
  // E FALLBACK AUTOMÁTICO PARA SPEECHSYNTHESIS CASO SEM CHAVE / SEM CRÉDITOS
  // ============================================================================
  const speakWithJarvis = useCallback(
    async (
      text: string,
      overrideConfig?: ElevenLabsVoiceConfig,
      speechMeta?: {
        source: 'f1_tactical' | 'f1_terminal' | 'assistant' | 'system_timer';
        sessionUID?: string;
        queueEpoch?: number;
        isTerminal?: boolean;
        category?: string;
        alertId?: string;
        serverGenerationId?: string;
        arbiterTier?: number;
        isStartupGreeting?: boolean;
        fromStartupGesture?: boolean;
      }
    ) => {
      const cleanText = sanitizeChefeTextClient(text.trim());
      if (!cleanText) return;
      // Qualquer nova fala legítima (resposta a comando, rádio do engenheiro ou temporizador)
      // cancela imediatamente qualquer saudação inicial ainda pendente.
      if (!speechMeta?.isStartupGreeting) {
        cancelPendingStartupGreeting(true);
      }
      const spokenText = prepareTextForSpeechPt(cleanText) || cleanText;

      const mySpeechGen = ++speechGenerationIdRef.current;
      activeSpeechMetaRef.current = speechMeta ?? { source: 'assistant' };

      lastSpokenJarvisTextRef.current = spokenText;
      setLastSpokenText(cleanText);
      triggerSubtitleBriefly(7000);

      if (!ttsEnabled) {
        const disabledAck = resolveClientF1PlaybackAckTransition({
          ttsEnabled: false,
          outcome: 'started',
        });
        sendF1RadioDeliveryAck(
          speechMeta,
          disabledAck.state,
          disabledAck.reason
        );
        if (expectingQuestionReplyRef.current) {
          expectingQuestionReplyRef.current = false;
          activeConversationUntilRef.current = Date.now() + 15000;
        }
        activeSpeechMetaRef.current = null;
        activeSpeechDeadlineMsRef.current = 0;
        setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
        return;
      }

      sendF1RadioDeliveryAck(speechMeta, 'PLAYING');

      // Trava Anti-Eco: Bloqueia qualquer transcrição enquanto o Jarvis fala e limpa buffers residuais.
      // Se a aba estiver visível e em foco, pausa o motor SpeechRecognition; se estiver em outra aba/jogo (document.hidden ou sem foco),
      // mantém a sessão aberta (ignorando onresult via isJarvisSpeakingRef + Tail Guard de 450ms) para que o Chrome nunca negue recognition.start() em segundo plano!
      if (speechTailGuardTimerRef.current) {
        window.clearTimeout(speechTailGuardTimerRef.current);
        speechTailGuardTimerRef.current = null;
      }
      if (interimCommitTimerRef.current) {
        window.clearTimeout(interimCommitTimerRef.current);
        interimCommitTimerRef.current = null;
      }
      accumulatedFinalRef.current = '';
      pendingInterimRef.current = '';
      lastDraftTextRef.current = '';
      setLiveTranscript('');

      isJarvisSpeakingRef.current = true;
      lastSpeechStartMsRef.current = Date.now();
      const isTabInForeground =
        typeof document !== 'undefined' &&
        !document.hidden &&
        (typeof document.hasFocus !== 'function' || document.hasFocus());
      if (recognitionRef.current && isTabInForeground) {
        isRecognitionRunningRef.current = false;
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }

      // Interrompe qualquer fala anterior em andamento
      if (activeTtsSourceRef.current) {
        try {
          activeTtsSourceRef.current.onended = null;
          activeTtsSourceRef.current.stop();
          activeTtsSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        activeTtsSourceRef.current = null;
      } else if (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        window.speechSynthesis.speaking
      ) {
        window.speechSynthesis.cancel();
      }

      // Watchdog de segurança dinâmico proporcional ao tamanho da fala (coordenado com activeSpeechDeadlineMsRef em useJarvisMicrophone)
      if (speakingSafetyTimerRef.current) {
        window.clearTimeout(speakingSafetyTimerRef.current);
      }
      const dynamicWatchdogMs = Math.max(
        10000,
        Math.min(26000, spokenText.length * 95)
      );
      activeSpeechDeadlineMsRef.current = Date.now() + dynamicWatchdogMs;
      speakingSafetyTimerRef.current = window.setTimeout(() => {
        // RE-17: Guarda explícita de geração de fala — ignora qualquer callback obsoleto após fim normal,
        // interrupção, cancelamento ou arranque de nova fala (assistente, temporizador, alarme ou rádio F1).
        if (
          !shouldAudioWatchdogFire(
            mySpeechGen,
            speechGenerationIdRef.current,
            isJarvisSpeakingRef.current
          )
        ) {
          return;
        }
        speakingSafetyTimerRef.current = null;
        if (activeTtsSourceRef.current) {
          try {
            activeTtsSourceRef.current.onended = null;
            activeTtsSourceRef.current.stop();
            activeTtsSourceRef.current.disconnect();
          } catch {
            // ignore
          }
          activeTtsSourceRef.current = null;
        } else if (
          typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          window.speechSynthesis.speaking
        ) {
          window.speechSynthesis.cancel();
        }
        const timedOutMeta = activeSpeechMetaRef.current;
        const timeoutAck = resolveClientF1PlaybackAckTransition({
          ttsEnabled: true,
          outcome: 'watchdog_timeout',
        });
        sendF1RadioDeliveryAck(
          timedOutMeta,
          timeoutAck.state,
          timeoutAck.reason
        );
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
        lastSpeechEndMsRef.current = Date.now();
        if (expectingQuestionReplyRef.current) {
          expectingQuestionReplyRef.current = false;
          activeConversationUntilRef.current = Date.now() + 15000;
        }
        activeSpeechMetaRef.current = null;
        activeSpeechDeadlineMsRef.current = 0;
        isJarvisSpeakingRef.current = false;
        setRealTtsAudioActive(false);
        setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
        if (alwaysListeningRef.current && !isRecognitionRunningRef.current) {
          if (recognitionRef.current) {
            try {
              recognitionRef.current.start();
              isRecognitionRunningRef.current = true;
            } catch (err: unknown) {
              const errMsg = err instanceof Error ? err.message : String(err || '');
              if (/already started/i.test(errMsg)) {
                isRecognitionRunningRef.current = true;
              } else {
                isRecognitionRunningRef.current = false;
                recognitionRef.current = null;
                startVoiceEngineRef.current?.();
              }
            }
          } else {
            startVoiceEngineRef.current?.();
          }
        }
      }, dynamicWatchdogMs);

      const resumeListeningAfterSpeech = (
        outcome:
          | 'played'
          | 'playback_error'
          | 'tts_unavailable'
          | 'pt_pt_voice_unavailable' = 'played'
      ) => {
        if (mySpeechGen !== speechGenerationIdRef.current) {
          return;
        }
        if (speakingSafetyTimerRef.current) {
          window.clearTimeout(speakingSafetyTimerRef.current);
          speakingSafetyTimerRef.current = null;
        }
        if (speechTailGuardTimerRef.current) {
          window.clearTimeout(speechTailGuardTimerRef.current);
          speechTailGuardTimerRef.current = null;
        }

        // Limpa imediatamente qualquer rascunho captado das caixas de som durante a fala
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
        setLiveTranscript('');
        const finishedMeta = activeSpeechMetaRef.current;
        const finishAck = resolveClientF1PlaybackAckTransition({
          ttsEnabled: true,
          outcome,
        });
        sendF1RadioDeliveryAck(finishedMeta, finishAck.state, finishAck.reason);
        lastSpeechEndMsRef.current = Date.now();
        activeSpeechMetaRef.current = null;
        activeSpeechDeadlineMsRef.current = 0;
        setRealTtsAudioActive(false);

        if (pendingF1VoiceAlertsQueueRef.current.length > 0) {
          const nextAlertItem = shiftNextValidClientVoiceAlert(Date.now());
          if (nextAlertItem) {
            speechTailGuardTimerRef.current = window.setTimeout(() => {
              speechTailGuardTimerRef.current = null;
              const isUserSpeakingNow = Boolean(
                isPttKeyPressedRef.current ||
                  liveTranscriptRef.current.trim() ||
                  accumulatedFinalRef.current.trim() ||
                  pendingInterimRef.current.trim()
              );
              const nowCheckMs = Date.now();
              if (
                !isUserSpeakingNow &&
                !isProcessingCommandRef.current &&
                isClientVoiceQueueItemValid(nextAlertItem, nowCheckMs)
              ) {
                startQueuedVoiceAlertPlayback(nextAlertItem);
              } else {
                if (isClientVoiceQueueItemValid(nextAlertItem, nowCheckMs)) {
                  if (nextAlertItem.source === 'system_timer') {
                    pendingF1VoiceAlertsQueueRef.current.unshift(nextAlertItem);
                  } else {
                    enqueueClientF1VoiceAlert({
                      ...nextAlertItem,
                      source:
                        nextAlertItem.source === 'f1_terminal'
                          ? 'f1_terminal'
                          : 'f1_tactical',
                    });
                  }
                } else {
                  sendF1RadioDeliveryAck(
                    nextAlertItem,
                    resolveClientF1DiscardAckState(
                      nextAlertItem,
                      nowCheckMs,
                      'expired_during_tail_guard'
                    ),
                    'expired_during_tail_guard'
                  );
                  recordF1AlertLifecycle(
                    nextAlertItem.text,
                    nextAlertItem.source,
                    'discarded',
                    'expired_during_tail_guard'
                  );
                }
                isJarvisSpeakingRef.current = false;
                setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
              }
            }, 250);
            return;
          }
        }

        const shouldOpenFollowUpWindow = expectingQuestionReplyRef.current;
        expectingQuestionReplyRef.current = false;
        triggerSubtitleBriefly(4000);

        if (alwaysListeningRef.current) {
          // Restaura visualmente a esfera para CIANO ('listening') no mesmo instante,
          // mas mantém a trava Anti-Eco (isJarvisSpeakingRef + Tail Guard de 450ms) para descartar pacotes atrasados do webkitSpeechRecognition!
          setVoiceState('listening');
        } else {
          setVoiceState('idle');
        }

        speechTailGuardTimerRef.current = window.setTimeout(() => {
          speechTailGuardTimerRef.current = null;
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          lastDraftTextRef.current = '';
          setLiveTranscript('');
          lastSpeechEndMsRef.current = Date.now();
          isJarvisSpeakingRef.current = false;

          // Se chegou algum alerta de rádio F1 durante o Tail Guard e o piloto não está a falar (incluindo PTT premido),
          // reproduz imediatamente!
          const isUserSpeakingAfterTail = Boolean(
            isPttKeyPressedRef.current ||
              liveTranscriptRef.current.trim() ||
              accumulatedFinalRef.current.trim() ||
              pendingInterimRef.current.trim()
          );
          if (
            pendingF1VoiceAlertsQueueRef.current.length > 0 &&
            !isProcessingCommandRef.current &&
            !isUserSpeakingAfterTail
          ) {
            const queuedAlert = shiftNextValidClientVoiceAlert(Date.now());
            if (queuedAlert) {
              startQueuedVoiceAlertPlayback(queuedAlert);
              return;
            }
          }

          if (shouldOpenFollowUpWindow) {
            activeConversationUntilRef.current = Date.now() + 15000;
          } else {
            activeConversationUntilRef.current = 0;
          }

          if (alwaysListeningRef.current) {
            if (!isRecognitionRunningRef.current) {
              if (recognitionRef.current) {
                try {
                  recognitionRef.current.start();
                  isRecognitionRunningRef.current = true;
                } catch (err: unknown) {
                  const errMsg = err instanceof Error ? err.message : String(err || '');
                  if (/already started/i.test(errMsg)) {
                    isRecognitionRunningRef.current = true;
                  } else {
                    isRecognitionRunningRef.current = false;
                    recognitionRef.current = null;
                    startVoiceEngineRef.current?.();
                  }
                }
              } else {
                startVoiceEngineRef.current?.();
              }
            }
            setVoiceState('listening');
          } else {
            setVoiceState('idle');
          }
        }, 750);
      };

      const cfg = overrideConfig || elevenLabsConfigRef.current;

      // 1. Tentativa Primária: Motor Neural do Servidor (Duarte/Antônio Neural 100% Gratuito & Ilimitado OU ElevenLabs com Cache + AnalyserNode)
      if (cfg.enabled) {
        const t0 = performance.now();
        try {
          const { blob, fromCache, provider, actualVoiceId, fallbackUsed } =
            await synthesizeElevenLabsSpeechBlob(spokenText, cfg);
          if (mySpeechGen !== speechGenerationIdRef.current) {
            return;
          }
          const audioNodes = getOrCreateAnalyser();
          if (audioNodes) {
            if (
              speechMeta?.isStartupGreeting &&
              audioNodes.ctx.state !== 'running'
            ) {
              const probeBeforePlay = await probeAudioContextForStartupPlayback(
                () => audioNodes.ctx,
                STARTUP_AUDIO_PROBE_TIMEOUT_MS
              );
              if (mySpeechGen !== speechGenerationIdRef.current) {
                return;
              }
              if (probeBeforePlay.state !== 'running') {
                if (speakingSafetyTimerRef.current) {
                  window.clearTimeout(speakingSafetyTimerRef.current);
                  speakingSafetyTimerRef.current = null;
                }
                activeSpeechMetaRef.current = null;
                activeSpeechDeadlineMsRef.current = 0;
                isJarvisSpeakingRef.current = false;
                setRealTtsAudioActive(false);
                setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
                if (!speechMeta.fromStartupGesture) {
                  queuePendingStartupGreeting(cleanText);
                }
                return;
              }
            }

            const ttsProviderTag =
              provider === 'edge_neural' ? 'EDGE_NEURAL' : 'ELEVENLABS';
            appendLog(
              'INFO',
              fromCache
                ? `${ttsProviderTag}.CACHE_HIT(0ms)`
                : fallbackUsed
                ? `${ttsProviderTag}.FALLBACK(${actualVoiceId})`
                : `${ttsProviderTag}.STREAM(${
                    provider === 'edge_neural' ? actualVoiceId : cfg.modelId
                  })`,
              fromCache
                ? `Reproduzido do cache instantâneo (0 créditos gastos): "${spokenText.slice(0, 48)}..."`
                : fallbackUsed
                ? `Fallback temporário (${actualVoiceId}) sincronizado ao AnalyserNode em ${Math.round(performance.now() - t0)}ms.`
                : `Voz neural (${actualVoiceId}) sincronizada ao AnalyserNode em ${Math.round(performance.now() - t0)}ms.`,
              fromCache ? 0 : Math.round(performance.now() - t0)
            );

            const sourceNode = await playBlobThroughAnalyser(
              blob,
              audioNodes.ctx,
              audioNodes.analyser,
              () => {
                pendingStartupGreetingRef.current = null;
                setStartupGreetingAwaitingInteraction(false);
                setRealTtsAudioActive(true);
                setSubtitleVisible(true);
                setVoiceState('speaking');
              },
              () => {
                activeTtsSourceRef.current = null;
                resumeListeningAfterSpeech();
              }
            );
            if (mySpeechGen !== speechGenerationIdRef.current) {
              try {
                sourceNode.onended = null;
                sourceNode.stop();
                sourceNode.disconnect();
              } catch {
                // ignore
              }
              return;
            }
            const realDurationMs = Math.ceil(
              (sourceNode.buffer?.duration || 2.5) * 1000
            );
            activeSpeechDeadlineMsRef.current = Math.max(
              activeSpeechDeadlineMsRef.current,
              Date.now() + realDurationMs + 1500
            );
            activeTtsSourceRef.current = sourceNode;
            return;
          }
        } catch (err: unknown) {
          if (mySpeechGen !== speechGenerationIdRef.current) {
            return;
          }
          if (speechMeta?.isStartupGreeting && isAutoplayPolicyError(err)) {
            if (speakingSafetyTimerRef.current) {
              window.clearTimeout(speakingSafetyTimerRef.current);
              speakingSafetyTimerRef.current = null;
            }
            activeSpeechMetaRef.current = null;
            activeSpeechDeadlineMsRef.current = 0;
            isJarvisSpeakingRef.current = false;
            setRealTtsAudioActive(false);
            setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
            if (!speechMeta.fromStartupGesture) {
              queuePendingStartupGreeting(cleanText);
            }
            return;
          }
          const errMsg =
            err instanceof Error ? err.message : 'Erro ElevenLabs TTS';
          appendLog(
            'WARN',
            'ELEVENLABS.FALLBACK',
            `${errMsg} — Ativando fallback de voz nativo.`,
            12
          );
        }
      }

      if (mySpeechGen !== speechGenerationIdRef.current) {
        return;
      }

      // 2. Fallback Automático: Sintetizador Nativo do Navegador (window.speechSynthesis)
      // F1.5 HOTFIX 01 (DEF-05): Quando o modo ativo é PT-PT / Duarte Neural, NUNCA faz fallback
      // silencioso para vozes PT-BR; se não existir voz local PT-PT, preserva a resposta visual,
      // regista indisponibilidade em log e retoma imediatamente a escuta sem bloquear o microfone.
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resumeListeningAfterSpeech('tts_unavailable');
        return;
      }

      try {
        setRealTtsAudioActive(false);
        const utter = new SpeechSynthesisUtterance(spokenText);
        // SV-06: A política de idioma de saída TTS é estritamente independente do idioma STT do microfone (speechLangRef)
        const fallbackPolicy = resolveBrowserSpeechFallbackPolicy({
          requestedVoiceId: cfg?.voiceId,
        });
        const { isExplicitPtBrVoice, isStrictPtPtMode, utterLang } =
          fallbackPolicy;

        utter.lang = utterLang;
        utter.rate = 1.08;
        utter.pitch = 0.95;

        const voices = window.speechSynthesis.getVoices();
        const normalizeVoiceLang = (lang?: string) =>
          String(lang || '').trim().toLowerCase().replace('_', '-');
        const isFemaleName = (n: string) =>
          /maria|francisca|raquel|fernanda|luciana|heloisa|thalita|camila|vitoria|female|mulher/i.test(
            n
          );
        const isMaleName = (n: string) =>
          /antonio|duarte|daniel|julio|nicolau|humberto|valerio|male/i.test(
            n.toLowerCase()
          );

        let selectedVoice: SpeechSynthesisVoice | undefined;
        if (isStrictPtPtMode) {
          const ptPtVoices = voices.filter(
            (v) => normalizeVoiceLang(v.lang) === 'pt-pt'
          );
          selectedVoice =
            ptPtVoices.find((v) => isMaleName(v.name)) ||
            ptPtVoices.find((v) => !isFemaleName(v.name)) ||
            ptPtVoices[0];

          if (!selectedVoice) {
            appendLog(
              'WARN',
              'TTS.PT_PT_LOCAL_UNAVAILABLE',
              'Voz neural PT-PT indisponível e nenhuma voz local pt-PT encontrada no navegador; fallback silencioso para pt-BR bloqueado (resposta visual preservada).',
              0
            );
            resumeListeningAfterSpeech('pt_pt_voice_unavailable');
            return;
          }
        } else {
          const targetLang = isExplicitPtBrVoice ? 'pt-br' : 'pt-pt';
          selectedVoice =
            voices.find(
              (v) =>
                normalizeVoiceLang(v.lang) === targetLang && isMaleName(v.name)
            ) ||
            voices.find(
              (v) =>
                normalizeVoiceLang(v.lang) === targetLang &&
                !isFemaleName(v.name)
            ) ||
            voices.find((v) => normalizeVoiceLang(v.lang) === targetLang) ||
            voices.find(
              (v) =>
                normalizeVoiceLang(v.lang).includes('pt') && isMaleName(v.name)
            ) ||
            voices.find(
              (v) =>
                normalizeVoiceLang(v.lang).includes('pt') &&
                !isFemaleName(v.name)
            ) ||
            voices.find((v) => normalizeVoiceLang(v.lang).includes('pt'));
        }

        if (selectedVoice) utter.voice = selectedVoice;

        utter.onstart = () => {
          setSubtitleVisible(true);
          setVoiceState('speaking');
        };
        utter.onend = () => resumeListeningAfterSpeech('played');
        utter.onerror = () => resumeListeningAfterSpeech('playback_error');

        window.speechSynthesis.speak(utter);
      } catch {
        resumeListeningAfterSpeech('playback_error');
      }
    },
    [
      ttsEnabled,
      getOrCreateAnalyser,
      appendLog,
      triggerSubtitleBriefly,
      cancelPendingStartupGreeting,
      queuePendingStartupGreeting,
      sendF1RadioDeliveryAck,
    ]
  );
  speakWithJarvisRef.current = speakWithJarvis;

  // Executa comandos no Windows diretamente pelo servidor nativo unificado na porta 3000 (/api/jarvis/execute-native)
  const executeOnWindows = useCallback(
    async (
      name: string,
      category: 'game' | 'app' | 'folder',
      targetPath: string
    ): Promise<FunctionCallRecord> => {
      const now = new Date().toTimeString().slice(0, 8);
      const t0 = performance.now();

      try {
        const nativeRes = await jarvisFetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, category, targetPath }),
        });
        if (nativeRes.ok) {
          const nativeData = await nativeRes.json();
          if (nativeData.nativeExecuted) {
            appendLog(
              'BRIDGE',
              nativeData.command,
              `Aberto nativamente pelo Servidor Windows: ${name}`,
              Math.round(performance.now() - t0)
            );
            return {
              id: `fc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              name: 'executarComandoPC',
              args: {
                alvo: name,
                tipo: category,
                caminho: nativeData.resolvedPath || targetPath,
              },
              windowsCommand: nativeData.command,
              executionMode: 'nativo_pc',
              status: 'sucesso',
              timestamp: now,
            };
          }
        }
      } catch {
        // segue para modo simulação se rodar em preview cloud
      }

      const winCmd =
        category === 'folder'
          ? `explorer.exe "${targetPath}"`
          : `start "" "${targetPath}"`;

      appendLog(
        'TOOL',
        winCmd,
        `[Simulação Preview] No seu PC via Iniciar-Jarvis.bat abrirá: "${name}".`,
        Math.round(performance.now() - t0)
      );

      return {
        id: `fc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: 'executarComandoPC',
        args: { alvo: name, tipo: category, caminho: targetPath },
        windowsCommand: winCmd,
        executionMode: 'simulacao_web',
        status: 'sucesso',
        timestamp: now,
      };
    },
    [appendLog]
  );

  // ============================================================================
  // INTERCEPTADOR ESTRITO DE INTERFACE VISUAL (ÚNICA EXCEÇÃO LOCAL PERMITIDA)
  // Apenas "mostrar hud", "ocultar hud" e "limpar tela" são tratados localmente.
  // Todo o resto vai obrigatoriamente para o cérebro do Gemini com Histórico e Tools!
  // ============================================================================
  const tryLocalHudVisibilityOnly = useCallback(
    (rawText: string): boolean => {
      const now = new Date().toTimeString().slice(0, 8);
      const norm = stripLeadingWakeWord(rawText);

      const replyAndRecord = (reply: string) => {
        setMessages((prev) => [
          {
            id: `j-hud-${Date.now()}`,
            sender: 'jarvis',
            text: reply,
            timestamp: now,
            functionCalls: [],
          },
          ...prev,
        ]);
        speakWithJarvis(reply);
      };

      // 1. Mostrar HUD estrito ("mostrar hud", "abrir hud", "modo tático")
      if (
        /^(mostrar|mostra|abrir|abre|exibir|exibe)\s+(o\s+)?(hud|painel completo|modo tatico)$/.test(
          norm
        ) ||
        norm === 'mostrar hud' ||
        norm === 'modo tatico'
      ) {
        setHudVisible(true);
        setOnDemandWing('none');
        appendLog(
          'INFO',
          'HUD.SET_MODE("TACTICAL_FULL")',
          'Interface tática completa ativada.',
          1
        );
        replyAndRecord('Pronto, chefe! Já coloquei o HUD completo na tela.');
        return true;
      }

      // 2. Ocultar HUD / Limpar tela estrito ("ocultar hud", "esconder hud", "limpar tela")
      if (
        /^(ocultar|oculta|esconder|esconde|fechar|fecha)\s+(o\s+)?hud$/.test(
          norm
        ) ||
        norm === 'ocultar hud' ||
        norm === 'limpar tela' ||
        norm === 'limpa a tela' ||
        norm === 'modo furtivo'
      ) {
        setHudVisible(false);
        setOnDemandWing('none');
        appendLog(
          'INFO',
          'HUD.SET_MODE("STEALTH_PURE")',
          'Modo Furtivo ativado (apenas esfera central).',
          1
        );
        replyAndRecord('Tela limpa, chefe! Fiquei só aqui no centro.');
        return true;
      }

      // 3. Mostrar Telemetria F1 25 ("telemetria f1", "telemetria f1 25", "telemetria da pista", "telemetria do carro")
      // Pedidos genéricos como "mostra a telemetria" / "apresenta a telemetria" seguem para o servidor (V6-B4 Etapa 1.2 Telemetria do Sistema)
      if (
        /^(mostrar|mostra|abrir|abre|exibir|exibe|ativar|ativa)\s+(a\s+|o\s+)?(painel\s+de\s+)?telemetria\s+(?:do\s+|da\s+)?(f1(?:\s*(?:20)?25)?|da\s+pista|do\s+carro)$/.test(
          norm
        ) ||
        /^telemetria\s+f1(?:\s*(?:20)?25)?$/.test(norm)
      ) {
        setHudVisible(true);
        setF1HudPinned(true);
        setOnDemandWing('none');
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 4500);
        jarvisFetch('/api/jarvis/f1-overlay/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            enabled: true,
            theme: hudThemeRef.current,
            ecoMode: ecoModeRef.current,
          }),
        })
          .then(async (resp) => {
            window.clearTimeout(timeoutId);
            let statusPayload: Partial<F1OverlayStatusSnapshot> | null = null;
            if (resp.ok) {
              try {
                const json = (await resp.json()) as {
                  status?: Partial<F1OverlayStatusSnapshot>;
                };
                statusPayload = json?.status ?? null;
              } catch {
                statusPayload = null;
              }
            }
            setF1OverlaySyncTick((t) => t + 1);
            const outcome = buildLocalF1OverlayConfirmationMessage('show', {
              ok: resp.ok,
              httpStatus: resp.status,
              status: statusPayload,
            });
            appendLog(
              outcome.logLevel,
              'HUD.F1_TELEMETRY("SHOW")',
              outcome.logDetail,
              1
            );
            replyAndRecord(outcome.reply);
          })
          .catch((err: unknown) => {
            window.clearTimeout(timeoutId);
            const isTimeout =
              err instanceof DOMException && err.name === 'AbortError';
            const outcome = buildLocalF1OverlayConfirmationMessage('show', {
              ok: false,
              timedOut: isTimeout,
            });
            appendLog(
              outcome.logLevel,
              'HUD.F1_TELEMETRY("SHOW")',
              outcome.logDetail,
              1
            );
            replyAndRecord(outcome.reply);
          });
        return true;
      }

      // 4. Ocultar Telemetria F1 25 ("ocultar telemetria", "fechar telemetria")
      if (
        /^(ocultar|oculta|esconder|esconde|fechar|fecha)\s+(a\s+|o\s+)?(painel\s+de\s+)?telemetria(\s+(?:do\s+|da\s+)?f1(?:\s*(?:20)?25)?)?$/.test(
          norm
        )
      ) {
        setF1HudPinned(false);
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 4500);
        jarvisFetch('/api/jarvis/f1-overlay/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ enabled: false }),
        })
          .then(async (resp) => {
            window.clearTimeout(timeoutId);
            let statusPayload: Partial<F1OverlayStatusSnapshot> | null = null;
            if (resp.ok) {
              try {
                const json = (await resp.json()) as {
                  status?: Partial<F1OverlayStatusSnapshot>;
                };
                statusPayload = json?.status ?? null;
              } catch {
                statusPayload = null;
              }
            }
            setF1OverlaySyncTick((t) => t + 1);
            const outcome = buildLocalF1OverlayConfirmationMessage('hide', {
              ok: resp.ok,
              httpStatus: resp.status,
              status: statusPayload,
            });
            appendLog(
              outcome.logLevel,
              'HUD.F1_TELEMETRY("HIDE")',
              outcome.logDetail,
              1
            );
            replyAndRecord(outcome.reply);
          })
          .catch((err: unknown) => {
            window.clearTimeout(timeoutId);
            const isTimeout =
              err instanceof DOMException && err.name === 'AbortError';
            const outcome = buildLocalF1OverlayConfirmationMessage('hide', {
              ok: false,
              timedOut: isTimeout,
            });
            appendLog(
              outcome.logLevel,
              'HUD.F1_TELEMETRY("HIDE")',
              outcome.logDetail,
              1
            );
            replyAndRecord(outcome.reply);
          });
        return true;
      }

      // 5. V6-A2 (V6A-DEF-07): Mostrar no painel holográfico as fontes verificadas da última pesquisa da sessão atual
      if (
        !/\b(?:nao|nunca|sem)\s+(?:abras?|abrir|mostres?|mostrar|projetes?|projetar|exibas?|exibir|uses?|usar)\b/i.test(
          norm
        ) &&
        /^(?:por\s+favor\s+)?(?:mostrar|mostra|mostre|abrir|abre|abra|exibir|exibe|exiba|projetar|projeta|projete|ver|ve)\s+(?:as\s+|os\s+|o\s+)?(?:fontes(?:\s+da\s+(?:ultima\s+)?pesquisa)?(?:\s+no\s+painel(?:\s+holografico)?)?|painel\s+de\s+pesquisa(?:\s+da\s+ultima\s+pesquisa)?|(?:ultima\s+)?pesquisa\s+no\s+painel(?:\s+holografico)?)(?:\s+por\s+favor)?$/.test(
          norm
        )
      ) {
        const lastSearch = lastSearchGroundingsRef.current;
        if (
          lastSearch &&
          Array.isArray(lastSearch.sources) &&
          lastSearch.sources.length > 0
        ) {
          const searchPanel: HolographicPanelData = {
            id: `holo-search-${Date.now()}`,
            modulo: 'pesquisa',
            titulo: 'PESQUISA GOOGLE EM TEMPO REAL // J.A.R.V.I.S.',
            conteudo: lastSearch.reply,
            timestamp: lastSearch.timestamp || now.slice(0, 5),
            sources: lastSearch.sources,
          };
          setActivePanel(searchPanel);
          setPanelHistory((prev) => [searchPanel, ...prev.slice(0, 7)]);
          if (!hudVisibleRef.current) {
            setOnDemandWing('right');
          }
          appendLog(
            'INFO',
            'HUD.SEARCH_SOURCES("SHOW")',
            `Fontes verificadas da última pesquisa projetadas no painel (${lastSearch.sources.length} fonte(s)).`,
            1
          );
          replyAndRecord(
            'Pronto, chefe! Projetei no painel holográfico as fontes verificadas da última pesquisa.'
          );
          return true;
        }

        appendLog(
          'INFO',
          'HUD.SEARCH_SOURCES("EMPTY")',
          'Pedido de painel de fontes sem pesquisa recente com fontes verificadas nesta sessão.',
          1
        );
        replyAndRecord(
          'Chefe, ainda não existem fontes verificadas de uma pesquisa recente nesta sessão para mostrar no painel.'
        );
        return true;
      }

      return false;
    },
    [appendLog, speakWithJarvis]
  );

  // Expira automaticamente o pedido de confirmação de 2 passos após o TTL do servidor
  useEffect(() => {
    if (!pendingConfirmation) return;
    const remainingMs = Math.max(250, pendingConfirmation.expiresAt - Date.now());
    const timer = window.setTimeout(() => {
      setPendingConfirmation((curr) =>
        curr && curr.confirmToken === pendingConfirmation.confirmToken
          ? null
          : curr
      );
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [pendingConfirmation]);

  // Confirma ou cancela uma operação sensível do Windows (desligar, reiniciar, hibernar, suspender, organizar downloads)
  const resolvePendingConfirmation = useCallback(
    async (approve: boolean) => {
      const current = pendingConfirmationRef.current;
      if (!current || isResolvingConfirmationRef.current) return;
      isResolvingConfirmationRef.current = true;
      setPendingConfirmation(null);
      pendingConfirmationRef.current = null;

      const now = new Date().toTimeString().slice(0, 8);
      try {
        const res = await jarvisFetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            approve
              ? { confirmToken: current.confirmToken }
              : { cancelToken: current.confirmToken }
          ),
        });
        const data = await res.json().catch(() => ({}));
        const replyText =
          data?.spokenReply ||
          (approve
            ? `Operação "${current.label}" confirmada e executada.`
            : `Operação "${current.label}" cancelada com segurança.`);

        appendLog(
          'BRIDGE',
          approve
            ? `SECURITY.CONFIRM("${current.operation}")`
            : `SECURITY.CANCEL("${current.operation}")`,
          replyText,
          12
        );
        setMessages((prev) => [
          {
            id: `j-sec-${Date.now()}`,
            sender: 'jarvis',
            text: replyText,
            timestamp: now,
            functionCalls: [],
          },
          ...prev,
        ]);
        speakWithJarvis(replyText);
      } catch {
        const errMsg =
          'Não foi possível comunicar com o servidor local para concluir a confirmação.';
        speakWithJarvis(errMsg);
      } finally {
        isResolvingConfirmationRef.current = false;
      }
    },
    [appendLog, speakWithJarvis]
  );

  // Processa todas as conversas e ordens através do Cérebro Real do Gemini com Histórico e Function Calling
  const processUserCommand = useCallback(
    async (rawCommand: string, viaVoice = false) => {
      const trimmedCmd = rawCommand.trim();
      if (!trimmedCmd) return;

      if (viaVoice && !isWakeWordOrFollowUpActive(trimmedCmd)) {
        return;
      }

      // Qualquer comando manual ou vocal aceite pelo operador cancela imediatamente saudação inicial pendente
      cancelPendingStartupGreeting(true);

      // Fecha imediatamente a janela temporária de captura ao despachar o comando
      // (voltará a abrir por 15s se este comando foi por voz e o servidor pedir esclarecimento/confirmação ou responder com pergunta "?")
      const hadExplicitWakeWord = hasWakeWordPhonetic(trimmedCmd);
      const wasFollowUpTurn =
        Date.now() < activeConversationUntilRef.current ||
        expectingQuestionReplyRef.current;
      const cleanCmd = viaVoice
        ? normalizeVoiceCommandPreservingTrailingWakeWord(trimmedCmd)
        : trimmedCmd;
      activeConversationUntilRef.current = 0;
      expectingQuestionReplyRef.current = false;

      const nowMs = Date.now();
      if (
        lastCommandMetaRef.current.text.toLowerCase() ===
          cleanCmd.toLowerCase() &&
        nowMs - lastCommandMetaRef.current.time < 2200
      ) {
        return;
      }
      lastCommandMetaRef.current = { text: cleanCmd, time: nowMs };

      const now = new Date().toTimeString().slice(0, 8);
      triggerSubtitleBriefly(6500);

      // Se o utilizador disse apenas o chamado ("Jarvis" / homófono sem ordem após),
      // responde rápido e abre 9s de escuta contínua para a ordem seguinte sem poluir o Gemini com "vagas"/"Carlos"!
      if (
        viaVoice &&
        hadExplicitWakeWord &&
        stripLeadingWakeWord(cleanCmd).length === 0
      ) {
        const wakeAck = sanitizeChefeTextClient('Sim, chefe? Estou às ordens.');
        expectingQuestionReplyRef.current = true;
        setMessages((prev) => [
          {
            id: `j-wake-${Date.now()}`,
            sender: 'jarvis',
            text: wakeAck,
            timestamp: now,
            functionCalls: [],
          },
          {
            id: `u-wake-${Date.now()}`,
            sender: 'user',
            text: 'Jarvis',
            timestamp: now,
            viaVoice: true,
          },
          ...prev,
        ]);
        speakWithJarvis(wakeAck);
        return;
      }

      // Única exceção local permitida: "mostrar hud", "ocultar hud", "limpar tela"
      if (tryLocalHudVisibilityOnly(cleanCmd)) {
        if (pendingConfirmationRef.current) {
          const staleToken = pendingConfirmationRef.current.confirmToken;
          setPendingConfirmation(null);
          pendingConfirmationRef.current = null;
          void jarvisFetch('/api/jarvis/execute-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cancelToken: staleToken }),
          }).catch(() => {});
        }
        setMessages((prev) => [
          {
            id: `u-${Date.now()}`,
            sender: 'user',
            text: cleanCmd,
            timestamp: now,
            viaVoice,
          },
          ...prev,
        ]);
        return;
      }

      // Auto-Cura: Se uma requisição anterior ficou presa há mais de 30s (ex: PC suspendeu), destrava automaticamente!
      if (
        isProcessingCommandRef.current &&
        Date.now() - lastCommandStartMsRef.current > 30000
      ) {
        isProcessingCommandRef.current = false;
      }

      // Se uma requisição anterior ainda estiver em andamento, enfileira a nova fala para NUNCA ignorar o usuário!
      if (isProcessingCommandRef.current) {
        queuedVoiceCommandRef.current = { text: cleanCmd, viaVoice };
        return;
      }

      // Snapshot do histórico ANTES de adicionar a mensagem atual para envio limpo ao Gemini
      const previousHistory = messagesRef.current.slice(0, 10);

      setMessages((prev) => [
        {
          id: `u-${Date.now()}`,
          sender: 'user',
          text: cleanCmd,
          timestamp: now,
          viaVoice,
        },
        ...prev,
      ]);

      const myCommandGen = ++commandRequestGenerationIdRef.current;
      isProcessingCommandRef.current = true;
      lastCommandStartMsRef.current = Date.now();
      setVoiceState('processing');
      const t0 = performance.now();

      try {
        const cmdAbort = new AbortController();
        const cmdTimeout = window.setTimeout(
          () => cmdAbort.abort(new Error('TIMEOUT_LIMITE')),
          28000
        );
        const res = await jarvisFetch('/api/jarvis/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: cmdAbort.signal,
          body: JSON.stringify({
            userMessage: cleanCmd,
            catalogItems: itemsRef.current.slice(0, 45).map((item) => {
              const isAutoScanned =
                item.id.startsWith('pc-') || item.id.startsWith('folder-');
              return {
                id: item.id,
                name: item.name,
                category: item.category,
                ...(isAutoScanned ? {} : { targetPath: item.targetPath }),
              };
            }),
            routines,
            currentTasks: tasksRef.current,
            currentTimers: timersRef.current,
            baseRevision: stateRevisionRef.current,
            hydrationToken: hydrationTokenRef.current,
            clientHydrated:
              hasLoadedDiskStateRef.current &&
              hydrationPhaseRef.current === 'committed',
            evolutionaryMemories: memoriesRef.current,
            recentMessages: previousHistory,
            voiceId:
              elevenLabsConfigRef.current?.voiceId || 'edge_duarte_neural',
            speechLang: speechLangRef.current || 'pt-PT',
          }),
        });
        window.clearTimeout(cmdTimeout);

        const applyMonotonicStateSync = (
          stateSyncPayload: unknown,
          requireStrictlyNewerRevision: boolean
        ): boolean => {
          if (!stateSyncPayload || typeof stateSyncPayload !== 'object') {
            return false;
          }
          const ss = stateSyncPayload as {
            stateRevision?: unknown;
            hydrationToken?: unknown;
            memories?: unknown;
            timers?: unknown;
          };
          if (
            typeof ss.stateRevision !== 'number' ||
            !Number.isFinite(ss.stateRevision) ||
            typeof ss.hydrationToken !== 'string'
          ) {
            return false;
          }
          const currentRev =
            typeof stateRevisionRef.current === 'number'
              ? stateRevisionRef.current
              : -1;
          if (requireStrictlyNewerRevision) {
            if (ss.stateRevision <= currentRev) {
              return false;
            }
          } else if (ss.stateRevision < currentRev) {
            return false;
          }

          stateRevisionRef.current = ss.stateRevision;
          hydrationTokenRef.current = ss.hydrationToken;
          let nextMemoriesJson =
            lastConfirmedServerSnapshotRef.current?.memoriesJson;
          let nextTimersJson =
            lastConfirmedServerSnapshotRef.current?.timersJson;

          if (Array.isArray(ss.memories)) {
            const syncedMemories = (
              ss.memories as EvolutionaryMemoryItem[]
            ).filter((m) => m?.fatoOuRegra && !isLegacyDemoMemoryClient(m));
            memoriesRef.current = syncedMemories;
            setMemories([...syncedMemories]);
            nextMemoriesJson = JSON.stringify(syncedMemories);
          }

          if (Array.isArray(ss.timers)) {
            const syncedTimers = (ss.timers as HudTimer[]).filter(
              (tm) => tm && typeof tm === 'object' && !tm.completed
            );
            timersRef.current = syncedTimers;
            setTimers([...syncedTimers]);
            nextTimersJson = JSON.stringify(syncedTimers);
          }

          if (lastConfirmedServerSnapshotRef.current) {
            lastConfirmedServerSnapshotRef.current = {
              ...lastConfirmedServerSnapshotRef.current,
              stateRevision: ss.stateRevision,
              hydrationToken: ss.hydrationToken,
              ...(nextMemoriesJson !== undefined
                ? { memoriesJson: nextMemoriesJson }
                : {}),
              ...(nextTimersJson !== undefined
                ? { timersJson: nextTimersJson }
                : {}),
            };
          }

          try {
            sessionStorage.removeItem('jarvis_pending_journal_v5b3b3');
          } catch {
            // ignore
          }
          return true;
        };

        // F1.5 HOTFIX 01 (DEF-04): Reconciliação segura de respostas HTTP antigas/sobrepostas.
        // - NUNCA reproduz áudio nem interrompe a voz ativa.
        // - NUNCA reexecuta functionCalls no cliente nem reabre confirmações/escuta antigas.
        // - Reconcilia stateSync apenas se stateRevision for estritamente mais recente (monotonicidade).
        // - Regista facto objetivo no histórico/logs quando o servidor já executou ação, resolveu confirmação ou reportou erro.
        if (myCommandGen !== commandRequestGenerationIdRef.current) {
          let staleData: Record<string, unknown> | null = null;
          try {
            const parsedJson = await res.json();
            if (parsedJson && typeof parsedJson === 'object') {
              staleData = parsedJson as Record<string, unknown>;
            }
          } catch {
            return;
          }

          const appliedNewerRevision = applyMonotonicStateSync(
            staleData?.stateSync,
            true
          );

          const staleRawCalls = Array.isArray(staleData?.functionCalls)
            ? (staleData.functionCalls as Array<{
                name?: string;
                args?: Record<string, unknown>;
              }>)
            : [];
          const hasServerExecutedOverlay = staleRawCalls.some(
            (fc) => fc?.name === 'controlarOverlayF1'
          );
          if (hasServerExecutedOverlay) {
            setF1OverlaySyncTick((t) => t + 1);
          }

          const staleConfirmationResolved = Boolean(
            staleData?.confirmationResolved
          );
          if (
            staleConfirmationResolved &&
            !staleData?.requiresConfirmation &&
            pendingConfirmationRef.current &&
            (!staleData?.confirmToken ||
              pendingConfirmationRef.current.confirmToken ===
                String(staleData.confirmToken))
          ) {
            setPendingConfirmation(null);
            pendingConfirmationRef.current = null;
          }

          const isStaleError =
            !res.ok || Boolean(staleData?.error);
          const hasFactualServerOutcome =
            appliedNewerRevision ||
            staleConfirmationResolved ||
            Boolean(staleData?.nativeExecuted) ||
            Boolean(staleData?.cancelled) ||
            hasServerExecutedOverlay ||
            isStaleError;

          if (hasFactualServerOutcome) {
            const staleReplyText =
              typeof staleData?.reply === 'string' && staleData.reply.trim()
                ? staleData.reply.trim()
                : typeof staleData?.error === 'string' && staleData.error.trim()
                  ? staleData.error.trim()
                  : `HTTP ${res.status}`;
            appendLog(
              isStaleError ? 'WARN' : 'INFO',
              isStaleError
                ? 'COMMAND.STALE_SERVER_ERROR'
                : 'COMMAND.STALE_STATE_RECONCILED',
              `[Gen #${myCommandGen} < #${commandRequestGenerationIdRef.current}] ${staleReplyText}`,
              Math.round(performance.now() - t0)
            );
            setMessages((prev) => [
              {
                id: `j-stale-${Date.now()}`,
                sender: 'jarvis',
                text: isStaleError
                  ? `[Pedido anterior · falha no servidor] ${staleReplyText}`
                  : `[Pedido anterior concluído no servidor] ${staleReplyText}`,
                timestamp: new Date().toTimeString().slice(0, 8),
                functionCalls: [],
              },
              ...prev,
            ]);
          } else {
            appendLog(
              'INFO',
              'COMMAND.STALE_CONVERSATIONAL_DISCARDED',
              `Resposta conversacional tardia ignorada (Gen #${myCommandGen} < #${commandRequestGenerationIdRef.current}).`,
              Math.round(performance.now() - t0)
            );
          }
          return;
        }

        const data = await res.json();
        if (data?.voiceDiagnostic && typeof data.voiceDiagnostic === 'object') {
          const vd = data.voiceDiagnostic as {
            failureKind?: string;
            speechLang?: string;
            recognizedText?: string;
            normalizedText?: string;
            identifiedIntent?: string;
            identifiedTarget?: string;
            rejectionOrAmbiguityReason?: string;
          };
          if (vd.failureKind && vd.failureKind !== 'NONE') {
            appendLog(
              'WARN',
              `VOICE.DIAG("${vd.failureKind}")`,
              `[${vd.speechLang || speechLangRef.current}] Intenção=${vd.identifiedIntent || 'none'} | Alvo=${vd.identifiedTarget || 'none'} | Motivo=${vd.rejectionOrAmbiguityReason || 'n/a'}`,
              Math.round(performance.now() - t0)
            );
          }
        }
        const isAuthoritativeConflictWithReply =
          res.status === 409 &&
          data?.conflict === true &&
          typeof data?.reply === 'string';
        if ((!res.ok && !isAuthoritativeConflictWithReply) || data.error) {
          throw new Error(
            data.error ||
              `Chefe, houve uma falha na conexão com o núcleo Gemini (HTTP ${res.status}). Verifique a chave nas configurações.`
          );
        }

        const executedCalls: FunctionCallRecord[] = [];
        const rawCalls = Array.isArray(data.functionCalls)
          ? data.functionCalls
          : [];
        let overrideSpokenReply = '';
        let taskResultReply = '';

        // M01: Sincroniza o estado do modal de confirmação em 2 passos quando resolvido ou invalidado no servidor
        if (
          (data?.confirmationResolved || data?.confirmationInvalidated) &&
          !data?.requiresConfirmation
        ) {
          setPendingConfirmation(null);
          pendingConfirmationRef.current = null;
          if (data?.confirmationResolved) {
            appendLog(
              'BRIDGE',
              String(
                data.command ||
                  (data.confirmed
                    ? 'SECURITY.CONFIRM_VOICE()'
                    : 'SECURITY.CANCEL_VOICE()')
              ),
              String(data.reply || 'Confirmação processada pelo servidor.'),
              Math.round(performance.now() - t0)
            );
          }
        }

        // Compatibilidade Smart Close Etapa B + M01 (quando o servidor solicita ou mantém confirmação em 2 passos)
        if (data?.requiresConfirmation && data?.confirmToken) {
          const pa = data.pendingAction as
            | { operation?: string; label?: string; expiresAt?: number }
            | undefined;
          const ttlSec = Number(data.expiresInSec || 45);
          const expAt =
            typeof pa?.expiresAt === 'number' && pa.expiresAt > Date.now()
              ? pa.expiresAt
              : Date.now() + ttlSec * 1000;
          setPendingConfirmation({
            confirmToken: String(data.confirmToken),
            operation: String(pa?.operation || data.operation || 'forcar_fechar_programa'),
            label: String(
              pa?.label ||
                data.operationLabel ||
                'forçar o encerramento da aplicação (trabalho não guardado pode ser perdido)'
            ),
            expiresAt: expAt,
          });
          if (viaVoice) {
            expectingQuestionReplyRef.current = true;
          }
          appendLog(
            'BRIDGE',
            data?.confirmationRejectedIsolatedSim
              ? 'SECURITY.ISOLATED_SIM_REJECTED()'
              : `SECURITY.PENDING_CONFIRM("${pa?.operation || 'forcar_fechar_programa'}")`,
            data?.confirmationRejectedIsolatedSim
              ? '«Sim» isolado recusado por segurança; aguardando confirmação explícita.'
              : 'Aguardando confirmação explícita do utilizador (2 passos).',
            Math.round(performance.now() - t0)
          );
        }

        // B3-DEF-05 + V6-A1 (V6A-DEF-02 / V6A-DEF-03) + F1.5 HOTFIX 01 (DEF-04):
        // Adota stateRevision, hydrationToken, memórias e timers confirmados pelo servidor de forma monotónica.
        applyMonotonicStateSync(data?.stateSync, false);

        // Aguarda o resultado real do Windows antes de falar para ferramentas que retornam diagnóstico/relatório dinâmico
        // (Visão da Tela, Clipboard, Relatório de Sistema, Fechar Programa, Último Download, Organizar Downloads e Engenheiro F1).
        const needsDeferredSpeech = rawCalls.some(
          (fc: { name?: string; args?: Record<string, unknown> }) =>
            (fc.name === 'gerenciarTarefasETimers' &&
              ['adicionar_tarefa', 'concluir_tarefa', 'eliminar_tarefa'].includes(String(fc.args?.acao || '').toLowerCase())) ||
            fc.name === 'analisarTelaWindows' ||
            fc.name === 'processarAreaDeTransferencia' ||
            (fc.name === 'desfazerOuFecharUltimaAcao' &&
              String(fc.args?.alvo || 'nenhum')
                .trim()
                .toLowerCase() !== 'nenhum') ||
            (fc.name === 'controlarSistemaWindows' &&
              (fc.args?.operacao === 'relatorio_sistema' ||
                fc.args?.operacao === 'fechar_programa' ||
                fc.args?.operacao === 'abrir_ultimo_download' ||
                fc.args?.operacao === 'organizar_downloads' ||
                fc.args?.operacao === 'desligar_pc' ||
                fc.args?.operacao === 'reiniciar_pc' ||
                fc.args?.operacao === 'hibernar_pc' ||
                fc.args?.operacao === 'suspender_pc' ||
                fc.args?.operacao === 'f1_engenheiro_pista'))
        );

        const initialReply =
          data.reply || 'Comando processado com sucesso, chefe.';
        const isStructuredClarification =
          Boolean(data?.awaitingClarification) ||
          Boolean(data?.requiresConfirmation) ||
          data?.voiceDiagnostic?.failureKind === 'AMBIGUOUS_INTENT';
        let hasAlreadySpoken = false;
        if (!needsDeferredSpeech) {
          hasAlreadySpoken = true;
          if (
            viaVoice &&
            (isStructuredClarification ||
              ((hadExplicitWakeWord || wasFollowUpTurn) &&
                /\?\s*$/.test(initialReply)))
          ) {
            expectingQuestionReplyRef.current = true;
          }
          speakWithJarvis(initialReply);
        }

        for (const fc of rawCalls) {
          const args = (fc.args || {}) as Record<string, unknown>;

          switch (fc.name) {
            case 'controlarMidiaPC': {
              const acao = String(args.acao || 'play_pause');
              const mediaRes = await jarvisFetch('/api/jarvis/execute-native', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  operation: acao,
                  param: acao,
                }),
              });
              const mediaData = await mediaRes.json();
              appendLog(
                'BRIDGE',
                mediaData.command || `WINDOWS.MEDIA("${acao}")`,
                `Tecla multimídia acionada no Windows: ${acao}`,
                Math.round(performance.now() - t0)
              );
              executedCalls.push({
                id: `fc-media-${Date.now()}`,
                name: 'controlarMidiaPC',
                args,
                windowsCommand:
                  mediaData.command || `VK_MEDIA_${acao.toUpperCase()}`,
                executionMode: mediaData.nativeExecuted
                  ? 'nativo_pc'
                  : 'simulacao_web',
                status: 'sucesso',
                timestamp: now,
              });
              break;
            }

            case 'buscarOuAbrirYouTube': {
              const termo = String(args.termo || '').trim();
              const acao = String(args.acao || 'reproduzir').toLowerCase();

              if (acao === 'clicar_na_tela') {
                const clickRes = await jarvisFetch('/api/jarvis/vision-click', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    query: termo || cleanCmd,
                    fullCommand: cleanCmd,
                  }),
                });
                const clickData = await clickRes.json();
                appendLog(
                  'BRIDGE',
                  clickData.command || `VISION.CLICK("${termo}")`,
                  `Clique visual no vídeo da tela: ${clickData.videoTitle || termo}`,
                  Math.round(performance.now() - t0)
                );
                executedCalls.push({
                  id: `fc-ytclick-${Date.now()}`,
                  name: 'buscarOuAbrirYouTube',
                  args,
                  windowsCommand:
                    clickData.command || `Win32.MouseClick("${termo}")`,
                  executionMode: clickData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              } else {
                const ytRes = await jarvisFetch('/api/jarvis/youtube-play', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    query: termo,
                    mode: acao === 'pesquisar' ? 'search' : 'play',
                  }),
                });
                const ytData = await ytRes.json();
                appendLog(
                  'BRIDGE',
                  ytData.command || `YOUTUBE.${acao.toUpperCase()}("${termo}")`,
                  `YouTube acionado: ${ytData.videoTitle || termo}`,
                  Math.round(performance.now() - t0)
                );
                executedCalls.push({
                  id: `fc-yt-${Date.now()}`,
                  name: 'buscarOuAbrirYouTube',
                  args,
                  windowsCommand:
                    ytData.command || `start "" msedge "${ytData.url || ''}"`,
                  executionMode: ytData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              }
              break;
            }

            case 'desfazerOuFecharUltimaAcao': {
              const alvo = String(args.alvo || 'nenhum').trim();
              if (alvo && alvo.toLowerCase() !== 'nenhum') {
                const closeRes = await jarvisFetch('/api/jarvis/smart-close', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    query: alvo,
                    sourceCommand: cleanCmd,
                    allowUndoCorrection: true,
                  }),
                });
                const closeData = await closeRes.json();
                if (closeData?.spokenReply) {
                  overrideSpokenReply = closeData.spokenReply;
                }
                if (closeData?.requiresConfirmation && closeData?.confirmToken) {
                  const pa = closeData.pendingAction as
                    | { operation?: string; label?: string; expiresAt?: number }
                    | undefined;
                  const expAt =
                    typeof pa?.expiresAt === 'number' && pa.expiresAt > Date.now()
                      ? pa.expiresAt
                      : Date.now() + 45_000;
                  setPendingConfirmation({
                    confirmToken: String(closeData.confirmToken),
                    operation: String(pa?.operation || 'forcar_fechar_programa'),
                    label: String(
                      pa?.label ||
                        `forçar o encerramento de ${alvo} (atenção: trabalho não guardado pode ser perdido)`
                    ),
                    expiresAt: expAt,
                  });
                  if (viaVoice) {
                    expectingQuestionReplyRef.current = true;
                  }
                }
                appendLog(
                  'BRIDGE',
                  closeData.command || `WIN32.UNDO_CLOSE("${alvo}")`,
                  closeData?.requiresConfirmation
                    ? `Aguardando confirmação de fecho forçado: ${alvo}`
                    : `Ação desfeita / janela encerrada: ${closeData.closedName || alvo}`,
                  Math.round(performance.now() - t0)
                );
                executedCalls.push({
                  id: `fc-undo-${Date.now()}`,
                  name: 'desfazerOuFecharUltimaAcao',
                  args,
                  windowsCommand:
                    closeData.command || `CloseWindow("${alvo}")`,
                  executionMode: closeData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              } else {
                executedCalls.push({
                  id: `fc-undo-${Date.now()}`,
                  name: 'desfazerOuFecharUltimaAcao',
                  args,
                  windowsCommand: 'CONTEXT.ACKNOWLEDGE_CORRECTION()',
                  executionMode: 'hud_interno',
                  status: 'sucesso',
                  timestamp: now,
                });
              }
              break;
            }

            case 'analisarTelaWindows': {
              const pergunta = String(args.pergunta || cleanCmd);
              const visRes = await jarvisFetch('/api/jarvis/vision-native', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: pergunta }),
              });
              const visData = await visRes.json();
              if (visData && visData.ok && visData.nativeCaptured) {
                const visionPanel: HolographicPanelData = {
                  id: `holo-vis-${Date.now()}`,
                  modulo: 'visao',
                  titulo: 'VISÃO EM TEMPO REAL // MONITOR DO CHEFE',
                  conteudo: visData.detailedMarkdown,
                  timestamp: now.slice(0, 5),
                };
                setActivePanel(visionPanel);
                setPanelHistory((prev) => [visionPanel, ...prev.slice(0, 7)]);
                if (!hudVisibleRef.current) {
                  setOnDemandWing('right');
                }
                overrideSpokenReply = visData.spokenSummary || '';
                executedCalls.push({
                  id: `fc-vis-${Date.now()}`,
                  name: 'analisarTelaWindows',
                  args,
                  windowsCommand: 'VISION.NATIVE_WINDOWS_CAPTURE()',
                  executionMode: 'nativo_pc',
                  status: 'sucesso',
                  timestamp: now,
                });
              } else if (visData?.error) {
                overrideSpokenReply = String(visData.error);
              }
              break;
            }

            case 'processarAreaDeTransferencia': {
              const acao = String(args.acao || 'transformar');
              const instrucao = String(args.instrucao || cleanCmd);
              const clipRes = await jarvisFetch('/api/jarvis/clipboard', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ acao, instrucao }),
              });
              const clipData = await clipRes.json();
              if (clipData && clipData.ok) {
                const clipPanel: HolographicPanelData = {
                  id: `holo-clip-${Date.now()}`,
                  modulo: 'ia_texto',
                  titulo: `CLIPBOARD INTELIGENTE // ${acao.toUpperCase()}`,
                  conteudo:
                    clipData.detailedMarkdown ||
                    'Texto processado e copiado para a Área de Transferência.',
                  timestamp: now.slice(0, 5),
                };
                setActivePanel(clipPanel);
                setPanelHistory((prev) => [clipPanel, ...prev.slice(0, 7)]);
                if (!hudVisibleRef.current) {
                  setOnDemandWing('right');
                }
                overrideSpokenReply = clipData.spokenSummary || '';
                executedCalls.push({
                  id: `fc-clip-${Date.now()}`,
                  name: 'processarAreaDeTransferencia',
                  args,
                  windowsCommand:
                    clipData.command || `CLIPBOARD.${acao.toUpperCase()}()`,
                  executionMode: clipData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              }
              break;
            }

            case 'controlarInterfaceHUD': {
              const acao = String(args.acao || 'mostrar_hud');
              if (acao === 'mostrar_hud') {
                setHudVisible(true);
                setOnDemandWing('none');
              } else if (acao === 'ocultar_hud') {
                setHudVisible(false);
                setOnDemandWing('none');
              } else if (acao === 'fechar_painel') {
                setOnDemandWing('none');
              } else if (acao === 'abrir_painel_rotinas') {
                if (!hudVisibleRef.current) setOnDemandWing('left');
              } else if (acao === 'abrir_painel_resultado') {
                if (!hudVisibleRef.current) setOnDemandWing('right');
              }
              executedCalls.push({
                id: `fc-hud-${Date.now()}`,
                name: 'controlarInterfaceHUD',
                args,
                windowsCommand: `HUD.CONTROL("${acao}")`,
                executionMode: 'hud_interno',
                status: 'sucesso',
                timestamp: now,
              });
              break;
            }

            case 'executarComandoPC': {
              const alvo = String(args.alvo || 'Aplicativo');
              const tipoRaw = String(args.tipo || 'app').toLowerCase();
              const tipo: 'game' | 'app' | 'folder' =
                tipoRaw === 'game' || tipoRaw === 'folder' ? tipoRaw : 'app';
              const caminho = String(args.caminho || alvo);
              const rec = await executeOnWindows(alvo, tipo, caminho);
              executedCalls.push(rec);
              break;
            }

            case 'executarRotinaPC': {
              const nomeRotina = String(args.nomeRotina || '');
              const matched =
                routines.find(
                  (r) =>
                    r.name.toLowerCase().includes(nomeRotina.toLowerCase()) ||
                    nomeRotina.toLowerCase().includes(r.name.toLowerCase())
                ) || routines[0];

              if (matched && Array.isArray(matched.itemIds)) {
                for (const itemId of matched.itemIds) {
                  const found = items.find((i) => i.id === itemId);
                  if (found) {
                    const rec = await executeOnWindows(
                      found.name,
                      found.category,
                      found.targetPath
                    );
                    executedCalls.push(rec);
                  }
                }
              }
              break;
            }

            case 'controlarSistemaWindows': {
              const operacao = String(args.operacao || 'aumentar_volume');
              const parametro = String(args.parametro || '');
              const conteudoArquivo = String(args.conteudoArquivo || '');

              if (operacao === 'fechar_programa') {
                const closeRes = await jarvisFetch('/api/jarvis/smart-close', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    query: parametro || 'programa',
                    sourceCommand: cleanCmd,
                  }),
                });
                const closeData = await closeRes.json();
                if (closeData?.spokenReply) {
                  overrideSpokenReply = closeData.spokenReply;
                }
                if (closeData?.requiresConfirmation && closeData?.confirmToken) {
                  const pa = closeData.pendingAction as
                    | { operation?: string; label?: string; expiresAt?: number }
                    | undefined;
                  const expAt =
                    typeof pa?.expiresAt === 'number' && pa.expiresAt > Date.now()
                      ? pa.expiresAt
                      : Date.now() + 45_000;
                  setPendingConfirmation({
                    confirmToken: String(closeData.confirmToken),
                    operation: String(pa?.operation || 'forcar_fechar_programa'),
                    label: String(
                      pa?.label ||
                        `forçar o encerramento de ${parametro || 'a aplicação'} (atenção: trabalho não guardado pode ser perdido)`
                    ),
                    expiresAt: expAt,
                  });
                  if (viaVoice) {
                    expectingQuestionReplyRef.current = true;
                  }
                  appendLog(
                    'BRIDGE',
                    `SECURITY.PENDING_CONFIRM("forcar_fechar_programa")`,
                    'Aguardando confirmação explícita do utilizador para fecho forçado (2 passos).',
                    Math.round(performance.now() - t0)
                  );
                }
                executedCalls.push({
                  id: `fc-close-${Date.now()}`,
                  name: 'controlarSistemaWindows',
                  args,
                  windowsCommand:
                    closeData.command || `SMART_CLOSE("${parametro}")`,
                  executionMode: closeData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              } else {
                const sysRes = await jarvisFetch('/api/jarvis/execute-native', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    operation: operacao,
                    param: parametro,
                    fileContent: conteudoArquivo,
                  }),
                });
                const sysData = await sysRes.json();
                if (sysData?.requiresConfirmation && sysData?.confirmToken) {
                  const pa = sysData.pendingAction as
                    | { operation?: string; label?: string; expiresAt?: number }
                    | undefined;
                  const ttlSec = Number(sysData.expiresInSec || 45);
                  const expAt =
                    typeof pa?.expiresAt === 'number' && pa.expiresAt > Date.now()
                      ? pa.expiresAt
                      : Date.now() + ttlSec * 1000;
                  setPendingConfirmation({
                    confirmToken: String(sysData.confirmToken),
                    operation: String(pa?.operation || sysData.operation || operacao),
                    label: String(
                      pa?.label ||
                        sysData.operationLabel ||
                        operacao.replace(/_/g, ' ')
                    ),
                    expiresAt: expAt,
                  });
                  if (viaVoice) {
                    expectingQuestionReplyRef.current = true;
                  }
                  appendLog(
                    'BRIDGE',
                    `SECURITY.PENDING_CONFIRM("${operacao}")`,
                    'Aguardando confirmação explícita do utilizador (2 passos).',
                    Math.round(performance.now() - t0)
                  );
                }
                if (sysData?.panelMarkdown) {
                  const diagPanel: HolographicPanelData = {
                    id: `holo-diag-${Date.now()}`,
                    modulo: 'diagnostico',
                    titulo: 'TELEMETRIA WINDOWS // RELATÓRIO DE SISTEMA',
                    conteudo: sysData.panelMarkdown,
                    timestamp: now.slice(0, 5),
                  };
                  setActivePanel(diagPanel);
                  setPanelHistory((prev) => [diagPanel, ...prev.slice(0, 7)]);
                  if (!hudVisibleRef.current) {
                    setOnDemandWing('right');
                  }
                }
                if (sysData?.spokenReply) {
                  overrideSpokenReply = sysData.spokenReply;
                }
                executedCalls.push({
                  id: `fc-sys-${Date.now()}`,
                  name: 'controlarSistemaWindows',
                  args,
                  windowsCommand:
                    sysData.command || `WINDOWS.${operacao}(${parametro})`,
                  executionMode: sysData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              }
              break;
            }

            case 'salvarMemoriaEvolutiva': {
              const catRaw = String(
                args.categoria || 'preferencia'
              ) as EvolutionaryMemoryItem['categoria'];
              const fato = String(args.fatoOuRegra || '').trim();
              if (fato) {
                const newMem: EvolutionaryMemoryItem = {
                  id: `mem-${Date.now()}`,
                  categoria: catRaw,
                  fatoOuRegra: fato,
                  learnedAt: now.slice(0, 5),
                };
                const normNew = fato
                  .toLowerCase()
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '');
                const isNewChefeRule = /\bchefe\b/.test(normNew);

                setMemories((prev) => {
                  const filtered = prev.filter((m) => {
                    const r = String(m?.fatoOuRegra || '').trim();
                    if (!r) return false;
                    const nr = r
                      .toLowerCase()
                      .normalize('NFD')
                      .replace(/[\u0300-\u036f]/g, '');
                    if (nr === normNew) return false;
                    if (isNewChefeRule && /\bchefe\b/.test(nr)) return false;
                    return true;
                  });
                  const next = [newMem, ...filtered];
                  memoriesRef.current = next;
                  try {
                    localStorage.setItem(
                      STORAGE_KEY_MEMORIES,
                      JSON.stringify(next)
                    );
                  } catch {
                    // ignore
                  }
                  return next;
                });
                appendLog(
                  'MEMORY',
                  `MEMORY.LEARN("${catRaw}")`,
                  `Nova diretriz aprendida: ${fato}`,
                  6
                );
                executedCalls.push({
                  id: `fc-mem-${Date.now()}`,
                  name: 'salvarMemoriaEvolutiva',
                  args,
                  windowsCommand: `MEMORY.COMMIT("${fato}")`,
                  executionMode: 'hud_interno',
                  status: 'sucesso',
                  timestamp: now,
                });
              }
              break;
            }

            case 'abrirPainelHolografico': {
              const novoPainel: HolographicPanelData = {
                id: `holo-${Date.now()}`,
                modulo: String(args.modulo || 'nota'),
                titulo: String(
                  args.titulo || 'PROJEÇÃO HOLOGRÁFICA J.A.R.V.I.S.'
                ).toUpperCase(),
                conteudo: String(args.conteudo || ''),
                linguagem: String(args.linguagem || 'markdown'),
                timestamp: now.slice(0, 5),
                sources: data.searchSources || [],
              };
              setActivePanel(novoPainel);
              setPanelHistory((prev) => [novoPainel, ...prev.slice(0, 7)]);
              if (!hudVisibleRef.current) {
                setOnDemandWing('right');
              }
              executedCalls.push({
                id: `fc-holo-${Date.now()}`,
                name: 'abrirPainelHolografico',
                args,
                windowsCommand: `HUD.PROJECT_PANEL(modulo="${novoPainel.modulo}")`,
                executionMode: 'hud_interno',
                status: 'sucesso',
                timestamp: now,
              });
              break;
            }

            case 'gerenciarTarefasETimers': {
              const acao = String(args.acao || '')
                .trim()
                .toLowerCase();
              const descricao = String(args.descricao || 'Aviso Agendado');
              const tempoSegundos = Number(args.tempoSegundos || 0);
              const horarioAlvoRaw = String(args.horarioAlvo || '').trim();
              const alvoId = String(args.alvoId || '').trim();
              const serverAlreadySyncedTimers = Boolean(
                data?.stateSync && Array.isArray(data.stateSync.timers)
              );

              if (
                acao === 'eliminar_alarme' ||
                acao === 'remover_alarme' ||
                acao === 'apagar_alarme' ||
                acao === 'cancelar_alarme' ||
                acao === 'cancelar_timer' ||
                acao === 'eliminar_timer' ||
                acao === 'remover_timer' ||
                acao === 'apagar_timer'
              ) {
                if (!serverAlreadySyncedTimers && alvoId) {
                  setTimers((prev) => {
                    const next = prev.filter((tm) => tm.id !== alvoId);
                    timersRef.current = next;
                    return next;
                  });
                }
              } else if (acao === 'agendar_horario') {
                if (
                  !serverAlreadySyncedTimers &&
                  (!alvoId || !timersRef.current.some((tm) => tm.id === alvoId))
                ) {
                  const timeMatch =
                    horarioAlvoRaw.match(/(\d{1,2})(?:[:h](\d{2}))?/) ||
                    cleanCmd.match(/\b(\d{1,2})\s*(?:horas?|h|:)\s*(\d{2})?\b/i);
                  const targetHour = Math.min(
                    23,
                    Math.max(0, parseInt(timeMatch?.[1] || '17', 10))
                  );
                  const targetMin = Math.min(
                    59,
                    Math.max(0, parseInt(timeMatch?.[2] || '0', 10))
                  );
                  const nowDate = new Date();
                  const targetDate = new Date(
                    nowDate.getFullYear(),
                    nowDate.getMonth(),
                    nowDate.getDate(),
                    targetHour,
                    targetMin,
                    0,
                    0
                  );
                  if (targetDate.getTime() <= nowDate.getTime()) {
                    targetDate.setDate(targetDate.getDate() + 1);
                  }
                  const secsUntilTarget = Math.max(
                    5,
                    Math.round((targetDate.getTime() - nowDate.getTime()) / 1000)
                  );
                  const hhmmStr = `${String(targetHour).padStart(2, '0')}:${String(targetMin).padStart(2, '0')}`;

                  setTimers((prev) => {
                    const next = [
                      {
                        id: alvoId || `tm-clock-${Date.now()}`,
                        label: `${hhmmStr} — ${descricao.toUpperCase()}`,
                        totalSeconds: secsUntilTarget,
                        remainingSeconds: secsUntilTarget,
                        running: true,
                        completed: false,
                        targetTimeHHMM: hhmmStr,
                        targetTimestampMs: targetDate.getTime(),
                      },
                      ...prev,
                    ];
                    timersRef.current = next;
                    return next;
                  });
                }
              } else if (acao === 'criar_timer') {
                if (
                  !serverAlreadySyncedTimers &&
                  (!alvoId || !timersRef.current.some((tm) => tm.id === alvoId))
                ) {
                  const secs = tempoSegundos > 0 ? tempoSegundos : 120;
                  setTimers((prev) => {
                    const next = [
                      {
                        id: alvoId || `tm-${Date.now()}`,
                        label: descricao.toUpperCase(),
                        totalSeconds: secs,
                        remainingSeconds: secs,
                        running: true,
                        completed: false,
                        targetTimestampMs: Date.now() + secs * 1000,
                      },
                      ...prev,
                    ];
                    timersRef.current = next;
                    return next;
                  });
                }
              } else if (
                acao === 'concluir_tarefa' ||
                acao === 'eliminar_tarefa' ||
                acao === 'adicionar_tarefa'
              ) {
                // Resposta baseada no resultado REAL da alteração local, não no texto antecipado do Gemini.
                // Mantém intocados a persistência existente, alarmes, temporizadores e confirmações M01.
                const taskResult = applyTaskVoiceAction(
                  tasksRef.current,
                  acao as TaskVoiceAction,
                  descricao,
                  (title): HudTask => ({
                    id: `tk-${Date.now()}`,
                    title,
                    done: false,
                    createdAt: now.slice(0, 5),
                  }),
                  speechLangRef.current
                );
                taskResultReply = taskResult.reply;
                if (taskResult.outcome === 'success') {
                  tasksRef.current = taskResult.tasks;
                  setTasks(taskResult.tasks);
                }
                if (taskResult.outcome === 'success') {
                  executedCalls.push({
                    id: `fc-task-${Date.now()}`,
                    name: 'gerenciarTarefasETimers',
                    args,
                    windowsCommand: `HUD.TIMER_TASK(${acao}, "${descricao}")`,
                    executionMode: 'hud_interno',
                    status: 'sucesso',
                    timestamp: now,
                  });
                } else {
                  appendLog('WARN', 'HUD.TASK_NOT_APPLIED()', taskResult.reply, 0);
                }
                break;
              }

              executedCalls.push({
                id: `fc-task-${Date.now()}`,
                name: 'gerenciarTarefasETimers',
                args,
                windowsCommand: `HUD.TIMER_TASK(${acao || 'noop'}, "${descricao}")`,
                executionMode: 'hud_interno',
                status: 'sucesso',
                timestamp: now,
              });
              break;
            }

            case 'controlarOverlayF1': {
              const acao = String(args.acao || 'configurar');
              if (typeof args.f1HudPinned === 'boolean') {
                setF1HudPinned(args.f1HudPinned);
                if (args.f1HudPinned) {
                  setHudVisible(true);
                }
              } else if (args.enabled === true) {
                setF1HudPinned(true);
              }
              setF1OverlaySyncTick((t) => t + 1);
              appendLog(
                'INFO',
                `HUD.F1_OVERLAY("${acao.toUpperCase()}")`,
                `STARK F1 OVERLAY V1 atualizada (${acao}${args.mode ? ` · MODO ${String(args.mode)}` : ''}).`,
                1
              );
              executedCalls.push({
                id: `fc-f1ov-${Date.now()}`,
                name: 'controlarOverlayF1',
                args,
                windowsCommand: `HUD.F1_OVERLAY(${acao})`,
                executionMode: 'hud_interno',
                status: 'sucesso',
                timestamp: now,
              });
              break;
            }

            default:
              break;
          }
        }

        const reply =
          overrideSpokenReply ||
          (rawCalls.length === 1 && taskResultReply ? taskResultReply : '') ||
          data.reply ||
          'Entendido, chefe.';

        if (
          Array.isArray(data.searchSources) &&
          data.searchSources.length > 0
        ) {
          lastSearchGroundingsRef.current = {
            query: cleanCmd,
            reply,
            sources: data.searchSources,
            timestamp: now.slice(0, 5),
          };
          const normCmdForSearchPanel = stripLeadingWakeWord(cleanCmd);
          const explicitPanelRequestedInSearch =
            !/\b(?:(?:nao|nunca|sem)\s+(?:abras?|abrir|mostres?|mostrar|projetes?|projetar|exibas?|exibir|uses?|usar)\s+(?:o\s+|no\s+)?painel|sem\s+(?:o\s+)?painel(?:\s+holografico)?)\b/i.test(
              normCmdForSearchPanel
            ) &&
            /\b(?:painel(?:\s+holografico|\s+de\s+calculo|\s+de\s+pesquisa|\s+lateral)?|holografic[oa]|projet(?:a|e|ar)\s+(?:no\s+painel|na\s+tela|no\s+hud)|mostr(?:a|e|ar)\s+.*\bno\s+painel|exib(?:e|a|ir)\s+.*\bno\s+painel|abr(?:e|a|ir)\s+(?:o\s+)?painel)\b/i.test(
              normCmdForSearchPanel
            );
          if (
            explicitPanelRequestedInSearch &&
            !rawCalls.some(
              (c: { name: string }) => c.name === 'abrirPainelHolografico'
            )
          ) {
            const searchPanel: HolographicPanelData = {
              id: `holo-search-${Date.now()}`,
              modulo: 'pesquisa',
              titulo: 'PESQUISA GOOGLE EM TEMPO REAL // J.A.R.V.I.S.',
              conteudo: reply,
              timestamp: now.slice(0, 5),
              sources: data.searchSources,
            };
            setActivePanel(searchPanel);
            setPanelHistory((prev) => [searchPanel, ...prev.slice(0, 7)]);
            if (!hudVisibleRef.current) {
              setOnDemandWing('right');
            }
          }
        } else {
          // V6-A2 (V6A-DEF-07): Limpa fontes antigas quando ocorre uma nova consulta sem fontes
          // para nunca apresentar fontes de uma pesquisa antiga como pertencendo a uma nova pesquisa.
          lastSearchGroundingsRef.current = null;
        }

        appendLog(
          'INFO',
          `GEMINI.SYNAPSE(${executedCalls.length} tools)`,
          `Processado em ${Math.round(performance.now() - t0)}ms.`,
          Math.round(performance.now() - t0)
        );

        setMessages((prev) => [
          {
            id: `j-${Date.now()}`,
            sender: 'jarvis',
            text: reply,
            timestamp: new Date().toTimeString().slice(0, 8),
            functionCalls: executedCalls,
          },
          ...prev,
        ]);

        if (!hasAlreadySpoken) {
          if (
            viaVoice &&
            (isStructuredClarification ||
              ((hadExplicitWakeWord || wasFollowUpTurn) &&
                /\?\s*$/.test(reply)))
          ) {
            expectingQuestionReplyRef.current = true;
          }
          speakWithJarvis(reply);
        }
      } catch (err: unknown) {
        if (myCommandGen !== commandRequestGenerationIdRef.current) {
          const staleErrMsg =
            err instanceof Error && err.message ? err.message : String(err || '');
          if (
            staleErrMsg &&
            !/signal is aborted|aborted without reason|AbortError/i.test(
              staleErrMsg
            )
          ) {
            appendLog(
              'WARN',
              'COMMAND.STALE_ERROR_IGNORED',
              `Erro de pedido anterior ignorado sem interromper o comando ativo (Gen #${myCommandGen}): ${staleErrMsg}`,
              Math.round(performance.now() - t0)
            );
          }
          return;
        }
        const rawErrMsg =
          err instanceof Error && err.message ? err.message : String(err || '');
        const isAbortOrTimeout =
          /signal is aborted|aborted without reason|AbortError|TIMEOUT_LIMITE/i.test(
            rawErrMsg
          );
        const avoidChefeClient = memoriesRef.current.some((m) =>
          /n[aã]o\s+(?:me\s+)?cham(?:e|ar|es)\s+(?:mais\s+)?(?:de\s+)?chefe|sem\s+(?:me\s+)?chamar\s+(?:de\s+)?chefe|pare\s+de\s+(?:me\s+)?chamar\s+(?:de\s+)?chefe/i.test(
            String(m.fatoOuRegra || '')
          )
        );
        const prefixTitle = avoidChefeClient ? '' : 'Chefe, ';
        const realDiagnostic = isAbortOrTimeout
          ? `${prefixTitle ? prefixTitle + 'o' : 'O'} processamento demorou mais que o esperado. Pode repetir o comando?`
          : rawErrMsg ||
            `${prefixTitle ? prefixTitle + 'houve' : 'Houve'} uma falha na conexão com o núcleo de IA.`;

        appendLog(
          'WARN',
          'GEMINI.CONNECTION_ERROR()',
          realDiagnostic,
          Math.round(performance.now() - t0)
        );

        setMessages((prev) => [
          {
            id: `j-err-${Date.now()}`,
            sender: 'jarvis',
            text: realDiagnostic,
            timestamp: new Date().toTimeString().slice(0, 8),
            functionCalls: [],
          },
          ...prev,
        ]);

        speakWithJarvis(realDiagnostic);
      } finally {
        if (myCommandGen === commandRequestGenerationIdRef.current) {
          isProcessingCommandRef.current = false;
        }
        if (queuedVoiceCommandRef.current) {
          const nextCmd = queuedVoiceCommandRef.current;
          queuedVoiceCommandRef.current = null;
          window.setTimeout(() => {
            processUserCommandRef.current?.(nextCmd.text, nextCmd.viaVoice);
          }, 80);
        }
      }
    },
    [
      routines,
      isWakeWordOrFollowUpActive,
      tryLocalHudVisibilityOnly,
      resolvePendingConfirmation,
      executeOnWindows,
      appendLog,
      speakWithJarvis,
      triggerSubtitleBriefly,
      cancelPendingStartupGreeting,
    ]
  );
  processUserCommandRef.current = processUserCommand;

  // Visão Computacional ("ANALISAR TELA")
  const analyzeImageBase64 = async (dataUrl: string) => {
    setVoiceState('processing');
    triggerSubtitleBriefly(8000);
    const now = new Date().toTimeString().slice(0, 8);
    appendLog(
      'TOOL',
      'VISION.SCAN_SCREEN()',
      'Enviando captura de tela para análise visual do J.A.R.V.I.S...'
    );

    try {
      const res = await jarvisFetch('/api/jarvis/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: dataUrl }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Falha na visão computacional');
      }

      const visionPanel: HolographicPanelData = {
        id: `holo-vis-${Date.now()}`,
        modulo: 'visao',
        titulo: 'ANÁLISE VISUAL DA TELA // STARK VISION',
        conteudo: data.detailedMarkdown,
        timestamp: now.slice(0, 5),
      };
      setActivePanel(visionPanel);
      setPanelHistory((prev) => [visionPanel, ...prev.slice(0, 7)]);
      if (!hudVisibleRef.current) {
        setOnDemandWing('right');
      }

      setMessages((prev) => [
        {
          id: `vis-${Date.now()}`,
          sender: 'jarvis',
          text: data.spokenSummary,
          timestamp: now,
        },
        ...prev,
      ]);
      speakWithJarvis(data.spokenSummary);
    } catch {
      setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
    }
  };

  const handleCaptureScreenVision = async () => {
    setVoiceState('processing');
    triggerSubtitleBriefly(8000);
    const now = new Date().toTimeString().slice(0, 8);

    // 1º: No Windows, captura a tela silenciosamente em ~200ms sem abrir popup de permissão do navegador!
    try {
      const nativeRes = await jarvisFetch('/api/jarvis/vision-native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const nativeData = await nativeRes.json();
      if (nativeData && nativeData.ok && nativeData.nativeCaptured) {
        appendLog(
          'TOOL',
          'VISION.NATIVE_WINDOWS_CAPTURE()',
          'Tela capturada diretamente pelo Windows sem popup.'
        );
        const visionPanel: HolographicPanelData = {
          id: `holo-vis-${Date.now()}`,
          modulo: 'visao',
          titulo: 'ANÁLISE VISUAL DA TELA // STARK VISION',
          conteudo: nativeData.detailedMarkdown,
          timestamp: now.slice(0, 5),
        };
        setActivePanel(visionPanel);
        setPanelHistory((prev) => [visionPanel, ...prev.slice(0, 7)]);
        if (!hudVisibleRef.current) {
          setOnDemandWing('right');
        }
        setMessages((prev) => [
          {
            id: `vis-${Date.now()}`,
            sender: 'jarvis',
            text: nativeData.spokenSummary,
            timestamp: now,
          },
          ...prev,
        ]);
        speakWithJarvis(nativeData.spokenSummary);
        return;
      }
    } catch {
      // Fallback para getDisplayMedia se estiver no preview web (Linux)
    }

    if (navigator.mediaDevices?.getDisplayMedia) {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
        });
        const video = document.createElement('video');
        video.srcObject = stream;
        await video.play();

        const canvas = document.createElement('canvas');
        canvas.width = Math.min(1280, video.videoWidth || 1280);
        canvas.height = Math.min(720, video.videoHeight || 720);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        }
        stream.getTracks().forEach((t) => t.stop());
        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
        await analyzeImageBase64(dataUrl);
        return;
      } catch {
        screenUploadInputRef.current?.click();
        return;
      }
    }
    screenUploadInputRef.current?.click();
  };

  const handleFileUploadVision = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        analyzeImageBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  // Sincroniza Push-to-Talk Global no Windows (funciona mesmo noutras janelas / jogos em ecrã inteiro, com teclado ou rato!)
  useEffect(() => {
    if (!pushToTalkMode) {
      setGlobalPttStatus((prev) => ({ ...prev, running: false }));
      jarvisFetch('/api/jarvis/ptt/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false, code: pttKeyCode }),
      }).catch(() => {});
      return;
    }

    if (typeof EventSource === 'undefined') return;
    let cancelled = false;
    let es: EventSource | null = null;

    const connectGlobalPtt = async () => {
      try {
        await ensureJarvisSession(false);
        if (cancelled) return;
        await jarvisFetch('/api/jarvis/ptt/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, code: pttKeyCode }),
        }).catch(() => {});
        if (cancelled) return;

        es = new EventSource('/api/jarvis/ptt/events');
        es.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data) as {
              type?: string;
              supported?: boolean;
              running?: boolean;
              state?: 'down' | 'up';
            };
            if (msg.type === 'status') {
              setGlobalPttStatus({
                supported: Boolean(msg.supported),
                running: Boolean(msg.running),
              });
            } else if (msg.type === 'ptt') {
              if (msg.state === 'down') {
                // Se o utilizador estiver na janela do Jarvis a escrever num input ou a configurar o menu, não interrompe
                if (typeof document !== 'undefined' && document.hasFocus()) {
                  if (
                    isVoiceModalOpenRef.current ||
                    isBridgeModalOpenRef.current
                  ) {
                    return;
                  }
                  const activeEl = document.activeElement as HTMLElement | null;
                  const isTypingInsideJarvis =
                    activeEl &&
                    (activeEl.tagName === 'INPUT' ||
                      activeEl.tagName === 'TEXTAREA' ||
                      activeEl.tagName === 'SELECT' ||
                      activeEl.isContentEditable);
                  if (isTypingInsideJarvis) return;
                }
                startPttHold();
              } else if (msg.state === 'up') {
                stopPttHoldAndCommit();
              }
            }
          } catch {
            // ignore malformed SSE packet
          }
        };

        es.onerror = () => {
          setGlobalPttStatus((prev) => ({ ...prev, running: false }));
        };
      } catch {
        setGlobalPttStatus((prev) => ({ ...prev, running: false }));
      }
    };

    void connectGlobalPtt();

    return () => {
      cancelled = true;
      if (es) {
        es.close();
      }
    };
  }, [pushToTalkMode, pttKeyCode, startPttHold, stopPttHoldAndCommit]);

  // Atalhos globais de teclado + Push-to-Talk (Teclado + Botões do Rato: segurar liga o micro, mal solta para na hora!)
  useEffect(() => {
    isBridgeModalOpenRef.current = isBridgeModalOpen;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingInInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isTypingInInput) {
        if (e.key === 'Escape') {
          target.blur();
        }
        return;
      }

      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        handleToggleCoreListening();
        return;
      }

      if (e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setHudVisible((prev) => !prev);
        setOnDemandWing('none');
        return;
      }

      if (e.key === 'Escape') {
        if (isPttKeyPressedRef.current) {
          stopPttHoldAndCommit();
        } else if (isVoiceModalOpen) {
          setIsVoiceModalOpen(false);
        } else if (onDemandWing !== 'none') {
          setOnDemandWing('none');
        } else if (hudVisible) {
          setHudVisible(false);
        }
        return;
      }

      // Push-to-Talk (Premir para Falar): ativa ao segurar a tecla configurada (predefinida: Espaço)
      if (
        pushToTalkMode &&
        !isVoiceModalOpen &&
        !isBridgeModalOpen &&
        e.code === pttKeyCode
      ) {
        // Impede que segurar Espaço clique em botões focados ou faça scroll
        e.preventDefault();
        if (!e.repeat) {
          startPttHold();
        }
        return;
      }

      if (!pushToTalkMode && e.ctrlKey && e.code === 'Space') {
        e.preventDefault();
        handleToggleCoreListening();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        pushToTalkMode &&
        e.code === pttKeyCode &&
        isPttKeyPressedRef.current
      ) {
        e.preventDefault();
        stopPttHoldAndCommit();
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (!pushToTalkMode || isVoiceModalOpen || isBridgeModalOpen) return;
      const mouseCode = mouseButtonToPttCode(e.button);
      if (mouseCode && mouseCode === pttKeyCode) {
        e.preventDefault();
        startPttHold();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (!pushToTalkMode) return;
      const mouseCode = mouseButtonToPttCode(e.button);
      if (mouseCode && mouseCode === pttKeyCode && isPttKeyPressedRef.current) {
        e.preventDefault();
        stopPttHoldAndCommit();
      }
    };

    const onAuxClick = (e: MouseEvent) => {
      if (!pushToTalkMode || isVoiceModalOpen || isBridgeModalOpen) return;
      const mouseCode = mouseButtonToPttCode(e.button);
      if (mouseCode && mouseCode === pttKeyCode) {
        e.preventDefault();
      }
    };

    const onWindowBlur = () => {
      // Só força paragem ao sair da janela se o Push-to-Talk Global do Windows NÃO estiver ativo
      // (quando está ativo no Windows, o próprio servidor entrega o evento UP real mesmo fora da janela)
      if (isPttKeyPressedRef.current && !globalPttRunningRef.current) {
        stopPttHoldAndCommit();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('auxclick', onAuxClick);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    handleToggleCoreListening,
    onDemandWing,
    hudVisible,
    isVoiceModalOpen,
    isBridgeModalOpen,
    pushToTalkMode,
    pttKeyCode,
    startPttHold,
    stopPttHoldAndCommit,
  ]);

  const handleQuickItem = async (item: QuickLaunchItem) => {
    setVoiceState('critical');
    const rec = await executeOnWindows(
      item.name,
      item.category,
      item.targetPath
    );
    const spoken =
      item.category === 'folder'
        ? `Diretório ${item.name} aberto no Windows Explorer, chefe.`
        : `Iniciando ${item.name} imediatamente, chefe.`;
    setMessages((prev) => [
      {
        id: `ql-${Date.now()}`,
        sender: 'jarvis',
        text: spoken,
        timestamp: new Date().toTimeString().slice(0, 8),
        functionCalls: [rec],
      },
      ...prev,
    ]);
    speakWithJarvis(spoken);
  };

  const handleQuickRoutine = async (routine: PcRoutine) => {
    setVoiceState('critical');
    const recs: FunctionCallRecord[] = [];
    for (const id of routine.itemIds) {
      const target = items.find((i) => i.id === id);
      if (target) {
        const r = await executeOnWindows(
          target.name,
          target.category,
          target.targetPath
        );
        recs.push(r);
      }
    }
    const spoken = `Protocolo "${routine.name}" executado. ${recs.length} recursos acionados no Windows, chefe.`;
    setMessages((prev) => [
      {
        id: `rt-${Date.now()}`,
        sender: 'jarvis',
        text: spoken,
        timestamp: new Date().toTimeString().slice(0, 8),
        functionCalls: recs,
      },
      ...prev,
    ]);
    speakWithJarvis(spoken);
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!commandInput.trim() || voiceState === 'processing') return;
    processUserCommand(commandInput.trim(), false);
    setCommandInput('');
  };

  const isWindowsReady = telemetry.isNativeWindows;
  const isElevenLabsConfigured =
    elevenLabsConfig.enabled && Boolean(elevenLabsConfig.apiKey.trim());
  const showActiveSubtitle =
    Boolean(liveTranscript) ||
    voiceState === 'speaking' ||
    voiceState === 'processing' ||
    subtitleVisible;

  return (
    <div
      data-hud-theme={hudTheme}
      className={`relative w-screen h-screen overflow-hidden flex flex-col justify-between select-none transition-colors duration-500 ${
        hudVisible ? 'stark-grid-bg p-3 sm:p-4' : 'stark-stealth-bg p-4'
      } ${ecoMode ? 'eco-flat' : ''}`}
    >
      <input
        ref={screenUploadInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileUploadVision}
      />

      {hudVisible && (
        <div className="pointer-events-none fixed inset-2 border border-[#00f3ff]/15 rounded-2xl transition-opacity duration-500" />
      )}

      {/* =================================================================== */}
      {/* 1. MODO PURO J.A.R.V.I.S. (FURTIVO: hudVisible === false)           */}
      {/* Esfera Holográfica 3D + Retículas Stark + Legenda Translúcida       */}
      {/* =================================================================== */}
      {!hudVisible && (
        <div className="relative w-full h-full flex flex-col items-center justify-center">
          <div
            data-jarvis-mic-trigger="true"
            className="relative flex flex-col items-center justify-center"
          >
            <StarkAudioReactorCanvas
              voiceState={voiceState}
              analyserRef={analyserRef}
              micActive={micStreamActive}
              realTtsAudioActive={realTtsAudioActive}
              ecoMode={ecoMode}
              stealthMode={true}
              hudTheme={hudTheme}
              onVolumeChange={handleVolumeLevelUpdate}
              onClickCore={handleToggleCoreListening}
            />

            {/* Legenda Holográfica Translúcida */}
            <div
              className={`mt-3 max-w-2xl px-6 py-3 rounded-2xl border border-[#00f3ff]/20 bg-[#030b17]/75 text-center transition-all duration-500 ${
                (showActiveSubtitle && (liveTranscript || lastSpokenText)) ||
                filteredPreviewText ||
                isPttKeyPressed
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-2 pointer-events-none'
              }`}
            >
              <p className="font-sans text-sm sm:text-base text-cyan-50/95 tracking-wide leading-relaxed drop-shadow-[0_0_12px_rgba(0,243,255,0.35)]">
                {liveTranscript ? (
                  <span className="text-[#ff9900] font-semibold">
                    &ldquo;{liveTranscript}...&rdquo;
                  </span>
                ) : isPttKeyPressed ? (
                  <span className="text-xs sm:text-sm font-mono text-[#00f3ff] animate-pulse">
                    A OUVIR — SOLTE [{pttKeyLabel}] PARA ENVIAR...
                  </span>
                ) : filteredPreviewText ? (
                  <span className="text-xs font-mono text-cyan-300/70">
                    Ignorado (diga &ldquo;Jarvis&rdquo;): &ldquo;{filteredPreviewText}&rdquo;
                  </span>
                ) : (
                  lastSpokenText
                )}
              </p>
            </div>
          </div>

          {/* ABERTURA INTELIGENTE SOB DEMANDA: Painel Flutuante Esquerdo */}
          {onDemandWing === 'left' && (
            <div className="fixed left-4 top-6 bottom-6 w-[350px] sm:w-[390px] z-30 animate-in fade-in slide-in-from-left-6 duration-300">
              <LeftHudWing
                items={items}
                routines={routines}
                timers={timers}
                tasks={tasks}
                memories={memories}
                onCloseFloating={() => setOnDemandWing('none')}
                onExecuteItem={handleQuickItem}
                onDeleteItem={handleDeleteCatalogItem}
                onRescanPc={() => syncRealPcCatalog(true)}
                isScanningPc={isScanningPc}
                onExecuteRoutine={handleQuickRoutine}
                onAddTimer={(label, secs) =>
                  setTimers((prev) => [
                    {
                      id: `tm-${Date.now()}`,
                      label,
                      totalSeconds: secs,
                      remainingSeconds: secs,
                      running: true,
                      completed: false,
                      targetTimestampMs: Date.now() + secs * 1000,
                    },
                    ...prev,
                  ])
                }
                onToggleTimer={(id) =>
                  setTimers((prev) =>
                    prev.map((t) => {
                      if (t.id !== id) return t;
                      const nextRunning = !t.running;
                      return {
                        ...t,
                        running: nextRunning,
                        completed: false,
                        targetTimestampMs: nextRunning
                          ? Date.now() + Math.max(1, t.remainingSeconds) * 1000
                          : undefined,
                      };
                    })
                  )
                }
                onDeleteTimer={(id) =>
                  setTimers((prev) => prev.filter((t) => t.id !== id))
                }
                onAddTask={(title) =>
                  setTasks((prev) => [
                    {
                      id: `tk-${Date.now()}`,
                      title,
                      done: false,
                      createdAt: clockStr.slice(0, 5),
                    },
                    ...prev,
                  ])
                }
                onToggleTask={(id) =>
                  setTasks((prev) =>
                    prev.map((t) =>
                      t.id === id ? { ...t, done: !t.done } : t
                    )
                  )
                }
                onDeleteTask={(id) =>
                  setTasks((prev) => prev.filter((t) => t.id !== id))
                }
                onAddMemory={(fato) =>
                  setMemories((prev) => [
                    {
                      id: `mem-${Date.now()}`,
                      categoria: 'preferencia',
                      fatoOuRegra: fato,
                      learnedAt: clockStr.slice(0, 5),
                    },
                    ...prev,
                  ])
                }
                onDeleteMemory={handleDeleteMemoryRule}
              />
            </div>
          )}

          {/* ABERTURA INTELIGENTE SOB DEMANDA: Painel Flutuante Direito */}
          {onDemandWing === 'right' && (
            <div className="fixed right-4 top-6 bottom-6 w-[360px] sm:w-[440px] z-30 animate-in fade-in slide-in-from-right-6 duration-300">
              <RightHudWing
                activePanel={activePanel}
                panelHistory={panelHistory}
                onSelectPanel={setActivePanel}
                messages={messages}
                logs={logs}
                onClearLogs={() => setLogs([])}
                floatingOnlyPanel={true}
                onCloseFloating={() => setOnDemandWing('none')}
              />
            </div>
          )}

          {/* Micro-ícones quase invisíveis no canto inferior direito (opacity-20 hover:opacity-100) */}
          <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 opacity-20 hover:opacity-100 transition-opacity duration-300">
            <button
              type="button"
              data-jarvis-mic-trigger="true"
              onClick={handleToggleCoreListening}
              className={`p-2.5 rounded-full border transition-colors ${
                voiceState === 'listening'
                  ? 'bg-[#00f3ff]/20 border-[#00f3ff] text-[#00f3ff] hover:bg-[#00f3ff] hover:text-[#02060d]'
                  : 'bg-[#ff9900]/25 border-[#ff9900] text-[#ff9900] hover:bg-[#ff9900] hover:text-[#02060d]'
              }`}
              title={
                pushToTalkMode
                  ? `Premir para Falar Ativo: segure [${pttKeyLabel}] para falar (ou clique para alternar)`
                  : voiceState === 'listening'
                  ? 'Microfone Ativo em Escuta (Clique para pausar ou Ctrl+Shift+J)'
                  : 'Microfone Pausado (Clique para ativar ou clique na Esfera / Ctrl+Shift+J)'
              }
            >
              {voiceState === 'listening' ? (
                <Mic className="w-4 h-4" />
              ) : (
                <MicOff className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setIsVoiceModalOpen(true)}
              className={`p-2.5 rounded-full border transition-colors ${
                isElevenLabsConfigured
                  ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300 hover:bg-emerald-400 hover:text-[#02060d]'
                  : 'bg-[#040d1a]/90 border-[#ff9900]/50 text-[#ff9900] hover:bg-[#ff9900] hover:text-[#02060d]'
              }`}
              title="Configurar Microfone, Tecla Push-to-Talk (Espaço) e Voz Neural"
            >
              <Sparkles className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="p-2.5 rounded-full bg-[#040d1a]/90 border border-[#00f3ff]/40 text-[#00f3ff] hover:bg-[#00f3ff] hover:text-[#02060d] transition-colors"
              title={
                isFullscreen
                  ? 'Sair da Tela Cheia (ou diga "Jarvis, sair da tela cheia")'
                  : 'Ativar Tela Cheia Sem Abas (ou diga "Jarvis, tela cheia")'
              }
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setHudVisible(true);
                setOnDemandWing('none');
              }}
              className="p-2.5 rounded-full bg-[#040d1a]/90 border border-[#00f3ff]/40 text-[#00f3ff] hover:bg-[#00f3ff] hover:text-[#02060d] transition-colors"
              title="Mostrar HUD Completo (ou diga 'Jarvis, mostrar HUD' / Alt+H)"
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* 2. MODO TÁTICO COMPLETO (hudVisible === true)                       */}
      {/* =================================================================== */}
      {hudVisible && (
        <>
          <div className="relative z-20 flex flex-wrap items-center justify-between gap-2.5 animate-in fade-in duration-300">
            {/* Bloco Esquerdo: Relógio + Telemetria Visual Real (V1-C) */}
            <div className="flex items-center gap-3.5 px-3.5 py-2 rounded-xl hud-panel">
              <div>
                <div className="font-display text-base sm:text-lg font-extrabold tracking-widest stark-text-accent tabular-nums leading-none">
                  {clockStr}
                </div>
                <div className="font-mono text-[9px] stark-text-muted tracking-wider mt-1">
                  {dateStr}
                </div>
              </div>

              <div className="h-8 w-px bg-[rgba(var(--stark-border-rgb),0.24)] hidden sm:block" />

              <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                {/* CPU Real */}
                <div
                  className="stark-metric-cell"
                  title={
                    telemetry.hasLiveTelemetry && telemetry.cpu !== null
                      ? `Carga real de CPU: ${telemetry.cpu}%`
                      : 'Telemetria de CPU indisponível'
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[8px] tracking-wider stark-text-muted font-bold">
                      CPU
                    </span>
                    <span
                      className={`font-bold ${
                        telemetry.cpu === null
                          ? 'stark-text-muted'
                          : telemetry.cpu >= 88
                            ? 'text-red-400'
                            : telemetry.cpu >= 72
                              ? 'text-[#ff9900]'
                              : 'text-white'
                      }`}
                    >
                      {telemetry.cpu !== null ? `${telemetry.cpu}%` : '--%'}
                    </span>
                  </div>
                  <div className="stark-meter-track">
                    <div
                      className={`stark-meter-fill ${
                        telemetry.cpu !== null && telemetry.cpu >= 88
                          ? 'stark-meter-fill-crit'
                          : telemetry.cpu !== null && telemetry.cpu >= 72
                            ? 'stark-meter-fill-warn'
                            : 'stark-meter-fill-accent'
                      }`}
                      style={{
                        width: `${
                          telemetry.cpu !== null
                            ? Math.min(100, Math.max(4, telemetry.cpu))
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>

                {/* RAM Real */}
                <div
                  className="stark-metric-cell"
                  title={
                    telemetry.hasLiveTelemetry && telemetry.ram !== null
                      ? `Memória RAM em uso: ${telemetry.ram}%${
                          telemetry.totalRamGb ? ` (${telemetry.totalRamGb} GB total)` : ''
                        }`
                      : 'Telemetria de RAM indisponível'
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[8px] tracking-wider stark-text-muted font-bold">
                      RAM
                    </span>
                    <span
                      className={`font-bold ${
                        telemetry.ram === null
                          ? 'stark-text-muted'
                          : telemetry.ram >= 90
                            ? 'text-red-400'
                            : telemetry.ram >= 78
                              ? 'text-[#ff9900]'
                              : 'text-white'
                      }`}
                    >
                      {telemetry.ram !== null ? `${telemetry.ram}%` : '--%'}
                    </span>
                  </div>
                  <div className="stark-meter-track">
                    <div
                      className={`stark-meter-fill ${
                        telemetry.ram !== null && telemetry.ram >= 90
                          ? 'stark-meter-fill-crit'
                          : telemetry.ram !== null && telemetry.ram >= 78
                            ? 'stark-meter-fill-warn'
                            : 'stark-meter-fill-accent'
                      }`}
                      style={{
                        width: `${
                          telemetry.ram !== null
                            ? Math.min(100, Math.max(4, telemetry.ram))
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>

                {/* Áudio / Microfone Real */}
                <div
                  className="stark-metric-cell"
                  title={
                    micStreamActive
                      ? `Amplitude de entrada de áudio em tempo real: ${telemetry.micAmp} dB`
                      : 'Captação de áudio em repouso (INATIVO)'
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[8px] tracking-wider stark-text-muted font-bold">
                      ÁUDIO
                    </span>
                    <span
                      className={`font-bold ${
                        micStreamActive
                          ? telemetry.micAmp > 65
                            ? 'text-[#ff9900]'
                            : 'stark-text-accent'
                          : 'stark-text-muted'
                      }`}
                    >
                      {micStreamActive ? `${telemetry.micAmp} dB` : 'INATIVO'}
                    </span>
                  </div>
                  <div className="stark-meter-track">
                    <div
                      className={`stark-meter-fill ${
                        micStreamActive && telemetry.micAmp > 65
                          ? 'stark-meter-fill-warn'
                          : 'stark-meter-fill-accent'
                      }`}
                      style={{
                        width: `${
                          micStreamActive
                            ? Math.min(100, Math.max(6, telemetry.micAmp))
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Bloco Central: Barra Tática Unificada */}
            <div className="hidden lg:flex items-center gap-1 p-1.5 rounded-xl hud-panel">
              <button
                type="button"
                onClick={() => {
                  setHudVisible(false);
                  setOnDemandWing('none');
                }}
                className="px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold bg-[#ff9900]/15 hover:bg-[#ff9900] text-[#ff9900] hover:text-[#02060d] border border-[#ff9900]/40 flex items-center gap-1.5 transition-colors"
                title="Ocultar todos os painéis e voltar ao Modo Furtivo (Só Esfera)"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>FURTIVO</span>
              </button>

              <button
                type="button"
                onClick={() => setIsVoiceModalOpen(true)}
                className={`px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                  isElevenLabsConfigured
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40 hover:bg-emerald-400 hover:text-[#02060d]'
                    : 'bg-[#040d1a]/80 text-cyan-100 border-[#00f3ff]/25 hover:border-[#00f3ff] hover:text-[#00f3ff]'
                }`}
                title="Configurar Tecla Push-to-Talk, Microfone e Voz Neural"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#ff9900]" />
                <span>
                  {pushToTalkMode
                    ? `TECLA [${pttKeyLabel}] & VOZ`
                    : 'MIC & VOZ'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setEcoMode((e) => !e)}
                className={`px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                  ecoMode
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35'
                    : 'bg-[#040d1a]/80 text-cyan-200 border-[#00f3ff]/25 hover:border-[#00f3ff]/60'
                }`}
                title="Alternar entre Modo Eco GPU (recomendado para jogos) e 60 FPS"
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>{ecoMode ? 'ECO GPU' : '60 FPS'}</span>
              </button>

              <button
                type="button"
                onClick={handleCaptureScreenVision}
                className="px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold border bg-[#040d1a]/80 hover:bg-[#00f3ff] text-cyan-200 hover:text-[#02060d] border-[#00f3ff]/25 hover:border-[#00f3ff] flex items-center gap-1.5 transition-colors"
                title="Capturar e analisar o ecrã com Visão IA"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>VISÃO</span>
              </button>

              <button
                type="button"
                onClick={() => setF1HudPinned((p) => !p)}
                className={`px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                  f1Telemetry?.active || f1HudPinned
                    ? 'bg-[#00f3ff]/20 text-[#00f3ff] border-[#00f3ff]/60'
                    : 'bg-[#040d1a]/80 text-cyan-200 border-[#00f3ff]/25 hover:border-[#00f3ff]/60'
                }`}
                title="Exibir/Ocultar Painel de Telemetria F1 25"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>F1 25</span>
              </button>

              <button
                type="button"
                onClick={handleToggleFullscreen}
                className="p-1.5 rounded-lg border bg-[#040d1a]/80 hover:bg-[#00f3ff] text-cyan-200 hover:text-[#02060d] border-[#00f3ff]/25 hover:border-[#00f3ff] flex items-center justify-center transition-colors"
                title={
                  isFullscreen
                    ? 'Sair da Tela Cheia'
                    : 'Ativar Modo Tela Cheia (Sem Abas)'
                }
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {/* Bloco Direito: Cartão de Segurança e Estado Real do Sistema (V1-C) */}
            <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl hud-panel">
              <div className="flex flex-col gap-1.5 pr-2.5 border-r border-[rgba(var(--stark-border-rgb),0.22)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* 1. Estado Real do Sistema */}
                  <div
                    className="stark-sec-indicator"
                    title={
                      !telemetry.hasLiveTelemetry
                        ? 'Servidor local indisponível ou sem resposta de telemetria'
                        : telemetry.isNativeWindows
                          ? 'Automação Windows 11 nativa disponível no servidor local'
                          : 'Execução em ambiente Web/Contentor sem acesso direto ao Windows 11'
                    }
                  >
                    <ShieldCheck
                      className={`w-3.5 h-3.5 shrink-0 ${
                        !telemetry.hasLiveTelemetry
                          ? 'text-red-400'
                          : isWindowsReady
                            ? 'text-emerald-400'
                            : 'text-[#ff9900]'
                      }`}
                    />
                    <div className="font-mono text-left leading-none">
                      <div className="text-[7px] tracking-wider stark-text-muted uppercase">
                        SISTEMA
                      </div>
                      <div
                        className={`text-[10px] font-bold mt-0.5 ${
                          !telemetry.hasLiveTelemetry
                            ? 'text-red-400'
                            : isWindowsReady
                              ? 'text-emerald-400'
                              : 'text-[#ff9900]'
                        }`}
                      >
                        {!telemetry.hasLiveTelemetry
                          ? 'INDISPONÍVEL'
                          : telemetry.isNativeWindows
                            ? 'WINDOWS NATIVO'
                            : 'PREVIEW WEB'}
                      </div>
                    </div>
                  </div>

                  {/* 2. Estado Real de Autorização da Sessão */}
                  <div
                    className="stark-sec-indicator"
                    title={
                      telemetry.authStatus === 'authorized'
                        ? 'Sessão autenticada validada pelo middleware de segurança local'
                        : telemetry.authStatus === 'unauthorized'
                          ? 'Sessão rejeitada pelo servidor (401/403)'
                          : telemetry.authStatus === 'checking'
                            ? 'A verificar credenciais de sessão...'
                            : 'Sem confirmação de sessão ativa'
                    }
                  >
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        telemetry.authStatus === 'authorized'
                          ? 'bg-emerald-400'
                          : telemetry.authStatus === 'unauthorized'
                            ? 'bg-red-400 animate-pulse'
                            : 'bg-[#ff9900]'
                      }`}
                    />
                    <div className="font-mono text-left leading-none">
                      <div className="text-[7px] tracking-wider stark-text-muted uppercase">
                        SESSÃO
                      </div>
                      <div
                        className={`text-[10px] font-bold mt-0.5 ${
                          telemetry.authStatus === 'authorized'
                            ? 'stark-text-accent'
                            : telemetry.authStatus === 'unauthorized'
                              ? 'text-red-400'
                              : 'text-[#ff9900]'
                        }`}
                      >
                        {telemetry.authStatus === 'authorized'
                          ? 'AUTORIZADA'
                          : telemetry.authStatus === 'unauthorized'
                            ? 'NÃO AUTORIZADA'
                            : telemetry.authStatus === 'checking'
                              ? 'A VALIDAR'
                              : 'SEM SESSÃO'}
                      </div>
                    </div>
                  </div>

                  {/* 3. Estado Real da Ligação Local + Confirmações M01 */}
                  <div
                    className="stark-sec-indicator hidden sm:flex"
                    title={
                      pendingConfirmation
                        ? `Confirmação crítica M01 pendente: ${pendingConfirmation.label}`
                        : telemetry.hasLiveTelemetry
                          ? 'Ligação HTTP local ativa e sem operações destrutivas pendentes'
                          : 'Ligação com o servidor local interrompida'
                    }
                  >
                    {pendingConfirmation ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#ff9900] animate-pulse" />
                    ) : (
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          telemetry.hasLiveTelemetry ? 'bg-emerald-400' : 'bg-red-400'
                        }`}
                      />
                    )}
                    <div className="font-mono text-left leading-none">
                      <div className="text-[7px] tracking-wider stark-text-muted uppercase">
                        {pendingConfirmation ? 'SEGURANÇA M01' : 'LIGAÇÃO LOCAL'}
                      </div>
                      <div
                        className={`text-[10px] font-bold mt-0.5 ${
                          pendingConfirmation
                            ? 'text-[#ff9900]'
                            : telemetry.hasLiveTelemetry
                              ? 'text-emerald-300'
                              : 'text-red-400'
                        }`}
                      >
                        {pendingConfirmation
                          ? '1 CONFIRMAÇÃO'
                          : telemetry.hasLiveTelemetry
                            ? 'LINK ATIVO'
                            : 'OFFLINE'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Alerta de Segurança Relevante (apenas quando existe estado real de alerta ou confirmação M01) */}
                {(pendingConfirmation ||
                  telemetry.authStatus === 'unauthorized' ||
                  telemetry.authStatus === 'offline') && (
                  <div
                    className={`stark-sec-alert-banner ${
                      telemetry.authStatus === 'unauthorized' ||
                      telemetry.authStatus === 'offline'
                        ? 'stark-sec-alert-crit'
                        : 'stark-sec-alert-warn'
                    }`}
                  >
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span className="truncate max-w-[230px]">
                      {pendingConfirmation
                        ? `M01 PENDENTE: ${pendingConfirmation.label}`
                        : telemetry.authStatus === 'unauthorized'
                          ? 'ALERTA: SESSÃO NÃO AUTORIZADA'
                          : 'ALERTA: SERVIDOR LOCAL INDISPONÍVEL'}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setIsBridgeModalOpen(true)}
                className="px-3 py-1.5 rounded-lg stark-btn-accent font-mono text-[11px] font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                title="Gerir atalhos personalizados de jogos, programas e pastas"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>ATALHOS</span>
              </button>
            </div>
          </div>

          {/* ÁREA CENTRAL DO HUD */}
          <div className="relative z-10 flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center my-2 animate-in fade-in zoom-in-95 duration-300">
            <div className="hidden lg:block lg:col-span-3 h-full min-h-0">
              <LeftHudWing
                items={items}
                routines={routines}
                timers={timers}
                tasks={tasks}
                memories={memories}
                onExecuteItem={handleQuickItem}
                onDeleteItem={handleDeleteCatalogItem}
                onRescanPc={() => syncRealPcCatalog(true)}
                isScanningPc={isScanningPc}
                onExecuteRoutine={handleQuickRoutine}
                onAddTimer={(label, secs) =>
                  setTimers((prev) => [
                    {
                      id: `tm-${Date.now()}`,
                      label,
                      totalSeconds: secs,
                      remainingSeconds: secs,
                      running: true,
                      completed: false,
                      targetTimestampMs: Date.now() + secs * 1000,
                    },
                    ...prev,
                  ])
                }
                onToggleTimer={(id) =>
                  setTimers((prev) =>
                    prev.map((t) => {
                      if (t.id !== id) return t;
                      const nextRunning = !t.running;
                      return {
                        ...t,
                        running: nextRunning,
                        completed: false,
                        targetTimestampMs: nextRunning
                          ? Date.now() + Math.max(1, t.remainingSeconds) * 1000
                          : undefined,
                      };
                    })
                  )
                }
                onDeleteTimer={(id) =>
                  setTimers((prev) => prev.filter((t) => t.id !== id))
                }
                onAddTask={(title) =>
                  setTasks((prev) => [
                    {
                      id: `tk-${Date.now()}`,
                      title,
                      done: false,
                      createdAt: clockStr.slice(0, 5),
                    },
                    ...prev,
                  ])
                }
                onToggleTask={(id) =>
                  setTasks((prev) =>
                    prev.map((t) =>
                      t.id === id ? { ...t, done: !t.done } : t
                    )
                  )
                }
                onDeleteTask={(id) =>
                  setTasks((prev) => prev.filter((t) => t.id !== id))
                }
                onAddMemory={(fato) =>
                  setMemories((prev) => [
                    {
                      id: `mem-${Date.now()}`,
                      categoria: 'preferencia',
                      fatoOuRegra: fato,
                      learnedAt: clockStr.slice(0, 5),
                    },
                    ...prev,
                  ])
                }
                onDeleteMemory={handleDeleteMemoryRule}
              />
            </div>

            <div
              className={`col-span-1 lg:col-span-6 h-full min-h-0 flex flex-col items-center relative ${
                f1Telemetry?.active || f1HudPinned
                  ? 'justify-start gap-1.5'
                  : 'justify-center'
              }`}
            >
              <div
                data-jarvis-mic-trigger="true"
                className={
                  f1Telemetry?.active || f1HudPinned
                    ? 'relative z-10 shrink-0 h-[112px] sm:h-[132px] xl:h-[146px] w-full flex items-center justify-center overflow-hidden transition-all duration-300'
                    : 'flex-1 min-h-0 flex items-center justify-center w-full'
                }
              >
                <div
                  className={
                    f1Telemetry?.active || f1HudPinned
                      ? 'origin-center scale-[0.36] sm:scale-[0.35] xl:scale-[0.33] transition-transform duration-300 ease-out flex items-center justify-center'
                      : 'flex items-center justify-center'
                  }
                >
                  <StarkAudioReactorCanvas
                    voiceState={voiceState}
                    analyserRef={analyserRef}
                    micActive={micStreamActive}
                    realTtsAudioActive={realTtsAudioActive}
                    ecoMode={ecoMode}
                    stealthMode={false}
                    hudTheme={hudTheme}
                    onVolumeChange={handleVolumeLevelUpdate}
                    onClickCore={handleToggleCoreListening}
                  />
                </div>
              </div>

              {/* PAINEL HOLOGRÁFICO DE TELEMETRIA F1 25 (Exibido no HUD quando o F1 25 está ativo ou fixado) */}
              <F1TelemetryHudPanel
                f1Telemetry={f1Telemetry}
                trackMap={f1TrackMap}
                f1HudPinned={f1HudPinned}
                hudTheme={hudTheme}
                ecoMode={ecoMode}
                overlaySyncTick={f1OverlaySyncTick}
              />

              <div className="w-full max-w-xl px-4 py-2.5 rounded-xl hud-panel text-center space-y-1">
                <div className="flex items-center justify-center gap-2 font-mono text-[10px] tracking-widest uppercase">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      voiceState === 'listening'
                        ? 'bg-[#00f3ff] animate-ping'
                        : voiceState === 'speaking' || voiceState === 'critical'
                        ? 'bg-[#ff9900] animate-ping'
                        : 'bg-cyan-400/80'
                    }`}
                  />
                  <span className="text-[#00f3ff] font-bold">
                    {isPttKeyPressed
                      ? `PUSH-TO-TALK ATIVO — SOLTE [${pttKeyLabel}] PARA ENVIAR`
                      : voiceState === 'listening'
                      ? 'CAPTANDO COMANDO DE VOZ EM PORTUGUÊS...'
                      : voiceState === 'speaking'
                      ? realTtsAudioActive
                        ? 'VOZ NEURAL SINCRONIZADA AO REATOR'
                        : 'SÍNTESE VOCAL J.A.R.V.I.S. EM TRANSMISSÃO'
                      : voiceState === 'processing'
                      ? 'PROCESSANDO SINAPSE GEMINI...'
                      : pushToTalkMode
                      ? `SEGURE [${pttKeyLabel}] PARA FALAR • SOLTE PARA ENVIAR`
                      : 'DIGA "OCULTAR HUD" PARA VOLTAR AO MODO FURTIVO'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-cyan-50/95 font-medium line-clamp-2">
                  {liveTranscript ? (
                    <span className="text-[#ff9900] font-semibold">
                      &ldquo;{liveTranscript}...&rdquo;
                    </span>
                  ) : filteredPreviewText ? (
                    <span className="text-[11px] font-mono text-cyan-300/70">
                      Ignorado (diga &ldquo;Jarvis&rdquo;): &ldquo;{filteredPreviewText}&rdquo;
                    </span>
                  ) : (
                    lastSpokenText || 'Pronto para ordens de voz ou texto, chefe.'
                  )}
                </p>
              </div>
            </div>

            <div className="hidden lg:block lg:col-span-3 h-full min-h-0">
              <RightHudWing
                activePanel={activePanel}
                panelHistory={panelHistory}
                onSelectPanel={setActivePanel}
                messages={messages}
                logs={logs}
                onClearLogs={() => setLogs([])}
              />
            </div>
          </div>

          {/* CONSOLE INFERIOR DE VOZ & TEXTO (V1-C) */}
          <div className="relative z-20 flex flex-col gap-2 max-w-4xl w-full mx-auto animate-in fade-in duration-300">
            <div className="flex items-center justify-center gap-1.5 overflow-x-auto hud-scroll py-0.5">
              {HOLOGRAPHIC_VOICE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => processUserCommand(prompt, false)}
                  disabled={voiceState === 'processing'}
                  className="px-2.5 py-1 rounded-md stark-prompt-chip text-[11px] font-mono whitespace-nowrap shrink-0"
                >
                  &ldquo;{prompt}&rdquo;
                </button>
              ))}
            </div>

            <div className="p-2 rounded-xl hud-panel stark-cmd-bar flex flex-wrap sm:flex-nowrap items-center gap-2">
              {pushToTalkMode ? (
                <button
                  type="button"
                  data-jarvis-mic-trigger="true"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    startPttHold();
                  }}
                  onPointerUp={() => stopPttHoldAndCommit()}
                  onPointerLeave={() => {
                    if (isPttKeyPressedRef.current) stopPttHoldAndCommit();
                  }}
                  onPointerCancel={() => {
                    if (isPttKeyPressedRef.current) stopPttHoldAndCommit();
                  }}
                  className={`px-3.5 py-2 rounded-lg font-display text-xs font-bold flex items-center gap-2 shrink-0 ${
                    isPttKeyPressed
                      ? 'stark-cmd-btn-recording animate-pulse'
                      : 'stark-cmd-btn-primary'
                  }`}
                  title={`Segure [${pttKeyLabel}] (ou segure este botão) para falar; mal solta, o microfone para e envia`}
                >
                  <Mic className="w-4 h-4" />
                  <span>
                    {isPttKeyPressed
                      ? `A OUVIR [${pttKeyLabel}]`
                      : `PREMIR [${pttKeyLabel}]`}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-jarvis-mic-trigger="true"
                  onClick={handleToggleCoreListening}
                  className={`px-3.5 py-2 rounded-lg font-display text-xs font-bold flex items-center gap-2 shrink-0 ${
                    voiceState === 'listening'
                      ? 'stark-cmd-btn-recording'
                      : 'stark-cmd-btn-primary'
                  }`}
                >
                  {voiceState === 'listening' ? (
                    <>
                      <MicOff className="w-4 h-4" />
                      <span>PAUSAR VOZ</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-4 h-4" />
                      <span>FALAR ({speechLang.toUpperCase()})</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => handleTogglePushToTalkMode(!pushToTalkMode)}
                className={`px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold flex items-center gap-1.5 shrink-0 ${
                  pushToTalkMode
                    ? 'stark-cmd-toggle stark-cmd-toggle-active'
                    : 'stark-cmd-toggle'
                }`}
                title="Alternar entre Premir para Falar (Push-to-Talk) e Escuta Contínua Mãos-Livres"
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span className="hidden md:inline">
                  {pushToTalkMode ? `PTT: [${pttKeyLabel}]` : 'PTT: OFF'}
                </span>
              </button>

              {!pushToTalkMode && (
                <button
                  type="button"
                  onClick={handleToggleAlwaysListening}
                  className={`px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold flex items-center gap-1.5 shrink-0 ${
                    alwaysListening
                      ? 'stark-cmd-toggle stark-cmd-toggle-active'
                      : 'stark-cmd-toggle'
                  }`}
                  title="Mantém o microfone sempre ouvindo continuamente"
                >
                  <Radio
                    className={`w-3.5 h-3.5 ${
                      alwaysListening ? 'animate-pulse text-emerald-400' : ''
                    }`}
                  />
                  <span className="hidden md:inline">
                    ESCUTA CONTÍNUA: {alwaysListening ? 'ON' : 'OFF'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const nextLang = speechLang === 'pt-PT' ? 'pt-BR' : 'pt-PT';
                  setSpeechLang(nextLang);
                  speechLangRef.current = nextLang;
                  try {
                    localStorage.setItem('stark_hud_speech_lang_v1', nextLang);
                  } catch {
                    // ignore
                  }
                  if (alwaysListeningRef.current) {
                    startAudioAndVoiceEngine();
                  }
                }}
                className="px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold stark-cmd-toggle stark-cmd-toggle-accent flex items-center gap-1.5 shrink-0"
                title="Alternar motor de reconhecimento de voz entre Português de Portugal (PT-PT) e Português do Brasil (PT-BR)"
              >
                <span>IDIOMA: {speechLang.toUpperCase()}</span>
              </button>

              {!pushToTalkMode && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !wakeWordOnly;
                    setWakeWordOnly(next);
                    wakeWordOnlyRef.current = next;
                    activeConversationUntilRef.current = 0;
                    accumulatedFinalRef.current = '';
                    pendingInterimRef.current = '';
                    setLiveTranscript('');
                    try {
                      localStorage.setItem(
                        'stark_hud_wake_word_only_v1',
                        String(next)
                      );
                    } catch {
                      // ignore
                    }
                  }}
                  className={`px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold flex items-center gap-1.5 shrink-0 ${
                    wakeWordOnly
                      ? 'stark-cmd-toggle stark-cmd-toggle-warn'
                      : 'stark-cmd-toggle'
                  }`}
                  title="Quando ativo, na escuta por voz o assistente só executa frases que contiverem a palavra 'Jarvis'"
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">
                    FILTRO &ldquo;JARVIS&rdquo;: {wakeWordOnly ? 'ON' : 'OFF'}
                  </span>
                </button>
              )}

              <form
                onSubmit={handleManualSubmit}
                className="flex-1 flex items-center gap-2 min-w-[200px]"
              >
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder={
                    voiceState === 'processing'
                      ? 'A processar comando neural...'
                      : "Digite um comando ou diga 'Ocultar HUD' para modo furtivo..."
                  }
                  className="w-full rounded-lg stark-cmd-input px-3.5 py-2 text-xs sm:text-sm font-sans"
                />
                <button
                  type="submit"
                  disabled={!commandInput.trim() || voiceState === 'processing'}
                  className="px-3.5 py-2 rounded-lg stark-cmd-exec-btn font-display text-xs font-bold flex items-center gap-1.5 shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {voiceState === 'processing' ? 'A EXECUTAR...' : 'EXECUTAR'}
                  </span>
                </button>
              </form>

              <button
                type="button"
                onClick={() => setIsVoiceModalOpen(true)}
                className={`p-2 rounded-lg shrink-0 ${
                  isElevenLabsConfigured
                    ? 'stark-cmd-toggle stark-cmd-toggle-active'
                    : 'stark-cmd-toggle stark-cmd-toggle-warn'
                }`}
                title="Configurar Microfone, Tecla Push-to-Talk (Espaço) e Voz Neural"
              >
                <Sparkles className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setTtsEnabled((v) => !v)}
                className={`p-2 rounded-lg shrink-0 ${
                  ttsEnabled
                    ? 'stark-cmd-toggle stark-cmd-toggle-accent'
                    : 'stark-cmd-toggle opacity-60'
                }`}
                title={
                  ttsEnabled
                    ? 'Voz do J.A.R.V.I.S. Ativada'
                    : 'Voz do J.A.R.V.I.S. Silenciada'
                }
              >
                {ttsEnabled ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Cartão Flutuante de Confirmação em 2 Passos para Operações Sensíveis do Windows (V1-C HOTFIX 01) */}
      {pendingConfirmation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 pointer-events-none stark-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stark-m01-confirm-title"
        >
          <div className="w-[min(92vw,480px)] rounded-xl stark-confirm-modal pointer-events-auto">
            {/* Cabeçalho do Modal M01 */}
            <div className="px-4 py-3 stark-confirm-header flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-lg stark-confirm-icon-box shrink-0">
                  <AlertTriangle className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div
                  id="stark-m01-confirm-title"
                  className="font-display text-xs sm:text-[13px] font-bold tracking-wider stark-text-accent truncate"
                >
                  CONFIRMAÇÃO DE SEGURANÇA M01 // 2 PASSOS
                </div>
              </div>
              <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded stark-confirm-badge shrink-0">
                TTL 45S
              </span>
            </div>

            {/* Corpo e Botões de Ação */}
            <div className="p-4 sm:p-5 space-y-3.5">
              <p className="text-xs sm:text-sm stark-text-body leading-relaxed">
                Confirme a execução da operação crítica solicitada:
              </p>

              <div className="px-3.5 py-2.5 rounded-lg stark-confirm-target-box font-mono text-xs sm:text-sm font-bold break-words">
                {pendingConfirmation.label}
              </div>

              <p className="text-xs stark-text-muted leading-relaxed">
                Diga <strong className="stark-text-strong">&ldquo;Confirmar&rdquo;</strong>{' '}
                ou <strong className="stark-text-strong">&ldquo;Cancelar&rdquo;</strong> por
                voz, ou utilize os controlos abaixo.
              </p>

              <div className="pt-1 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => void resolvePendingConfirmation(true)}
                  className="min-h-[40px] px-4 py-2.5 rounded-lg stark-confirm-btn-approve font-display text-xs font-bold tracking-wider flex items-center justify-center gap-2"
                >
                  <Check className="w-4 h-4 shrink-0" />
                  <span>CONFIRMAR</span>
                </button>
                <button
                  type="button"
                  onClick={() => void resolvePendingConfirmation(false)}
                  className="min-h-[40px] px-4 py-2.5 rounded-lg stark-confirm-btn-cancel font-display text-xs font-bold tracking-wider flex items-center justify-center gap-2"
                >
                  <X className="w-4 h-4 shrink-0" />
                  <span>CANCELAR</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Indicação discreta quando o navegador suspende o áudio automático de arranque (HOTFIX 02 — BUG-01) */}
      {startupGreetingAwaitingInteraction && (
        <div className="fixed bottom-4 left-4 z-40 animate-in fade-in duration-300">
          <button
            type="button"
            data-jarvis-audio-unlock="true"
            onClick={() => {
              getOrCreateAudioContext();
              startupTryUnlockRef.current?.();
            }}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#040d1a]/85 border border-[#00f3ff]/35 text-[#00f3ff]/90 hover:border-[#00f3ff] hover:text-[#00f3ff] text-xs font-mono tracking-wide backdrop-blur-sm transition-colors shadow-sm"
            title="O navegador pausou o áudio automático de arranque. Clique ou prima uma tecla para ouvir a saudação."
          >
            <Volume2 className="w-3.5 h-3.5 shrink-0 opacity-80" />
            <span>Áudio em espera · clique ou prima uma tecla</span>
          </button>
        </div>
      )}

      {/* Modal de Configuração de Microfone, Tecla Push-to-Talk e Voz Neural ElevenLabs */}
      <ElevenLabsVoiceModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        config={elevenLabsConfig}
        onSaveConfig={handleSaveElevenLabsConfig}
        onTestVoice={(testCfg, phrase) => speakWithJarvis(phrase, testCfg)}
        pushToTalkMode={pushToTalkMode}
        onTogglePushToTalkMode={handleTogglePushToTalkMode}
        pttKeyCode={pttKeyCode}
        pttKeyLabel={pttKeyLabel}
        onChangePttKey={handleChangePttKey}
        globalPttSupported={globalPttStatus.supported}
        globalPttRunning={globalPttStatus.running}
        selectedMicDeviceId={selectedMicDeviceId}
        availableMicDevices={availableMicDevices}
        onSelectMicDevice={handleSelectMicDevice}
        onRefreshMicDevices={refreshAvailableMicDevices}
        hudTheme={hudTheme}
        onChangeHudTheme={handleChangeHudTheme}
      />

      {/* Modal de Configuração de Atalhos e Instalador .BAT */}
      <LocalBridgeModal
        isOpen={isBridgeModalOpen}
        onClose={() => setIsBridgeModalOpen(false)}
        items={items}
        bridgeOnline={telemetry.isNativeWindows}
        isNativeWindowsServer={telemetry.isNativeWindows}
        onCheckBridge={async () => telemetry.isNativeWindows}
        onSaveItem={(newItem) =>
          setItems((prev) => {
            const next = [newItem, ...prev];
            itemsRef.current = next;
            return next;
          })
        }
        onDeleteItem={handleDeleteCatalogItem}
      />
    </div>
  );
}
