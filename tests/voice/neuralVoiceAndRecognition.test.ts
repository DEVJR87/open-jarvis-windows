import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  BlockedExternalNetworkError,
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';

import {
  resolveRequestedEdgeNeuralVoice,
  getServerTtsCacheKey,
  getServerTtsRamCacheHit,
  storeServerTtsRamCache,
  clearServerTtsRamCache,
  synthesizeEdgeNeuralMp3,
} from '../../src/server/neuralTtsEngine.ts';
import {
  resolveCanonicalRequestedTtsVoiceId,
  resolveSafeFallbackEdgeVoiceId,
} from '../../src/server/auxiliaryHttpRoutes.ts';
import {
  DEFAULT_ELEVENLABS_CONFIG,
  canonicalizeTtsVoiceId,
  isEdgeFreeNeuralVoiceId,
  sanitizeElevenLabsApiKey,
  buildCacheKey,
  loadElevenLabsConfig,
  saveElevenLabsConfig,
} from '../../src/services/elevenLabsTts.ts';
import {
  normalizeVoiceNumericParam,
  normalizeVoiceModalConfig,
} from '../../src/components/ElevenLabsVoiceModal.tsx';
import {
  hasWakeWordPhonetic,
  extractCommandFromLastWakeWord,
  stripLeadingWakeWord,
  normalizeWakeWordCommand,
  checkIsEchoFromJarvisSpeakers,
} from '../../src/voice/wakeWordFilter.ts';
import {
  normalizeVoiceCommandPreservingTrailingWakeWord,
  isIncompleteVoiceCommandTail,
  recomposeVoiceFragmentWithActivePrefix,
} from '../../src/voice/useJarvisMicrophone.ts';
import {
  domCodeToWindowsVk,
  evaluateJarvisProcessTreeCleanup,
} from '../../src/server/globalPttEngine.ts';

describe('Block 3 — B04 & B05: Neural Voice (PT-PT / HF02) & Wake Word / PTT', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  after(() => {
    clearServerTtsRamCache();
    restoreNetworkGuard();
  });

  beforeEach(() => {
    clearServerTtsRamCache();
  });

  it('defaults neural voice canonically to Duarte Neural PT-PT and prevents silent fallback to Antonio PT-BR', () => {
    assert.equal(DEFAULT_ELEVENLABS_CONFIG.voiceId, 'edge_duarte_neural');
    assert.equal(canonicalizeTtsVoiceId(undefined), 'edge_duarte_neural');
    assert.equal(canonicalizeTtsVoiceId('pt-PT-DuarteNeural'), 'edge_duarte_neural');
    assert.equal(canonicalizeTtsVoiceId('pt-BR-AntonioNeural'), 'edge_antonio_neural');
    assert.equal(isEdgeFreeNeuralVoiceId('edge_duarte_neural'), true);
    assert.equal(isEdgeFreeNeuralVoiceId('custom_paid_voice_123'), false);

    const duarte = resolveRequestedEdgeNeuralVoice('edge_duarte_neural');
    assert.equal(duarte.canonicalVoiceId, 'edge_duarte_neural');
    assert.equal(duarte.edgeVoiceName, 'pt-PT-DuarteNeural');
    assert.equal(duarte.xmlLang, 'pt-PT');

    assert.equal(resolveCanonicalRequestedTtsVoiceId(''), 'edge_duarte_neural');
    assert.equal(resolveCanonicalRequestedTtsVoiceId('pt-PT-DuarteNeural'), 'edge_duarte_neural');

    const safeFallback = resolveSafeFallbackEdgeVoiceId({
      requestedVoiceId: 'edge_duarte_neural',
      requestedVoiceLocale: 'pt-PT',
    });
    assert.equal(safeFallback, 'edge_duarte_neural');
  });

  it('maintains voice-scoped server TTS RAM cache (>=200B guard) and client cache key separation', async () => {
    const keyDuarte = getServerTtsCacheKey('edge_duarte_neural', 'Box nesta volta.');
    const keyAntonio = getServerTtsCacheKey('edge_antonio_neural', 'Box nesta volta.');
    assert.notEqual(keyDuarte, keyAntonio);

    // Server TTS cache ignores tiny invalid buffers (<200 bytes) and stores valid audio buffers
    storeServerTtsRamCache(keyDuarte, Buffer.alloc(64, 0xaa));
    assert.equal(getServerTtsRamCacheHit(keyDuarte), undefined);

    const validPayload = Buffer.alloc(512, 0x55);
    storeServerTtsRamCache(keyDuarte, validPayload);
    assert.deepEqual(getServerTtsRamCacheHit(keyDuarte), validPayload);
    assert.equal(getServerTtsRamCacheHit(keyAntonio), undefined);

    const clientKey1 = await buildCacheKey('Box nesta volta.', {
      voiceId: 'edge_duarte_neural',
      modelId: 'eleven_flash_v2_5',
    });
    const clientKey2 = await buildCacheKey('Box nesta volta.', {
      voiceId: 'edge_antonio_neural',
      modelId: 'eleven_flash_v2_5',
    });
    assert.notEqual(clientKey1, clientKey2);
  });

  it('HF02 Regression Shield: normalizes missing/undefined style, stability, and similarityBoost without toFixed crash', () => {
    assert.equal(normalizeVoiceNumericParam(undefined, 0.25), 0.25);
    assert.equal(normalizeVoiceNumericParam(null, 0.25), 0.25);
    assert.equal(normalizeVoiceNumericParam(Number.NaN, 0.25), 0.25);
    assert.equal(normalizeVoiceNumericParam('', 0.25), 0.25);
    assert.equal(normalizeVoiceNumericParam(0, 0.25), 0);
    assert.equal(normalizeVoiceNumericParam(1.8, 0.25), 1);
    assert.equal(normalizeVoiceNumericParam(-0.4, 0.25), 0);

    // Simulates legacy persisted Windows config lacking `style` (root cause of HF02 crash)
    const legacyConfig = {
      enabled: true,
      apiKey: '',
      voiceId: 'edge_duarte_neural',
      voiceName: 'Duarte Neural',
      modelId: 'eleven_flash_v2_5',
      stability: 0.55,
      similarityBoost: 0.8,
      style: undefined,
      useSpeakerBoost: true,
    } as unknown as Partial<typeof DEFAULT_ELEVENLABS_CONFIG>;

    const normalized = normalizeVoiceModalConfig(legacyConfig);
    assert.equal(typeof normalized.style, 'number');
    assert.equal(normalized.style.toFixed(2), '0.25');
    assert.equal(normalized.stability.toFixed(2), '0.55');
    assert.equal(normalized.similarityBoost.toFixed(2), '0.80');
    assert.equal(sanitizeElevenLabsApiKey('  sk_test_\r\n12345  '), 'sk_test_12345');

    const store = new Map<string, string>();
    const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
    (globalThis as unknown as { localStorage: Partial<Storage> }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    try {
      saveElevenLabsConfig(normalized);
      const loaded = loadElevenLabsConfig();
      assert.equal(loaded.voiceId, 'edge_duarte_neural');
      assert.equal(loaded.style, 0.25);
    } finally {
      (globalThis as unknown as { localStorage?: Storage }).localStorage = prevStorage;
    }
  });

  it('negative control: blocks real Edge Neural TTS https.request upgrade under strict networkGuard', async () => {
    resetNetworkGuardCounters();
    await assert.rejects(
      () => synthesizeEdgeNeuralMp3('Teste offline sem rede', 'edge_duarte_neural'),
      (err: unknown) => err instanceof BlockedExternalNetworkError || /STARK_NETWORK_GUARD/.test(String(err))
    );
    assert.ok(getNetworkGuardMetrics().blockedExternalAttempts >= 1);
    resetNetworkGuardCounters();
  });

  it('detects PT-PT/PT-BR wake word homophones, extracts trailing commands, and filters speaker echo', () => {
    assert.equal(hasWakeWordPhonetic('Jarvis abre o Spotify'), true);
    assert.equal(hasWakeWordPhonetic('Já viste que horas são?'), true);
    assert.equal(hasWakeWordPhonetic('Chaves mete o volume a 50'), true);
    assert.equal(hasWakeWordPhonetic('A telemetria está boa hoje'), false);

    assert.equal(stripLeadingWakeWord('Jarvis, que horas são?'), 'que horas são?');
    const extracted = extractCommandFromLastWakeWord('texto antes Jarvis qual o gap para a frente');
    assert.match(extracted.toLowerCase(), /qual o gap para a frente/);
    assert.equal(normalizeWakeWordCommand('Jarvis abre o Discord'), 'Jarvis, abre o Discord');

    const nowMs = 1_760_000_000_000;
    const isEcho = checkIsEchoFromJarvisSpeakers(
      'os pneus medios estao a quarenta por cento de desgaste',
      'Os pneus médios estão a quarenta por cento de desgaste.',
      true,
      nowMs
    );
    assert.equal(isEcho, true);

    const notEcho = checkIsEchoFromJarvisSpeakers(
      'Jarvis fecha o Spotify agora',
      'Os pneus médios estão a quarenta por cento de desgaste.',
      false,
      nowMs - 60_000
    );
    assert.equal(notEcho, false);
  });

  it('recomposes fragmented wake commands and maps DOM keys to Windows VK codes safely', () => {
    const preserved = normalizeVoiceCommandPreservingTrailingWakeWord('abre o Spotify Jarvis');
    assert.ok(preserved.toLowerCase().includes('abre o spotify'));

    assert.equal(isIncompleteVoiceCommandTail('abre o'), true);
    assert.equal(isIncompleteVoiceCommandTail('abre o Spotify agora'), false);

    const recomposed = recomposeVoiceFragmentWithActivePrefix({
      accumulatedFinal: '',
      incomingFragment: 'Spotify',
      activeIncompletePrefix: {
        text: 'Jarvis, abre o',
        timestampMs: 1_500,
      },
      nowMs: 1_800,
      activeConversationUntilMs: 5_000,
      wakeWordOnly: true,
    });
    assert.match(recomposed.toLowerCase(), /abre o spotify/);

    assert.equal(domCodeToWindowsVk('KeyV'), 0x56);
    assert.equal(domCodeToWindowsVk('Space'), 0x20);
    assert.equal(domCodeToWindowsVk('F13'), 0x7c);

    // Process tree cleanup must NEVER target unrelated Windows processes or self
    const cleanup = evaluateJarvisProcessTreeCleanup({
      cwdPath: 'C:\\open-jarvis-windows',
      savedPid: 1050,
      selfPid: 1000,
      processes: [
        { processId: 1000, parentProcessId: 500, name: 'node.exe', commandLine: 'tsx server.ts' },
        {
          processId: 1050,
          parentProcessId: 1000,
          name: 'powershell.exe',
          commandLine: 'powershell -EncodedCommand StarkGlobalPttWorker',
        },
        { processId: 2222, parentProcessId: 4, name: 'explorer.exe', commandLine: 'C:\\Windows\\explorer.exe' },
      ],
    });
    const allTerminated = [
      ...cleanup.verifiedNodePids,
      ...cleanup.verifiedChildPids,
      ...cleanup.verifiedAncestralCmdPids,
      ...cleanup.verifiedStaleJarvisEdgePids,
    ];
    assert.equal(allTerminated.includes(2222), false);
    assert.equal(allTerminated.includes(1000), false);
  });
});
