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
  platform: NodeJS.Platform
): Promise<EphemeralServer> {
  const app = express();
  app.use(express.json());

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
  app.get('/api/jarvis/state', (_req, res) => {
    res.json({ ok: true, state: 'protected-read' });
  });
  app.post('/api/jarvis/command', (_req, res) => {
    res.json({ ok: true, executed: 'mocked-command' });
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
});
