// ============================================================================
// CLIENTE DE AUTENTICAÇÃO DE SESSÃO J.A.R.V.I.S. (V1 + V4)
// - Lê e remove imediatamente #jarvis_bootstrap=... do URL (via history.replaceState)
// - Troca o bootstrap único via POST /api/jarvis/session/bootstrap
// - Renova/roda automaticamente via POST /api/jarvis/session/refresh (single-flight)
// - Exporta jarvisFetch() seguro (NUNCA sobrescreve window.fetch!)
// - Reautentica no máximo 1x em caso de HTTP 401 com cooldown anti-loop infinito
// - NUNCA grava segredos ou tokens em localStorage ou sessionStorage
// ============================================================================

const PROACTIVE_REFRESH_MARGIN_MS = 5 * 60 * 1000; // Renova 5 min antes de expirar
const AUTH_FAILURE_COOLDOWN_MS = 15 * 1000; // Evita ciclos/tempestades de 401

function getNativeFetch(): typeof globalThis.fetch {
  return typeof globalThis.fetch === 'function'
    ? globalThis.fetch.bind(globalThis)
    : window.fetch.bind(window);
}

let cachedSessionToken: string | null = null;
let cachedSessionExpiresAt = 0;
let pendingBootstrapToken: string | null = null;
let cloudBootstrapAttempted = false;
let authFailureCooldownUntil = 0;
let inFlightSessionPromise: Promise<string | null> | null = null;
let fetchWrapperInstalled = false;

interface SessionApiPayload {
  ok?: boolean;
  token?: string;
  expiresAt?: number;
}

function isValidCompositeToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    /^[a-f0-9]{32}\.[a-f0-9]{64}$/i.test(token.trim())
  );
}

/**
 * Lê o segredo efémero #jarvis_bootstrap=... entregue pelo Iniciar-Jarvis.bat
 * e apaga-o IMEDIATAMENTE da barra de endereço sem recarregar a página.
 */
function extractAndClearBootstrapTokenFromHash(): string | null {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    const rawHash = window.location.hash || '';
    if (!rawHash || !rawHash.includes('jarvis_bootstrap=')) return null;

    const hashBody = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
    const params = new URLSearchParams(hashBody);
    const token = String(params.get('jarvis_bootstrap') || '').trim();
    params.delete('jarvis_bootstrap');

    const remaining = params.toString();
    const cleanUrl =
      window.location.pathname +
      window.location.search +
      (remaining ? `#${remaining}` : '');
    try {
      window.history.replaceState(null, '', cleanUrl);
    } catch {
      // Ambientes sandbox restritivos podem recusar replaceState
    }

    if (token.length >= 32 && /^[a-f0-9]+$/i.test(token)) {
      return token;
    }
    return null;
  } catch {
    return null;
  }
}

function captureBootstrapHashIfPresent(): void {
  const found = extractAndClearBootstrapTokenFromHash();
  if (found) {
    pendingBootstrapToken = found;
    authFailureCooldownUntil = 0;
    cloudBootstrapAttempted = false;
  }
}

function isJarvisProtectedApiUrl(input: RequestInfo | URL): boolean {
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://127.0.0.1:3000';
    const parsed = new URL(rawUrl, baseOrigin);
    if (parsed.origin !== baseOrigin) {
      return false;
    }
    if (!parsed.pathname.startsWith('/api/jarvis/')) {
      return false;
    }
    if (
      parsed.pathname === '/api/jarvis/health' ||
      parsed.pathname === '/api/jarvis/session' ||
      parsed.pathname.startsWith('/api/jarvis/session/')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function requestSessionEndpoint(
  endpoint: '/api/jarvis/session/bootstrap' | '/api/jarvis/session/refresh',
  bodyObj: Record<string, unknown>,
  currentToken?: string | null
): Promise<SessionApiPayload | null> {
  const nativeFetch = getNativeFetch();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (currentToken) {
    headers['X-Jarvis-Token'] = currentToken;
  }
  const res = await nativeFetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: JSON.stringify(bodyObj),
  });
  if (!res.ok) {
    return null;
  }
  return (await res.json()) as SessionApiPayload;
}

function applyAuthenticatedSession(data: SessionApiPayload | null): string | null {
  if (data?.ok && isValidCompositeToken(data.token)) {
    cachedSessionToken = data.token.trim();
    cachedSessionExpiresAt =
      typeof data.expiresAt === 'number' && data.expiresAt > Date.now()
        ? data.expiresAt
        : Date.now() + 25 * 60 * 1000;
    authFailureCooldownUntil = 0;
    return cachedSessionToken;
  }
  return null;
}

export async function ensureJarvisSession(
  forceRefresh = false
): Promise<string | null> {
  captureBootstrapHashIfPresent();

  const now = Date.now();
  const isTokenFresh =
    Boolean(cachedSessionToken) &&
    (cachedSessionExpiresAt === 0 ||
      now < cachedSessionExpiresAt - PROACTIVE_REFRESH_MARGIN_MS);

  if (!forceRefresh && isTokenFresh && !pendingBootstrapToken) {
    return cachedSessionToken;
  }

  if (inFlightSessionPromise) {
    return inFlightSessionPromise;
  }

  // Anti-loop 401: após falha definitiva (sessão expirada/servidor reiniciado sem novo bootstrap),
  // respeita cooldown para não entrar em ciclo infinito de pedidos de refresh.
  if (
    !pendingBootstrapToken &&
    authFailureCooldownUntil > now &&
    !forceRefresh
  ) {
    return null;
  }

  inFlightSessionPromise = (async () => {
    try {
      // 1. Se existe segredo efémero vindo do iniciador Windows (#jarvis_bootstrap=...), consome-o uma única vez
      if (pendingBootstrapToken) {
        const bootSecret = pendingBootstrapToken;
        pendingBootstrapToken = null;
        const bootData = await requestSessionEndpoint(
          '/api/jarvis/session/bootstrap',
          { bootstrapToken: bootSecret }
        );
        const tokenFromLocalBoot = applyAuthenticatedSession(bootData);
        if (tokenFromLocalBoot) {
          return tokenFromLocalBoot;
        }
      }

      // 2. Tenta renovar/reidratar a sessão existente via cookie HttpOnly (F5 ou rotação proativa)
      const refreshData = await requestSessionEndpoint(
        '/api/jarvis/session/refresh',
        {},
        cachedSessionToken
      );
      const tokenFromRefresh = applyAuthenticatedSession(refreshData);
      if (tokenFromRefresh) {
        return tokenFromRefresh;
      }

      // 3. No Cloud Preview (1 tentativa única por carregamento), troca o desafio HttpOnly jarvis_boot emitido no GET /
      if (!cloudBootstrapAttempted) {
        cloudBootstrapAttempted = true;
        const cloudBootData = await requestSessionEndpoint(
          '/api/jarvis/session/bootstrap',
          {}
        );
        const tokenFromCloudBoot = applyAuthenticatedSession(cloudBootData);
        if (tokenFromCloudBoot) {
          return tokenFromCloudBoot;
        }
      }

      // Sem sessão válida nem bootstrap autorizado: limpa cache e ativa cooldown anti-loop
      cachedSessionToken = null;
      cachedSessionExpiresAt = 0;
      authFailureCooldownUntil = Date.now() + AUTH_FAILURE_COOLDOWN_MS;
      return null;
    } catch {
      // Em falha transitória de rede mantém o token atual se ainda não expirou
      if (cachedSessionToken && Date.now() < cachedSessionExpiresAt) {
        return cachedSessionToken;
      }
      return null;
    } finally {
      inFlightSessionPromise = null;
    }
  })();

  return inFlightSessionPromise;
}

export async function revokeJarvisSession(): Promise<boolean> {
  const token = cachedSessionToken;
  cachedSessionToken = null;
  cachedSessionExpiresAt = 0;
  pendingBootstrapToken = null;
  authFailureCooldownUntil = Date.now() + AUTH_FAILURE_COOLDOWN_MS;

  if (!token) return false;
  try {
    const nativeFetch = getNativeFetch();
    const res = await nativeFetch('/api/jarvis/session/revoke', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Jarvis-Token': token,
      },
      body: '{}',
    });
    return res.ok;
  } catch {
    return false;
  }
}

function buildAuthenticatedInit(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  token: string | null
): RequestInit {
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );
  if (token) {
    headers.set('X-Jarvis-Token', token);
  }
  return {
    ...init,
    credentials: init?.credentials || 'same-origin',
    headers,
  };
}

/**
 * Wrapper explícito e seguro para pedidos /api/jarvis/*:
 * Funciona mesmo em ambientes sandbox onde window.fetch é getter-only / read-only.
 */
export async function jarvisFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const nativeFetch = getNativeFetch();
  if (!isJarvisProtectedApiUrl(input)) {
    return nativeFetch(input, init);
  }

  const token = await ensureJarvisSession(false);
  const firstResponse = await nativeFetch(
    input,
    buildAuthenticatedInit(input, init, token)
  );

  if (firstResponse.status !== 401) {
    return firstResponse;
  }

  // Sem token prévio e já em cooldown: não entra em ciclo de 401
  if (!token && authFailureCooldownUntil > Date.now()) {
    return firstResponse;
  }

  // Tenta renovar 1 única vez (ex.: rotação ou F5) e repete o pedido se obtiver nova credencial
  cachedSessionToken = null;
  cachedSessionExpiresAt = 0;
  const refreshedToken = await ensureJarvisSession(true);
  if (!refreshedToken) {
    return firstResponse;
  }

  return nativeFetch(
    input,
    buildAuthenticatedInit(input, init, refreshedToken)
  );
}

/**
 * Pré-aquecimento seguro da sessão no arranque (nunca lança erro nem quebra o React).
 */
export function installJarvisAuthFetch(): void {
  if (typeof window === 'undefined' || fetchWrapperInstalled) return;
  fetchWrapperInstalled = true;

  try {
    captureBootstrapHashIfPresent();
    void ensureJarvisSession(false);
  } catch {
    // ignore
  }
}
