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
import { LeftHudWing } from './components/LeftHudWing';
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
  onstart?: (() => void) | null;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

const STORAGE_KEY_CATALOG = 'stark_hud_catalog_real_v4';
const STORAGE_KEY_MEMORIES = 'stark_hud_evolutionary_memory_v1';
const STORAGE_KEY_DELETED_PC_ITEMS = 'stark_hud_deleted_pc_items_v1';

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

// ============================================================================
// REGEXES GLOBAIS DE WAKE WORD ("JARVIS" + HOMÓFONOS REAIS PT-PT / PT-BR)
// Declaradas no escopo do módulo para nunca recriarem a cada 1s do relógio!
// ============================================================================
const DIRECT_JARVIS_REGEX =
  /\b(jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles)\b/i;

const PT_HOMOPHONE_PHRASE_ASCII =
  'ja\\s+lhe\\s+disse|ja\\s+lhe|ja\\s+vens|ja\\s+vais|ja\\s+vi|ja\\s+ves|ja\\s+diz|ja\\s+fez|ja\\s+fiz|chaves';

const LEADING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `^(?:(?:ei|oi|ola|fala|ok|ouve|escuta|bom\\s+dia|boa\\s+tarde|boa\\s+noite)\\s+)?(?:${PT_HOMOPHONE_PHRASE_ASCII})\\b`,
  'i'
);

const TRAILING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `\\b(?:${PT_HOMOPHONE_PHRASE_ASCII})$`,
  'i'
);

const LEADING_WAKE_ORIGINAL_REGEX =
  /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)\b[,.\s!:-]*/i;

const TRAILING_WAKE_ORIGINAL_REGEX =
  /[,.\s!:-]*\b(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)[,.\s!?:;-]*$/i;

export default function App() {
  // 1. ESTADO PADRÃO: TELA 100% LIMPA (MODO PURO J.A.R.V.I.S. / FURTIVO)
  const [hudVisible, setHudVisible] = useState<boolean>(false);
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
  const [telemetry, setTelemetry] = useState({
    cpu: 12,
    ram: 38,
    micAmp: 4,
    isNativeWindows: false,
  });

  const [ecoMode, setEcoMode] = useState<boolean>(true);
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
  const [timers, setTimers] = useState<HudTimer[]>(INITIAL_TIMERS);
  const [tasks, setTasks] = useState<HudTask[]>(INITIAL_TASKS);

  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_CHAT_HISTORY);
  const [logs, setLogs] = useState<SystemLogEntry[]>(INITIAL_SYSTEM_LOGS);
  const [voiceState, setVoiceState] = useState<VoiceEngineState>('idle');
  const [alwaysListening, setAlwaysListening] = useState<boolean>(false);
  const [micStreamActive, setMicStreamActive] = useState<boolean>(false);
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(true);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [filteredPreviewText, setFilteredPreviewText] = useState<string>('');
  const [lastSpokenText, setLastSpokenText] = useState<string>('');
  const [commandInput, setCommandInput] = useState<string>('');

  const [isBridgeModalOpen, setIsBridgeModalOpen] = useState<boolean>(false);
  const [f1HudPinned, setF1HudPinned] = useState<boolean>(false);
  const [f1Telemetry, setF1Telemetry] = useState<{
    active: boolean;
    position: number;
    currentLap: number;
    speedKmh: number;
    gear: number;
    engineRpm: number;
    drsActive: boolean;
    drsAllowed: boolean;
    gapToCarAheadSec: number;
    visualTyreCompound: string;
    visualTyreLabelPt: string;
    tyresAgeLaps: number;
    tyresWear: { rl: number; rr: number; fl: number; fr: number };
    maxTyreWear: number;
    mostWornTyreLabelPt: string;
    tyresSurfaceTempC: { rl: number; rr: number; fl: number; fr: number };
    tyresInnerTempC: { rl: number; rr: number; fl: number; fr: number };
    fuelInTankKg: number;
    fuelRemainingLaps: number;
    fuelMix: number;
    ersBatteryPct: number;
    ersDeployMode: number;
    frontLeftWingDamage: number;
    frontRightWingDamage: number;
    rearWingDamage: number;
    floorDamage: number;
    alertsEnabled: boolean;
  } | null>(null);

  // Singleton Refs para Áudio, Reconhecimento de Voz, Anti-Eco e Lock Anti-429
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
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
  const speechLangRef = useRef<'pt-PT' | 'pt-BR'>(speechLang);
  speechLangRef.current = speechLang;
  const lastSpokenJarvisTextRef = useRef<string>('');
  const hudVisibleRef = useRef<boolean>(hudVisible);
  hudVisibleRef.current = hudVisible;
  const elevenLabsConfigRef = useRef<ElevenLabsVoiceConfig>(elevenLabsConfig);
  elevenLabsConfigRef.current = elevenLabsConfig;
  const interimCommitTimerRef = useRef<number | null>(null);
  const pendingInterimRef = useRef<string>('');
  const accumulatedFinalRef = useRef<string>('');
  const lastDraftTextRef = useRef<string>('');
  const autoFullscreenTriggeredRef = useRef<boolean>(false);
  const speakingSafetyTimerRef = useRef<number | null>(null);
  const lastCommandStartMsRef = useRef<number>(0);
  const lastSpeechStartMsRef = useRef<number>(0);
  const lastSpeechEndMsRef = useRef<number>(0);
  const speechTailGuardTimerRef = useRef<number | null>(null);
  const speakWithJarvisRef = useRef<((text: string) => void) | null>(null);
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
  // Controle inteligente de janela pós-pergunta: só abre 9s sem precisar repetir "Jarvis"
  // SE o próprio usuário iniciou por voz E o Jarvis terminou a resposta fazendo uma pergunta direta ("?")
  const activeConversationUntilRef = useRef<number>(0);
  const expectingQuestionReplyRef = useRef<boolean>(false);
  const isRecognitionRunningRef = useRef<boolean>(false);
  const queuedVoiceCommandRef = useRef<{ text: string; viaVoice: boolean } | null>(null);
  const pendingF1VoiceAlertsQueueRef = useRef<string[]>([]);
  const liveTranscriptRef = useRef<string>('');
  liveTranscriptRef.current = liveTranscript;
  const hasGreetedSessionRef = useRef<boolean>(false);
  const pendingStartupGreetingRef = useRef<string | null>(null);
  const speechGenerationIdRef = useRef<number>(0);
  const startVoiceEngineRef = useRef<(() => void) | null>(null);
  const filteredPreviewTimerRef = useRef<number | null>(null);
  const lastRecognitionEventMsRef = useRef<number>(0);
  const lastRecognitionEndMsRef = useRef<number>(0);
  const lastAccumulatedChunkMsRef = useRef<number>(0);
  const lastAudibleMicMsRef = useRef<number>(0);

  const hasWakeWordPhonetic = useCallback((text: string): boolean => {
    const norm = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) return false;
    // 1. Pronúncias diretas de "Jarvis" em qualquer ponto do comando
    if (DIRECT_JARVIS_REGEX.test(norm)) {
      return true;
    }
    // 2. Homófonos reais do sotaque PT-PT / PT-BR no início OU no fim da frase
    // (ex: "já lhe...", "já vi...", "já vês...", "chaves...")
    return (
      LEADING_HOMOPHONE_ASCII_REGEX.test(norm) ||
      TRAILING_HOMOPHONE_ASCII_REGEX.test(norm)
    );
  }, []);

  // Remove APENAS o prefixo/sufixo da wake word no texto original, PRESERVANDO 100% dos acentos (ã, õ, ç, é),
  // maiúsculas e pontuações (como ':' em '17:30' e '.' em 'notas.txt')!
  const stripLeadingWakeWord = useCallback((text: string): string => {
    return text
      .trim()
      .replace(LEADING_WAKE_ORIGINAL_REGEX, '')
      .replace(TRAILING_WAKE_ORIGINAL_REGEX, '')
      .trim();
  }, []);

  const normalizeWakeWordCommand = useCallback((rawText: string): string => {
    const trimmed = rawText.trim();
    if (!trimmed) return '';
    const ascii = trimmed
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Se a palavra "Jarvis" (ou variante direta) já está no texto, apenas padroniza o nome para "Jarvis"
    // preservando 100% dos acentos, maiúsculas e pontuações do resto da frase.
    if (DIRECT_JARVIS_REGEX.test(ascii)) {
      return trimmed.replace(
        /\b(jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles)\b/gi,
        'Jarvis'
      );
    }

    // Se o reconhecedor PT-PT trocou "Jarvis" no início/fim por "Já lhe", "Já vi", "Já vês", "Chaves", etc.,
    // substitui apenas o homófono por "Jarvis" mantendo o comando original intacto!
    if (
      LEADING_HOMOPHONE_ASCII_REGEX.test(ascii) ||
      TRAILING_HOMOPHONE_ASCII_REGEX.test(ascii)
    ) {
      const stripped = stripLeadingWakeWord(trimmed);
      if (!stripped) {
        return 'Jarvis';
      }
      if (LEADING_HOMOPHONE_ASCII_REGEX.test(ascii)) {
        return `Jarvis, ${stripped}`;
      }
      return `${stripped}, Jarvis`;
    }

    return trimmed;
  }, [stripLeadingWakeWord]);

  // Anti-Eco por Comparação de Texto: se nos primeiros 3,5 segundos após a fala do J.A.R.V.I.S.
  // o microfone captar um texto idêntico ou que contenha >= 60% das palavras de lastSpokenJarvisTextRef, descarta na hora!
  const isEchoFromJarvisSpeakers = useCallback((candidateText: string): boolean => {
    const lastSpoken = lastSpokenJarvisTextRef.current;
    if (!lastSpoken) return false;
    const elapsedSinceSpeechEnd = Date.now() - lastSpeechEndMsRef.current;
    if (!isJarvisSpeakingRef.current && elapsedSinceSpeechEnd > 3500) {
      return false;
    }
    const normalizeWords = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const normCandidate = normalizeWords(candidateText);
    const normSpoken = normalizeWords(lastSpoken);
    if (!normCandidate || !normSpoken) return false;

    if (normCandidate === normSpoken) {
      return true;
    }

    const spokenWords = normSpoken.split(' ').filter((w) => w.length >= 2);
    const candidateWords = normCandidate.split(' ').filter((w) => w.length >= 2);
    if (spokenWords.length === 0 || candidateWords.length === 0) return false;

    // Nunca descarta comandos curtos do utilizador (1 a 3 palavras como "jarvis", "sim", "agora", "abrir", "tela")
    // só porque essas palavras apareceram dentro de uma frase longa anterior do J.A.R.V.I.S.
    if (candidateWords.length >= 4 && normSpoken.includes(normCandidate)) {
      return true;
    }

    if (candidateWords.length < 3) {
      return false;
    }

    const spokenSet = new Set(spokenWords);
    const matchedInCandidate = candidateWords.filter((w) => spokenSet.has(w)).length;
    const overlapRatioCandidate = matchedInCandidate / candidateWords.length;
    const overlapRatioSpoken = matchedInCandidate / spokenWords.length;

    return (
      overlapRatioCandidate >= 0.65 ||
      (matchedInCandidate >= 3 && overlapRatioSpoken >= 0.6)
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

  const hasLoadedDiskStateRef = useRef<boolean>(false);

  const sanitizeChefeTextClient = useCallback((rawText: string): string => {
    const list = memoriesRef.current || [];
    const rules = list
      .map((m) => String(m?.fatoOuRegra || ''))
      .filter(
        (r) =>
          r && !r.toLowerCase().includes('tratando o operador como "chefe"')
      );
    if (rules.length === 0) return rawText;

    let preferredName = '';
    for (const r of rules) {
      const m = r.match(
        /(?:cham(?:a-me|e-me|ar-me|ar|e|a)\s+(?:apenas\s+)?(?:de\s+|por\s+)?|tratar\s+(?:o\s+(?:utilizador|usu[aá]rio|operador)\s+)?(?:apenas\s+)?(?:como|por)\s+|meu\s+nome\s+[eé]\s+|prefere\s+ser\s+chamado\s+de\s+)["']?([A-Za-zÀ-ÿ]{2,20})["']?/i
      );
      if (
        m?.[1] &&
        !/^(chefe|mim|assim|isso|mais|nunca|sempre|pelo|pela|meu|nome|utilizador|usuario|operador)$/i.test(
          m[1]
        )
      ) {
        preferredName =
          m[1].charAt(0).toUpperCase() + m[1].slice(1);
        break;
      }
    }

    const combined = rules
      .join(' | ')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const avoidChefe =
      Boolean(preferredName) ||
      /(?:nao|nunca|jamais|evit(?:e|ar|ando)|par(?:e|ar|ou)|deix(?:e|ar)\s+de|sem|proibid[oa])[^|.;]{0,45}\bchefe\b/.test(
        combined
      ) ||
      /\bchefe\b[^|.;]{0,35}(?:proibid[oa]|banid[oa]|nunca|nao\s+usar|evitar)/.test(
        combined
      );

    if (!avoidChefe) return rawText;

    if (preferredName) {
      return rawText
        .replace(/^chefe,\s*/i, `${preferredName}, `)
        .replace(/,\s*chefe([!?.])/gi, `, ${preferredName}$1`)
        .replace(/,\s*chefe,\s*/gi, `, ${preferredName}, `)
        .replace(/\s+chefe([!?.])/gi, ` ${preferredName}$1`)
        .trim();
    }
    return rawText
      .replace(/^chefe[,!\s]+/i, '')
      .replace(/,\s*chefe([!?.])/gi, '$1')
      .replace(/,\s*chefe,\s*/gi, ', ')
      .replace(/\s+chefe([!?.])/gi, '$1')
      .replace(/\bchefe,\s*/gi, '')
      .replace(/^([a-záéíóúâêôãõç])/, (c) => c.toUpperCase())
      .trim();
  }, []);

  const syncRealPcCatalog = useCallback(async (forceRefresh = false) => {
    setIsScanningPc(true);
    try {
      const res = await fetch(
        forceRefresh
          ? '/api/jarvis/pc-catalog?refresh=1'
          : '/api/jarvis/pc-catalog'
      );
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.items)) {
          let deletedIds = new Set<string>();
          try {
            const rawDel = localStorage.getItem(STORAGE_KEY_DELETED_PC_ITEMS);
            if (rawDel) {
              const arr = JSON.parse(rawDel);
              if (Array.isArray(arr)) deletedIds = new Set(arr);
            }
          } catch {
            // ignore
          }
          // Se o utilizador clicou explicitamente em "LER PC" (forceRefresh), limpa os ocultos para reexibir tudo o que está no PC
          if (forceRefresh) {
            deletedIds.clear();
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
    try {
      const rawDel = localStorage.getItem(STORAGE_KEY_DELETED_PC_ITEMS);
      const list: string[] = rawDel ? JSON.parse(rawDel) : [];
      if (!list.includes(id)) {
        list.push(id);
        localStorage.setItem(STORAGE_KEY_DELETED_PC_ITEMS, JSON.stringify(list));
      }
    } catch {
      // ignore
    }
    setItems((prev) => {
      const next = prev.filter((item) => item.id !== id);
      itemsRef.current = next;
      return next;
    });
  }, []);

  const handleDeleteMemoryRule = useCallback((id: string) => {
    setMemories((prev) => {
      const next = prev.filter((m) => m.id !== id);
      memoriesRef.current = next;
      try {
        localStorage.setItem(STORAGE_KEY_MEMORIES, JSON.stringify(next));
      } catch {
        // ignore
      }
      fetch('/api/jarvis/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memories: next,
          tasks: tasksRef.current,
          items: itemsRef.current,
          timers: timersRef.current,
          replaceMemories: true,
        }),
      }).catch(() => {});
      return next;
    });
  }, []);

  // Carrega estado persistido em disco (jarvis-memory.json) + sincroniza catálogo real do PC ao iniciar
  useEffect(() => {
    fetch('/api/jarvis/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((disk) => {
        if (disk) {
          if (Array.isArray(disk.memories) && disk.memories.length > 0) {
            setMemories((prev) => {
              const merged: EvolutionaryMemoryItem[] = [];
              const seen = new Set<string>();
              for (const m of [...disk.memories, ...prev]) {
                const rule = String(m?.fatoOuRegra || '').trim();
                if (!rule || isLegacyDemoMemoryClient(m)) {
                  continue;
                }
                const key = rule.toLowerCase();
                if (!seen.has(key)) {
                  seen.add(key);
                  merged.push(m);
                }
              }
              memoriesRef.current = merged;
              return merged;
            });
          }
          if (Array.isArray(disk.tasks)) {
            const realTasks = (disk.tasks as HudTask[]).filter(
              (t) => !isLegacyDemoTaskClient(t)
            );
            setTasks(realTasks);
          }
          if (Array.isArray(disk.timers) && disk.timers.length > 0) {
            const nowMs = Date.now();
            const restoredTimers: HudTimer[] = disk.timers
              .map((tm: HudTimer) => {
                if (tm.running && !tm.completed && tm.targetTimestampMs) {
                  const rem = Math.max(
                    1,
                    Math.round((tm.targetTimestampMs - nowMs) / 1000)
                  );
                  return { ...tm, remainingSeconds: rem };
                }
                return tm;
              })
              .filter((tm: HudTimer) => !tm.completed);
            setTimers(restoredTimers);
          }
        }
        hasLoadedDiskStateRef.current = true;
        syncRealPcCatalog(false);
      })
      .catch(() => {
        hasLoadedDiskStateRef.current = true;
        syncRealPcCatalog(false);
      });
  }, [syncRealPcCatalog]);

  // Salva no localStorage + sincroniza com arquivo local jarvis-memory.json (após carregar do disco)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(items));
      localStorage.setItem(STORAGE_KEY_MEMORIES, JSON.stringify(memories));
    } catch {
      // ignore
    }
    const syncTimer = window.setTimeout(() => {
      if (!hasLoadedDiskStateRef.current) return;
      fetch('/api/jarvis/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memories, tasks, items, timers }),
      }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(syncTimer);
  }, [items, memories, tasks, timers]);

  // Cleanup completo no desmonte do componente (Zero Memory Leaks)
  useEffect(() => {
    return () => {
      if (restartTimeoutRef.current) {
        window.clearTimeout(restartTimeoutRef.current);
      }
      if (speechTailGuardTimerRef.current) {
        window.clearTimeout(speechTailGuardTimerRef.current);
      }
      if (subtitleTimeoutRef.current) {
        window.clearTimeout(subtitleTimeoutRef.current);
      }
      if (filteredPreviewTimerRef.current) {
        window.clearTimeout(filteredPreviewTimerRef.current);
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
          setF1Telemetry((prevF1) => {
            if (!data.f1Telemetry) {
              return prevF1 === null ? null : null;
            }
            return data.f1Telemetry;
          });
          // Se houver alerta de rádio F1 na fila e o piloto NÃO estiver falando agora, reproduz!
          const isUserSpeakingNow = Boolean(
            liveTranscriptRef.current.trim() ||
              accumulatedFinalRef.current.trim() ||
              pendingInterimRef.current.trim()
          );
          if (
            typeof data.f1VoiceAlert === 'string' &&
            data.f1VoiceAlert.trim()
          ) {
            const alertText = data.f1VoiceAlert.trim();
            setMessages((prev) => [
              {
                id: `f1-${Date.now()}`,
                sender: 'jarvis',
                text: alertText,
                timestamp: new Date().toTimeString().slice(0, 8),
              },
              ...prev,
            ]);
            if (
              !isJarvisSpeakingRef.current &&
              !isProcessingCommandRef.current &&
              !isUserSpeakingNow
            ) {
              speakWithJarvisRef.current?.(alertText);
            } else if (!pendingF1VoiceAlertsQueueRef.current.includes(alertText)) {
              pendingF1VoiceAlertsQueueRef.current.push(alertText);
            }
          } else if (
            pendingF1VoiceAlertsQueueRef.current.length > 0 &&
            !isJarvisSpeakingRef.current &&
            !isProcessingCommandRef.current &&
            !isUserSpeakingNow
          ) {
            const deferredAlert = pendingF1VoiceAlertsQueueRef.current.shift();
            if (deferredAlert) {
              speakWithJarvisRef.current?.(deferredAlert);
            }
          }
        }
      } catch {
        // ignore
      }
    };
    fetchTelemetry();
    const telemetryTimer = setInterval(fetchTelemetry, 2800);

    // Saudação Automática Inicial com Hora Humana + Temperatura e Clima Local Real
    const fetchInitialGreeting = async () => {
      if (hasGreetedSessionRef.current) return;
      try {
        const res = await fetch('/api/jarvis/greeting');
        if (res.ok) {
          const data = await res.json();
          if (data?.greeting && !hasGreetedSessionRef.current) {
            hasGreetedSessionRef.current = true;
            const greetTxt = String(data.greeting).trim();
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
            // Só fala imediatamente se o AudioContext já estiver desbloqueado;
            // caso contrário guarda para a primeira interação sem travar o motor de voz antecipadamente!
            if (
              audioCtxRef.current &&
              audioCtxRef.current.state === 'running'
            ) {
              speakWithJarvisRef.current?.(greetTxt);
            } else {
              pendingStartupGreetingRef.current = greetTxt;
            }
          }
        }
      } catch {
        // ignore
      }
    };
    const greetTimer = window.setTimeout(fetchInitialGreeting, 700);

    const playPendingGreetingOnFirstInteraction = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      // Se o primeiro clique já foi na Esfera ou botão de microfone, prioriza a escuta sem interromper com a saudação!
      if (target?.closest('[data-jarvis-mic-trigger="true"]')) {
        pendingStartupGreetingRef.current = null;
        return;
      }
      if (
        pendingStartupGreetingRef.current &&
        !isJarvisSpeakingRef.current &&
        !alwaysListeningRef.current
      ) {
        const txt = pendingStartupGreetingRef.current;
        pendingStartupGreetingRef.current = null;
        speakWithJarvisRef.current?.(txt);
      }
    };
    window.addEventListener('pointerdown', playPendingGreetingOnFirstInteraction, {
      once: true,
    });

    return () => {
      clearInterval(clockTimer);
      clearInterval(telemetryTimer);
      clearTimeout(greetTimer);
      window.removeEventListener(
        'pointerdown',
        playPendingGreetingOnFirstInteraction
      );
    };
  }, [triggerSubtitleBriefly]);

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
              speakWithJarvisRef.current?.(spokenAlert);
            } else {
              pendingF1VoiceAlertsQueueRef.current.unshift(spokenAlert);
            }
          }, 450);
        } else {
          pendingF1VoiceAlertsQueueRef.current.unshift(spokenAlert);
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
    async (text: string, overrideConfig?: ElevenLabsVoiceConfig) => {
      const cleanText = sanitizeChefeTextClient(text.trim());
      if (!cleanText) return;

      const mySpeechGen = ++speechGenerationIdRef.current;

      lastSpokenJarvisTextRef.current = cleanText;
      setLastSpokenText(cleanText);
      triggerSubtitleBriefly(7000);

      if (!ttsEnabled) {
        setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
        return;
      }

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
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }

      // Watchdog de segurança dinâmico proporcional ao tamanho da fala (nunca corta falas longas no meio!)
      if (speakingSafetyTimerRef.current) {
        window.clearTimeout(speakingSafetyTimerRef.current);
      }
      const dynamicWatchdogMs = Math.max(
        10000,
        Math.min(26000, cleanText.length * 90)
      );
      speakingSafetyTimerRef.current = window.setTimeout(() => {
        if (isJarvisSpeakingRef.current) {
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          lastDraftTextRef.current = '';
          lastSpeechEndMsRef.current = Date.now();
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
        }
      }, dynamicWatchdogMs);

      const resumeListeningAfterSpeech = () => {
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
        lastSpeechEndMsRef.current = Date.now();
        setRealTtsAudioActive(false);

        if (pendingF1VoiceAlertsQueueRef.current.length > 0) {
          const nextAlert = pendingF1VoiceAlertsQueueRef.current.shift()?.trim();
          if (nextAlert) {
            speechTailGuardTimerRef.current = window.setTimeout(() => {
              speechTailGuardTimerRef.current = null;
              const isUserSpeakingNow = Boolean(
                liveTranscriptRef.current.trim() ||
                  accumulatedFinalRef.current.trim() ||
                  pendingInterimRef.current.trim()
              );
              if (!isUserSpeakingNow && !isProcessingCommandRef.current) {
                speakWithJarvisRef.current?.(nextAlert);
              } else {
                pendingF1VoiceAlertsQueueRef.current.unshift(nextAlert);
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

          // Se chegou algum alerta de rádio F1 durante os 450ms de Tail Guard e o piloto não está falando,
          // reproduz imediatamente sem esperar os 2,8s do próximo ciclo de polling!
          const isUserSpeakingAfterTail = Boolean(
            liveTranscriptRef.current.trim() ||
              accumulatedFinalRef.current.trim() ||
              pendingInterimRef.current.trim()
          );
          if (
            pendingF1VoiceAlertsQueueRef.current.length > 0 &&
            !isProcessingCommandRef.current &&
            !isUserSpeakingAfterTail
          ) {
            const queuedAlert = pendingF1VoiceAlertsQueueRef.current
              .shift()
              ?.trim();
            if (queuedAlert) {
              speakWithJarvisRef.current?.(queuedAlert);
              return;
            }
          }

          if (shouldOpenFollowUpWindow) {
            activeConversationUntilRef.current = Date.now() + 9000;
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

      // 1. Tentativa Primária: Motor Neural do Servidor (Antônio/Duarte Neural 100% Gratuito & Ilimitado OU ElevenLabs com Cache + AnalyserNode)
      if (cfg.enabled) {
        const t0 = performance.now();
        try {
          const { blob, fromCache } = await synthesizeElevenLabsSpeechBlob(
            cleanText,
            cfg
          );
          if (mySpeechGen !== speechGenerationIdRef.current) {
            return;
          }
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
                pendingStartupGreetingRef.current = null;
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
            activeTtsSourceRef.current = sourceNode;
            return;
          }
        } catch (err: unknown) {
          if (mySpeechGen !== speechGenerationIdRef.current) {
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
        const isFemaleName = (n: string) =>
          /maria|francisca|raquel|fernanda|luciana|heloisa|thalita|camila|vitoria|female|mulher/i.test(
            n
          );
        const ptVoice =
          voices.find(
            (v) =>
              v.lang.toLowerCase().includes('pt') &&
              /antonio|duarte|daniel|julio|nicolau|humberto|valerio|male/i.test(
                v.name.toLowerCase()
              )
          ) ||
          voices.find(
            (v) =>
              v.lang.toLowerCase().includes('pt') && !isFemaleName(v.name)
          ) ||
          voices.find((v) => v.lang.toLowerCase().includes('pt'));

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

      // 3. Mostrar Telemetria F1 25 ("mostrar telemetria", "abrir telemetria", "telemetria f1")
      if (
        /^(mostrar|mostra|abrir|abre|exibir|exibe|ativar|ativa)\s+(a\s+|o\s+)?(painel\s+de\s+)?telemetria(\s+f1|\s+da\s+pista|\s+do\s+carro)?$/.test(
          norm
        ) ||
        norm === 'mostrar telemetria' ||
        norm === 'telemetria f1'
      ) {
        setHudVisible(true);
        setF1HudPinned(true);
        setOnDemandWing('none');
        appendLog(
          'INFO',
          'HUD.F1_TELEMETRY("SHOW")',
          'Painel Holográfico de Telemetria F1 25 exibido.',
          1
        );
        replyAndRecord(
          'Telemetria de pista F1 25 projetada no HUD! Pneus, combustível, bateria ERS e aerodinâmica visíveis.'
        );
        return true;
      }

      // 4. Ocultar Telemetria F1 25 ("ocultar telemetria", "fechar telemetria")
      if (
        /^(ocultar|oculta|esconder|esconde|fechar|fecha)\s+(a\s+|o\s+)?(painel\s+de\s+)?telemetria(\s+f1)?$/.test(
          norm
        )
      ) {
        setF1HudPinned(false);
        appendLog(
          'INFO',
          'HUD.F1_TELEMETRY("HIDE")',
          'Painel de Telemetria F1 recolhido.',
          1
        );
        replyAndRecord('Painel de telemetria recolhido.');
        return true;
      }

      return false;
    },
    [appendLog, speakWithJarvis, stripLeadingWakeWord]
  );

  // Processa todas as conversas e ordens através do Cérebro Real do Gemini com Histórico e Function Calling
  const processUserCommand = useCallback(
    async (rawCommand: string, viaVoice = false) => {
      const trimmedCmd = rawCommand.trim();
      if (!trimmedCmd) return;

      if (viaVoice && !isWakeWordOrFollowUpActive(trimmedCmd)) {
        return;
      }

      // Fecha imediatamente a janela temporária de captura ao despachar o comando
      // (só voltará a abrir por 9s se este comando foi por voz, continha a wake word e o Jarvis responder com uma pergunta "?")
      const hadExplicitWakeWord = hasWakeWordPhonetic(trimmedCmd);
      const cleanCmd = viaVoice
        ? normalizeWakeWordCommand(trimmedCmd)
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
        const res = await fetch('/api/jarvis/command', {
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
            evolutionaryMemories: memoriesRef.current,
            recentMessages: previousHistory,
            voiceId:
              elevenLabsConfigRef.current?.voiceId || 'edge_antonio_neural',
          }),
        });
        window.clearTimeout(cmdTimeout);

        const data = await res.json();
        if (!res.ok || data.error) {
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

        // Aguarda o resultado real do Windows antes de falar para ferramentas que retornam diagnóstico/relatório dinâmico
        // (Visão da Tela, Clipboard, Relatório de Sistema, Fechar Programa, Último Download, Organizar Downloads e Engenheiro F1).
        const needsDeferredSpeech = rawCalls.some(
          (fc: { name?: string; args?: Record<string, unknown> }) =>
            fc.name === 'analisarTelaWindows' ||
            fc.name === 'processarAreaDeTransferencia' ||
            (fc.name === 'controlarSistemaWindows' &&
              (fc.args?.operacao === 'relatorio_sistema' ||
                fc.args?.operacao === 'fechar_programa' ||
                fc.args?.operacao === 'abrir_ultimo_download' ||
                fc.args?.operacao === 'organizar_downloads' ||
                fc.args?.operacao === 'f1_engenheiro_pista'))
        );

        const initialReply =
          data.reply || 'Comando processado com sucesso, chefe.';
        let hasAlreadySpoken = false;
        if (!needsDeferredSpeech) {
          hasAlreadySpoken = true;
          if (viaVoice && hadExplicitWakeWord && /\?\s*$/.test(initialReply)) {
            expectingQuestionReplyRef.current = true;
          }
          speakWithJarvis(initialReply);
        }

        for (const fc of rawCalls) {
          const args = (fc.args || {}) as Record<string, unknown>;

          switch (fc.name) {
            case 'controlarMidiaPC': {
              const acao = String(args.acao || 'play_pause');
              const mediaRes = await fetch('/api/jarvis/execute-native', {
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
                const clickRes = await fetch('/api/jarvis/vision-click', {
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
                const ytRes = await fetch('/api/jarvis/youtube-play', {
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
                const closeRes = await fetch('/api/jarvis/smart-close', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ query: alvo }),
                });
                const closeData = await closeRes.json();
                appendLog(
                  'BRIDGE',
                  closeData.command || `WIN32.UNDO_CLOSE("${alvo}")`,
                  `Ação desfeita / janela encerrada: ${closeData.closedName || alvo}`,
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
              const visRes = await fetch('/api/jarvis/vision-native', {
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
              const clipRes = await fetch('/api/jarvis/clipboard', {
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
                const closeRes = await fetch('/api/jarvis/smart-close', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ query: parametro || 'programa' }),
                });
                const closeData = await closeRes.json();
                if (closeData?.spokenReply) {
                  overrideSpokenReply = closeData.spokenReply;
                }
                executedCalls.push({
                  id: `fc-close-${Date.now()}`,
                  name: 'controlarSistemaWindows',
                  args,
                  windowsCommand:
                    closeData.command || `taskkill /F /IM "${parametro}" /T`,
                  executionMode: closeData.nativeExecuted
                    ? 'nativo_pc'
                    : 'simulacao_web',
                  status: 'sucesso',
                  timestamp: now,
                });
              } else {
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
              const acao = String(args.acao || 'adicionar_tarefa');
              const descricao = String(args.descricao || 'Aviso Agendado');
              const tempoSegundos = Number(args.tempoSegundos || 0);
              const horarioAlvoRaw = String(args.horarioAlvo || '').trim();

              // Verifica se há um horário exato "HH:MM" ou "17 horas" no parâmetro ou no próprio comando
              const timeMatch =
                horarioAlvoRaw.match(/(\d{1,2})(?:[:h](\d{2}))?/) ||
                (acao === 'agendar_horario'
                  ? cleanCmd.match(/\b(\d{1,2})\s*(?:horas?|h|:)\s*(\d{2})?\b/i)
                  : null);

              if (acao === 'agendar_horario' || (horarioAlvoRaw && timeMatch)) {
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
                // Se o horário já passou hoje, agenda para amanhã nesse mesmo horário
                if (targetDate.getTime() <= nowDate.getTime()) {
                  targetDate.setDate(targetDate.getDate() + 1);
                }
                const secsUntilTarget = Math.max(
                  5,
                  Math.round((targetDate.getTime() - nowDate.getTime()) / 1000)
                );
                const hhmmStr = `${String(targetHour).padStart(2, '0')}:${String(targetMin).padStart(2, '0')}`;

                setTimers((prev) => [
                  {
                    id: `tm-clock-${Date.now()}`,
                    label: `${hhmmStr} — ${descricao.toUpperCase()}`,
                    totalSeconds: secsUntilTarget,
                    remainingSeconds: secsUntilTarget,
                    running: true,
                    completed: false,
                    targetTimeHHMM: hhmmStr,
                    targetTimestampMs: targetDate.getTime(),
                  },
                  ...prev,
                ]);
              } else if (acao === 'criar_timer' || tempoSegundos > 0) {
                const secs = tempoSegundos > 0 ? tempoSegundos : 120;
                setTimers((prev) => [
                  {
                    id: `tm-${Date.now()}`,
                    label: descricao.toUpperCase(),
                    totalSeconds: secs,
                    remainingSeconds: secs,
                    running: true,
                    completed: false,
                    targetTimestampMs: Date.now() + secs * 1000,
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
          overrideSpokenReply ||
          data.reply ||
          'Entendido, chefe.';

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

        if (!hasAlreadySpoken) {
          if (viaVoice && hadExplicitWakeWord && /\?\s*$/.test(reply)) {
            expectingQuestionReplyRef.current = true;
          }
          speakWithJarvis(reply);
        }
      } catch (err: unknown) {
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
        isProcessingCommandRef.current = false;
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
      executeOnWindows,
      appendLog,
      speakWithJarvis,
      triggerSubtitleBriefly,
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
      setVoiceState(alwaysListeningRef.current ? 'listening' : 'idle');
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
      const audioNodes = getOrCreateAnalyser();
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

      // Assim que "Jarvis" (ou variação fonética válida) for detectado em qualquer bloco interim ou final,
      // abre imediatamente uma janela de escuta ativa de 8 segundos para que blocos seguintes da mesma frase
      // no motor pt-PT nunca sejam descartados se vierem separados!
      if (hasWakeWordPhonetic(finalChunk) || hasWakeWordPhonetic(interim)) {
        activeConversationUntilRef.current = Math.max(
          activeConversationUntilRef.current,
          Date.now() + 8000
        );
      }

      // Acumula pedaços finalizados (isFinal) sem cortar a frase do usuário no meio!
      if (finalChunk.trim()) {
        // Anti-Eco Textual no bloco finalizado: descarta se for eco das caixas de som (>= 60% de palavras iguais nos primeiros 3,5s)
        if (isEchoFromJarvisSpeakers(finalChunk)) {
          accumulatedFinalRef.current = '';
          pendingInterimRef.current = '';
          lastDraftTextRef.current = '';
          setLiveTranscript('');
          return;
        }

        const nowChunkMs = Date.now();
        // Se havia um resíduo antigo (> 4s atrás) que não tinha wake word, limpa antes de juntar a nova fala
        if (
          accumulatedFinalRef.current &&
          nowChunkMs - lastAccumulatedChunkMsRef.current > 4000 &&
          !isWakeWordOrFollowUpActive(accumulatedFinalRef.current)
        ) {
          accumulatedFinalRef.current = '';
        }

        const candidateAccumulated = [
          accumulatedFinalRef.current,
          finalChunk.trim(),
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

        accumulatedFinalRef.current = candidateAccumulated;
        lastAccumulatedChunkMsRef.current = nowChunkMs;

        if (hasWakeWordPhonetic(candidateAccumulated)) {
          activeConversationUntilRef.current = Math.max(
            activeConversationUntilRef.current,
            nowChunkMs + 8000
          );
        }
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

      // Anti-Eco Textual: se nos primeiros 3,5s após a fala do J.A.R.V.I.S. o microfone captar um texto idêntico
      // ou com >= 60% das palavras da resposta anterior, descarta imediatamente e limpa liveTranscript!
      if (isEchoFromJarvisSpeakers(fullDraft)) {
        accumulatedFinalRef.current = '';
        pendingInterimRef.current = '';
        lastDraftTextRef.current = '';
        setLiveTranscript('');
        return;
      }

      if (hasWakeWordPhonetic(fullDraft)) {
        activeConversationUntilRef.current = Math.max(
          activeConversationUntilRef.current,
          Date.now() + 8000
        );
      }

      const isAllowedByFilter = isWakeWordOrFollowUpActive(fullDraft);

      // Se o FILTRO "JARVIS": ON estiver ativo e a fala ainda não tiver "Jarvis" / homófono,
      // limpa qualquer timer pendente para nunca ocorrer commit fantasma e mostra aviso discreto por ~2,2s!
      if (!isAllowedByFilter) {
        if (interimCommitTimerRef.current) {
          window.clearTimeout(interimCommitTimerRef.current);
          interimCommitTimerRef.current = null;
        }
        lastDraftTextRef.current = '';
        setLiveTranscript('');
        setFilteredPreviewText(fullDraft);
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

      // Exibe na legenda o comando válido em tempo real (normalizando homófonos PT-PT para "Jarvis")
      const displayDraft = normalizeWakeWordCommand(fullDraft);
      setLiveTranscript(displayDraft);
      triggerSubtitleBriefly(5500);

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

      // Verifica se o usuário disse APENAS "Jarvis" OU se parou no meio de uma frase incompleta ("Jarvis abre o jogo...")
      const wordsBeyondWakeWord = stripLeadingWakeWord(fullDraft).replace(
        /[^a-zA-ZÀ-ÿ0-9]/g,
        ''
      );

      const isIncompleteCommandTail =
        /\b(abrir|abre|abra|iniciar|inicia|jogar|joga|executar|executa|rodar|roda|fechar|fecha)(?:\s+(?:o|a|os|as|um|uma|meu|minha))?(?:\s+(?:jogo|game|programa|aplicativo|app|pasta))?$/i.test(
          cleanAscii
        );

      const silenceWaitMs =
        wordsBeyondWakeWord.length === 0 || isIncompleteCommandTail
          ? 2700
          : pendingInterimRef.current.length > 0
          ? 1450
          : 1100;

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
        lastDraftTextRef.current = '';
        interimCommitTimerRef.current = null;
        setLiveTranscript('');

        if (
          completeSentence &&
          !isJarvisSpeakingRef.current &&
          isWakeWordOrFollowUpActive(completeSentence)
        ) {
          const normalizedSentence = normalizeWakeWordCommand(completeSentence);
          processUserCommandRef.current?.(normalizedSentence, true);
        }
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
              (typeof document.hasFocus === 'function' && !document.hasFocus())));
        if (alwaysListeningRef.current && isBackgroundOrAlreadyAuthorized) {
          if (restartTimeoutRef.current) {
            window.clearTimeout(restartTimeoutRef.current);
          }
          restartTimeoutRef.current = window.setTimeout(() => {
            if (!alwaysListeningRef.current || isJarvisSpeakingRef.current) return;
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
          if (!alwaysListeningRef.current || isJarvisSpeakingRef.current || isRecognitionRunningRef.current) return;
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
        (accumulatedFinalRef.current.trim() || pendingInterimRef.current.trim()) &&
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
        setLiveTranscript('');
        if (
          leftover &&
          !isEchoFromJarvisSpeakers(leftover) &&
          isWakeWordOrFollowUpActive(leftover)
        ) {
          processUserCommandRef.current?.(
            normalizeWakeWordCommand(leftover),
            true
          );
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
          if (!alwaysListeningRef.current || isJarvisSpeakingRef.current) return;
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
              // Recria uma instância limpa caso o navegador tenha descartado a anterior
              restartTimeoutRef.current = window.setTimeout(() => {
                if (alwaysListeningRef.current && !isJarvisSpeakingRef.current && !isRecognitionRunningRef.current) {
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
            if (alwaysListeningRef.current && !isJarvisSpeakingRef.current && !isRecognitionRunningRef.current) {
              startVoiceEngineRef.current?.();
            }
          }, 450);
        } else {
          setVoiceState('idle');
        }
      }
    }
  }, [
    getOrCreateAnalyser,
    hasWakeWordPhonetic,
    isEchoFromJarvisSpeakers,
    isWakeWordOrFollowUpActive,
    normalizeWakeWordCommand,
    stripLeadingWakeWord,
    triggerSubtitleBriefly,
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
  }, []);

  const handleToggleCoreListening = useCallback(() => {
    speechGenerationIdRef.current += 1;
    pendingStartupGreetingRef.current = null;
    // Ao clicar na Esfera para ativar a voz, garante que entre em Tela Cheia (sem abas) automaticamente!
    if (typeof document !== 'undefined' && !document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }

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
  }, [voiceState, stopAudioAndVoiceEngine, startAudioAndVoiceEngine]);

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
              const errMsg = err instanceof Error ? err.message : String(err || '');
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
          lastAudibleMicMsRef.current > lastRecognitionEventMsRef.current + 12000 &&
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
  }, [startAudioAndVoiceEngine]);

  const handleToggleAlwaysListening = () => {
    const next = !alwaysListeningRef.current;
    if (next) {
      setAlwaysListening(true);
      alwaysListeningRef.current = true;
      startAudioAndVoiceEngine();
    } else {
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
    if (
      amp >= 14 &&
      alwaysListeningRef.current &&
      !isJarvisSpeakingRef.current &&
      !isProcessingCommandRef.current
    ) {
      lastAudibleMicMsRef.current = Date.now();
    }
    setTelemetry((prev) =>
      prev.micAmp === amp ? prev : { ...prev, micAmp: amp }
    );
  }, []);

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
              onVolumeChange={handleVolumeLevelUpdate}
              onClickCore={handleToggleCoreListening}
            />

            {/* Legenda Holográfica Translúcida */}
            <div
              className={`mt-3 max-w-2xl px-6 py-3 rounded-2xl border border-[#00f3ff]/20 bg-[#030b17]/75 text-center transition-all duration-500 ${
                (showActiveSubtitle && (liveTranscript || lastSpokenText)) ||
                filteredPreviewText
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-2 pointer-events-none'
              }`}
            >
              <p className="font-sans text-sm sm:text-base text-cyan-50/95 tracking-wide leading-relaxed drop-shadow-[0_0_12px_rgba(0,243,255,0.35)]">
                {liveTranscript ? (
                  <span className="text-[#ff9900] font-semibold">
                    &ldquo;{liveTranscript}...&rdquo;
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
                voiceState === 'listening'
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
                onClick={() => setF1HudPinned((p) => !p)}
                className={`px-3 py-1.5 rounded-lg font-mono text-xs font-bold border flex items-center gap-1.5 transition-colors ${
                  f1Telemetry?.active || f1HudPinned
                    ? 'bg-[#00f3ff]/20 text-[#00f3ff] border-[#00f3ff]/60'
                    : 'bg-[#040d1a] text-cyan-300 border-[#00f3ff]/30 hover:border-[#00f3ff]'
                }`}
                title="Exibir/Ocultar Painel Holográfico de Telemetria F1 25 (ou diga 'Jarvis, mostrar telemetria')"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>TELEMETRIA F1 25</span>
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
                onDeleteMemory={handleDeleteMemoryRule}
              />
            </div>

            <div className="col-span-1 lg:col-span-6 h-full min-h-0 flex flex-col items-center justify-center relative">
              <div
                data-jarvis-mic-trigger="true"
                className="flex-1 min-h-0 flex items-center justify-center w-full"
              >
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

              {/* PAINEL HOLOGRÁFICO DE TELEMETRIA F1 25 (Exibido no HUD quando o F1 25 está ativo ou fixado) */}
              {(f1Telemetry?.active || f1HudPinned) && (() => {
                const f1 = f1Telemetry || {
                  active: false,
                  position: 1,
                  currentLap: 1,
                  speedKmh: 0,
                  gear: 1,
                  engineRpm: 0,
                  drsActive: false,
                  drsAllowed: false,
                  gapToCarAheadSec: 0,
                  visualTyreCompound: 'SOFT',
                  visualTyreLabelPt: 'Macio',
                  tyresAgeLaps: 0,
                  tyresWear: { rl: 0, rr: 0, fl: 0, fr: 0 },
                  maxTyreWear: 0,
                  mostWornTyreLabelPt: 'dianteiro esquerdo',
                  tyresSurfaceTempC: { rl: 85, rr: 85, fl: 88, fr: 88 },
                  tyresInnerTempC: { rl: 92, rr: 92, fl: 95, fr: 95 },
                  fuelInTankKg: 15.0,
                  fuelRemainingLaps: 1.5,
                  fuelMix: 1,
                  ersBatteryPct: 100,
                  ersDeployMode: 1,
                  frontLeftWingDamage: 0,
                  frontRightWingDamage: 0,
                  rearWingDamage: 0,
                  floorDamage: 0,
                  alertsEnabled: true,
                };
                const compoundBadgeStyle =
                  f1.visualTyreCompound === 'SOFT'
                    ? 'border-red-500 text-red-400 bg-red-500/15'
                    : f1.visualTyreCompound === 'MEDIUM'
                    ? 'border-yellow-400 text-yellow-300 bg-yellow-400/15'
                    : f1.visualTyreCompound === 'HARD'
                    ? 'border-slate-200 text-white bg-white/15'
                    : f1.visualTyreCompound === 'INTER'
                    ? 'border-emerald-400 text-emerald-300 bg-emerald-500/15'
                    : 'border-sky-400 text-sky-300 bg-sky-500/15';
                const wearColor = (w: number) =>
                  w >= 70
                    ? 'text-red-400 border-red-500/50 bg-red-500/15'
                    : w >= 50
                    ? 'text-[#ff9900] border-[#ff9900]/50 bg-[#ff9900]/15'
                    : 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
                const ersModeLabels = ['OFF', 'MÉDIO', 'HOTLAP', 'OVERTAKE'];
                const ersModeText = ersModeLabels[f1.ersDeployMode] || 'MÉDIO';
                const maxWingDmg = Math.max(
                  f1.frontLeftWingDamage,
                  f1.frontRightWingDamage,
                  f1.rearWingDamage,
                  f1.floorDamage
                );

                return (
                  <div className="w-full max-w-xl mb-2 px-3.5 py-2.5 rounded-lg hud-panel border border-[#00f3ff]/35 space-y-2 animate-in fade-in duration-200">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#00f3ff]/20 pb-1.5 font-mono text-[10px]">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            f1.active
                              ? 'bg-emerald-400 animate-pulse'
                              : 'bg-[#ff9900]'
                          }`}
                        />
                        <span className="font-bold tracking-wider text-[#00f3ff]">
                          ENGENHEIRO DE PISTA F1 25 // UDP 20777
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#00f3ff]/15 text-cyan-100 font-bold">
                          P{f1.position || '-'} · VOLTA {f1.currentLap || 0}
                        </span>
                        {f1.gapToCarAheadSec > 0 && (
                          <span className="text-cyan-300">
                            GAP +{f1.gapToCarAheadSec.toFixed(1)}s
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded border font-bold ${
                            f1.drsActive
                              ? 'border-emerald-400 bg-emerald-500/25 text-emerald-300'
                              : f1.drsAllowed
                              ? 'border-[#ff9900] bg-[#ff9900]/20 text-[#ff9900]'
                              : 'border-cyan-800 text-cyan-500'
                          }`}
                        >
                          {f1.drsActive
                            ? 'DRS ON'
                            : f1.drsAllowed
                            ? 'DRS PRONTO'
                            : 'DRS OFF'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded border font-bold ${compoundBadgeStyle}`}
                        >
                          {f1.visualTyreCompound} ({f1.visualTyreLabelPt.toUpperCase()} · {f1.tyresAgeLaps}V)
                        </span>
                      </div>
                    </div>

                    {/* Grid de 4 Pneus + Combustível + Bateria ERS + Danos */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px]">
                      {/* Desgaste dos 4 Pneus */}
                      <div className="col-span-2 grid grid-cols-4 gap-1.5">
                        {[
                          {
                            code: 'FL',
                            wear: f1.tyresWear.fl,
                            temp: f1.tyresInnerTempC.fl,
                          },
                          {
                            code: 'FR',
                            wear: f1.tyresWear.fr,
                            temp: f1.tyresInnerTempC.fr,
                          },
                          {
                            code: 'RL',
                            wear: f1.tyresWear.rl,
                            temp: f1.tyresInnerTempC.rl,
                          },
                          {
                            code: 'RR',
                            wear: f1.tyresWear.rr,
                            temp: f1.tyresInnerTempC.rr,
                          },
                        ].map((tyre) => (
                          <div
                            key={tyre.code}
                            className={`px-2 py-1 rounded border text-center ${wearColor(
                              tyre.wear
                            )}`}
                          >
                            <div className="text-[9px] opacity-80 font-bold">
                              PNEU {tyre.code}
                            </div>
                            <div className="text-xs font-extrabold tabular-nums">
                              {tyre.wear}%
                            </div>
                            <div className="text-[9px] opacity-75 tabular-nums">
                              {tyre.temp}°C
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Combustível Restante em Voltas */}
                      <div
                        className={`px-2.5 py-1 rounded border flex flex-col justify-between ${
                          f1.fuelRemainingLaps < 0.4
                            ? 'border-red-500/60 bg-red-500/15 text-red-300'
                            : 'border-[#00f3ff]/25 bg-[#020813]/80 text-cyan-100'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[9px] text-cyan-400/80">
                          <span>COMBUSTÍVEL</span>
                          <span>{f1.fuelInTankKg.toFixed(1)}kg</span>
                        </div>
                        <div className="text-xs font-extrabold tabular-nums">
                          {f1.fuelRemainingLaps >= 0 ? '+' : ''}
                          {f1.fuelRemainingLaps.toFixed(2)} VOLTAS
                        </div>
                        <div className="text-[9px] opacity-75">
                          {f1.fuelRemainingLaps < 0.4
                            ? 'LIFT & COAST!'
                            : 'MARGEM OK'}
                        </div>
                      </div>

                      {/* Bateria ERS + Danos de Asa */}
                      <div className="px-2.5 py-1 rounded border border-[#00f3ff]/25 bg-[#020813]/80 flex flex-col justify-between">
                        <div className="flex items-center justify-between text-[9px]">
                          <span className="text-cyan-400/80">
                            ERS ({ersModeText})
                          </span>
                          <span className="font-bold text-[#ff9900] tabular-nums">
                            {f1.ersBatteryPct}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-cyan-950 overflow-hidden my-0.5">
                          <div
                            className={`h-full transition-all duration-200 ${
                              f1.ersBatteryPct <= 15
                                ? 'bg-red-500'
                                : 'bg-[#ff9900]'
                            }`}
                            style={{ width: `${f1.ersBatteryPct}%` }}
                          />
                        </div>
                        <div
                          className={`text-[9px] font-bold truncate ${
                            maxWingDmg >= 25
                              ? 'text-red-400'
                              : maxWingDmg > 0
                              ? 'text-[#ff9900]'
                              : 'text-emerald-400'
                          }`}
                        >
                          {maxWingDmg > 0
                            ? `DANO ASA E:${f1.frontLeftWingDamage}% D:${f1.frontRightWingDamage}% T:${f1.rearWingDamage}%`
                            : 'AERODINÂMICA 100% OK'}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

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
                data-jarvis-mic-trigger="true"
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
                    <span>FALAR ({speechLang.toUpperCase()})</span>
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
                className="px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold border bg-[#00f3ff]/15 text-cyan-200 border-[#00f3ff]/40 hover:bg-[#00f3ff]/25 hover:text-white flex items-center gap-1.5 transition-colors shrink-0"
                title="Alternar motor de reconhecimento de voz entre Português de Portugal (PT-PT) e Português do Brasil (PT-BR)"
              >
                <span>IDIOMA: {speechLang.toUpperCase()}</span>
              </button>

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
        bridgeOnline={telemetry.isNativeWindows}
        isNativeWindowsServer={telemetry.isNativeWindows}
        onCheckBridge={async () => telemetry.isNativeWindows}
        onSaveItem={(newItem) => setItems((prev) => [newItem, ...prev])}
        onDeleteItem={(id) =>
          setItems((prev) => prev.filter((item) => item.id !== id))
        }
      />
    </div>
  );
}
