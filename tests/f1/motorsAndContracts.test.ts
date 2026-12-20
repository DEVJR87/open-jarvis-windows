import { describe, it, before, after, beforeEach } from 'node:test';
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
  withIsolatedEnv,
  type IsolatedTempDir,
} from '../helpers/tempDir.ts';
import {
  createSimulatedF1OverlayWorkerHarness,
  type SimulatedF1OverlayWorkerHarness,
} from '../helpers/f1OverlayWorkerMock.ts';

import {
  analyzeF1MarshalZoneSectors,
  evaluateF1RaceControlIntelligence,
} from '../../src/server/raceControlIntelligence.ts';
import {
  evaluateRadioArbiterAdmission,
  registerRadioAlertQueued,
  transitionRadioAlertServerState,
  confirmRadioAlertClientDelivery,
  getRadioArbiterStats,
  resetRadioArbiterState,
} from '../../src/server/radioArbiter.ts';
import {
  classifyStintAdvisorQueryPt,
  resetStintAdvisorForSessionChange,
  getStintAdvisorSampleCounts,
} from '../../src/server/stintAdvisorEngine.ts';
import { formatVirtualSecPt } from '../../src/server/raceStrategyEngine.ts';
import {
  evaluateMechanicalSafety,
  evaluateEffectiveCombatAuthorization,
  type F1MechanicalSafetyInput,
} from '../../src/server/mechanicalSafetyEngine.ts';
import {
  isOpponentWatchCreationIntent,
  isOpponentWatchListRequest,
  isOpponentWatchCancelRequest,
  resetOpponentWatchesForSessionChange,
  getActiveOpponentWatchCount,
} from '../../src/server/opponentWatchEngine.ts';
import {
  resetF1TrackMapState,
  ingestF1TrackMapSample,
  buildF1TrackMapSnapshot,
  handleF1TrackMapFlashback,
} from '../../src/server/f1TrackMapEngine.ts';
import {
  sanitizeF1OverlayConfigPatch,
  buildReadOnlyF1OverlayTelemetrySnapshot,
  buildF1OverlaySpawnArgs,
  parseAndValidatePersistedF1OverlayConfig,
  matchF1OverlayVoiceCommand,
  buildAuthoritativeF1OverlayStateContextForLlm,
  readF1OverlayPersistedConfig,
  starkF1OverlayManager,
  setF1OverlayTestMock,
  StarkF1OverlayManager,
  F1OverlayIsolationViolationError,
  F1_OVERLAY_MIN_SCALE,
  F1_OVERLAY_MAX_SCALE,
  F1_OVERLAY_PERSISTENCE_FILENAME,
  type F1OverlayConfig,
} from '../../src/server/f1OverlayEngine.ts';
import type {
  F1CarMotionRecord,
  F1CarLapDataRecord,
} from '../../src/server/f1TelemetryEngine.ts';

describe('Block 4 — F1 Race Control, Radio Arbiter, Strategy, Mechanical Safety, Track Map & Overlay Contracts', () => {
  let overlayTempDir: IsolatedTempDir;
  let workerHarness: SimulatedF1OverlayWorkerHarness;

  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
    resetRadioArbiterState();
    resetF1TrackMapState('test_init');
    resetOpponentWatchesForSessionChange('test_init');
    resetStintAdvisorForSessionChange();
    overlayTempDir = createIsolatedTempDir('stark-f1-overlay-test-');
    workerHarness = createSimulatedF1OverlayWorkerHarness();
    setF1OverlayTestMock({
      supported: true,
      spawnWorker: workerHarness.spawner,
      persistenceLocalAppDataOverride: overlayTempDir.dir,
      enablePersistenceForTest: false,
      disableRealPersistedReads: true,
    });
  });

  beforeEach(() => {
    workerHarness.reset();
    setF1OverlayTestMock({
      supported: true,
      spawnWorker: workerHarness.spawner,
      persistenceLocalAppDataOverride: overlayTempDir.dir,
      enablePersistenceForTest: false,
      disableRealPersistedReads: true,
    });
  });

  after(() => {
    setF1OverlayTestMock(null);
    workerHarness.disposeAll();
    overlayTempDir.cleanup();
    resetRadioArbiterState();
    resetF1TrackMapState('test_cleanup');
    resetOpponentWatchesForSessionChange('test_cleanup');
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('evaluates Race Control Intelligence & Marshal Zone sectors accurately for Yellow, SC, and Red Flag', () => {
    const sectors = analyzeF1MarshalZoneSectors({
      sessionFresh: true,
      lapFresh: true,
      carStatusFresh: true,
      marshalZones: [
        { zoneStart: 0.0, zoneFlag: 1 },
        { zoneStart: 0.4, zoneFlag: 3 }, // yellow in sector 2
        { zoneStart: 0.75, zoneFlag: 1 },
      ],
      trackLength: 5412,
      playerLapDistance: 2435, // ~0.45 -> sector 2
      playerSectorZeroBased: 1,
      vehicleFiaFlags: 3,
      vehicleFiaFlagSessionCoherent: true,
      playerInLocalYellowZone: true,
    });
    assert.equal(sectors.yellowZoneCount, 1);
    assert.deepEqual(sectors.yellowSectors, [2]);
    assert.equal(sectors.playerInYellowZone, true);
    assert.equal(sectors.playerInYellowSector, true);

    const rcRed = evaluateF1RaceControlIntelligence({
      canonicalState: 'RED_FLAG',
      sessionLifecycleState: 'ACTIVE',
      playerResultStatus: 2,
      safetyCarStatus: 0,
      scarSafetyCarType: null,
      scarEventType: null,
      restartPending: false,
      redFlagActive: true,
      raceStateInvalidatedByFlashback: false,
      scarContradictionActive: false,
      sessionFresh: true,
      lapFresh: true,
      carStatusFresh: true,
      carDamageFresh: true,
      vehicleFiaFlags: 4,
      vehicleFiaFlagSessionCoherent: true,
      marshalZones: [],
      trackLength: 5412,
      playerLapDistance: 1200,
      playerSectorZeroBased: 0,
      playerInLocalYellowZone: false,
      lastConfirmedRestartAtMs: 0,
      nowMs: 1_760_000_000_000,
      pitStatus: 0,
      maxTyreWear: 22,
      tyresAgeLaps: 5,
      remainingLaps: 15,
      fuelRemainingLaps: 16,
      unservedDriveThroughPens: 0,
      unservedStopGoPens: 0,
      penaltiesSec: 0,
      repairableMechanicalIssuesPt: [],
      criticalMechanicalRisk: false,
      combatStrategyAuthorized: false,
      raceControlCombatAuthorized: false,
      mechanicalCombatAuthorized: true,
      drsOffensiveAuthorized: false,
      ersOffensiveAuthorized: false,
    });
    assert.equal(rcRed.canonicalState, 'RED_FLAG');
    assert.equal(rcRed.detailedState, 'RED_FLAG');
    assert.equal(rcRed.combatStrategyAuthorized, false);
    assert.equal(rcRed.isNeutralized, true);
  });

  it('enforces Radio Arbiter priorities, cooldown suppression, queueing, and client ACK reconciliation', () => {
    resetRadioArbiterState();
    const nowMs = 1_760_000_100_000;
    const serverGen = 'gen-test-1';
    const sessionUID = '10001';

    const adm1 = evaluateRadioArbiterAdmission({
      text: 'Desgaste elevado nos pneus traseiros.',
      priority: 1,
      category: 'tactical',
      isTerminalSummary: false,
      hasStructuralAlertId: false,
      allowVerifiedRepeat: false,
      nowMs,
      currentLap: 12,
      existingQueueMaxTier: 0,
    });
    assert.equal(adm1.admitted, true);
    assert.equal(adm1.topic, 'tyre_wear');

    const rec = registerRadioAlertQueued({
      alertId: 'alert-tyre-1',
      sessionUID,
      serverGenerationId: serverGen,
      queueEpoch: 1,
      category: 'tactical',
      tier: adm1.tier,
      topic: adm1.topic,
      nowMs,
    });
    assert.equal(rec.alertId, 'alert-tyre-1');
    assert.equal(rec.state, 'QUEUED');

    transitionRadioAlertServerState('alert-tyre-1', 'EXTRACTED', nowMs + 100, undefined, 'client-A');

    // Wrong clientSessionId must be rejected (Modelo B ownership)
    const rogueAck = confirmRadioAlertClientDelivery(
      {
        alertId: 'alert-tyre-1',
        sessionUID,
        serverGenerationId: serverGen,
        state: 'PLAYED',
        nowMs: nowMs + 300,
        clientSessionId: 'client-ROGUE',
      },
      serverGen,
      sessionUID
    );
    assert.equal(rogueAck.accepted, false);
    assert.equal(rogueAck.reason, 'client_session_mismatch');

    // Owner clientSessionId succeeds
    const ownerAck = confirmRadioAlertClientDelivery(
      {
        alertId: 'alert-tyre-1',
        sessionUID,
        serverGenerationId: serverGen,
        state: 'PLAYED',
        nowMs: nowMs + 400,
        clientSessionId: 'client-A',
      },
      serverGen,
      sessionUID
    );
    assert.equal(ownerAck.accepted, true);
    assert.equal(ownerAck.record?.state, 'PLAYED');

    // Immediate duplicate on same topic within smart-silence cooldown is suppressed
    const dupAdm = evaluateRadioArbiterAdmission({
      text: 'Desgaste elevado nos pneus traseiros.',
      priority: 1,
      category: 'tactical',
      isTerminalSummary: false,
      hasStructuralAlertId: false,
      allowVerifiedRepeat: false,
      nowMs: nowMs + 1000,
      currentLap: 12,
      existingQueueMaxTier: 0,
    });
    assert.equal(dupAdm.admitted, false);
    assert.match(String(dupAdm.reason), /smart_silence_cooldown/);

    const stats = getRadioArbiterStats(nowMs + 1200);
    assert.ok(stats.suppressedBySmartSilence >= 1);
    assert.ok(stats.clientAcksAccepted >= 1);
  });

  it('evaluates Mechanical Safety critical damage/puncture and blocks unsafe combat authorization', () => {
    const criticalInput: F1MechanicalSafetyInput = {
      hasCarDamagePacket: true,
      carDamageFresh: true,
      carDamageInvalidatedByFlashback: false,
      carDamageFullLayoutAvailable: true,
      pendingCollisionInspection: false,
      collisionTimedOutUnresolved: false,
      pitStatus: 0,
      tyresWear: { rl: 92, rr: 35, fl: 34, fr: 36 },
      tyresDamage: { rl: 94, rr: 10, fl: 12, fr: 11 },
      brakesDamage: { rl: 10, rr: 10, fl: 10, fr: 10 },
      tyreBlisters: { rl: 0, rr: 0, fl: 0, fr: 0 },
      frontLeftWingDamage: 65,
      frontRightWingDamage: 10,
      rearWingDamage: 0,
      floorDamage: 5,
      diffuserDamage: 0,
      sidepodDamage: 0,
      drsFault: 0,
      ersFault: 0,
      gearBoxDamage: 12,
      engineDamage: 15,
      engineMGUHWear: 10,
      engineESWear: 10,
      engineCEWear: 10,
      engineICEWear: 10,
      engineMGUKWear: 10,
      engineTCWear: 10,
      engineBlown: 0,
      engineSeized: 0,
      hasFreshCarTelemetry: true,
      engineTempC: 105,
    };

    const mech = evaluateMechanicalSafety(criticalInput);
    assert.equal(mech.status, 'CRITICAL');
    assert.equal(mech.pitUrgent, true);
    assert.equal(mech.mechanicalCombatAuthorized, false);

    // Even when Race Control is GREEN (authorized), mechanical CRITICAL blocks effective combat
    const combatAuth = evaluateEffectiveCombatAuthorization('GREEN', true, mech);
    assert.equal(combatAuth.effectiveCombatAuthorized, false);
    assert.equal(combatAuth.blockSource, 'mechanical');
  });

  it('validates Stint Advisor query classification, Virtual Strategy formatting, and Opponent Watch intents', () => {
    assert.equal(classifyStintAdvisorQueryPt('quantas voltas aguentam os pneus?'), 'tyre_life');
    assert.equal(classifyStintAdvisorQueryPt('precisamos de poupar combustível?'), 'fuel_saving_or_finish');
    assert.equal(classifyStintAdvisorQueryPt('devemos poupar ers?'), 'ers_conserve');
    assert.equal(classifyStintAdvisorQueryPt('quando devemos entrar nas boxes?'), 'pit_timing');
    assert.equal(classifyStintAdvisorQueryPt('qual é a previsão do tempo em Lisboa?'), null);

    const counts = getStintAdvisorSampleCounts();
    assert.equal(counts.tyreSamples, 0);
    assert.equal(counts.fuelSamples, 0);

    assert.match(formatVirtualSecPt(1.45), /1[.,]45/);

    assert.equal(isOpponentWatchCreationIntent('avisa-me quando o Verstappen for às boxes'), true);
    assert.equal(isOpponentWatchListRequest('quais são as monitorizações ativas?'), true);
    const cancelRes = isOpponentWatchCancelRequest('cancela todas as monitorizações');
    assert.equal(cancelRes.isCancel, true);
    assert.equal(cancelRes.cancelAll, true);
    assert.equal(getActiveOpponentWatchCount(), 0);
  });

  it('ingests F1 Track Map samples, builds valid snapshot, and invalidates cleanly on Flashback', () => {
    resetF1TrackMapState('unit_test');
    const sessionUID = '555666777';
    let nowMs = 1_760_000_300_000;

    const radiusM = 500;
    const trackLength = Math.round(2 * Math.PI * radiusM); // 3142 m
    let acceptedCount = 0;

    for (let i = 1; i <= 60; i++) {
      const lapDistance = i * 4; // 4 m per 66 ms (~60 m/s = 216 km/h)
      const angle = lapDistance / radiusM;
      const frame = i;
      const sessionTime = i * 0.066;
      const sampleMs = (nowMs += 66);

      const motion: F1CarMotionRecord = {
        carIdx: 0,
        worldPositionX: Math.cos(angle) * radiusM,
        worldPositionY: 0,
        worldPositionZ: Math.sin(angle) * radiusM,
        worldVelocityX: -Math.sin(angle) * 60,
        worldVelocityY: 0,
        worldVelocityZ: Math.cos(angle) * 60,
        worldForwardDirX: 1,
        worldForwardDirY: 0,
        worldForwardDirZ: 0,
        worldRightDirX: 0,
        worldRightDirY: 0,
        worldRightDirZ: 1,
        gForceLateral: 0,
        gForceLongitudinal: 0,
        gForceVertical: 1,
        yaw: angle,
        pitch: 0,
        roll: 0,
        sessionUID,
        overallFrameIdentifier: frame,
        frameIdentifier: frame,
        sessionTime,
        receivedAtMs: sampleMs,
      };

      const lap: F1CarLapDataRecord = {
        carIdx: 0,
        lapDistance,
        totalDistance: lapDistance,
        carPosition: 1,
        currentLapNum: 1,
        pitStatus: 0,
        numPitStops: 0,
        sector: 0,
        currentLapInvalid: 0,
        driverStatus: 4, // on track
        resultStatus: 2, // active
        deltaToCarInFrontMs: null,
        deltaToCarAheadSec: null,
        deltaToRaceLeaderMs: 0,
        deltaToRaceLeaderSec: 0,
        penaltiesAvailable: true,
        penaltiesSec: 0,
        totalWarnings: 0,
        cornerWarnings: 0,
        unservedDriveThroughPens: 0,
        unservedStopGoPens: 0,
        pitStopShouldServePen: 0,
        sessionUID,
        overallFrameIdentifier: frame,
        frameIdentifier: frame,
        sessionTime,
        receivedAtMs: sampleMs,
      };

      const res = ingestF1TrackMapSample({
        packetFormat: 2026,
        sessionUID,
        trackId: 3,
        trackLength,
        sessionType: 15,
        playerCarIndex: 0,
        motion,
        lap,
        nowMs: sampleMs,
      });
      if (res.accepted) acceptedCount++;
    }

    assert.ok(acceptedCount >= 40, `Expected >=40 accepted track map samples, got ${acceptedCount}`);
    const snap = buildF1TrackMapSnapshot(nowMs + 50);
    assert.ok(snap);
    assert.equal(snap.trackId, 3);
    assert.ok(snap.observedBuckets >= 35, `Expected >=35 observed buckets before FLBK, got ${snap.observedBuckets}`);
    const preFlbkPending = snap.freshness.pendingLapBuckets;
    assert.ok(preFlbkPending >= 35);

    // Rewind to target frame 10 at overall frame 65: buckets recorded at frame >= 10 MUST be pruned!
    handleF1TrackMapFlashback(65, 10);
    const postFlbk = buildF1TrackMapSnapshot(nowMs + 120);
    assert.ok(postFlbk);
    assert.ok(
      postFlbk.freshness.pendingLapBuckets < preFlbkPending,
      `Expected FLBK to strictly prune pendingLapBuckets (${postFlbk.freshness.pendingLapBuckets} < ${preFlbkPending})`
    );
    assert.ok(
      postFlbk.freshness.pendingLapBuckets <= 12,
      `Expected <=12 surviving buckets before target frame 10, got ${postFlbk.freshness.pendingLapBuckets}`
    );

    // A stale pre-flashback sample (overallFrame 60 < flashbackMinOverallFrame 65) MUST be rejected
    const staleMotion: F1CarMotionRecord = {
      carIdx: 0,
      worldPositionX: Math.cos(40 / radiusM) * radiusM,
      worldPositionY: 0,
      worldPositionZ: Math.sin(40 / radiusM) * radiusM,
      worldVelocityX: -Math.sin(40 / radiusM) * 60,
      worldVelocityY: 0,
      worldVelocityZ: Math.cos(40 / radiusM) * 60,
      worldForwardDirX: 1,
      worldForwardDirY: 0,
      worldForwardDirZ: 0,
      worldRightDirX: 0,
      worldRightDirY: 0,
      worldRightDirZ: 1,
      gForceLateral: 0,
      gForceLongitudinal: 0,
      gForceVertical: 1,
      yaw: 0.1,
      pitch: 0,
      roll: 0,
      sessionUID,
      overallFrameIdentifier: 60,
      frameIdentifier: 12,
      sessionTime: 0.8,
      receivedAtMs: nowMs + 150,
    };
    const staleLap: F1CarLapDataRecord = {
      carIdx: 0,
      lapDistance: 44,
      totalDistance: 44,
      carPosition: 1,
      currentLapNum: 1,
      pitStatus: 0,
      numPitStops: 0,
      sector: 0,
      currentLapInvalid: 0,
      driverStatus: 4,
      resultStatus: 2,
      deltaToCarInFrontMs: null,
      deltaToCarAheadSec: null,
      deltaToRaceLeaderMs: 0,
      deltaToRaceLeaderSec: 0,
      penaltiesAvailable: true,
      penaltiesSec: 0,
      totalWarnings: 0,
      cornerWarnings: 0,
      unservedDriveThroughPens: 0,
      unservedStopGoPens: 0,
      pitStopShouldServePen: 0,
      sessionUID,
      overallFrameIdentifier: 60,
      frameIdentifier: 12,
      sessionTime: 0.8,
      receivedAtMs: nowMs + 150,
    };
    const staleReject = ingestF1TrackMapSample({
      packetFormat: 2026,
      sessionUID,
      trackId: 3,
      trackLength,
      sessionType: 15,
      playerCarIndex: 0,
      motion: staleMotion,
      lap: staleLap,
      nowMs: nowMs + 150,
    });
    assert.equal(staleReject.accepted, false);
    assert.equal(staleReject.reason, 'pre_flashback_packet');
  });

  it('enforces WPF F1 Overlay contracts (config patch clamping, persisted JSON validation, spawn args, voice commands, read-only snapshot)', () => {
    const baseCfg: F1OverlayConfig = {
      enabled: false,
      mode: 'race',
      theme: 'cyan',
      locked: true,
      opacity: 0.9,
      scale: 1.0,
      x: 40,
      y: 40,
      customWidth: null,
      customHeight: null,
      autoHideWhenInactive: false,
      ecoMode: true,
    };

    const patch = sanitizeF1OverlayConfigPatch(baseCfg, {
      mode: 'engineer',
      scale: 9.9, // must clamp to F1_OVERLAY_MAX_SCALE
      theme: 'gold',
      opacity: 0.9,
      locked: true,
    });
    assert.equal(patch.mode, 'engineer');
    assert.equal(patch.scale, F1_OVERLAY_MAX_SCALE);
    assert.equal(patch.theme, 'gold');

    const minPatch = sanitizeF1OverlayConfigPatch(baseCfg, { scale: 0.1 });
    assert.equal(minPatch.scale, F1_OVERLAY_MIN_SCALE);

    const spawnArgs = buildF1OverlaySpawnArgs('C:\\Stark\\f1OverlayWorker.ps1', 12345);
    assert.ok(spawnArgs.includes('-STA'));
    assert.ok(spawnArgs.includes('-NoProfile'));
    assert.ok(spawnArgs.includes('-File'));
    assert.ok(spawnArgs.includes('12345'));
    assert.equal(spawnArgs.includes('-EncodedCommand'), false);

    const persistedOk = parseAndValidatePersistedF1OverlayConfig(
      JSON.stringify({
        version: 1,
        mode: 'race',
        theme: 'cyan',
        locked: true,
        ecoMode: true,
        opacity: 0.9,
        scale: 1.0,
        x: 40,
        y: 40,
        customWidth: null,
        customHeight: null,
      })
    );
    assert.equal(persistedOk.ok, true);

    const persistedBad = parseAndValidatePersistedF1OverlayConfig('{invalid-json');
    assert.equal(persistedBad.ok, false);

    const overlaySnap = buildReadOnlyF1OverlayTelemetrySnapshot(Date.now());
    assert.equal(overlaySnap.type, 'telemetry');
    assert.equal(typeof overlaySnap.active, 'boolean');

    const voiceCmd = matchF1OverlayVoiceCommand('abre a overlay F1');
    assert.ok(voiceCmd);
    assert.equal(voiceCmd.functionCalls.length, 1);
    assert.equal(voiceCmd.functionCalls[0].name, 'controlarOverlayF1');
    assert.equal(voiceCmd.functionCalls[0].args.acao, 'ativar_overlay');
    assert.equal(voiceCmd.functionCalls[0].args.enabled, true);
    assert.equal(workerHarness.spawnCalls.length, 1);
    assert.equal(workerHarness.spawnCalls[0].command, 'powershell.exe');
    assert.ok(workerHarness.spawnCalls[0].args.includes('-File'));
    assert.ok(
      workerHarness.spawnCalls[0].args.some((a) =>
        a.endsWith('f1OverlayWorker.ps1')
      )
    );
    assert.equal(starkF1OverlayManager.getStatus().lifecycleState, 'STARTING');

    const closeCmd = matchF1OverlayVoiceCommand('fecha a overlay F1');
    assert.ok(closeCmd);
    assert.equal(closeCmd.functionCalls[0].args.acao, 'desativar_overlay');
    assert.equal(workerHarness.spawnCalls[0].receivedCmdExit, true);
    assert.equal(workerHarness.spawnCalls[0].killed, true);
    assert.equal(starkF1OverlayManager.getStatus().lifecycleState, 'STOPPED');
  });

  it('simulates full Windows overlay worker lifecycle (STARTING -> READY -> CMD:CONFIG -> ACK -> live update -> CMD:EXIT) deterministically without real PowerShell', () => {
    const activateRes = matchF1OverlayVoiceCommand('abre a overlay F1', (t) => t, {
      sessionId: 'sim-session-1',
    });
    assert.ok(activateRes);
    assert.equal(activateRes.functionCalls[0].args.acao, 'ativar_overlay');
    assert.equal(workerHarness.spawnCalls.length, 1);

    const spawned = workerHarness.spawnCalls[0];
    assert.equal(spawned.command, 'powershell.exe');
    assert.equal(spawned.options.windowsHide, true);
    assert.ok(spawned.args.includes('-STA'));
    assert.ok(spawned.args.includes(String(process.pid)));

    const startingStatus = starkF1OverlayManager.getStatus();
    assert.equal(startingStatus.supported, true);
    assert.equal(startingStatus.running, true);
    assert.equal(startingStatus.ready, false);
    assert.equal(startingStatus.lifecycleState, 'STARTING');
    assert.equal(startingStatus.pid, spawned.pid);
    assert.match(activateRes.reply, /aguardo confirmação/i);

    spawned.worker.emitReady();

    const readyStatus = starkF1OverlayManager.getStatus();
    assert.equal(readyStatus.ready, true);
    assert.equal(readyStatus.lifecycleState, 'READY');
    assert.ok(
      spawned.stdinMessages.some(
        (m) =>
          m.type === 'config' &&
          m.rev === readyStatus.requestedRevision &&
          m.mode === 'race'
      ),
      'READY must flush CMD config JSON payload to simulated worker stdin'
    );

    const rev1 = readyStatus.requestedRevision;
    spawned.worker.emitAck({
      rev: rev1,
      mode: 'race',
      locked: true,
      scale: 1.0,
      width: 860,
      height: 388,
      x: 40,
      y: 40,
      opacity: 0.9,
      theme: 'cyan',
    });

    const ackedStatus = starkF1OverlayManager.getStatus();
    assert.equal(ackedStatus.appliedRevision, rev1);
    assert.equal(ackedStatus.appliedConfig?.mode, 'race');
    assert.match(
      buildAuthoritativeF1OverlayStateContextForLlm(),
      /CONFIRMADA_POR_ACK/
    );

    const modeRes = matchF1OverlayVoiceCommand(
      'coloca a overlay F1 em modo engenheiro',
      (t) => t,
      { sessionId: 'sim-session-1' }
    );
    assert.ok(modeRes);
    assert.equal(modeRes.functionCalls[0].args.acao, 'modo_engineer');
    assert.equal(
      workerHarness.spawnCalls.length,
      1,
      'Live mode update must reuse the active worker without spawning a second window'
    );

    const rev2 = starkF1OverlayManager.getStatus().requestedRevision;
    assert.ok(rev2 > rev1);
    assert.ok(
      spawned.stdinMessages.some(
        (m) =>
          m.type === 'config' && m.rev === rev2 && m.mode === 'engineer'
      ),
      'Live update must transmit updated config revision over worker stdin pipe'
    );

    spawned.worker.emitAck({
      rev: rev2,
      mode: 'engineer',
      locked: true,
      scale: 1.0,
      width: 1020,
      height: 540,
      x: 40,
      y: 40,
      opacity: 0.9,
      theme: 'cyan',
    });

    const updatedStatus = starkF1OverlayManager.getStatus();
    assert.equal(updatedStatus.appliedRevision, rev2);
    assert.equal(updatedStatus.appliedConfig?.mode, 'engineer');

    const closeRes = matchF1OverlayVoiceCommand('desativa a overlay F1', (t) => t, {
      sessionId: 'sim-session-1',
    });
    assert.ok(closeRes);
    assert.equal(closeRes.functionCalls[0].args.acao, 'desativar_overlay');
    assert.equal(spawned.receivedCmdExit, true);
    assert.equal(spawned.stdinEnded, true);
    assert.equal(spawned.killed, true);

    const stoppedStatus = starkF1OverlayManager.getStatus();
    assert.equal(stoppedStatus.config.enabled, false);
    assert.equal(stoppedStatus.running, false);
    assert.equal(stoppedStatus.ready, false);
    assert.equal(stoppedStatus.lifecycleState, 'STOPPED');
  });

  it('validates worker crash circuit-breaker and operator recovery via simulated worker exits', () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const statusBeforeCrash = starkF1OverlayManager.configure({
        enabled: true,
      });
      assert.equal(statusBeforeCrash.lifecycleState, 'STARTING');
      const currentWorker = workerHarness.latestWorker();
      assert.ok(currentWorker);
      currentWorker.emitStderr(`Simulated WPF startup failure #${attempt}`);
      currentWorker.emitExit(1, null);

      const afterCrash = starkF1OverlayManager.getStatus();
      assert.equal(afterCrash.consecutiveFailures, attempt);
      assert.equal(afterCrash.config.enabled, false);
      assert.equal(afterCrash.lifecycleState, 'ERROR');
      assert.ok(afterCrash.lastError && afterCrash.lastError.length > 0);
      if (attempt < 3) {
        assert.equal(afterCrash.circuitTripped, false);
      } else {
        assert.equal(afterCrash.circuitTripped, true);
      }
    }

    assert.equal(workerHarness.spawnCalls.length, 3);

    // Explicit voice reactivation resets circuit breaker and restores READY/ACK
    const recoverCmd = matchF1OverlayVoiceCommand('abre a overlay F1');
    assert.ok(recoverCmd);
    assert.equal(workerHarness.spawnCalls.length, 4);

    const recoveredWorker = workerHarness.latestWorker();
    assert.ok(recoveredWorker);
    const recoveringStatus = starkF1OverlayManager.getStatus();
    assert.equal(recoveringStatus.circuitTripped, false);
    assert.equal(recoveringStatus.consecutiveFailures, 0);
    assert.equal(recoveringStatus.lifecycleState, 'STARTING');

    recoveredWorker.emitReady();
    const readyStatus = starkF1OverlayManager.getStatus();
    assert.equal(readyStatus.lifecycleState, 'READY');
    recoveredWorker.emitAck({
      rev: readyStatus.requestedRevision,
      mode: readyStatus.config.mode,
    });
    assert.equal(
      starkF1OverlayManager.getStatus().appliedRevision,
      readyStatus.requestedRevision
    );

    starkF1OverlayManager.configure({ enabled: false });
    assert.equal(recoveredWorker.record.receivedCmdExit, true);
    assert.equal(starkF1OverlayManager.getStatus().lifecycleState, 'STOPPED');
  });

  it('enforces offline spawn guard and proves zero real reads/writes across f1-overlay-config.json and jarvis-memory.json with authorized-temp persistence and exception-safe cleanup', async () => {
    await withIsolatedEnv(
      {
        NODE_ENV: 'test',
        STARK_VALIDATION_OFFLINE: '1',
      },
      () => {
        const unmockedManager = new StarkF1OverlayManager({
          supportedOverrideForTest: true,
          ignoreGlobalTestMock: true,
          disableRealPersistedReadsForTest: true,
        });
        try {
          assert.throws(
            () => unmockedManager.configure({ enabled: true }),
            (err: unknown) => err instanceof F1OverlayIsolationViolationError
          );
          assert.equal(
            unmockedManager.getPersistenceDiagnosticsForTest().enabled,
            false
          );
        } finally {
          unmockedManager.shutdown();
        }
      }
    );

    const fakeRealLocalAppData = createIsolatedTempDir(
      'stark-f1-real-localappdata-'
    );
    const authorizedTempRoot = createIsolatedTempDir('stark-f1-auth-temp-');
    const localHarness = createSimulatedF1OverlayWorkerHarness();

    const fakeRealVaultDir = path.join(
      fakeRealLocalAppData.dir,
      'OpenJarvisWindows',
      'data'
    );
    const authorizedVaultDir = path.join(
      authorizedTempRoot.dir,
      'OpenJarvisWindows',
      'data'
    );
    fs.mkdirSync(fakeRealVaultDir, { recursive: true });
    fs.mkdirSync(authorizedVaultDir, { recursive: true });

    const fakeRealOverlayPath = path.join(
      fakeRealVaultDir,
      F1_OVERLAY_PERSISTENCE_FILENAME
    );
    const fakeRealMemoryPath = path.join(fakeRealVaultDir, 'jarvis-memory.json');
    const workspaceMemoryPath = path.resolve(
      process.cwd(),
      'jarvis-memory.json'
    );

    fs.writeFileSync(
      fakeRealOverlayPath,
      JSON.stringify(
        {
          version: 1,
          updatedAtMs: 1_760_000_000_000,
          mode: 'engineer',
          locked: false,
          opacity: 0.72,
          scale: 1.25,
          x: 240,
          y: 120,
          customWidth: null,
          customHeight: null,
          modeCustomSizes: {},
          theme: 'crimson',
          ecoMode: false,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      fakeRealMemoryPath,
      JSON.stringify(
        {
          stateRevision: 999,
          preferences: { hudTheme: 'emerald', ecoMode: false },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    const authorizedOverlayPath = path.join(
      authorizedVaultDir,
      F1_OVERLAY_PERSISTENCE_FILENAME
    );
    fs.writeFileSync(
      authorizedOverlayPath,
      JSON.stringify(
        {
          version: 1,
          updatedAtMs: 1_760_000_000_100,
          mode: 'engineer',
          locked: false,
          opacity: 0.85,
          scale: 1.0,
          x: 80,
          y: 60,
          customWidth: null,
          customHeight: null,
          modeCustomSizes: {},
          theme: 'crimson',
          ecoMode: false,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    const fakeRealOverlaySnapshot =
      captureFileDigestSnapshot(fakeRealOverlayPath);
    const fakeRealMemorySnapshot = captureFileDigestSnapshot(fakeRealMemoryPath);
    const workspaceMemorySnapshot =
      captureFileDigestSnapshot(workspaceMemoryPath);

    // Instrumentação estritamente limitada ao âmbito deste teste para comprovar zero leituras/escritas reais
    const origExistsSync = fs.existsSync;
    const origStatSync = fs.statSync;
    const origLstatSync = fs.lstatSync;
    const origReadFileSync = fs.readFileSync;
    const origOpenSync = fs.openSync;
    const origWriteFileSync = fs.writeFileSync;
    const origRenameSync = fs.renameSync;

    const fakeRealRootResolved = path.resolve(fakeRealLocalAppData.dir);
    const authorizedRootResolved = path.resolve(authorizedTempRoot.dir);
    const workspaceMemoryResolved = path.resolve(workspaceMemoryPath);

    const isInsideDir = (target: string, root: string): boolean => {
      const resolved = path.resolve(target);
      return resolved === root || resolved.startsWith(root + path.sep);
    };
    const isProtectedRealTarget = (target: string): boolean =>
      isInsideDir(target, fakeRealRootResolved) ||
      path.resolve(target) === workspaceMemoryResolved;

    const realUserReadAttempts: string[] = [];
    const realUserWriteAttempts: string[] = [];
    const authorizedTempWrites: string[] = [];
    const unexpectedExternalWrites: string[] = [];

    const pathLikeToString = (p: unknown): string => {
      if (typeof p === 'string') return p;
      if (Buffer.isBuffer(p)) return p.toString('utf8');
      if (p instanceof URL) return path.resolve(p.pathname);
      return '';
    };

    const recordReadProbe = (target: string): void => {
      if (!target) return;
      if (isProtectedRealTarget(target)) {
        realUserReadAttempts.push(path.resolve(target));
      }
    };

    const recordWriteProbe = (target: string): void => {
      if (!target) return;
      const resolved = path.resolve(target);
      if (isProtectedRealTarget(resolved)) {
        realUserWriteAttempts.push(resolved);
      } else if (isInsideDir(resolved, authorizedRootResolved)) {
        authorizedTempWrites.push(resolved);
      } else {
        unexpectedExternalWrites.push(resolved);
      }
    };

    const mutableFs = fs as unknown as {
      existsSync: typeof fs.existsSync;
      statSync: typeof fs.statSync;
      lstatSync: typeof fs.lstatSync;
      readFileSync: typeof fs.readFileSync;
      openSync: typeof fs.openSync;
      writeFileSync: typeof fs.writeFileSync;
      renameSync: typeof fs.renameSync;
    };

    try {
      mutableFs.existsSync = ((p: fs.PathLike): boolean => {
        recordReadProbe(pathLikeToString(p));
        return origExistsSync(p);
      }) as typeof fs.existsSync;

      mutableFs.statSync = ((...args: Parameters<typeof fs.statSync>) => {
        recordReadProbe(pathLikeToString(args[0]));
        return origStatSync(...args);
      }) as typeof fs.statSync;

      mutableFs.lstatSync = ((...args: Parameters<typeof fs.lstatSync>) => {
        recordReadProbe(pathLikeToString(args[0]));
        return origLstatSync(...args);
      }) as typeof fs.lstatSync;

      mutableFs.readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
        recordReadProbe(pathLikeToString(args[0]));
        return origReadFileSync(...args);
      }) as typeof fs.readFileSync;

      mutableFs.openSync = ((
        p: fs.PathLike,
        flags: fs.OpenMode,
        mode?: fs.Mode | null
      ): number => {
        const target = pathLikeToString(p);
        const isWriteFlag =
          typeof flags === 'number'
            ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)) !== 0
            : /[wa+]/.test(String(flags));
        if (isWriteFlag) {
          recordWriteProbe(target);
        } else {
          recordReadProbe(target);
        }
        return origOpenSync(p, flags, mode);
      }) as typeof fs.openSync;

      mutableFs.writeFileSync = ((...args: Parameters<typeof fs.writeFileSync>) => {
        recordWriteProbe(pathLikeToString(args[0]));
        return origWriteFileSync(...args);
      }) as typeof fs.writeFileSync;

      mutableFs.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike): void => {
        recordWriteProbe(pathLikeToString(oldPath));
        recordWriteProbe(pathLikeToString(newPath));
        return origRenameSync(oldPath, newPath);
      }) as typeof fs.renameSync;

      await withIsolatedEnv(
        {
          NODE_ENV: 'test',
          STARK_VALIDATION_OFFLINE: '1',
          LOCALAPPDATA: fakeRealLocalAppData.dir,
        },
        () => {
          // Fase A: mesmo associado explicitamente a fakeRealLocalAppData.dir e com LOCALAPPDATA apontado,
          // o modo isolado sem permissão de persistência NÃO lê nem escreve f1-overlay-config.json nem jarvis-memory.json.
          const isolatedReadDisabledMgr = new StarkF1OverlayManager({
            supportedOverrideForTest: true,
            ignoreGlobalTestMock: true,
            workerSpawnerForTest: localHarness.spawner,
            persistenceLocalAppDataOverride: fakeRealLocalAppData.dir,
            disableRealPersistedReadsForTest: true,
            enablePersistenceForTest: false,
          });
          try {
            const st = isolatedReadDisabledMgr.configure({
              enabled: true,
              scale: 1.25,
            });
            assert.equal(st.config.theme, 'cyan');
            assert.equal(st.config.mode, 'race');
            assert.equal(st.config.ecoMode, true);
            assert.equal(st.config.scale, 1.25);
            assert.equal(
              isolatedReadDisabledMgr.getPersistenceDiagnosticsForTest().enabled,
              false
            );
            assert.equal(
              isolatedReadDisabledMgr.getPersistenceDiagnosticsForTest()
                .writeCount,
              0
            );
            isolatedReadDisabledMgr.flushPersistedConfigNow(false);
          } finally {
            isolatedReadDisabledMgr.shutdown();
          }

          assert.deepEqual(
            realUserReadAttempts,
            [],
            'Disabled persistence/reads manager must execute ZERO fs reads against f1-overlay-config.json or jarvis-memory.json'
          );
          assert.deepEqual(
            realUserWriteAttempts,
            [],
            'Disabled persistence manager must execute ZERO fs writes against real user paths'
          );

          // Fase B: persistência permitida EXCLUSIVAMENTE em diretório temporário autorizado,
          // com LOCALAPPDATA real simulado ainda ativo e intocado, e limpeza determinística mesmo perante exceção.
          const isolatedTempPersistenceMgr = new StarkF1OverlayManager({
            supportedOverrideForTest: true,
            ignoreGlobalTestMock: true,
            workerSpawnerForTest: localHarness.spawner,
            persistenceLocalAppDataOverride: authorizedTempRoot.dir,
            enablePersistenceForTest: true,
            disableRealPersistedReadsForTest: true,
            persistenceDebounceMs: 0,
            persistenceMaxWaitMs: 0,
          });

          let caughtSimulatedError = false;
          try {
            const loadedStatus = isolatedTempPersistenceMgr.getStatus();
            assert.equal(loadedStatus.config.theme, 'crimson');
            assert.equal(loadedStatus.config.mode, 'engineer');
            assert.equal(loadedStatus.config.enabled, false);

            isolatedTempPersistenceMgr.configure({
              enabled: true,
              mode: 'compact',
              scale: 0.75,
              theme: 'gold',
            });
            const reloaded = readF1OverlayPersistedConfig(authorizedTempRoot.dir);
            assert.equal(reloaded.ok, true);
            assert.equal(reloaded.config?.mode, 'compact');
            assert.equal(reloaded.config?.scale, 0.75);
            assert.equal(reloaded.config?.theme, 'gold');

            throw new Error('SIMULATED_TEST_EXCEPTION_FOR_CLEANUP');
          } catch (err) {
            assert.match(String((err as Error)?.message), /SIMULATED_TEST_EXCEPTION_FOR_CLEANUP/);
            caughtSimulatedError = true;
          } finally {
            isolatedTempPersistenceMgr.shutdown();
          }

          assert.equal(caughtSimulatedError, true);
          assert.equal(
            isolatedTempPersistenceMgr.getStatus().running,
            false,
            'Simulated worker must stop deterministically in finally even after an exception'
          );
          assert.ok(
            authorizedTempWrites.length > 0 &&
              authorizedTempWrites.every((w) =>
                isInsideDir(w, authorizedRootResolved)
              ),
            'Persistence writes must occur exclusively inside authorizedTempRoot'
          );
          assert.deepEqual(
            realUserReadAttempts,
            [],
            'Simulated real f1-overlay-config.json and jarvis-memory.json must remain unread across both phases'
          );
          assert.deepEqual(
            realUserWriteAttempts,
            [],
            'Simulated real f1-overlay-config.json and jarvis-memory.json must remain unwritten across both phases'
          );
          assert.deepEqual(unexpectedExternalWrites, []);
        }
      );

      assertFileUntouched(fakeRealOverlaySnapshot);
      assertFileUntouched(fakeRealMemorySnapshot);
      assertFileUntouched(workspaceMemorySnapshot);
    } finally {
      mutableFs.existsSync = origExistsSync;
      mutableFs.statSync = origStatSync;
      mutableFs.lstatSync = origLstatSync;
      mutableFs.readFileSync = origReadFileSync;
      mutableFs.openSync = origOpenSync;
      mutableFs.writeFileSync = origWriteFileSync;
      mutableFs.renameSync = origRenameSync;
      localHarness.disposeAll();
      fakeRealLocalAppData.cleanup();
      authorizedTempRoot.cleanup();
      assert.equal(fs.existsSync(fakeRealLocalAppData.dir), false);
      assert.equal(fs.existsSync(authorizedTempRoot.dir), false);
    }
  });
});
