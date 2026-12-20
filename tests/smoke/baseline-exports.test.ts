import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';

import {
  BlockedExternalNetworkError,
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
  withMockedFetch,
  extractFetchUrl,
} from '../helpers/networkGuard.ts';
import {
  createIsolatedTempDir,
  captureFileDigestSnapshot,
  assertFileUntouched,
  withIsolatedEnv,
} from '../helpers/tempDir.ts';
import { createMockClock } from '../helpers/mockClock.ts';

import * as aiEngine from '../../src/server/aiEngine.ts';
import * as securityMiddleware from '../../src/server/securityMiddleware.ts';
import * as memoryVault from '../../src/server/memoryVaultAndDiskState.ts';
import * as stateReconciliation from '../../src/server/stateReconciliation.ts';
import * as neuralTtsEngine from '../../src/server/neuralTtsEngine.ts';
import * as wakeWordFilter from '../../src/voice/wakeWordFilter.ts';
import * as windowsAutomation from '../../src/server/windowsAutomation.ts';
import * as f1TelemetryEngine from '../../src/server/f1TelemetryEngine.ts';

describe('Block 1 — Smoke & Offline Isolation Guard', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  after(() => {
    restoreNetworkGuard();
  });

  it('verifies critical production module exports exist without invoking external services', () => {
    assert.equal(typeof aiEngine.generateWithModelFallback, 'function');
    assert.equal(typeof aiEngine.resolveGeminiServiceMode, 'function');
    assert.equal(typeof aiEngine.classifyGeminiError, 'function');
    assert.equal(typeof aiEngine.resetAiEngineStateForTest, 'function');

    assert.equal(typeof securityMiddleware.isAllowedHostHeader, 'function');
    assert.equal(typeof securityMiddleware.createJarvisApiAuthMiddleware, 'function');
    assert.equal(typeof securityMiddleware.registerJarvisSecurityRoutes, 'function');

    assert.equal(typeof memoryVault.atomicWriteVerifiedBufferToFile, 'function');
    assert.equal(typeof memoryVault.inspectRawMemoryFileBuffer, 'function');
    assert.equal(typeof stateReconciliation.reconcileUserPreferences3Way, 'function');

    assert.equal(typeof neuralTtsEngine.resolveRequestedEdgeNeuralVoice, 'function');
    assert.equal(typeof wakeWordFilter.hasWakeWordPhonetic, 'function');
    assert.equal(typeof windowsAutomation.setWindowsAutomationTestMock, 'function');
    assert.equal(typeof f1TelemetryEngine.processF1UdpPacketBuffer, 'function');
  });

  it('negative control: blocks unauthorized external fetch to Gemini, Vertex, and ElevenLabs BEFORE sending packets', async () => {
    resetNetworkGuardCounters();
    const forbiddenUrls = [
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash-lite:generateContent',
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      'https://api.elevenlabs.io/v1/text-to-speech/test-voice',
    ];

    for (const url of forbiddenUrls) {
      await assert.rejects(
        () => globalThis.fetch(url),
        (err: unknown) => {
          assert.ok(err instanceof BlockedExternalNetworkError);
          assert.equal(err.transport, 'fetch');
          return true;
        }
      );
    }

    const metrics = getNetworkGuardMetrics();
    assert.equal(metrics.blockedExternalAttempts, forbiddenUrls.length);
  });

  it('negative control: blocks unauthorized https.request (Edge Neural TTS), raw TCP net.connect, and tls.connect', () => {
    assert.throws(
      () => https.request('https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'),
      (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'https.request'
    );

    assert.throws(
      () => net.connect({ host: '8.8.8.8', port: 443 }),
      (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'net.connect'
    );

    assert.throws(
      () => tls.connect({ host: 'aiplatform.googleapis.com', port: 443 }),
      (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'tls.connect'
    );
  });

  it('negative control: blocks real F1 UDP port 20777 binding, external UDP send, and unauthorized dgram.connect', () => {
    const sock = dgram.createSocket('udp4');
    assert.throws(
      () => sock.bind(20777),
      (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'dgram.bind'
    );

    const sock2 = dgram.createSocket('udp4');
    try {
      assert.throws(
        () => sock2.send(Buffer.from([1, 2, 3]), 20777, '127.0.0.1'),
        (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'dgram.send'
      );
      assert.throws(
        () => sock2.connect(20777, '127.0.0.1'),
        (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'dgram.connect'
      );
      assert.throws(
        () => sock2.connect(9999, '8.8.8.8'),
        (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'dgram.connect'
      );
    } finally {
      sock2.close();
    }
  });

  it('negative control: blocks unauthorized WebSocket connections when global WebSocket exists', () => {
    if (typeof globalThis.WebSocket === 'function') {
      assert.throws(
        () => new globalThis.WebSocket('wss://speech.platform.bing.com/edge'),
        (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'WebSocket'
      );
    }
  });

  it('allows explicit test fetch mock via withMockedFetch for string, URL, and Request objects and restores blocking afterwards', async () => {
    const seenUrls: string[] = [];
    const results = await withMockedFetch(
      async (input) => {
        const href = extractFetchUrl(input);
        seenUrls.push(href);
        return new Response(JSON.stringify({ ok: true, href }), { status: 200 });
      },
      async () => {
        const r1 = (await (await globalThis.fetch('https://mocked.local/str')).json()) as { ok: boolean; href: string };
        const r2 = (await (await globalThis.fetch(new URL('https://mocked.local/url'))).json()) as { ok: boolean; href: string };
        const r3 = (await (await globalThis.fetch(new Request('https://mocked.local/req'))).json()) as { ok: boolean; href: string };
        return [r1, r2, r3];
      }
    );
    assert.deepEqual(seenUrls, [
      'https://mocked.local/str',
      'https://mocked.local/url',
      'https://mocked.local/req',
    ]);
    assert.equal(results[2].href, 'https://mocked.local/req');

    await assert.rejects(
      () => globalThis.fetch(new Request('https://mocked.local/after-restore')),
      (err: unknown) => err instanceof BlockedExternalNetworkError && err.transport === 'fetch'
    );
  });

  it('isolates temporary filesystem operations and leaves real jarvis-memory.json untouched', async () => {
    const realMemoryPath = path.resolve(process.cwd(), 'jarvis-memory.json');
    const snapshot = captureFileDigestSnapshot(realMemoryPath);

    const temp = createIsolatedTempDir('stark-smoke-');
    try {
      const sampleFile = temp.filePath('sample.json');
      fs.writeFileSync(sampleFile, JSON.stringify({ isolated: true }), 'utf8');
      assert.equal(fs.existsSync(sampleFile), true);
      assert.throws(() => temp.filePath('../escape.json'), /Refusing path outside isolated temp directory/);
    } finally {
      temp.cleanup();
    }

    assert.equal(fs.existsSync(temp.dir), false);
    assertFileUntouched(snapshot);

    await withIsolatedEnv({ STARK_SMOKE_TEST_VAR: 'synthetic_value' }, () => {
      assert.equal(process.env.STARK_SMOKE_TEST_VAR, 'synthetic_value');
    });
    assert.equal(process.env.STARK_SMOKE_TEST_VAR, undefined);
  });

  it('provides a deterministic manual clock that cleanly restores Date.now', () => {
    const realBefore = Date.now();
    const clock = createMockClock(1_700_000_000_000);
    clock.installDateNow();
    try {
      assert.equal(Date.now(), 1_700_000_000_000);
      assert.equal(clock.advance(5_000), 1_700_000_005_000);
      assert.equal(Date.now(), 1_700_000_005_000);
    } finally {
      clock.restoreDateNow();
    }
    assert.ok(Date.now() >= realBefore);
  });
});
