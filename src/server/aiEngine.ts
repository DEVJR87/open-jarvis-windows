import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT_DIR = path.resolve(__dirname, '../..');

export type GeminiServiceMode = 'vertex_express' | 'developer_api';

interface ClientAuthContext {
  apiKey: string;
  serviceMode: GeminiServiceMode;
  isOverrideKey: boolean;
}

let cachedGenClient: GoogleGenAI | null = null;
let cachedVertexGenClient: GoogleGenAI | null = null;
let cachedServerApiKey: string | undefined;
const clientAuthContexts = new WeakMap<object, ClientAuthContext>();
const COMMON_SDK_HTTP_OPTIONS = { headers: { 'User-Agent': 'aistudio-build' } };

function inferCredentialServiceHint(apiKey: string): GeminiServiceMode | null {
  if (!apiKey) return null;
  if (apiKey.startsWith('AQ.')) return 'vertex_express';
  if (apiKey.startsWith('AIza')) return 'developer_api';
  return null;
}

function assertCredentialServiceCompatibility(
  apiKey: string,
  serviceMode: GeminiServiceMode
): void {
  const hint = inferCredentialServiceHint(apiKey);
  if (hint === 'vertex_express' && serviceMode === 'developer_api') {
    throw new GeminiEngineError(
      'Conflito de isolamento: credencial Vertex AI Express não pode ser encaminhada para a Gemini Developer API.',
      'access_denied',
      403,
      undefined,
      undefined,
      serviceMode
    );
  }
  if (hint === 'developer_api' && serviceMode === 'vertex_express') {
    throw new GeminiEngineError(
      'Conflito de isolamento: credencial Gemini Developer API não pode ser encaminhada para o Vertex AI Express.',
      'access_denied',
      403,
      undefined,
      undefined,
      serviceMode
    );
  }
}

function createBoundSdkClient(
  apiKey: string,
  serviceMode: GeminiServiceMode,
  isOverrideKey: boolean
): GoogleGenAI {
  assertCredentialServiceCompatibility(apiKey, serviceMode);
  const client = new GoogleGenAI({
    ...(serviceMode === 'vertex_express' ? { vertexai: true } : {}),
    apiKey,
    httpOptions: COMMON_SDK_HTTP_OPTIONS,
  });
  clientAuthContexts.set(client, { apiKey, serviceMode, isOverrideKey });
  return client;
}

function readLocalEnvVar(varNames: readonly string[]): string {
  for (const filename of ['.env', '.env.txt']) {
    try {
      const filePath = path.join(PROJECT_ROOT_DIR, filename);
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
      for (const name of varNames) {
        const re = new RegExp(`^[ \\t]*${name}[ \\t]*=[ \\t]*([^\\r\\n#]+)`, 'im');
        const m = raw.match(re);
        if (m?.[1]) {
          const val = m[1].replace(/["'\s\r\n\t]/g, '').trim();
          if (val) return val;
        }
      }
    } catch {
      // ignore read errors
    }
  }
  return '';
}

export function readKeyFromLocalEnvFiles(): string {
  for (const filename of ['.env', '.env.txt']) {
    try {
      const filePath = path.join(PROJECT_ROOT_DIR, filename);
      if (!fs.existsSync(filePath)) continue;
      const rawContent = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
      const match = rawContent.match(
        /^[ \t]*(?:VITE_)?(?:GEMINI|GOOGLE)_API_KEY[ \t]*=[ \t]*([^\r\n#]+)/im
      );
      if (match?.[1]) {
        const cleaned = match[1].replace(/["'\s\r\n\t]/g, '').trim();
        if (
          cleaned &&
          cleaned !== 'MY_GEMINI_API_KEY' &&
          !/^(?:APP_URL|VITE_|http)/i.test(cleaned)
        ) {
          return cleaned;
        }
      }
      const directMatch = rawContent.match(
        /^[ \t]*((?:AQ\.|AIza)[A-Za-z0-9._-]+)[ \t]*$/m
      );
      if (directMatch?.[1]) return directMatch[1].trim();
    } catch {
      // ignore read errors
    }
  }
  return '';
}

export function resolveActiveGeminiApiKey(overrideKey?: unknown): string {
  const allowOverride =
    String(process.env.ALLOW_CLIENT_API_KEY_OVERRIDE || '').toLowerCase() === 'true';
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

/**
 * Resolve explicitamente o serviço alvo (Vertex AI Express vs Gemini Developer API)
 * sem cruzar credenciais entre serviços.
 */
export function resolveGeminiServiceMode(
  apiKey: string,
  opts?: {
    forceVertex?: boolean;
    forceDeveloperApi?: boolean;
    serviceOverride?: GeminiServiceMode;
    client?: GoogleGenAI;
    ignoreServerEnv?: boolean;
  }
): GeminiServiceMode {
  if (opts?.serviceOverride) return opts.serviceOverride;
  if (opts?.forceVertex) return 'vertex_express';
  if (opts?.forceDeveloperApi) return 'developer_api';

  if (!opts?.ignoreServerEnv) {
    const explicitService = (
      process.env.JARVIS_GEMINI_SERVICE ||
      process.env.GEMINI_API_SERVICE ||
      readLocalEnvVar(['JARVIS_GEMINI_SERVICE', 'GEMINI_API_SERVICE'])
    )
      .trim()
      .toLowerCase();
    if (
      explicitService === 'vertex' ||
      explicitService === 'vertex_express' ||
      explicitService === 'vertexai' ||
      explicitService === 'enterprise'
    ) {
      return 'vertex_express';
    }
    if (
      explicitService === 'developer' ||
      explicitService === 'developer_api' ||
      explicitService === 'aistudio' ||
      explicitService === 'gemini_api'
    ) {
      return 'developer_api';
    }

    const useVertexEnv = (
      process.env.GOOGLE_GENAI_USE_VERTEXAI ||
      process.env.GOOGLE_GENAI_USE_ENTERPRISE ||
      readLocalEnvVar(['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE'])
    )
      .trim()
      .toLowerCase();
    if (useVertexEnv === 'true' || useVertexEnv === '1') return 'vertex_express';
    if (useVertexEnv === 'false' || useVertexEnv === '0') return 'developer_api';
  }

  const keyHint = inferCredentialServiceHint(apiKey);
  if (keyHint) return keyHint;

  if (
    opts?.client &&
    typeof (opts.client as { vertexai?: unknown }).vertexai === 'boolean'
  ) {
    return (opts.client as { vertexai?: boolean }).vertexai
      ? 'vertex_express'
      : 'developer_api';
  }

  return 'developer_api';
}

export function getGenClient(
  overrideKey?: unknown,
  forceVertex = false
): GoogleGenAI {
  const serverKey = resolveActiveGeminiApiKey();
  const apiKey = resolveActiveGeminiApiKey(overrideKey);
  if (!apiKey) {
    throw new GeminiEngineError(
      'Chave GEMINI_API_KEY ausente no ficheiro .env do servidor.',
      'auth_invalid',
      401
    );
  }

  const isOverrideKey = apiKey !== serverKey;
  const serviceMode = resolveGeminiServiceMode(apiKey, {
    forceVertex,
    // Uma chave override explicitamente autorizada com prefixo inequívoco não deve ser forçada pelo serviço do servidor
    ignoreServerEnv: isOverrideKey && inferCredentialServiceHint(apiKey) !== null,
  });
  assertCredentialServiceCompatibility(apiKey, serviceMode);

  // Chave override diferente da chave do servidor: cliente efémero ligado em WeakMap sem contaminar cache global.
  if (isOverrideKey) {
    return createBoundSdkClient(apiKey, serviceMode, true);
  }

  if (cachedServerApiKey !== serverKey) {
    cachedGenClient = null;
    cachedVertexGenClient = null;
    cachedServerApiKey = serverKey;
  }

  if (serviceMode === 'vertex_express') {
    if (!cachedVertexGenClient) {
      cachedVertexGenClient = createBoundSdkClient(serverKey, 'vertex_express', false);
    }
    return cachedVertexGenClient;
  }

  if (!cachedGenClient) {
    cachedGenClient = createBoundSdkClient(serverKey, 'developer_api', false);
  }
  return cachedGenClient;
}

// ============================================================================
// CLASSIFICAÇÃO DE ERROS, SANITIZAÇÃO E TELEMETRIA SEGURA
// ============================================================================

export type GeminiErrorCategory =
  | 'cancelled'
  | 'auth_invalid'
  | 'access_denied'
  | 'bad_request'
  | 'model_not_found'
  | 'rate_limit'
  | 'quota_exhausted'
  | 'transient_server'
  | 'empty_response'
  | 'timeout'
  | 'network'
  | 'unknown';

export interface ClassifiedGeminiError {
  category: GeminiErrorCategory;
  httpStatus?: number;
  retryAfterMs?: number;
  isThinkingConfigRejection: boolean;
  isModelSpecificAccessDenied: boolean;
  isOfflineNetworkFailure: boolean;
  shouldFallbackToNextModel: boolean;
  shouldApplyModelCooldown: boolean;
  fatalStopAll: boolean;
}

export class GeminiEngineError extends Error {
  public readonly category: GeminiErrorCategory;
  public readonly httpStatus?: number;
  public readonly retryAfterMs?: number;
  public readonly modelName?: string;
  public readonly serviceMode?: GeminiServiceMode;

  constructor(
    message: string,
    category: GeminiErrorCategory,
    httpStatus?: number,
    retryAfterMs?: number,
    modelName?: string,
    serviceMode?: GeminiServiceMode
  ) {
    super(redactSensitiveText(message));
    this.name = 'GeminiEngineError';
    this.category = category;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
    this.modelName = modelName;
    this.serviceMode = serviceMode;
  }
}

export interface GeminiTokenUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

export interface GeminiEngineTelemetryEvent {
  timestampIso: string;
  service: GeminiServiceMode;
  phase:
    | 'attempt_success'
    | 'attempt_failure'
    | 'recovery_probe'
    | 'rest_success'
    | 'rest_failure'
    | 'aborted';
  model: string;
  transport: 'sdk' | 'rest';
  latencyMs: number;
  fallbackReason?: string;
  errorCategory?: GeminiErrorCategory;
  httpStatus?: number;
  cooldownAppliedMs?: number;
  cooldownRemainingMs?: number;
  tokenUsage?: GeminiTokenUsageMetadata;
}

const MAX_TELEMETRY_HISTORY = 40;
const recentTelemetryEvents: GeminiEngineTelemetryEvent[] = [];

function isAlreadyRedactedToken(token: string): boolean {
  return /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/i.test(token);
}

function splitTrailingTokenPunctuation(rawToken: string): { core: string; trailingPunct: string } {
  const match = rawToken.match(/^(.*?)([.,;:!?]+)$/);
  if (!match || !match[1]) return { core: rawToken, trailingPunct: '' };
  return { core: match[1], trailingPunct: match[2] };
}

// Only preserve complete, known prose lines. A neighbouring word is not
// evidence that an opaque value in an error message is safe to log.
const SAFE_BEARER_MESSAGES = [
  /^Bearer (?:[Aa]uthentication|token) is required(?: for playback)?[.!]?$/u,
  /^Bearer [Aa]uthentication failed(?: on upstream check)?[.!]?$/u,
  /^Bearer credentials are missing(?: from request context)?[.!]?$/u,
  /^Bearer authorization header required(?: before playback)?[.!]?$/u,
  /^Use Bearer authentication[.!]?$/u,
  /^O protocolo Bearer autenticação obrigatória está ativo[.!]?$/u,
  /^The bearer of telemetry updates reported HTTP [1-5][0-9]{2}(?: status=(?:ok|error))?(?: lap=[0-9]+)?[.!]?$/u,
  /^O sistema bearer está operacional(?: sem erros de autenticação)?[.!]?$/u,
];

function looksLikeBareBearerCredential(
  token: string,
  context: { fullInput: string; matchStart: number; matchEnd: number }
): boolean {
  if (isAlreadyRedactedToken(token)) return false;
  const { fullInput, matchStart, matchEnd } = context;
  const start = fullInput.lastIndexOf('\n', matchStart - 1) + 1;
  const end = fullInput.indexOf('\n', matchEnd);
  const line = fullInput.slice(start, end === -1 ? undefined : end).trim();
  return !SAFE_BEARER_MESSAGES.some(pattern => pattern.test(line));
}

export function redactSensitiveText(input: string): string {
  if (!input) return '';
  return input
    // 1. Authorization: Bearer <token completo> antes das regras de prefixo API key para ocultar credenciais compostas integralmente
    .replace(
      /(["']?\bauthorization\b["']?[ \t]*[:=][ \t]*["']?)\bbearer[ \t]+((?:\[REDACTED(?:_[A-Z0-9_]+)?\]|[^\s,;'"}\)\]])+)/gi,
      (fullMatch, prefix: string, rawToken: string) => {
        const { core, trailingPunct } = splitTrailingTokenPunctuation(rawToken);
        if (isAlreadyRedactedToken(core)) return fullMatch;
        return `${prefix}Bearer [REDACTED]${trailingPunct}`;
      }
    )
    // 2. Cabeçalhos e parâmetros chave=valor (idempotentes para [REDACTED] e Bearer [REDACTED])
    .replace(
      /(\b(?:x-goog-api-key|authorization|api[_-]?key)\b)[ \t]*[:=][ \t]*(?:(bearer)[ \t]+)?((?:\[REDACTED(?:_[A-Z0-9_]+)?\]|[^\s,;'"}\)\]])+)/gi,
      (
        fullMatch,
        headerName: string,
        bearerWord: string | undefined,
        rawToken: string
      ) => {
        const { core, trailingPunct } = splitTrailingTokenPunctuation(rawToken);
        if (isAlreadyRedactedToken(core)) return fullMatch;
        if (bearerWord) return `${headerName}=${bearerWord} [REDACTED]${trailingPunct}`;
        return `${headerName}=[REDACTED]${trailingPunct}`;
      }
    )
    .replace(
      /([?&]key=)([^&\s]+)/gi,
      (fullMatch, prefix: string, rawToken: string) => {
        if (isAlreadyRedactedToken(rawToken)) return fullMatch;
        return `${prefix}[REDACTED]`;
      }
    )
    // 3. Bearer isolado sem cabeçalho Authorization: minimiza falsos positivos via contexto linguístico explícito
    .replace(
      /\b(Bearer)[ \t]+((?:\[REDACTED(?:_[A-Z0-9_]+)?\]|[^\s,;'"}\)\]])+)/gi,
      (fullMatch, bearerWord: string, rawToken: string, offset: number, fullInput: string) => {
        const { core, trailingPunct } = splitTrailingTokenPunctuation(rawToken);
        if (
          !looksLikeBareBearerCredential(core, {
            fullInput,
            matchStart: offset,
            matchEnd: offset + fullMatch.length,
          })
        ) {
          return fullMatch;
        }
        return `${bearerWord} [REDACTED]${trailingPunct}`;
      }
    )
    // 4. Credenciais Google/Vertex autónomas ou compostas fora de cabeçalhos já redigidos
    .replace(
      /(?:[A-Za-z0-9_-]+[.:_-])?(?:AIza[0-9A-Za-z_-]{10,}|AQ\.[0-9A-Za-z._-]{10,})(?:[0-9A-Za-z._~+/=:-]*[A-Za-z0-9_~+/=-])?/g,
      '[REDACTED_API_KEY]'
    );
}

function extractTokenUsage(result: unknown): GeminiTokenUsageMetadata | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const usage = (result as { usageMetadata?: Record<string, unknown> }).usageMetadata;
  if (!usage || typeof usage !== 'object') return undefined;
  const out: GeminiTokenUsageMetadata = {};
  if (typeof usage.promptTokenCount === 'number') out.promptTokenCount = usage.promptTokenCount;
  if (typeof usage.candidatesTokenCount === 'number') out.candidatesTokenCount = usage.candidatesTokenCount;
  if (typeof usage.thoughtsTokenCount === 'number') out.thoughtsTokenCount = usage.thoughtsTokenCount;
  if (typeof usage.totalTokenCount === 'number') out.totalTokenCount = usage.totalTokenCount;
  return Object.keys(out).length > 0 ? out : undefined;
}

function recordTelemetry(
  event: GeminiEngineTelemetryEvent,
  customLogger?: (ev: GeminiEngineTelemetryEvent) => void
): void {
  const safe: GeminiEngineTelemetryEvent = {
    timestampIso: event.timestampIso,
    service: event.service,
    phase: event.phase,
    model: event.model,
    transport: event.transport,
    latencyMs: Math.max(0, Math.round(event.latencyMs)),
    ...(event.fallbackReason ? { fallbackReason: redactSensitiveText(event.fallbackReason) } : {}),
    ...(event.errorCategory ? { errorCategory: event.errorCategory } : {}),
    ...(typeof event.httpStatus === 'number' ? { httpStatus: event.httpStatus } : {}),
    ...(typeof event.cooldownAppliedMs === 'number'
      ? { cooldownAppliedMs: Math.round(event.cooldownAppliedMs) }
      : {}),
    ...(typeof event.cooldownRemainingMs === 'number'
      ? { cooldownRemainingMs: Math.round(event.cooldownRemainingMs) }
      : {}),
    ...(event.tokenUsage ? { tokenUsage: event.tokenUsage } : {}),
  };

  recentTelemetryEvents.push(safe);
  if (recentTelemetryEvents.length > MAX_TELEMETRY_HISTORY) {
    recentTelemetryEvents.splice(0, recentTelemetryEvents.length - MAX_TELEMETRY_HISTORY);
  }
  if (customLogger) {
    try {
      customLogger(safe);
    } catch {
      // ignore telemetry hook errors
    }
    return;
  }

  const tokens = safe.tokenUsage
    ? ` tokens=${safe.tokenUsage.totalTokenCount ?? '?'}(in=${safe.tokenUsage.promptTokenCount ?? '?'},out=${safe.tokenUsage.candidatesTokenCount ?? '?'})`
    : '';
  const cd =
    typeof safe.cooldownAppliedMs === 'number'
      ? ` cooldown=${safe.cooldownAppliedMs}ms`
      : typeof safe.cooldownRemainingMs === 'number'
      ? ` cooldownRem=${safe.cooldownRemainingMs}ms`
      : '';
  const errTxt = safe.errorCategory
    ? ` error=${safe.errorCategory}${safe.httpStatus ? `(${safe.httpStatus})` : ''}`
    : '';
  const reason = safe.fallbackReason ? ` reason=${safe.fallbackReason}` : '';
  const line = `[STARK CORE] service=${safe.service} phase=${safe.phase} model=${safe.model} transport=${safe.transport} latency=${safe.latencyMs}ms${errTxt}${reason}${cd}${tokens}`;
  if (safe.phase === 'attempt_failure' || safe.phase === 'rest_failure' || safe.phase === 'aborted') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function getRecentGeminiTelemetryForTest(): GeminiEngineTelemetryEvent[] {
  return recentTelemetryEvents.map((ev) => ({
    ...ev,
    ...(ev.tokenUsage ? { tokenUsage: { ...ev.tokenUsage } } : {}),
  }));
}

function makeClassification(
  category: GeminiErrorCategory,
  overrides: Partial<ClassifiedGeminiError> = {}
): ClassifiedGeminiError {
  return {
    category,
    isThinkingConfigRejection: false,
    isModelSpecificAccessDenied: false,
    isOfflineNetworkFailure: false,
    shouldFallbackToNextModel: false,
    shouldApplyModelCooldown: false,
    fatalStopAll: false,
    ...overrides,
  };
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const causeMsg =
      err.cause && typeof err.cause === 'object' && typeof (err.cause as { message?: unknown }).message === 'string'
        ? (err.cause as { message: string }).message
        : '';
    return causeMsg && !err.message.includes(causeMsg)
      ? `${err.message} (${causeMsg})`
      : err.message;
  }
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const nestedErr =
      obj.error && typeof obj.error === 'object'
        ? (obj.error as Record<string, unknown>)
        : undefined;
    const parts: string[] = [];
    for (const candidate of [
      obj.message,
      nestedErr?.message,
      nestedErr?.status,
      obj.statusText,
      typeof obj.code === 'string' ? obj.code : undefined,
      typeof obj.reason === 'string' ? obj.reason : undefined,
    ]) {
      if (typeof candidate === 'string' && candidate.trim() && !parts.includes(candidate.trim())) {
        parts.push(candidate.trim());
      }
    }
    if (parts.length > 0) return parts.join(' | ');
    try {
      const json = JSON.stringify(err);
      if (json && json !== '{}') return json.slice(0, 500);
    } catch {
      // ignore circular structures
    }
  }
  return String(err ?? '');
}

function extractHttpStatus(err: unknown, rawMsg: string): number | undefined {
  if (err instanceof GeminiEngineError && typeof err.httpStatus === 'number') return err.httpStatus;
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    for (const c of [
      obj.status,
      obj.statusCode,
      obj.code,
      (obj.error as Record<string, unknown> | undefined)?.code,
      (obj.error as Record<string, unknown> | undefined)?.status,
      (obj.response as Record<string, unknown> | undefined)?.status,
    ]) {
      if (typeof c === 'number' && c >= 400 && c <= 599) return c;
      if (typeof c === 'string' && /^[45]\d{2}$/.test(c)) return Number(c);
    }
  }
  const m =
    rawMsg.match(/\bHTTP[_ ]?(400|401|403|404|429|500|502|503|504)\b/i) ||
    rawMsg.match(/"(?:status|code)"\s*:\s*(400|401|403|404|429|500|502|503|504)\b/) ||
    rawMsg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  return m ? Number(m[1]) : undefined;
}

export function parseRetryAfterMs(
  retryAfterHeader?: string | null,
  rawMsg = '',
  nowMs = Date.now()
): number | undefined {
  const clamp = (ms: number) =>
    Number.isFinite(ms) && ms > 0 ? Math.min(3_600_000, Math.max(1_000, Math.round(ms))) : undefined;

  if (retryAfterHeader?.trim()) {
    const t = retryAfterHeader.trim();
    if (/^\d+(?:\.\d+)?$/.test(t)) return clamp(Number(t) * 1000);
    const parsedDate = Date.parse(t);
    if (Number.isFinite(parsedDate) && parsedDate > nowMs) return clamp(parsedDate - nowMs);
  }
  if (rawMsg) {
    const j = rawMsg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
    if (j) return clamp(Number(j[1]) * 1000);
    const txt = rawMsg.match(
      /retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes)\b/i
    );
    if (txt) {
      const unit = txt[2].toLowerCase();
      const mult = unit === 'ms' ? 1 : unit.startsWith('m') ? 60_000 : 1_000;
      return clamp(Number(txt[1]) * mult);
    }
  }
  return undefined;
}

function readHeaderValue(headers: unknown, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined;
  }
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (k.toLowerCase() === target && typeof v === 'string') return v;
    }
  }
  return undefined;
}

export function classifyGeminiError(
  err: unknown,
  opts?: {
    httpStatus?: number;
    retryAfterHeader?: string | null;
    wasCallerCancelled?: boolean;
    nowMs?: number;
  }
): ClassifiedGeminiError {
  const nowMs = opts?.nowMs ?? Date.now();
  const rawMsg = redactSensitiveText(extractErrorMessage(err));

  if (
    opts?.wasCallerCancelled ||
    (err instanceof GeminiEngineError && err.category === 'cancelled') ||
    /GEMINI_CANCELLED_BY_USER/i.test(rawMsg)
  ) {
    return makeClassification('cancelled', { fatalStopAll: true });
  }

  if (err instanceof GeminiEngineError && err.category === 'empty_response') {
    return makeClassification('empty_response', {
      httpStatus: err.httpStatus ?? 200,
      shouldFallbackToNextModel: true,
      shouldApplyModelCooldown: false,
    });
  }

  if (
    (err instanceof GeminiEngineError && err.category === 'timeout') ||
    /GEMINI_TIMEOUT/i.test(rawMsg)
  ) {
    return makeClassification('timeout', {
      httpStatus: 504,
      shouldFallbackToNextModel: true,
      shouldApplyModelCooldown: true,
    });
  }

  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : undefined;
  const headerVal =
    opts?.retryAfterHeader ??
    readHeaderValue(errObj?.headers, 'retry-after') ??
    readHeaderValue((errObj?.response as Record<string, unknown> | undefined)?.headers, 'retry-after');
  const httpStatus = opts?.httpStatus ?? extractHttpStatus(err, rawMsg);
  const retryAfterMs =
    (err instanceof GeminiEngineError ? err.retryAfterMs : undefined) ??
    parseRetryAfterMs(headerVal, rawMsg, nowMs);

  if (
    httpStatus === 401 ||
    (err instanceof GeminiEngineError && err.category === 'auth_invalid') ||
    /API_KEY_INVALID|invalid api key|UNAUTHENTICATED|GEMINI_API_KEY ausente/i.test(rawMsg)
  ) {
    return makeClassification('auth_invalid', {
      httpStatus: httpStatus ?? 401,
      fatalStopAll: true,
    });
  }

  if (
    httpStatus === 403 ||
    (err instanceof GeminiEngineError && err.category === 'access_denied') ||
    /PERMISSION_DENIED|API_KEY_SERVICE_BLOCKED|BILLING_REQUIRED|not enabled for free tier/i.test(rawMsg)
  ) {
    const isKeyOrServiceBlocked =
      /API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|generativelanguage\.googleapis\.com|consumer.*suspended|project.*disabled/i.test(
        rawMsg
      );
    const isModelSpecificAccessDenied =
      !isKeyOrServiceBlocked &&
      /model|paid tier|billing|free tier|not available in your region|restricted model/i.test(rawMsg);
    return makeClassification('access_denied', {
      httpStatus: 403,
      isModelSpecificAccessDenied,
      shouldFallbackToNextModel: isModelSpecificAccessDenied,
      shouldApplyModelCooldown: isModelSpecificAccessDenied,
      fatalStopAll: !isModelSpecificAccessDenied,
    });
  }

  if (
    httpStatus === 404 ||
    (err instanceof GeminiEngineError && err.category === 'model_not_found') ||
    /NOT_FOUND|no longer available|not found for API version|not supported for generateContent|model.*deprecated|model.*shut down/i.test(
      rawMsg
    )
  ) {
    return makeClassification('model_not_found', {
      httpStatus: 404,
      shouldFallbackToNextModel: true,
      shouldApplyModelCooldown: true,
    });
  }

  if (
    httpStatus === 429 ||
    (err instanceof GeminiEngineError &&
      (err.category === 'quota_exhausted' || err.category === 'rate_limit')) ||
    /RESOURCE_EXHAUSTED|too many requests|rate limit|quota/i.test(rawMsg)
  ) {
    const isHardQuota =
      (err instanceof GeminiEngineError && err.category === 'quota_exhausted') ||
      /per day|daily|RPD|GenerateRequestsPerDay|limit:\s*0|free_tier_requests.*0|quota exhausted|exceeded your current quota/i.test(
        rawMsg
      );
    return makeClassification(isHardQuota ? 'quota_exhausted' : 'rate_limit', {
      httpStatus: 429,
      retryAfterMs,
      shouldFallbackToNextModel: true,
      shouldApplyModelCooldown: true,
    });
  }

  if (
    httpStatus === 400 ||
    (err instanceof GeminiEngineError && err.category === 'bad_request') ||
    /INVALID_ARGUMENT|FAILED_PRECONDITION|BAD_REQUEST/i.test(rawMsg)
  ) {
    const isThinkingConfigRejection =
      /thinking|thinkingConfig|thinkingLevel|thinking_level|thinking_budget/i.test(rawMsg) &&
      !/valid role/i.test(rawMsg);
    return makeClassification('bad_request', {
      httpStatus: 400,
      isThinkingConfigRejection,
      fatalStopAll: !isThinkingConfigRejection,
    });
  }

  if (
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    (err instanceof GeminiEngineError && err.category === 'transient_server') ||
    /UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|high demand|overloaded|service unavailable|bad gateway/i.test(
      rawMsg
    )
  ) {
    return makeClassification('transient_server', {
      httpStatus: httpStatus ?? 503,
      retryAfterMs,
      shouldFallbackToNextModel: true,
      shouldApplyModelCooldown: true,
    });
  }

  if (
    (err instanceof GeminiEngineError && err.category === 'network') ||
    /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket hang up|network/i.test(
      rawMsg
    )
  ) {
    const isOfflineNetworkFailure = /ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(rawMsg);
    return makeClassification('network', {
      isOfflineNetworkFailure,
      shouldFallbackToNextModel: !isOfflineNetworkFailure,
      fatalStopAll: isOfflineNetworkFailure,
    });
  }

  if (err instanceof Error && err.name === 'AbortError' && !/GEMINI_TIMEOUT/i.test(rawMsg)) {
    return makeClassification('cancelled', { fatalStopAll: true });
  }

  return makeClassification('unknown', {
    httpStatus,
    retryAfterMs,
    shouldFallbackToNextModel: true,
  });
}

export function formatGeminiErrorDiagnostic(err: unknown): string {
  const c = classifyGeminiError(err);
  switch (c.category) {
    case 'cancelled':
      return 'Pedido Gemini cancelado pelo utilizador.';
    case 'auth_invalid':
      return 'Chave API Gemini inválida ou ausente (401). Verifique a chave GEMINI_API_KEY no ficheiro .env.';
    case 'access_denied':
      return 'Acesso indisponível ou restrito para esta credencial/serviço Gemini (403).';
    case 'model_not_found':
      return 'Modelo Gemini indisponível ou descontinuado neste serviço (404). As funcionalidades locais do J.A.R.V.I.S. continuam operacionais.';
    case 'quota_exhausted':
      return 'Limite diário ou quota da API Gemini esgotada (429). As funcionalidades locais do J.A.R.V.I.S. continuam operacionais.';
    case 'rate_limit':
      return 'Limite momentâneo de pedidos da API Gemini atingido (429). Tenta novamente dentro de instantes; os comandos locais continuam operacionais.';
    case 'bad_request':
      return 'Pedido ou configuração rejeitada pela API Gemini (400).';
    case 'transient_server':
      return `Servidores Gemini com indisponibilidade momentânea (${c.httpStatus ?? 503}).`;
    case 'empty_response':
      return 'A API Gemini devolveu uma resposta vazia (possível limite de tokens ou filtro de conteúdo).';
    case 'timeout':
      return 'Tempo limite excedido nos servidores Gemini.';
    case 'network':
      return 'Sem ligação à internet para contactar a API Gemini.';
    default:
      return 'Falha temporária na comunicação com o Gemini.';
  }
}

// ============================================================================
// STARK CORE HF02 — CADEIAS SEPARADAS POR SERVIÇO (VERTEX EXPRESS & DEVELOPER API)
// Excluídos por decisão explícita do proprietário:
//   - gemini-4-hydrogen, gemini-4-neon, gemini-4-carbon, gemini-4-argon
//   - gemini-3.1-pro-preview e modelos exclusivamente pagos
//   - modelos candidatos ainda não validados fisicamente no Vertex Express
// ============================================================================
export const VERTEX_EXPRESS_MODEL_CHAIN = ['gemini-3-flash-preview'] as const;

export const DEVELOPER_API_MODEL_CHAIN = [
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
] as const;

export const OFFICIAL_GEMINI_MODEL_CHAIN = VERTEX_EXPRESS_MODEL_CHAIN;

export function getModelChainForService(
  serviceMode: GeminiServiceMode
): readonly string[] {
  return serviceMode === 'vertex_express'
    ? VERTEX_EXPRESS_MODEL_CHAIN
    : DEVELOPER_API_MODEL_CHAIN;
}

// Orçamentos temporais adaptativos (HF03):
// - Tetos globais preservados (23,5s texto / 24,5s visão) com margem para timeout do cliente (28s).
// - Cadeia multi-modelo: primário 15,5s + reserva garantida de 8s para fallback (15,5s + 8s = 23,5s).
// - Cadeia de modelo único (Vertex Express atual): primário até 18s para acomodar respostas lentas reais
//   sem matar chamadas úteis, mantendo até 8s de recuperação REST para falhas transitórias precoces.
export const DEFAULT_TEXT_TOTAL_BUDGET_MS = 23_500;
export const DEFAULT_VISION_TOTAL_BUDGET_MS = 24_500;
export const PRIMARY_TEXT_MODEL_TIMEOUT_MS = 15_500;
export const SINGLE_MODEL_PRIMARY_TEXT_TIMEOUT_MS = 18_000;
export const FALLBACK_TEXT_MODEL_TIMEOUT_MS = 8_000;
export const VISION_MODEL_TIMEOUT_MS = 18_000;
export const SINGLE_MODEL_VISION_TIMEOUT_MS = 21_000;
export const REST_FALLBACK_TIMEOUT_MS = 8_000;
export const MIN_USEFUL_ATTEMPT_BUDGET_MS = 800;

const TRANSIENT_BASE_COOLDOWN_MS = 60_000;
const TRANSIENT_MAX_COOLDOWN_MS = 300_000;
const QUOTA_EXHAUSTED_BASE_COOLDOWN_MS = 900_000; // 15 min (conservador na ausência de Retry-After)
const QUOTA_EXHAUSTED_MAX_COOLDOWN_MS = 3_600_000; // 60 min máx. (evita bloqueio permanente)
const MODEL_UNAVAILABLE_COOLDOWN_MS = 1_800_000;
const PRIMARY_RECOVERY_MIN_GAP_MS = 5_000;
const MAX_SCOPED_STATES = 64;
const SCOPED_STATE_IDLE_TTL_MS = 2 * 60 * 60 * 1000;

interface ModelCooldownEntry {
  untilMs: number;
  category: GeminiErrorCategory;
  consecutiveFailures: number;
}

interface ScopedRuntimeState {
  stickyWorkingModel: string | null;
  cooldowns: Map<string, ModelCooldownEntry>;
  primaryRecoveryProbeInFlight: boolean;
  lastPrimaryRecoveryAttemptAtMs: number;
  activeRequests: number;
  lastUsedAtMs: number;
}

const scopedStates = new Map<string, ScopedRuntimeState>();

function computeCredentialFingerprint(apiKey: string): string {
  if (!apiKey) return 'default';
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

export function buildServiceScopeKey(
  serviceMode: GeminiServiceMode,
  apiKey: string
): string {
  return `${serviceMode}:${computeCredentialFingerprint(apiKey)}`;
}

function resolveDefaultInspectionScopeKey(): string {
  const key = resolveActiveGeminiApiKey();
  const mode = resolveGeminiServiceMode(key);
  return buildServiceScopeKey(mode, key);
}

function hasAnyActiveCooldown(state: ScopedRuntimeState, nowMs: number): boolean {
  for (const entry of state.cooldowns.values()) {
    if (entry.untilMs > nowMs) return true;
  }
  return false;
}

function pruneScopedStates(nowMs: number, protectedScopeKey?: string): void {
  for (const [key, st] of scopedStates.entries()) {
    if (key === protectedScopeKey) continue;
    if (st.activeRequests > 0 || st.primaryRecoveryProbeInFlight) continue;
    if (nowMs - st.lastUsedAtMs > SCOPED_STATE_IDLE_TTL_MS && !hasAnyActiveCooldown(st, nowMs)) {
      scopedStates.delete(key);
    }
  }
  if (scopedStates.size <= MAX_SCOPED_STATES) return;

  const evictable: Array<[string, ScopedRuntimeState, boolean]> = [];
  for (const [key, st] of scopedStates.entries()) {
    if (key === protectedScopeKey) continue;
    if (st.activeRequests > 0 || st.primaryRecoveryProbeInFlight) continue;
    evictable.push([key, st, hasAnyActiveCooldown(st, nowMs)]);
  }
  // Evictar primeiro escopos sem cooldown ativo, depois os mais antigos.
  evictable.sort((a, b) => {
    if (a[2] !== b[2]) return a[2] ? 1 : -1;
    return a[1].lastUsedAtMs - b[1].lastUsedAtMs;
  });

  for (const [key] of evictable) {
    if (scopedStates.size <= MAX_SCOPED_STATES) break;
    scopedStates.delete(key);
  }
}

function getOrCreateScopedState(scopeKey: string, nowMs = Date.now()): ScopedRuntimeState {
  let st = scopedStates.get(scopeKey);
  if (!st) {
    st = {
      stickyWorkingModel: null,
      cooldowns: new Map(),
      primaryRecoveryProbeInFlight: false,
      lastPrimaryRecoveryAttemptAtMs: 0,
      activeRequests: 0,
      lastUsedAtMs: nowMs,
    };
    scopedStates.set(scopeKey, st);
    pruneScopedStates(nowMs, scopeKey);
  } else {
    st.lastUsedAtMs = nowMs;
  }
  return st;
}

export function isModelInActiveCooldown(
  modelName: string,
  nowMs = Date.now(),
  scopeKey?: string
): boolean {
  const effectiveScope = scopeKey ?? resolveDefaultInspectionScopeKey();
  const entry = scopedStates.get(effectiveScope)?.cooldowns.get(modelName);
  return Boolean(entry && entry.untilMs > nowMs);
}

function applyModelCooldown(
  state: ScopedRuntimeState,
  modelName: string,
  classified: ClassifiedGeminiError,
  nowMs: number
): number {
  if (!classified.shouldApplyModelCooldown) return 0;

  const prev = state.cooldowns.get(modelName);
  const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
  let durationMs = 0;

  if (
    classified.category === 'model_not_found' ||
    (classified.category === 'access_denied' && classified.isModelSpecificAccessDenied)
  ) {
    durationMs = MODEL_UNAVAILABLE_COOLDOWN_MS;
  } else if (classified.category === 'quota_exhausted') {
    const mult = Math.min(4, 2 ** Math.min(2, consecutiveFailures - 1));
    const backoff = Math.min(
      QUOTA_EXHAUSTED_MAX_COOLDOWN_MS,
      QUOTA_EXHAUSTED_BASE_COOLDOWN_MS * mult
    );
    durationMs =
      classified.retryAfterMs && classified.retryAfterMs > 0
        ? Math.min(QUOTA_EXHAUSTED_MAX_COOLDOWN_MS, Math.max(60_000, classified.retryAfterMs))
        : backoff;
  } else if (
    classified.category === 'rate_limit' ||
    classified.category === 'transient_server' ||
    classified.category === 'timeout'
  ) {
    if (classified.retryAfterMs && classified.retryAfterMs > 0) {
      durationMs = Math.min(MODEL_UNAVAILABLE_COOLDOWN_MS, classified.retryAfterMs);
    } else {
      const mult = Math.min(4, 2 ** Math.min(2, consecutiveFailures - 1));
      durationMs = Math.min(TRANSIENT_MAX_COOLDOWN_MS, TRANSIENT_BASE_COOLDOWN_MS * mult);
    }
  }

  if (durationMs > 0) {
    state.cooldowns.set(modelName, {
      untilMs: nowMs + durationMs,
      category: classified.category,
      consecutiveFailures,
    });
    if (state.stickyWorkingModel === modelName) state.stickyWorkingModel = null;
  }
  return durationMs;
}

function markModelSuccess(
  state: ScopedRuntimeState,
  chain: readonly string[],
  modelName: string,
  nowMs: number
): void {
  state.cooldowns.delete(modelName);
  const priorityOf = (m: string) => {
    const idx = chain.indexOf(m);
    return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
  };
  const stickyEntry = state.stickyWorkingModel
    ? state.cooldowns.get(state.stickyWorkingModel)
    : undefined;
  const stickyInCooldown = Boolean(stickyEntry && stickyEntry.untilMs > nowMs);

  if (
    !state.stickyWorkingModel ||
    stickyInCooldown ||
    priorityOf(modelName) <= priorityOf(state.stickyWorkingModel)
  ) {
    state.stickyWorkingModel = modelName;
  }
}

export function resetAiEngineStateForTest(): void {
  scopedStates.clear();
  recentTelemetryEvents.length = 0;
  cachedGenClient = null;
  cachedVertexGenClient = null;
  cachedServerApiKey = undefined;
}

export function getScopedStateCountForTest(): number {
  return scopedStates.size;
}

export function getAiEngineStateForTest(scopeKey?: string): {
  scopeKey: string;
  stickyWorkingModel: string | null;
  cooldowns: Record<string, number>;
  cooldownCategories: Record<string, GeminiErrorCategory>;
  primaryRecoveryProbeInFlight: boolean;
} {
  const effectiveScope = scopeKey ?? resolveDefaultInspectionScopeKey();
  const st = scopedStates.get(effectiveScope);
  const cooldowns: Record<string, number> = {};
  const cooldownCategories: Record<string, GeminiErrorCategory> = {};
  if (st) {
    for (const [k, v] of st.cooldowns.entries()) {
      cooldowns[k] = v.untilMs;
      cooldownCategories[k] = v.category;
    }
  }
  return {
    scopeKey: effectiveScope,
    stickyWorkingModel: st?.stickyWorkingModel ?? null,
    cooldowns,
    cooldownCategories,
    primaryRecoveryProbeInFlight: st?.primaryRecoveryProbeInFlight ?? false,
  };
}

interface ModelSelectionPlan {
  models: string[];
  acquiredPrimaryRecoveryProbe: boolean;
  allInCooldown: boolean;
  dominantCooldownCategory?: GeminiErrorCategory;
  soonestCooldownRemainingMs?: number;
}

function buildModelSelectionPlan(
  state: ScopedRuntimeState,
  chain: readonly string[],
  nowMs: number
): ModelSelectionPlan {
  const primaryModel = chain[0];
  const available = chain.filter((m) => {
    const entry = state.cooldowns.get(m);
    return !(entry && entry.untilMs > nowMs);
  });

  if (available.length === 0) {
    let soonestRemainingMs = Infinity;
    let dominantCategory: GeminiErrorCategory = 'transient_server';
    let hasQuotaExhausted = false;
    let hasRateLimit = false;
    let allNotFound = true;

    for (const m of chain) {
      const entry = state.cooldowns.get(m);
      if (entry) {
        const rem = Math.max(0, entry.untilMs - nowMs);
        if (rem < soonestRemainingMs) {
          soonestRemainingMs = rem;
          dominantCategory = entry.category;
        }
        if (entry.category === 'quota_exhausted') hasQuotaExhausted = true;
        if (entry.category === 'rate_limit') hasRateLimit = true;
        if (entry.category !== 'model_not_found') allNotFound = false;
      } else {
        allNotFound = false;
      }
    }
    if (allNotFound) dominantCategory = 'model_not_found';
    else if (hasQuotaExhausted) dominantCategory = 'quota_exhausted';
    else if (hasRateLimit) dominantCategory = 'rate_limit';

    return {
      models: [],
      acquiredPrimaryRecoveryProbe: false,
      allInCooldown: true,
      dominantCooldownCategory: dominantCategory,
      soonestCooldownRemainingMs: Number.isFinite(soonestRemainingMs) ? soonestRemainingMs : 0,
    };
  }

  if (state.stickyWorkingModel && !available.includes(state.stickyWorkingModel)) {
    state.stickyWorkingModel = null;
  }

  if (!state.stickyWorkingModel || state.stickyWorkingModel === primaryModel) {
    return {
      models: [...available],
      acquiredPrimaryRecoveryProbe: false,
      allInCooldown: false,
    };
  }

  const primaryIsAvailable = available.includes(primaryModel);
  if (
    primaryIsAvailable &&
    !state.primaryRecoveryProbeInFlight &&
    nowMs - state.lastPrimaryRecoveryAttemptAtMs >= PRIMARY_RECOVERY_MIN_GAP_MS
  ) {
    state.primaryRecoveryProbeInFlight = true;
    state.lastPrimaryRecoveryAttemptAtMs = nowMs;
    return {
      models: [
        primaryModel,
        state.stickyWorkingModel,
        ...available.filter((m) => m !== primaryModel && m !== state.stickyWorkingModel),
      ],
      acquiredPrimaryRecoveryProbe: true,
      allInCooldown: false,
    };
  }

  const others = available.filter(
    (m) =>
      m !== state.stickyWorkingModel &&
      !(state.primaryRecoveryProbeInFlight && m === primaryModel)
  );
  return {
    models: [state.stickyWorkingModel, ...others],
    acquiredPrimaryRecoveryProbe: false,
    allInCooldown: false,
  };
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

interface RestEndpointCandidate {
  modelName: string;
  apiVersion: 'v1' | 'v1beta1' | 'v1beta';
  url: string;
}

function buildRestEndpointsForService(
  serviceMode: GeminiServiceMode,
  models: readonly string[],
  skipVertexV1Beta1Models?: ReadonlySet<string>
): RestEndpointCandidate[] {
  if (serviceMode === 'vertex_express') {
    const endpoints: RestEndpointCandidate[] = [];
    for (const modelName of models) {
      endpoints.push({
        modelName,
        apiVersion: 'v1',
        url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${modelName}:generateContent`,
      });
      if (!skipVertexV1Beta1Models?.has(modelName)) {
        endpoints.push({
          modelName,
          apiVersion: 'v1beta1',
          url: `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${modelName}:generateContent`,
        });
      }
    }
    return endpoints;
  }
  return models.map((modelName) => ({
    modelName,
    apiVersion: 'v1beta',
    url: `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
  }));
}

function isRestTransportRecoverable(classified: ClassifiedGeminiError): boolean {
  if (classified.fatalStopAll) return false;
  if (classified.category === 'unknown' && typeof classified.httpStatus !== 'number') return true;
  if (
    classified.category === 'transient_server' &&
    (classified.httpStatus === 500 || classified.httpStatus === 502 || classified.httpStatus === 503)
  ) {
    return true;
  }
  if (classified.category === 'model_not_found') return true;
  if (classified.category === 'network' && !classified.isOfflineNetworkFailure) return true;
  return false;
}

function inspectSdkResponseEmpty(result: unknown): { isEmpty: boolean; finishReason: string } {
  if (!result || typeof result !== 'object') {
    return { isEmpty: true, finishReason: 'EMPTY_RESPONSE' };
  }
  const obj = result as {
    text?: unknown;
    functionCalls?: unknown;
    candidates?: Array<{
      finishReason?: unknown;
      content?: { parts?: Array<{ text?: unknown; functionCall?: { name?: unknown } }> };
    }>;
  };
  if (typeof obj.text === 'string' && obj.text.trim().length > 0) {
    return { isEmpty: false, finishReason: '' };
  }
  if (Array.isArray(obj.functionCalls) && obj.functionCalls.length > 0) {
    return { isEmpty: false, finishReason: '' };
  }
  const firstCandidate = Array.isArray(obj.candidates) ? obj.candidates[0] : undefined;
  const parts = firstCandidate?.content?.parts;
  if (Array.isArray(parts)) {
    for (const p of parts) {
      if (typeof p?.text === 'string' && p.text.trim().length > 0) {
        return { isEmpty: false, finishReason: '' };
      }
      if (p?.functionCall?.name) {
        return { isEmpty: false, finishReason: '' };
      }
    }
  }
  const finishReason =
    typeof firstCandidate?.finishReason === 'string' && firstCandidate.finishReason.trim()
      ? firstCandidate.finishReason.trim()
      : 'EMPTY_CANDIDATE';
  return { isEmpty: true, finishReason };
}

function callGeminiModelWithTimeout<T>(
  factory: (abortSignal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  modelName: string,
  callerAbortSignal?: AbortSignal
): Promise<T> {
  if (callerAbortSignal?.aborted) {
    return Promise.reject(
      new GeminiEngineError(`GEMINI_CANCELLED_BY_USER_${modelName}`, 'cancelled', undefined, undefined, modelName)
    );
  }
  const safeTimeoutMs = Math.max(1, Math.floor(timeoutMs));
  const attemptCtrl = new AbortController();

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let cancelledByCaller = false;
    const timeoutErr = new GeminiEngineError(
      `GEMINI_TIMEOUT_${modelName}_${safeTimeoutMs}ms`,
      'timeout',
      504,
      undefined,
      modelName
    );
    const cancelErr = new GeminiEngineError(
      `GEMINI_CANCELLED_BY_USER_${modelName}`,
      'cancelled',
      undefined,
      undefined,
      modelName
    );

    const cleanup = () => {
      clearTimeout(timer);
      if (callerAbortSignal) {
        try {
          callerAbortSignal.removeEventListener('abort', onCallerAbort);
        } catch {
          // ignore
        }
      }
    };

    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cancelledByCaller = true;
      cleanup();
      try {
        attemptCtrl.abort(cancelErr);
      } catch {
        // ignore
      }
      reject(cancelErr);
    };
    if (callerAbortSignal) {
      callerAbortSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOut = true;
      cleanup();
      try {
        attemptCtrl.abort(timeoutErr);
      } catch {
        // ignore
      }
      reject(timeoutErr);
    }, safeTimeoutMs);

    let promise: Promise<T>;
    try {
      promise = factory(attemptCtrl.signal);
    } catch (syncErr) {
      cleanup();
      settled = true;
      reject(syncErr);
      return;
    }

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (cancelledByCaller || callerAbortSignal?.aborted) reject(cancelErr);
        else if (timedOut || attemptCtrl.signal.aborted) reject(timeoutErr);
        else reject(err);
      }
    );
  });
}

function normalizeGeminiContents(rawContents: unknown): unknown {
  if (typeof rawContents === 'string') {
    return [{ role: 'user', parts: [{ text: rawContents }] }];
  }
  if (Array.isArray(rawContents)) {
    return rawContents.map((item) =>
      item && typeof item === 'object' && !('role' in item)
        ? { role: 'user', ...(item as Record<string, unknown>) }
        : item
    );
  }
  if (rawContents && typeof rawContents === 'object') {
    const obj = rawContents as { role?: string; parts?: unknown[] };
    if (Array.isArray(obj.parts)) return [{ role: obj.role || 'user', parts: obj.parts }];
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
  serviceOverride?: GeminiServiceMode;
  abortSignal?: AbortSignal;
  nowFn?: () => number;
  telemetryLogger?: (event: GeminiEngineTelemetryEvent) => void;
}

function isRealGoogleGenAiClient(ai: unknown): ai is GoogleGenAI {
  if (!ai || typeof ai !== 'object') return false;
  if (ai instanceof GoogleGenAI) return true;
  const obj = ai as Record<string, unknown>;
  return (
    typeof obj.apiKey === 'string' &&
    typeof obj.vertexai === 'boolean' &&
    typeof obj.apiClient === 'object' &&
    obj.apiClient !== null
  );
}

export async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: GenerateWithModelFallbackParams
) {
  const nowFn = params.nowFn || Date.now;
  const operationStartMs = nowFn();

  const isRealSdkClient = isRealGoogleGenAiClient(ai);
  const boundAuth = ai && typeof ai === 'object' ? clientAuthContexts.get(ai) : undefined;
  const sdkInstanceKey =
    isRealSdkClient &&
    typeof (ai as unknown as { apiKey?: unknown }).apiKey === 'string'
      ? String((ai as unknown as { apiKey?: string }).apiKey).trim()
      : '';
  const hasExplicitRestOverride =
    typeof params.restApiKeyOverride === 'string' && params.restApiKeyOverride.trim().length > 0;

  const activeKey = hasExplicitRestOverride
    ? params.restApiKeyOverride!.trim()
    : boundAuth?.apiKey || sdkInstanceKey || resolveActiveGeminiApiKey();

  const isClientOverrideIdentity = hasExplicitRestOverride || Boolean(boundAuth?.isOverrideKey);
  const serviceMode = resolveGeminiServiceMode(activeKey, {
    serviceOverride: params.serviceOverride,
    client: hasExplicitRestOverride ? undefined : ai,
    ignoreServerEnv:
      isClientOverrideIdentity && inferCredentialServiceHint(activeKey) !== null,
  });

  // Bloqueio absoluto contra encaminhamento cruzado de credenciais entre Vertex e Developer API.
  assertCredentialServiceCompatibility(activeKey, serviceMode);

  const modelChain = getModelChainForService(serviceMode);
  const scopeKey = buildServiceScopeKey(serviceMode, activeKey);
  const runtimeState = getOrCreateScopedState(scopeKey, operationStartMs);
  runtimeState.activeRequests++;

  let acquiredPrimaryRecoveryProbe = false;
  try {
    if (params.abortSignal?.aborted) {
      recordTelemetry(
        {
          timestampIso: new Date(operationStartMs).toISOString(),
          service: serviceMode,
          phase: 'aborted',
          model: modelChain[0],
          transport: 'sdk',
          latencyMs: 0,
          errorCategory: 'cancelled',
          fallbackReason: 'caller_aborted',
        },
        params.telemetryLogger
      );
      throw new GeminiEngineError(
        'GEMINI_CANCELLED_BY_USER_BEFORE_START',
        'cancelled',
        undefined,
        undefined,
        modelChain[0],
        serviceMode
      );
    }

    let lastErr: unknown = new GeminiEngineError(
      'Servidores Gemini temporariamente indisponíveis.',
      'transient_server',
      503,
      undefined,
      undefined,
      serviceMode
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
      typeof params.minAttemptBudgetMs === 'number' && params.minAttemptBudgetMs > 0
        ? params.minAttemptBudgetMs
        : MIN_USEFUL_ATTEMPT_BUDGET_MS;

    const getRemainingBudgetMs = () => deadlineMs - nowFn();

    // Reconciliação bidirecional do cliente SDK preservando SEMPRE a credencial autorizada (activeKey).
    // Nunca substitui uma chave override pela chave do ambiente nem reconstrói mocks unitários.
    const wantVertex = serviceMode === 'vertex_express';
    const sdkClient: GoogleGenAI =
      isRealSdkClient &&
      activeKey &&
      (Boolean(ai.vertexai) !== wantVertex || (sdkInstanceKey !== '' && sdkInstanceKey !== activeKey))
        ? createBoundSdkClient(activeKey, serviceMode, isClientOverrideIdentity)
        : ai;

    const selectionPlan = buildModelSelectionPlan(runtimeState, modelChain, operationStartMs);
    acquiredPrimaryRecoveryProbe = selectionPlan.acquiredPrimaryRecoveryProbe;

    if (selectionPlan.allInCooldown || selectionPlan.models.length === 0) {
      const dominantCategory = selectionPlan.dominantCooldownCategory ?? 'quota_exhausted';
      const soonestMs = selectionPlan.soonestCooldownRemainingMs ?? 0;
      const statusForCat =
        dominantCategory === 'quota_exhausted' || dominantCategory === 'rate_limit'
          ? 429
          : dominantCategory === 'model_not_found'
          ? 404
          : 503;

      recordTelemetry(
        {
          timestampIso: new Date(nowFn()).toISOString(),
          service: serviceMode,
          phase: 'aborted',
          model: modelChain[0],
          transport: 'sdk',
          latencyMs: nowFn() - operationStartMs,
          errorCategory: dominantCategory,
          httpStatus: statusForCat,
          fallbackReason: 'all_models_in_cooldown',
          cooldownRemainingMs: soonestMs,
        },
        params.telemetryLogger
      );
      throw new GeminiEngineError(
        `Todos os modelos disponíveis (${serviceMode}) estão em cooldown ativo (${dominantCategory}).`,
        dominantCategory,
        statusForCat,
        soonestMs,
        modelChain[0],
        serviceMode
      );
    }

    const isSingleModelPlan = selectionPlan.models.length === 1;
    const primaryTimeoutCapMs =
      typeof params.primaryAttemptTimeoutMs === 'number' && params.primaryAttemptTimeoutMs > 0
        ? params.primaryAttemptTimeoutMs
        : isVisionRequest
        ? isSingleModelPlan
          ? SINGLE_MODEL_VISION_TIMEOUT_MS
          : VISION_MODEL_TIMEOUT_MS
        : isSingleModelPlan
        ? SINGLE_MODEL_PRIMARY_TEXT_TIMEOUT_MS
        : PRIMARY_TEXT_MODEL_TIMEOUT_MS;
    const fallbackTimeoutCapMs =
      typeof params.fallbackAttemptTimeoutMs === 'number' && params.fallbackAttemptTimeoutMs > 0
        ? params.fallbackAttemptTimeoutMs
        : isVisionRequest
        ? VISION_MODEL_TIMEOUT_MS
        : FALLBACK_TEXT_MODEL_TIMEOUT_MS;
    const restTimeoutCapMs =
      typeof params.restAttemptTimeoutMs === 'number' && params.restAttemptTimeoutMs > 0
        ? params.restAttemptTimeoutMs
        : REST_FALLBACK_TIMEOUT_MS;

    const modelsTriedInSdk = new Set<string>();
    const restRecoverableModels = new Set<string>();
    const skipVertexV1Beta1Models = new Set<string>();
    const pendingModelCooldowns = new Map<
      string,
      { classified: ClassifiedGeminiError; failNow: number }
    >();
    let fatalStopDetected = false;

    const flushPendingCooldowns = (exceptModel?: string) => {
      for (const [m, info] of pendingModelCooldowns.entries()) {
        if (m === exceptModel) continue;
        applyModelCooldown(runtimeState, m, info.classified, info.failNow);
        pendingModelCooldowns.delete(m);
      }
    };

    const invokeSdk = (modelName: string, timeoutMs: number, includeThinking: boolean) =>
      callGeminiModelWithTimeout(
        (abortSignal) =>
          sdkClient.models.generateContent({
            model: modelName,
            contents: normalizedContents as never,
            config: {
              systemInstruction: params.systemInstruction,
              abortSignal,
              ...(includeThinking && supportsThinkingConfig(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              ...(params.tools && params.tools.length > 0 ? { tools: params.tools as never } : {}),
            },
          }),
        timeoutMs,
        modelName,
        params.abortSignal
      );

    if (selectionPlan.acquiredPrimaryRecoveryProbe) {
      recordTelemetry(
        {
          timestampIso: new Date(nowFn()).toISOString(),
          service: serviceMode,
          phase: 'recovery_probe',
          model: modelChain[0],
          transport: 'sdk',
          latencyMs: 0,
          fallbackReason: 'primary_cooldown_expired',
        },
        params.telemetryLogger
      );
    }

    // 1ª Camada: SDK oficial @google/genai (Vertex AI Express ou Gemini Developer API — nunca cruzados)
    for (let idx = 0; idx < selectionPlan.models.length; idx++) {
      if (params.abortSignal?.aborted) {
        flushPendingCooldowns();
        throw new GeminiEngineError(
          'GEMINI_CANCELLED_BY_USER_LOOP',
          'cancelled',
          undefined,
          undefined,
          undefined,
          serviceMode
        );
      }

      const modelName = selectionPlan.models[idx];
      if (isModelInActiveCooldown(modelName, nowFn(), scopeKey)) {
        modelsTriedInSdk.add(modelName);
        continue;
      }

      const remainingMs = getRemainingBudgetMs();
      if (remainingMs < minAttemptBudgetMs) {
        if (!primaryGeminiErr) {
          primaryGeminiErr = new GeminiEngineError(
            `GEMINI_TIMEOUT_GLOBAL_BUDGET_${totalBudgetMs}ms`,
            'timeout',
            504,
            undefined,
            modelName,
            serviceMode
          );
        }
        break;
      }

      // Reserva adaptativa: garante orçamento útil ao fallback em cadeias multi-modelo
      const hasNextSdkModel = idx < selectionPlan.models.length - 1;
      const adaptivePrimaryCap =
        idx === 0 &&
        hasNextSdkModel &&
        typeof params.primaryAttemptTimeoutMs !== 'number' &&
        totalBudgetMs > fallbackTimeoutCapMs + minAttemptBudgetMs
          ? Math.min(primaryTimeoutCapMs, totalBudgetMs - fallbackTimeoutCapMs)
          : primaryTimeoutCapMs;

      const attemptTimeoutMs = Math.min(
        idx === 0 ? adaptivePrimaryCap : fallbackTimeoutCapMs,
        remainingMs
      );
      const attemptStartMs = nowFn();

      try {
        const result = await invokeSdk(modelName, attemptTimeoutMs, true);
        const emptyCheck = inspectSdkResponseEmpty(result);
        if (emptyCheck.isEmpty) {
          throw new GeminiEngineError(
            `Resposta vazia do modelo ${modelName} (HTTP 200, finishReason=${emptyCheck.finishReason}).`,
            'empty_response',
            200,
            undefined,
            modelName,
            serviceMode
          );
        }

        const okNow = nowFn();
        flushPendingCooldowns(modelName);
        pendingModelCooldowns.delete(modelName);
        markModelSuccess(runtimeState, modelChain, modelName, okNow);
        recordTelemetry(
          {
            timestampIso: new Date(okNow).toISOString(),
            service: serviceMode,
            phase: 'attempt_success',
            model: modelName,
            transport: 'sdk',
            latencyMs: okNow - attemptStartMs,
            ...(idx > 0 ? { fallbackReason: 'fallback_succeeded' } : {}),
            tokenUsage: extractTokenUsage(result),
          },
          params.telemetryLogger
        );
        return result;
      } catch (err) {
        const failNow = nowFn();
        const classified = classifyGeminiError(err, {
          wasCallerCancelled: Boolean(params.abortSignal?.aborted),
          nowMs: failNow,
        });
        primaryGeminiErr = err;
        lastErr = err;
        modelsTriedInSdk.add(modelName);

        if (classified.category === 'cancelled') {
          fatalStopDetected = true;
          flushPendingCooldowns();
          recordTelemetry(
            {
              timestampIso: new Date(failNow).toISOString(),
              service: serviceMode,
              phase: 'aborted',
              model: modelName,
              transport: 'sdk',
              latencyMs: failNow - attemptStartMs,
              errorCategory: 'cancelled',
              fallbackReason: 'caller_aborted',
            },
            params.telemetryLogger
          );
          throw err instanceof GeminiEngineError
            ? err
            : new GeminiEngineError(
                'GEMINI_CANCELLED_BY_USER',
                'cancelled',
                undefined,
                undefined,
                modelName,
                serviceMode
              );
        }

        // Caso especial 400 exclusivamente por incompatibilidade de thinkingConfig: tenta 1x sem thinking no mesmo modelo
        if (
          classified.category === 'bad_request' &&
          classified.isThinkingConfigRejection &&
          supportsThinkingConfig(modelName) &&
          !params.abortSignal?.aborted &&
          getRemainingBudgetMs() >= minAttemptBudgetMs
        ) {
          const retryStartMs = nowFn();
          try {
            const retryResult = await invokeSdk(
              modelName,
              Math.min(fallbackTimeoutCapMs, getRemainingBudgetMs()),
              false
            );
            const retryEmpty = inspectSdkResponseEmpty(retryResult);
            if (retryEmpty.isEmpty) {
              throw new GeminiEngineError(
                `Resposta vazia do modelo ${modelName} sem thinkingConfig (HTTP 200, finishReason=${retryEmpty.finishReason}).`,
                'empty_response',
                200,
                undefined,
                modelName,
                serviceMode
              );
            }
            const retryOkNow = nowFn();
            flushPendingCooldowns(modelName);
            pendingModelCooldowns.delete(modelName);
            markModelSuccess(runtimeState, modelChain, modelName, retryOkNow);
            recordTelemetry(
              {
                timestampIso: new Date(retryOkNow).toISOString(),
                service: serviceMode,
                phase: 'attempt_success',
                model: modelName,
                transport: 'sdk',
                latencyMs: retryOkNow - retryStartMs,
                fallbackReason: 'retried_without_thinking_config',
                tokenUsage: extractTokenUsage(retryResult),
              },
              params.telemetryLogger
            );
            return retryResult;
          } catch (retryErr) {
            const retryFailNow = nowFn();
            const retryClassified = classifyGeminiError(retryErr, {
              wasCallerCancelled: Boolean(params.abortSignal?.aborted),
              nowMs: retryFailNow,
            });
            primaryGeminiErr = retryErr;
            lastErr = retryErr;
            const retryCd = applyModelCooldown(runtimeState, modelName, retryClassified, retryFailNow);
            recordTelemetry(
              {
                timestampIso: new Date(retryFailNow).toISOString(),
                service: serviceMode,
                phase: 'attempt_failure',
                model: modelName,
                transport: 'sdk',
                latencyMs: retryFailNow - retryStartMs,
                errorCategory: retryClassified.category,
                httpStatus: retryClassified.httpStatus,
                fallbackReason: 'retry_without_thinking_failed',
                ...(retryCd > 0 ? { cooldownAppliedMs: retryCd } : {}),
              },
              params.telemetryLogger
            );
            if (retryClassified.fatalStopAll) {
              fatalStopDetected = true;
              break;
            }
            continue;
          }
        }

        const canRecoverViaRest =
          Boolean(activeKey) &&
          !isVisionRequest &&
          !params.abortSignal?.aborted &&
          isRestTransportRecoverable(classified);

        let cooldownMs = 0;
        if (canRecoverViaRest) {
          restRecoverableModels.add(modelName);
          if (serviceMode === 'vertex_express' && classified.category === 'model_not_found') {
            // O SDK Vertex Express usa v1beta1 por defeito; se devolveu 404, evitar repetir v1beta1 na camada REST
            skipVertexV1Beta1Models.add(modelName);
          }
          if (classified.shouldApplyModelCooldown) {
            pendingModelCooldowns.set(modelName, { classified, failNow });
          }
        } else {
          cooldownMs = applyModelCooldown(runtimeState, modelName, classified, failNow);
        }

        recordTelemetry(
          {
            timestampIso: new Date(failNow).toISOString(),
            service: serviceMode,
            phase: 'attempt_failure',
            model: modelName,
            transport: 'sdk',
            latencyMs: failNow - attemptStartMs,
            errorCategory: classified.category,
            httpStatus: classified.httpStatus,
            fallbackReason: classified.fatalStopAll
              ? `fatal_${classified.category}`
              : `fallback_after_${classified.category}`,
            ...(cooldownMs > 0 ? { cooldownAppliedMs: cooldownMs } : {}),
          },
          params.telemetryLogger
        );

        if (classified.fatalStopAll || !classified.shouldFallbackToNextModel) {
          fatalStopDetected = true;
          break;
        }
      }
    }

    // 2ª Camada: Fallback REST estritamente para o MESMO serviço e MESMA credencial
    // (Vertex AI Express -> aiplatform.googleapis.com | Developer API -> generativelanguage.googleapis.com)
    // Nunca cruza serviços, nunca corre em visão, nunca repete após 401/403 global/400/429/timeout/cancelamento.
    const fetchFn = params.restFetchFn || fetch;
    if (
      activeKey &&
      !isVisionRequest &&
      !fatalStopDetected &&
      !params.abortSignal?.aborted &&
      getRemainingBudgetMs() >= minAttemptBudgetMs
    ) {
      const restEligibleModels = modelChain.filter((modelName) => {
        if (isModelInActiveCooldown(modelName, nowFn(), scopeKey)) return false;
        if (modelsTriedInSdk.has(modelName) && !restRecoverableModels.has(modelName)) {
          return false;
        }
        return true;
      });
      const restEndpoints = buildRestEndpointsForService(
        serviceMode,
        restEligibleModels,
        skipVertexV1Beta1Models
      );

      for (let epIdx = 0; epIdx < restEndpoints.length; epIdx++) {
        const ep = restEndpoints[epIdx];
        if (params.abortSignal?.aborted) {
          flushPendingCooldowns();
          throw new GeminiEngineError(
            'GEMINI_CANCELLED_BY_USER_REST',
            'cancelled',
            undefined,
            undefined,
            ep.modelName,
            serviceMode
          );
        }
        if (isModelInActiveCooldown(ep.modelName, nowFn(), scopeKey)) continue;

        const remainingRestMs = getRemainingBudgetMs();
        if (remainingRestMs < minAttemptBudgetMs) break;

        const hasAlternateVersionPending = restEndpoints
          .slice(epIdx + 1)
          .some((next) => next.modelName === ep.modelName && next.apiVersion !== ep.apiVersion);

        const effectiveRestTimeoutMs = Math.min(restTimeoutCapMs, remainingRestMs);
        const restCtrl = new AbortController();
        const restStartMs = nowFn();
        let restTimedOut = false;

        const onCallerAbortRest = () => {
          try {
            restCtrl.abort(new GeminiEngineError('GEMINI_CANCELLED_BY_USER_REST', 'cancelled'));
          } catch {
            // ignore
          }
        };
        if (params.abortSignal) {
          params.abortSignal.addEventListener('abort', onCallerAbortRest, { once: true });
        }
        const restTimer = setTimeout(() => {
          restTimedOut = true;
          try {
            restCtrl.abort(
              new GeminiEngineError(
                `GEMINI_TIMEOUT_REST_${ep.modelName}_${effectiveRestTimeoutMs}ms`,
                'timeout',
                504,
                undefined,
                ep.modelName,
                serviceMode
              )
            );
          } catch {
            // ignore
          }
        }, effectiveRestTimeoutMs);

        const cleanupRest = () => {
          clearTimeout(restTimer);
          if (params.abortSignal) {
            try {
              params.abortSignal.removeEventListener('abort', onCallerAbortRest);
            } catch {
              // ignore
            }
          }
        };

        try {
          const restBody: Record<string, unknown> = {
            contents: normalizedContents,
            systemInstruction: { parts: [{ text: params.systemInstruction }] },
          };
          if (supportsThinkingConfig(ep.modelName)) {
            restBody.generationConfig = {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            };
          }
          if (params.tools && params.tools.length > 0) restBody.tools = params.tools;

          const restRes = await fetchFn(ep.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': activeKey,
              'User-Agent': 'aistudio-build',
            },
            signal: restCtrl.signal,
            body: JSON.stringify(restBody),
          });
          cleanupRest();

          if (!restRes.ok) {
            const restFailNow = nowFn();
            let errBodySnippet = '';
            try {
              errBodySnippet = (await restRes.text()).slice(0, 400);
            } catch {
              // ignore
            }
            const restClassified = classifyGeminiError(`HTTP_${restRes.status} ${errBodySnippet}`, {
              httpStatus: restRes.status,
              retryAfterHeader: readHeaderValue(restRes.headers, 'retry-after'),
              nowMs: restFailNow,
            });
            const deferVersionCooldown =
              hasAlternateVersionPending &&
              !restClassified.fatalStopAll &&
              (restClassified.category === 'model_not_found' ||
                (restClassified.category === 'transient_server' &&
                  (restClassified.httpStatus === 500 ||
                    restClassified.httpStatus === 502 ||
                    restClassified.httpStatus === 503)));

            let restCd = 0;
            if (deferVersionCooldown) {
              if (restClassified.shouldApplyModelCooldown) {
                pendingModelCooldowns.set(ep.modelName, {
                  classified: restClassified,
                  failNow: restFailNow,
                });
              }
            } else {
              pendingModelCooldowns.delete(ep.modelName);
              restCd = applyModelCooldown(runtimeState, ep.modelName, restClassified, restFailNow);
            }

            recordTelemetry(
              {
                timestampIso: new Date(restFailNow).toISOString(),
                service: serviceMode,
                phase: 'rest_failure',
                model: ep.modelName,
                transport: 'rest',
                latencyMs: restFailNow - restStartMs,
                errorCategory: restClassified.category,
                httpStatus: restRes.status,
                fallbackReason: `rest_${ep.apiVersion}_http_${restRes.status}`,
                ...(restCd > 0 ? { cooldownAppliedMs: restCd } : {}),
              },
              params.telemetryLogger
            );
            lastErr = new GeminiEngineError(
              `REST ${ep.apiVersion} HTTP ${restRes.status} (${restClassified.category})`,
              restClassified.category,
              restRes.status,
              restClassified.retryAfterMs,
              ep.modelName,
              serviceMode
            );
            if (restClassified.fatalStopAll) {
              primaryGeminiErr = lastErr;
              break;
            }
            if (!restClassified.shouldFallbackToNextModel) break;
            continue;
          }

          const restJson = await restRes.json();
          const firstCandidate = restJson?.candidates?.[0];
          const candidateParts = firstCandidate?.content?.parts || [];
          const textParts: string[] = [];
          const fnCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
          for (const p of candidateParts) {
            if (typeof p?.text === 'string' && p.text.trim().length > 0) textParts.push(p.text);
            if (p?.functionCall?.name) {
              fnCalls.push({
                id: `fc-rest-${nowFn()}-${fnCalls.length}`,
                name: String(p.functionCall.name),
                args:
                  p.functionCall.args && typeof p.functionCall.args === 'object'
                    ? p.functionCall.args
                    : {},
              });
            }
          }

          if (textParts.length > 0 || fnCalls.length > 0) {
            const restOkNow = nowFn();
            pendingModelCooldowns.delete(ep.modelName);
            flushPendingCooldowns(ep.modelName);
            markModelSuccess(runtimeState, modelChain, ep.modelName, restOkNow);
            const normalizedRestResult = {
              text: textParts.join('\n').trim(),
              functionCalls: fnCalls,
              candidates: restJson.candidates || [],
              ...(restJson.usageMetadata ? { usageMetadata: restJson.usageMetadata } : {}),
            };
            recordTelemetry(
              {
                timestampIso: new Date(restOkNow).toISOString(),
                service: serviceMode,
                phase: 'rest_success',
                model: ep.modelName,
                transport: 'rest',
                latencyMs: restOkNow - restStartMs,
                fallbackReason: `rest_${ep.apiVersion}_succeeded`,
                tokenUsage: extractTokenUsage(normalizedRestResult),
              },
              params.telemetryLogger
            );
            return normalizedRestResult as never;
          }

          // D5: HTTP 200 sem texto nem functionCalls não é sucesso; preserva diagnóstico técnico real.
          const emptyNow = nowFn();
          const finishReason =
            typeof firstCandidate?.finishReason === 'string' && firstCandidate.finishReason.trim()
              ? firstCandidate.finishReason.trim()
              : 'EMPTY_CANDIDATE';
          const emptyRestErr = new GeminiEngineError(
            `Resposta vazia via REST ${ep.apiVersion} para ${ep.modelName} (HTTP 200, finishReason=${finishReason}).`,
            'empty_response',
            200,
            undefined,
            ep.modelName,
            serviceMode
          );
          primaryGeminiErr = emptyRestErr;
          lastErr = emptyRestErr;
          pendingModelCooldowns.delete(ep.modelName);
          recordTelemetry(
            {
              timestampIso: new Date(emptyNow).toISOString(),
              service: serviceMode,
              phase: 'rest_failure',
              model: ep.modelName,
              transport: 'rest',
              latencyMs: emptyNow - restStartMs,
              errorCategory: 'empty_response',
              httpStatus: 200,
              fallbackReason: `rest_${ep.apiVersion}_empty_200_${finishReason}`,
              tokenUsage: extractTokenUsage(restJson),
            },
            params.telemetryLogger
          );
          continue;
        } catch (restErr) {
          cleanupRest();
          const restFailNow = nowFn();
          const classifiedRestErr = classifyGeminiError(restErr, {
            wasCallerCancelled: Boolean(params.abortSignal?.aborted),
            nowMs: restFailNow,
          });
          if (restTimedOut && classifiedRestErr.category !== 'cancelled') {
            classifiedRestErr.category = 'timeout';
            classifiedRestErr.shouldApplyModelCooldown = true;
          }
          let restCd = 0;
          if (
            hasAlternateVersionPending &&
            !classifiedRestErr.fatalStopAll &&
            classifiedRestErr.category === 'network' &&
            !classifiedRestErr.isOfflineNetworkFailure
          ) {
            pendingModelCooldowns.set(ep.modelName, {
              classified: classifiedRestErr,
              failNow: restFailNow,
            });
          } else {
            pendingModelCooldowns.delete(ep.modelName);
            restCd = applyModelCooldown(runtimeState, ep.modelName, classifiedRestErr, restFailNow);
          }
          recordTelemetry(
            {
              timestampIso: new Date(restFailNow).toISOString(),
              service: serviceMode,
              phase: classifiedRestErr.category === 'cancelled' ? 'aborted' : 'rest_failure',
              model: ep.modelName,
              transport: 'rest',
              latencyMs: restFailNow - restStartMs,
              errorCategory: classifiedRestErr.category,
              fallbackReason: `rest_${ep.apiVersion}_${classifiedRestErr.category}`,
              ...(restCd > 0 ? { cooldownAppliedMs: restCd } : {}),
            },
            params.telemetryLogger
          );
          if (classifiedRestErr.category === 'cancelled') {
            flushPendingCooldowns();
            throw new GeminiEngineError(
              'GEMINI_CANCELLED_BY_USER_REST',
              'cancelled',
              undefined,
              undefined,
              ep.modelName,
              serviceMode
            );
          }
          lastErr = restErr;
          if (classifiedRestErr.fatalStopAll) {
            primaryGeminiErr = restErr;
            break;
          }
        }
      }
    }

    flushPendingCooldowns();

    throw (
      primaryGeminiErr ||
      lastErr ||
      new GeminiEngineError(
        'Servidores Gemini temporariamente indisponíveis (503/Timeout)',
        'transient_server',
        503,
        undefined,
        undefined,
        serviceMode
      )
    );
  } finally {
    runtimeState.activeRequests = Math.max(0, runtimeState.activeRequests - 1);
    runtimeState.lastUsedAtMs = nowFn();
    if (acquiredPrimaryRecoveryProbe) {
      runtimeState.primaryRecoveryProbeInFlight = false;
    }
  }
}
