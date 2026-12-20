/**
 * STARK VALIDATION FOUNDATION — DIAGNOSTIC SUITE FOR KNOWN ISSUES (SEPARATE FROM REGRESSION)
 *
 * CRITICAL ENGINEERING POLICY:
 * - This suite is executed ONLY via `npm run test:diagnostics`, NEVER bundled into `npm run test:regression`.
 * - Each active test asserts the EXPECTED CORRECT behavior for a confirmed production defect.
 * - Because Phase B / HF01 strictly prohibits modifying production code (`src/**`), confirmed known bugs
 *   MUST FAIL HONESTLY here (`KNOWN ISSUE — REPRODUCED`) rather than being disguised as PASS.
 * - Issues that cannot be reproduced offline without a real Windows capture or official spec are
 *   explicitly marked `KNOWN ISSUE — NOT YET REPRODUCED` using `t.todo(...)`.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  allowLoopbackPort,
} from '../helpers/networkGuard.ts';

import {
  createSecurityHeadersMiddleware,
  createHostAndSessionBootstrapMiddleware,
  createJarvisApiAuthMiddleware,
  registerJarvisSecurityRoutes,
  registerEphemeralBootstrapForTest,
  clearAllSecurityStateForTest,
} from '../../src/server/securityMiddleware.ts';

import {
  processF1UdpPacketBuffer,
  f1TelemetryState,
} from '../../src/server/f1TelemetryEngine.ts';

import { redactSensitiveText } from '../../src/server/aiEngine.ts';

import {
  buildSessionPacket,
  buildLapDataPacket,
  buildFinalClassificationPacket,
  buildCarDamagePacket,
} from '../f1/fixtures/udpPacketBuilder.ts';

describe('STARK DIAGNOSTICS — Confirmed Known Issues (Honest Reproduction, Zero Fake PASS)', () => {
  before(() => {
    installStrictNetworkGuard();
  });

  after(() => {
    clearAllSecurityStateForTest();
    restoreNetworkGuard();
  });

  it('[P1-01 | KNOWN ISSUE — REPRODUCED] GET /api/jarvis/f1-overlay/status should not hit HTTP 429 control-ai bucket (60 req/min) under live HUD polling', async () => {
    clearAllSecurityStateForTest();
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
    const app = express();
    app.use(express.json());

    let boundPort = 0;
    app.use((req, res, next) => createSecurityHeadersMiddleware(env, 'win32')(req, res, next));
    app.use((req, res, next) => createHostAndSessionBootstrapMiddleware(boundPort, env, 'win32')(req, res, next));
    app.use('/api/jarvis', (req, res, next) => createJarvisApiAuthMiddleware(boundPort, env, 'win32')(req, res, next));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    boundPort = addr.port;
    const revokePort = allowLoopbackPort(boundPort);

    registerJarvisSecurityRoutes(app, boundPort, env, 'win32');
    app.get('/api/jarvis/f1-overlay/status', (_req, res) => {
      res.json({ ok: true, active: true });
    });

    try {
      const baseUrl = `http://127.0.0.1:${boundPort}`;
      registerEphemeralBootstrapForTest('diag-p1-01-bootstrap-secret', 60_000);
      const bootRes = await fetch(`${baseUrl}/api/jarvis/session/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ bootstrapToken: 'diag-p1-01-bootstrap-secret' }),
      });
      const bootJson = (await bootRes.json()) as { token: string };
      const cookie = bootRes.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');

      // Live HUD polls /f1-overlay/status repeatedly; sending 65 authenticated reads within 1 minute
      // reproduces collision with the 60 req/min `control-ai` rate-limiter bucket (returns HTTP 429).
      let first429At = -1;
      for (let i = 1; i <= 65; i++) {
        const res = await fetch(`${baseUrl}/api/jarvis/f1-overlay/status`, {
          headers: { cookie, 'x-jarvis-token': bootJson.token },
        });
        if (res.status === 429) {
          first429At = i;
          break;
        }
      }

      assert.equal(
        first429At,
        -1,
        `KNOWN ISSUE P1-01 REPRODUCED: GET /api/jarvis/f1-overlay/status hit HTTP 429 at request #${first429At} ` +
          `because securityMiddleware.ts routes it into the 60 req/min control-ai bucket instead of high-freq.`
      );
    } finally {
      revokePort();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('[P1-02 | KNOWN ISSUE — REPRODUCED] Packet 2 LapData during grid/pit/box transition with carPosition === 0 should not be rejected as layout_unverified', () => {
    const uid = 50505050505n;
    const nowMs = 1_760_010_000_000;

    // Establish valid session and lock LapData layout on frame 10
    processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }), nowMs);
    const initialLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 1, pitStatus: 0 },
      ]),
      nowMs + 50
    );
    assert.equal(initialLap.accepted, true);

    // Send valid transition Packet 2 with carPosition === 0 (box/grid/pit transition in F1 25)
    const zeroPosLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, pitStatus: 2 },
      ]),
      nowMs + 100
    );

    assert.equal(
      zeroPosLap.accepted,
      true,
      `KNOWN ISSUE P1-02 REPRODUCED: Valid Packet 2 LapData with carPosition=0 was rejected (reason=${zeroPosLap.reason}) ` +
        `at f1TelemetryEngine.ts carPos < 1 guard.`
    );
  });

  it('[P2-01 | KNOWN ISSUE — REPRODUCED] Authentic 42-byte F1 24 (format 2024) CarDamage packet should read front-left wing damage at offset +24', () => {
    const uid = 60606060606n;
    const nowMs = 1_760_020_000_000;

    processF1UdpPacketBuffer(buildSessionPacket(2024, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }), nowMs);

    // Built directly from independent OFFICIAL_EA_UDP_LAYOUTS[2024] (42B/car, flWing at +24, NO override needed)
    const f124AuthenticDamage = buildCarDamagePacket(
      2024,
      { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2, playerCarIndex: 0 },
      {
        tyresWear: [12, 13, 14, 15],
        flWing: 45,
        frWing: 30,
        rearWing: 10,
        floor: 20,
        diffuser: 0,
        sidepod: 0,
      }
    );
    assert.equal(f124AuthenticDamage.length, 953);

    const outcome = processF1UdpPacketBuffer(f124AuthenticDamage, nowMs + 50);
    assert.equal(outcome.accepted, true);
    assert.equal(
      f1TelemetryState.frontLeftWingDamage,
      45,
      `KNOWN ISSUE P2-01 REPRODUCED: Authentic 42B F1 24 CarDamage packet (953B) had flWing=45 at +24, ` +
        `but f1TelemetryEngine.ts read frontLeftWingDamage=${f1TelemetryState.frontLeftWingDamage} ` +
        `because SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.wingDamageOffset is 28 instead of 24.`
    );
  });

  it('[P2-02 | KNOWN ISSUE — REPRODUCED] Authentic 45-byte/car F1 24 (1020B) Packet 8 FinalClassification should be accepted without payload_truncated rejection', () => {
    const uid = 60706070607n;
    const nowMs = 1_760_025_000_000;

    processF1UdpPacketBuffer(buildSessionPacket(2024, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }), nowMs);

    // Official EA Sports F1 24 FinalClassificationData is 45 bytes/car (1020B total, no m_resultReason)
    const f124FinalClass = buildFinalClassificationPacket(
      2024,
      { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 0 },
      [{ carIndex: 0, position: 1, gridPosition: 2, numLaps: 25, points: 25, resultStatus: 3 }]
    );
    assert.equal(f124FinalClass.length, 1020);

    const outcome = processF1UdpPacketBuffer(f124FinalClass, nowMs + 50);
    assert.equal(
      outcome.accepted,
      true,
      `KNOWN ISSUE P2-02 REPRODUCED: Authentic official EA F1 24 Packet 8 FinalClassification (1020B, 45B/car) ` +
        `was rejected (reason=${outcome.reason}) because f1TelemetryEngine.ts hardcodes F1_FINAL_CLASSIFICATION_STRIDE_BYTES=46 (1042B) for all formats.`
    );
  });

  it('[F-03 | KNOWN ISSUE — REPRODUCED] redactSensitiveText should redact the secret token in "Authorization: Bearer <token>" headers', () => {
    const syntheticBearerSecret = 'SYNTHETIC_SECRET_BEARER_TOKEN_987654321';
    const input = `HTTP 401 Authorization: Bearer ${syntheticBearerSecret} on request`;
    const redacted = redactSensitiveText(input);

    assert.equal(
      redacted.includes(syntheticBearerSecret),
      false,
      `KNOWN ISSUE F-03 REPRODUCED: aiEngine.ts redactSensitiveText() left the Bearer token exposed when preceded by "Authorization: Bearer " ` +
        `because regex /authorization\\s*[:=]\\s*[^\\s]+/ consumes "Authorization: Bearer" before the Bearer token rule runs.`
    );
  });

  it('[KNOWN ISSUE — NOT YET REPRODUCED] Live F1 25 pit/SC anomaly (recv=22, valid=0, dots=0) requires real controlled Windows UDP capture replay', (t) => {
    t.todo(
      'KNOWN ISSUE — NOT YET REPRODUCED offline: pending controlled Windows UDP capture (.jsonl) from a real F1 25 pit/SC session.'
    );
  });

  it('[KNOWN ISSUE — NOT YET REPRODUCED] UDP 2026 CarStatusData 59-byte internal layout requires official EA 2026 specification or real capture', (t) => {
    t.todo(
      'KNOWN ISSUE — NOT YET REPRODUCED offline: SUPPORTED_F1_UDP_FORMAT_SPECS[2026] CarStatusData 59B layout is currently inferred, not verified against an official EA 2026 spec.'
    );
  });
});
