import crypto from 'crypto';
import https from 'https';

// ============================================================================
// MOTOR DE VOZ NEURAL GRATUITO & ILIMITADO (MICROSOFT EDGE NEURAL TTS)
// Vozes: pt-BR-AntonioNeural (Jarvis BR) e pt-PT-DuarteNeural (Jarvis PT)
// Zero custo, zero chave de API e fallback automático caso ElevenLabs fique sem créditos!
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
// + Deduplicação de sínteses em andamento (permite pré-aquecer o áudio no final do /api/jarvis/command!)
const serverTtsRamCache = new Map<string, Buffer>();
const inFlightTtsPromises = new Map<string, Promise<Buffer>>();

export function getServerTtsCacheKey(voiceId: string, text: string): string {
  return `${voiceId.trim().toLowerCase()}::${text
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

export function synthesizeEdgeNeuralMp3(
  text: string,
  voice = 'pt-BR-AntonioNeural'
): Promise<Buffer> {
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

      const escaped = text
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

async function synthesizeGoogleTranslateFallbackMp3(
  text: string,
  lang: 'pt-PT' | 'pt-BR' = 'pt-PT'
): Promise<Buffer> {
  const tl = lang === 'pt-PT' ? 'pt-PT' : 'pt';
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
    text.slice(0, 200)
  )}&tl=${tl}&client=tw-ob`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
    },
    signal: ctrl.signal,
  });
  clearTimeout(timer);
  if (!res.ok) {
    throw new Error(`GOOGLE_TTS_HTTP_${res.status}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

export async function synthesizeFreeNeuralMp3WithBackup(
  text: string,
  voiceId = 'edge_antonio_neural'
): Promise<Buffer> {
  const primaryVoice =
    voiceId === 'edge_duarte_neural'
      ? 'pt-PT-DuarteNeural'
      : 'pt-BR-AntonioNeural';
  const secondaryMaleVoice =
    primaryVoice === 'pt-BR-AntonioNeural'
      ? 'pt-PT-DuarteNeural'
      : 'pt-BR-AntonioNeural';

  // Faz até 3 tentativas rápidas na voz neural masculina principal (Antônio ou Duarte)
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const mp3Buf = await synthesizeEdgeNeuralMp3(text, primaryVoice);
      if (mp3Buf && mp3Buf.length > 200) {
        return mp3Buf;
      }
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 140 * attempt));
    }
  }

  // Se o nó de borda da voz principal oscilar, usa a segunda voz masculina neural (Duarte/Antônio)
  try {
    const backupMaleBuf = await synthesizeEdgeNeuralMp3(
      text,
      secondaryMaleVoice
    );
    if (backupMaleBuf && backupMaleBuf.length > 200) {
      return backupMaleBuf;
    }
  } catch (err) {
    lastError = err;
  }

  // Último fallback HTTP (Google Translate TTS) caso a rede bloqueie WebSockets da Microsoft
  try {
    const fallbackLang = voiceId === 'edge_duarte_neural' ? 'pt-PT' : 'pt-BR';
    const googleBuf = await synthesizeGoogleTranslateFallbackMp3(
      text,
      fallbackLang
    );
    if (googleBuf && googleBuf.length > 200) {
      return googleBuf;
    }
  } catch {
    // ignore
  }

  throw lastError || new Error('EDGE_MALE_NEURAL_TTS_FAILED');
}

export async function getOrSynthesizeFreeNeuralMp3(
  text: string,
  voiceId = 'edge_antonio_neural'
): Promise<Buffer> {
  const cacheKey = getServerTtsCacheKey(voiceId, text);
  const cachedBuf = serverTtsRamCache.get(cacheKey);
  if (cachedBuf) {
    // Atualiza posição LRU
    storeServerTtsRamCache(cacheKey, cachedBuf);
    return cachedBuf;
  }

  const inFlight = inFlightTtsPromises.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const synthPromise = synthesizeFreeNeuralMp3WithBackup(text, voiceId)
    .then((buf) => {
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
  const activeVoiceId =
    typeof rawVoiceId === 'string' && rawVoiceId.trim()
      ? rawVoiceId.trim()
      : 'edge_antonio_neural';
  const clean = String(text || '').trim();
  if (
    (activeVoiceId === 'edge_antonio_neural' ||
      activeVoiceId === 'edge_duarte_neural') &&
    clean.length > 0 &&
    clean.length <= 360
  ) {
    getOrSynthesizeFreeNeuralMp3(clean, activeVoiceId).catch(() => {});
  }
}
