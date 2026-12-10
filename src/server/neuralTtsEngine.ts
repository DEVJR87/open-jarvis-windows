import crypto from 'crypto';
import https from 'https';
import { prepareTextForSpeechPt } from '../shared/speechTextPrepPt';

// ============================================================================
// MOTOR DE VOZ NEURAL GRATUITO & ILIMITADO (MICROSOFT EDGE NEURAL TTS)
// Vozes: pt-PT-DuarteNeural (Jarvis PT-PT Oficial) e pt-BR-AntonioNeural (Jarvis PT-BR)
// F1.5-B (B-01, B-02, B-04):
// - Prioridade Duarte Neural PT-PT por defeito.
// - Zero contaminação cruzada de cache entre vozes (nunca guarda áudio de António sob chave de Duarte).
// - Zero fallback silencioso de Duarte (pt-PT) para António (pt-BR).
// - Pipeline idempotente `prepareTextForSpeechPt` aplicado na fronteira de síntese e prewarm.
// ============================================================================
const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';

export function sanitizeElevenLabsKey(rawKey: unknown): string {
  const fromEnv = process.env.ELEVENLABS_API_KEY || '';
  const candidate = String(rawKey || fromEnv || '')
    .replace(/^xi-api-key\s*:\s*/i, '')
    .replace(/["'\s\r\n\t]/g, '')
    .trim();
  return candidate;
}

export function resolveRequestedEdgeNeuralVoice(rawVoiceId?: unknown): {
  canonicalVoiceId: 'edge_duarte_neural' | 'edge_antonio_neural';
  edgeVoiceName: 'pt-PT-DuarteNeural' | 'pt-BR-AntonioNeural';
  xmlLang: 'pt-PT' | 'pt-BR';
} {
  const clean = String(rawVoiceId || '')
    .trim()
    .toLowerCase();
  if (clean === 'edge_antonio_neural' || clean === 'pt-br-antonioneural') {
    return {
      canonicalVoiceId: 'edge_antonio_neural',
      edgeVoiceName: 'pt-BR-AntonioNeural',
      xmlLang: 'pt-BR',
    };
  }
  return {
    canonicalVoiceId: 'edge_duarte_neural',
    edgeVoiceName: 'pt-PT-DuarteNeural',
    xmlLang: 'pt-PT',
  };
}

function generateEdgeSecMsGec(): string {
  const WIN_EPOCH = 11644473600;
  let ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= 1e7;
  const strToHash = `${ticks.toFixed(0)}${EDGE_TRUSTED_CLIENT_TOKEN}`;
  return crypto
    .createHash('sha256')
    .update(strToHash, 'ascii')
    .digest('hex')
    .toUpperCase();
}

const edgeTtsHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  keepAliveMsecs: 30000,
});

// Cache LRU em RAM no Servidor (últimas 80 frases sintetizadas em Buffer = resposta < 2ms!)
// Chave inclui sempre o namespace da voz real (Edge canónica, ID externo com case preservado ou unknown)
// + texto preparado via prepareTextForSpeechPt, impedindo colisão cruzada entre Edge e ElevenLabs.
const serverTtsRamCache = new Map<string, Buffer>();
const inFlightTtsPromises = new Map<string, Promise<Buffer>>();

function resolveTtsCacheVoiceKeySegment(rawVoiceId?: unknown): string {
  const trimmed = String(rawVoiceId ?? '').trim();
  if (!trimmed) {
    return 'unknown';
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'edge_duarte_neural' || lower === 'pt-pt-duarteneural') {
    return 'edge::edge_duarte_neural';
  }
  if (lower === 'edge_antonio_neural' || lower === 'pt-br-antonioneural') {
    return 'edge::edge_antonio_neural';
  }
  return `external::${trimmed}`;
}

export function getServerTtsCacheKey(voiceId: string, text: string): string {
  const voiceSegment = resolveTtsCacheVoiceKeySegment(voiceId);
  const preparedText = prepareTextForSpeechPt(text);
  return `${voiceSegment}::${preparedText
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')}`;
}

export function getServerTtsRamCacheHit(key: string): Buffer | undefined {
  return serverTtsRamCache.get(key);
}

export function storeServerTtsRamCache(key: string, buf: Buffer): void {
  if (!buf || buf.length < 200) return;
  if (serverTtsRamCache.has(key)) {
    serverTtsRamCache.delete(key);
  }
  serverTtsRamCache.set(key, buf);
  if (serverTtsRamCache.size > 80) {
    const oldestKey = serverTtsRamCache.keys().next().value;
    if (oldestKey) serverTtsRamCache.delete(oldestKey);
  }
}

export function clearServerTtsRamCache(): void {
  serverTtsRamCache.clear();
  inFlightTtsPromises.clear();
}

export function synthesizeEdgeNeuralMp3(
  text: string,
  voice = 'pt-PT-DuarteNeural'
): Promise<Buffer> {
  const preparedText = prepareTextForSpeechPt(text);
  return new Promise((resolve, reject) => {
    const reqId = crypto.randomUUID().replace(/-/g, '');
    const secMsGec = generateEdgeSecMsGec();
    const wsKey = crypto.randomBytes(16).toString('base64');
    const wsPath = `/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=1-132.0.2957.140&ConnectionId=${reqId}`;

    let settled = false;
    let activeSocket: import('net').Socket | null = null;

    const req = https.request({
      host: 'api.msedgeservices.com',
      port: 443,
      path: wsPath,
      method: 'GET',
      agent: edgeTtsHttpsAgent,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0',
      },
    });

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        activeSocket?.destroy();
      } catch {
        // ignore
      }
      try {
        req.destroy();
      } catch {
        // ignore
      }
      reject(new Error('EDGE_TTS_TIMEOUT'));
    }, 6500);

    const sendWsText = (socket: import('net').Socket, str: string) => {
      const payload = Buffer.from(str, 'utf8');
      const mask = crypto.randomBytes(4);
      let header: Buffer;
      if (payload.length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | payload.length;
      } else {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
      }
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) {
        masked[i] = payload[i] ^ mask[i % 4];
      }
      socket.write(Buffer.concat([header, mask, masked]));
    };

    req.on('upgrade', (_res, socket) => {
      activeSocket = socket;
      const nowIso = new Date().toISOString();
      const configMsg = `X-Timestamp:${nowIso}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`;
      sendWsText(socket, configMsg);

      const escaped = preparedText
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
      const xmlLang = voice.startsWith('pt-PT') ? 'pt-PT' : 'pt-BR';
      const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice name="${voice}"><prosody rate="+6%" pitch="-2Hz">${escaped}</prosody></voice></speak>`;
      const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${nowIso}\r\nPath:ssml\r\n\r\n${ssml}`;
      sendWsText(socket, ssmlMsg);

      let recvBuf = Buffer.alloc(0);
      const audioChunks: Buffer[] = [];

      socket.on('data', (chunk: Buffer) => {
        recvBuf = Buffer.concat([recvBuf, chunk]);
        while (recvBuf.length >= 2) {
          const byte0 = recvBuf[0];
          const opcode = byte0 & 0x0f;
          let len = recvBuf[1] & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (recvBuf.length < 4) break;
            len = recvBuf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (recvBuf.length < 10) break;
            len = Number(recvBuf.readBigUInt64BE(2));
            offset = 10;
          }
          if (recvBuf.length < offset + len) break;
          const frameData = recvBuf.subarray(offset, offset + len);
          recvBuf = recvBuf.subarray(offset + len);

          if (opcode === 0x02 && frameData.length >= 2) {
            const headerLen = frameData.readUInt16BE(0);
            const headerStr = frameData
              .subarray(2, 2 + headerLen)
              .toString('utf8');
            if (headerStr.includes('Path:audio')) {
              audioChunks.push(frameData.subarray(2 + headerLen));
            }
          } else if (opcode === 0x01) {
            const txt = frameData.toString('utf8');
            if (txt.includes('Path:turn.end')) {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              socket.destroy();
              resolve(Buffer.concat(audioChunks));
              return;
            }
          } else if (opcode === 0x08) {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            socket.destroy();
            resolve(Buffer.concat(audioChunks));
            return;
          }
        }
      });

      socket.on('close', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        const merged = Buffer.concat(audioChunks);
        if (merged.length > 200) {
          resolve(merged);
        } else {
          reject(new Error('EDGE_TTS_SOCKET_CLOSED_EARLY'));
        }
      });

      socket.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        reject(err);
      });
    });

    req.on('response', (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        req.destroy();
      } catch {
        // ignore
      }
      reject(new Error(`EDGE_TTS_HTTP_${res.statusCode}`));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        req.destroy();
      } catch {
        // ignore
      }
      reject(err);
    });

    req.end();
  });
}

/**
 * F1.5-B (B-02): Síntese neural estritamente fiel à voz solicitada.
 * - Realiza retry curto e limitado (até 3 tentativas) apenas na voz neural solicitada
 *   (`pt-PT-DuarteNeural` quando `edge_duarte_neural`, ou `pt-BR-AntonioNeural` quando `edge_antonio_neural`).
 * - NUNCA faz fallback silencioso de Duarte (PT-PT) para António (PT-BR) nem vice-versa.
 * - NUNCA contamina a cache de uma voz com áudio sintetizado por outra voz.
 * - Em caso de indisponibilidade real após retry, falha de forma limpa para preservar a resposta visual.
 */
export async function synthesizeFreeNeuralMp3WithBackup(
  text: string,
  voiceId = 'edge_duarte_neural',
  synthImpl: (preparedText: string, edgeVoiceName: string) => Promise<Buffer> = synthesizeEdgeNeuralMp3
): Promise<Buffer> {
  const resolved = resolveRequestedEdgeNeuralVoice(voiceId);
  const preparedText = prepareTextForSpeechPt(text);
  if (!preparedText) {
    throw new Error('EDGE_NEURAL_TTS_EMPTY_TEXT');
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const mp3Buf = await synthImpl(preparedText, resolved.edgeVoiceName);
      if (mp3Buf && mp3Buf.length > 200) {
        return mp3Buf;
      }
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 120 * attempt));
      }
    }
  }

  const errCode =
    resolved.canonicalVoiceId === 'edge_duarte_neural'
      ? 'EDGE_DUARTE_NEURAL_TTS_UNAVAILABLE'
      : 'EDGE_ANTONIO_NEURAL_TTS_UNAVAILABLE';
  const detail =
    lastError instanceof Error && lastError.message
      ? `${errCode}: ${lastError.message}`
      : errCode;
  throw new Error(detail);
}

export async function getOrSynthesizeFreeNeuralMp3(
  text: string,
  voiceId = 'edge_duarte_neural',
  synthImpl?: (preparedText: string, edgeVoiceName: string) => Promise<Buffer>
): Promise<Buffer> {
  const resolved = resolveRequestedEdgeNeuralVoice(voiceId);
  const preparedText = prepareTextForSpeechPt(text);
  const cacheKey = getServerTtsCacheKey(resolved.canonicalVoiceId, preparedText);
  const cachedBuf = serverTtsRamCache.get(cacheKey);
  if (cachedBuf) {
    storeServerTtsRamCache(cacheKey, cachedBuf);
    return cachedBuf;
  }

  const inFlight = inFlightTtsPromises.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const synthPromise = synthesizeFreeNeuralMp3WithBackup(
    preparedText,
    resolved.canonicalVoiceId,
    synthImpl
  )
    .then((buf) => {
      // A chave usada para guardar na cache corresponde SEMPRE à voz efetivamente sintetizada
      storeServerTtsRamCache(cacheKey, buf);
      inFlightTtsPromises.delete(cacheKey);
      return buf;
    })
    .catch((err) => {
      inFlightTtsPromises.delete(cacheKey);
      throw err;
    });

  inFlightTtsPromises.set(cacheKey, synthPromise);
  return synthPromise;
}

export function prewarmFreeNeuralTtsIfNeeded(
  text: string,
  rawVoiceId?: unknown
): void {
  const rawTrimmed =
    typeof rawVoiceId === 'string' && rawVoiceId.trim()
      ? rawVoiceId.trim()
      : 'edge_duarte_neural';
  if (
    rawTrimmed !== 'edge_duarte_neural' &&
    rawTrimmed !== 'edge_antonio_neural'
  ) {
    return;
  }
  const prepared = prepareTextForSpeechPt(String(text || ''));
  if (prepared.length > 0 && prepared.length <= 360) {
    getOrSynthesizeFreeNeuralMp3(prepared, rawTrimmed).catch(() => {});
  }
}
