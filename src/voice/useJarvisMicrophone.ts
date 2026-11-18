import React, { useRef, useEffect, useCallback } from 'react';
import { VoiceEngineState } from '../types/jarvisPtBr';
import {
  hasWakeWordPhonetic,
  stripLeadingWakeWord,
  normalizeWakeWordCommand,
  extractCommandFromLastWakeWord,
  checkIsEchoFromJarvisSpeakers,
} from './wakeWordFilter';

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
  isJarvisSpeakingRef: React.MutableRefObject<boolean>;
  isProcessingCommandRef: React.MutableRefObject<boolean>;
  lastSpokenJarvisTextRef: React.MutableRefObject<string>;
  lastSpeechStartMsRef: React.MutableRefObject<number>;
  lastSpeechEndMsRef: React.MutableRefObject<number>;
  lastCommandStartMsRef: React.MutableRefObject<number>;
  speakingSafetyTimerRef: React.MutableRefObject<number | null>;
  speechTailGuardTimerRef: React.MutableRefObject<number | null>;
  speechGenerationIdRef: React.MutableRefObject<number>;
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
  isJarvisSpeakingRef,
  isProcessingCommandRef,
  lastSpokenJarvisTextRef,
  lastSpeechStartMsRef,
  lastSpeechEndMsRef,
  lastCommandStartMsRef,
  speakingSafetyTimerRef,
  speechTailGuardTimerRef,
  speechGenerationIdRef,
  pendingStartupGreetingRef,
  queuedVoiceCommandRef,
  liveTranscriptRef,
  processUserCommandRef,
  getOrCreateAnalyser,
  triggerSubtitleBriefly,
}: UseJarvisMicrophoneParams) {
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const restartTimeoutRef = useRef<number | null>(null);
  const interimCommitTimerRef = useRef<number | null>(null);
  const maxCommandCommitTimerRef = useRef<number | null>(null);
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
  const lastAudibleMicMsRef = useRef<number>(0);
  const lastMicAmpUiUpdateMsRef = useRef<number>(0);

  // Refs estáveis para funções externas para que startAudioAndVoiceEngine nunca recrie instâncias à toa
  const getOrCreateAnalyserRef = useRef(getOrCreateAnalyser);
  getOrCreateAnalyserRef.current = getOrCreateAnalyser;
  const triggerSubtitleBrieflyRef = useRef(triggerSubtitleBriefly);
  triggerSubtitleBrieflyRef.current = triggerSubtitleBriefly;
  const setTelemetryMicAmpRef = useRef(setTelemetryMicAmp);
  setTelemetryMicAmpRef.current = setTelemetryMicAmp;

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
      if (!wakeWordOnlyRef.current) return true;
      if (hasWakeWordPhonetic(text)) return true;
      if (Date.now() < activeConversationUntilRef.current) return true;
      return false;
    },
    [wakeWordOnlyRef]
  );

  // Inicializa Microfone (Singleton AudioContext/AnalyserNode) + Reconhecimento de Voz Contínuo Seguro
  const startAudioAndVoiceEngine = useCallback(async () => {
    if (!micStreamRef.current && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        micStreamRef.current = stream;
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

      accumulatedFinalRef.current = '';
      pendingInterimRef.current = '';
      lastDraftTextRef.current = '';
      // Fecha imediatamente a janela pós-wake-word ao despachar o comando para a TV nunca sequestrar a escuta seguinte!
      activeConversationUntilRef.current = 0;
      setLiveTranscript('');

      if (!rawCombined || isJarvisSpeakingRef.current) return;

      const slicedFromWakeWord = hasWakeWordPhonetic(rawCombined)
        ? extractCommandFromLastWakeWord(rawCombined) || rawCombined
        : rawCombined;

      if (
        slicedFromWakeWord &&
        (!wakeWordOnlyRef.current || hasWakeWordPhonetic(slicedFromWakeWord))
      ) {
        const normalizedSentence = normalizeWakeWordCommand(slicedFromWakeWord);
        // Limita a no máximo 18 palavras para cortar eventual cauda da TV em ambiente ruidoso
        const cappedSentence = normalizedSentence
          .split(/\s+/)
          .slice(0, 18)
          .join(' ');
        processUserCommandRef.current?.(cappedSentence, true);
      }
    };

    recognition.onresult = (event: unknown) => {
      if (!alwaysListeningRef.current) return;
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
      // Bloqueia 100% qualquer transcrição durante a fala do Jarvis E durante os 750ms de Tail Guard pós-fala,
      // limpando os buffers para que a cauda acústica das caixas de som nunca fique guardada em segundo plano!
      if (
        isJarvisSpeakingRef.current ||
        Date.now() - lastSpeechEndMsRef.current < 750
      ) {
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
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

      const nowChunkMs = Date.now();

      // Tratamento cirúrgico de blocos finalizados (isFinal):
      // NUNCA acumula conversa de TV/ambiente sem "Jarvis", evitando o parágrafo infinito de 100+ palavras!
      if (finalChunk.trim()) {
        if (isEchoFromJarvisSpeakers(finalChunk)) {
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          lastDraftTextRef.current = '';
          activeConversationUntilRef.current = 0;
          setLiveTranscript('');
          return;
        }

        if (hasWakeWordPhonetic(finalChunk)) {
          // Corta 100% do que a TV falou ANTES da última ocorrência de "Jarvis" (ou homófono PT-PT)!
          const slicedFinal =
            extractCommandFromLastWakeWord(finalChunk) || finalChunk.trim();
          accumulatedFinalRef.current = slicedFinal;
          lastAccumulatedChunkMsRef.current = nowChunkMs;
          activeConversationUntilRef.current = Math.max(
            activeConversationUntilRef.current,
            nowChunkMs + 4500
          );
        } else if (
          !wakeWordOnlyRef.current ||
          hasWakeWordPhonetic(accumulatedFinalRef.current) ||
          nowChunkMs < activeConversationUntilRef.current
        ) {
          // O utilizador disse "Jarvis" há menos de 4,5s e agora completou a frase no bloco seguinte
          const basePrefix =
            accumulatedFinalRef.current ||
            (wakeWordOnlyRef.current ? 'Jarvis' : '');
          const combinedWords = [basePrefix, finalChunk.trim()]
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
            .split(/\s+/)
            .slice(0, 18)
            .join(' ');
          accumulatedFinalRef.current = combinedWords;
          lastAccumulatedChunkMsRef.current = nowChunkMs;
        } else {
          // Fala de fundo / TV sem wake word: descarta imediatamente do acumulador!
          accumulatedFinalRef.current = '';
        }
      }

      // Tratamento cirúrgico do bloco interim: se "Jarvis" apareceu no meio da fala da TV,
      // corta tudo o que veio antes de "Jarvis" imediatamente!
      if (interim.trim()) {
        if (hasWakeWordPhonetic(interim)) {
          const slicedInterim =
            extractCommandFromLastWakeWord(interim) || interim.trim();
          if (!hasWakeWordPhonetic(accumulatedFinalRef.current)) {
            accumulatedFinalRef.current = '';
          }
          pendingInterimRef.current = slicedInterim;
          activeConversationUntilRef.current = Math.max(
            activeConversationUntilRef.current,
            nowChunkMs + 4500
          );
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

      // Isola sempre a partir da última wake word ("Jarvis" ou homófono PT-PT)
      const fullDraft = hasWakeWordPhonetic(rawCombinedDraft)
        ? extractCommandFromLastWakeWord(rawCombinedDraft) || rawCombinedDraft
        : rawCombinedDraft;

      // Exibe na legenda o comando válido em tempo real (normalizando homófonos PT-PT para "Jarvis")
      const displayDraft = normalizeWakeWordCommand(fullDraft);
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

      const cleanAscii = fullDraft
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();

      // Verifica se o utilizador disse APENAS "Jarvis" OU se parou no meio de uma frase incompleta ("Jarvis abre o jogo...")
      const wordsBeyondWakeWord = stripLeadingWakeWord(fullDraft).replace(
        /[^a-zA-ZÀ-ÿ0-9]/g,
        ''
      );

      const isIncompleteCommandTail =
        /\b(abrir|abre|abra|iniciar|inicia|jogar|joga|executar|executa|rodar|roda|fechar|fecha)(?:\s+(?:o|a|os|as|um|uma|meu|minha))?(?:\s+(?:jogo|game|programa|aplicativo|app|pasta))?$/i.test(
          cleanAscii
        );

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
      if (
        !interimCommitTimerRef.current &&
        (accumulatedFinalRef.current.trim() ||
          pendingInterimRef.current.trim()) &&
        !isJarvisSpeakingRef.current &&
        Date.now() - lastSpeechEndMsRef.current >= 750
      ) {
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
        activeConversationUntilRef.current = 0;
        setLiveTranscript('');
        if (leftover && !isEchoFromJarvisSpeakers(leftover)) {
          const slicedLeftover = hasWakeWordPhonetic(leftover)
            ? extractCommandFromLastWakeWord(leftover) || leftover
            : leftover;
          if (
            slicedLeftover &&
            (!wakeWordOnlyRef.current || hasWakeWordPhonetic(slicedLeftover))
          ) {
            processUserCommandRef.current?.(
              normalizeWakeWordCommand(slicedLeftover)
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
    isEchoFromJarvisSpeakers,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    isWakeWordOrFollowUpActive,
    lastSpeechEndMsRef,
    lastSpeechStartMsRef,
    processUserCommandRef,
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
    setRealTtsAudioActive(false);
    setVoiceState('idle');
  }, [
    activeTtsSourceRef,
    alwaysListeningRef,
    isJarvisSpeakingRef,
    pendingStartupGreetingRef,
    queuedVoiceCommandRef,
    setAlwaysListening,
    setLiveTranscript,
    setMicStreamActive,
    setRealTtsAudioActive,
    setVoiceState,
    speakingSafetyTimerRef,
    speechGenerationIdRef,
    speechTailGuardTimerRef,
  ]);

  const handleToggleCoreListening = useCallback(() => {
    speechGenerationIdRef.current += 1;
    pendingStartupGreetingRef.current = null;

    // Se a esfera estiver LARANJA ('speaking', 'processing', 'critical') ou com fala presa ao clicar,
    // interrompe a fala imediatamente e já restaura o modo 'listening' (Ciano) no MESMO clique!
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
      isProcessingCommandRef.current = false;
      setRealTtsAudioActive(false);
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      setVoiceState('listening');
      startAudioAndVoiceEngine();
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
    activeTtsSourceRef,
    alwaysListeningRef,
    isJarvisSpeakingRef,
    isProcessingCommandRef,
    pendingStartupGreetingRef,
    setAlwaysListening,
    setRealTtsAudioActive,
    setVoiceState,
    speakingSafetyTimerRef,
    speechGenerationIdRef,
    speechTailGuardTimerRef,
    startAudioAndVoiceEngine,
    stopAudioAndVoiceEngine,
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
      if (
        isJarvisSpeakingRef.current &&
        nowMs - lastSpeechStartMsRef.current > 10000
      ) {
        isJarvisSpeakingRef.current = false;
        setRealTtsAudioActive(false);
      }
      if (
        isProcessingCommandRef.current &&
        nowMs - lastCommandStartMsRef.current > 20000
      ) {
        isProcessingCommandRef.current = false;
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
    lastCommandStartMsRef,
    lastSpeechEndMsRef,
    lastSpeechStartMsRef,
    liveTranscriptRef,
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
    handleToggleCoreListening,
    handleToggleAlwaysListening,
    handleVolumeLevelUpdate,
  };
}
