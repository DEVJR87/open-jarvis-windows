import { jarvisFetch } from './jarvisAuthFetch';
import { prepareTextForSpeechPt } from '../shared/speechTextPrepPt';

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
    id: 'edge_duarte_neural',
    name: 'Duarte Neural (100% Grátis & Ilimitado - PT-PT)',
    desc: 'Voz neural masculina europeia oficial do J.A.R.V.I.S. PT-PT (Sem chave, 0 créditos gastos)',
  },
  {
    id: 'edge_antonio_neural',
    name: 'Antônio Neural (100% Grátis & Ilimitado - PT-BR)',
    desc: 'Voz neural masculina profunda estilo J.A.R.V.I.S. PT-BR (Sem chave, 0 créditos gastos)',
  },
  {
    id: 'onwK4e9ZLuTAKqWW03F9',
    name: 'Daniel (ElevenLabs - J.A.R.V.I.S. Clássico)',
    desc: 'Timbre britânico profundo, calmo e autoritário (Requer créditos ElevenLabs)',
  },
  {
    id: 'pNInz6obpgDQGcFmaJgB',
    name: 'Adam (ElevenLabs - Grave Cinematográfico)',
    desc: 'Voz masculina grave, ressonante e imponente (Requer créditos ElevenLabs)',
  },
  {
    id: 'JBFqnCBsd6RMkjVDRZzb',
    name: 'George (ElevenLabs - Mordomo Britânico)',
    desc: 'Elegante, articulado e sereno estilo Stark OS (Requer créditos ElevenLabs)',
  },
  {
    id: 'N2lVS1w4EtoT3dr4eOWO',
    name: 'Callum (ElevenLabs - Tático & Preciso)',
    desc: 'Entonação firme para relatórios de telemetria e operações (Requer créditos ElevenLabs)',
  },
];

export const DEFAULT_ELEVENLABS_CONFIG: ElevenLabsVoiceConfig = {
  enabled: true,
  apiKey: '',
  voiceId: 'edge_duarte_neural',
  voiceName: 'Duarte Neural (100% Grátis & Ilimitado - PT-PT)',
  modelId: 'eleven_flash_v2_5',
  stability: 0.55,
  similarityBoost: 0.8,
  style: 0.25,
  useSpeakerBoost: true,
};

export const TTS_HEADER_REQUESTED_VOICE = 'X-Stark-TTS-Requested-Voice';
export const TTS_HEADER_ACTUAL_VOICE = 'X-Stark-TTS-Actual-Voice';
export const TTS_HEADER_PROVIDER = 'X-Stark-TTS-Provider';
export const TTS_HEADER_FALLBACK = 'X-Stark-TTS-Fallback';
export const TTS_HEADER_FALLBACK_REASON = 'X-Stark-TTS-Fallback-Reason';

export const TTS_CLIENT_CACHE_KEY_VERSION = 'v2_strict_voice';

export interface SynthesizedSpeechResult {
  blob: Blob;
  fromCache: boolean;
  requestedVoiceId: string;
  actualVoiceId: string;
  provider: 'edge_neural' | 'elevenlabs' | 'unknown';
  fallbackUsed: boolean;
  fallbackReason?: string;
}

export function canonicalizeTtsVoiceId(rawVoiceId?: string | null): string {
  const trimmed = String(rawVoiceId || '').trim();
  if (!trimmed) {
    return DEFAULT_ELEVENLABS_CONFIG.voiceId;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'edge_duarte_neural' || lower === 'pt-pt-duarteneural') {
    return 'edge_duarte_neural';
  }
  if (lower === 'edge_antonio_neural' || lower === 'pt-br-antonioneural') {
    return 'edge_antonio_neural';
  }
  return trimmed;
}

export function isEdgeFreeNeuralVoiceId(rawVoiceId?: string | null): boolean {
  const canonical = canonicalizeTtsVoiceId(rawVoiceId);
  const lower = canonical.toLowerCase();
  return (
    lower === 'edge_duarte_neural' ||
    lower === 'edge_antonio_neural' ||
    lower.startsWith('edge_')
  );
}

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

const IDB_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias
const IDB_MAX_ENTRIES = 100;

interface CachedAudioEntry {
  blob: Blob;
  cachedAt: number;
}

function fnv1aHexFallback(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return `fnv_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}`;
}

export async function buildCacheKey(
  text: string,
  config: Pick<ElevenLabsVoiceConfig, 'voiceId' | 'modelId'>
): Promise<string> {
  const prepared = prepareTextForSpeechPt(text);
  const normText = prepared.trim().toLowerCase().replace(/\s+/g, ' ');
  const canonicalVoice = canonicalizeTtsVoiceId(config.voiceId);
  const modelSegment = isEdgeFreeNeuralVoiceId(canonicalVoice)
    ? 'edge_neural'
    : String(config.modelId || 'eleven_flash_v2_5').trim();
  const payload = `${TTS_CLIENT_CACHE_KEY_VERSION}::${canonicalVoice}::${modelSegment}::${normText}`;
  try {
    if (
      typeof window !== 'undefined' &&
      window.crypto?.subtle &&
      typeof TextEncoder !== 'undefined'
    ) {
      const digest = await window.crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(payload)
      );
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return `v2_sha256_${hex}`;
    }
  } catch {
    // fallback abaixo caso subtle não esteja disponível
  }
  return `v2_${fnv1aHexFallback(payload)}`;
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (cachedDbPromise) {
    return cachedDbPromise;
  }
  cachedDbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          cachedDbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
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
        const result = req.result as CachedAudioEntry | Blob | undefined;
        if (result && typeof result === 'object' && 'blob' in result) {
          const entry = result as CachedAudioEntry;
          const isExpired =
            !entry.cachedAt || Date.now() - entry.cachedAt > IDB_TTL_MS;
          if (!isExpired && entry.blob instanceof Blob) {
            memoryAudioCache.set(cacheKey, entry.blob);
            resolve(entry.blob);
            return;
          }
        }
        resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function pruneIndexedDbCache(db: IDBDatabase): Promise<void> {
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const entries: Array<{ key: IDBValidKey; cachedAt: number }> = [];
    const now = Date.now();

    const cursorReq = store.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        const val = cursor.value as CachedAudioEntry | Blob | undefined;
        const isValidStructured =
          Boolean(val) &&
          typeof val === 'object' &&
          'blob' in (val as CachedAudioEntry) &&
          typeof (val as CachedAudioEntry).cachedAt === 'number';
        const keyStr = String(cursor.key || '');
        const isHashedKey =
          keyStr.startsWith('v2_sha256_') || keyStr.startsWith('v2_fnv_');

        // Remove entradas legadas (v1 potencialmente contaminadas ou em texto claro) ou expiradas
        if (
          !isValidStructured ||
          !isHashedKey ||
          now - (val as CachedAudioEntry).cachedAt > IDB_TTL_MS
        ) {
          cursor.delete();
        } else {
          entries.push({
            key: cursor.key,
            cachedAt: (val as CachedAudioEntry).cachedAt,
          });
        }
        cursor.continue();
      } else if (entries.length > IDB_MAX_ENTRIES) {
        entries.sort((a, b) => a.cachedAt - b.cachedAt);
        const overflow = entries.length - IDB_MAX_ENTRIES;
        for (let i = 0; i < overflow; i++) {
          store.delete(entries[i].key);
        }
      }
    };
  } catch {
    // ignore cleanup errors
  }
}

async function setCachedAudioBlob(cacheKey: string, blob: Blob): Promise<void> {
  if (memoryAudioCache.size >= IDB_MAX_ENTRIES) {
    const firstKey = memoryAudioCache.keys().next().value;
    if (firstKey) memoryAudioCache.delete(firstKey);
  }
  memoryAudioCache.set(cacheKey, blob);
  const db = await openCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const entry: CachedAudioEntry = { blob, cachedAt: Date.now() };
    store.put(entry, cacheKey);
    tx.oncomplete = () => {
      void pruneIndexedDbCache(db);
    };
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

export function sanitizeElevenLabsApiKey(rawKey: string): string {
  return String(rawKey || '')
    .replace(/^xi-api-key\s*:\s*/i, '')
    .replace(/["'\s\r\n\t]/g, '')
    .trim();
}

/**
 * Busca todas as vozes disponíveis na conta ElevenLabs do usuário
 */
export async function fetchElevenLabsVoices(
  apiKey: string
): Promise<ElevenLabsRemoteVoice[]> {
  const cleanKey = sanitizeElevenLabsApiKey(apiKey);
  if (!cleanKey) {
    throw new Error('Informe sua ElevenLabs API Key (xi-api-key) primeiro.');
  }

  if (cleanKey.startsWith('AIza') || cleanKey.startsWith('AQ.')) {
    throw new Error(
      'Você colou uma chave do Google Gemini (AIza... / AQ...). Cole aqui a chave da ElevenLabs (começa com sk_...).'
    );
  }

  const res = await jarvisFetch('/api/jarvis/elevenlabs/voices', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ apiKey: cleanKey }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.error ||
        `Falha ao carregar vozes da ElevenLabs (HTTP ${res.status}). Verifique sua API Key.`
    );
  }

  return Array.isArray(data.voices) ? data.voices : [];
}

/**
 * Gera ou recupera do Cache o Blob MP3 da ElevenLabs com compatibilidade total para Flash v2.5 / Multilingual v2
 */
export async function synthesizeElevenLabsSpeechBlob(
  text: string,
  config: ElevenLabsVoiceConfig
): Promise<SynthesizedSpeechResult> {
  const cleanText = prepareTextForSpeechPt(text);
  const requestedVoiceId = canonicalizeTtsVoiceId(config.voiceId);
  const isFreeEdge = isEdgeFreeNeuralVoiceId(requestedVoiceId);
  const cleanKey = isFreeEdge ? '' : sanitizeElevenLabsApiKey(config.apiKey);
  const requestedProvider: 'edge_neural' | 'elevenlabs' = isFreeEdge
    ? 'edge_neural'
    : 'elevenlabs';

  const cacheKey = await buildCacheKey(cleanText, {
    voiceId: requestedVoiceId,
    modelId: config.modelId,
  });
  const cached = await getCachedAudioBlob(cacheKey);
  if (cached) {
    return {
      blob: cached,
      fromCache: true,
      requestedVoiceId,
      actualVoiceId: requestedVoiceId,
      provider: requestedProvider,
      fallbackUsed: false,
    };
  }

  const response = await jarvisFetch('/api/jarvis/elevenlabs/tts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: cleanKey,
      text: cleanText,
      voiceId: requestedVoiceId,
      modelId: config.modelId || 'eleven_flash_v2_5',
      stability: config.stability ?? 0.55,
      similarityBoost: config.similarityBoost ?? 0.8,
      style: config.style ?? 0.25,
      useSpeakerBoost: config.useSpeakerBoost ?? true,
    }),
  });

  if (!response.ok) {
    let errDetail = `HTTP ${response.status}`;
    try {
      const errJson = await response.json();
      errDetail = errJson?.error || errJson?.message || errDetail;
    } catch {
      // ignore
    }
    throw new Error(errDetail);
  }

  const headerGet = (name: string): string => {
    try {
      return response.headers?.get?.(name)?.trim() || '';
    } catch {
      return '';
    }
  };

  const actualVoiceHeader = headerGet(TTS_HEADER_ACTUAL_VOICE);
  const actualVoiceId = actualVoiceHeader
    ? canonicalizeTtsVoiceId(actualVoiceHeader)
    : requestedVoiceId;
  const fallbackHeader = headerGet(TTS_HEADER_FALLBACK).toLowerCase() === 'true';
  const fallbackReason = headerGet(TTS_HEADER_FALLBACK_REASON) || undefined;
  const providerHeader = headerGet(TTS_HEADER_PROVIDER).toLowerCase();
  const provider: 'edge_neural' | 'elevenlabs' | 'unknown' =
    providerHeader === 'edge_neural' || providerHeader === 'elevenlabs'
      ? providerHeader
      : isEdgeFreeNeuralVoiceId(actualVoiceId)
      ? 'edge_neural'
      : requestedProvider;

  const isVoiceMismatch = actualVoiceId !== requestedVoiceId;
  const fallbackUsed = fallbackHeader || isVoiceMismatch;

  const blob = await response.blob();
  // SV-03: Nunca grava áudio de fallback temporário ou de voz substituta sob a chave da voz solicitada.
  // Assim evita contaminação cruzada e permite recuperação real do fornecedor principal na chamada seguinte.
  if (!fallbackUsed && blob.size > 100) {
    await setCachedAudioBlob(cacheKey, blob);
  }

  return {
    blob,
    fromCache: false,
    requestedVoiceId,
    actualVoiceId,
    provider,
    fallbackUsed,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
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
    await audioCtx.resume().catch(() => {});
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

  let hasFinished = false;
  let durationSafetyTimer: ReturnType<typeof setTimeout> | null = null;

  const finalizePlayback = () => {
    if (hasFinished) return;
    hasFinished = true;
    if (durationSafetyTimer !== null) {
      clearTimeout(durationSafetyTimer);
      durationSafetyTimer = null;
    }
    try {
      source.disconnect();
    } catch {
      // ignore
    }
    if (onEnded) onEnded();
  };

  source.onended = finalizePlayback;

  // Timer de segurança baseado na duração real do áudio (audioBuffer.duration + 400ms):
  // Garante que mesmo com a aba em segundo plano ou AudioContext suspenso pelo navegador,
  // a esfera nunca fique presa na cor laranja ('speaking') e sempre retorne para 'listening'!
  const durationMs = Math.max(
    450,
    Math.ceil((audioBuffer.duration || 2.5) * 1000) + 400
  );
  durationSafetyTimer = setTimeout(finalizePlayback, durationMs);

  if (onStart) onStart();
  try {
    source.start(0);
  } catch {
    finalizePlayback();
  }
  return source;
}

