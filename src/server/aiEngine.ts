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

export const DEFAULT_TEXT_TOTAL_BUDGET_MS = 23_500;
export const DEFAULT_VISION_TOTAL_BUDGET_MS = 24_500;
export const PRIMARY_TEXT_MODEL_TIMEOUT_MS = 10_500;
export const FALLBACK_TEXT_MODEL_TIMEOUT_MS = 6_500;
export const VISION_MODEL_TIMEOUT_MS = 12_000;
export const REST_FALLBACK_TIMEOUT_MS = 6_500;
export const MIN_USEFUL_ATTEMPT_BUDGET_MS = 800;

let stickyWorkingModel: string | null = null;
const modelCooldownUntil = new Map<string, number>();

export function isModelInActiveCooldown(
  modelName: string,
  nowMs = Date.now()
): boolean {
  return (modelCooldownUntil.get(modelName) || 0) > nowMs;
}

function applyModelCooldownFromError(
  modelName: string,
  errMsg: string,
  nowMs = Date.now()
): boolean {
  if (/404|NOT_FOUND|no longer available/i.test(errMsg)) {
    modelCooldownUntil.set(modelName, nowMs + 1_800_000);
    if (stickyWorkingModel === modelName) stickyWorkingModel = null;
    return true;
  }
  if (
    /429|RESOURCE_EXHAUSTED|quota|rate limit|503|UNAVAILABLE|high demand|overloaded|GEMINI_TIMEOUT/i.test(
      errMsg
    )
  ) {
    modelCooldownUntil.set(modelName, nowMs + 60_000);
    if (stickyWorkingModel === modelName) stickyWorkingModel = null;
    return true;
  }
  return false;
}

export function resetAiEngineStateForTest(): void {
  stickyWorkingModel = null;
  modelCooldownUntil.clear();
}

export function getAiEngineStateForTest(): {
  stickyWorkingModel: string | null;
  cooldowns: Record<string, number>;
} {
  const cooldowns: Record<string, number> = {};
  for (const [k, v] of modelCooldownUntil.entries()) {
    cooldowns[k] = v;
  }
  return {
    stickyWorkingModel,
    cooldowns,
  };
}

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
  factory: (abortSignal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  modelName: string
): Promise<T> {
  const safeTimeoutMs = Math.max(1, Math.floor(timeoutMs));
  const attemptCtrl = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeoutErr = new Error(
      `GEMINI_TIMEOUT_${modelName}_${safeTimeoutMs}ms`
    );
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        attemptCtrl.abort(timeoutErr);
      } catch {
        // ignore abort controller errors
      }
      reject(timeoutErr);
    }, safeTimeoutMs);

    let promise: Promise<T>;
    try {
      promise = factory(attemptCtrl.signal);
    } catch (syncErr) {
      clearTimeout(timer);
      settled = true;
      reject(syncErr);
      return;
    }

    promise
      .then((val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (attemptCtrl.signal.aborted) {
          reject(timeoutErr);
          return;
        }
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

export interface GenerateWithModelFallbackParams {
  contents: unknown;
  systemInstruction: string;
  tools?: Array<Record<string, unknown>>;
  totalBudgetMs?: number;
  primaryAttemptTimeoutMs?: number;
  fallbackAttemptTimeoutMs?: number;
  restAttemptTimeoutMs?: number;
  minAttemptBudgetMs?: number;
  restFetchFn?: typeof fetch;
  restApiKeyOverride?: string;
}

export async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: GenerateWithModelFallbackParams
) {
  const operationStartMs = Date.now();
  let lastErr: unknown = new Error(
    'Servidores Gemini temporariamente em Smart Cooldown (503/Timeout)'
  );
  let primaryGeminiErr: unknown = null;
  const normalizedContents = normalizeGeminiContents(params.contents);
  const isVisionRequest = hasInlineImageContent(normalizedContents);

  const totalBudgetMs =
    typeof params.totalBudgetMs === 'number' && params.totalBudgetMs > 0
      ? params.totalBudgetMs
      : isVisionRequest
      ? DEFAULT_VISION_TOTAL_BUDGET_MS
      : DEFAULT_TEXT_TOTAL_BUDGET_MS;

  const deadlineMs = operationStartMs + totalBudgetMs;

  const minAttemptBudgetMs =
    typeof params.minAttemptBudgetMs === 'number' &&
    params.minAttemptBudgetMs > 0
      ? params.minAttemptBudgetMs
      : MIN_USEFUL_ATTEMPT_BUDGET_MS;

  const primaryTimeoutCapMs =
    typeof params.primaryAttemptTimeoutMs === 'number' &&
    params.primaryAttemptTimeoutMs > 0
      ? params.primaryAttemptTimeoutMs
      : isVisionRequest
      ? VISION_MODEL_TIMEOUT_MS
      : PRIMARY_TEXT_MODEL_TIMEOUT_MS;

  const fallbackTimeoutCapMs =
    typeof params.fallbackAttemptTimeoutMs === 'number' &&
    params.fallbackAttemptTimeoutMs > 0
      ? params.fallbackAttemptTimeoutMs
      : isVisionRequest
      ? VISION_MODEL_TIMEOUT_MS
      : FALLBACK_TEXT_MODEL_TIMEOUT_MS;

  const restTimeoutCapMs =
    typeof params.restAttemptTimeoutMs === 'number' &&
    params.restAttemptTimeoutMs > 0
      ? params.restAttemptTimeoutMs
      : REST_FALLBACK_TIMEOUT_MS;

  const getRemainingBudgetMs = () => deadlineMs - Date.now();

  const modelsToTry = buildOrderedModelList(isVisionRequest);
  const modelsUnavailableInThisCall = new Set<string>();
  let fatalAuthFailureDetected = false;

  // 1ª Camada: Modelos Oficiais Gemini 3 (SDK @google/genai + suporte nativo a chaves AQ. com Vertex Express e AIza)
  const activeKeyForSdk =
    typeof params.restApiKeyOverride === 'string'
      ? params.restApiKeyOverride
      : resolveActiveGeminiApiKey();
  let sdkClient: GoogleGenAI =
    activeKeyForSdk.startsWith('AQ.') && !params.restApiKeyOverride
      ? getGenClient(undefined, true)
      : ai;

  for (let modelIdx = 0; modelIdx < modelsToTry.length; modelIdx++) {
    const modelName = modelsToTry[modelIdx];
    const remainingBeforeAttemptMs = getRemainingBudgetMs();
    if (remainingBeforeAttemptMs < minAttemptBudgetMs) {
      if (!primaryGeminiErr) {
        primaryGeminiErr = new Error(
          `GEMINI_TIMEOUT_GLOBAL_BUDGET_${totalBudgetMs}ms`
        );
      }
      break;
    }

    const perAttemptCapMs =
      modelIdx === 0 ? primaryTimeoutCapMs : fallbackTimeoutCapMs;
    const attemptTimeoutMs = Math.min(
      perAttemptCapMs,
      remainingBeforeAttemptMs
    );

    try {
      const result = await callGeminiModelWithTimeout(
        (abortSignal) =>
          sdkClient.models.generateContent({
            model: modelName,
            contents: normalizedContents as never,
            config: {
              systemInstruction: params.systemInstruction,
              abortSignal,
              ...(supportsThinkingConfig(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              ...(params.tools && params.tools.length > 0
                ? { tools: params.tools as never }
                : {}),
            },
          }),
        attemptTimeoutMs,
        modelName
      );
      stickyWorkingModel = modelName;
      modelCooldownUntil.delete(modelName);
      return result;
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      primaryGeminiErr = err;
      lastErr = err;

      if (
        activeKeyForSdk.startsWith('AQ.') &&
        /API_KEY_SERVICE_BLOCKED|generativelanguage\.googleapis\.com|API_KEY_INVALID|invalid api key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
          msg
        )
      ) {
        preferVertexForAqKey = true;
        const remainingForVertexMs = getRemainingBudgetMs();
        if (remainingForVertexMs >= minAttemptBudgetMs) {
          const vertexTimeoutMs = Math.min(
            fallbackTimeoutCapMs,
            remainingForVertexMs
          );
          try {
            if (!params.restApiKeyOverride) {
              sdkClient = getGenClient(undefined, true);
            }
            const vertexResult = await callGeminiModelWithTimeout(
              (abortSignal) =>
                sdkClient.models.generateContent({
                  model: modelName,
                  contents: normalizedContents as never,
                  config: {
                    systemInstruction: params.systemInstruction,
                    abortSignal,
                    ...(supportsThinkingConfig(modelName)
                      ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                      : {}),
                    ...(params.tools && params.tools.length > 0
                      ? { tools: params.tools as never }
                      : {}),
                  },
                }),
              vertexTimeoutMs,
              modelName
            );
            stickyWorkingModel = modelName;
            modelCooldownUntil.delete(modelName);
            return vertexResult;
          } catch (vertexErr) {
            primaryGeminiErr = vertexErr;
            lastErr = vertexErr;
            msg =
              vertexErr instanceof Error
                ? vertexErr.message
                : String(vertexErr);
          }
        }
      }

      if (/API_KEY_INVALID|invalid api key/i.test(msg)) {
        fatalAuthFailureDetected = true;
        break;
      }

      const enteredCooldown = applyModelCooldownFromError(modelName, msg);
      if (enteredCooldown) {
        modelsUnavailableInThisCall.add(modelName);
      }

      if (
        !enteredCooldown &&
        /thinking|InvalidArgument/i.test(msg) &&
        !/valid role/i.test(msg)
      ) {
        const remainingForNoThinkingMs = getRemainingBudgetMs();
        if (remainingForNoThinkingMs >= minAttemptBudgetMs) {
          const noThinkingTimeoutMs = Math.min(
            fallbackTimeoutCapMs,
            remainingForNoThinkingMs
          );
          try {
            const retryNoThinking = await callGeminiModelWithTimeout(
              (abortSignal) =>
                sdkClient.models.generateContent({
                  model: modelName,
                  contents: normalizedContents as never,
                  config: {
                    systemInstruction: params.systemInstruction,
                    abortSignal,
                    ...(params.tools && params.tools.length > 0
                      ? { tools: params.tools as never }
                      : {}),
                  },
                }),
              noThinkingTimeoutMs,
              modelName
            );
            stickyWorkingModel = modelName;
            modelCooldownUntil.delete(modelName);
            return retryNoThinking;
          } catch (retryErr) {
            primaryGeminiErr = retryErr;
            lastErr = retryErr;
            const retryMsg =
              retryErr instanceof Error ? retryErr.message : String(retryErr);
            if (applyModelCooldownFromError(modelName, retryMsg)) {
              modelsUnavailableInThisCall.add(modelName);
            }
            continue;
          }
        }
      }

      console.warn(
        `[STARK OS] Modelo ${modelName} indisponível nesta chamada, tentando próximo modelo Gemini.`
      );
    }
  }

  // 2ª Camada: Fallback REST Direto Oficial Google (Chave enviada via cabeçalho HTTP x-goog-api-key, NUNCA na URL!)
  // Executada APENAS se:
  // 1. Não for pedido de visão (!isVisionRequest)
  // 2. Não houver falha fatal de chave inválida
  // 3. Ainda existir orçamento global de tempo útil
  // 4. O modelo do endpoint REST NÃO tiver acabado de falhar por quota (429), indisponibilidade (503/404) ou timeout (GEMINI_TIMEOUT)
  const activeRestKey =
    typeof params.restApiKeyOverride === 'string'
      ? params.restApiKeyOverride
      : resolveActiveGeminiApiKey();
  const fetchFn = params.restFetchFn || fetch;

  if (
    activeRestKey &&
    !isVisionRequest &&
    !fatalAuthFailureDetected &&
    getRemainingBudgetMs() >= minAttemptBudgetMs
  ) {
    const restEndpoints: Array<{ modelName: string; url: string }> =
      activeRestKey.startsWith('AQ.')
        ? [
            {
              modelName: 'gemini-3-flash-preview',
              url: 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3-flash-preview:generateContent',
            },
            {
              modelName: 'gemini-3.1-flash-lite-preview',
              url: 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite-preview:generateContent',
            },
            {
              modelName: 'gemini-3.1-pro-preview',
              url: 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-pro-preview:generateContent',
            },
            {
              modelName: 'gemini-3-flash-preview',
              url: 'https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3-flash-preview:generateContent',
            },
          ]
        : [
            {
              modelName: 'gemini-3-flash-preview',
              url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent',
            },
            {
              modelName: 'gemini-3.1-flash-lite-preview',
              url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent',
            },
            {
              modelName: 'gemini-3.1-pro-preview',
              url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent',
            },
          ];

    for (const ep of restEndpoints) {
      // C2-A: Evita repetir via REST um modelo que já está em cooldown (429/503/404/GEMINI_TIMEOUT)
      if (
        modelsUnavailableInThisCall.has(ep.modelName) ||
        isModelInActiveCooldown(ep.modelName)
      ) {
        continue;
      }

      const remainingRestMs = getRemainingBudgetMs();
      if (remainingRestMs < minAttemptBudgetMs) {
        break;
      }

      const effectiveRestTimeoutMs = Math.min(
        restTimeoutCapMs,
        remainingRestMs
      );
      const restCtrl = new AbortController();
      const restTimer = setTimeout(
        () =>
          restCtrl.abort(
            new Error(
              `GEMINI_TIMEOUT_REST_${ep.modelName}_${effectiveRestTimeoutMs}ms`
            )
          ),
        effectiveRestTimeoutMs
      );

      try {
        const restBody: Record<string, unknown> = {
          contents: normalizedContents,
          systemInstruction: {
            parts: [{ text: params.systemInstruction }],
          },
        };
        if (params.tools && params.tools.length > 0) {
          restBody.tools = params.tools;
        }
        const restRes = await fetchFn(ep.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': activeRestKey,
          },
          signal: restCtrl.signal,
          body: JSON.stringify(restBody),
        });
        clearTimeout(restTimer);

        if (!restRes.ok) {
          if (
            restRes.status === 429 ||
            restRes.status === 503 ||
            restRes.status === 404
          ) {
            applyModelCooldownFromError(
              ep.modelName,
              `HTTP_${restRes.status}`
            );
            modelsUnavailableInThisCall.add(ep.modelName);
          }
          continue;
        }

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
          stickyWorkingModel = ep.modelName;
          modelCooldownUntil.delete(ep.modelName);
          return {
            text: textParts.join('\n').trim(),
            functionCalls: fnCalls,
            candidates: restJson.candidates || [],
          } as never;
        }
      } catch (restErr) {
        clearTimeout(restTimer);
        const restMsg =
          restErr instanceof Error ? restErr.message : String(restErr);
        if (
          restCtrl.signal.aborted ||
          /AbortError|GEMINI_TIMEOUT/i.test(restMsg)
        ) {
          applyModelCooldownFromError(ep.modelName, 'GEMINI_TIMEOUT');
          modelsUnavailableInThisCall.add(ep.modelName);
        }
        // avança para o próximo endpoint oficial Google se ainda houver orçamento
      }
    }
  }

  throw (
    primaryGeminiErr ||
    lastErr ||
    new Error('Servidores Gemini temporariamente indisponíveis (503/Timeout)')
  );
}
