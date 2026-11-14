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
} from 'lucide-react';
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
import { StarkAudioReactorCanvas } from './components/StarkAudioReactorCanvas';
import { LeftHudWing, LeftWingTab } from './components/LeftHudWing';
import { RightHudWing } from './components/RightHudWing';
import { LocalBridgeModal } from './components/LocalBridgeModal';
import { ElevenLabsVoiceModal } from './components/ElevenLabsVoiceModal';

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

const STORAGE_KEY_CATALOG = 'stark_hud_catalog_v3';
const STORAGE_KEY_MEMORIES = 'stark_hud_evolutionary_memory_v1';

export default function App() {
  // 1. ESTADO PADRÃO: TELA 100% LIMPA (MODO PURO J.A.R.V.I.S. / FURTIVO)
  const [hudVisible, setHudVisible] = useState<boolean>(false);
  const [onDemandWing, setOnDemandWing] = useState<'none' | 'left' | 'right'>(
    'none'
  );
  const [leftTabOverride, setLeftTabOverride] =
    useState<LeftWingTab>('routines');
  const [subtitleVisible, setSubtitleVisible] = useState<boolean>(false);

  // Configuração de Voz Neural ElevenLabs + Estado de Áudio Real na Esfera
  const [elevenLabsConfig, setElevenLabsConfig] =
    useState<ElevenLabsVoiceConfig>(() => loadElevenLabsConfig());
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState<boolean>(false);
  const [realTtsAudioActive, setRealTtsAudioActive] = useState<boolean>(false);

  const [clockStr, setClockStr] = useState<string>('14:00:00');
  const [dateStr, setDateStr] = useState<string>('SEX // 13 NOV 2026');
  const [telemetry, setTelemetry] = useState({
    cpu: 12,
    ram: 38,
    micAmp: 4,
    isNativeWindows: false,
  });

  const [ecoMode, setEcoMode] = useState<boolean>(true);
  const [wakeWordOnly, setWakeWordOnly] = useState<boolean>(true);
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
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return INITIAL_QUICK_LAUNCH_ITEMS;
  });
  const [routines] = useState<PcRoutine[]>(INITIAL_ROUTINES);
  const [memories, setMemories] = useState<EvolutionaryMemoryItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_MEMORIES);
      if (saved) return JSON.parse(saved);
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
  const [timers, setTimers] = useState<HudTimer[]>(INITIAL_TIMERS);
  const [tasks, setTasks] = useState<HudTask[]>(INITIAL_TASKS);

  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_CHAT_HISTORY);
  const [logs, setLogs] = useState<SystemLogEntry[]>(INITIAL_SYSTEM_LOGS);
  const [voiceState, setVoiceState] = useState<VoiceEngineState>('idle');
  const [alwaysListening, setAlwaysListening] = useState<boolean>(false);
  const [micStreamActive, setMicStreamActive] = useState<boolean>(false);
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(true);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [lastSpokenText, setLastSpokenText] = useState<string>('');
  const [commandInput, setCommandInput] = useState<string>('');

  const [bridgeOnline, setBridgeOnline] = useState<boolean>(false);
  const [isBridgeModalOpen, setIsBridgeModalOpen] = useState<boolean>(false);

  // Singleton Refs para Áudio, Reconhecimento de Voz, Anti-Eco e Lock Anti-429
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const activeTtsSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const restartTimeoutRef = useRef<number | null>(null);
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
  const isNativeWindowsRef = useRef<boolean>(telemetry.isNativeWindows);
  isNativeWindowsRef.current = telemetry.isNativeWindows;
  const hudVisibleRef = useRef<boolean>(hudVisible);
  hudVisibleRef.current = hudVisible;
  const elevenLabsConfigRef = useRef<ElevenLabsVoiceConfig>(elevenLabsConfig);
  elevenLabsConfigRef.current = elevenLabsConfig;
  const interimCommitTimerRef = useRef<number | null>(null);
  const pendingInterimRef = useRef<string>('');
  const accumulatedFinalRef = useRef<string>('');
  const autoFullscreenTriggeredRef = useRef<boolean>(false);
  const speakingSafetyTimerRef = useRef<number | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  // Janela de conversa ativa de 15 segundos após o J.A.R.V.I.S. falar (permite responder sem repetir "Jarvis" a cada frase)
  const activeConversationUntilRef = useRef<number>(0);

  const hasWakeWordPhonetic = useCallback((text: string): boolean => {
    const norm = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    return /\b(jarvis|jarves|javes|javis|jarvi|djarvis|charvis|iarvis|gervis)\b/.test(
      norm
    );
  }, []);

  const isWakeWordOrFollowUpActive = useCallback(
    (text: string): boolean => {
      if (!wakeWordOnlyRef.current) return true;
      if (hasWakeWordPhonetic(text)) return true;
      if (Date.now() < activeConversationUntilRef.current) return true;
      return false;
    },
    [hasWakeWordPhonetic]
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

  // Carrega estado persistido em disco (jarvis-memory.json) ao iniciar
  useEffect(() => {
    fetch('/api/jarvis/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((disk) => {
        if (!disk) return;
        if (Array.isArray(disk.memories) && disk.memories.length > 0) {
          setMemories(disk.memories);
        }
        if (Array.isArray(disk.tasks) && disk.tasks.length > 0) {
          setTasks(disk.tasks);
        }
        if (Array.isArray(disk.items) && disk.items.length > 0) {
          setItems(disk.items);
        }
      })
      .catch(() => {});
  }, []);

  // Salva no localStorage + sincroniza com arquivo local jarvis-memory.json
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(items));
      localStorage.setItem(STORAGE_KEY_MEMORIES, JSON.stringify(memories));
    } catch {
      // ignore
    }
    const syncTimer = window.setTimeout(() => {
      fetch('/api/jarvis/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memories, tasks, items }),
      }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(syncTimer);
  }, [items, memories, tasks]);

  // Cleanup completo no desmonte do componente (Zero Memory Leaks)
  useEffect(() => {
    return () => {
      if (restartTimeoutRef.current) {
        window.clearTimeout(restartTimeoutRef.current);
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
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Relógio a cada 1s e Telemetria Real a cada 3.5s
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

    const fetchTelemetry = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/jarvis/telemetry');
        if (res.ok) {
          const data = await res.json();
          setTelemetry((prev) => ({
            ...prev,
            cpu: data.cpuPct ?? prev.cpu,
            ram: data.ramPct ?? prev.ram,
            isNativeWindows: Boolean(data.isNativeWindows),
          }));
        }
      } catch {
        // ignore
      }
    };
    fetchTelemetry();
    const telemetryTimer = setInterval(fetchTelemetry, 3500);

    return () => {
      clearInterval(clockTimer);
      clearInterval(telemetryTimer);
    };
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

  useEffect(() => {
    const timerInterval = setInterval(() => {
      setTimers((prev) => {
        if (!prev.some((t) => t.running && !t.completed)) return prev;
        return prev.map((tm) => {
          if (!tm.running || tm.completed) return tm;
          if (tm.remainingSeconds <= 1) {
            playStarkAlarm();
            return {
              ...tm,
              remainingSeconds: 0,
              running: false,
              completed: true,
            };
          }
          return { ...tm, remainingSeconds: tm.remainingSeconds - 1 };
        });
      });
    }, 1000);
    return () => clearInterval(timerInterval);
  }, [playStarkAlarm]);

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

  // Verifica se a Ponte 3001 está ativa (com timeout curto de 900ms)
  const checkLocalBridge = useCallback(async () => {
    const t0 = performance.now();
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 900);
      const res = await fetch('http://localhost:3001/status', {
        signal: ctrl.signal,
      });
      window.clearTimeout(timer);
      if (res.ok) {
        setBridgeOnline(true);
        appendLog(
          'BRIDGE',
          'BRIDGE.HANDSHAKE(3001) -> ONLINE',
          'Ponte Local Windows conectada na porta 3001.',
          Math.round(performance.now() - t0)
        );
        return true;
      }
    } catch {
      setBridgeOnline(false);
    }
    return false;
  }, [appendLog]);

  useEffect(() => {
    checkLocalBridge();
  }, [checkLocalBridge]);

  // ============================================================================
  // MOTOR DE VOZ PRINCIPAL: ELEVENLABS NEURAL TTS (COM CACHE + ANALYSER REAL)
  // E FALLBACK AUTOMÁTICO PARA SPEECHSYNTHESIS CASO SEM CHAVE / SEM CRÉDITOS
  // ============================================================================
  const speakWithJarvis = useCallback(
    async (text: string, overrideConfig?: ElevenLabsVoiceConfig) => {
      const cleanText = text.trim();
      if (!cleanText) return;

      setLastSpokenText(cleanText);
      triggerSubtitleBriefly(7000);

      if (!ttsEnabled) {
        setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
        return;
      }

      // Trava Anti-Eco: Pausa o reconhecimento de voz antes de iniciar qualquer fala
      isJarvisSpeakingRef.current = true;
      if (recognitionRef.current) {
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
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }

      // Watchdog de segurança para o microfone nunca ficar preso bloqueado
      if (speakingSafetyTimerRef.current) {
        window.clearTimeout(speakingSafetyTimerRef.current);
      }
      speakingSafetyTimerRef.current = window.setTimeout(() => {
        if (isJarvisSpeakingRef.current) {
          isJarvisSpeakingRef.current = false;
          setRealTtsAudioActive(false);
          if (alwaysListeningRef.current && recognitionRef.current) {
            try {
              recognitionRef.current.start();
              setVoiceState('listening');
            } catch {
              // ignore
            }
          }
        }
      }, 9000);

      const resumeListeningAfterSpeech = () => {
        if (speakingSafetyTimerRef.current) {
          window.clearTimeout(speakingSafetyTimerRef.current);
          speakingSafetyTimerRef.current = null;
        }
        isJarvisSpeakingRef.current = false;
        setRealTtsAudioActive(false);
        // Abre uma janela de 12 segundos de conversa contínua após o J.A.R.V.I.S. responder,
        // para que o usuário possa responder ou corrigir sem repetir "Jarvis" imediatamente!
        activeConversationUntilRef.current = Date.now() + 12000;
        triggerSubtitleBriefly(4000);
        if (alwaysListeningRef.current && recognitionRef.current) {
          if (restartTimeoutRef.current) {
            window.clearTimeout(restartTimeoutRef.current);
          }
          restartTimeoutRef.current = window.setTimeout(() => {
            try {
              recognitionRef.current?.start();
              setVoiceState('listening');
            } catch {
              setVoiceState('idle');
            }
          }, 75);
        } else {
          setVoiceState('idle');
        }
      };

      const cfg = overrideConfig || elevenLabsConfigRef.current;

      // 1. Tentativa Primária: ElevenLabs Neural TTS (com Cache em Memória/IndexedDB e sincronia real no AnalyserNode)
      if (cfg.enabled && cfg.apiKey.trim()) {
        const t0 = performance.now();
        try {
          const { blob, fromCache } = await synthesizeElevenLabsSpeechBlob(
            cleanText,
            cfg
          );
          const audioNodes = getOrCreateAnalyser();
          if (audioNodes) {
            appendLog(
              'INFO',
              fromCache
                ? 'ELEVENLABS.CACHE_HIT(0ms)'
                : `ELEVENLABS.STREAM(${cfg.modelId})`,
              fromCache
                ? `Reproduzido do cache instantâneo (0 créditos gastos): "${cleanText.slice(0, 48)}..."`
                : `Voz neural sincronizada ao AnalyserNode em ${Math.round(performance.now() - t0)}ms.`,
              fromCache ? 0 : Math.round(performance.now() - t0)
            );

            const sourceNode = await playBlobThroughAnalyser(
              blob,
              audioNodes.ctx,
              audioNodes.analyser,
              () => {
                setRealTtsAudioActive(true);
                setSubtitleVisible(true);
                setVoiceState('speaking');
              },
              () => {
                activeTtsSourceRef.current = null;
                resumeListeningAfterSpeech();
              }
            );
            activeTtsSourceRef.current = sourceNode;
            return;
          }
        } catch (err: unknown) {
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

      // 2. Fallback Automático: Sintetizador Nativo do Navegador (window.speechSynthesis)
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resumeListeningAfterSpeech();
        return;
      }

      try {
        setRealTtsAudioActive(false);
        const utter = new SpeechSynthesisUtterance(cleanText);
        utter.lang = 'pt-BR';
        utter.rate = 1.08;
        utter.pitch = 0.95;

        const voices = window.speechSynthesis.getVoices();
        const ptVoice =
          voices.find(
            (v) =>
              v.lang.toLowerCase().includes('pt-br') &&
              (v.name.toLowerCase().includes('natural') ||
                v.name.toLowerCase().includes('google') ||
                v.name.toLowerCase().includes('antonio') ||
                v.name.toLowerCase().includes('daniel'))
          ) || voices.find((v) => v.lang.toLowerCase().includes('pt'));

        if (ptVoice) utter.voice = ptVoice;

        utter.onstart = () => {
          setSubtitleVisible(true);
          setVoiceState('speaking');
        };
        utter.onend = resumeListeningAfterSpeech;
        utter.onerror = resumeListeningAfterSpeech;

        window.speechSynthesis.speak(utter);
      } catch {
        resumeListeningAfterSpeech();
      }
    },
    [ttsEnabled, getOrCreateAnalyser, appendLog, triggerSubtitleBriefly]
  );

  // Executa comandos no Windows (sempre tenta primeiro o servidor local /api/jarvis/execute-native)
  const executeOnWindows = useCallback(
    async (
      name: string,
      category: 'game' | 'app' | 'folder',
      targetPath: string,
      itemId?: string
    ): Promise<FunctionCallRecord> => {
      const now = new Date().toTimeString().slice(0, 8);
      const t0 = performance.now();

      try {
        const nativeRes = await fetch('/api/jarvis/execute-native', {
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
        // fallback para ponte 3001
      }

      const winCmd =
        category === 'folder'
          ? `explorer.exe "${targetPath}"`
          : `start "" "${targetPath}"`;

      if (bridgeOnline) {
        try {
          const ctrl = new AbortController();
          const timer = window.setTimeout(() => ctrl.abort(), 900);
          const res = await fetch('http://localhost:3001/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ itemId, name, category, targetPath }),
            signal: ctrl.signal,
          });
          window.clearTimeout(timer);
          if (res.ok) {
            appendLog(
              'BRIDGE',
              winCmd,
              `Executado via Ponte 3001: ${name}`,
              Math.round(performance.now() - t0)
            );
            return {
              id: `fc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              name: 'executarComandoPC',
              args: { alvo: name, tipo: category, caminho: targetPath },
              windowsCommand: winCmd,
              executionMode: 'bridge_real',
              status: 'sucesso',
              timestamp: now,
            };
          }
        } catch {
          setBridgeOnline(false);
        }
      }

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
    [bridgeOnline, appendLog]
  );

  // ============================================================================
  // ROTEADOR LOCAL INTELIGENTE (0ms DE LATÊNCIA / ZERO CONSUMO DE COTA GEMINI)
  // ============================================================================
  const tryLocalVoiceAndSystemRouter = useCallback(
    async (rawText: string): Promise<boolean> => {
      const now = new Date().toTimeString().slice(0, 8);

      // Normalizador Fonético (PT-PT e PT-BR) para entender de primeira qualquer pronúncia!
      const norm = rawText
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/^(?:ei\s+|oi\s+|ola\s+|fala\s+|ok\s+)?(?:jarvis|jarves|javes|javis|jarvi|djarvis|charvis|iarvis|gervis)[,.\s!]*/i, '')
        .replace(/\b(jarvis|jarves|javes|javis|jarvi|djarvis)\b/gi, '')
        .replace(/\bf[\s.]*p[\s.]*s\b/g, 'fps')
        .replace(/\b(efps|efe pe esse|efepeesse|frames|frame rate|taxa de quadros|contador da nvidia|contador de quadros)\b/g, 'fps')
        .replace(/\b(ark raiders|arque raiders|arc riders|ark riders|arque riders|arc raider|ark raider)\b/g, 'arc raiders')
        .replace(/\b(f\s*1\s*25|f125|formula\s*1\s*25|f1\s*2025)\b/g, 'f1 25')
        .replace(/[?!.,;:]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const pickCasual = (options: string[]): string =>
        options[Math.floor(Math.random() * options.length)];

      const replyAndRecord = (
        reply: string,
        calls: FunctionCallRecord[] = []
      ) => {
        setMessages((prev) => [
          {
            id: `j-loc-${Date.now()}`,
            sender: 'jarvis',
            text: reply,
            timestamp: now,
            functionCalls: calls,
          },
          ...prev,
        ]);
        speakWithJarvis(reply);
      };

      // 0. CONFIGURAR VOZ ELEVENLABS POR COMANDO DE VOZ
      if (
        /\b(configurar voz|configuracao de voz|mudar voz|trocar voz|voz da elevenlabs|elevenlabs)\b/.test(
          norm
        )
      ) {
        setIsVoiceModalOpen(true);
        replyAndRecord(
          'Claro! Já abri aqui o painel da ElevenLabs para ajustares a minha voz.'
        );
        return true;
      }

      // 1. OVERLAY DE FPS E PAINEL DA NVIDIA (PRIORIDADE MÁXIMA - REAGE NA 1ª TENTATIVA)
      if (
        /\b(fps|mostrar fps|esconder fps|esconde o fps|esconde fps|ocultar fps|tirar fps|tira o fps|tira fps|desligar fps|desliga o fps|ligar fps|liga o fps|mete o fps|poe o fps|por fps|contador de fps|desempenho da nvidia|telemetria da nvidia|overlay de fps|alt r)\b/.test(
          norm
        )
      ) {
        const t0 = performance.now();
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'nvidia_fps', param: 'Alt+R' }),
        }).catch(() => {});
        const elapsed = Math.round(performance.now() - t0);
        appendLog(
          'BRIDGE',
          'WIN32.USER32_KEYBD_EVENT(ALT+R)',
          'Overlay de FPS / Desempenho NVIDIA alternado via hardware ScanCode',
          elapsed
        );
        const isHiding = /\b(esconder|esconde|ocultar|oculta|tirar|tira|desligar|desliga|fechar|fecha)\b/.test(
          norm
        );
        replyAndRecord(
          isHiding
            ? pickCasual([
                'Pronto, já tirei o contador de FPS da tua tela.',
                'Feito! Contador de FPS escondido.',
                'Deixa comigo, já ocultei o FPS da NVIDIA.',
              ])
            : pickCasual([
                'Pronto! Já ativei o contador de FPS da NVIDIA na tela.',
                'Feito, chefe! Contador de FPS na tela.',
                'Na hora! Já alternei o medidor de FPS pra ti.',
              ])
        );
        return true;
      }

      if (
        /\b(overlay da nvidia|painel da nvidia|nvidia app|geforce experience|abrir overlay nvidia|abrir nvidia|alt z)\b/.test(
          norm
        )
      ) {
        const t0 = performance.now();
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'nvidia_overlay', param: 'Alt+Z' }),
        }).catch(() => {});
        const elapsed = Math.round(performance.now() - t0);
        appendLog(
          'BRIDGE',
          'WIN32.USER32_KEYBD_EVENT(ALT+Z)',
          'Painel principal NVIDIA Overlay alternado via hardware ScanCode',
          elapsed
        );
        replyAndRecord(
          pickCasual([
            'Pronto, já abri o painel principal da NVIDIA.',
            'Deixa comigo! Overlay da NVIDIA aberto na tela.',
          ])
        );
        return true;
      }

      if (
        /\b(gravar tela|iniciar gravacao|parar gravacao|gravar jogo|gravar pela nvidia|alt f9)\b/.test(
          norm
        )
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'nvidia_record', param: 'Alt+F9' }),
        }).catch(() => {});
        appendLog(
          'BRIDGE',
          'WIN32.USER32_KEYBD_EVENT(ALT+F9)',
          'Gravação de vídeo NVIDIA ShadowPlay alternada',
          12
        );
        replyAndRecord('Feito! Já alternei a gravação de vídeo da NVIDIA.');
        return true;
      }

      if (
        /\b(salvar replay|salvar clipe|replay instantaneo|gravar ultimos minutos|alt f10)\b/.test(
          norm
        )
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'nvidia_replay', param: 'Alt+F10' }),
        }).catch(() => {});
        appendLog(
          'BRIDGE',
          'WIN32.USER32_KEYBD_EVENT(ALT+F10)',
          'Replay Instantâneo NVIDIA salvo',
          12
        );
        replyAndRecord('Boa jogada! Já salvei o clipe do replay da NVIDIA.');
        return true;
      }

      // 1.9 TELA CHEIA / ECRÃ INTEIRO POR VOZ ("tela cheia", "modo tela cheia", "sair da tela cheia")
      if (
        /\b(tela cheia|ecra inteiro|modo tela cheia|maximizar tela|sair da tela cheia)\b/.test(
          norm
        )
      ) {
        handleToggleFullscreen();
        replyAndRecord(
          norm.includes('sair')
            ? 'Pronto, chefe! Saí do modo de ecrã inteiro.'
            : 'Modo de ecrã inteiro ativado, chefe!'
        );
        return true;
      }

      // 2. MOSTRAR HUD COMPLETO ("mostrar HUD", "abrir HUD", "mostrar interface", "modo tático")
      if (
        /\b(mostrar|mostra|abrir|abre|abra|ativar|ativa|ligar|liga|exibir|exibe)\s+(o\s+|a\s+)?(hud|interface|tudo|painel completo|visor)\b/.test(
          norm
        ) ||
        /\b(modo tatico|interface tatica|hud completo)\b/.test(norm)
      ) {
        setHudVisible(true);
        setOnDemandWing('none');
        appendLog(
          'INFO',
          'HUD.SET_MODE("TACTICAL_FULL")',
          'Interface tática completa ativada em 0ms.',
          1
        );
        replyAndRecord(
          pickCasual([
            'Pronto, já coloquei todos os painéis aqui na tela.',
            'Feito! Interface completa aberta pra ti.',
          ])
        );
        return true;
      }

      // 3. OCULTAR HUD / MODO FURTIVO ("ocultar HUD", "esconder HUD", "limpar tela", "modo furtivo")
      if (
        /\b(ocultar|oculta|esconder|esconde|fechar|fecha|desativar|desativa|recolher|recolhe|tirar|tira)\s+(o\s+|a\s+)?(hud|interface|tudo|visor)\b/.test(
          norm
        ) ||
        /\b(limpar tela|limpa a tela|modo furtivo|modo minimalista|apenas a esfera|so a esfera)\b/.test(
          norm
        )
      ) {
        setHudVisible(false);
        setOnDemandWing('none');
        appendLog(
          'INFO',
          'HUD.SET_MODE("STEALTH_PURE")',
          'Modo Furtivo ativado (apenas esfera central).',
          1
        );
        replyAndRecord(
          pickCasual([
            'Tela limpa! Fiquei só aqui no centro.',
            'Pronto, já recolhi tudo para não atrapalhar a tua visão.',
          ])
        );
        return true;
      }

      // 4. FECHAR PAINEL FLUTUANTE SOB DEMANDA ("fechar painel", "ocultar painel")
      if (
        /\b(fechar|fecha|ocultar|oculta|esconder|esconde|recolher|recolhe)\s+(o\s+)?(painel|janela|aba)\b/.test(
          norm
        )
      ) {
        setOnDemandWing('none');
        replyAndRecord('Pronto, painel fechado.');
        return true;
      }

      // 5. ABERTURA INTELIGENTE SOB DEMANDA (Painel Específico mantendo o resto oculto)
      if (
        /\b(mostra|mostrar|exibir|ver|abrir|abre)\s+(as\s+|os\s+|minhas\s+|meus\s+)?(rotinas|jogos|games|apps|aplicativos|programas|pastas|diretorios|memorias|memoria|tarefas|timers|cronometros)\b/.test(
          norm
        )
      ) {
        let targetTab: LeftWingTab = 'routines';
        let label = 'rotinas';
        if (norm.includes('jogo') || norm.includes('game')) {
          targetTab = 'game';
          label = 'jogos';
        } else if (
          norm.includes('app') ||
          norm.includes('aplicativo') ||
          norm.includes('programa')
        ) {
          targetTab = 'app';
          label = 'aplicativos';
        } else if (norm.includes('pasta') || norm.includes('diretorio')) {
          targetTab = 'folder';
          label = 'pastas';
        } else if (norm.includes('memoria')) {
          targetTab = 'memory';
          label = 'memória evolutiva';
        }
        setLeftTabOverride(targetTab);
        if (!hudVisibleRef.current) {
          setOnDemandWing('left');
        }
        replyAndRecord(`Aqui tens a tua lista de ${label}, chefe.`);
        return true;
      }

      if (
        /\b(mostra|mostrar|abrir|abre|ver)\s+(o\s+)?(roteiro|codigo|resultado|painel lateral|projecao)\b/.test(
          norm
        )
      ) {
        if (!hudVisibleRef.current) {
          setOnDemandWing('right');
        }
        replyAndRecord('Claro, já abri o painel lateral.');
        return true;
      }

      // 5.5 FECHAR QUALQUER JOGO, PROGRAMA, PASTA OU JANELA/SITE ABERTO NO WINDOWS ("fechar F1 25", "fechar YouTube", "fechar OBS", "encerrar programa")
      if (
        /\b(fechar|fecha|feche|encerrar|encerra|encerre|sair|sai|desligar|desliga|terminar|termina|matar|mata)\b/.test(
          norm
        ) &&
        !/\b(hud|interface|painel|fps|overlay|gravacao|som|volume|pc|computador|sistema|windows|maquina)\b/.test(
          norm
        )
      ) {
        const closeTarget = norm
          .replace(
            /^(?:por favor|chefe|podes|pode|consegue|quero que)?[\s,.!]*/i,
            ''
          )
          .replace(
            /^(?:fechar|fecha me|fecha|feche|encerrar|encerra|encerre|sair|sai|desligar|desliga|terminar|termina|matar|mata)\s+/i,
            ''
          )
          .replace(
            /^(?:para mim\s+|pra mim\s+|me\s+)?(?:do\s+|da\s+|de\s+|o\s+|a\s+|os\s+|as\s+|este\s+|esta\s+|esse\s+|essa\s+)?(?:jogo\s+|game\s+|programa\s+|aplicativo\s+|aplicacao\s+|app\s+|janela\s+|aba\s+)?(?:do\s+|da\s+|de\s+|chamado\s+)?/i,
            ''
          )
          .replace(
            /\s+(?:no meu pc|no computador|no windows|por favor|agora|chefe)$/i,
            ''
          )
          .trim();

        const queryToSend =
          closeTarget && closeTarget.length >= 2
            ? closeTarget
            : /\b(jogo|game)\b/.test(norm)
            ? 'jogo'
            : 'programa';

        if (queryToSend) {
          try {
            const t0 = performance.now();
            const closeRes = await fetch('/api/jarvis/smart-close', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ query: queryToSend }),
            });
            const closeData = await closeRes.json();
            const elapsed = Math.round(performance.now() - t0);

            if (closeData && closeData.ok) {
              const rec: FunctionCallRecord = {
                id: `fc-close-${Date.now()}`,
                name: 'controlarSistemaWindows',
                args: {
                  operacao: 'fechar_programa',
                  parametro: closeData.closedName || queryToSend,
                },
                windowsCommand:
                  closeData.command || `taskkill /F /IM "${queryToSend}" /T`,
                executionMode: closeData.nativeExecuted
                  ? 'nativo_pc'
                  : 'simulacao_web',
                status: 'sucesso',
                timestamp: now,
              };
              appendLog(
                'BRIDGE',
                `WIN32.SMART_CLOSE("${closeData.closedName || queryToSend}")`,
                `Encerrar no Windows: ${closeData.command || queryToSend}`,
                elapsed
              );
              replyAndRecord(
                closeData.spokenReply ||
                  `Feito, chefe! Já encerrei o ${closeData.closedName || queryToSend}.`,
                [rec]
              );
              return true;
            }
          } catch {
            // Prossegue caso falhe a rede
          }
        }
      }

      // 6. CORREÇÃO HUMANA E APRENDIZADO IMEDIATO ("não digas assim, diz que é 1 hora da madrugada")
      if (
        /\b(nao digas|nao diga|nao fala|nao fale|prefiro que digas|prefiro que fales|diz antes|fala antes)\b/.test(
          norm
        )
      ) {
        const afterDizMatch = rawText.match(
          /(?:diz\s+que\s+[eé]|diz\s+assim|diz\s+antes|diz|diga|fala\s+que\s+[eé]|fala)\s+(.+)$/i
        );
        const preferredPhrase = afterDizMatch?.[1]?.trim() || '';
        const newMem: EvolutionaryMemoryItem = {
          id: `mem-corr-${Date.now()}`,
          categoria: 'preferencia',
          fatoOuRegra: `Preferência de fala do chefe: ${rawText.trim()}`,
          learnedAt: now.slice(0, 5),
        };
        setMemories((prev) => [newMem, ...prev]);
        appendLog(
          'MEMORY',
          'MEMORY.LEARN_CORRECTION()',
          `Correção aprendida em 0ms: ${rawText.trim()}`,
          2
        );
        if (preferredPhrase) {
          replyAndRecord(
            `Tens toda a razão, chefe! Desculpa lá: ${preferredPhrase}. Já guardei aqui para falar sempre assim contigo.`
          );
        } else {
          replyAndRecord(
            'Tens razão, chefe! Já anotei aqui na minha memória para falar exatamente como preferes daqui para a frente.'
          );
        }
        return true;
      }

      // 6.1 CONVERSA CASUAL E NATURAL + HORAS HUMANAS / DATA / HARDWARE (0ms)
      if (
        /^(ola|oi|boas|bom dia|boa tarde|boa noite|e ai|fala|ei|tudo bem|como estas|como vai|tudo tranquilo|tudo fixe|estas ai|ta ai)$/.test(
          norm
        ) ||
        /\b(tudo bem contigo|como estas hoje|como voce esta|estas a ouvir|me ouve|consegue me ouvir)\b/.test(
          norm
        )
      ) {
        replyAndRecord(
          pickCasual([
            'Tudo impecável por aqui, chefe! E contigo, como estão a correr as coisas?',
            'Fala comigo! Tudo ótimo por aqui. Conta-me lá, como está a ser o teu dia?',
            'Estou aqui contigo, alto e claro! Tudo tranquilo desse lado?',
          ])
        );
        return true;
      }

      if (
        /\b(obrigado|valeu|muito obrigado|agradecido|boa|muito bem|excelente|perfeito|ate ja|descansa)\b/.test(
          norm
        ) &&
        norm.split(' ').length <= 5
      ) {
        // Fecha a janela ativa de 12s após o agradecimento para não captar conversas paralelas depois
        activeConversationUntilRef.current = 0;
        replyAndRecord(
          pickCasual([
            'Tamo junto, chefe! Qualquer coisa é só chamar pelo meu nome.',
            'De nada! Estou aqui em silêncio na escuta, se precisar é só dizer Jarvis.',
            'É pra isso que eu estou aqui! Quando precisar de novo, é só chamar Jarvis.',
          ])
        );
        return true;
      }

      if (/\b(conta uma piada|me faz rir|diz uma piada)\b/.test(norm)) {
        replyAndRecord(
          pickCasual([
            'Sabes por que o computador foi ao médico? Porque estava com um vírus, mas felizmente o meu antivírus está em dia!',
            'Eu até contaria uma piada sobre UDP, mas não sei se tu ias receber!',
          ])
        );
        return true;
      }

      if (
        /\b(que horas sao|que horas|qual o horario|me diz as horas|hora atual|diz me as horas|tem horas)\b/.test(
          norm
        )
      ) {
        const d = new Date();
        const h = d.getHours();
        const m = d.getMinutes();
        let periodo = 'da manhã';
        if (h >= 0 && h < 6) periodo = 'da madrugada';
        else if (h >= 12 && h < 19) periodo = 'da tarde';
        else if (h >= 19) periodo = 'da noite';

        const hora12 = h % 12 === 0 ? 12 : h % 12;
        const nomesHora: Record<number, string> = {
          1: 'uma',
          2: 'duas',
          3: 'três',
          4: 'quatro',
          5: 'cinco',
          6: 'seis',
          7: 'sete',
          8: 'oito',
          9: 'nove',
          10: 'dez',
          11: 'onze',
          12: 'doze',
        };

        let humanTimeStr = '';
        if (h === 0 && m === 0) {
          humanTimeStr = 'Agora é meia-noite em ponto, chefe.';
        } else if (h === 12 && m === 0) {
          humanTimeStr = 'Agora é meio-dia em ponto, chefe.';
        } else {
          const verbo = hora12 === 1 || h === 0 || h === 12 ? 'é' : 'são';
          const nomeH =
            h === 0
              ? 'meia-noite'
              : h === 12
              ? 'meio-dia'
              : m === 0
              ? `${nomesHora[hora12]} ${hora12 === 1 ? 'hora' : 'horas'}`
              : nomesHora[hora12];
          const minTexto =
            m === 0
              ? ''
              : m === 30
              ? ' e meia'
              : m === 15
              ? ' e quinze'
              : ` e ${m}`;
          humanTimeStr =
            h === 0 || h === 12
              ? `Agora ${verbo} ${nomeH}${minTexto}, chefe.`
              : `Agora ${verbo} ${nomeH}${minTexto} ${periodo}, chefe.`;
        }
        replyAndRecord(humanTimeStr);
        return true;
      }

      if (/\b(que dia e hoje|qual a data|data de hoje)\b/.test(norm)) {
        const fullDate = new Date().toLocaleDateString('pt-BR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        });
        replyAndRecord(`Hoje é ${fullDate}.`);
        return true;
      }

      if (
        /\b(status do sistema|relatorio do sistema|uso de cpu|como esta o pc|telemetria)\b/.test(
          norm
        )
      ) {
        replyAndRecord(
          `O teu PC está super tranquilo agora: processador a ${telemetry.cpu}% e memória RAM em ${telemetry.ram}%.`
        );
        return true;
      }

      // 7. ACIONAR ROTINAS COMPOSTAS POR VOZ
      const matchedRoutine = routines.find((rt) => {
        const rName = rt.name
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        const rTrig = rt.triggerPhrase
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        return (
          norm.includes(rName) ||
          norm.includes(rTrig) ||
          (norm.includes('live') && rName.includes('live')) ||
          (norm.includes('gravacao') && rName.includes('gravacao')) ||
          (norm.includes('trabalho') && rName.includes('trabalho')) ||
          (norm.includes('gameplay') && rName.includes('gameplay')) ||
          (norm.includes('competitivo') && rName.includes('competitivo'))
        );
      });

      if (
        matchedRoutine &&
        /\b(modo|rotina|prepara|preparar|iniciar|inicia|ativar|ativa|ligar)\b/.test(
          norm
        )
      ) {
        const recs: FunctionCallRecord[] = [];
        for (const itemId of matchedRoutine.itemIds) {
          const found = items.find((i) => i.id === itemId);
          if (found) {
            const r = await executeOnWindows(
              found.name,
              found.category,
              found.targetPath,
              found.id
            );
            recs.push(r);
          }
        }
        replyAndRecord(
          `Deixa comigo! Já estou a preparar tudo para o "${matchedRoutine.name}".`,
          recs
        );
        return true;
      }

      if (/\b(aumentar|aumenta|subir|sobe|mais)\s+(o\s+)?volume\b/.test(norm)) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'aumentar_volume', param: 'vol+' }),
        }).catch(() => {});
        replyAndRecord('Pronto, já subi o som.');
        return true;
      }

      if (
        /\b(diminuir|diminui|baixar|baixa|abaixar|menos)\s+(o\s+)?volume\b/.test(
          norm
        )
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'diminuir_volume', param: 'vol-' }),
        }).catch(() => {});
        replyAndRecord('Feito, baixei um pouco o volume.');
        return true;
      }

      if (/\b(mutar|mudo|tirar o som|silenciar o pc)\b/.test(norm)) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'mutar_volume', param: 'mute' }),
        }).catch(() => {});
        replyAndRecord('Pronto, alternei o som do Windows.');
        return true;
      }

      // 7.5 CONTROLO DE ENERGIA E SISTEMA DO WINDOWS (SUSPENDER, REINICIAR, DESLIGAR, BLOQUEAR, MINIMIZAR TUDO)
      if (
        /\b(suspender|suspende|adormecer|colocar para dormir|por para dormir|modo suspensao)\b/.test(
          norm
        ) &&
        /\b(pc|computador|sistema|windows|maquina)\b/.test(norm)
      ) {
        replyAndRecord(
          'Deixa comigo, chefe. Vou colocar o teu PC em modo de suspensão agora. Até já!'
        );
        window.setTimeout(() => {
          fetch('/api/jarvis/execute-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: 'suspender_pc', param: 'sleep' }),
          }).catch(() => {});
        }, 1800);
        return true;
      }

      if (/\b(hibernar|hiberna)\b/.test(norm)) {
        replyAndRecord('Combinado, chefe! A hibernar o PC agora. Até mais!');
        window.setTimeout(() => {
          fetch('/api/jarvis/execute-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: 'hibernar_pc', param: 'hibernate' }),
          }).catch(() => {});
        }, 1800);
        return true;
      }

      if (
        /\b(cancelar|cancela|abortar|aborta|parar|para)\s+(o\s+)?(desligamento|reinicio|reinicializacao)\b/.test(
          norm
        )
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'cancelar_desligamento',
            param: 'abort',
          }),
        }).catch(() => {});
        replyAndRecord(
          'A tempo, chefe! Já cancelei o desligamento do computador.'
        );
        return true;
      }

      if (
        /\b(reiniciar|reinicia|reboot|dar reboot)\b/.test(norm) &&
        /\b(pc|computador|sistema|windows|maquina)\b/.test(norm)
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: 'reiniciar_pc', param: '8' }),
        }).catch(() => {});
        replyAndRecord(
          'Entendido, chefe! Vou reiniciar o teu computador daqui a 8 segundos. Se quiseres cancelar, é só dizer cancelar desligamento.'
        );
        return true;
      }

      if (
        /\b(desligar|desliga|encerrar o sistema|desligar o computador|desligar o pc)\b/.test(
          norm
        ) &&
        /\b(pc|computador|sistema|windows|maquina)\b/.test(norm)
      ) {
        const minMatch = norm.match(/(\d+)\s*(minuto|minutos)/);
        const secMatch = norm.match(/(\d+)\s*(segundo|segundos)/);
        const delaySeconds = minMatch
          ? parseInt(minMatch[1], 10) * 60
          : secMatch
          ? parseInt(secMatch[1], 10)
          : 12;

        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'desligar_pc',
            param: String(delaySeconds),
          }),
        }).catch(() => {});
        replyAndRecord(
          minMatch
            ? `Combinado, chefe! Agendei o desligamento do PC para daqui a ${minMatch[1]} minutos.`
            : `Tudo certo, chefe! O computador vai desligar em ${delaySeconds} segundos. Bom descanso!`
        );
        return true;
      }

      if (
        /\b(bloquear|bloqueia|trancar|tranca)\s+(o\s+|a\s+)?(pc|computador|tela|ecra|windows)\b/.test(
          norm
        )
      ) {
        replyAndRecord('Pronto, chefe! A bloquear o teu ecrã agora.');
        window.setTimeout(() => {
          fetch('/api/jarvis/execute-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: 'bloquear_pc', param: 'lock' }),
          }).catch(() => {});
        }, 900);
        return true;
      }

      if (
        /\b(minimizar tudo|minimiza tudo|mostrar area de trabalho|ir para area de trabalho|mostrar o desktop)\b/.test(
          norm
        )
      ) {
        await fetch('/api/jarvis/execute-native', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'minimizar_tudo',
            param: 'desktop',
          }),
        }).catch(() => {});
        replyAndRecord('Feito! Minimizei todas as janelas para ti.');
        return true;
      }

      // 7.7 VISÃO INTERATIVA + CLIQUE REAL EM VÍDEO DA TELA ("analisa a tela e mete a assistir X", "clica no vídeo X", "mete a dar aquele vídeo da tela")
      const isScreenClickOrSelectVideo =
        (/\b(tela|ecra|monitor)\b/.test(norm) &&
          /\b(mete|meter|poe|por|coloca|colocar|assistir|ver|dar|tocar|reproduzir|clica|clicar|escolhe|escolher|abre|abrir)\b/.test(
            norm
          )) ||
        /\b(clica|clicar|carrega|carregar|seleciona|selecionar)\s+(no\s+|na\s+|nesse\s+|naquele\s+|o\s+)?(primeiro|segundo|terceiro|quarto|video|filme|musica)\b/.test(
          norm
        ) ||
        /\b(mete|meter|poe|por|coloca|colocar)\s+(a\s+)?(assistir|dar|tocar|rodar)\s+(esse|este|aquele|o\s+primeiro|o\s+segundo|o\s+terceiro)\s+(video)?\b/.test(
          norm
        );

      if (isScreenClickOrSelectVideo) {
        const videoTarget = norm
          .replace(
            /^.*?\b(?:mete|meter|poe|por|coloca|colocar|clica|clicar|escolhe|escolher|assistir|ver|dar|tocar)\b\s*/i,
            ''
          )
          .replace(
            /^(?:a\s+|para\s+|pra\s+)?(?:assistir|dar|tocar|ver|reproduzir|no|na|o|a)?\s*/i,
            ''
          )
          .replace(/\b(?:na\s+tela|no\s+ecra|no\s+monitor|por\s+favor|chefe|agora)\b/gi, '')
          .trim();

        setVoiceState('processing');
        triggerSubtitleBriefly(8000);
        appendLog(
          'TOOL',
          `VISION.CLICK_TARGET("${videoTarget || rawText}")`,
          'Analisando ecrã do Windows para localizar e clicar no vídeo pedido...'
        );
        try {
          const t0 = performance.now();
          const clickRes = await fetch('/api/jarvis/vision-click', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              query: videoTarget || rawText,
              fullCommand: rawText,
            }),
          });
          const clickData = await clickRes.json();
          const elapsed = Math.round(performance.now() - t0);
          if (clickData && clickData.ok) {
            const rec: FunctionCallRecord = {
              id: `fc-vclick-${Date.now()}`,
              name: 'executarComandoPC',
              args: {
                alvo: clickData.videoTitle || videoTarget || 'Vídeo na Tela',
                tipo: 'app',
                caminho: clickData.command || clickData.url || ' screen-click',
              },
              windowsCommand:
                clickData.command || `Win32.MouseClick("${videoTarget}")`,
              executionMode: clickData.nativeExecuted
                ? 'nativo_pc'
                : 'simulacao_web',
              status: 'sucesso',
              timestamp: now,
            };
            appendLog(
              'BRIDGE',
              clickData.command || 'WIN32.VISION_CLICK()',
              `Vídeo selecionado e iniciado: ${clickData.videoTitle || videoTarget}`,
              elapsed
            );
            replyAndRecord(
              clickData.spokenReply ||
                `Bora lá, chefe! Já coloquei o vídeo a dar para ti.`,
              [rec]
            );
            return true;
          }
        } catch {
          // prossegue caso falhe
        }
      }

      // 7.8 VISÃO COMPUTACIONAL AUTOMÁTICA POR VOZ ("analisa a minha tela", "o que estás a ver na tela", "olha o meu ecrã")
      if (
        /\b(analisa|analisar|ve|ver|olha|olhar|le|ler)\s+(a\s+|o\s+)?(minha\s+|meu\s+)?(tela|ecra|monitor)\b/.test(
          norm
        ) ||
        /\b(o que estas a ver|o que voce esta vendo|o que tem na minha tela|o que aparece na tela|o que achas disto na tela)\b/.test(
          norm
        )
      ) {
        setVoiceState('processing');
        triggerSubtitleBriefly(8000);
        appendLog(
          'TOOL',
          'VISION.NATIVE_WINDOWS_CAPTURE()',
          'Capturando ecrã do Windows silenciosamente para o J.A.R.V.I.S...'
        );
        try {
          const visRes = await fetch('/api/jarvis/vision-native', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: rawText }),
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
            replyAndRecord(visData.spokenSummary);
            return true;
          }
        } catch {
          // fallback abaixo caso não esteja no Windows
        }
      }

      // 7.9 YOUTUBE INTELIGENTE: PESQUISAR OU METER A ASSISTIR QUALQUER VÍDEO / MÚSICA DIRETO NO YOUTUBE
      // Ex: "mete assistir X", "mete a dar o vídeo X", "pesquisa no YouTube X", "abre o YouTube e mete X"
      const isDirectWatchVideo =
        /\b(mete|meter|poe|por|coloca|colocar)\s+(a\s+|para\s+|pra\s+)?(assistir|dar|tocar|reproduzir)\b/.test(
          norm
        ) ||
        /\b(quero\s+assistir|quero\s+ver\s+um\s+video|quero\s+ver\s+o\s+video|assistir\s+video|assistir\s+um\s+video|ver\s+video\s+de|toca\s+a\s+musica|mete\s+a\s+musica)\b/.test(
          norm
        ) ||
        (/\byoutube\b/.test(norm) &&
          /\b(pesquisa|pesquisar|procura|procurar|busca|buscar|mete|meter|poe|por|coloca|colocar|assistir|ver|tocar|toca|dar|video|musica)\b/.test(
            norm
          ));

      if (isDirectWatchVideo) {
        const isSearchOnly =
          /\b(pesquisa|pesquisar|procura|procurar|busca|buscar)\b/.test(norm) &&
          !/\b(mete|meter|poe|por|coloca|colocar|assistir|dar|tocar|reproduzir)\b/.test(
            norm
          );

        const ytQuery = norm
          .replace(
            /^(?:por favor|chefe|podes|pode|consegue|quero que)?[\s,.!]*/i,
            ''
          )
          .replace(
            /^(?:abre\s+o\s+youtube\s+e\s+|vai\s+ao\s+youtube\s+e\s+|entra\s+no\s+youtube\s+e\s+|no\s+youtube\s+)?/i,
            ''
          )
          .replace(
            /^(?:mete|meter|poe|por|coloca|colocar|quero|abrir|abre|pesquisa|pesquisar|procura|procurar|busca|buscar|toca|tocar)\s+/i,
            ''
          )
          .replace(
            /^(?:me\s+|para\s+mim\s+|pra\s+mim\s+)?(?:a\s+|para\s+|pra\s+)?(?:assistir|dar|tocar|ver|reproduzir|pesquisar|procurar)?\s*/i,
            ''
          )
          .replace(
            /^(?:um\s+video\s+de|um\s+video\s+sobre|um\s+video\s+do|um\s+video\s+da|o\s+video\s+de|o\s+video\s+do|o\s+video\s+da|o\s+video|video\s+de|video\s+sobre|video|uma\s+musica\s+de|a\s+musica|musica\s+de|musica)\s+/i,
            ''
          )
          .replace(
            /\s+(?:no\s+youtube|na\s+tela|no\s+edge|por\s+favor|chefe|agora)$/i,
            ''
          )
          .replace(/^youtube\s*/i, '')
          .trim();

        if (ytQuery && ytQuery.length >= 2) {
          try {
            const t0 = performance.now();
            const ytRes = await fetch('/api/jarvis/youtube-play', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                query: ytQuery,
                mode: isSearchOnly ? 'search' : 'play',
              }),
            });
            const ytData = await ytRes.json();
            const elapsed = Math.round(performance.now() - t0);
            if (ytData && ytData.ok) {
              const rec: FunctionCallRecord = {
                id: `fc-yt-${Date.now()}`,
                name: 'executarComandoPC',
                args: {
                  alvo: `YouTube (${ytData.videoTitle || ytQuery})`,
                  tipo: 'app',
                  caminho: ytData.url || `https://www.youtube.com`,
                },
                windowsCommand:
                  ytData.command || `start "" msedge "${ytData.url}"`,
                executionMode: ytData.nativeExecuted
                  ? 'nativo_pc'
                  : 'simulacao_web',
                status: 'sucesso',
                timestamp: now,
              };
              appendLog(
                'BRIDGE',
                ytData.command || `YOUTUBE.PLAY("${ytQuery}")`,
                `YouTube acionado: ${ytData.videoTitle || ytQuery}`,
                elapsed
              );
              replyAndRecord(
                ytData.spokenReply ||
                  `Bora lá, chefe! Já coloquei "${ytData.videoTitle || ytQuery}" a dar no YouTube.`,
                [rec]
              );
              return true;
            }
          } catch {
            // prossegue caso falhe
          }
        }
      }

      // 8. ABRIR QUALQUER JOGO, APP, PÁGINA WEB NO EDGE, SITE OU PASTA DO PC (SCANNER REAL DO WINDOWS EM 1º LUGAR!)
      if (
        /\b(abrir|abre|abra|iniciar|inicia|executar|executa|rodar|roda|jogar|explorar|aceder|acessar|entrar|vai|ir|pesquisar|pesquisa|procurar|procura|ligar|liga|meter|mete|por|poe)\b/.test(
          norm
        ) ||
        /\b(pagina web|no edge|abrir site|abre o site)\b/.test(norm)
      ) {
        // 8.1 Se o usuário pediu para pesquisar algo na web / no Edge
        const searchWebMatch = rawText.match(
          /(?:pesquisar|pesquisa|procurar|procura|buscar|busca)\s+(.+?)(?:\s+no\s+edge|\s+na\s+web|\s+no\s+google|\s+na\s+internet)?$/i
        );
        if (searchWebMatch && searchWebMatch[1]) {
          const searchQuery = searchWebMatch[1].trim();
          const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(
            searchQuery
          )}`;
          const rec = await executeOnWindows(
            `Pesquisa Edge (${searchQuery})`,
            'app',
            searchUrl
          );
          replyAndRecord(
            `Deixa comigo! Já abri a pesquisa para "${searchQuery}" no Microsoft Edge.`,
            [rec]
          );
          return true;
        }

        // 8.2 Sites Web e Utilitários Nativos do Windows
        const directTargets: Array<{
          keywords: string[];
          name: string;
          category: 'app' | 'folder' | 'game';
          path: string;
        }> = [
          {
            keywords: ['youtube'],
            name: 'Microsoft Edge (YouTube)',
            category: 'app',
            path: 'https://www.youtube.com',
          },
          {
            keywords: ['google'],
            name: 'Microsoft Edge (Google)',
            category: 'app',
            path: 'https://www.google.com',
          },
          {
            keywords: ['github'],
            name: 'Microsoft Edge (GitHub)',
            category: 'app',
            path: 'https://github.com',
          },
          {
            keywords: ['twitch'],
            name: 'Microsoft Edge (Twitch)',
            category: 'app',
            path: 'https://www.twitch.tv',
          },
          {
            keywords: ['whatsapp'],
            name: 'Microsoft Edge (WhatsApp Web)',
            category: 'app',
            path: 'https://web.whatsapp.com',
          },
          {
            keywords: ['chatgpt'],
            name: 'Microsoft Edge (ChatGPT)',
            category: 'app',
            path: 'https://chatgpt.com',
          },
          {
            keywords: ['facebook'],
            name: 'Microsoft Edge (Facebook)',
            category: 'app',
            path: 'https://www.facebook.com',
          },
          {
            keywords: ['instagram'],
            name: 'Microsoft Edge (Instagram)',
            category: 'app',
            path: 'https://www.instagram.com',
          },
          {
            keywords: ['netflix'],
            name: 'Microsoft Edge (Netflix)',
            category: 'app',
            path: 'https://www.netflix.com',
          },
          {
            keywords: ['gmail', 'email', 'e-mail'],
            name: 'Microsoft Edge (Gmail)',
            category: 'app',
            path: 'https://mail.google.com',
          },
          {
            keywords: ['bloco de notas', 'notepad'],
            name: 'Bloco de Notas',
            category: 'app',
            path: 'notepad.exe',
          },
          {
            keywords: ['calculadora', 'calc'],
            name: 'Calculadora do Windows',
            category: 'app',
            path: 'calc.exe',
          },
          {
            keywords: ['gerenciador de tarefas', 'gestor de tarefas', 'taskmgr'],
            name: 'Gerenciador de Tarefas',
            category: 'app',
            path: 'taskmgr.exe',
          },
          {
            keywords: ['explorador de arquivos', 'explorer', 'meu computador'],
            name: 'Windows Explorer',
            category: 'folder',
            path: 'C:\\',
          },
        ];

        const matchedDirect = directTargets.find((dt) =>
          dt.keywords.some((kw) => norm.includes(kw))
        );
        if (matchedDirect) {
          const rec = await executeOnWindows(
            matchedDirect.name,
            matchedDirect.category,
            matchedDirect.path
          );
          replyAndRecord(`Pronto! Já abri o ${matchedDirect.name}.`, [rec]);
          return true;
        }

        // 8.3 Se pediu genericamente "abrir uma página web no edge" / "abrir navegador"
        if (
          /\b(uma pagina web|pagina web|pagina na web|abrir o edge|abre o edge|navegador)\b/.test(
            norm
          )
        ) {
          const rec = await executeOnWindows(
            'Microsoft Edge (Página Web)',
            'app',
            'https://www.google.com'
          );
          replyAndRecord('Pronto, já abri o Microsoft Edge para ti.', [rec]);
          return true;
        }

        // 8.4 SCANNER UNIVERSAL REAL DO PC (/api/jarvis/smart-open) EM PRIMEIRO LUGAR!
        // Procura nos atalhos reais da Área de Trabalho, Menu Iniciar, Discos C:-G:, Steam e Apps do Windows
        const extractedTarget = norm
          .replace(
            /^(?:jarvis|ei jarvis|ola jarvis|ok jarvis|por favor|chefe|podes|pode|consegue|quero que)?[\s,.!]*/i,
            ''
          )
          .replace(
            /^(?:abrir|abre me|abre|abra|iniciar|inicia|executar|executa|rodar|roda|jogar|explorar|aceder|acessar|entrar|ligar|liga|meter|mete|por|poe)\s+/i,
            ''
          )
          .replace(
            /^(?:para mim\s+|pra mim\s+|me\s+)?(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+)?(?:jogo\s+|game\s+|programa\s+|aplicativo\s+|aplicacao\s+|app\s+|pasta\s+|diretorio\s+|ficheiro\s+|arquivo\s+|site\s+)?(?:do\s+|da\s+|de\s+|chamado\s+)?/i,
            ''
          )
          .replace(
            /\s+(?:no meu pc|no computador|no windows|na steam|na epic|por favor|agora|chefe|jarvis)$/i,
            ''
          )
          .trim();

        if (extractedTarget && extractedTarget.length >= 2) {
          try {
            const t0 = performance.now();
            const smartRes = await fetch('/api/jarvis/smart-open', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ query: extractedTarget }),
            });
            const smartData = await smartRes.json();
            const elapsed = Math.round(performance.now() - t0);

            if (smartData && smartData.ok) {
              const rec: FunctionCallRecord = {
                id: `fc-smart-${Date.now()}`,
                name: 'executarComandoPC',
                args: {
                  alvo: smartData.matchedName || extractedTarget,
                  tipo: smartData.category || 'game',
                  caminho: smartData.targetPath || extractedTarget,
                },
                windowsCommand:
                  smartData.command || smartData.targetPath || extractedTarget,
                executionMode: smartData.nativeExecuted
                  ? 'nativo_pc'
                  : 'simulacao_web',
                status: 'sucesso',
                timestamp: now,
              };
              appendLog(
                'BRIDGE',
                `WIN32.SMART_OPEN("${smartData.matchedName || extractedTarget}")`,
                `${smartData.message || 'Executado no Windows'} -> ${smartData.targetPath || ''}`,
                elapsed
              );
              replyAndRecord(
                smartData.spokenReply ||
                  `Bora lá! Já estou a abrir o ${smartData.matchedName || extractedTarget}.`,
                [rec]
              );
              return true;
            }
          } catch {
            // Prossegue caso falhe a rede
          }
        }

        // 8.5 Apenas se não encontrou no scanner real do PC, verifica se o usuário adicionou um atalho manual no catálogo
        const matchedCatalogItem = items.find((item) => {
          const itemNorm = item.name
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
          if (norm.includes(itemNorm)) return true;
          return (item.voiceAliases || []).some((alias) => {
            const aliasNorm = alias
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '');
            return aliasNorm.length >= 2 && norm.includes(aliasNorm);
          });
        });

        if (matchedCatalogItem) {
          const rec = await executeOnWindows(
            matchedCatalogItem.name,
            matchedCatalogItem.category,
            matchedCatalogItem.targetPath,
            matchedCatalogItem.id
          );
          replyAndRecord(
            matchedCatalogItem.category === 'folder'
              ? `Deixa comigo! Já abri a ${matchedCatalogItem.name}.`
              : `Pronto! Já estou a abrir o ${matchedCatalogItem.name}.`,
            [rec]
          );
          return true;
        }
      }

      // 9. CRIAR TIMER RÁPIDO POR VOZ
      const timerMatch = norm.match(
        /\b(?:timer|cronometro|alarme)\s+(?:de\s+)?(\d+)\s*(minuto|minutos|segundo|segundos|hora|horas)\b/
      );
      if (timerMatch) {
        const val = parseInt(timerMatch[1], 10);
        const unit = timerMatch[2];
        const totalSecs = unit.startsWith('hora')
          ? val * 3600
          : unit.startsWith('minuto')
          ? val * 60
          : val;
        setTimers((prev) => [
          {
            id: `tm-${Date.now()}`,
            label: `TIMER DE ${val} ${unit.toUpperCase()}`,
            totalSeconds: totalSecs,
            remainingSeconds: totalSecs,
            running: true,
            completed: false,
          },
          ...prev,
        ]);
        replyAndRecord(
          `Cronômetro de ${val} ${unit} iniciado, chefe. Avisarei com sinal sonoro.`
        );
        return true;
      }

      // 10. SALVAR MEMÓRIA EVOLUTIVA DIRETA
      const memMatch = rawText.match(
        /^(?:jarvis[,.\s!]*)?(?:lembra|lembre|memoriza|memorize|guarda na mem[oó]ria)\s+que\s+(.+)$/i
      );
      if (memMatch && memMatch[1]) {
        const fato = memMatch[1].trim();
        const newMem: EvolutionaryMemoryItem = {
          id: `mem-${Date.now()}`,
          categoria: 'preferencia',
          fatoOuRegra: fato,
          learnedAt: now.slice(0, 5),
        };
        setMemories((prev) => [newMem, ...prev]);
        appendLog(
          'MEMORY',
          'MEMORY.LOCAL_COMMIT()',
          `Diretriz gravada em 0ms: ${fato}`,
          2
        );
        replyAndRecord(
          `Registrado na minha memória evolutiva permanente, chefe: "${fato}".`
        );
        return true;
      }

      return false;
    },
    [
      items,
      routines,
      telemetry.cpu,
      telemetry.ram,
      executeOnWindows,
      appendLog,
      speakWithJarvis,
      triggerSubtitleBriefly,
      handleToggleFullscreen,
    ]
  );

  // Processa ordens de voz e texto (1º Roteador Local 0ms -> 2º Gemini API com Lock Anti-429)
  const processUserCommand = useCallback(
    async (rawCommand: string, viaVoice = false) => {
      const cleanCmd = rawCommand.trim();
      if (!cleanCmd) return;

      if (viaVoice && !isWakeWordOrFollowUpActive(cleanCmd)) {
        return;
      }

      // Se o usuário falou com o J.A.R.V.I.S. (dizendo "Jarvis" ou na janela ativa), renova por mais 12s
      activeConversationUntilRef.current = Date.now() + 12000;

      const nowMs = Date.now();
      if (
        lastCommandMetaRef.current.text.toLowerCase() ===
          cleanCmd.toLowerCase() &&
        nowMs - lastCommandMetaRef.current.time < 2500
      ) {
        return;
      }
      lastCommandMetaRef.current = { text: cleanCmd, time: nowMs };

      const now = new Date().toTimeString().slice(0, 8);
      triggerSubtitleBriefly(6500);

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

      const handledLocally = await tryLocalVoiceAndSystemRouter(cleanCmd);
      if (handledLocally) {
        return;
      }

      if (isProcessingCommandRef.current) {
        return;
      }
      isProcessingCommandRef.current = true;
      setVoiceState('processing');
      const t0 = performance.now();

      try {
        const res = await fetch('/api/jarvis/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userMessage: cleanCmd,
            catalogItems: items,
            routines,
            currentTasks: tasks,
            evolutionaryMemories: memories,
            recentMessages: messagesRef.current.slice(0, 8),
          }),
        });

        const data = await res.json();
        if (!res.ok || data.error) {
          throw new Error(
            data.error || 'Falha na comunicação com o núcleo Gemini.'
          );
        }

        const executedCalls: FunctionCallRecord[] = [];
        const rawCalls = Array.isArray(data.functionCalls)
          ? data.functionCalls
          : [];

        for (const fc of rawCalls) {
          const args = (fc.args || {}) as Record<string, unknown>;

          switch (fc.name) {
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

              for (const itemId of matched.itemIds) {
                const found = items.find((i) => i.id === itemId);
                if (found) {
                  const rec = await executeOnWindows(
                    found.name,
                    found.category,
                    found.targetPath,
                    found.id
                  );
                  executedCalls.push(rec);
                }
              }
              break;
            }

            case 'controlarSistemaWindows': {
              const operacao = String(args.operacao || 'aumentar_volume');
              const parametro = String(args.parametro || '');
              const conteudoArquivo = String(args.conteudoArquivo || '');

              const sysRes = await fetch('/api/jarvis/execute-native', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  operation: operacao,
                  param: parametro,
                  fileContent: conteudoArquivo,
                }),
              });
              const sysData = await sysRes.json();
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
              break;
            }

            case 'salvarMemoriaEvolutiva': {
              const catRaw = String(
                args.categoria || 'preferencia'
              ) as EvolutionaryMemoryItem['categoria'];
              const fato = String(args.fatoOuRegra || '');
              if (fato) {
                const newMem: EvolutionaryMemoryItem = {
                  id: `mem-${Date.now()}`,
                  categoria: catRaw,
                  fatoOuRegra: fato,
                  learnedAt: now.slice(0, 5),
                };
                setMemories((prev) => [newMem, ...prev]);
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
              const acao = String(args.acao || 'adicionar_tarefa');
              const descricao = String(args.descricao || 'Lembrete Tático');
              const tempoSegundos = Number(args.tempoSegundos || 0);

              if (acao === 'criar_timer' || tempoSegundos > 0) {
                const secs = tempoSegundos > 0 ? tempoSegundos : 120;
                setTimers((prev) => [
                  {
                    id: `tm-${Date.now()}`,
                    label: descricao.toUpperCase(),
                    totalSeconds: secs,
                    remainingSeconds: secs,
                    running: true,
                    completed: false,
                  },
                  ...prev,
                ]);
              } else if (acao === 'concluir_tarefa') {
                setTasks((prev) =>
                  prev.map((t) =>
                    t.title.toLowerCase().includes(descricao.toLowerCase())
                      ? { ...t, done: true }
                      : t
                  )
                );
              } else {
                setTasks((prev) => [
                  {
                    id: `tk-${Date.now()}`,
                    title: descricao,
                    done: false,
                    createdAt: now.slice(0, 5),
                  },
                  ...prev,
                ]);
              }

              executedCalls.push({
                id: `fc-task-${Date.now()}`,
                name: 'gerenciarTarefasETimers',
                args,
                windowsCommand: `HUD.TIMER_TASK(${acao}, "${descricao}")`,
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
          data.reply || 'Protocolo executado conforme suas instruções, chefe.';

        if (
          Array.isArray(data.searchSources) &&
          data.searchSources.length > 0 &&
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

        speakWithJarvis(reply);
      } catch {
        const fallbackMsg =
          'Sistemas locais prontos, chefe. Diga o programa ou comando que deseja acionar.';
        speakWithJarvis(fallbackMsg);
      } finally {
        isProcessingCommandRef.current = false;
      }
    },
    [
      items,
      routines,
      tasks,
      memories,
      isWakeWordOrFollowUpActive,
      tryLocalVoiceAndSystemRouter,
      executeOnWindows,
      appendLog,
      speakWithJarvis,
      triggerSubtitleBriefly,
    ]
  );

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
      const res = await fetch('/api/jarvis/vision', {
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
      setVoiceState('idle');
    }
  };

  const handleCaptureScreenVision = async () => {
    setVoiceState('processing');
    triggerSubtitleBriefly(8000);
    const now = new Date().toTimeString().slice(0, 8);

    // 1º: No Windows, captura a tela silenciosamente em ~200ms sem abrir popup de permissão do navegador!
    try {
      const nativeRes = await fetch('/api/jarvis/vision-native', {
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
        const audioNodes = getOrCreateAnalyser();
        if (audioNodes) {
          const source = audioNodes.ctx.createMediaStreamSource(stream);
          source.connect(audioNodes.analyser);
        }
        setMicStreamActive(true);
      } catch {
        // fallback para animação harmônica caso sem microfone físico
      }
    }

    const SpeechCtor =
      ((window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>)
          .webkitSpeechRecognition) as
        | (new () => SpeechRecognitionInstance)
        | undefined;

    if (!SpeechCtor) return;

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

    const recognition = new SpeechCtor();
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event: unknown) => {
      if (isJarvisSpeakingRef.current) return;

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

      if (interimCommitTimerRef.current) {
        window.clearTimeout(interimCommitTimerRef.current);
        interimCommitTimerRef.current = null;
      }

      // Acumula pedaços finalizados (isFinal) sem cortar a frase do usuário no meio!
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

      const fullDraft = [
        accumulatedFinalRef.current,
        pendingInterimRef.current,
      ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (!fullDraft) return;

      // Se a frase contém "Jarvis", já abre a janela ativa de escuta para não perder o resto da frase após uma pausa!
      if (hasWakeWordPhonetic(fullDraft)) {
        activeConversationUntilRef.current = Date.now() + 18000;
      }

      // Se o modo Wake-Word ("JARVIS") estiver ativo e o usuário estiver falando com outra pessoa
      // (sem dizer "Jarvis" e fora da janela ativa), descarta silenciosamente!
      if (!isWakeWordOrFollowUpActive(fullDraft)) {
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        setLiveTranscript('');
        return;
      }

      setLiveTranscript(fullDraft);
      triggerSubtitleBriefly(5500);

      // Verifica se o usuário disse APENAS "Jarvis" (ou "Ei Jarvis") e fez uma pausa para pensar no resto da frase
      const wordsBeyondWakeWord = fullDraft
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(
          /\b(ei|oi|ola|fala|ok|jarvis|jarves|javes|javis|jarvi|djarvis|charvis|iarvis|gervis)\b/gi,
          ''
        )
        .replace(/[^a-z0-9]/g, '')
        .trim();

      // Se só disse "Jarvis...", espera 3.2s para ele continuar a frase sem o interromper!
      // Se já está a falar a frase/pergunta, espera 1.8s de silêncio real após a última palavra antes de responder!
      const silenceWaitMs = wordsBeyondWakeWord.length === 0 ? 3200 : 1800;

      interimCommitTimerRef.current = window.setTimeout(() => {
        const completeSentence = [
          accumulatedFinalRef.current,
          pendingInterimRef.current,
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        interimCommitTimerRef.current = null;
        setLiveTranscript('');

        if (
          completeSentence &&
          !isJarvisSpeakingRef.current &&
          isWakeWordOrFollowUpActive(completeSentence)
        ) {
          processUserCommand(completeSentence, true);
        }
      }, silenceWaitMs);
    };

    recognition.onerror = (event: unknown) => {
      const errCode = (event as { error?: string })?.error;
      if (
        errCode === 'not-allowed' ||
        errCode === 'service-not-allowed' ||
        errCode === 'audio-capture'
      ) {
        alwaysListeningRef.current = false;
        setAlwaysListening(false);
        setVoiceState('idle');
        return;
      }
      if (!alwaysListeningRef.current) {
        setVoiceState('idle');
      }
    };

    recognition.onend = () => {
      // Se o navegador reiniciou o ciclo de voz durante uma pausa mas ainda há o timer de 1.8s ativo,
      // deixamos o timer de 1.8s disparar (ou o usuário continuar falando logo após o restart de 80ms) sem cortá-lo!
      if (
        !interimCommitTimerRef.current &&
        (accumulatedFinalRef.current.trim() || pendingInterimRef.current.trim()) &&
        !isJarvisSpeakingRef.current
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
        setLiveTranscript('');
        if (leftover && isWakeWordOrFollowUpActive(leftover)) {
          processUserCommand(leftover, true);
        }
      }

      if (isJarvisSpeakingRef.current) return;
      if (alwaysListeningRef.current) {
        if (restartTimeoutRef.current) {
          window.clearTimeout(restartTimeoutRef.current);
        }
        restartTimeoutRef.current = window.setTimeout(() => {
          if (!alwaysListeningRef.current || isJarvisSpeakingRef.current) return;
          try {
            recognition.start();
            setVoiceState('listening');
          } catch {
            setVoiceState('idle');
          }
        }, 80);
      } else {
        setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setVoiceState('listening');
    } catch {
      setVoiceState('idle');
    }
  }, [
    getOrCreateAnalyser,
    hasWakeWordPhonetic,
    isWakeWordOrFollowUpActive,
    processUserCommand,
    triggerSubtitleBriefly,
  ]);

  const stopAudioAndVoiceEngine = useCallback(() => {
    setAlwaysListening(false);
    alwaysListeningRef.current = false;
    if (restartTimeoutRef.current) {
      window.clearTimeout(restartTimeoutRef.current);
    }
    if (interimCommitTimerRef.current) {
      window.clearTimeout(interimCommitTimerRef.current);
      interimCommitTimerRef.current = null;
    }
    accumulatedFinalRef.current = '';
    pendingInterimRef.current = '';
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
    setVoiceState('idle');
  }, []);

  const handleToggleCoreListening = useCallback(() => {
    // Ao clicar na Esfera para ativar a voz, garante que entre em Tela Cheia (sem abas) automaticamente!
    if (typeof document !== 'undefined' && !document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
    if (voiceState === 'listening') {
      stopAudioAndVoiceEngine();
    } else {
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      startAudioAndVoiceEngine();
    }
  }, [voiceState, stopAudioAndVoiceEngine, startAudioAndVoiceEngine]);

  const handleToggleAlwaysListening = () => {
    const next = !alwaysListening;
    setAlwaysListening(next);
    alwaysListeningRef.current = next;
    if (next && voiceState !== 'listening') {
      startAudioAndVoiceEngine();
    } else if (!next && voiceState === 'listening') {
      stopAudioAndVoiceEngine();
    }
  };

  // Atalhos globais de teclado (Ctrl+Shift+J = Microfone | Alt+H = Alternar HUD | Esc = Fechar painel / Modo Furtivo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'j') ||
        (e.ctrlKey && e.code === 'Space')
      ) {
        e.preventDefault();
        handleToggleCoreListening();
      } else if (e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setHudVisible((prev) => !prev);
        setOnDemandWing('none');
      } else if (e.key === 'Escape') {
        if (isVoiceModalOpen) {
          setIsVoiceModalOpen(false);
        } else if (onDemandWing !== 'none') {
          setOnDemandWing('none');
        } else if (hudVisible) {
          setHudVisible(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleCoreListening, onDemandWing, hudVisible, isVoiceModalOpen]);

  const handleVolumeLevelUpdate = useCallback((amp: number) => {
    setTelemetry((prev) =>
      prev.micAmp === amp ? prev : { ...prev, micAmp: amp }
    );
  }, []);

  const handleQuickItem = async (item: QuickLaunchItem) => {
    setVoiceState('critical');
    const rec = await executeOnWindows(
      item.name,
      item.category,
      item.targetPath,
      item.id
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
          target.targetPath,
          target.id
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

  const isWindowsReady = telemetry.isNativeWindows || bridgeOnline;
  const isElevenLabsConfigured =
    elevenLabsConfig.enabled && Boolean(elevenLabsConfig.apiKey.trim());
  const showActiveSubtitle =
    Boolean(liveTranscript) ||
    voiceState === 'speaking' ||
    voiceState === 'processing' ||
    subtitleVisible;

  return (
    <div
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
          <div className="relative flex flex-col items-center justify-center">
            <StarkAudioReactorCanvas
              voiceState={voiceState}
              analyserRef={analyserRef}
              micActive={micStreamActive}
              realTtsAudioActive={realTtsAudioActive}
              ecoMode={ecoMode}
              stealthMode={true}
              onVolumeChange={handleVolumeLevelUpdate}
              onClickCore={handleToggleCoreListening}
            />

            {/* Legenda Holográfica Translúcida */}
            <div
              className={`mt-3 max-w-2xl px-6 py-3 rounded-2xl border border-[#00f3ff]/20 bg-[#030b17]/75 text-center transition-all duration-500 ${
                showActiveSubtitle && (liveTranscript || lastSpokenText)
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-2 pointer-events-none'
              }`}
            >
              <p className="font-sans text-sm sm:text-base text-cyan-50/95 tracking-wide leading-relaxed drop-shadow-[0_0_12px_rgba(0,243,255,0.35)]">
                {liveTranscript ? (
                  <span className="text-[#ff9900] font-semibold">
                    &ldquo;{liveTranscript}...&rdquo;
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
                activeTabOverride={leftTabOverride}
                onCloseFloating={() => setOnDemandWing('none')}
                onExecuteItem={handleQuickItem}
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
                    },
                    ...prev,
                  ])
                }
                onToggleTimer={(id) =>
                  setTimers((prev) =>
                    prev.map((t) =>
                      t.id === id
                        ? { ...t, running: !t.running, completed: false }
                        : t
                    )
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
                onDeleteMemory={(id) =>
                  setMemories((prev) => prev.filter((m) => m.id !== id))
                }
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
              onClick={handleToggleCoreListening}
              className={`p-2.5 rounded-full border transition-colors ${
                voiceState === 'listening'
                  ? 'bg-[#ff9900]/25 border-[#ff9900] text-[#ff9900]'
                  : 'bg-[#040d1a]/90 border-[#00f3ff]/40 text-[#00f3ff] hover:bg-[#00f3ff] hover:text-[#02060d]'
              }`}
              title={
                voiceState === 'listening'
                  ? 'Microfone Ativo (Clique para pausar ou Ctrl+Shift+J)'
                  : 'Ativar Microfone (ou clique na Esfera / Ctrl+Shift+J)'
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
              title="Configurar Voz Neural ElevenLabs (Timbre Realista PT-BR)"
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
          <div className="relative z-20 flex items-start justify-between gap-3 animate-in fade-in duration-300">
            <div className="flex flex-wrap items-center gap-3.5 px-3.5 py-2 rounded-lg hud-panel">
              <div>
                <div className="font-display text-lg sm:text-xl font-extrabold tracking-widest text-[#00f3ff] tabular-nums leading-none">
                  {clockStr}
                </div>
                <div className="font-mono text-[10px] text-cyan-300/75 tracking-wider mt-1">
                  {dateStr}
                </div>
              </div>

              <div className="h-7 w-px bg-[#00f3ff]/25 hidden sm:block" />

              <div className="grid grid-cols-3 gap-3 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="text-[9px] text-cyan-400/70">CPU REAL</div>
                  <div className="font-bold text-cyan-100">{telemetry.cpu}%</div>
                </div>
                <div>
                  <div className="text-[9px] text-cyan-400/70">RAM USADA</div>
                  <div className="font-bold text-cyan-100">{telemetry.ram}%</div>
                </div>
                <div>
                  <div className="text-[9px] text-cyan-400/70">AUDIO FFT</div>
                  <div className="font-bold text-[#ff9900]">
                    {telemetry.micAmp}dB
                  </div>
                </div>
              </div>
            </div>

            <div className="hidden xl:flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setHudVisible(false);
                  setOnDemandWing('none');
                }}
                className="px-3 py-1.5 rounded-lg font-mono text-xs font-bold border bg-[#ff9900]/15 hover:bg-[#ff9900] text-[#ff9900] hover:text-[#02060d] border-[#ff9900]/50 flex items-center gap-1.5 transition-colors"
                title="Ocultar todos os painéis e deixar apenas a Esfera Central"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>MODO FURTIVO (SÓ ESFERA)</span>
              </button>

              <button
                type="button"
                onClick={() => setIsVoiceModalOpen(true)}
                className={`px-3 py-1.5 rounded-lg font-mono text-xs font-bold border flex items-center gap-1.5 transition-colors ${
                  isElevenLabsConfigured
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50 hover:bg-emerald-400 hover:text-[#02060d]'
                    : 'bg-[#040d1a] text-[#ff9900] border-[#ff9900]/50 hover:bg-[#ff9900] hover:text-[#02060d]'
                }`}
                title="Configurar API Key e Voice ID da ElevenLabs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {isElevenLabsConfigured
                    ? `VOZ ELEVENLABS: ${elevenLabsConfig.voiceName.split(' ')[0].toUpperCase()}`
                    : 'CONFIGURAR VOZ ELEVENLABS'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setEcoMode((e) => !e)}
                className={`px-3 py-1.5 rounded-lg font-mono text-xs font-bold border flex items-center gap-1.5 transition-colors ${
                  ecoMode
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                    : 'bg-[#040d1a] text-cyan-300 border-[#00f3ff]/30'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>{ecoMode ? 'ECO GPU: ATIVO' : 'MODO 60FPS'}</span>
              </button>

              <button
                type="button"
                onClick={handleCaptureScreenVision}
                className="px-3 py-1.5 rounded-lg font-mono text-xs font-bold border bg-[#040d1a] hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border-[#00f3ff]/40 flex items-center gap-1.5 transition-colors"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>ANALISAR TELA</span>
              </button>

              <button
                type="button"
                onClick={handleToggleFullscreen}
                className="px-3 py-1.5 rounded-lg font-mono text-xs font-bold border bg-[#040d1a] hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border-[#00f3ff]/40 flex items-center gap-1.5 transition-colors"
                title="Alternar Modo Tela Cheia (Sem Abas)"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
                <span>{isFullscreen ? 'SAIR TELA CHEIA' : 'TELA CHEIA'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-lg hud-panel">
              <div className="flex items-center gap-2 pr-2 border-r border-[#00f3ff]/25">
                <ShieldCheck
                  className={`w-4 h-4 shrink-0 ${
                    isWindowsReady ? 'text-emerald-400' : 'text-[#ff9900]'
                  }`}
                />
                <div className="font-mono text-left">
                  <div className="text-[9px] text-cyan-400/70">MOTOR WINDOWS</div>
                  <div
                    className={`text-[11px] font-bold ${
                      isWindowsReady ? 'text-emerald-400' : 'text-[#ff9900]'
                    }`}
                  >
                    {telemetry.isNativeWindows
                      ? 'NATIVO (.BAT ATIVO)'
                      : bridgeOnline
                      ? 'PONTE 3001 ONLINE'
                      : 'SIMULAÇÃO PREVIEW'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsBridgeModalOpen(true)}
                className="px-3 py-1.5 rounded bg-[#00f3ff]/15 hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border border-[#00f3ff]/40 font-mono text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>INSTALAR .BAT &amp; ATALHOS</span>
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
                activeTabOverride={leftTabOverride}
                onExecuteItem={handleQuickItem}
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
                    },
                    ...prev,
                  ])
                }
                onToggleTimer={(id) =>
                  setTimers((prev) =>
                    prev.map((t) =>
                      t.id === id
                        ? { ...t, running: !t.running, completed: false }
                        : t
                    )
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
                onDeleteMemory={(id) =>
                  setMemories((prev) => prev.filter((m) => m.id !== id))
                }
              />
            </div>

            <div className="col-span-1 lg:col-span-6 h-full min-h-0 flex flex-col items-center justify-center relative">
              <div className="flex-1 min-h-0 flex items-center justify-center w-full">
                <StarkAudioReactorCanvas
                  voiceState={voiceState}
                  analyserRef={analyserRef}
                  micActive={micStreamActive}
                  realTtsAudioActive={realTtsAudioActive}
                  ecoMode={ecoMode}
                  stealthMode={false}
                  onVolumeChange={handleVolumeLevelUpdate}
                  onClickCore={handleToggleCoreListening}
                />
              </div>

              <div className="w-full max-w-xl px-4 py-2 rounded-lg hud-panel text-center space-y-1">
                <div className="flex items-center justify-center gap-2 font-mono text-[10px] tracking-widest uppercase">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      voiceState === 'listening'
                        ? 'bg-[#00f3ff] animate-ping'
                        : voiceState === 'speaking' || voiceState === 'critical'
                        ? 'bg-[#ff9900] animate-ping'
                        : 'bg-cyan-400'
                    }`}
                  />
                  <span className="text-[#00f3ff] font-bold">
                    {voiceState === 'listening'
                      ? 'CAPTANDO COMANDO DE VOZ EM PORTUGUÊS...'
                      : voiceState === 'speaking'
                      ? realTtsAudioActive
                        ? 'VOZ NEURAL ELEVENLABS SINCRONIZADA AO REATOR'
                        : 'SÍNTESE VOCAL J.A.R.V.I.S. EM TRANSMISSÃO'
                      : voiceState === 'processing'
                      ? 'PROCESSANDO SINAPSE GEMINI...'
                      : 'DIGA "OCULTAR HUD" PARA VOLTAR AO MODO FURTIVO'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-cyan-50 font-medium line-clamp-2">
                  {liveTranscript ? (
                    <span className="text-[#ff9900] font-semibold">
                      &ldquo;{liveTranscript}...&rdquo;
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

          {/* CONSOLE INFERIOR DE VOZ & TEXTO */}
          <div className="relative z-20 flex flex-col gap-2 max-w-4xl w-full mx-auto animate-in fade-in duration-300">
            <div className="flex items-center justify-center gap-1.5 overflow-x-auto hud-scroll py-0.5">
              {HOLOGRAPHIC_VOICE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => processUserCommand(prompt, false)}
                  disabled={voiceState === 'processing'}
                  className="px-2.5 py-1 rounded bg-[#040d1a]/90 hover:bg-[#00f3ff]/20 border border-[#00f3ff]/30 text-[11px] font-mono text-cyan-200 hover:text-white transition-colors whitespace-nowrap shrink-0"
                >
                  &ldquo;{prompt}&rdquo;
                </button>
              ))}
            </div>

            <div className="p-2 rounded-xl hud-panel flex flex-wrap sm:flex-nowrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleCoreListening}
                className={`px-3.5 py-2 rounded-lg font-display text-xs font-bold flex items-center gap-2 transition-colors shrink-0 ${
                  voiceState === 'listening'
                    ? 'bg-[#ff9900] text-[#02060d]'
                    : 'bg-[#00f3ff] text-[#02060d] hover:bg-cyan-300'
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
                    <span>FALAR (PT-BR)</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleToggleAlwaysListening}
                className={`px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold border flex items-center gap-1.5 transition-colors shrink-0 ${
                  alwaysListening
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                    : 'bg-[#02060d] text-cyan-300/75 border-[#00f3ff]/25 hover:text-white'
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

              <button
                type="button"
                onClick={() => setWakeWordOnly((w) => !w)}
                className={`px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold border flex items-center gap-1.5 transition-colors shrink-0 ${
                  wakeWordOnly
                    ? 'bg-[#ff9900]/20 text-[#ff9900] border-[#ff9900]/50'
                    : 'bg-[#02060d] text-cyan-300/75 border-[#00f3ff]/25 hover:text-white'
                }`}
                title="Quando ativo, na escuta por voz o assistente só executa frases que contiverem a palavra 'Jarvis'"
              >
                <Filter className="w-3.5 h-3.5" />
                <span className="hidden md:inline">
                  FILTRO &ldquo;JARVIS&rdquo;: {wakeWordOnly ? 'ON' : 'OFF'}
                </span>
              </button>

              <form
                onSubmit={handleManualSubmit}
                className="flex-1 flex items-center gap-2 min-w-[200px]"
              >
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder="Digite um comando ou diga 'Ocultar HUD' para modo furtivo..."
                  className="w-full rounded-lg bg-[#02060d]/90 border border-[#00f3ff]/30 px-3.5 py-2 text-xs sm:text-sm text-cyan-50 placeholder:text-cyan-500/50 focus:border-[#00f3ff] focus:outline-none font-sans"
                />
                <button
                  type="submit"
                  disabled={!commandInput.trim() || voiceState === 'processing'}
                  className="px-3.5 py-2 rounded-lg bg-[#00f3ff]/20 hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border border-[#00f3ff]/40 font-display text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-40 shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">EXECUTAR</span>
                </button>
              </form>

              <button
                type="button"
                onClick={() => setIsVoiceModalOpen(true)}
                className={`p-2 rounded-lg border transition-colors shrink-0 ${
                  isElevenLabsConfigured
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                    : 'bg-[#ff9900]/15 border-[#ff9900]/40 text-[#ff9900]'
                }`}
                title="Configurar Voz Neural ElevenLabs"
              >
                <Sparkles className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setTtsEnabled((v) => !v)}
                className={`p-2 rounded-lg border transition-colors shrink-0 ${
                  ttsEnabled
                    ? 'bg-[#00f3ff]/15 border-[#00f3ff]/40 text-[#00f3ff]'
                    : 'bg-[#02060d] border-cyan-900 text-cyan-600'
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

      {/* Modal de Configuração de Voz Neural ElevenLabs */}
      <ElevenLabsVoiceModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        config={elevenLabsConfig}
        onSaveConfig={handleSaveElevenLabsConfig}
        onTestVoice={(testCfg, phrase) => speakWithJarvis(phrase, testCfg)}
      />

      {/* Modal de Configuração de Atalhos e Instalador .BAT */}
      <LocalBridgeModal
        isOpen={isBridgeModalOpen}
        onClose={() => setIsBridgeModalOpen(false)}
        items={items}
        bridgeOnline={bridgeOnline}
        isNativeWindowsServer={telemetry.isNativeWindows}
        onCheckBridge={checkLocalBridge}
        onSaveItem={(newItem) => setItems((prev) => [newItem, ...prev])}
        onDeleteItem={(id) =>
          setItems((prev) => prev.filter((item) => item.id !== id))
        }
      />
    </div>
  );
}
