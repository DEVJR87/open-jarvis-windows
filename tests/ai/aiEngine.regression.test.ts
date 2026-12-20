import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
  withMockedFetch,
} from '../helpers/networkGuard.ts';
import {
  withIsolatedEnv,
  captureFileDigestSnapshot,
  assertFileUntouched,
} from '../helpers/tempDir.ts';
import { createMockClock } from '../helpers/mockClock.ts';

import {
  VERTEX_EXPRESS_MODEL_CHAIN,
  DEVELOPER_API_MODEL_CHAIN,
  DEFAULT_TEXT_TOTAL_BUDGET_MS,
  DEFAULT_VISION_TOTAL_BUDGET_MS,
  PRIMARY_TEXT_MODEL_TIMEOUT_MS,
  SINGLE_MODEL_PRIMARY_TEXT_TIMEOUT_MS,
  FALLBACK_TEXT_MODEL_TIMEOUT_MS,
  VISION_MODEL_TIMEOUT_MS,
  SINGLE_MODEL_VISION_TIMEOUT_MS,
  REST_FALLBACK_TIMEOUT_MS,
  GeminiEngineError,
  type GeminiEngineTelemetryEvent,
  resolveActiveGeminiApiKey,
  readKeyFromLocalEnvFiles,
  resolveGeminiServiceMode,
  getGenClient,
  getModelChainForService,
  classifyGeminiError,
  formatGeminiErrorDiagnostic,
  parseRetryAfterMs,
  redactSensitiveText,
  buildServiceScopeKey,
  isModelInActiveCooldown,
  resetAiEngineStateForTest,
  getScopedStateCountForTest,
  getAiEngineStateForTest,
  getRecentGeminiTelemetryForTest,
  generateWithModelFallback,
} from '../../src/server/aiEngine.ts';

const SYNTHETIC_VERTEX_KEY = 'AQ.Ab8RN6TEST_SYNTHETIC_VERTEX_KEY_0001';
const SYNTHETIC_VERTEX_KEY_ALT = 'AQ.Ab8RN6TEST_SYNTHETIC_VERTEX_KEY_0002';
const SYNTHETIC_DEV_KEY = 'AIzaSyTEST_SYNTHETIC_DEVELOPER_KEY_0001';
const SYNTHETIC_DEV_KEY_ALT = 'AIzaSyTEST_SYNTHETIC_DEVELOPER_KEY_0002';

function makeMockSdkClient(
  handler: (req: { model: string; contents: unknown; config?: Record<string, unknown> }) => Promise<unknown>
): GoogleGenAI {
  return {
    models: {
      generateContent: handler,
    },
  } as unknown as GoogleGenAI;
}

describe('Block 2 — STARK CORE HF03 Regression Shield (aiEngine.ts)', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  after(() => {
    resetAiEngineStateForTest();
    restoreNetworkGuard();
  });

  beforeEach(() => {
    resetAiEngineStateForTest();
  });

  it('enforces official model chain governance without paid/unvalidated/gemini-4 models', () => {
    assert.deepEqual([...VERTEX_EXPRESS_MODEL_CHAIN], ['gemini-3-flash-preview']);
    assert.deepEqual([...DEVELOPER_API_MODEL_CHAIN], ['gemini-3-flash-preview', 'gemini-3.5-flash-lite']);
    assert.deepEqual([...getModelChainForService('vertex_express')], ['gemini-3-flash-preview']);
    assert.deepEqual(
      [...getModelChainForService('developer_api')],
      ['gemini-3-flash-preview', 'gemini-3.5-flash-lite']
    );

    const allModels = [...VERTEX_EXPRESS_MODEL_CHAIN, ...DEVELOPER_API_MODEL_CHAIN];
    for (const model of allModels) {
      assert.equal(/gemini-4|pro-preview|gemini-2\.0/i.test(model), false, `Forbidden model in chain: ${model}`);
    }
  });

  it('preserves adaptive timeout budget invariants (15.5s+8s=23.5s, single-model 18s, vision 24.5s/21s)', () => {
    assert.equal(DEFAULT_TEXT_TOTAL_BUDGET_MS, 23_500);
    assert.equal(PRIMARY_TEXT_MODEL_TIMEOUT_MS, 15_500);
    assert.equal(FALLBACK_TEXT_MODEL_TIMEOUT_MS, 8_000);
    assert.equal(PRIMARY_TEXT_MODEL_TIMEOUT_MS + FALLBACK_TEXT_MODEL_TIMEOUT_MS, DEFAULT_TEXT_TOTAL_BUDGET_MS);
    assert.equal(SINGLE_MODEL_PRIMARY_TEXT_TIMEOUT_MS, 18_000);
    assert.equal(DEFAULT_VISION_TOTAL_BUDGET_MS, 24_500);
    assert.equal(VISION_MODEL_TIMEOUT_MS, 18_000);
    assert.equal(SINGLE_MODEL_VISION_TIMEOUT_MS, 21_000);
    assert.equal(REST_FALLBACK_TIMEOUT_MS, 8_000);
  });

  it('auto-detects Vertex Express (AQ.*) and Developer API (AIza*) and rejects cross-service credential misuse with 403 and 0 network calls', async () => {
    await withIsolatedEnv(
      {
        GEMINI_API_KEY: SYNTHETIC_VERTEX_KEY,
        JARVIS_GEMINI_SERVICE: undefined,
        GEMINI_API_SERVICE: undefined,
        GOOGLE_GENAI_USE_VERTEXAI: undefined,
        GOOGLE_GENAI_USE_ENTERPRISE: undefined,
      },
      async () => {
        assert.equal(resolveGeminiServiceMode(SYNTHETIC_VERTEX_KEY, { ignoreServerEnv: true }), 'vertex_express');
        assert.equal(resolveGeminiServiceMode(SYNTHETIC_DEV_KEY, { ignoreServerEnv: true }), 'developer_api');

        let sdkCalled = 0;
        let restCalled = 0;
        const mockClient = makeMockSdkClient(async () => {
          sdkCalled += 1;
          return { text: 'should not happen' };
        });

        // AQ.* key forced into developer_api -> immediate 403 access_denied, 0 calls
        await assert.rejects(
          () =>
            generateWithModelFallback(mockClient, {
              contents: 'ola',
              systemInstruction: 'test',
              restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
              serviceOverride: 'developer_api',
              restFetchFn: (async () => {
                restCalled += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            }),
          (err: unknown) => {
            assert.ok(err instanceof GeminiEngineError);
            assert.equal(err.category, 'access_denied');
            assert.equal(err.httpStatus, 403);
            return true;
          }
        );

        // AIza* key forced into vertex_express -> immediate 403 access_denied, 0 calls
        await assert.rejects(
          () =>
            generateWithModelFallback(mockClient, {
              contents: 'ola',
              systemInstruction: 'test',
              restApiKeyOverride: SYNTHETIC_DEV_KEY,
              serviceOverride: 'vertex_express',
              restFetchFn: (async () => {
                restCalled += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            }),
          (err: unknown) => {
            assert.ok(err instanceof GeminiEngineError);
            assert.equal(err.category, 'access_denied');
            assert.equal(err.httpStatus, 403);
            return true;
          }
        );

        assert.equal(sdkCalled, 0);
        assert.equal(restCalled, 0);
      }
    );
  });

  it('ignores unauthorized client API key override by default and isolates ephemeral clients when explicitly enabled', async () => {
    await withIsolatedEnv(
      {
        GEMINI_API_KEY: SYNTHETIC_VERTEX_KEY,
        ALLOW_CLIENT_API_KEY_OVERRIDE: 'false',
        JARVIS_GEMINI_SERVICE: undefined,
        GOOGLE_GENAI_USE_VERTEXAI: undefined,
      },
      () => {
        // Without ALLOW_CLIENT_API_KEY_OVERRIDE=true, client override is ignored
        const resolved = resolveActiveGeminiApiKey(SYNTHETIC_DEV_KEY);
        assert.notEqual(resolved, SYNTHETIC_DEV_KEY);

        const defaultClientA = getGenClient();
        const defaultClientB = getGenClient(SYNTHETIC_DEV_KEY);
        assert.strictEqual(defaultClientA, defaultClientB);
      }
    );

    await withIsolatedEnv(
      {
        GEMINI_API_KEY: SYNTHETIC_VERTEX_KEY,
        ALLOW_CLIENT_API_KEY_OVERRIDE: 'true',
        JARVIS_GEMINI_SERVICE: undefined,
        GOOGLE_GENAI_USE_VERTEXAI: undefined,
      },
      () => {
        const resolved = resolveActiveGeminiApiKey(SYNTHETIC_DEV_KEY);
        assert.equal(resolved, SYNTHETIC_DEV_KEY);

        const serverClient = getGenClient();
        const overrideClient = getGenClient(SYNTHETIC_DEV_KEY);
        assert.notStrictEqual(serverClient, overrideClient);
        // Server cache remains untouched
        assert.strictEqual(getGenClient(), serverClient);
      }
    );
  });

  it('succeeds via SDK transport, extracts token usage, and records sanitized telemetry without secrets', async () => {
    const events: GeminiEngineTelemetryEvent[] = [];
    const mockClient = makeMockSdkClient(async (req) => {
      assert.equal(req.model, 'gemini-3-flash-preview');
      return {
        text: 'Sistemas operacionais, senhor.',
        usageMetadata: {
          promptTokenCount: 42,
          candidatesTokenCount: 18,
          thoughtsTokenCount: 6,
          totalTokenCount: 66,
        },
      };
    });

    const response = await generateWithModelFallback(mockClient, {
      contents: 'Estado dos sistemas?',
      systemInstruction: 'Responde em PT-PT.',
      restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
      telemetryLogger: (ev) => events.push(ev),
    });

    assert.equal(response.text, 'Sistemas operacionais, senhor.');
    assert.equal(events.length, 1);
    assert.equal(events[0].service, 'vertex_express');
    assert.equal(events[0].phase, 'attempt_success');
    assert.equal(events[0].transport, 'sdk');
    assert.equal(events[0].model, 'gemini-3-flash-preview');
    assert.equal(events[0].tokenUsage?.totalTokenCount, 66);

    const serialized = JSON.stringify(getRecentGeminiTelemetryForTest());
    assert.equal(serialized.includes(SYNTHETIC_VERTEX_KEY), false);
    assert.equal(serialized.includes('AQ.Ab8RN6'), false);
  });

  it('M11: recovers via Vertex REST v1 after SDK 404 while skipping redundant v1beta1 request', async () => {
    const restUrls: string[] = [];
    const mockClient = makeMockSdkClient(async () => {
      throw { status: 404, message: 'Model not found on v1beta1 endpoint' };
    });

    const result = await generateWithModelFallback(mockClient, {
      contents: 'Teste M11',
      systemInstruction: 'Sistema',
      restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
      restFetchFn: (async (url: RequestInfo | URL) => {
        const href = String(url);
        restUrls.push(href);
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Recuperado via Vertex REST v1.' }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 8, totalTokenCount: 18 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    assert.equal(result.text, 'Recuperado via Vertex REST v1.');
    assert.equal(restUrls.length, 1);
    assert.match(restUrls[0], /aiplatform\.googleapis\.com\/v1\/publishers\/google\/models\/gemini-3-flash-preview:generateContent/);
    assert.equal(restUrls[0].includes('v1beta1'), false);
  });

  it('M12: recovers via Vertex REST (v1 -> v1beta1) after SDK 502 transient server error', async () => {
    const restUrls: string[] = [];
    const mockClient = makeMockSdkClient(async () => {
      throw { status: 502, message: 'Bad Gateway from SDK transport' };
    });

    const result = await generateWithModelFallback(mockClient, {
      contents: 'Teste M12',
      systemInstruction: 'Sistema',
      restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
      restFetchFn: (async (url: RequestInfo | URL) => {
        const href = String(url);
        restUrls.push(href);
        if (href.includes('/v1/')) {
          return new Response(JSON.stringify({ error: { code: 503, message: 'v1 temporarily overloaded' } }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Recuperado via Vertex REST v1beta1 após 502.' }] } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    assert.equal(result.text, 'Recuperado via Vertex REST v1beta1 após 502.');
    assert.equal(restUrls.length, 2);
    assert.ok(restUrls[0].includes('/v1/'));
    assert.ok(restUrls[1].includes('/v1beta1/'));
  });

  it('never triggers Vertex REST fallback for non-recoverable errors (401/403/400/429) or vision inlineData payloads', async () => {
    const nonRecoverableStatuses = [401, 403, 400, 429];
    for (const status of nonRecoverableStatuses) {
      resetAiEngineStateForTest();
      let restCalls = 0;
      const mockClient = makeMockSdkClient(async () => {
        throw { status, message: `Upstream error ${status}` };
      });

      await assert.rejects(() =>
        generateWithModelFallback(mockClient, {
          contents: `Test status ${status}`,
          systemInstruction: 'Sistema',
          restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
          restFetchFn: (async () => {
            restCalls += 1;
            return new Response('{}', { status: 200 });
          }) as typeof fetch,
        })
      );
      assert.equal(restCalls, 0, `REST should NOT run for status ${status}`);
    }

    // Vision request with inlineData must NOT trigger REST even on SDK 502
    resetAiEngineStateForTest();
    let visionRestCalls = 0;
    const visionSdk = makeMockSdkClient(async () => {
      throw { status: 502, message: 'Transient gateway failure on vision' };
    });

    await assert.rejects(() =>
      generateWithModelFallback(visionSdk, {
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'Descreve esta imagem' },
              { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
            ],
          },
        ],
        systemInstruction: 'Sistema visão',
        restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
        restFetchFn: (async () => {
          visionRestCalls += 1;
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      })
    );
    assert.equal(visionRestCalls, 0, 'Vision request must never invoke text-only REST fallback');
  });

  it('gives precedence to fatal REST 401 over prior transient SDK 502', async () => {
    const mockClient = makeMockSdkClient(async () => {
      throw { status: 502, message: 'Temporary SDK gateway error' };
    });

    await assert.rejects(
      () =>
        generateWithModelFallback(mockClient, {
          contents: 'Teste precedência fatal',
          systemInstruction: 'Sistema',
          restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
          restFetchFn: (async () =>
            new Response(JSON.stringify({ error: { code: 401, message: 'API key invalid' } }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            })) as typeof fetch,
        }),
      (err: unknown) => {
        assert.ok(err instanceof GeminiEngineError);
        assert.equal(err.category, 'auth_invalid');
        assert.equal(err.httpStatus, 401);
        return true;
      }
    );
  });

  it('applies progressive quota backoff (15m -> 30m -> 60m), caps Retry-After at 60m, and unlocks immediately on credential rotation', async () => {
    const clock = createMockClock(1_760_000_000_000);
    const scopeA = buildServiceScopeKey('developer_api', SYNTHETIC_DEV_KEY);
    const scopeB = buildServiceScopeKey('developer_api', SYNTHETIC_DEV_KEY_ALT);

    // Fail primary with quota_exhausted, succeed on secondary
    const quotaFailClient = makeMockSdkClient(async (req) => {
      if (req.model === 'gemini-3-flash-preview') {
        throw { status: 429, message: 'RESOURCE_EXHAUSTED: daily quota limit exceeded' };
      }
      return { text: `ok-from-${req.model}` };
    });

    // Failure 1 -> 15 min (900_000 ms)
    const r1 = await generateWithModelFallback(quotaFailClient, {
      contents: 'q1',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    assert.equal(r1.text, 'ok-from-gemini-3.5-flash-lite');
    let stateA = getAiEngineStateForTest(scopeA);
    assert.equal(stateA.cooldowns['gemini-3-flash-preview'] - clock.now(), 900_000);
    assert.equal(stateA.cooldownCategories['gemini-3-flash-preview'], 'quota_exhausted');

    // Credential rotation unlocks primary immediately in new scopeB
    assert.equal(isModelInActiveCooldown('gemini-3-flash-preview', clock.now(), scopeA), true);
    assert.equal(isModelInActiveCooldown('gemini-3-flash-preview', clock.now(), scopeB), false);

    // Advance past 15m -> failure 2 -> 30 min (1_800_000 ms)
    clock.advance(900_001);
    await generateWithModelFallback(quotaFailClient, {
      contents: 'q2',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    stateA = getAiEngineStateForTest(scopeA);
    assert.equal(stateA.cooldowns['gemini-3-flash-preview'] - clock.now(), 1_800_000);

    // Advance past 30m -> failure 3 -> 60 min cap (3_600_000 ms)
    clock.advance(1_800_001);
    await generateWithModelFallback(quotaFailClient, {
      contents: 'q3',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    stateA = getAiEngineStateForTest(scopeA);
    assert.equal(stateA.cooldowns['gemini-3-flash-preview'] - clock.now(), 3_600_000);

    // Retry-After > 60m is capped at 60m (3_600_000 ms)
    resetAiEngineStateForTest();
    const hugeRetryClient = makeMockSdkClient(async (req) => {
      if (req.model === 'gemini-3-flash-preview') {
        throw {
          status: 429,
          message: 'RESOURCE_EXHAUSTED daily quota',
          headers: { 'retry-after': '86400' },
        };
      }
      return { text: 'fallback-ok' };
    });
    await generateWithModelFallback(hugeRetryClient, {
      contents: 'q4',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    stateA = getAiEngineStateForTest(scopeA);
    assert.equal(stateA.cooldowns['gemini-3-flash-preview'] - clock.now(), 3_600_000);

    // Verify parseRetryAfterMs for seconds and HTTP-date
    assert.equal(parseRetryAfterMs('120', '', 1_000_000), 120_000);
    const futureDate = new Date(1_000_000 + 45_000).toUTCString();
    assert.equal(parseRetryAfterMs(futureDate, '', 1_000_000), 45_000);
    assert.equal(parseRetryAfterMs(undefined, 'Please retry in 30 seconds', 1_000_000), 30_000);
  });

  it('discards late-resolving primary timeout promises cleanly and falls back to secondary model', async () => {
    const modelsTried: string[] = [];
    const slowPrimaryClient = makeMockSdkClient(async (req) => {
      modelsTried.push(req.model);
      if (req.model === 'gemini-3-flash-preview') {
        // Resolves AFTER primaryAttemptTimeoutMs (late promise must not cause unhandled rejection)
        await new Promise((resolve) => setTimeout(resolve, 140));
        return { text: 'late-stale-primary-answer' };
      }
      return { text: 'fast-fallback-answer' };
    });

    const result = await generateWithModelFallback(slowPrimaryClient, {
      contents: 'Resposta rápida',
      systemInstruction: 'Sistema',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      totalBudgetMs: 2_500,
      primaryAttemptTimeoutMs: 50,
      fallbackAttemptTimeoutMs: 1_500,
      minAttemptBudgetMs: 20,
    });

    assert.equal(result.text, 'fast-fallback-answer');
    assert.deepEqual(modelsTried, ['gemini-3-flash-preview', 'gemini-3.5-flash-lite']);

    // Wait briefly to confirm late primary resolution triggers zero unhandled errors
    await new Promise((resolve) => setTimeout(resolve, 160));
  });

  it('honors AbortSignal both before start and mid-flight with category cancelled', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    let called = 0;

    const client = makeMockSdkClient(async () => {
      called += 1;
      await new Promise((resolve) => setTimeout(resolve, 250));
      return { text: 'never' };
    });

    await assert.rejects(
      () =>
        generateWithModelFallback(client, {
          contents: 'cancelado antes',
          systemInstruction: 'sys',
          restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
          abortSignal: preAborted.signal,
        }),
      (err: unknown) => err instanceof GeminiEngineError && err.category === 'cancelled'
    );
    assert.equal(called, 0);

    const midFlight = new AbortController();
    setTimeout(() => midFlight.abort(), 30);

    await assert.rejects(
      () =>
        generateWithModelFallback(client, {
          contents: 'cancelado a meio',
          systemInstruction: 'sys',
          restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
          abortSignal: midFlight.signal,
          totalBudgetMs: 2_000,
          primaryAttemptTimeoutMs: 1_500,
        }),
      (err: unknown) => err instanceof GeminiEngineError && err.category === 'cancelled'
    );
    assert.equal(called, 1);
  });

  it('treats empty HTTP 200 / SAFETY / MAX_TOKENS replies as empty_response and falls back cleanly', async () => {
    const mockClient = makeMockSdkClient(async (req) => {
      if (req.model === 'gemini-3-flash-preview') {
        return {
          text: '',
          candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }],
        };
      }
      return {
        text: 'Resposta válida do modelo de fallback.',
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Resposta válida do modelo de fallback.' }] } }],
      };
    });

    const events: GeminiEngineTelemetryEvent[] = [];
    const res = await generateWithModelFallback(mockClient, {
      contents: 'Teste resposta vazia',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      telemetryLogger: (e) => events.push(e),
    });

    assert.equal(res.text, 'Resposta válida do modelo de fallback.');
    const failureEvent = events.find((e) => e.phase === 'attempt_failure');
    assert.ok(failureEvent);
    assert.equal(failureEvent.errorCategory, 'empty_response');
  });

  it('M13/M14: reconciles real GoogleGenAI SDK client bidirectionally when restApiKeyOverride switches service', async () => {
    const capturedUrls: string[] = [];

    await withMockedFetch(
      async (input: RequestInfo | URL) => {
        const href = String(input);
        capturedUrls.push(href);
        const text = href.includes('generativelanguage.googleapis.com')
          ? 'reconciled-m13-developer'
          : 'reconciled-m14-vertex';
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
      async () => {
        // M13: Real Vertex SDK client + Developer API override key -> reconciles to Developer API endpoint
        const realVertexClient = new GoogleGenAI({ vertexai: true, apiKey: SYNTHETIC_VERTEX_KEY });
        const res13 = await generateWithModelFallback(realVertexClient, {
          contents: 'M13',
          systemInstruction: 'sys',
          restApiKeyOverride: SYNTHETIC_DEV_KEY,
        });
        assert.equal(res13.text, 'reconciled-m13-developer');

        // M14: Real Developer SDK client + Vertex Express override key -> reconciles to Vertex Express endpoint
        const realDevClient = new GoogleGenAI({ apiKey: SYNTHETIC_DEV_KEY });
        const res14 = await generateWithModelFallback(realDevClient, {
          contents: 'M14',
          systemInstruction: 'sys',
          restApiKeyOverride: SYNTHETIC_VERTEX_KEY,
        });
        assert.equal(res14.text, 'reconciled-m14-vertex');
      }
    );

    assert.equal(capturedUrls.length, 2);
    assert.ok(capturedUrls[0].includes('generativelanguage.googleapis.com'));
    assert.ok(capturedUrls[1].includes('aiplatform.googleapis.com'));
  });

  it('D6/D7: enforces scoped-state LRU cap <=64 while protecting active concurrent scopes and deterministic zero-arg state lookup', async () => {
    let releasePinnedRequest: (() => void) | null = null;
    const pinnedReady = new Promise<void>((resolve) => {
      releasePinnedRequest = resolve;
    });

    const pinnedKey = SYNTHETIC_VERTEX_KEY;
    const pinnedScope = buildServiceScopeKey('vertex_express', pinnedKey);

    const pinnedClient = makeMockSdkClient(async () => {
      await pinnedReady;
      return { text: 'pinned-complete' };
    });

    const inFlightPromise = generateWithModelFallback(pinnedClient, {
      contents: 'in-flight',
      systemInstruction: 'sys',
      restApiKeyOverride: pinnedKey,
    });

    // Spawn 75 additional distinct keys to exceed MAX_SCOPED_STATES (64)
    const fastClient = makeMockSdkClient(async () => ({ text: 'ok' }));
    for (let i = 0; i < 75; i++) {
      const k = `AQ.Ab8RN6TEST_LRU_SCOPE_${String(i).padStart(4, '0')}`;
      await generateWithModelFallback(fastClient, {
        contents: `req-${i}`,
        systemInstruction: 'sys',
        restApiKeyOverride: k,
      });
    }

    assert.ok(getScopedStateCountForTest() <= 64, `Expected <=64 scoped states, got ${getScopedStateCountForTest()}`);

    releasePinnedRequest!();
    const pinnedRes = await inFlightPromise;
    assert.equal(pinnedRes.text, 'pinned-complete');
    assert.equal(getAiEngineStateForTest(pinnedScope).stickyWorkingModel, 'gemini-3-flash-preview');

    // D7: zero-arg inspection deterministically resolves to default active scope
    await withIsolatedEnv(
      {
        GEMINI_API_KEY: SYNTHETIC_VERTEX_KEY_ALT,
        JARVIS_GEMINI_SERVICE: undefined,
        GOOGLE_GENAI_USE_VERTEXAI: undefined,
      },
      () => {
        const expectedScope = buildServiceScopeKey(
          resolveGeminiServiceMode(resolveActiveGeminiApiKey()),
          resolveActiveGeminiApiKey()
        );
        const inspected = getAiEngineStateForTest();
        assert.equal(inspected.scopeKey, expectedScope);
        assert.equal(isModelInActiveCooldown('gemini-3-flash-preview'), false);
      }
    );
  });

  it('D9: classifies plain error objects and redacts all API keys, Bearer tokens, and query secrets', () => {
    const plainRateLimit = {
      status: 429,
      message: `RESOURCE_EXHAUSTED for key=${SYNTHETIC_DEV_KEY} Bearer secret_tok_999999`,
      headers: { 'retry-after': '90' },
    };
    const classified = classifyGeminiError(plainRateLimit);
    assert.equal(classified.httpStatus, 429);
    assert.equal(classified.retryAfterMs, 90_000);
    assert.ok(classified.category === 'rate_limit' || classified.category === 'quota_exhausted');

    const diagnostic = formatGeminiErrorDiagnostic(plainRateLimit);
    assert.equal(diagnostic.includes(SYNTHETIC_DEV_KEY), false);
    assert.equal(diagnostic.includes('secret_tok_999999'), false);

    const redacted = redactSensitiveText(
      `x-goog-api-key: ${SYNTHETIC_VERTEX_KEY} ?key=${SYNTHETIC_DEV_KEY} Bearer superSecretToken12345`
    );
    assert.equal(redacted.includes(SYNTHETIC_VERTEX_KEY), false);
    assert.equal(redacted.includes(SYNTHETIC_DEV_KEY), false);
    assert.equal(redacted.includes('superSecretToken12345'), false);
    assert.ok(redacted.includes('[REDACTED'));
  });

  it('HF03 reconciliation: reads synthetic local .env config via readKeyFromLocalEnvFiles in memory without touching real .env on disk', () => {
    const realEnvPath = path.resolve(process.cwd(), '.env');
    const realEnvTxtPath = path.resolve(process.cwd(), '.env.txt');
    const envSnapshot = captureFileDigestSnapshot(realEnvPath);
    const envTxtSnapshot = captureFileDigestSnapshot(realEnvTxtPath);

    const origExistsSync = fs.existsSync;
    const origReadFileSync = fs.readFileSync;

    let virtualFiles: Record<string, string> = {};
    const isTargetEnvFile = (p: fs.PathLike): string | null => {
      const resolved = path.resolve(String(p));
      if (resolved === realEnvPath) return '.env';
      if (resolved === realEnvTxtPath) return '.env.txt';
      return null;
    };

    try {
      fs.existsSync = ((p: fs.PathLike): boolean => {
        const key = isTargetEnvFile(p);
        if (key !== null) return Object.prototype.hasOwnProperty.call(virtualFiles, key);
        return origExistsSync.call(fs, p);
      }) as typeof fs.existsSync;

      fs.readFileSync = ((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) {
          const key = isTargetEnvFile(p);
          if (key !== null && Object.prototype.hasOwnProperty.call(virtualFiles, key)) {
            return virtualFiles[key];
          }
        }
        return (origReadFileSync as (...a: unknown[]) => unknown).call(fs, p, ...rest);
      }) as typeof fs.readFileSync;

      // 1. UTF-8 BOM + inline comment + quotes
      virtualFiles = {
        '.env': `\uFEFF# Synthetic test env\nGEMINI_API_KEY="AQ.Ab8RN6TEST_LOCAL_ENV_0001" # comment\n`,
      };
      assert.equal(readKeyFromLocalEnvFiles(), 'AQ.Ab8RN6TEST_LOCAL_ENV_0001');

      // 2. Placeholder MY_GEMINI_API_KEY in .env falls through to bare key in .env.txt
      virtualFiles = {
        '.env': 'GEMINI_API_KEY=MY_GEMINI_API_KEY\n',
        '.env.txt': '  AIzaSyTEST_FALLBACK_ENV_TXT_0002  \n',
      };
      assert.equal(readKeyFromLocalEnvFiles(), 'AIzaSyTEST_FALLBACK_ENV_TXT_0002');

      // 3. No local env files -> returns empty string cleanly
      virtualFiles = {};
      assert.equal(readKeyFromLocalEnvFiles(), '');
    } finally {
      fs.existsSync = origExistsSync;
      fs.readFileSync = origReadFileSync;
      assertFileUntouched(envSnapshot);
      assertFileUntouched(envTxtSnapshot);
    }
  });

  it('HF03 reconciliation: persists stickyWorkingModel across calls, clears it on cooldown failure, and recovers to primary when cooldown expires', async () => {
    const clock = createMockClock(1_760_500_000_000);
    const scope = buildServiceScopeKey('developer_api', SYNTHETIC_DEV_KEY);
    const triedModels: string[] = [];

    let primaryShouldFail = true;
    let secondaryShouldFail = false;

    const client = makeMockSdkClient(async (req) => {
      triedModels.push(req.model);
      if (req.model === 'gemini-3-flash-preview' && primaryShouldFail) {
        throw { status: 429, message: 'RESOURCE_EXHAUSTED: rate limit hit' };
      }
      if (req.model === 'gemini-3.5-flash-lite' && secondaryShouldFail) {
        throw { status: 429, message: 'RESOURCE_EXHAUSTED: secondary rate limit hit' };
      }
      return { text: `ok:${req.model}` };
    });

    // Call 1: Primary fails (429 cooldown) -> falls back to secondary -> stickyWorkingModel becomes secondary
    const r1 = await generateWithModelFallback(client, {
      contents: 'c1',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    assert.equal(r1.text, 'ok:gemini-3.5-flash-lite');
    assert.equal(getAiEngineStateForTest(scope).stickyWorkingModel, 'gemini-3.5-flash-lite');
    assert.deepEqual(triedModels, ['gemini-3-flash-preview', 'gemini-3.5-flash-lite']);

    // Call 2: While primary is in cooldown, sticky secondary is called directly without retrying primary
    triedModels.length = 0;
    const r2 = await generateWithModelFallback(client, {
      contents: 'c2',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    assert.equal(r2.text, 'ok:gemini-3.5-flash-lite');
    assert.deepEqual(triedModels, ['gemini-3.5-flash-lite']);

    // Call 3: Secondary also hits 429 cooldown -> stickyWorkingModel MUST be cleared to null
    secondaryShouldFail = true;
    await assert.rejects(
      () =>
        generateWithModelFallback(client, {
          contents: 'c3',
          systemInstruction: 'sys',
          restApiKeyOverride: SYNTHETIC_DEV_KEY,
          nowFn: clock.now,
        }),
      (err: unknown) =>
        err instanceof GeminiEngineError ||
        (typeof err === 'object' && err !== null && (err as { status?: number }).status === 429)
    );
    assert.equal(getAiEngineStateForTest(scope).stickyWorkingModel, null);

    // Call 4: Advance clock past cooldown window, primary healthy -> recovers stickyWorkingModel to primary
    clock.advance(4_000_000);
    primaryShouldFail = false;
    secondaryShouldFail = false;
    triedModels.length = 0;
    const r4 = await generateWithModelFallback(client, {
      contents: 'c4',
      systemInstruction: 'sys',
      restApiKeyOverride: SYNTHETIC_DEV_KEY,
      nowFn: clock.now,
    });
    assert.equal(r4.text, 'ok:gemini-3-flash-preview');
    assert.equal(getAiEngineStateForTest(scope).stickyWorkingModel, 'gemini-3-flash-preview');
    assert.deepEqual(triedModels, ['gemini-3-flash-preview']);
  });

  it('negative control: confirms zero unauthorized external network attempts occurred across entire AI suite', () => {
    const metrics = getNetworkGuardMetrics();
    assert.equal(metrics.blockedExternalAttempts, 0);
    assert.equal(metrics.allowedLoopbackAttempts, 0);
  });
});
