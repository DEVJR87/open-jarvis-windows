import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';

// ============================================================================
// CAMADA DE SEGURANÇA DO SERVIDOR J.A.R.V.I.S. (V1 + V4)
// - Deteção rigorosa de 3 ambientes: local_windows | local_unix | cloud_preview
// - Bind seguro: 127.0.0.1 em local_windows/local_unix; 0.0.0.0 em cloud_preview
// - Sessões individuais por cliente com TTL, rotação (janela de graça 15s) e revogação
// - Bootstrap local fora-de-banda de uso único (256 bits, TTL 90s) via JARVIS_BOOTSTRAP_SECRET
// - Escritas mutáveis exigem X-Jarvis-Token vinculado ao cookie HttpOnly da mesma sessão
// - SSE (/api/jarvis/ptt/events, somente-leitura) compatível via cookie HttpOnly da sessão
// - Restrição exata de Host/Origin por APP_URL (sem wildcards *.run.app / *.googleusercontent.com)
// ============================================================================

export type JarvisRuntimeEnv = 'local_windows' | 'local_unix' | 'cloud_preview';

export interface JarvisSessionRecord {
  sessionId: string;
  cookieSecret: string;
  apiToken: string;
  previousApiToken: string | null;
  previousTokenGraceUntil: number;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  revoked: boolean;
  environment: JarvisRuntimeEnv;
}

interface BootstrapChallengeRecord {
  token: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
}

const SESSION_COOKIE_NAME = 'jarvis_sid';
const LEGACY_SESSION_COOKIE_NAME = 'jarvis_session';
const CLOUD_BOOT_COOKIE_NAME = 'jarvis_boot';

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutos (deslizante)
const SESSION_ABSOLUTE_MAX_MS = 12 * 60 * 60 * 1000; // 12 horas máximo absoluto
const ROTATION_GRACE_MS = 15 * 1000; // 15s para pedidos concorrentes em voo da mesma sessão
const LOCAL_BOOTSTRAP_TTL_MS = 120 * 1000; // 120s (uso único; margem segura para arranque frio do Vite no Windows)
const LOCAL_LAUNCH_TICKET_TTL_MS = 30 * 1000; // 30s (ticket de lançamento separado, alcance limitado, uso único)
const CLOUD_BOOTSTRAP_TTL_MS = 60 * 1000; // 60 segundos
const MAX_ACTIVE_SESSIONS = 32;
const MAX_CLOUD_BOOT_CHALLENGES = 64;
const SERVER_BOOT_ID = crypto.randomBytes(8).toString('hex');

export function getServerBootId(): string {
  return SERVER_BOOT_ID;
}

interface AllowedAppInfo {
  origin: string;
  host: string;
  hostname: string;
  protocol: string;
}

function getAllowedAppInfo(
  env: NodeJS.ProcessEnv = process.env
): AllowedAppInfo | null {
  const raw = String(env.APP_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return {
      origin: parsed.origin.toLowerCase(),
      host: parsed.host.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
      protocol: parsed.protocol.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function detectRuntimeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): JarvisRuntimeEnv {
  const hasCloudRunSignals = Boolean(
    String(env.K_SERVICE || '').trim() ||
      String(env.K_REVISION || '').trim() ||
      String(env.CLOUD_RUN_JOB || '').trim()
  );
  const appInfo = getAllowedAppInfo(env);
  const hasCloudAppUrl = Boolean(
    appInfo &&
      appInfo.protocol === 'https:' &&
      appInfo.hostname.endsWith('.run.app')
  );

  if (hasCloudRunSignals || hasCloudAppUrl) {
    return 'cloud_preview';
  }
  return platform === 'win32' ? 'local_windows' : 'local_unix';
}

export function resolveBindHost(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const explicit = String(env.JARVIS_BIND_HOST || '').trim();
  if (explicit) return explicit;
  // Apenas Cloud Preview (Cloud Run / AI Studio) escuta em 0.0.0.0.
  // Windows local E Linux/macOS local escutam EXCLUSIVAMENTE em loopback 127.0.0.1!
  return detectRuntimeEnvironment(env, platform) === 'cloud_preview'
    ? '0.0.0.0'
    : '127.0.0.1';
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function splitCompositeCredential(
  raw: string
): { sessionId: string; secret: string } | null {
  const trimmed = String(raw || '').trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= trimmed.length - 1) return null;
  const sessionId = trimmed.slice(0, dotIdx);
  const secret = trimmed.slice(dotIdx + 1);
  if (!/^[a-f0-9]{32}$/i.test(sessionId) || !/^[a-f0-9]{64}$/i.test(secret)) {
    return null;
  }
  return { sessionId: sessionId.toLowerCase(), secret };
}

// ============================================================================
// GESTÃO DE BOOTSTRAP DE USO ÚNICO E SESSÕES INDIVIDUAIS EM MEMÓRIA
// ============================================================================

const activeSessions = new Map<string, JarvisSessionRecord>();
const cloudBootChallenges = new Map<string, BootstrapChallengeRecord>();

let localBootstrapRecord: BootstrapChallengeRecord | null = null;
let localLaunchTicketRecord: BootstrapChallengeRecord | null = null;

function initializeLocalBootstrapFromEnv(): void {
  const rawSecret = String(process.env.JARVIS_BOOTSTRAP_SECRET || '').trim();
  // Remove imediatamente do process.env para impedir herança por processos filhos (PowerShell/TTS/etc.)
  if ('JARVIS_BOOTSTRAP_SECRET' in process.env) {
    delete process.env.JARVIS_BOOTSTRAP_SECRET;
  }

  if (rawSecret.length >= 32 && /^[a-f0-9]+$/i.test(rawSecret)) {
    const now = Date.now();
    localBootstrapRecord = {
      token: rawSecret,
      createdAt: now,
      expiresAt: now + LOCAL_BOOTSTRAP_TTL_MS,
      used: false,
    };
  } else {
    localBootstrapRecord = null;
  }
}

// Inicializa uma única vez no arranque do processo servidor
initializeLocalBootstrapFromEnv();

/**
 * Ajusta o início da janela TTL apenas quando o servidor Express monta as rotas
 * (evita que arranques lentos de módulos/Vite consumam o TTL antes da porta abrir).
 * Nunca reativa um segredo já consumido.
 */
function armLocalBootstrapWindowIfPending(now = Date.now()): void {
  if (localBootstrapRecord && !localBootstrapRecord.used && localBootstrapRecord.token) {
    localBootstrapRecord.expiresAt = now + LOCAL_BOOTSTRAP_TTL_MS;
  }
}

/**
 * Helper seguro para testes unitários isolados (injeta um bootstrap efémero controlado em RAM).
 */
export function registerEphemeralBootstrapForTest(
  token: string,
  ttlMs = LOCAL_BOOTSTRAP_TTL_MS
): void {
  const now = Date.now();
  localBootstrapRecord = {
    token,
    createdAt: now,
    expiresAt: now + ttlMs,
    used: false,
  };
}

export function registerEphemeralLaunchTicketForTest(
  ticket: string,
  ttlMs = LOCAL_LAUNCH_TICKET_TTL_MS
): void {
  const now = Date.now();
  localLaunchTicketRecord = {
    token: ticket,
    createdAt: now,
    expiresAt: now + ttlMs,
    used: false,
  };
}

export function clearAllSecurityStateForTest(): void {
  activeSessions.clear();
  cloudBootChallenges.clear();
  localBootstrapRecord = null;
  localLaunchTicketRecord = null;
  rateBuckets.clear();
}

export function getActiveSessionCount(): number {
  pruneExpiredSecurityState();
  return activeSessions.size;
}

function pruneExpiredSecurityState(now = Date.now()): void {
  for (const [sid, session] of activeSessions.entries()) {
    if (
      session.revoked ||
      now >= session.expiresAt ||
      now >= session.absoluteExpiresAt
    ) {
      activeSessions.delete(sid);
    } else if (
      session.previousApiToken &&
      now > session.previousTokenGraceUntil
    ) {
      session.previousApiToken = null;
      session.previousTokenGraceUntil = 0;
    }
  }

  for (const [key, challenge] of cloudBootChallenges.entries()) {
    if (challenge.used || now >= challenge.expiresAt) {
      cloudBootChallenges.delete(key);
    }
  }

  if (
    localBootstrapRecord &&
    (localBootstrapRecord.used || now >= localBootstrapRecord.expiresAt)
  ) {
    localBootstrapRecord.token = '';
    localBootstrapRecord.used = true;
  }

  if (
    localLaunchTicketRecord &&
    (localLaunchTicketRecord.used || now >= localLaunchTicketRecord.expiresAt)
  ) {
    localLaunchTicketRecord.token = '';
    localLaunchTicketRecord.used = true;
  }
}

function createClientSession(
  runtimeEnv: JarvisRuntimeEnv,
  now = Date.now()
): JarvisSessionRecord {
  pruneExpiredSecurityState(now);

  // Evita crescimento ilimitado em memória removendo a sessão menos recente
  if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    let oldestSid: string | null = null;
    let oldestLastSeen = Infinity;
    for (const [sid, rec] of activeSessions.entries()) {
      if (rec.lastSeenAt < oldestLastSeen) {
        oldestLastSeen = rec.lastSeenAt;
        oldestSid = sid;
      }
    }
    if (oldestSid) {
      activeSessions.delete(oldestSid);
    }
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  const cookieSecret = crypto.randomBytes(32).toString('hex');
  const apiToken = crypto.randomBytes(32).toString('hex');

  const record: JarvisSessionRecord = {
    sessionId,
    cookieSecret,
    apiToken,
    previousApiToken: null,
    previousTokenGraceUntil: 0,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
    absoluteExpiresAt: now + SESSION_ABSOLUTE_MAX_MS,
    revoked: false,
    environment: runtimeEnv,
  };
  activeSessions.set(sessionId, record);
  return record;
}

function rotateClientSession(
  session: JarvisSessionRecord,
  now = Date.now()
): JarvisSessionRecord | null {
  if (
    session.revoked ||
    now >= session.expiresAt ||
    now >= session.absoluteExpiresAt
  ) {
    activeSessions.delete(session.sessionId);
    return null;
  }

  const nextApiToken = crypto.randomBytes(32).toString('hex');
  session.previousApiToken = session.apiToken;
  session.previousTokenGraceUntil = now + ROTATION_GRACE_MS;
  session.apiToken = nextApiToken;
  session.lastSeenAt = now;
  session.expiresAt = Math.min(now + SESSION_TTL_MS, session.absoluteExpiresAt);
  return session;
}

function revokeClientSession(sessionId: string): boolean {
  const rec = activeSessions.get(sessionId);
  if (!rec) return false;
  rec.revoked = true;
  rec.previousApiToken = null;
  rec.previousTokenGraceUntil = 0;
  activeSessions.delete(sessionId);
  return true;
}

function validateSessionFromCookie(
  rawCookieVal: string | undefined,
  now = Date.now()
): JarvisSessionRecord | null {
  const parsed = splitCompositeCredential(rawCookieVal || '');
  if (!parsed) return null;
  const session = activeSessions.get(parsed.sessionId);
  if (!session) return null;
  if (
    session.revoked ||
    now >= session.expiresAt ||
    now >= session.absoluteExpiresAt
  ) {
    activeSessions.delete(parsed.sessionId);
    return null;
  }
  if (!timingSafeEqualStr(parsed.secret, session.cookieSecret)) {
    return null;
  }
  return session;
}

function validateSessionFromHeaderToken(
  rawHeaderVal: string | undefined,
  now = Date.now()
): JarvisSessionRecord | null {
  const parsed = splitCompositeCredential(rawHeaderVal || '');
  if (!parsed) return null;
  const session = activeSessions.get(parsed.sessionId);
  if (!session) return null;
  if (
    session.revoked ||
    now >= session.expiresAt ||
    now >= session.absoluteExpiresAt
  ) {
    activeSessions.delete(parsed.sessionId);
    return null;
  }
  const matchesCurrent = timingSafeEqualStr(parsed.secret, session.apiToken);
  const matchesGrace =
    Boolean(session.previousApiToken) &&
    now <= session.previousTokenGraceUntil &&
    timingSafeEqualStr(parsed.secret, session.previousApiToken || '');

  if (!matchesCurrent && !matchesGrace) {
    return null;
  }
  return session;
}

type LocalBootstrapConsumeReason =
  | 'ok'
  | 'missing_server_secret'
  | 'expired_or_used'
  | 'mismatch';

function consumeLocalBootstrapTokenWithReason(
  candidate: string,
  now = Date.now()
): { ok: boolean; reason: LocalBootstrapConsumeReason } {
  const clean = String(candidate || '').trim();
  if (!localBootstrapRecord) {
    return { ok: false, reason: 'missing_server_secret' };
  }
  if (localBootstrapRecord.used || now >= localBootstrapRecord.expiresAt || !localBootstrapRecord.token) {
    localBootstrapRecord.token = '';
    localBootstrapRecord.used = true;
    return { ok: false, reason: 'expired_or_used' };
  }
  if (!clean) {
    return { ok: false, reason: 'mismatch' };
  }
  const ok = timingSafeEqualStr(clean, localBootstrapRecord.token);
  if (ok) {
    // Uso estritamente único: invalida e limpa da memória imediatamente
    localBootstrapRecord.used = true;
    localBootstrapRecord.token = '';
    return { ok: true, reason: 'ok' };
  }
  return { ok: false, reason: 'mismatch' };
}

function createLocalLaunchTicket(now = Date.now()): string {
  const ticket = crypto.randomBytes(32).toString('hex');
  localLaunchTicketRecord = {
    token: ticket,
    createdAt: now,
    expiresAt: now + LOCAL_LAUNCH_TICKET_TTL_MS,
    used: false,
  };
  return ticket;
}

function consumeLocalLaunchTicketWithReason(
  candidate: string,
  now = Date.now()
): { ok: boolean; reason: LocalBootstrapConsumeReason } {
  const clean = String(candidate || '').trim();
  if (!localLaunchTicketRecord) {
    return { ok: false, reason: 'missing_server_secret' };
  }
  if (
    localLaunchTicketRecord.used ||
    now >= localLaunchTicketRecord.expiresAt ||
    !localLaunchTicketRecord.token
  ) {
    localLaunchTicketRecord.token = '';
    localLaunchTicketRecord.used = true;
    return { ok: false, reason: 'expired_or_used' };
  }
  if (!clean || !/^[a-f0-9]{64}$/i.test(clean)) {
    return { ok: false, reason: 'mismatch' };
  }
  const ok = timingSafeEqualStr(clean, localLaunchTicketRecord.token);
  if (ok) {
    localLaunchTicketRecord.used = true;
    localLaunchTicketRecord.token = '';
    return { ok: true, reason: 'ok' };
  }
  return { ok: false, reason: 'mismatch' };
}

function isLoopbackRemoteAddress(req: Request): boolean {
  const remote = String(req.socket?.remoteAddress || req.ip || '')
    .trim()
    .toLowerCase();
  return (
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1'
  );
}

function createCloudBootstrapChallenge(now = Date.now()): string {
  pruneExpiredSecurityState(now);
  if (cloudBootChallenges.size >= MAX_CLOUD_BOOT_CHALLENGES) {
    const oldestKey = cloudBootChallenges.keys().next().value;
    if (oldestKey) cloudBootChallenges.delete(oldestKey);
  }
  const id = crypto.randomBytes(16).toString('hex');
  const secret = crypto.randomBytes(32).toString('hex');
  cloudBootChallenges.set(id, {
    token: secret,
    createdAt: now,
    expiresAt: now + CLOUD_BOOTSTRAP_TTL_MS,
    used: false,
  });
  return `${id}.${secret}`;
}

function consumeCloudBootstrapChallenge(
  rawCookieVal: string | undefined,
  now = Date.now()
): boolean {
  const parsed = splitCompositeCredential(rawCookieVal || '');
  if (!parsed) return false;
  const rec = cloudBootChallenges.get(parsed.sessionId);
  if (!rec) return false;
  if (rec.used || now >= rec.expiresAt) {
    cloudBootChallenges.delete(parsed.sessionId);
    return false;
  }
  const ok = timingSafeEqualStr(parsed.secret, rec.token);
  if (ok) {
    rec.used = true;
    rec.token = '';
    cloudBootChallenges.delete(parsed.sessionId);
  }
  return ok;
}

// ============================================================================
// VALIDAÇÃO DE HOST, ORIGIN E COOKIES CONTEXTUAIS POR AMBIENTE (V4)
// ============================================================================

export function isAllowedHostHeader(
  rawHost: string | undefined,
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!rawHost) return false;
  const host = rawHost.trim().toLowerCase();
  const localAllowed = new Set([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    'localhost',
    '127.0.0.1',
    '[::1]',
  ]);
  if (localAllowed.has(host)) return true;

  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  // Em Windows local E Linux/macOS local, bloqueia QUALQUER domínio externo (anti-DNS Rebinding)
  if (runtimeEnv !== 'cloud_preview') {
    return false;
  }

  // Em Cloud Preview, permite EXCLUSIVAMENTE o host exato validado em APP_URL (sem wildcards globais!)
  const appInfo = getAllowedAppInfo(env);
  if (appInfo) {
    if (host === appInfo.host || host === appInfo.hostname) {
      return true;
    }
    return false;
  }

  // Fallback estrito apenas se K_SERVICE estiver definido sem APP_URL: exige prefixo exato do próprio serviço
  const kService = String(env.K_SERVICE || '').trim().toLowerCase();
  if (kService && /^[a-z0-9-]+$/.test(kService)) {
    const escaped = kService.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ownServiceRegex = new RegExp(
      `^${escaped}(?:-[a-z0-9]+)?\\.[a-z0-9-]+\\.run\\.app(?::\\d+)?$`
    );
    return ownServiceRegex.test(host);
  }

  return false;
}

export function isSameOriginRequest(
  req: Request,
  port: number,
  options?: {
    requireOrigin?: boolean;
    requireSecFetchSameOrigin?: boolean;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }
): boolean {
  const env = options?.env || process.env;
  const platform = options?.platform || process.platform;
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!isAllowedHostHeader(host, port, env, platform)) return false;

  const secFetchSite = String(req.headers['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }
  if (options?.requireSecFetchSameOrigin && secFetchSite !== 'same-origin') {
    return false;
  }

  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  const origin = String(req.headers.origin || '').trim();
  if (!origin) {
    return !options?.requireOrigin;
  }

  try {
    const originUrl = new URL(origin);
    const originHost = originUrl.host.toLowerCase();
    const originNorm = originUrl.origin.toLowerCase();

    const isLocalOrigin =
      (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') &&
      (originUrl.hostname === 'localhost' ||
        originUrl.hostname === '127.0.0.1' ||
        originUrl.hostname === '[::1]') &&
      (originUrl.port === String(port) ||
        (!originUrl.port && (port === 80 || port === 443)));

    const isLocalHost =
      host === `localhost:${port}` ||
      host === `127.0.0.1:${port}` ||
      host === `[::1]:${port}` ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]';

    if (runtimeEnv !== 'cloud_preview') {
      // Ambientes locais (Windows / Linux / macOS): aceita exclusivamente mesma porta em loopback HTTP
      return originUrl.protocol === 'http:' && isLocalOrigin && isLocalHost;
    }

    // Cloud Preview: aceita origem exata de APP_URL (mesmo se o proxy reescreveu Host para loopback)
    const appInfo = getAllowedAppInfo(env);
    if (appInfo && originNorm === appInfo.origin) {
      const forwardedHost = String(req.headers['x-forwarded-host'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      // Se X-Forwarded-Host existir, exige que corresponda exatamente ao APP_URL (rejeita header forjado)
      if (
        forwardedHost &&
        forwardedHost !== appInfo.host &&
        forwardedHost !== appInfo.hostname
      ) {
        return false;
      }
      return true;
    }

    // Permite loopback local dentro do container (ex: testes internos em 127.0.0.1:3000)
    if (isLocalOrigin && isLocalHost && originHost === host) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

function isRequestHttps(req: Request): boolean {
  return (
    Boolean(req.secure) ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https')
  );
}

function formatCookieHeader(
  req: Request,
  name: string,
  value: string,
  cookiePath: string,
  maxAgeSeconds: number,
  runtimeEnv: JarvisRuntimeEnv
): string {
  const maxAgePart = `; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
  if (runtimeEnv !== 'cloud_preview') {
    return `${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Strict${maxAgePart}`;
  }
  if (isRequestHttps(req)) {
    // Em iframe HTTPS do AI Studio Cloud Preview, Partitioned (CHIPS) permite cookies mesmo com bloqueio de 3PC
    return `${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=None; Secure; Partitioned${maxAgePart}`;
  }
  // Fallback seguro apenas para testes HTTP em loopback dentro do container
  return `${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax${maxAgePart}`;
}

function setSessionCookie(
  req: Request,
  res: Response,
  session: JarvisSessionRecord,
  runtimeEnv: JarvisRuntimeEnv
): void {
  const remainingSec = Math.max(
    1,
    Math.floor((session.expiresAt - Date.now()) / 1000)
  );
  const composite = `${session.sessionId}.${session.cookieSecret}`;
  res.append(
    'Set-Cookie',
    formatCookieHeader(
      req,
      SESSION_COOKIE_NAME,
      composite,
      '/api/jarvis',
      remainingSec,
      runtimeEnv
    )
  );
  // Limpa qualquer cookie legado jarvis_session de versões anteriores
  res.append(
    'Set-Cookie',
    formatCookieHeader(req, LEGACY_SESSION_COOKIE_NAME, '', '/api/jarvis', 0, runtimeEnv)
  );
}

function clearSessionCookies(
  req: Request,
  res: Response,
  runtimeEnv: JarvisRuntimeEnv
): void {
  res.append(
    'Set-Cookie',
    formatCookieHeader(req, SESSION_COOKIE_NAME, '', '/api/jarvis', 0, runtimeEnv)
  );
  res.append(
    'Set-Cookie',
    formatCookieHeader(req, LEGACY_SESSION_COOKIE_NAME, '', '/api/jarvis', 0, runtimeEnv)
  );
}

function setCloudBootCookie(
  req: Request,
  res: Response,
  challengeValue: string,
  runtimeEnv: JarvisRuntimeEnv
): void {
  res.append(
    'Set-Cookie',
    formatCookieHeader(
      req,
      CLOUD_BOOT_COOKIE_NAME,
      challengeValue,
      '/api/jarvis/session',
      Math.floor(CLOUD_BOOTSTRAP_TTL_MS / 1000),
      runtimeEnv
    )
  );
}

function clearCloudBootCookie(
  req: Request,
  res: Response,
  runtimeEnv: JarvisRuntimeEnv
): void {
  res.append(
    'Set-Cookie',
    formatCookieHeader(
      req,
      CLOUD_BOOT_COOKIE_NAME,
      '',
      '/api/jarvis/session',
      0,
      runtimeEnv
    )
  );
}

// ============================================================================
// RATE LIMITER EM RAM (SEM DEPENDÊNCIAS EXTERNAS)
// ============================================================================

interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

const maintenanceInterval = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets.entries()) {
    if (b.resetAt <= now) {
      rateBuckets.delete(k);
    }
  }
  pruneExpiredSecurityState(now);
}, 60_000);
maintenanceInterval.unref?.();

function checkRateLimit(
  req: Request,
  bucketName: string,
  maxPerMinute: number
): boolean {
  const ip = req.ip || req.socket?.remoteAddress || 'local';
  const key = `${ip}:${bucketName}`;
  const now = Date.now();
  const current = rateBuckets.get(key);
  if (!current || current.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (current.count >= maxPerMinute) {
    return false;
  }
  current.count += 1;
  return true;
}

// ============================================================================
// MIDDLEWARES EXPORTADOS (CONTRATO 100% COMPATÍVEL COM server.ts)
// ============================================================================

export function createSecurityHeadersMiddleware(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
) {
  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), display-capture=(self)'
    );
    if (runtimeEnv !== 'cloud_preview') {
      // Windows local E Linux/macOS local: bloqueia totalmente embedding em iframes externos
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    } else {
      // Cloud Preview (Google AI Studio): proteção contra clickjacking preservando o iframe oficial do AI Studio
      res.setHeader(
        'Content-Security-Policy',
        "frame-ancestors 'self' https://aistudio.google.com https://*.aistudio.google.com"
      );
    }
    next();
  };
}

export function createHostAndSessionBootstrapMiddleware(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
) {
  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isAllowedHostHeader(req.headers.host, port, env, platform)) {
      res.status(403).json({
        ok: false,
        error: 'Pedido recusado: cabeçalho Host não autorizado.',
      });
      return;
    }

    // V1.1: Em ambientes locais (local_windows / local_unix), GET / NUNCA emite cookies nem sessões!
    // Em cloud_preview APENAS, emite um cookie de desafio de bootstrap efémero (60s, uso único, Partitioned)
    // para o carregamento inicial HTML no iframe do AI Studio (nunca concede acesso direto à API).
    if (
      runtimeEnv === 'cloud_preview' &&
      req.method === 'GET' &&
      !req.path.startsWith('/api/') &&
      (req.path === '/' ||
        req.path === '/index.html' ||
        String(req.headers.accept || '').includes('text/html'))
    ) {
      const cookies = parseCookies(req.headers.cookie);
      const existingSession = validateSessionFromCookie(
        cookies[SESSION_COOKIE_NAME]
      );
      if (!existingSession) {
        const challenge = createCloudBootstrapChallenge();
        setCloudBootCookie(req, res, challenge, runtimeEnv);
      }
    }

    next();
  };
}

export function createJarvisApiAuthMiddleware(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
) {
  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  return (req: Request, res: Response, next: NextFunction) => {
    // Rotas de healthcheck e ciclo de sessão têm validação dedicada em registerJarvisSecurityRoutes
    if (
      req.path === '/health' ||
      req.path === '/session' ||
      req.path.startsWith('/session/')
    ) {
      next();
      return;
    }

    const method = req.method.toUpperCase();
    const isMutating =
      method === 'POST' ||
      method === 'PUT' ||
      method === 'PATCH' ||
      method === 'DELETE';
    const isPttSse = method === 'GET' && req.path === '/ptt/events';

    // 1. Validação anti-DNS Rebinding e anti-CSRF (Origin obrigatório em mutações!)
    if (
      !isSameOriginRequest(req, port, {
        requireOrigin: isMutating,
        env,
        platform,
      })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Origem ou cabeçalho Host não autorizado.',
      });
      return;
    }

    // 2. Validação estrita de Content-Type em pedidos de escrita
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.includes('application/json')) {
        res.status(415).json({
          ok: false,
          error: 'Content-Type deve ser application/json.',
        });
        return;
      }
    }

    // 3. Validação de sessão individual e vinculação Cookie <-> X-Jarvis-Token
    const now = Date.now();
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[SESSION_COOKIE_NAME] || '';
    const rawHeader = String(req.headers['x-jarvis-token'] || '').trim();

    const cookieSession = rawCookie
      ? validateSessionFromCookie(rawCookie, now)
      : null;
    const headerSession = rawHeader
      ? validateSessionFromHeaderToken(rawHeader, now)
      : null;

    if (isPttSse) {
      // SSE (EventSource) é somente-leitura e não suporta headers personalizados: autentica por cookie HttpOnly válido
      if (!cookieSession) {
        res.status(401).json({
          ok: false,
          error: 'Sessão J.A.R.V.I.S. não autenticada para eventos PTT.',
        });
        return;
      }
      cookieSession.lastSeenAt = now;
    } else if (isMutating) {
      // V1.3: Escritas NUNCA aceitam cookie sozinho; exigem X-Jarvis-Token + cookie HttpOnly vinculados à MESMA sessão!
      if (
        !headerSession ||
        !cookieSession ||
        headerSession.sessionId !== cookieSession.sessionId
      ) {
        res.status(401).json({
          ok: false,
          error:
            'Sessão J.A.R.V.I.S. expirada ou não autenticada. Reinicie pelo iniciador oficial.',
        });
        return;
      }
      headerSession.lastSeenAt = now;
    } else {
      // Pedidos GET de leitura autenticados: exigem X-Jarvis-Token válido e, havendo cookie (ou em modo local), vínculo exato
      if (!headerSession || !cookieSession || headerSession.sessionId !== cookieSession.sessionId) {
        res.status(401).json({
          ok: false,
          error: 'Sessão J.A.R.V.I.S. não autenticada. Recarregue a interface.',
        });
        return;
      }
      headerSession.lastSeenAt = now;
    }

    // 4. Rate limiting por categoria de endpoint
    const isF1TelemetryPollRoute =
      method === 'GET' && req.path === '/telemetry';
    const isHighFrequencyRoute =
      req.path === '/state' ||
      req.path === '/pc-catalog' ||
      req.path === '/greeting' ||
      req.path.startsWith('/elevenlabs/') ||
      req.path.startsWith('/ptt/');
    const isF1OverlayStatusRoute =
      method === 'GET' && req.path === '/f1-overlay/status';
    const isF1RadioAckRoute = req.path === '/f1/radio-ack';

    const allowed = isF1TelemetryPollRoute
      ? checkRateLimit(req, 'f1-telemetry-poll', 420)
      : isHighFrequencyRoute
      ? checkRateLimit(req, 'high-freq', 240)
      : isF1OverlayStatusRoute
      ? checkRateLimit(req, 'f1-overlay-status', 240)
      : isF1RadioAckRoute
      ? checkRateLimit(req, 'f1-radio-ack', 120)
      : checkRateLimit(req, 'control-ai', 60);

    if (!allowed) {
      res.status(429).json({
        ok: false,
        error: 'Limite temporário de pedidos excedido. Aguarde alguns segundos.',
      });
      return;
    }

    // Evita exposição acidental em proxies/caches
    if (runtimeEnv === 'cloud_preview') {
      res.setHeader('Cache-Control', 'no-store');
    }

    next();
  };
}

export function registerJarvisSecurityRoutes(
  app: Express,
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): void {
  const runtimeEnv = detectRuntimeEnvironment(env, platform);
  armLocalBootstrapWindowIfPending();

  if (runtimeEnv !== 'cloud_preview' && !localBootstrapRecord) {
    console.warn(
      '[STARK SECURITY] Modo local sem JARVIS_BOOTSTRAP_SECRET: utilize Iniciar-Jarvis.bat para abrir uma sessão autenticada.'
    );
  }

  // Endpoint leve e sem efeitos secundários para healthcheck verificável do Iniciar-Jarvis.bat
  app.get('/api/jarvis/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const bootstrapReady = Boolean(
      localBootstrapRecord &&
        !localBootstrapRecord.used &&
        Boolean(localBootstrapRecord.token) &&
        Date.now() < localBootstrapRecord.expiresAt
    );
    res.json({
      ok: true,
      status: 'online',
      platform: process.platform,
      bootId: SERVER_BOOT_ID,
      bootstrapReady,
    });
  });

  // V1.1: GET /api/jarvis/session NUNCA emite sessão nem devolve tokens!
  // Serve apenas para verificação de estado de uma sessão já autenticada.
  app.get('/api/jarvis/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !isSameOriginRequest(req, port, {
        requireSecFetchSameOrigin: true,
        env,
        platform,
      })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Pedido de verificação de sessão não autorizado.',
      });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieSession = validateSessionFromCookie(cookies[SESSION_COOKIE_NAME]);
    if (!cookieSession) {
      res.status(401).json({
        ok: false,
        authenticated: false,
        error:
          'Sem sessão ativa. É necessário bootstrap autenticado via POST /api/jarvis/session/bootstrap.',
      });
      return;
    }

    res.json({
      ok: true,
      authenticated: true,
      expiresAt: cookieSession.expiresAt,
      environment: runtimeEnv,
    });
  });

  // V1.1 + V1.2: Bootstrap seguro de utilização única e curta duração
  app.post('/api/jarvis/session/bootstrap', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (!checkRateLimit(req, 'session-bootstrap', 20)) {
      res.status(429).json({
        ok: false,
        error: 'Demasiadas tentativas de autenticação. Aguarde um minuto.',
      });
      return;
    }

    if (
      !isSameOriginRequest(req, port, {
        requireOrigin: true,
        env,
        platform,
      })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Origem não autorizada para bootstrap de sessão.',
      });
      return;
    }

    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) {
      res.status(415).json({
        ok: false,
        error: 'Content-Type deve ser application/json.',
      });
      return;
    }

    const now = Date.now();
    const body = (req.body || {}) as { bootstrapToken?: unknown };
    const providedBootstrapToken =
      typeof body.bootstrapToken === 'string' ? body.bootstrapToken.trim() : '';

    let authorized = false;
    let localRejectReason: string | null = null;

    if (providedBootstrapToken) {
      // Fluxo local out-of-band (Iniciar-Jarvis.bat -> #jarvis_bootstrap=...)
      const outcome = consumeLocalBootstrapTokenWithReason(
        providedBootstrapToken,
        now
      );
      authorized = outcome.ok;
      if (!outcome.ok) {
        localRejectReason = outcome.reason;
      }
    } else if (runtimeEnv === 'cloud_preview') {
      // Fluxo Cloud Preview APENAS: exige Sec-Fetch-Site: same-origin + consumo único do desafio jarvis_boot
      const secFetchSite = String(req.headers['sec-fetch-site'] || '')
        .trim()
        .toLowerCase();
      if (secFetchSite === 'same-origin') {
        const cookies = parseCookies(req.headers.cookie);
        authorized = consumeCloudBootstrapChallenge(
          cookies[CLOUD_BOOT_COOKIE_NAME],
          now
        );
        clearCloudBootCookie(req, res, runtimeEnv);
      }
    } else {
      localRejectReason = 'missing_client_token';
    }

    if (!authorized) {
      if (runtimeEnv !== 'cloud_preview' && localRejectReason) {
        console.warn(
          `[STARK SECURITY] Bootstrap local recusado (motivo: ${localRejectReason}).`
        );
      }
      res.status(401).json({
        ok: false,
        error:
          'Segredo de bootstrap inválido, expirado ou já utilizado. Reinicie o J.A.R.V.I.S. pelo iniciador oficial.',
      });
      return;
    }

    const session = createClientSession(runtimeEnv, now);
    setSessionCookie(req, res, session, runtimeEnv);

    res.json({
      ok: true,
      token: `${session.sessionId}.${session.apiToken}`,
      expiresAt: session.expiresAt,
      environment: runtimeEnv,
    });
  });

  // V1.4 (Local apenas): Troca o segredo principal de bootstrap (uso único) por um ticket de lançamento
  // separado, de alcance limitado (launch_handoff_only), uso único e TTL de 30s.
  // Impede que o segredo principal JARVIS_BOOTSTRAP_SECRET apareça em qualquer URL ou linha de comandos do Edge.
  app.post('/api/jarvis/session/launch-ticket', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (runtimeEnv === 'cloud_preview') {
      res.status(404).json({ ok: false, error: 'Endpoint indisponível neste ambiente.' });
      return;
    }

    if (!checkRateLimit(req, 'session-launch-ticket', 10)) {
      res.status(429).json({
        ok: false,
        error: 'Limite temporário excedido.',
      });
      return;
    }

    if (
      !isLoopbackRemoteAddress(req) ||
      !isAllowedHostHeader(req.headers.host, port, env, platform)
    ) {
      res.status(403).json({
        ok: false,
        error: 'Pedido recusado fora de loopback local.',
      });
      return;
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '')
      .trim()
      .toLowerCase();
    if (secFetchSite && secFetchSite !== 'none' && secFetchSite !== 'same-origin') {
      res.status(403).json({
        ok: false,
        error: 'Pedido cross-site bloqueado.',
      });
      return;
    }

    if (
      req.headers.origin &&
      !isSameOriginRequest(req, port, { requireOrigin: true, env, platform })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Origem não autorizada.',
      });
      return;
    }

    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) {
      res.status(415).json({
        ok: false,
        error: 'Content-Type deve ser application/json.',
      });
      return;
    }

    const now = Date.now();
    const body = (req.body || {}) as { bootstrapToken?: unknown };
    const providedBootstrapToken =
      typeof body.bootstrapToken === 'string' ? body.bootstrapToken.trim() : '';

    if (!providedBootstrapToken) {
      console.warn('[STARK SECURITY] Ticket de lançamento recusado (motivo: missing_client_token).');
      res.status(401).json({
        ok: false,
        error: 'Segredo de bootstrap ausente.',
      });
      return;
    }

    const outcome = consumeLocalBootstrapTokenWithReason(providedBootstrapToken, now);
    if (!outcome.ok) {
      console.warn(`[STARK SECURITY] Ticket de lançamento recusado (motivo: ${outcome.reason}).`);
      res.status(401).json({
        ok: false,
        error: 'Segredo de bootstrap inválido, expirado ou já utilizado.',
      });
      return;
    }

    const ticket = createLocalLaunchTicket(now);
    res.json({
      ok: true,
      ticket,
      expiresInSec: Math.floor(LOCAL_LAUNCH_TICKET_TTL_MS / 1000),
    });
  });

  // V1.4 (Local apenas): Consome o ticket de lançamento separado (uso único, TTL 30s),
  // instala exclusivamente o cookie HttpOnly jarvis_sid (que sozinho NÃO autoriza escritas!)
  // e redireciona 303 para / onde o cliente conclui o vínculo via POST /api/jarvis/session/refresh.
  app.get('/api/jarvis/session/launch', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");

    if (runtimeEnv === 'cloud_preview') {
      res.status(404).send('Indisponível neste ambiente.');
      return;
    }

    if (!checkRateLimit(req, 'session-launch', 10)) {
      res.status(429).send('Limite temporário de pedidos excedido.');
      return;
    }

    if (
      !isLoopbackRemoteAddress(req) ||
      !isAllowedHostHeader(req.headers.host, port, env, platform)
    ) {
      res.status(403).send('Pedido recusado fora de loopback local.');
      return;
    }

    // Proteção contra prefetch/prerender especulativo do navegador (rejeita SEM consumir o ticket!)
    const purpose = `${String(req.headers['sec-purpose'] || '')} ${String(req.headers['purpose'] || '')}`.toLowerCase();
    if (purpose.includes('prefetch') || purpose.includes('prerender')) {
      res.status(425).send('Prefetch não permitido no arranque autenticado.');
      return;
    }

    // Proteção contra navegação cross-site e subrecursos (<img>, <iframe>, fetch) SEM consumir o ticket
    const secFetchSite = String(req.headers['sec-fetch-site'] || '')
      .trim()
      .toLowerCase();
    if (secFetchSite && secFetchSite !== 'none' && secFetchSite !== 'same-origin') {
      res.status(403).send('Navegação cross-site bloqueada.');
      return;
    }

    const secFetchDest = String(req.headers['sec-fetch-dest'] || '')
      .trim()
      .toLowerCase();
    if (secFetchDest && secFetchDest !== 'document') {
      res.status(403).send('Destino de navegação inválido.');
      return;
    }

    const secFetchMode = String(req.headers['sec-fetch-mode'] || '')
      .trim()
      .toLowerCase();
    if (secFetchMode && secFetchMode !== 'navigate') {
      res.status(403).send('Modo de navegação inválido.');
      return;
    }

    const rawTicket =
      typeof req.query?.ticket === 'string' ? req.query.ticket.trim() : '';
    if (!rawTicket) {
      console.warn('[STARK SECURITY] Arranque local recusado (motivo: missing_launch_ticket).');
      res
        .status(401)
        .type('html')
        .send(
          '<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>J.A.R.V.I.S. — Arranque não autorizado</title></head><body style="background:#02060d;color:#e0faff;font-family:sans-serif;padding:32px"><h2>Ticket de arranque ausente.</h2><p>Feche esta janela e inicie o J.A.R.V.I.S. pelo <strong>Iniciar-Jarvis.bat</strong>.</p></body></html>'
        );
      return;
    }

    const now = Date.now();
    const outcome = consumeLocalLaunchTicketWithReason(rawTicket, now);
    if (!outcome.ok) {
      console.warn(`[STARK SECURITY] Arranque local recusado (motivo: ${outcome.reason}).`);
      res
        .status(401)
        .type('html')
        .send(
          '<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>J.A.R.V.I.S. — Ticket expirado</title></head><body style="background:#02060d;color:#e0faff;font-family:sans-serif;padding:32px"><h2>Ticket de arranque expirado ou já utilizado.</h2><p>Feche esta janela e inicie o J.A.R.V.I.S. pelo <strong>Iniciar-Jarvis.bat</strong>.</p></body></html>'
        );
      return;
    }

    const session = createClientSession(runtimeEnv, now);
    setSessionCookie(req, res, session, runtimeEnv);
    res.redirect(303, '/');
  });

  // V1.2: Renovação e rotação segura (EXIGE sessão HttpOnly já válida; nunca cria sessão do zero!)
  app.post('/api/jarvis/session/refresh', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (!checkRateLimit(req, 'session-refresh', 30)) {
      res.status(429).json({
        ok: false,
        error: 'Limite de renovação de sessão excedido.',
      });
      return;
    }

    if (
      !isSameOriginRequest(req, port, {
        requireOrigin: true,
        env,
        platform,
      })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Origem não autorizada para renovação de sessão.',
      });
      return;
    }

    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) {
      res.status(415).json({
        ok: false,
        error: 'Content-Type deve ser application/json.',
      });
      return;
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '')
      .trim()
      .toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin') {
      res.status(403).json({
        ok: false,
        error: 'Pedido cross-site bloqueado na renovação de sessão.',
      });
      return;
    }

    const now = Date.now();
    const cookies = parseCookies(req.headers.cookie);
    const cookieSession = validateSessionFromCookie(
      cookies[SESSION_COOKIE_NAME],
      now
    );

    if (!cookieSession) {
      clearSessionCookies(req, res, runtimeEnv);
      res.status(401).json({
        ok: false,
        error:
          'Sessão expirada ou inexistente. Reinicie o J.A.R.V.I.S. pelo iniciador oficial.',
      });
      return;
    }

    // Se o cliente enviou X-Jarvis-Token, valida que pertence à mesma sessão (bloqueia troca entre clientes)
    const rawHeader = String(req.headers['x-jarvis-token'] || '').trim();
    if (rawHeader) {
      const headerSession = validateSessionFromHeaderToken(rawHeader, now);
      if (!headerSession || headerSession.sessionId !== cookieSession.sessionId) {
        res.status(401).json({
          ok: false,
          error: 'Token não corresponde à sessão ativa.',
        });
        return;
      }
    }

    const rotated = rotateClientSession(cookieSession, now);
    if (!rotated) {
      clearSessionCookies(req, res, runtimeEnv);
      res.status(401).json({
        ok: false,
        error: 'Tempo máximo de sessão atingido. É necessário novo bootstrap.',
      });
      return;
    }

    setSessionCookie(req, res, rotated, runtimeEnv);
    res.json({
      ok: true,
      token: `${rotated.sessionId}.${rotated.apiToken}`,
      expiresAt: rotated.expiresAt,
      environment: runtimeEnv,
    });
  });

  // V1.2: Revogação explícita da sessão atual
  app.post('/api/jarvis/session/revoke', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (
      !isSameOriginRequest(req, port, {
        requireOrigin: true,
        env,
        platform,
      })
    ) {
      res.status(403).json({
        ok: false,
        error: 'Origem não autorizada.',
      });
      return;
    }

    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) {
      res.status(415).json({
        ok: false,
        error: 'Content-Type deve ser application/json.',
      });
      return;
    }

    const now = Date.now();
    const cookies = parseCookies(req.headers.cookie);
    const rawHeader = String(req.headers['x-jarvis-token'] || '').trim();
    const cookieSession = validateSessionFromCookie(
      cookies[SESSION_COOKIE_NAME],
      now
    );
    const headerSession = rawHeader
      ? validateSessionFromHeaderToken(rawHeader, now)
      : null;

    if (
      !cookieSession ||
      !headerSession ||
      cookieSession.sessionId !== headerSession.sessionId
    ) {
      res.status(401).json({
        ok: false,
        error: 'Sessão inválida para revogação.',
      });
      return;
    }

    revokeClientSession(cookieSession.sessionId);
    clearSessionCookies(req, res, runtimeEnv);
    res.json({
      ok: true,
      revoked: true,
    });
  });
}
