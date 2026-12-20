import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';
import {
  createIsolatedTempDir,
  captureFileDigestSnapshot,
  assertFileUntouched,
  type FileDigestSnapshot,
} from '../helpers/tempDir.ts';

import {
  computeMemoryStructuralFingerprint,
  inspectRawMemoryFileBuffer,
  atomicWriteVerifiedBufferToFile,
  createVerifiedMemoryBackup,
  rotateVerifiedMemoryBackups,
  issueStateHydrationToken,
  verifyStateHydrationToken,
} from '../../src/server/memoryVaultAndDiskState.ts';

import {
  hasForbiddenSecretInPreferencesPayload,
  sanitizePersistedPreferences,
  resolveSafeMicrophoneDeviceId,
  reconcileClientStateOnHttp409,
  reconcileUserPreferences3Way,
  hydrateAuthoritativeClientCollections,
  getDefaultPersistedUserPreferences,
  type PersistedUserPreferences,
} from '../../src/server/stateReconciliation.ts';

function buildValidMemoryPayload(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    version: 3,
    stateRevision: 7,
    updatedAt: '2026-12-18T00:00:00.000Z',
    memories: [
      {
        id: 'mem-1',
        categoria: 'Tratamento',
        fatoOuRegra: 'Tratar o utilizador por senhor.',
        learnedAt: '2026-12-18T00:00:00.000Z',
      },
    ],
    tasks: [{ id: 'task-1', title: 'Verificar telemetria F1', completed: false }],
    timers: [],
    items: [],
    preferences: getDefaultPersistedUserPreferences(),
    ...overrides,
  };
}

describe('Block 3 — B03 & B17: Memory Vault Isolation & State Reconciliation', () => {
  let realMemorySnapshot: FileDigestSnapshot;

  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
    realMemorySnapshot = captureFileDigestSnapshot(path.resolve(process.cwd(), 'jarvis-memory.json'));
  });

  after(() => {
    assertFileUntouched(realMemorySnapshot);
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('performs atomic verified writes, backup creation, and backup rotation strictly inside isolated tempDir', () => {
    const temp = createIsolatedTempDir('stark-mem-vault-');
    try {
      const targetFile = temp.filePath('isolated-jarvis-memory.json');
      const backupDir = temp.filePath('backups');
      fs.mkdirSync(backupDir, { recursive: true });

      const payloadBuf = Buffer.from(JSON.stringify(buildValidMemoryPayload(), null, 2), 'utf8');
      const writeResult = atomicWriteVerifiedBufferToFile(payloadBuf, targetFile, true);
      assert.equal(writeResult.ok, true);
      assert.ok(writeResult.sha256 && writeResult.sha256.length === 64);
      assert.equal(fs.existsSync(targetFile), true);

      const inspected = inspectRawMemoryFileBuffer(fs.readFileSync(targetFile));
      assert.equal(inspected.valid, true);
      assert.equal(inspected.reason, 'OK');
      assert.ok(inspected.parsed);

      const fpA = computeMemoryStructuralFingerprint(inspected.parsed!);
      const fpB = computeMemoryStructuralFingerprint(inspected.parsed!);
      assert.equal(fpA, fpB);

      // Create verified backup inside isolated customLocalAppData tempDir
      const isolatedLocalAppData = temp.filePath('local-appdata');
      fs.mkdirSync(isolatedLocalAppData, { recursive: true });
      const b1 = createVerifiedMemoryBackup(targetFile, {
        customLocalAppData: isolatedLocalAppData,
        maxRetainedBackups: 3,
      });
      assert.equal(b1.ok, true);
      assert.ok(b1.backupPath && fs.existsSync(b1.backupPath));

      assert.ok(inspected.hash12);
      for (let i = 0; i < 5; i++) {
        const extraPath = path.join(backupDir, `jarvis-memory.backup-${1760000000000 + i * 1000}-${inspected.hash12}.json`);
        fs.writeFileSync(extraPath, payloadBuf);
      }

      rotateVerifiedMemoryBackups(backupDir, 3);
      const remaining = fs.readdirSync(backupDir).filter((f) => f.endsWith('.json'));
      assert.equal(remaining.length, 3, `Expected 3 backups after rotation, found ${remaining.length}`);
    } finally {
      temp.cleanup();
    }
  });

  it('detects corrupted JSON, truncated buffers, and rejects invalid overwrite when valid content is required', () => {
    const corrupted = inspectRawMemoryFileBuffer(Buffer.from('{"memories": [truncated', 'utf8'));
    assert.equal(corrupted.valid, false);
    assert.equal(corrupted.reason, 'CORRUPT_JSON');

    const emptyJson = inspectRawMemoryFileBuffer(Buffer.from('{}', 'utf8'));
    assert.equal(emptyJson.valid, false);

    const temp = createIsolatedTempDir('stark-mem-corrupt-');
    try {
      const targetFile = temp.filePath('isolated-memory.json');
      const badWrite = atomicWriteVerifiedBufferToFile(Buffer.from('not-json', 'utf8'), targetFile, true);
      assert.equal(badWrite.ok, false);
      assert.equal(fs.existsSync(targetFile), false);
    } finally {
      temp.cleanup();
    }
  });

  it('issues and verifies HMAC state hydration tokens and rejects tampered or stale-instance tokens', () => {
    const secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
    const token = issueStateHydrationToken(12, 'abcdef0123456789', 'boot-instance-1', secret);
    assert.equal(typeof token, 'string');
    assert.ok(token.startsWith('v5b3b2.'));

    const verified = verifyStateHydrationToken(token, 'boot-instance-1', secret);
    assert.equal(verified.valid, true);
    assert.equal(verified.revision, 12);

    const wrongInstance = verifyStateHydrationToken(token, 'different-boot-instance', secret);
    assert.equal(wrongInstance.valid, false);
    assert.equal(wrongInstance.reason, 'STALE_SERVER_INSTANCE');

    const tampered = verifyStateHydrationToken(`${token}00`, 'boot-instance-1', secret);
    assert.equal(tampered.valid, false);
  });

  it('blocks forbidden secret keys/values in preferences payloads and sanitizes theme & mic settings', () => {
    assert.equal(
      hasForbiddenSecretInPreferencesPayload({
        hudTheme: 'cyan',
        apiKey: 'AIzaSyFAKE_SECRET_1234567890',
      }),
      true
    );
    assert.equal(
      hasForbiddenSecretInPreferencesPayload({
        hudTheme: 'cyan',
        voiceProfile: { voiceName: 'sk_1234567890abcdef1234567890abcdef' },
      }),
      true
    );
    assert.equal(
      hasForbiddenSecretInPreferencesPayload({
        hudTheme: 'gold',
        voiceProfile: { voiceId: 'edge_duarte_neural', enabled: true },
      }),
      false
    );

    const sanitized = sanitizePersistedPreferences({
      hudTheme: 'invalid_theme' as unknown as PersistedUserPreferences['hudTheme'],
      voiceProfile: {
        voiceId: 'edge_duarte_neural',
        stability: 99,
        similarityBoost: -5,
        style: 0.4,
      },
    });
    assert.ok(sanitized);
    assert.equal(sanitized.hudTheme, 'cyan');
    assert.equal(sanitized.voiceProfile?.stability, 1);
    assert.equal(sanitized.voiceProfile?.similarityBoost, 0);
    assert.equal(sanitized.voiceProfile?.style, 0.4);

    const keptMic = resolveSafeMicrophoneDeviceId('mic-usb-1', [{ deviceId: 'mic-usb-1' }, { deviceId: 'mic-2' }]);
    assert.equal(keptMic.effectiveDeviceId, 'mic-usb-1');
    assert.equal(keptMic.fellBackToDefault, false);

    const missingMic = resolveSafeMicrophoneDeviceId('missing-mic', [{ deviceId: 'mic-2' }]);
    assert.equal(missingMic.fellBackToDefault, true);
  });

  it('reconciles 3-way user preferences and HTTP 409 conflicts without silently overwriting dirty local collections', () => {
    const base = getDefaultPersistedUserPreferences();
    const local: PersistedUserPreferences = {
      ...base,
      hudTheme: 'gold',
    };
    const server: PersistedUserPreferences = {
      ...base,
      pttKeyCode: 'KeyV',
    };

    const merged = reconcileUserPreferences3Way({
      basePrefs: base,
      localPrefs: local,
      serverPrefs: server,
      isDirtyFlag: true,
      sameRevisionAsBase: false,
    });
    assert.equal(merged.reconciled?.hudTheme, 'gold');
    assert.equal(merged.reconciled?.pttKeyCode, 'KeyV');

    const baseMemories = [{ id: 'm1', content: 'Regra A' }];
    const baseTasks = [{ id: 't1', title: 'Tarefa 1', completed: false }];
    const conflictResult = reconcileClientStateOnHttp409({
      baseline: {
        stateRevision: 5,
        hydrationToken: 'tok-5',
        memoriesJson: JSON.stringify(baseMemories),
        tasksJson: JSON.stringify(baseTasks),
        timersJson: '[]',
        customItemsJson: '[]',
        preferencesJson: JSON.stringify(base),
      },
      localCurrent: {
        memories: [...baseMemories, { id: 'm-local', content: 'Regra Local Nova' }],
        tasks: baseTasks,
        timers: [],
        customItems: [],
        preferences: local,
      },
      serverCurrent: {
        stateRevision: 6,
        hydrationToken: 'tok-6',
        memories: [...baseMemories, { id: 'm-server', content: 'Regra Servidor Nova' }],
        tasks: [{ id: 't1', title: 'Tarefa 1', completed: true }],
        timers: [],
        customItems: [],
        preferences: server,
      },
    });

    assert.equal(conflictResult.hasPendingLocalChanges, true);
    assert.equal(conflictResult.syncPausedByConflict, true);
    assert.equal(conflictResult.dirtyCollections.memories, true);
    assert.equal(conflictResult.dirtyCollections.tasks, false);
    // Clean collection (tasks) adopts server update; dirty collection (memories) preserves local pending work
    assert.equal(conflictResult.nextTasks[0].completed, true);
    assert.equal(conflictResult.nextMemories.some((m) => m.id === 'm-local'), true);
  });

  it('hydrates authoritative server collections over stale localStorage fallback', () => {
    const hydrated = hydrateAuthoritativeClientCollections({
      serverState: {
        stateRevision: 9,
        memories: [{ id: 'auth-1', fatoOuRegra: 'Regra oficial do servidor' }],
        tasks: [{ id: 'task-auth', title: 'Oficial', completed: false }],
        timers: [],
        items: [],
        preferences: getDefaultPersistedUserPreferences(),
      },
      localStorageFallback: {
        memories: [{ id: 'stale-local', fatoOuRegra: 'old' }],
        tasks: [],
        timers: [],
        items: [],
      },
      defaultCatalogItems: [],
    });
    assert.equal(hydrated.authoritativeFromServer, true);
    assert.equal(hydrated.memories.length, 1);
    assert.equal(hydrated.memories[0].id, 'auth-1');
    assert.equal(hydrated.tasks[0].id, 'task-auth');
  });
});
