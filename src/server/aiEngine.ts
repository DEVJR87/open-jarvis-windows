import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT_DIR = path.resolve(__dirname, '../..');

let cachedGenClient: GoogleGenAI | null = null;
let cachedVertexGenClient: GoogleGenAI | null = null;
let cachedServerApiKey: string | undefined;
let preferVertexForAqKey = true;

export function readKeyFromLocalEnvFiles(): string {
  for (const filename of ['.env', '.env.txt']) {
    try {
      const filePath = path.join(PROJECT_ROOT_DIR, filename);
      if (fs.existsSync(filePath)) {
        const rawContent = fs
          .readFileSync(filePath, 'utf-8')
          .replace(/^\uFEFF/, '');
        const match = rawContent.match(
          /^[ \t]*(?:VITE_)?(?:GEMINI|GOOGLE)_API_KEY[ \t]*=[ \t]*([^\r\n#]+)/im
        );
        if (match && match[1]) {
          const cleaned = match[1].replace(/["'\s\r\n\t]/g, '').trim();
          if (
            cleaned &&
            cleaned !== 'MY_GEMINI_API_KEY' &&
            !/^(?:APP_URL|VITE_|http)/i.test(cleaned)
          ) {
            return cleaned;
          }
        }
        // Caso o usuário tenha colado a chave AQ. ou AIza diretamente na linha sem "GEMINI_API_KEY="
        const directMatch = rawContent.match(
          /^[ \t]*((?:AQ\.|AIza)[A-Za-z0-9._-]+)[ \t]*$/m
        );
        if (directMatch && directMatch[1]) {
          return directMatch[1].trim();
        }
      }
    } catch {
      // ignore read errors
    }
  }
  return '';
}

export function resolveActiveGeminiApiKey(overrideKey?: unknown): string {
  const allowOverride =
    String(process.env.ALLOW_CLIENT_API_KEY_OVERRIDE || '').toLowerCase() ===
    'true';
  const customStr =
    allowOverride && typeof overrideKey === 'string' ? overrideKey.trim() : '';
  const diskKey = readKeyFromLocalEnvFiles();
  const rawKey =
    customStr ||
    diskKey ||
    process.env.GEMINI_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    '';
  return rawKey.replace(/["'\s\r\n\t]/g, '').trim();
}

export function getGenClient(
  overrideKey?: unknown,
  forceVertex = false
): GoogleGenAI {
  const serverKey = resolveActiveGeminiApiKey();
  const apiKey = resolveActiveGeminiApiKey(overrideKey);
  if (!apiKey) {
    throw new Error(
      'Chave GEMINI_API_KEY ausente no arquivo .env do servidor.'
    );
  }

  const useVertex =
    forceVertex ||
    (apiKey.startsWith('AQ.') && preferVertexForAqKey) ||
    apiKey.startsWith('AQ.');

  // Se for uma chave override diferente da chave do servidor, cria cliente efémero sem contaminar o cache global!
  if (apiKey !== serverKey) {
    return new GoogleGenAI({
      ...(useVertex ? { vertexai: true } : {}),
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  if (cachedServerApiKey !== serverKey) {
    cachedGenClient = null;
    cachedVertexGenClient = null;
    cachedServerApiKey = serverKey;
  }

  if (useVertex) {
    if (!cachedVertexGenClient) {
      cachedVertexGenClient = new GoogleGenAI({
        vertexai: true,
        apiKey: serverKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return cachedVertexGenClient;
  }

  if (!cachedGenClient) {
    cachedGenClient = new GoogleGenAI({
      apiKey: serverKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedGenClient;
}

export function formatGeminiErrorDiagnostic(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string' && err.trim()
      ? err.trim()
      : 'Oscilação temporária no servidor de IA';
  if (/API_KEY_INVALID|invalid api key|401|403|ausente/i.test(raw)) {
    return 'API Key inválida ou ausente (401/403). Verifique a chave GEMINI_API_KEY no ficheiro .env';
  }
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'Limite de quota da API Gemini atingido (Erro 429)';
  }
  if (/503|UNAVAILABLE|high demand|overloaded/i.test(raw)) {
    return 'Servidores Gemini com alta demanda momentânea (503)';
  }
  if (/GEMINI_TIMEOUT|timeout|timed out/i.test(raw)) {
    return 'Tempo limite excedido nos servidores Gemini';
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(raw)) {
    return 'Sem ligação à internet para contactar o servidor Gemini';
  }
  return 'Falha temporária na comunicação com o Gemini';
}

// ============================================================================
// CADEIA OFICIAL DE MODELOS GEMINI 3 (@google/genai) COM CACHE DE MODELO ATIVO
// E THINKING LEVEL LOW PARA RESPOSTA DE VOZ INSTANTÂNEA (~400ms)
// SEGURANÇA: ZERO fallback para serviços públicos não confiáveis (ex: pollinations.ai)
// ============================================================================
export const OFFICIAL_GEMINI_MODEL_CHAIN = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-pro-preview',
] as const;

let stickyWorkingModel: string | null = null;
const modelCooldownUntil = new Map<string, number>();

function buildOrderedModelList(forceAtLeastOne = false): string[] {
  const nowMs = Date.now();
  const available = OFFICIAL_GEMINI_MODEL_CHAIN.filter(
    (m) => (modelCooldownUntil.get(m) || 0) <= nowMs
  );
  if (available.length === 0) {
    if (forceAtLeastOne) {
      let soonestModel: string = OFFICIAL_GEMINI_MODEL_CHAIN[0];
      let soonestTime = Infinity;
      for (const m of OFFICIAL_GEMINI_MODEL_CHAIN) {
        const exp = modelCooldownUntil.get(m) || 0;
        if (exp < soonestTime) {
          soonestTime = exp;
          soonestModel = m;
        }
      }
      return [soonestModel];
    }
    return [OFFICIAL_GEMINI_MODEL_CHAIN[0]];
  }
  if (stickyWorkingModel && available.includes(stickyWorkingModel as never)) {
    return [
      stickyWorkingModel,
      ...available.filter((m) => m !== stickyWorkingModel),
    ];
  }
  return [...available];
}

function supportsThinkingConfig(modelName: string): boolean {
  return modelName.startsWith('gemini-3');
}

function hasInlineImageContent(contents: unknown): boolean {
  try {
    return JSON.stringify(contents).includes('"inlineData"');
  } catch {
    return false;
  }
}

function callGeminiModelWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  modelName: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`GEMINI_TIMEOUT_${modelName}_${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function normalizeGeminiContents(rawContents: unknown): unknown {
  if (typeof rawContents === 'string') {
    return [{ role: 'user', parts: [{ text: rawContents }] }];
  }
  if (Array.isArray(rawContents)) {
    return rawContents.map((item) => {
      if (item && typeof item === 'object' && !('role' in item)) {
        return { role: 'user', ...(item as Record<string, unknown>) };
      }
      return item;
    });
  }
  if (rawContents && typeof rawContents === 'object') {
    const obj = rawContents as { role?: string; parts?: unknown[] };
    if (Array.isArray(obj.parts)) {
      return [{ role: obj.role || 'user', parts: obj.parts }];
    }
  }
  return rawContents;
}

export async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    tools?: Array<Record<string, unknown>>;
  }
) {
  let lastErr: unknown = new Error(
    'Servidores Gemini temporariamente em Smart Cooldown (503/Timeout)'
  );
  let primaryGeminiErr: unknown = null;
  const normalizedContents = normalizeGeminiContents(params.contents);
  const isVisionRequest = hasInlineImageContent(normalizedContents);
  const modelsToTry = buildOrderedModelList(isVisionRequest);
  const perModelTimeoutMs = isVisionRequest ? 12000 : 7500;

  // 1ª Camada: Modelos Oficiais Gemini 3 (SDK @google/genai + suporte nativo a chaves AQ. com Vertex Express e AIza)
  const activeKeyForSdk = resolveActiveGeminiApiKey();
  let sdkClient: GoogleGenAI = activeKeyForSdk.startsWith('AQ.')
    ? getGenClient(undefined, true)
    : ai;

  for (const modelName of modelsToTry) {
    try {
      const result = await callGeminiModelWithTimeout(
        sdkClient.models.generateContent({
          model: modelName,
          contents: normalizedContents as never,
          config: {
            systemInstruction: params.systemInstruction,
            ...(supportsThinkingConfig(modelName)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            ...(params.tools && params.tools.length > 0
              ? { tools: params.tools as never }
              : {}),
          },
        }),
        perModelTimeoutMs,
        modelName
      );
      stickyWorkingModel = modelName;
      modelCooldownUntil.delete(modelName);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      primaryGeminiErr = err;
      if (
        activeKeyForSdk.startsWith('AQ.') &&
        /API_KEY_SERVICE_BLOCKED|generativelanguage\.googleapis\.com|API_KEY_INVALID|invalid api key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
          msg
        )
      ) {
        preferVertexForAqKey = true;
        try {
          sdkClient = getGenClient(undefined, true);
          const vertexResult = await callGeminiModelWithTimeout(
            sdkClient.models.generateContent({
              model: modelName,
              contents: normalizedContents as never,
              config: {
                systemInstruction: params.systemInstruction,
                ...(supportsThinkingConfig(modelName)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                ...(params.tools && params.tools.length > 0
                  ? { tools: params.tools as never }
                  : {}),
              },
            }),
            perModelTimeoutMs,
            modelName
          );
          stickyWorkingModel = modelName;
          modelCooldownUntil.delete(modelName);
          return vertexResult;
        } catch (vertexErr) {
          primaryGeminiErr = vertexErr;
          lastErr = vertexErr;
        }
      }
      if (/404|NOT_FOUND|no longer available/i.test(msg)) {
        modelCooldownUntil.set(modelName, Date.now() + 1800000);
        if (stickyWorkingModel === modelName) stickyWorkingModel = null;
      } else if (
        /429|RESOURCE_EXHAUSTED|quota|rate limit|503|UNAVAILABLE|GEMINI_TIMEOUT/i.test(
          msg
        )
      ) {
        modelCooldownUntil.set(modelName, Date.now() + 60000);
        if (stickyWorkingModel === modelName) stickyWorkingModel = null;
      }
      if (/thinking|InvalidArgument/i.test(msg) && !/valid role/i.test(msg)) {
        try {
          const retryNoThinking = await callGeminiModelWithTimeout(
            sdkClient.models.generateContent({
              model: modelName,
              contents: normalizedContents as never,
              config: {
                systemInstruction: params.systemInstruction,
                ...(params.tools && params.tools.length > 0
                  ? { tools: params.tools as never }
                  : {}),
              },
            }),
            perModelTimeoutMs,
            modelName
          );
          stickyWorkingModel = modelName;
          modelCooldownUntil.delete(modelName);
          return retryNoThinking;
        } catch (retryErr) {
          primaryGeminiErr = retryErr;
          lastErr = retryErr;
          continue;
        }
      }
      console.warn(
        `[STARK OS] Modelo ${modelName} indisponível nesta chamada, tentando próximo modelo Gemini.`
      );
      lastErr = err;
    }
  }

  // 2ª Camada: Fallback REST Direto Oficial Google (Chave enviada via cabeçalho HTTP x-goog-api-key, NUNCA na URL!)
  const activeRestKey = resolveActiveGeminiApiKey();
  if (activeRestKey && !isVisionRequest) {
    const restEndpoints = activeRestKey.startsWith('AQ.')
      ? [
          'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3-flash-preview:generateContent',
          'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite-preview:generateContent',
          'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-pro-preview:generateContent',
          'https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3-flash-preview:generateContent',
        ]
      : [
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent',
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent',
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent',
        ];

    for (const epUrl of restEndpoints) {
      try {
        const restCtrl = new AbortController();
        const restTimer = setTimeout(() => restCtrl.abort(), 6500);
        const restBody: Record<string, unknown> = {
          contents: normalizedContents,
          systemInstruction: {
            parts: [{ text: params.systemInstruction }],
          },
        };
        if (params.tools && params.tools.length > 0) {
          restBody.tools = params.tools;
        }
        const restRes = await fetch(epUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': activeRestKey,
          },
          signal: restCtrl.signal,
          body: JSON.stringify(restBody),
        });
        clearTimeout(restTimer);
        if (restRes.ok) {
          const restJson = await restRes.json();
          const candidateParts =
            restJson?.candidates?.[0]?.content?.parts || [];
          const textParts: string[] = [];
          const fnCalls: Array<{
            id: string;
            name: string;
            args: Record<string, unknown>;
          }> = [];
          for (const p of candidateParts) {
            if (typeof p?.text === 'string') {
              textParts.push(p.text);
            }
            if (p?.functionCall?.name) {
              fnCalls.push({
                id: `fc-rest-${Date.now()}-${fnCalls.length}`,
                name: String(p.functionCall.name),
                args:
                  p.functionCall.args &&
                  typeof p.functionCall.args === 'object'
                    ? p.functionCall.args
                    : {},
              });
            }
          }
          if (textParts.length > 0 || fnCalls.length > 0) {
            return {
              text: textParts.join('\n').trim(),
              functionCalls: fnCalls,
              candidates: restJson.candidates || [],
            } as never;
          }
        }
      } catch {
        // avança para o próximo endpoint oficial Google
      }
    }
  }

  throw (
    primaryGeminiErr ||
    lastErr ||
    new Error('Servidores Gemini temporariamente indisponíveis (503/Timeout)')
  );
}
