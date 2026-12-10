import React, { useRef, useEffect, useCallback } from 'react';
import { VoiceEngineState } from '../types/jarvisPtBr';
import {
  hasWakeWordPhonetic,
  stripLeadingWakeWord,
  normalizeWakeWordCommand,
  extractCommandFromLastWakeWord,
  checkIsEchoFromJarvisSpeakers,
  LEADING_WAKE_ORIGINAL_REGEX,
  TRAILING_WAKE_ORIGINAL_REGEX,
} from './wakeWordFilter';

/**
 * V6-B4 Etapa 1.4-A: Preserva comandos curtos em que a wake word "Jarvis" foi dita no final
 * da frase (ex.: "Fecha-a, Jarvis" -> "Jarvis, Fecha-a", "Abre a Calculadora, Jarvis" -> "Jarvis, Abre a Calculadora"),
 * sem alterar wakeWordFilter.ts e sem permitir que parágrafos longos de TV (> 10 palavras) sejam confundidos com comandos.
 */
export function normalizeVoiceCommandPreservingTrailingWakeWord(
  rawText: string
): string {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';
  const normalized = normalizeWakeWordCommand(trimmed);
  if (normalized === 'Jarvis') {
    const withoutWake = trimmed
      .replace(LEADING_WAKE_ORIGINAL_REGEX, '')
      .replace(TRAILING_WAKE_ORIGINAL_REGEX, '')
      .replace(/^[,.\s!?:;-]+|[,.\s!?:;-]+$/g, '')
      .trim();
    const wordCount = withoutWake.split(/\s+/).filter(Boolean).length;
    if (
      withoutWake.length >= 2 &&
      wordCount >= 1 &&
      wordCount <= 10 &&
      !hasWakeWordPhonetic(withoutWake)
    ) {
      const canonicalEnclitic = withoutWake.replace(
        /^((?:(?:podes|pode|podias|poderia|quero)\s+)?(?:fecha|fechar|feche|encerra|encerrar|encerre|termina|terminar|termine|desliga|desligar|desligue|abre|abrir|abra|inicia|iniciar|inicie|executa|executar|execute|arranca|arrancar|lan[cç]a|lan[cç]ar|minimiza|minimizar|maximiza|maximizar|restaura|restaurar))\s+(o|a)$/i,
        '$1-$2'
      );
      return `Jarvis, ${canonicalEnclitic}`;
    }
  }
  return normalized;
}

export interface ActiveIncompleteWakedPrefix {
  text: string;
  timestampMs: number;
}

export const ACTIVE_INCOMPLETE_WAKED_PREFIX_TTL_MS = 2500;

/**
 * Fase 10B.4 — Deteta caudas de comando de voz ainda incompletas após "Jarvis"
 * (ex.: "Jarvis, abre", "Jarvis, abre o", "Jarvis, abre o meu", "Jarvis, abre a minha",
 * "Jarvis, abre os meus", "Jarvis, abre as minhas", "Jarvis, abre-me o meu"),
 * garantindo que o microfone aguarda o resto da frase (2400ms) em vez de cortar prematuramente.
 */
export function isIncompleteVoiceCommandTail(
  fullDraft: string,
  rawCombinedDraft?: string
): boolean {
  const trimmed = String(fullDraft || '').trim();
  if (!trimmed) return false;

  const cleanAscii = trimmed
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[?.!,;:]+$/g, '')
    .trim();

  const hasEncliticPronounOrTrailingWake =
    /-(?:o|a|os|as)\b/i.test(trimmed) ||
    TRAILING_WAKE_ORIGINAL_REGEX.test(String(rawCombinedDraft ?? trimmed)) ||
    /\b(?:fecha|fechar|encerra|encerrar|termina|terminar|desliga|desligar|abre|abrir|inicia|iniciar|minimiza|maximiza|restaura)\s+(?:o\s+jogo|a\s+aplicacao|o\s+programa|a\s+app)$/i.test(
      cleanAscii
    );

  if (hasEncliticPronounOrTrailingWake) {
    return false;
  }

  return /\b(?:abrir|abre|abra|iniciar|inicia|inicie|jogar|joga|executar|executa|execute|arrancar|arranca|lancar|lanca|rodar|roda|fechar|fecha|feche|encerrar|encerra)(?:-me|\s+me)?(?:\s+(?:la|ai|ja|agora))?(?:\s+(?:o|a|os|as|ao|um|uma|meu|minha|meus|minhas)){0,2}(?:\s+(?:jogo|game|programa|aplicativo|app|aplicacao|pasta|atalho))?$/i.test(
    cleanAscii
  );
}

/**
 * Fase 10B.4 — Recompõe um fragmento final/interim sem wake word com o prefixo ativo
 * da conversa atual (ex.: interim "Jarvis, abre" + final "o meu Gestor de Tarefas"
 * -> "Jarvis, abre o meu Gestor de Tarefas"), removendo sobreposições de palavras e
 * nunca reutilizando fragmentos expirados ou de conversas anteriores.
 */
export function recomposeVoiceFragmentWithActivePrefix(params: {
  accumulatedFinal: string;
  incomingFragment: string;
  activeIncompletePrefix: ActiveIncompleteWakedPrefix | null;
  nowMs: number;
  activeConversationUntilMs: number;
  wakeWordOnly: boolean;
  ttlMs?: number;
}): string {
  const {
    accumulatedFinal,
    incomingFragment,
    activeIncompletePrefix,
    nowMs,
    activeConversationUntilMs,
    wakeWordOnly,
    ttlMs = ACTIVE_INCOMPLETE_WAKED_PREFIX_TTL_MS,
  } = params;

  const cleanIncoming = String(incomingFragment || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanIncoming) {
    return String(accumulatedFinal || '').trim();
  }

  const cleanAccum = String(accumulatedFinal || '')
    .replace(/\s+/g, ' ')
    .trim();
  const accumBeyondWake = stripLeadingWakeWord(cleanAccum).trim();

  const isPrefixFresh =
    activeIncompletePrefix !== null &&
    nowMs < activeConversationUntilMs &&
    nowMs - activeIncompletePrefix.timestampMs >= 0 &&
    nowMs - activeIncompletePrefix.timestampMs <= ttlMs &&
    hasWakeWordPhonetic(activeIncompletePrefix.text);

  let effectivePrefix = cleanAccum;
  if (!accumBeyondWake && isPrefixFresh && activeIncompletePrefix) {
    effectivePrefix = activeIncompletePrefix.text.trim();
  } else if (!effectivePrefix && wakeWordOnly) {
    effectivePrefix = 'Jarvis';
  }

  if (!effectivePrefix) {
    return cleanIncoming;
  }

  const prefixWords = effectivePrefix.split(/\s+/).filter(Boolean);
  const incomingWords = cleanIncoming.split(/\s+/).filter(Boolean);

  const normToken = (w: string) =>
    w
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/^[,.\s!?:;-]+|[,.\s!?:;-]+$/g, '');

  const maxOverlap = Math.min(prefixWords.length, incomingWords.length, 5);
  let overlapCount = 0;
  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    for (let j = 0; j < k; j++) {
      const pTok = normToken(prefixWords[prefixWords.length - k + j]);
      const iTok = normToken(incomingWords[j]);
      if (!pTok || pTok !== iTok) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlapCount = k;
      break;
    }
  }

  const mergedWords = [
    ...prefixWords,
    ...incomingWords.slice(overlapCount),
  ].slice(0, 18);

  return mergedWords.join(' ').replace(/\s+/g, ' ').trim();
}

export interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onstart?: (() => void) | null;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

export interface UseJarvisMicrophoneParams {
  voiceState: VoiceEngineState;
  setVoiceState: React.Dispatch<React.SetStateAction<VoiceEngineState>>;
  setAlwaysListening: React.Dispatch<React.SetStateAction<boolean>>;
  setMicStreamActive: React.Dispatch<React.SetStateAction<boolean>>;
  setRealTtsAudioActive: React.Dispatch<React.SetStateAction<boolean>>;
  setLiveTranscript: React.Dispatch<React.SetStateAction<string>>;
  setFilteredPreviewText: React.Dispatch<React.SetStateAction<string>>;
  setTelemetryMicAmp: (amp: number) => void;
  audioCtxRef: React.MutableRefObject<AudioContext | null>;
  activeTtsSourceRef: React.MutableRefObject<AudioBufferSourceNode | null>;
  alwaysListeningRef: React.MutableRefObject<boolean>;
  wakeWordOnlyRef: React.MutableRefObject<boolean>;
  speechLangRef: React.MutableRefObject<'pt-PT' | 'pt-BR'>;
  pushToTalkModeRef: React.MutableRefObject<boolean>;
  isPttKeyPressedRef: React.MutableRefObject<boolean>;
  setIsPttKeyPressed: React.Dispatch<React.SetStateAction<boolean>>;
  selectedMicDeviceIdRef: React.MutableRefObject<string>;
  onMicPermissionGranted?: () => void;
  isJarvisSpeakingRef: React.MutableRefObject<boolean>;
  isProcessingCommandRef: React.MutableRefObject<boolean>;
  lastSpokenJarvisTextRef: React.MutableRefObject<string>;
  lastSpeechStartMsRef: React.MutableRefObject<number>;
  lastSpeechEndMsRef: React.MutableRefObject<number>;
  lastCommandStartMsRef: React.MutableRefObject<number>;
  speakingSafetyTimerRef: React.MutableRefObject<number | null>;
  speechTailGuardTimerRef: React.MutableRefObject<number | null>;
  speechGenerationIdRef: React.MutableRefObject<number>;
  activeSpeechDeadlineMsRef?: React.MutableRefObject<number>;
  pendingStartupGreetingRef: React.MutableRefObject<string | null>;
  queuedVoiceCommandRef: React.MutableRefObject<{
    text: string;
    viaVoice: boolean;
  } | null>;
  liveTranscriptRef: React.MutableRefObject<string>;
  processUserCommandRef: React.MutableRefObject<
    ((rawText: string, viaVoice?: boolean) => Promise<void>) | null
  >;
  getOrCreateAnalyser: () => {
    ctx: AudioContext;
    analyser: AnalyserNode;
  } | null;
  triggerSubtitleBriefly: (durationMs?: number) => void;
}

export function useJarvisMicrophone({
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
  onMicPermissionGranted,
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
}: UseJarvisMicrophoneParams) {
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const currentStreamDeviceIdRef = useRef<string>('');
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const restartTimeoutRef = useRef<number | null>(null);
  const interimCommitTimerRef = useRef<number | null>(null);
  const maxCommandCommitTimerRef = useRef<number | null>(null);
  const pttReleaseFlushTimerRef = useRef<number | null>(null);
  const isFlushingPttReleaseRef = useRef<boolean>(false);
  const pendingInterimRef = useRef<string>('');
  const accumulatedFinalRef = useRef<string>('');
  const lastDraftTextRef = useRef<string>('');
  const activeConversationUntilRef = useRef<number>(0);
  const isRecognitionRunningRef = useRef<boolean>(false);
  const startVoiceEngineRef = useRef<(() => void) | null>(null);
  const filteredPreviewTimerRef = useRef<number | null>(null);
  const lastFilteredPreviewUpdateMsRef = useRef<number>(0);
  const lastRecognitionEventMsRef = useRef<number>(0);
  const lastRecognitionEndMsRef = useRef<number>(0);
  const lastAccumulatedChunkMsRef = useRef<number>(0);
  const lastUnwakedShortChunkRef = useRef<{
    text: string;
    timestampMs: number;
  } | null>(null);
  const lastIncompleteWakedPrefixRef =
    useRef<ActiveIncompleteWakedPrefix | null>(null);
  const lastAudibleMicMsRef = useRef<number>(0);
  const lastMicAmpUiUpdateMsRef = useRef<number>(0);

  // Refs estáveis para funções externas para que startAudioAndVoiceEngine nunca recrie instâncias à toa
  const getOrCreateAnalyserRef = useRef(getOrCreateAnalyser);
  getOrCreateAnalyserRef.current = getOrCreateAnalyser;
  const triggerSubtitleBrieflyRef = useRef(triggerSubtitleBriefly);
  triggerSubtitleBrieflyRef.current = triggerSubtitleBriefly;
  const setTelemetryMicAmpRef = useRef(setTelemetryMicAmp);
  setTelemetryMicAmpRef.current = setTelemetryMicAmp;
  const onMicPermissionGrantedRef = useRef(onMicPermissionGranted);
  onMicPermissionGrantedRef.current = onMicPermissionGranted;

  const isEchoFromJarvisSpeakers = useCallback(
    (candidateText: string): boolean => {
      return checkIsEchoFromJarvisSpeakers(
        candidateText,
        lastSpokenJarvisTextRef.current,
        isJarvisSpeakingRef.current,
        lastSpeechEndMsRef.current
      );
    },
    [isJarvisSpeakingRef, lastSpeechEndMsRef, lastSpokenJarvisTextRef]
  );

  const isWakeWordOrFollowUpActive = useCallback(
    (text: string): boolean => {
      if (pushToTalkModeRef.current) return true;
      if (!wakeWordOnlyRef.current) return true;
      if (hasWakeWordPhonetic(text)) return true;
      if (Date.now() < activeConversationUntilRef.current) return true;
      return false;
    },
    [pushToTalkModeRef, wakeWordOnlyRef]
  );

  // Finaliza imediatamente a captura Push-to-Talk ao soltar a tecla:
  // Desliga fisicamente o microfone, encerra o SpeechRecognition e envia o comando falado!
  const finalizePttReleaseAndSend = useCallback(() => {
    if (pttReleaseFlushTimerRef.current) {
      window.clearTimeout(pttReleaseFlushTimerRef.current);
      pttReleaseFlushTimerRef.current = null;
    }
    isFlushingPttReleaseRef.current = false;
    isRecognitionRunningRef.current = false;

    if (interimCommitTimerRef.current) {
      window.clearTimeout(interimCommitTimerRef.current);
      interimCommitTimerRef.current = null;
    }
    if (maxCommandCommitTimerRef.current) {
      window.clearTimeout(maxCommandCommitTimerRef.current);
      maxCommandCommitTimerRef.current = null;
    }

    if (recognitionRef.current) {
      recognitionRef.current.onresult = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.onend = null;
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }

    if (micStreamRef.current) {
      micStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = false;
      });
    }
    setMicStreamActive(false);

    const spokenWhileHeld = [
      accumulatedFinalRef.current,
      pendingInterimRef.current,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    accumulatedFinalRef.current = '';
    pendingInterimRef.current = '';
    lastDraftTextRef.current = '';
    lastUnwakedShortChunkRef.current = null;
    lastIncompleteWakedPrefixRef.current = null;
    activeConversationUntilRef.current = 0;
    setLiveTranscript('');

    if (spokenWhileHeld && !isJarvisSpeakingRef.current) {
      const normalized =
        normalizeVoiceCommandPreservingTrailingWakeWord(spokenWhileHeld);
      processUserCommandRef.current?.(normalized, true);
    } else if (!isJarvisSpeakingRef.current && !isProcessingCommandRef.current) {
      setVoiceState('idle');
    }
  }, [
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    processUserCommandRef,
    setLiveTranscript,
    setMicStreamActive,
    setVoiceState,
  ]);

  // Inicializa Microfone (Singleton AudioContext/AnalyserNode + DeviceId selecionado) + Reconhecimento de Voz
  const startAudioAndVoiceEngine = useCallback(async () => {
    const preferredDeviceId = selectedMicDeviceIdRef.current || '';

    // Se o utilizador trocou de microfone no menu, fecha a stream anterior para abrir o microfone escolhido
    if (
      micStreamRef.current &&
      currentStreamDeviceIdRef.current !== preferredDeviceId
    ) {
      try {
        micSourceRef.current?.disconnect();
      } catch {
        // ignore
      }
      micSourceRef.current = null;
      micStreamRef.current.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
    }

    if (!micStreamRef.current && navigator.mediaDevices?.getUserMedia) {
      try {
        const audioConstraints: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(preferredDeviceId
            ? { deviceId: { exact: preferredDeviceId } }
            : {}),
        };
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
          });
        } catch {
          // Fallback para o microfone padrão caso o deviceId antigo tenha sido desconectado
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        }
        micStreamRef.current = stream;
        currentStreamDeviceIdRef.current = preferredDeviceId;
        // Atualiza a lista de microfones assim que a permissão é concedida (para exibir os nomes reais dos dispositivos)
        onMicPermissionGrantedRef.current?.();
        // Proteção contra soltar a tecla Push-to-Talk antes de o getUserMedia terminar:
        if (
          !alwaysListeningRef.current ||
          (pushToTalkModeRef.current && !isPttKeyPressedRef.current)
        ) {
          stream.getAudioTracks().forEach((track) => {
            track.enabled = false;
          });
          setMicStreamActive(false);
          return;
        }
        setMicStreamActive(true);
      } catch {
        // fallback para animação harmônica caso sem microfone físico
      }
    } else if (micStreamRef.current) {
      micStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });
      setMicStreamActive(true);
    }

    if (
      typeof navigator !== 'undefined' &&
      'wakeLock' in navigator &&
      typeof document !== 'undefined' &&
      !document.hidden
    ) {
      (
        navigator as unknown as {
          wakeLock?: { request?: (type: 'screen') => Promise<unknown> };
        }
      ).wakeLock
        ?.request?.('screen')
        .catch(() => {});
    }

    if (micStreamRef.current) {
      const audioNodes = getOrCreateAnalyserRef.current();
      if (audioNodes && !micSourceRef.current) {
        try {
          const source = audioNodes.ctx.createMediaStreamSource(
            micStreamRef.current
          );
          source.connect(audioNodes.analyser);
          // Conecta um GainNode silencioso (gain = 0) ao ctx.destination para manter a thread de áudio
          // em prioridade Real-Time no Windows 11 / Edge, impedindo EcoQoS / Efficiency Mode durante jogos em tela cheia!
          const silentKeepAliveGain = audioNodes.ctx.createGain();
          silentKeepAliveGain.gain.value = 0;
          audioNodes.analyser.connect(silentKeepAliveGain);
          silentKeepAliveGain.connect(audioNodes.ctx.destination);
          micSourceRef.current = source;
        } catch {
          // ignore
        }
      }
    }

    if (!alwaysListeningRef.current) return;

    const SpeechCtor =
      ((window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>)
          .webkitSpeechRecognition) as
        | (new () => SpeechRecognitionInstance)
        | undefined;

    if (!SpeechCtor) return;

    if (recognitionRef.current) {
      recognitionRef.current.onstart = null;
      recognitionRef.current.onresult = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.onend = null;
      try {
        recognitionRef.current.abort?.();
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }

    const recognition = new SpeechCtor();
    recognition.lang = speechLangRef.current;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onstart = () => {
      isRecognitionRunningRef.current = true;
      lastRecognitionEventMsRef.current = Date.now();
      if (
        alwaysListeningRef.current &&
        !isJarvisSpeakingRef.current &&
        !isProcessingCommandRef.current
      ) {
        setVoiceState('listening');
      }
    };

    const commitActiveVoiceCommand = () => {
      if (interimCommitTimerRef.current) {
        window.clearTimeout(interimCommitTimerRef.current);
        interimCommitTimerRef.current = null;
      }
      if (maxCommandCommitTimerRef.current) {
        window.clearTimeout(maxCommandCommitTimerRef.current);
        maxCommandCommitTimerRef.current = null;
      }

      const rawCombined = [
        accumulatedFinalRef.current,
        pendingInterimRef.current,
      ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const nowCommitMs = Date.now();
      const hadOpenFollowUpWindow =
        nowCommitMs < activeConversationUntilRef.current;

      accumulatedFinalRef.current = '';
      pendingInterimRef.current = '';
      lastDraftTextRef.current = '';
      lastUnwakedShortChunkRef.current = null;
      lastIncompleteWakedPrefixRef.current = null;
      // Fecha imediatamente a janela pós-wake-word / follow-up ao despachar o comando (consumo único) para a TV nunca sequestrar a escuta seguinte!
      activeConversationUntilRef.current = 0;
      setLiveTranscript('');

      if (!rawCombined || isJarvisSpeakingRef.current) return;

      if (pushToTalkModeRef.current) {
        const normalizedSentence =
          normalizeVoiceCommandPreservingTrailingWakeWord(rawCombined);
        processUserCommandRef.current?.(normalizedSentence, true);
        return;
      }

      const hasExplicitWake = hasWakeWordPhonetic(rawCombined);
      const slicedFromWakeWord = hasExplicitWake
        ? normalizeVoiceCommandPreservingTrailingWakeWord(rawCombined) ||
          extractCommandFromLastWakeWord(rawCombined) ||
          rawCombined
        : rawCombined;

      if (
        slicedFromWakeWord &&
        (!wakeWordOnlyRef.current ||
          hadOpenFollowUpWindow ||
          hasWakeWordPhonetic(slicedFromWakeWord))
      ) {
        const normalizedSentence = hasExplicitWake
          ? normalizeVoiceCommandPreservingTrailingWakeWord(slicedFromWakeWord)
          : stripLeadingWakeWord(slicedFromWakeWord) || slicedFromWakeWord;
        // Limita a no máximo 18 palavras para cortar eventual cauda da TV em ambiente ruidoso
        const cappedSentence = normalizedSentence
          .split(/\s+/)
          .slice(0, 18)
          .join(' ');
        processUserCommandRef.current?.(cappedSentence, true);
      }
    };

    recognition.onresult = (event: unknown) => {
      // No modo Push-to-Talk (Premir para Falar), só aceita áudio enquanto a tecla está premida
      // ou durante os ~280ms de flush imediato ao soltar a tecla!
      if (pushToTalkModeRef.current) {
        if (!isPttKeyPressedRef.current && !isFlushingPttReleaseRef.current) {
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          setLiveTranscript('');
          return;
        }
      } else if (!alwaysListeningRef.current) {
        return;
      }

      isRecognitionRunningRef.current = true;
      lastRecognitionEventMsRef.current = Date.now();

      // Auto-Cura: respeita até 28s de fala longa do Jarvis para NUNCA destravar o microfone enquanto o Jarvis ainda está falando!
      if (
        isJarvisSpeakingRef.current &&
        Date.now() - lastSpeechStartMsRef.current > 28000
      ) {
        isJarvisSpeakingRef.current = false;
        setRealTtsAudioActive(false);
      }
      // Bloqueia 100% qualquer transcrição durante a fala do Jarvis E durante os 750ms de Tail Guard pós-fala (no modo mãos-livres)
      if (
        !pushToTalkModeRef.current &&
        (isJarvisSpeakingRef.current ||
          Date.now() - lastSpeechEndMsRef.current < 750)
      ) {
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
        lastIncompleteWakedPrefixRef.current = null;
        activeConversationUntilRef.current = 0;
        setLiveTranscript('');
        return;
      }

      const ev = event as {
        resultIndex: number;
        results: {
          length: number;
          [index: number]: {
            isFinal: boolean;
            0: { transcript: string };
          };
        };
      };

      let interim = '';
      let finalChunk = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const piece = ev.results[i][0].transcript;
        if (ev.results[i].isFinal) {
          finalChunk += piece;
        } else {
          interim += piece;
        }
      }

      // ====================================================================
      // FLUXO DIRETO PUSH-TO-TALK (PREMIR PARA FALAR):
      // Enquanto segura a tecla, capta tudo sem exigir "Jarvis"; mal solta, para o micro e envia!
      // ====================================================================
      if (pushToTalkModeRef.current) {
        if (finalChunk.trim()) {
          accumulatedFinalRef.current = [
            accumulatedFinalRef.current,
            finalChunk.trim(),
          ]
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
        pendingInterimRef.current = interim.trim();

        const pttDraft = [
          accumulatedFinalRef.current,
          pendingInterimRef.current,
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

        setFilteredPreviewText('');
        if (pttDraft) {
          setLiveTranscript(
            normalizeVoiceCommandPreservingTrailingWakeWord(pttDraft)
          );
          triggerSubtitleBrieflyRef.current(6000);
        }

        // Se o utilizador já soltou a tecla e o navegador acabou de entregar o bloco final, envia na hora!
        if (isFlushingPttReleaseRef.current && finalChunk.trim()) {
          finalizePttReleaseAndSend();
        }
        return;
      }

      const nowChunkMs = Date.now();

      // Tratamento cirúrgico de blocos finalizados (isFinal) no Modo Mãos-Livres:
      // NUNCA acumula conversa de TV/ambiente sem "Jarvis", evitando o parágrafo infinito de 100+ palavras!
      if (finalChunk.trim()) {
        if (isEchoFromJarvisSpeakers(finalChunk)) {
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          lastDraftTextRef.current = '';
          lastIncompleteWakedPrefixRef.current = null;
          activeConversationUntilRef.current = 0;
          setLiveTranscript('');
          return;
        }

        if (hasWakeWordPhonetic(finalChunk)) {
          // V6-B4 Etapa 1.4-A: Se o navegador partiu "Fecha-a, Jarvis" em 2 chunks finais ("Fecha-a" e "Jarvis") em <= 2,2s,
          // recompõe a frase curta antes de normalizar a wake word no final.
          const candidateFinal =
            !hasWakeWordPhonetic(accumulatedFinalRef.current) &&
            lastUnwakedShortChunkRef.current &&
            nowChunkMs - lastUnwakedShortChunkRef.current.timestampMs <= 2200 &&
            normalizeWakeWordCommand(finalChunk) === 'Jarvis'
              ? `${lastUnwakedShortChunkRef.current.text}, ${finalChunk.trim()}`
              : finalChunk;
          lastUnwakedShortChunkRef.current = null;
          const slicedFinal =
            normalizeVoiceCommandPreservingTrailingWakeWord(candidateFinal) ||
            extractCommandFromLastWakeWord(candidateFinal) ||
            finalChunk.trim();
          accumulatedFinalRef.current = slicedFinal;
          lastAccumulatedChunkMsRef.current = nowChunkMs;
          activeConversationUntilRef.current = Math.max(
            activeConversationUntilRef.current,
            nowChunkMs + 4500
          );
          if (isIncompleteVoiceCommandTail(slicedFinal, candidateFinal)) {
            lastIncompleteWakedPrefixRef.current = {
              text: slicedFinal,
              timestampMs: nowChunkMs,
            };
          } else {
            lastIncompleteWakedPrefixRef.current = null;
          }
        } else if (
          !wakeWordOnlyRef.current ||
          hasWakeWordPhonetic(accumulatedFinalRef.current) ||
          nowChunkMs < activeConversationUntilRef.current
        ) {
          // O utilizador disse "Jarvis" (ou "Jarvis, abre" em fragmento interim/final recente) e agora completou a frase no bloco seguinte
          lastUnwakedShortChunkRef.current = null;
          const combinedWords = recomposeVoiceFragmentWithActivePrefix({
            accumulatedFinal: accumulatedFinalRef.current,
            incomingFragment: finalChunk.trim(),
            activeIncompletePrefix: lastIncompleteWakedPrefixRef.current,
            nowMs: nowChunkMs,
            activeConversationUntilMs: activeConversationUntilRef.current,
            wakeWordOnly: wakeWordOnlyRef.current,
          });
          accumulatedFinalRef.current = combinedWords;
          lastAccumulatedChunkMsRef.current = nowChunkMs;
          if (isIncompleteVoiceCommandTail(combinedWords, combinedWords)) {
            lastIncompleteWakedPrefixRef.current = {
              text: combinedWords,
              timestampMs: nowChunkMs,
            };
          } else {
            lastIncompleteWakedPrefixRef.current = null;
          }
        } else {
          // Fala de fundo / TV sem wake word: descarta imediatamente do acumulador principal,
          // mas guarda apenas frases curtas (<= 8 palavras) por 2,2s caso o utilizador diga "... Jarvis" no fim.
          accumulatedFinalRef.current = '';
          lastIncompleteWakedPrefixRef.current = null;
          const trimmedShort = finalChunk.trim();
          const shortWords = trimmedShort.split(/\s+/).filter(Boolean);
          if (shortWords.length >= 1 && shortWords.length <= 8) {
            lastUnwakedShortChunkRef.current = {
              text: trimmedShort,
              timestampMs: nowChunkMs,
            };
          } else {
            lastUnwakedShortChunkRef.current = null;
          }
        }
      }

      // Tratamento cirúrgico do bloco interim: se "Jarvis" apareceu no meio da fala da TV,
      // corta tudo o que veio antes de "Jarvis" imediatamente (preservando wake word no final de frases curtas)!
      if (interim.trim()) {
        if (hasWakeWordPhonetic(interim)) {
          const candidateInterim =
            !hasWakeWordPhonetic(accumulatedFinalRef.current) &&
            lastUnwakedShortChunkRef.current &&
            nowChunkMs - lastUnwakedShortChunkRef.current.timestampMs <= 2200 &&
            normalizeWakeWordCommand(interim) === 'Jarvis'
              ? `${lastUnwakedShortChunkRef.current.text}, ${interim.trim()}`
              : interim;
          const slicedInterim =
            normalizeVoiceCommandPreservingTrailingWakeWord(candidateInterim) ||
            extractCommandFromLastWakeWord(candidateInterim) ||
            interim.trim();
          if (!hasWakeWordPhonetic(accumulatedFinalRef.current)) {
            accumulatedFinalRef.current = '';
          }
          pendingInterimRef.current = slicedInterim;
          activeConversationUntilRef.current = Math.max(
            activeConversationUntilRef.current,
            nowChunkMs + 4500
          );
          if (isIncompleteVoiceCommandTail(slicedInterim, candidateInterim)) {
            lastIncompleteWakedPrefixRef.current = {
              text: slicedInterim,
              timestampMs: nowChunkMs,
            };
          }
        } else if (
          !accumulatedFinalRef.current &&
          lastIncompleteWakedPrefixRef.current &&
          nowChunkMs < activeConversationUntilRef.current &&
          nowChunkMs - lastIncompleteWakedPrefixRef.current.timestampMs <=
            ACTIVE_INCOMPLETE_WAKED_PREFIX_TTL_MS
        ) {
          pendingInterimRef.current = recomposeVoiceFragmentWithActivePrefix({
            accumulatedFinal: '',
            incomingFragment: interim.trim(),
            activeIncompletePrefix: lastIncompleteWakedPrefixRef.current,
            nowMs: nowChunkMs,
            activeConversationUntilMs: activeConversationUntilRef.current,
            wakeWordOnly: wakeWordOnlyRef.current,
          });
        } else {
          pendingInterimRef.current = interim.trim();
        }
      } else {
        pendingInterimRef.current = '';
      }

      const rawCombinedDraft = [
        accumulatedFinalRef.current,
        pendingInterimRef.current,
      ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const rawPreviewForIgnored = rawCombinedDraft || finalChunk.trim();
      if (!rawPreviewForIgnored) return;

      // Anti-Eco Textual: se nos primeiros 3,5s após a fala do J.A.R.V.I.S. o microfone captar um texto idêntico
      // ou com >= 60% das palavras da resposta anterior, descarta imediatamente e limpa liveTranscript!
      if (isEchoFromJarvisSpeakers(rawPreviewForIgnored)) {
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
        lastIncompleteWakedPrefixRef.current = null;
        activeConversationUntilRef.current = 0;
        setLiveTranscript('');
        return;
      }

      const isAllowedByFilter =
        Boolean(rawCombinedDraft) &&
        isWakeWordOrFollowUpActive(rawCombinedDraft);

      // Se o FILTRO "JARVIS": ON estiver ativo e a fala for apenas conversa de fundo / TV:
      // 1. Limpa timers pendentes e garante acumulador zero.
      // 2. Faz throttle de 650ms e trunca para as últimas 9 palavras para NUNCA causar re-renderizações em massa nem travar o teclado!
      if (!isAllowedByFilter) {
        if (interimCommitTimerRef.current) {
          window.clearTimeout(interimCommitTimerRef.current);
          interimCommitTimerRef.current = null;
        }
        if (maxCommandCommitTimerRef.current) {
          window.clearTimeout(maxCommandCommitTimerRef.current);
          maxCommandCommitTimerRef.current = null;
        }
        accumulatedFinalRef.current = '';
        lastDraftTextRef.current = '';
        lastIncompleteWakedPrefixRef.current = null;
        setLiveTranscript('');

        if (nowChunkMs - lastFilteredPreviewUpdateMsRef.current >= 650) {
          const previewWords = rawPreviewForIgnored.split(/\s+/);
          const shortPreview =
            previewWords.length > 9
              ? `... ${previewWords.slice(-9).join(' ')}`
              : rawPreviewForIgnored;
          setFilteredPreviewText(shortPreview);
          lastFilteredPreviewUpdateMsRef.current = nowChunkMs;
        }

        if (filteredPreviewTimerRef.current) {
          window.clearTimeout(filteredPreviewTimerRef.current);
        }
        filteredPreviewTimerRef.current = window.setTimeout(() => {
          setFilteredPreviewText('');
          if (
            wakeWordOnlyRef.current &&
            !isWakeWordOrFollowUpActive(accumulatedFinalRef.current)
          ) {
            accumulatedFinalRef.current = '';
          }
        }, 2200);
        return;
      }

      if (filteredPreviewTimerRef.current) {
        window.clearTimeout(filteredPreviewTimerRef.current);
        filteredPreviewTimerRef.current = null;
      }
      setFilteredPreviewText('');

      // Isola sempre a partir da última wake word ("Jarvis" ou homófono PT-PT), preservando frases curtas com wake word no final
      const fullDraft = hasWakeWordPhonetic(rawCombinedDraft)
        ? normalizeVoiceCommandPreservingTrailingWakeWord(rawCombinedDraft) ||
          extractCommandFromLastWakeWord(rawCombinedDraft) ||
          rawCombinedDraft
        : rawCombinedDraft;

      // Exibe na legenda o comando válido em tempo real (normalizando homófonos PT-PT para "Jarvis")
      const displayDraft =
        normalizeVoiceCommandPreservingTrailingWakeWord(fullDraft);
      setLiveTranscript(displayDraft);
      triggerSubtitleBrieflyRef.current(5500);

      const normDraft = fullDraft.toLowerCase();
      if (
        normDraft === lastDraftTextRef.current &&
        !finalChunk.trim() &&
        interimCommitTimerRef.current !== null
      ) {
        return;
      }
      lastDraftTextRef.current = normDraft;

      if (interimCommitTimerRef.current) {
        window.clearTimeout(interimCommitTimerRef.current);
        interimCommitTimerRef.current = null;
      }

      // Verifica se o utilizador disse APENAS "Jarvis" OU se parou no meio de uma frase incompleta ("Jarvis abre o meu...")
      const wordsBeyondWakeWord = stripLeadingWakeWord(fullDraft).replace(
        /[^a-zA-ZÀ-ÿ0-9]/g,
        ''
      );

      const isIncompleteCommandTail = isIncompleteVoiceCommandTail(
        fullDraft,
        rawCombinedDraft
      );

      if (isIncompleteCommandTail && hasWakeWordPhonetic(fullDraft)) {
        lastIncompleteWakedPrefixRef.current = {
          text: displayDraft || fullDraft,
          timestampMs: nowChunkMs,
        };
      }

      const hasCompleteCommandAfterWakeWord =
        wordsBeyondWakeWord.length >= 2 && !isIncompleteCommandTail;

      // Se o navegador já entregou um bloco final (isFinal) com comando completo após "Jarvis",
      // dispara em apenas 450ms para a TV não ter tempo de colar palavras depois!
      const silenceWaitMs = !hasCompleteCommandAfterWakeWord
        ? 2400
        : finalChunk.trim().length > 0 && pendingInterimRef.current.length === 0
        ? 450
        : 1050;

      // Hard Deadline Anti-TV (3200ms): assim que existe um comando válido após "Jarvis",
      // garante que mesmo se a TV continuar a falar sem pausa no fundo, o comando do utilizador é enviado em no máximo 3,2s!
      if (
        hasCompleteCommandAfterWakeWord &&
        maxCommandCommitTimerRef.current === null
      ) {
        maxCommandCommitTimerRef.current = window.setTimeout(() => {
          maxCommandCommitTimerRef.current = null;
          commitActiveVoiceCommand();
        }, 3200);
      } else if (
        !hasCompleteCommandAfterWakeWord &&
        maxCommandCommitTimerRef.current !== null
      ) {
        window.clearTimeout(maxCommandCommitTimerRef.current);
        maxCommandCommitTimerRef.current = null;
      }

      interimCommitTimerRef.current = window.setTimeout(() => {
        commitActiveVoiceCommand();
      }, silenceWaitMs);
    };

    recognition.onerror = (event: unknown) => {
      isRecognitionRunningRef.current = false;
      lastRecognitionEndMsRef.current = Date.now();
      if (pushToTalkModeRef.current && !isPttKeyPressedRef.current) {
        if (isFlushingPttReleaseRef.current) {
          finalizePttReleaseAndSend();
        } else {
          setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
        }
        return;
      }

      const errCode = (event as { error?: string })?.error;
      if (
        errCode === 'not-allowed' ||
        errCode === 'service-not-allowed' ||
        errCode === 'audio-capture'
      ) {
        // Se a escuta já estava ativa (ou a aba está em segundo plano / sem foco durante um jogo),
        // tenta reconstruir a sessão suavemente ao invés de mascarar erro com motor morto.
        const isBackgroundOrAlreadyAuthorized =
          Boolean(micStreamRef.current) ||
          (typeof document !== 'undefined' &&
            (document.hidden ||
              (typeof document.hasFocus === 'function' &&
                !document.hasFocus())));
        if (alwaysListeningRef.current && isBackgroundOrAlreadyAuthorized) {
          if (restartTimeoutRef.current) {
            window.clearTimeout(restartTimeoutRef.current);
          }
          restartTimeoutRef.current = window.setTimeout(() => {
            if (!alwaysListeningRef.current || isJarvisSpeakingRef.current)
              return;
            try {
              recognition.start();
              isRecognitionRunningRef.current = true;
              setVoiceState('listening');
            } catch (err: unknown) {
              const errMsg =
                err instanceof Error ? err.message : String(err || '');
              if (/already started/i.test(errMsg)) {
                isRecognitionRunningRef.current = true;
                setVoiceState('listening');
              } else {
                isRecognitionRunningRef.current = false;
                recognitionRef.current = null;
                startVoiceEngineRef.current?.();
              }
            }
          }, 650);
          return;
        }
        alwaysListeningRef.current = false;
        setAlwaysListening(false);
        setVoiceState('idle');
        return;
      }

      if (alwaysListeningRef.current && !isJarvisSpeakingRef.current) {
        if (restartTimeoutRef.current) {
          window.clearTimeout(restartTimeoutRef.current);
        }
        restartTimeoutRef.current = window.setTimeout(() => {
          if (
            !alwaysListeningRef.current ||
            isJarvisSpeakingRef.current ||
            isRecognitionRunningRef.current
          )
            return;
          try {
            recognition.start();
            isRecognitionRunningRef.current = true;
            setVoiceState('listening');
          } catch (err: unknown) {
            const errMsg =
              err instanceof Error ? err.message : String(err || '');
            if (/already started/i.test(errMsg)) {
              isRecognitionRunningRef.current = true;
              setVoiceState('listening');
            } else {
              isRecognitionRunningRef.current = false;
              recognitionRef.current = null;
              startVoiceEngineRef.current?.();
            }
          }
        }, 350);
        return;
      }

      if (!alwaysListeningRef.current) {
        setVoiceState('idle');
      }
    };

    recognition.onend = () => {
      isRecognitionRunningRef.current = false;
      lastRecognitionEndMsRef.current = Date.now();

      // Se estamos no modo Push-to-Talk (Premir para Falar):
      if (pushToTalkModeRef.current) {
        // Se o utilizador acabou de soltar a tecla, envia imediatamente o que foi dito e NÃO reinicia o microfone!
        if (isFlushingPttReleaseRef.current || !isPttKeyPressedRef.current) {
          finalizePttReleaseAndSend();
          return;
        }
        // Se o utilizador AINDA está a segurar a tecla e o navegador fechou um bloco longo, reinicia imediatamente sem apagar o texto acumulado!
        try {
          recognition.start();
          isRecognitionRunningRef.current = true;
          setVoiceState('listening');
        } catch {
          // ignore
        }
        return;
      }

      if (
        !interimCommitTimerRef.current &&
        (accumulatedFinalRef.current.trim() ||
          pendingInterimRef.current.trim()) &&
        !isJarvisSpeakingRef.current &&
        Date.now() - lastSpeechEndMsRef.current >= 750
      ) {
        if (maxCommandCommitTimerRef.current) {
          window.clearTimeout(maxCommandCommitTimerRef.current);
          maxCommandCommitTimerRef.current = null;
        }
        const hadOpenFollowUpWindow =
          Date.now() < activeConversationUntilRef.current;
        const leftover = [
          accumulatedFinalRef.current,
          pendingInterimRef.current,
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastUnwakedShortChunkRef.current = null;
        lastIncompleteWakedPrefixRef.current = null;
        activeConversationUntilRef.current = 0;
        setLiveTranscript('');
        if (leftover && !isEchoFromJarvisSpeakers(leftover)) {
          const hasExplicitWake = hasWakeWordPhonetic(leftover);
          const slicedLeftover = hasExplicitWake
            ? normalizeVoiceCommandPreservingTrailingWakeWord(leftover) ||
              extractCommandFromLastWakeWord(leftover) ||
              leftover
            : leftover;
          if (
            slicedLeftover &&
            (!wakeWordOnlyRef.current ||
              hadOpenFollowUpWindow ||
              hasWakeWordPhonetic(slicedLeftover))
          ) {
            const normalizedLeftover = hasExplicitWake
              ? normalizeVoiceCommandPreservingTrailingWakeWord(slicedLeftover)
              : stripLeadingWakeWord(slicedLeftover) || slicedLeftover;
            processUserCommandRef.current?.(
              normalizedLeftover
                .split(/\s+/)
                .slice(0, 18)
                .join(' '),
              true
            );
          }
        }
      }

      if (isJarvisSpeakingRef.current) return;
      if (alwaysListeningRef.current) {
        if (restartTimeoutRef.current) {
          window.clearTimeout(restartTimeoutRef.current);
        }
        const isBackgroundOrUnfocused =
          typeof document !== 'undefined' &&
          (document.hidden ||
            (typeof document.hasFocus === 'function' && !document.hasFocus()));

        // Se estiver em segundo plano (jogando em tela cheia), tenta reiniciar de forma síncrona/imediata (10ms)
        // para não sofrer o atraso de 1000ms do Background Timer Throttling do Chromium!
        const restartDelayMs = isBackgroundOrUnfocused ? 10 : 140;
        restartTimeoutRef.current = window.setTimeout(() => {
          if (!alwaysListeningRef.current || isJarvisSpeakingRef.current)
            return;
          try {
            recognition.start();
            isRecognitionRunningRef.current = true;
            setVoiceState('listening');
          } catch (err: unknown) {
            const errMsg =
              err instanceof Error ? err.message : String(err || '');
            if (/already started/i.test(errMsg)) {
              isRecognitionRunningRef.current = true;
              setVoiceState('listening');
            } else {
              isRecognitionRunningRef.current = false;
              recognitionRef.current = null;
              // Recria uma instância limpa caso o navegador tenha descartado a anterior
              restartTimeoutRef.current = window.setTimeout(() => {
                if (
                  alwaysListeningRef.current &&
                  !isJarvisSpeakingRef.current &&
                  !isRecognitionRunningRef.current
                ) {
                  startVoiceEngineRef.current?.();
                }
              }, 300);
            }
          }
        }, restartDelayMs);
      } else {
        setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      isRecognitionRunningRef.current = true;
      setVoiceState('listening');
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err || '');
      if (/already started/i.test(errMsg)) {
        isRecognitionRunningRef.current = true;
        setVoiceState('listening');
      } else {
        isRecognitionRunningRef.current = false;
        recognitionRef.current = null;
        if (alwaysListeningRef.current) {
          if (restartTimeoutRef.current) {
            window.clearTimeout(restartTimeoutRef.current);
          }
          restartTimeoutRef.current = window.setTimeout(() => {
            if (
              alwaysListeningRef.current &&
              !isJarvisSpeakingRef.current &&
              !isRecognitionRunningRef.current
            ) {
              startVoiceEngineRef.current?.();
            }
          }, 450);
        } else {
          setVoiceState('idle');
        }
      }
    }
  }, [
    alwaysListeningRef,
    finalizePttReleaseAndSend,
    isEchoFromJarvisSpeakers,
    isJarvisSpeakingRef,
    isPttKeyPressedRef,
    isProcessingCommandRef,
    isWakeWordOrFollowUpActive,
    lastSpeechEndMsRef,
    lastSpeechStartMsRef,
    processUserCommandRef,
    pushToTalkModeRef,
    selectedMicDeviceIdRef,
    setAlwaysListening,
    setFilteredPreviewText,
    setLiveTranscript,
    setMicStreamActive,
    setRealTtsAudioActive,
    setVoiceState,
    speechLangRef,
    wakeWordOnlyRef,
  ]);
  startVoiceEngineRef.current = startAudioAndVoiceEngine;

  const stopAudioAndVoiceEngine = useCallback(() => {
    speechGenerationIdRef.current += 1;
    pendingStartupGreetingRef.current = null;
    setAlwaysListening(false);
    alwaysListeningRef.current = false;
    isRecognitionRunningRef.current = false;
    isPttKeyPressedRef.current = false;
    setIsPttKeyPressed(false);
    isFlushingPttReleaseRef.current = false;
    activeConversationUntilRef.current = 0;
    queuedVoiceCommandRef.current = null;

    if (restartTimeoutRef.current) {
      window.clearTimeout(restartTimeoutRef.current);
      restartTimeoutRef.current = null;
    }
    if (interimCommitTimerRef.current) {
      window.clearTimeout(interimCommitTimerRef.current);
      interimCommitTimerRef.current = null;
    }
    if (maxCommandCommitTimerRef.current) {
      window.clearTimeout(maxCommandCommitTimerRef.current);
      maxCommandCommitTimerRef.current = null;
    }
    if (pttReleaseFlushTimerRef.current) {
      window.clearTimeout(pttReleaseFlushTimerRef.current);
      pttReleaseFlushTimerRef.current = null;
    }
    if (speakingSafetyTimerRef.current) {
      window.clearTimeout(speakingSafetyTimerRef.current);
      speakingSafetyTimerRef.current = null;
    }
    if (speechTailGuardTimerRef.current) {
      window.clearTimeout(speechTailGuardTimerRef.current);
      speechTailGuardTimerRef.current = null;
    }

    accumulatedFinalRef.current = '';
    pendingInterimRef.current = '';
    lastDraftTextRef.current = '';
    lastIncompleteWakedPrefixRef.current = null;
    setLiveTranscript('');

    // Interrompe imediatamente o reconhecimento de voz do navegador
    if (recognitionRef.current) {
      recognitionRef.current.onresult = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.onend = null;
      try {
        recognitionRef.current.abort?.();
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }

    // Desativa fisicamente a captação do microfone para não ouvir absolutamente nada
    if (micStreamRef.current) {
      micStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = false;
      });
    }
    setMicStreamActive(false);

    // Se o Jarvis estava falando na hora em que o usuário desligou o microfone, cala a fala imediatamente
    if (activeTtsSourceRef.current) {
      try {
        activeTtsSourceRef.current.onended = null;
        activeTtsSourceRef.current.stop();
        activeTtsSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      activeTtsSourceRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    isJarvisSpeakingRef.current = false;
    if (activeSpeechDeadlineMsRef) {
      activeSpeechDeadlineMsRef.current = 0;
    }
    setRealTtsAudioActive(false);
    setVoiceState('idle');
  }, [
    activeSpeechDeadlineMsRef,
    activeTtsSourceRef,
    alwaysListeningRef,
    isJarvisSpeakingRef,
    isPttKeyPressedRef,
    pendingStartupGreetingRef,
    queuedVoiceCommandRef,
    setAlwaysListening,
    setIsPttKeyPressed,
    setLiveTranscript,
    setMicStreamActive,
    setRealTtsAudioActive,
    setVoiceState,
    speakingSafetyTimerRef,
    speechGenerationIdRef,
    speechTailGuardTimerRef,
  ]);

  // ============================================================================
  // PREMIR PARA FALAR (PUSH-TO-TALK):
  // - startPttHold: liga o microfone no instante em que a tecla é premida
  // - stopPttHoldAndCommit: mal solta a tecla, desliga o microfone e envia a ordem!
  // ============================================================================
  const startPttHold = useCallback(() => {
    if (isPttKeyPressedRef.current) return;
    if (pttReleaseFlushTimerRef.current) {
      window.clearTimeout(pttReleaseFlushTimerRef.current);
      pttReleaseFlushTimerRef.current = null;
    }
    isFlushingPttReleaseRef.current = false;
    isPttKeyPressedRef.current = true;
    setIsPttKeyPressed(true);

    // Se o J.A.R.V.I.S. estiver a falar, cala-o imediatamente para ouvir o utilizador
    speechGenerationIdRef.current += 1;
    pendingStartupGreetingRef.current = null;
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
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    isJarvisSpeakingRef.current = false;
    if (activeSpeechDeadlineMsRef) {
      activeSpeechDeadlineMsRef.current = 0;
    }
    isProcessingCommandRef.current = false;
    setRealTtsAudioActive(false);

    accumulatedFinalRef.current = '';
    pendingInterimRef.current = '';
    lastDraftTextRef.current = '';
    lastIncompleteWakedPrefixRef.current = null;
    setLiveTranscript('');
    setFilteredPreviewText('');

    alwaysListeningRef.current = true;
    setAlwaysListening(true);
    setVoiceState('listening');
    triggerSubtitleBrieflyRef.current(8000);
    startAudioAndVoiceEngine();
  }, [
    activeSpeechDeadlineMsRef,
    activeTtsSourceRef,
    alwaysListeningRef,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    isPttKeyPressedRef,
    pendingStartupGreetingRef,
    setAlwaysListening,
    setFilteredPreviewText,
    setIsPttKeyPressed,
    setLiveTranscript,
    setRealTtsAudioActive,
    setVoiceState,
    speakingSafetyTimerRef,
    speechGenerationIdRef,
    speechTailGuardTimerRef,
    startAudioAndVoiceEngine,
  ]);

  const stopPttHoldAndCommit = useCallback(() => {
    if (!isPttKeyPressedRef.current) return;
    isPttKeyPressedRef.current = false;
    setIsPttKeyPressed(false);
    alwaysListeningRef.current = false;
    setAlwaysListening(false);

    // Desativa fisicamente a faixa de áudio do microfone no exato milissegundo em que solta a tecla
    if (micStreamRef.current) {
      micStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = false;
      });
    }
    setMicStreamActive(false);

    // Pede ao SpeechRecognition para parar e descarregar a última palavra falada antes de fechar
    isFlushingPttReleaseRef.current = true;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }

    if (pttReleaseFlushTimerRef.current) {
      window.clearTimeout(pttReleaseFlushTimerRef.current);
    }
    pttReleaseFlushTimerRef.current = window.setTimeout(() => {
      finalizePttReleaseAndSend();
    }, 520);
  }, [
    alwaysListeningRef,
    finalizePttReleaseAndSend,
    isPttKeyPressedRef,
    setAlwaysListening,
    setIsPttKeyPressed,
    setMicStreamActive,
  ]);

  const handleToggleCoreListening = useCallback(() => {
    speechGenerationIdRef.current += 1;
    pendingStartupGreetingRef.current = null;

    // Se a esfera estiver LARANJA ('speaking', 'processing', 'critical') ou com fala presa ao clicar,
    // interrompe a fala imediatamente!
    if (
      isJarvisSpeakingRef.current ||
      voiceState === 'speaking' ||
      voiceState === 'processing' ||
      voiceState === 'critical'
    ) {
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
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      isJarvisSpeakingRef.current = false;
      if (activeSpeechDeadlineMsRef) {
        activeSpeechDeadlineMsRef.current = 0;
      }
      isProcessingCommandRef.current = false;
      setRealTtsAudioActive(false);
      if (pushToTalkModeRef.current) {
        setVoiceState('idle');
        return;
      }
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      setVoiceState('listening');
      startAudioAndVoiceEngine();
      return;
    }

    if (pushToTalkModeRef.current) {
      if (isPttKeyPressedRef.current) {
        stopPttHoldAndCommit();
      } else {
        startPttHold();
      }
      return;
    }

    if (
      alwaysListeningRef.current &&
      voiceState === 'listening' &&
      isRecognitionRunningRef.current
    ) {
      stopAudioAndVoiceEngine();
    } else {
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      startAudioAndVoiceEngine();
    }
  }, [
    activeSpeechDeadlineMsRef,
    activeTtsSourceRef,
    alwaysListeningRef,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    isPttKeyPressedRef,
    pendingStartupGreetingRef,
    pushToTalkModeRef,
    setAlwaysListening,
    setRealTtsAudioActive,
    setVoiceState,
    speakingSafetyTimerRef,
    speechGenerationIdRef,
    speechTailGuardTimerRef,
    startAudioAndVoiceEngine,
    startPttHold,
    stopAudioAndVoiceEngine,
    stopPttHoldAndCommit,
    voiceState,
  ]);

  const handleToggleAlwaysListening = useCallback(() => {
    const next = !alwaysListeningRef.current;
    if (next) {
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      startAudioAndVoiceEngine();
    } else {
      stopAudioAndVoiceEngine();
    }
  }, [
    alwaysListeningRef,
    setAlwaysListening,
    startAudioAndVoiceEngine,
    stopAudioAndVoiceEngine,
  ]);

  const handleVolumeLevelUpdate = useCallback(
    (amp: number) => {
      const nowMs = Date.now();
      if (
        amp >= 14 &&
        alwaysListeningRef.current &&
        !isJarvisSpeakingRef.current &&
        !isProcessingCommandRef.current
      ) {
        lastAudibleMicMsRef.current = nowMs;
      }
      if (amp > 0 && nowMs - lastMicAmpUiUpdateMsRef.current < 250) {
        return;
      }
      lastMicAmpUiUpdateMsRef.current = nowMs;
      setTelemetryMicAmpRef.current(amp);
    },
    [alwaysListeningRef, isJarvisSpeakingRef, isProcessingCommandRef]
  );

  // Auto-Cura imediata ao voltar para a aba / janela do J.A.R.V.I.S. + Watchdog de Microfone Ativo
  useEffect(() => {
    const healVoiceAndAudioOnWake = () => {
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      const nowMs = Date.now();
      const isActivelyPlayingBufferSource =
        activeTtsSourceRef.current !== null &&
        audioCtxRef.current !== null &&
        audioCtxRef.current.state === 'running';
      const effectiveSpeechDeadlineMs =
        activeSpeechDeadlineMsRef?.current &&
        activeSpeechDeadlineMsRef.current > lastSpeechStartMsRef.current
          ? activeSpeechDeadlineMsRef.current
          : lastSpeechStartMsRef.current +
            (isActivelyPlayingBufferSource ? 26000 : 12000);
      if (
        isJarvisSpeakingRef.current &&
        nowMs > effectiveSpeechDeadlineMs
      ) {
        isJarvisSpeakingRef.current = false;
        if (activeSpeechDeadlineMsRef) {
          activeSpeechDeadlineMsRef.current = 0;
        }
        setRealTtsAudioActive(false);
      }
      if (
        isProcessingCommandRef.current &&
        nowMs - lastCommandStartMsRef.current > 20000
      ) {
        isProcessingCommandRef.current = false;
      }
      // Se estiver em Modo Push-to-Talk e a tecla NÃO estiver premida, garante que o microfone permanece parado!
      if (pushToTalkModeRef.current && !isPttKeyPressedRef.current) {
        return;
      }
      if (
        alwaysListeningRef.current &&
        !isJarvisSpeakingRef.current &&
        !isProcessingCommandRef.current &&
        nowMs - lastSpeechEndMsRef.current >= 750
      ) {
        setVoiceState('listening');
        if (
          !isRecognitionRunningRef.current &&
          nowMs - lastRecognitionEndMsRef.current > 1200
        ) {
          if (!recognitionRef.current) {
            startAudioAndVoiceEngine();
          } else {
            try {
              recognitionRef.current.start();
              isRecognitionRunningRef.current = true;
            } catch (err: unknown) {
              const errMsg =
                err instanceof Error ? err.message : String(err || '');
              if (/already started/i.test(errMsg)) {
                isRecognitionRunningRef.current = true;
              } else {
                startAudioAndVoiceEngine();
              }
            }
          }
        } else if (
          isRecognitionRunningRef.current &&
          !liveTranscriptRef.current.trim() &&
          !accumulatedFinalRef.current.trim() &&
          !pendingInterimRef.current.trim() &&
          nowMs - lastAudibleMicMsRef.current > 3000 &&
          lastRecognitionEventMsRef.current > 0 &&
          lastAudibleMicMsRef.current >
            lastRecognitionEventMsRef.current + 12000 &&
          nowMs - lastRecognitionEventMsRef.current > 25000
        ) {
          // Auto-Refresh Anti-Zombie 100% Seguro (Só em Silêncio Absoluto e Buffers Vazios):
          // Se o microfone captou fala há alguns segundos, o socket do SpeechRecognition está mudo há > 25s
          // e neste instante o usuário já terminou de falar (silêncio > 3s e buffers vazios), ressuscita a sessão!
          lastRecognitionEventMsRef.current = nowMs;
          startAudioAndVoiceEngine();
        }
      }
    };

    const watchdogInterval = window.setInterval(healVoiceAndAudioOnWake, 3500);
    window.addEventListener('focus', healVoiceAndAudioOnWake);
    document.addEventListener('visibilitychange', healVoiceAndAudioOnWake);
    return () => {
      window.clearInterval(watchdogInterval);
      window.removeEventListener('focus', healVoiceAndAudioOnWake);
      document.removeEventListener('visibilitychange', healVoiceAndAudioOnWake);
    };
  }, [
    alwaysListeningRef,
    audioCtxRef,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    isPttKeyPressedRef,
    lastCommandStartMsRef,
    lastSpeechEndMsRef,
    lastSpeechStartMsRef,
    liveTranscriptRef,
    pushToTalkModeRef,
    setRealTtsAudioActive,
    setVoiceState,
    startAudioAndVoiceEngine,
  ]);

  // Cleanup completo do microfone e SpeechRecognition no desmonte (Zero Memory Leaks)
  useEffect(() => {
    return () => {
      if (restartTimeoutRef.current) {
        window.clearTimeout(restartTimeoutRef.current);
      }
      if (filteredPreviewTimerRef.current) {
        window.clearTimeout(filteredPreviewTimerRef.current);
      }
      if (interimCommitTimerRef.current) {
        window.clearTimeout(interimCommitTimerRef.current);
      }
      if (maxCommandCommitTimerRef.current) {
        window.clearTimeout(maxCommandCommitTimerRef.current);
      }
      if (pttReleaseFlushTimerRef.current) {
        window.clearTimeout(pttReleaseFlushTimerRef.current);
      }
      if (recognitionRef.current) {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (micSourceRef.current) {
        try {
          micSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        micSourceRef.current = null;
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  return {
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
  };
}
