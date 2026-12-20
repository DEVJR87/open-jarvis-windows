import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  allowLoopbackPort,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';
import { createMockClock } from '../helpers/mockClock.ts';

import {
  detectRuntimeEnvironment,
  resolveBindHost,
  isAllowedHostHeader,
  createSecurityHeadersMiddleware,
  createHostAndSessionBootstrapMiddleware,
  createJarvisApiAuthMiddleware,
  registerJarvisSecurityRoutes,
  registerEphemeralBootstrapForTest,
  registerEphemeralLaunchTicketForTest,
  clearAllSecurityStateForTest,
  getActiveSessionCount,
} from '../../src/server/securityMiddleware.ts';

interface EphemeralServer {
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

async function startLocalSecurityApp(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  options?: { testClientIpHeader?: string }
): Promise<EphemeralServer> {
  const app = express();
  app.use(express.json());

  if (options?.testClientIpHeader) {
    const headerKey = options.testClientIpHeader.toLowerCase();
    app.use((req, _res, next) => {
      const override = req.headers[headerKey];
      if (typeof override === 'string' && override.trim().length > 0) {
        Object.defineProperty(req, 'ip', {
          value: override.trim(),
          configurable: true,
        });
      }
      next();
    });
  }

  let boundPort = 0;
  // Use lazy wrapper so middleware sees the actual ephemeral port once bound
  app.use((req, res, next) => createSecurityHeadersMiddleware(env, platform)(req, res, next));
  app.use((req, res, next) => createHostAndSessionBootstrapMiddleware(boundPort, env, platform)(req, res, next));
  app.use('/api/jarvis', (req, res, next) => createJarvisApiAuthMiddleware(boundPort, env, platform)(req, res, next));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  boundPort = address.port;

  registerJarvisSecurityRoutes(app, boundPort, env, platform);
  app.get('/api/jarvis/telemetry', (_req, res) => {
    res.json({ ok: true, f1Active: true, route: 'telemetry-get' });
  });
  app.post('/api/jarvis/telemetry', (_req, res) => {
    res.json({ ok: true, method: 'POST', route: 'telemetry-post' });
  });
  app.put('/api/jarvis/telemetry', (_req, res) => {
    res.json({ ok: true, method: 'PUT', route: 'telemetry-put' });
  });
  app.get('/api/jarvis/telemetry/extra', (_req, res) => {
    res.json({ ok: true, route: 'telemetry-extra' });
  });
  app.get('/api/jarvis/state', (_req, res) => {
    res.json({ ok: true, state: 'protected-read' });
  });
  app.post('/api/jarvis/elevenlabs/tts', (_req, res) => {
    res.json({ ok: true, audioMock: true });
  });
  app.get('/api/jarvis/ptt/events', (_req, res) => {
    res.json({ ok: true, pttEventsMock: true });
  });
  app.post('/api/jarvis/ptt/config', (_req, res) => {
    res.json({ ok: true, pttConfigured: true });
  });
  app.post('/api/jarvis/command', (_req, res) => {
    res.json({ ok: true, executed: 'mocked-command' });
  });
  app.get('/api/jarvis/f1-overlay/status', (_req, res) => {
    res.json({ ok: true, active: true });
  });
  app.post('/api/jarvis/f1-overlay/status', (_req, res) => {
    res.json({ ok: true, method: 'POST' });
  });
  app.get('/api/jarvis/f1-overlay/status/extra', (_req, res) => {
    res.json({ ok: true, extra: true });
  });
  app.get('/api/jarvis/f1-overlay/config', (_req, res) => {
    res.json({ ok: true, route: 'config-get' });
  });
  app.post('/api/jarvis/f1-overlay/config', (_req, res) => {
    res.json({ ok: true, route: 'config-post' });
  });
  app.post('/api/jarvis/f1/radio-ack', (_req, res) => {
    res.json({ ok: true, acked: true });
  });

  const revokePort = allowLoopbackPort(boundPort);

  return {
    port: boundPort,
    baseUrl: `http://127.0.0.1:${boundPort}`,
    async close() {
      revokePort();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function extractCookieHeader(setCookieHeaders: string[]): string {
  return setCookieHeaders
    .map((h) => h.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

describe('Block 3 — B10: Security Middleware, Sessions, Host/Origin & Rate Limiting', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  after(() => {
    clearAllSecurityStateForTest();
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  beforeEach(() => {
    clearAllSecurityStateForTest();
  });

  it('detects local_windows vs cloud_preview environments and enforces loopback bind host locally', () => {
    assert.equal(detectRuntimeEnvironment({}, 'win32'), 'local_windows');
    assert.equal(detectRuntimeEnvironment({ K_SERVICE: 'ai-studio-preview' }, 'linux'), 'cloud_preview');

    assert.equal(resolveBindHost({}, 'win32'), '127.0.0.1');
    assert.equal(resolveBindHost({ K_SERVICE: 'ai-studio-preview' }, 'linux'), '0.0.0.0');

    assert.equal(isAllowedHostHeader('127.0.0.1:3000', 3000, {}, 'win32'), true);
    assert.equal(isAllowedHostHeader('localhost:3000', 3000, {}, 'win32'), true);
    assert.equal(isAllowedHostHeader('evil.attacker.com:3000', 3000, {}, 'win32'), false);
    assert.equal(isAllowedHostHeader('127.0.0.1:9999', 3000, {}, 'win32'), false);
  });

  it('enforces full local_windows auth lifecycle: bootstrap -> launch-ticket -> launch -> API -> refresh -> revoke', async () => {
    const localEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
    const srv = await startLocalSecurityApp(localEnv, 'win32');
    try {
      // 1. Healthcheck is public and emits strict local anti-clickjacking headers
      const healthRes = await fetch(`${srv.baseUrl}/api/jarvis/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');

      // 2. Unauthenticated GET /api/jarvis/state -> 401
      const unauthGet = await fetch(`${srv.baseUrl}/api/jarvis/state`);
      assert.equal(unauthGet.status, 401);

      // 3. Bootstrap with ephemeral token -> receives HttpOnly session cookie + X-Jarvis-Token
      const bootstrapSecret = 'test-bootstrap-secret-0001';
      registerEphemeralBootstrapForTest(bootstrapSecret, 60_000);

      const bootRes = await fetch(`${srv.baseUrl}/api/jarvis/session/bootstrap`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: srv.baseUrl,
        },
        body: JSON.stringify({ bootstrapToken: bootstrapSecret }),
      });
      assert.equal(bootRes.status, 200);
      const bootBody = (await bootRes.json()) as { ok: boolean; token?: string };
      assert.equal(bootBody.ok, true);
      assert.ok(bootBody.token && bootBody.token.length >= 16);

      const cookieHeader = extractCookieHeader(bootRes.headers.getSetCookie());
      assert.ok(cookieHeader.length > 0);
      assert.equal(getActiveSessionCount(), 1);

      // 4. Replay of single-use bootstrap secret MUST fail (401/403)
      const replayBoot = await fetch(`${srv.baseUrl}/api/jarvis/session/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.baseUrl },
        body: JSON.stringify({ bootstrapToken: bootstrapSecret }),
      });
      assert.ok(replayBoot.status === 401 || replayBoot.status === 403);

      // 5. Authenticated GET with both cookie + X-Jarvis-Token -> 200
      const authGet = await fetch(`${srv.baseUrl}/api/jarvis/state`, {
        headers: {
          cookie: cookieHeader,
          'x-jarvis-token': bootBody.token,
        },
      });
      assert.equal(authGet.status, 200);

      // 6. Cookie WITHOUT X-Jarvis-Token on POST -> 401
      const cookieOnlyPost = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: srv.baseUrl,
          cookie: cookieHeader,
        },
        body: JSON.stringify({ message: 'ola' }),
      });
      assert.equal(cookieOnlyPost.status, 401);

      // 7. Invalid Origin on mutating POST -> 403
      const badOriginPost = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example.com',
          cookie: cookieHeader,
          'x-jarvis-token': bootBody.token,
        },
        body: JSON.stringify({ message: 'ola' }),
      });
      assert.equal(badOriginPost.status, 403);

      // 8. Non-JSON Content-Type on POST -> 415
      const badCtPost = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
          origin: srv.baseUrl,
          cookie: cookieHeader,
          'x-jarvis-token': bootBody.token,
        },
        body: 'plain text',
      });
      assert.equal(badCtPost.status, 415);

      // 9. Valid authenticated POST -> 200
      const validPost = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: srv.baseUrl,
          cookie: cookieHeader,
          'x-jarvis-token': bootBody.token,
        },
        body: JSON.stringify({ message: 'teste' }),
      });
      assert.equal(validPost.status, 200);

      // 10. Refresh rotates header token and keeps session alive
      const refreshRes = await fetch(`${srv.baseUrl}/api/jarvis/session/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: srv.baseUrl,
          cookie: cookieHeader,
          'x-jarvis-token': bootBody.token,
        },
        body: JSON.stringify({}),
      });
      assert.equal(refreshRes.status, 200);
      const refreshBody = (await refreshRes.json()) as { ok: boolean; token?: string };
      assert.equal(refreshBody.ok, true);
      assert.ok(refreshBody.token);

      // 11. Revoke terminates session immediately
      const revokeRes = await fetch(`${srv.baseUrl}/api/jarvis/session/revoke`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: srv.baseUrl,
          cookie: cookieHeader,
          'x-jarvis-token': refreshBody.token,
        },
        body: JSON.stringify({}),
      });
      assert.equal(revokeRes.status, 200);
      assert.equal(getActiveSessionCount(), 0);

      // 12. Ephemeral launch-ticket rejects subresource fetch (403 without consuming ticket) and accepts top-level document navigation (303)
      const syntheticLaunchTicket = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
      registerEphemeralLaunchTicketForTest(syntheticLaunchTicket, 60_000);
      const subresourceFetch = await fetch(`${srv.baseUrl}/api/jarvis/session/launch?ticket=${syntheticLaunchTicket}`, {
        redirect: 'manual',
      });
      assert.equal(subresourceFetch.status, 403);
      assert.equal(getActiveSessionCount(), 0);

      const navStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: srv.port,
            path: `/api/jarvis/session/launch?ticket=${syntheticLaunchTicket}`,
            method: 'GET',
            headers: {
              'Sec-Fetch-Site': 'none',
              'Sec-Fetch-Dest': 'document',
              'Sec-Fetch-Mode': 'navigate',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(navStatus, 303);
      assert.equal(getActiveSessionCount(), 1);
    } finally {
      await srv.close();
    }
  });

  it('rejects DNS-rebinding Host headers with HTTP 403', async () => {
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      const statusCode = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: srv.port,
            path: '/api/jarvis/health',
            method: 'GET',
            headers: {
              Host: 'evil.rebind.attacker:3000',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(statusCode, 403);
    } finally {
      await srv.close();
    }
  });

  async function bootstrapTestSession(
    srv: EphemeralServer,
    secretToken: string
  ): Promise<{ cookieHeader: string; token: string }> {
    registerEphemeralBootstrapForTest(secretToken, 60_000);
    const bootRes = await fetch(`${srv.baseUrl}/api/jarvis/session/bootstrap`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: srv.baseUrl,
      },
      body: JSON.stringify({ bootstrapToken: secretToken }),
    });
    assert.equal(bootRes.status, 200);
    const bootBody = (await bootRes.json()) as { ok: boolean; token?: string };
    assert.equal(bootBody.ok, true);
    assert.ok(bootBody.token);
    const cookieHeader = extractCookieHeader(bootRes.headers.getSetCookie());
    assert.ok(cookieHeader.length > 0);
    return { cookieHeader, token: bootBody.token };
  }

  it('P1-01 regression: GET /api/jarvis/f1-overlay/status permits 65, 100, and 240 authenticated polls, limits #241 with HTTP 429, blocks unauthenticated requests, and recovers after 60s window expiration', async () => {
    const clock = createMockClock(1_760_100_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      // Pedidos sem autenticação continuam bloqueados (HTTP 401)
      const unauthBefore = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`);
      assert.equal(unauthBefore.status, 401);

      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'p1-01-overlay-limit-bootstrap-0001'
      );
      const authHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };

      // 240 consultas autenticadas permitidas na mesma janela (65, 100 e 240 todas HTTP 200)
      for (let i = 1; i <= 240; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
          headers: authHeaders,
        });
        assert.equal(res.status, 200, `Expected HTTP 200 at overlay status poll #${i}, got ${res.status}`);
        if (i === 65 || i === 100 || i === 240) {
          const payload = (await res.json()) as { ok: boolean; active?: boolean };
          assert.equal(payload.ok, true);
        }
      }

      // Pedido #241 na mesma janela é corretamente limitado com HTTP 429
      const limitedRes = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
        headers: authHeaders,
      });
      assert.equal(limitedRes.status, 429);

      // Pedido sem autenticação continua bloqueado com HTTP 401 mesmo com bucket esgotado
      const unauthExhausted = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`);
      assert.equal(unauthExhausted.status, 401);

      // Recuperação imediata após expiração determinística da janela de 60s via relógio controlado
      clock.advance(60_000);
      const recoveredRes = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
        headers: authHeaders,
      });
      assert.equal(recoveredRes.status, 200);
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });

  it('P1-01 regression: isolates f1-overlay-status (240/min) from control-ai (60/min), high-freq (240/min), f1-radio-ack (120/min), and non-GET/non-exact overlay routes', async () => {
    const clock = createMockClock(1_760_200_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'p1-01-overlay-isolation-bootstrap-0002'
      );
      const getHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };
      const postHeaders = {
        'content-type': 'application/json',
        origin: srv.baseUrl,
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };

      // 1. Esgotar f1-overlay-status (240/min) não pode afetar control-ai, high-freq, f1-radio-ack nem POST /f1-overlay/config
      for (let i = 1; i <= 240; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, { headers: getHeaders });
        assert.equal(res.status, 200);
      }
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, { headers: getHeaders })).status,
        429
      );

      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/command`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ message: 'ping' }),
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/config`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ mode: 'compact' }),
          })
        ).status,
        200
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders })).status,
        200
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1/radio-ack`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ alertId: 'a1' }),
          })
        ).status,
        200
      );

      // 2. Avançar janela e esgotar control-ai (60/min): GET /f1-overlay/status deve continuar HTTP 200
      clock.advance(60_000);
      for (let i = 1; i <= 60; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ cmd: i }),
        });
        assert.equal(res.status, 200, `Expected control-ai #${i} to return 200`);
      }
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/command`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ cmd: 61 }),
          })
        ).status,
        429
      );
      // Independência: overlay continua a responder 200 mesmo com control-ai esgotado
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, { headers: getHeaders })).status,
        200
      );
      // POST /f1-overlay/config partilha control-ai e NÃO recebeu o limite de 240/min
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/config`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ mode: 'race' }),
          })
        ).status,
        429
      );

      // 3. Avançar janela e esgotar high-freq (/state, 240/min): GET /f1-overlay/status continua independente (HTTP 200)
      clock.advance(60_000);
      for (let i = 1; i <= 240; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders });
        assert.equal(res.status, 200);
      }
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders })).status,
        429
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, { headers: getHeaders })).status,
        200
      );

      // 4. Preservação de f1-radio-ack (120/min) e isolamento de método/caminho não elegível
      clock.advance(60_000);
      for (let i = 1; i <= 120; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/f1/radio-ack`, {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ seq: i }),
        });
        assert.equal(res.status, 200);
      }
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1/radio-ack`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ seq: 121 }),
          })
        ).status,
        429
      );

      // Métodos/caminhos diferentes continuam restritos ao bucket control-ai (60/min), nunca 240/min
      for (let i = 1; i <= 20; i++) {
        assert.equal(
          (
            await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
              method: 'POST',
              headers: postHeaders,
              body: JSON.stringify({}),
            })
          ).status,
          200
        );
        assert.equal(
          (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/config`, { headers: getHeaders })).status,
          200
        );
        assert.equal(
          (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status/extra`, { headers: getHeaders })).status,
          200
        );
      }
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({}),
          })
        ).status,
        429
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/config`, { headers: getHeaders })).status,
        429
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status/extra`, { headers: getHeaders })).status,
        429
      );
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });

  it('HF-F1-A regression: GET /api/jarvis/telemetry permits 240 and 420 authenticated polls, limits #421 with HTTP 429, blocks unauthenticated requests, and recovers after 60s window expiration', async () => {
    const clock = createMockClock(1_760_300_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      // 13. Pedidos sem autenticação continuam bloqueados (HTTP 401)
      const unauthBefore = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`);
      assert.equal(unauthBefore.status, 401);

      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'hf-f1-a-telemetry-limit-bootstrap-0001'
      );
      const authHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };

      // Cookie sem X-Jarvis-Token continua bloqueado com HTTP 401
      const cookieOnly = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(cookieOnly.status, 401);

      // 1 & 2. 240 e 420 consultas autenticadas permitidas na mesma janela de 60s
      for (let i = 1; i <= 420; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
          headers: authHeaders,
        });
        assert.equal(res.status, 200, `Expected HTTP 200 at telemetry poll #${i}, got ${res.status}`);
        if (i === 240 || i === 420) {
          const payload = (await res.json()) as { ok: boolean; route?: string };
          assert.equal(payload.ok, true);
          assert.equal(payload.route, 'telemetry-get');
        }
      }

      // 3. Pedido #421 na mesma janela devolve HTTP 429
      const limitedRes = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
        headers: authHeaders,
      });
      assert.equal(limitedRes.status, 429);

      // 13. Pedido sem autenticação continua bloqueado com HTTP 401 mesmo com bucket esgotado
      const unauthExhausted = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`);
      assert.equal(unauthExhausted.status, 401);

      // 4. Recuperação determinística após expiração da janela de 60s
      clock.advance(59_999);
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: authHeaders })).status,
        429
      );
      clock.advance(1);
      const recoveredRes = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
        headers: authHeaders,
      });
      assert.equal(recoveredRes.status, 200);
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });

  it('HF-F1-A regression: isolates f1-telemetry-poll (420/min) from high-freq (/state, /elevenlabs/tts, /ptt/*), control-ai (/command, POST /f1-overlay/config), f1-overlay-status, f1-radio-ack, and non-GET/non-exact telemetry routes', async () => {
    const clock = createMockClock(1_760_400_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'hf-f1-a-telemetry-isolation-bootstrap-0002'
      );
      const getHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };
      const postHeaders = {
        'content-type': 'application/json',
        origin: srv.baseUrl,
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };

      // Esgotar f1-telemetry-poll (420/min -> #421 retorna 429)
      for (let i = 1; i <= 420; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: getHeaders });
        assert.equal(res.status, 200);
      }
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: getHeaders })).status,
        429
      );

      // 5. Telemetria esgotada mantém /state funcional
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders })).status,
        200
      );

      // 6. Telemetria esgotada mantém /elevenlabs/tts funcional
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/elevenlabs/tts`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ text: 'Box nesta volta.' }),
          })
        ).status,
        200
      );

      // 7. Telemetria esgotada mantém /ptt/config e /ptt/events funcionais
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/ptt/config`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ enabled: true }),
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/ptt/events`, {
            headers: { cookie: cookieHeader },
          })
        ).status,
        200
      );

      // 8. Telemetria esgotada mantém comandos (/command) funcionais
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/command`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ message: 'estado dos pneus' }),
          })
        ).status,
        200
      );

      // 9. Telemetria esgotada mantém overlay (status e config) funcional
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, { headers: getHeaders })).status,
        200
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/config`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ mode: 'race' }),
          })
        ).status,
        200
      );

      // 10. Telemetria esgotada mantém radio-ack funcional
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/f1/radio-ack`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ alertId: 'alert-hf-f1-a' }),
          })
        ).status,
        200
      );

      // 11. Nova janela: esgotar high-freq (240/min) mantém GET /telemetry funcional (HTTP 200)
      clock.advance(60_000);
      for (let i = 1; i <= 120; i++) {
        assert.equal(
          (await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders })).status,
          200
        );
        assert.equal(
          (
            await fetch(`${srv.baseUrl}/api/jarvis/elevenlabs/tts`, {
              method: 'POST',
              headers: postHeaders,
              body: JSON.stringify({ seq: i }),
            })
          ).status,
          200
        );
      }
      // Pedido #241 em high-freq devolve 429
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders })).status,
        429
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/elevenlabs/tts`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ seq: 241 }),
          })
        ).status,
        429
      );
      // GET /telemetry continua independente e operacional (HTTP 200)
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: getHeaders })).status,
        200
      );

      // 12. Nova janela: métodos e caminhos diferentes de GET /telemetry NÃO recebem 420/min nem 240/min (permanecem em control-ai: 60/min)
      clock.advance(60_000);
      for (let i = 1; i <= 20; i++) {
        assert.equal(
          (
            await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
              method: 'POST',
              headers: postHeaders,
              body: JSON.stringify({ seq: i }),
            })
          ).status,
          200
        );
        assert.equal(
          (
            await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
              method: 'PUT',
              headers: postHeaders,
              body: JSON.stringify({ seq: i }),
            })
          ).status,
          200
        );
        assert.equal(
          (await fetch(`${srv.baseUrl}/api/jarvis/telemetry/extra`, { headers: getHeaders })).status,
          200
        );
      }
      // 60 pedidos consumidos em control-ai -> 61.º devolve 429 em todos estes caminhos/métodos
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ seq: 61 }),
          })
        ).status,
        429
      );
      assert.equal(
        (
          await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, {
            method: 'PUT',
            headers: postHeaders,
            body: JSON.stringify({ seq: 61 }),
          })
        ).status,
        429
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry/extra`, { headers: getHeaders })).status,
        429
      );
      // Enquanto isso, GET /telemetry (f1-telemetry-poll) permanece completamente operacional
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: getHeaders })).status,
        200
      );
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });

  it('HF-F1-A regression: simulates a prolonged 3-minute active F1 race with 250ms telemetry polling alongside concurrent voice TTS, PTT, state, overlay status, radio-ack, and commands without HTTP 429', async () => {
    const clock = createMockClock(1_760_500_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32');
    try {
      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'hf-f1-a-prolonged-race-bootstrap-0003'
      );
      const getHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };
      const postHeaders = {
        'content-type': 'application/json',
        origin: srv.baseUrl,
        cookie: cookieHeader,
        'x-jarvis-token': token,
      };

      // 3 minutos completos de corrida ativa (720 ticks de 250ms = 180 000ms)
      let telemetryPolls = 0;
      let ttsCalls = 0;
      let pttCalls = 0;
      let stateCalls = 0;
      let overlayPolls = 0;
      let radioAcks = 0;
      let commandCalls = 0;

      for (let tick = 0; tick < 720; tick++) {
        const telRes = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: getHeaders });
        assert.equal(telRes.status, 200, `Unexpected HTTP ${telRes.status} on telemetry tick ${tick}`);
        telemetryPolls++;

        // A cada ~2.25s (9 ticks): polling de estado da overlay
        if (tick % 9 === 0) {
          const ovRes = await fetch(`${srv.baseUrl}/api/jarvis/f1-overlay/status`, {
            headers: getHeaders,
          });
          assert.equal(ovRes.status, 200, `Unexpected HTTP ${ovRes.status} on overlay poll at tick ${tick}`);
          overlayPolls++;
        }

        // A cada 5s (20 ticks): fala do engenheiro via ElevenLabs TTS + radio-ack (12/min)
        if (tick % 20 === 0) {
          const ttsRes = await fetch(`${srv.baseUrl}/api/jarvis/elevenlabs/tts`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ text: `Alerta de corrida #${tick}` }),
          });
          assert.equal(ttsRes.status, 200, `Unexpected HTTP ${ttsRes.status} on TTS at tick ${tick}`);
          ttsCalls++;

          const ackRes = await fetch(`${srv.baseUrl}/api/jarvis/f1/radio-ack`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ alertId: `race-alert-${tick}`, state: 'PLAYED' }),
          });
          assert.equal(ackRes.status, 200, `Unexpected HTTP ${ackRes.status} on radio-ack at tick ${tick}`);
          radioAcks++;
        }

        // A cada 10s (40 ticks): comando de voz + consulta /state + evento PTT (6/min)
        if (tick % 40 === 0) {
          const cmdRes = await fetch(`${srv.baseUrl}/api/jarvis/command`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ message: 'como estão os pneus?' }),
          });
          assert.equal(cmdRes.status, 200, `Unexpected HTTP ${cmdRes.status} on command at tick ${tick}`);
          commandCalls++;

          const stateRes = await fetch(`${srv.baseUrl}/api/jarvis/state`, { headers: getHeaders });
          assert.equal(stateRes.status, 200, `Unexpected HTTP ${stateRes.status} on state at tick ${tick}`);
          stateCalls++;

          const pttRes = await fetch(`${srv.baseUrl}/api/jarvis/ptt/config`, {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ enabled: true }),
          });
          assert.equal(pttRes.status, 200, `Unexpected HTTP ${pttRes.status} on ptt at tick ${tick}`);
          pttCalls++;
        }

        clock.advance(250);
      }

      assert.equal(telemetryPolls, 720);
      assert.equal(overlayPolls, 80);
      assert.equal(ttsCalls, 36);
      assert.equal(radioAcks, 36);
      assert.equal(commandCalls, 18);
      assert.equal(stateCalls, 18);
      assert.equal(pttCalls, 18);
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });

  it('HF-F1-A regression: enforces strict per-IP isolation for f1-telemetry-poll (420/min per IP)', async () => {
    const clock = createMockClock(1_760_600_000_000);
    clock.installDateNow();
    const srv = await startLocalSecurityApp({ NODE_ENV: 'test' }, 'win32', {
      testClientIpHeader: 'x-test-client-ip',
    });
    try {
      const { cookieHeader, token } = await bootstrapTestSession(
        srv,
        'hf-f1-a-per-ip-bootstrap-0004'
      );

      const ipAHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
        'x-test-client-ip': '127.0.0.10',
      };
      const ipBHeaders = {
        cookie: cookieHeader,
        'x-jarvis-token': token,
        'x-test-client-ip': '127.0.0.20',
      };

      // IP A esgota integralmente o seu bucket de 420 pedidos/min
      for (let i = 1; i <= 420; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipAHeaders });
        assert.equal(res.status, 200, `IP A expected 200 at #${i}`);
      }
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipAHeaders })).status,
        429
      );

      // IP B na MESMA janela continua independente e recebe 420 pedidos HTTP 200 antes do seu próprio 429
      for (let i = 1; i <= 420; i++) {
        const res = await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipBHeaders });
        assert.equal(res.status, 200, `IP B expected 200 at #${i}`);
      }
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipBHeaders })).status,
        429
      );

      // Expiração da janela liberta ambos os IPs
      clock.advance(60_000);
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipAHeaders })).status,
        200
      );
      assert.equal(
        (await fetch(`${srv.baseUrl}/api/jarvis/telemetry`, { headers: ipBHeaders })).status,
        200
      );
    } finally {
      clock.restoreDateNow();
      await srv.close();
    }
  });
});
