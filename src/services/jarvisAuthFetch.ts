// ============================================================================
// CLIENTE DE AUTENTICAÇÃO DE SESSÃO J.A.R.V.I.S. (X-Jarvis-Token + Cookie)
// - Obtém token efémero em memória via GET /api/jarvis/session (same-origin)
// - Exporta jarvisFetch() seguro (não depende de sobrescrever window.fetch!)
// - Reautentica automaticamente 1x em caso de HTTP 401 (ex: reinício do servidor)
// - NUNCA grava o token em localStorage ou sessionStorage
// ============================================================================

function getNativeFetch(): typeof globalThis.fetch {
  return typeof globalThis.fetch === 'function'
    ? globalThis.fetch.bind(globalThis)
    : window.fetch.bind(window);
}

let cachedSessionToken: string | null = null;
let inFlightSessionPromise: Promise<string | null> | null = null;
let fetchWrapperInstalled = false;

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
      parsed.pathname === '/api/jarvis/session' ||
      parsed.pathname === '/api/jarvis/health'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function ensureJarvisSession(
  forceRefresh = false
): Promise<string | null> {
  if (!forceRefresh && cachedSessionToken) {
    return cachedSessionToken;
  }
  if (!forceRefresh && inFlightSessionPromise) {
    return inFlightSessionPromise;
  }

  inFlightSessionPromise = (async () => {
    try {
      const nativeFetch = getNativeFetch();
      const res = await nativeFetch('/api/jarvis/session', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        cachedSessionToken = null;
        return null;
      }
      const data = (await res.json()) as { ok?: boolean; token?: string };
      if (data?.ok && typeof data.token === 'string' && data.token.length >= 16) {
        cachedSessionToken = data.token;
        return cachedSessionToken;
      }
      cachedSessionToken = null;
      return null;
    } catch {
      return cachedSessionToken;
    } finally {
      inFlightSessionPromise = null;
    }
  })();

  return inFlightSessionPromise;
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

  // Servidor pode ter reiniciado com novo token efémero: renova 1x e repete
  cachedSessionToken = null;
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
    void ensureJarvisSession(false);
  } catch {
    // ignore
  }
}
