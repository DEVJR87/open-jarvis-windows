import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';

// ============================================================================
// CAMADA DE SEGURANÇA DO SERVIDOR J.A.R.V.I.S. (LOCAL WINDOWS + CLOUD PREVIEW)
// - Bind seguro (127.0.0.1 no Windows local; 0.0.0.0 no Cloud Preview)
// - Token efémero por arranque (Cookie HttpOnly + Header X-Jarvis-Token)
// - Proteção contra DNS Rebinding (Host), CSRF (Origin/Sec-Fetch-Site/Content-Type)
// - Cabeçalhos de segurança HTTP e Rate Limiting em memória
// ============================================================================

const SESSION_COOKIE_NAME = 'jarvis_session';
const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');

export function getJarvisSessionToken(): string {
  return SESSION_TOKEN;
}

export function resolveBindHost(): string {
  const explicit = String(process.env.JARVIS_BIND_HOST || '').trim();
  if (explicit) return explicit;
  // No Windows local (PC do utilizador), escuta EXCLUSIVAMENTE em loopback 127.0.0.1!
  // Em ambientes Cloud/Container Linux (ex: AI Studio Preview / Cloud Run), mantém 0.0.0.0.
  if (process.platform === 'win32' && !process.env.K_SERVICE) {
    return '127.0.0.1';
  }
  return '0.0.0.0';
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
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

function getAllowedAppHost(): string {
  try {
    if (process.env.APP_URL) {
      return new URL(process.env.APP_URL).host.toLowerCase();
    }
  } catch {
    // ignore malformed APP_URL
  }
  return '';
}

export function isAllowedHostHeader(
  rawHost: string | undefined,
  port: number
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

  // Em ambiente local Windows, bloqueia QUALQUER domínio externo (proteção anti-DNS Rebinding)
  if (process.platform === 'win32' && !process.env.K_SERVICE) {
    return false;
  }

  // Em Cloud Preview (Linux / Cloud Run), permite o host oficial da aplicação
  const appHost = getAllowedAppHost();
  if (appHost && host === appHost) return true;
  if (/^[a-z0-9-]+\.[a-z0-9.-]+\.run\.app(?::\d+)?$/.test(host)) return true;
  if (/^[a-z0-9.-]+\.googleusercontent\.com(?::\d+)?$/.test(host)) return true;
  return false;
}

export function isSameOriginRequest(req: Request, port: number): boolean {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!isAllowedHostHeader(host, port)) return false;

  const secFetchSite = String(req.headers['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const isLocalWin = process.platform === 'win32' && !process.env.K_SERVICE;
  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.host.toLowerCase();
      if (originHost !== host) {
        // Permite localhost <-> 127.0.0.1 na mesma porta local (ex: Edge app)
        const isLocalOrigin =
          (originUrl.hostname === 'localhost' ||
            originUrl.hostname === '127.0.0.1') &&
          (originUrl.port === String(port) || (!originUrl.port && port === 80));
        const isLocalHost =
          host === `localhost:${port}` || host === `127.0.0.1:${port}`;

        // Em Cloud Preview (atrás de proxy reverso que pode reescrever Host -> localhost:3000),
        // permite apenas a origem oficial da própria aplicação (APP_URL / x-forwarded-host / *.run.app)
        const forwardedHost = String(req.headers['x-forwarded-host'] || '')
          .split(',')[0]
          .trim()
          .toLowerCase();
        const appHost = getAllowedAppHost();
        const isCloudOwnOrigin =
          !isLocalWin &&
          ((appHost && originHost === appHost) ||
            (forwardedHost && originHost === forwardedHost) ||
            (isAllowedHostHeader(originHost, port) &&
              originUrl.protocol === 'https:'));

        if (!(isLocalOrigin && isLocalHost) && !isCloudOwnOrigin) {
          return false;
        }
      }
    } catch {
      return false;
    }
  }

  return true;
}

export function issueSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');

  const isLocalWin = process.platform === 'win32' && !process.env.K_SERVICE;
  const cookieAttrs =
    isLocalWin || (!isHttps && !process.env.K_SERVICE)
      ? `${SESSION_COOKIE_NAME}=${SESSION_TOKEN}; Path=/api/jarvis; HttpOnly; SameSite=Strict`
      : `${SESSION_COOKIE_NAME}=${SESSION_TOKEN}; Path=/api/jarvis; HttpOnly; SameSite=None; Secure`;

  res.append('Set-Cookie', cookieAttrs);
}

// Rate limiter deslizante simples em RAM (sem dependências externas)
interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

const rateCleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets.entries()) {
    if (b.resetAt <= now) {
      rateBuckets.delete(k);
    }
  }
}, 60_000);
rateCleanupInterval.unref?.();

function checkRateLimit(
  req: Request,
  bucketName: string,
  maxPerMinute: number
): boolean {
  const ip = req.ip || req.socket.remoteAddress || 'local';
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

export function createSecurityHeadersMiddleware() {
  const isLocalWin = process.platform === 'win32' && !process.env.K_SERVICE;
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), display-capture=(self)'
    );
    if (isLocalWin) {
      // No Windows local (app Edge isolado), bloqueia clickjacking em iframes externos
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    }
    next();
  };
}

export function createHostAndSessionBootstrapMiddleware(port: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isAllowedHostHeader(req.headers.host, port)) {
      res.status(403).json({
        ok: false,
        error: 'Pedido recusado: cabeçalho Host não autorizado.',
      });
      return;
    }

    // Ao servir a página principal do HUD (GET não-API), emite o cookie de sessão HttpOnly
    if (
      req.method === 'GET' &&
      !req.path.startsWith('/api/') &&
      (req.path === '/' ||
        req.path === '/index.html' ||
        String(req.headers.accept || '').includes('text/html'))
    ) {
      const cookies = parseCookies(req.headers.cookie);
      if (!timingSafeEqualStr(cookies[SESSION_COOKIE_NAME] || '', SESSION_TOKEN)) {
        issueSessionCookie(req, res);
      }
    }

    next();
  };
}

export function createJarvisApiAuthMiddleware(port: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    // /api/jarvis/health e /api/jarvis/session têm validação dedicada
    if (req.path === '/health' || req.path === '/session') {
      next();
      return;
    }

    // 1. Validação anti-DNS Rebinding e anti-CSRF (Host + Origin + Sec-Fetch-Site)
    if (!isSameOriginRequest(req, port)) {
      res.status(403).json({
        ok: false,
        error: 'Origem ou cabeçalho Host não autorizado.',
      });
      return;
    }

    // 2. Validação estrita de Content-Type em pedidos de escrita (bloqueia CSRF simple-request via text/plain ou <form>)
    if (
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH'
    ) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.includes('application/json')) {
        res.status(415).json({
          ok: false,
          error: 'Content-Type deve ser application/json.',
        });
        return;
      }
    }

    // 3. Autenticação de sessão (Cookie HttpOnly OU header X-Jarvis-Token)
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
    const headerToken = String(req.headers['x-jarvis-token'] || '').trim();
    const hasValidCookie = timingSafeEqualStr(cookieToken, SESSION_TOKEN);
    const hasValidHeader = timingSafeEqualStr(headerToken, SESSION_TOKEN);

    if (!hasValidCookie && !hasValidHeader) {
      res.status(401).json({
        ok: false,
        error: 'Sessão J.A.R.V.I.S. não autenticada. Recarregue a interface.',
      });
      return;
    }

    // 4. Rate limiting por categoria de endpoint
    const isHighFrequencyRoute =
      req.path === '/telemetry' ||
      req.path === '/state' ||
      req.path === '/pc-catalog' ||
      req.path === '/greeting' ||
      req.path.startsWith('/elevenlabs/') ||
      req.path.startsWith('/ptt/');

    const allowed = isHighFrequencyRoute
      ? checkRateLimit(req, 'high-freq', 240)
      : checkRateLimit(req, 'control-ai', 60);

    if (!allowed) {
      res.status(429).json({
        ok: false,
        error: 'Limite temporário de pedidos excedido. Aguarde alguns segundos.',
      });
      return;
    }

    next();
  };
}

export function registerJarvisSecurityRoutes(app: Express, port: number): void {
  // Endpoint leve e sem efeitos secundários para healthcheck do Iniciar-Jarvis.bat
  app.get('/api/jarvis/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'online',
      platform: process.platform,
    });
  });

  // Bootstrap de sessão same-origin para o HUD React (emite cookie + token para X-Jarvis-Token)
  app.get('/api/jarvis/session', (req, res) => {
    if (!isSameOriginRequest(req, port)) {
      res.status(403).json({
        ok: false,
        error: 'Origem não autorizada para iniciar sessão.',
      });
      return;
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '')
      .trim()
      .toLowerCase();
    const cookies = parseCookies(req.headers.cookie);
    const hasValidCookie = timingSafeEqualStr(
      cookies[SESSION_COOKIE_NAME] || '',
      SESSION_TOKEN
    );

    // Só entrega o token se vier de pedido same-origin do navegador ou já possuir cookie de sessão válido
    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'none' &&
      !hasValidCookie
    ) {
      res.status(403).json({
        ok: false,
        error: 'Pedido cross-site bloqueado.',
      });
      return;
    }

    issueSessionCookie(req, res);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      token: SESSION_TOKEN,
    });
  });
}
