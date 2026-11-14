export type ElevenLabsModelId =
  | 'eleven_flash_v2_5'
  | 'eleven_turbo_v2_5'
  | 'eleven_multilingual_v2';

export interface ElevenLabsVoiceConfig {
  enabled: boolean;
  apiKey: string;
  voiceId: string;
  voiceName: string;
  modelId: ElevenLabsModelId;
  stability: number;
  similarityBoost: number;
  style: number;
  useSpeakerBoost: boolean;
}

export interface ElevenLabsRemoteVoice {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
  preview_url?: string;
}

export const PRESET_JARVIS_VOICES: Array<{
  id: string;
  name: string;
  desc: string;
}> = [
  {
    id: 'onwK4e9ZLuTAKqWW03F9',
    name: 'Daniel (J.A.R.V.I.S. Clássico)',
    desc: 'Timbre britânico profundo, calmo e autoritário em PT-BR',
  },
  {
    id: 'pNInz6obpgDQGcFmaJgB',
    name: 'Adam (Grave Cinematográfico)',
    desc: 'Voz masculina grave, ressonante e imponente em PT-BR',
  },
  {
    id: 'JBFqnCBsd6RMkjVDRZzb',
    name: 'George (Mordomo Britânico)',
    desc: 'Elegante, articulado e sereno estilo Stark OS',
  },
  {
    id: 'N2lVS1w4EtoT3dr4eOWO',
    name: 'Callum (Tático & Preciso)',
    desc: 'Entonação firme para relatórios de telemetria e operações',
  },
];

export const DEFAULT_ELEVENLABS_CONFIG: ElevenLabsVoiceConfig = {
  enabled: true,
  apiKey: '',
  voiceId: 'onwK4e9ZLuTAKqWW03F9', // Daniel - excelente português nos modelos Flash v2.5 / Multilingual v2
  voiceName: 'Daniel (J.A.R.V.I.S. Clássico)',
  modelId: 'eleven_flash_v2_5',
  stability: 0.55,
  similarityBoost: 0.8,
  style: 0.25,
  useSpeakerBoost: true,
};

const STORAGE_KEY_VOICE_CONFIG = 'stark_elevenlabs_voice_config_v1';
const IDB_NAME = 'stark_jarvis_elevenlabs_cache_db';
const IDB_STORE = 'audio_blobs';

// Cache em memória (0ms durante a sessão)
const memoryAudioCache = new Map<string, Blob>();

export function loadElevenLabsConfig(): ElevenLabsVoiceConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_VOICE_CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_ELEVENLABS_CONFIG,
        ...parsed,
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_ELEVENLABS_CONFIG;
}

export function saveElevenLabsConfig(config: ElevenLabsVoiceConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY_VOICE_CONFIG, JSON.stringify(config));
  } catch {
    // ignore
  }
}

function buildCacheKey(text: string, config: ElevenLabsVoiceConfig): string {
  const normText = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${config.voiceId}::${config.modelId}::${normText}`;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function getCachedAudioBlob(cacheKey: string): Promise<Blob | null> {
  const inMem = memoryAudioCache.get(cacheKey);
  if (inMem) return inMem;

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(cacheKey);
      req.onsuccess = () => {
        const result = req.result;
        if (result instanceof Blob) {
          memoryAudioCache.set(cacheKey, result);
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function setCachedAudioBlob(cacheKey: string, blob: Blob): Promise<void> {
  memoryAudioCache.set(cacheKey, blob);
  const db = await openCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put(blob, cacheKey);
  } catch {
    // ignore
  }
}

export async function clearElevenLabsAudioCache(): Promise<void> {
  memoryAudioCache.clear();
  const db = await openCacheDb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).clear();
  } catch {
    // ignore
  }
}

export function getMemoryCacheCount(): number {
  return memoryAudioCache.size;
}

/**
 * Busca todas as vozes disponíveis na conta ElevenLabs do usuário
 */
export async function fetchElevenLabsVoices(
  apiKey: string
): Promise<ElevenLabsRemoteVoice[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Informe sua ElevenLabs API Key (xi-api-key) primeiro.');
  }

  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    method: 'GET',
    headers: {
      'xi-api-key': cleanKey,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(
      `Falha ao carregar vozes da ElevenLabs (HTTP ${res.status}). Verifique sua API Key.`
    );
  }

  const data = await res.json();
  return Array.isArray(data.voices) ? data.voices : [];
}

/**
 * Gera ou recupera do Cache o Blob MP3 da ElevenLabs com optimize_streaming_latency=3
 */
export async function synthesizeElevenLabsSpeechBlob(
  text: string,
  config: ElevenLabsVoiceConfig
): Promise<{ blob: Blob; fromCache: boolean }> {
  const cleanText = text.trim();
  const cleanKey = config.apiKey.trim();
  const voiceId = config.voiceId.trim() || DEFAULT_ELEVENLABS_CONFIG.voiceId;

  if (!cleanKey) {
    throw new Error('ELEVENLABS_KEY_MISSING');
  }

  const cacheKey = buildCacheKey(cleanText, config);
  const cached = await getCachedAudioBlob(cacheKey);
  if (cached) {
    return { blob: cached, fromCache: true };
  }

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
    voiceId
  )}/stream?optimize_streaming_latency=3`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': cleanKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text: cleanText,
      model_id: config.modelId || 'eleven_flash_v2_5',
      voice_settings: {
        stability: config.stability ?? 0.55,
        similarity_boost: config.similarityBoost ?? 0.8,
        style: config.style ?? 0.25,
        use_speaker_boost: config.useSpeakerBoost ?? true,
      },
    }),
  });

  if (!response.ok) {
    let errDetail = `HTTP ${response.status}`;
    try {
      const errJson = await response.json();
      errDetail = errJson?.detail?.message || errJson?.message || errDetail;
    } catch {
      // ignore
    }
    throw new Error(`ElevenLabs TTS Error: ${errDetail}`);
  }

  const blob = await response.blob();
  if (blob.size > 100) {
    await setCachedAudioBlob(cacheKey, blob);
  }

  return { blob, fromCache: false };
}

/**
 * Reproduz um Blob de áudio MP3 conectado diretamente ao AudioContext e AnalyserNode da Esfera Central
 * para que os anéis e barras FFT pulsem no ritmo real das ondas sonoras da voz do J.A.R.V.I.S.
 */
export async function playBlobThroughAnalyser(
  blob: Blob,
  audioCtx: AudioContext,
  analyser: AnalyserNode,
  onStart?: () => void,
  onEnded?: () => void
): Promise<AudioBufferSourceNode> {
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const arrayBuffer = await blob.arrayBuffer();
  // Clona o buffer pois decodeAudioData pode desanexar o ArrayBuffer original
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;

  // Conecta simultaneamente ao AnalyserNode (para a Esfera pulsar de verdade)
  // e ao destination (caixas de som), sem conectar o microfone às caixas!
  source.connect(analyser);
  source.connect(audioCtx.destination);

  source.onended = () => {
    try {
      source.disconnect();
    } catch {
      // ignore
    }
    if (onEnded) onEnded();
  };

  if (onStart) onStart();
  source.start(0);
  return source;
}
