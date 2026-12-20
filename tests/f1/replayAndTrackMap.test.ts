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
  processF1UdpPacketBuffer,
  buildF1TelemetryApiSnapshot,
  evaluateF1EffectiveCombatAuthorization,
  f1TelemetryState,
  F1SafetyCarStatus,
} from '../../src/server/f1TelemetryEngine.ts';
import {
  resetF1TrackMapState,
  buildF1TrackMapSnapshot,
} from '../../src/server/f1TrackMapEngine.ts';
import {
  evaluateRadioArbiterAdmission,
  resetRadioArbiterState,
} from '../../src/server/radioArbiter.ts';
import { buildReadOnlyF1OverlayTelemetrySnapshot } from '../../src/server/f1OverlayEngine.ts';

import {
  parseReplayFromJsonl,
  replayUdpPacketsOffline,
  type F1UdpReplayRecord,
} from './replay/udpReplayHarness.ts';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/f1/replay/fixtures');

function loadPermanentFixture(filename: string): F1UdpReplayRecord[] {
  const fullPath = path.join(FIXTURES_DIR, filename);
  assert.equal(fs.existsSync(fullPath), true, `Missing permanent replay fixture: ${fullPath}`);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const records = parseReplayFromJsonl(raw);
  assert.ok(records.length > 0, `Replay fixture ${filename} must contain records`);
  for (const r of records) {
    assert.equal(r.meta?.source, 'synthetic', `Fixture ${filename} must be explicitly tagged source="synthetic"`);
  }
  return records;
}

describe('Block 4 — B12 & B16: Permanent Offline JSONL Replays, Track Map Closure & End-to-End Coherence', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
    resetRadioArbiterState();
    resetF1TrackMapState('replay_suite_init');
  });

  after(() => {
    resetRadioArbiterState();
    resetF1TrackMapState('replay_suite_cleanup');
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('replays permanent F1 25 full race lifecycle JSONL covering Formation, Green, Yellow, VSC, SC, Pit+carPos=0, Duplicates/OOO, Gap Recovery, PENA, Red Flag, FLBK, Packet 8, and Session Switch', () => {
    const records = loadPermanentFixture('f1_25_full_race_lifecycle.jsonl');
    assert.equal(records.length, 30);

    let nowMs = 1_760_100_000_000;
    const seenScenarios = new Set<string>();
    const rejectedByScenario: Record<string, string> = {};

    let sawFormationNoRedFlag = false;
    let sawGreenTelemetry = false;
    let sawVscState = false;
    let sawFullScCombatBlocked = false;
    let sawPitEntry = false;
    let sawInPit = false;
    let sawPitCarPosZeroTransition = false;
    let sawPitExitRecovery = false;
    let sawGapRecovery = false;
    let sawPenaltyRecorded = false;
    let sawRedFlag = false;
    let sawFlashback = false;
    let sawFinalClassificationCoherence = false;
    let sawSessionSwitchReset = false;

    for (const rec of records) {
      nowMs += rec.deltaMs;
      const buf = Buffer.from(rec.payloadBase64, 'base64');
      const outcome = processF1UdpPacketBuffer(buf, nowMs);
      const scenario = rec.meta?.scenario ?? 'unknown';
      seenScenarios.add(scenario);

      if (!outcome.accepted) {
        rejectedByScenario[scenario] = outcome.reason;
      }

      if (scenario === 'formation_lap' && rec.packetId === 1) {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.FORMATION_LAP);
        assert.equal(f1TelemetryState.redFlagActive, false);
        sawFormationNoRedFlag = true;
      }

      if (scenario === 'green_race' && rec.packetId === 6) {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.speedKmh, 308);
        assert.equal(f1TelemetryState.candidatePosition, 2);
        sawGreenTelemetry = true;
      }

      if (scenario === 'vsc' && rec.packetId === 1) {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.VIRTUAL_SAFETY_CAR);
        sawVscState = true;
      }

      if (scenario === 'full_safety_car' && rec.packetId === 3) {
        assert.equal(outcome.accepted, true);
        const auth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 10);
        assert.equal(auth.effectiveCombatAuthorized, false);
        assert.equal(auth.raceControlAuthorized, false);
        sawFullScCombatBlocked = true;
      }

      if (scenario === 'pit_entry') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.pitStatus, 1);
        sawPitEntry = true;
      }

      if (scenario === 'in_pit') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.pitStatus, 2);
        sawInPit = true;
      }

      if (scenario === 'pit_car_pos_zero_transition') {
        assert.equal(outcome.accepted, true);
        assert.equal(outcome.reason, 'none');
        assert.equal(f1TelemetryState.pitStatus, 2);
        assert.equal(f1TelemetryState.position, 0);
        sawPitCarPosZeroTransition = true;
      }

      if (scenario === 'pit_exit_recovery') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.pitStatus, 0);
        assert.equal(f1TelemetryState.candidatePosition, 5);
        sawPitExitRecovery = true;
      }

      if (scenario === 'gap_recovery_green' && rec.packetId === 6) {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.speedKmh, 318);
        assert.equal(f1TelemetryState.candidatePosition, 3);
        sawGapRecovery = true;
      }

      if (scenario === 'penalty_event') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.penaltyHistory.length, 1);
        assert.equal(f1TelemetryState.lastPenaltyRecord?.timeSec, 5);
        sawPenaltyRecorded = true;
      }

      if (scenario === 'red_flag') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.redFlagActive, true);
        sawRedFlag = true;
      }

      if (scenario === 'flashback') {
        assert.equal(outcome.accepted, true);
        assert.equal(outcome.flashbackDetected, true);
        sawFlashback = true;
      }

      if (scenario === 'final_classification') {
        assert.equal(outcome.accepted, true);
        assert.equal(f1TelemetryState.sessionLifecycleState, 'PLAYER_FINISHED');
        assert.equal(f1TelemetryState.finalClassification?.position, 2);
        assert.equal(f1TelemetryState.finalClassification?.points, 18);

        // End-to-end coherence: Race State <-> Radio Arbiter <-> HUD API Snapshot <-> Overlay Snapshot
        const radioTerminal = evaluateRadioArbiterAdmission({
          text: 'Corrida terminada em P2 com 18 pontos.',
          priority: 1,
          category: 'terminal_summary',
          isTerminalSummary: true,
          hasStructuralAlertId: true,
          allowVerifiedRepeat: false,
          nowMs: nowMs + 20,
          currentLap: 20,
          existingQueueMaxTier: 1,
        });
        assert.equal(radioTerminal.admitted, true);

        const apiSnap = buildF1TelemetryApiSnapshot(nowMs + 20);
        assert.equal(apiSnap.active, true);
        assert.equal(apiSnap.position, 2);
        assert.equal(apiSnap.sessionState, 'PLAYER_FINISHED');

        const overlaySnap = buildReadOnlyF1OverlayTelemetrySnapshot(nowMs + 20);
        assert.equal(overlaySnap.type, 'telemetry');
        assert.equal(overlaySnap.active, true);
        assert.equal(overlaySnap.sessionState, 'PLAYER_FINISHED');

        sawFinalClassificationCoherence = true;
      }

      if (scenario === 'session_switch_reset') {
        assert.equal(outcome.accepted, true);
        assert.equal(outcome.sessionResetTriggered, true);
        assert.equal(f1TelemetryState.redFlagActive, false);
        assert.equal(f1TelemetryState.hasFinalClassificationPacket, false);
        sawSessionSwitchReset = true;
      }
    }

    assert.equal(sawFormationNoRedFlag, true);
    assert.equal(sawGreenTelemetry, true);
    assert.equal(sawVscState, true);
    assert.equal(sawFullScCombatBlocked, true);
    assert.equal(sawPitEntry, true);
    assert.equal(sawInPit, true);
    assert.equal(sawPitCarPosZeroTransition, true);
    assert.equal(sawPitExitRecovery, true);
    assert.equal(sawGapRecovery, true);
    assert.equal(sawPenaltyRecorded, true);
    assert.equal(sawRedFlag, true);
    assert.equal(sawFlashback, true);
    assert.equal(sawFinalClassificationCoherence, true);
    assert.equal(sawSessionSwitchReset, true);

    // Verify expected acceptances and rejections occurred deterministically (P1-02 fixed seq 18)
    assert.equal(rejectedByScenario['pit_car_pos_zero_transition'], undefined);
    assert.equal(rejectedByScenario['duplicate_frame_test'], 'duplicate_frame');
    assert.equal(rejectedByScenario['out_of_order_frame_test'], 'out_of_order_frame');
    assert.ok(seenScenarios.size >= 12);

    // Also verify batch helper `replayUdpPacketsOffline` produces identical totals
    const batchSummary = replayUdpPacketsOffline(records, 1_760_150_000_000);
    assert.equal(batchSummary.totalPackets, 30);
    assert.equal(batchSummary.acceptedPackets, 28);
    assert.equal(batchSummary.rejectedPackets, 2);
    assert.equal(batchSummary.rejectReasons['duplicate_frame'], 1);
    assert.equal(batchSummary.rejectReasons['out_of_order_frame'], 1);
    assert.equal(batchSummary.rejectReasons['layout_unverified'] ?? 0, 0);
  });

  it('replays permanent UDP 2026 (inferred) multi-lap JSONL verifying Track Map closure, Flashback pending pruning, post-Flashback recovery, and HUD/Overlay coherence', () => {
    resetF1TrackMapState('multilap_replay_start');
    const records = loadPermanentFixture('f1_26_inferred_multilap_trackmap_flashback.jsonl');
    assert.ok(records.length >= 250);

    let nowMs = 1_760_200_000_000;
    let confirmedAfterLap1 = false;
    let preFlashbackPendingBuckets = 0;
    let postFlashbackPendingBuckets = 0;
    let sawFlashbackStep = false;

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      nowMs += rec.deltaMs;
      const buf = Buffer.from(rec.payloadBase64, 'base64');
      const outcome = processF1UdpPacketBuffer(buf, nowMs);
      assert.equal(
        outcome.accepted,
        true,
        `Multi-lap track map packet seq=${rec.seq} (${rec.meta?.scenario}, id=${rec.packetId}) should be accepted, got ${outcome.reason}`
      );

      const scenario = rec.meta?.scenario ?? '';
      const nextScenario = records[i + 1]?.meta?.scenario ?? '';

      if (scenario === 'lap2_pre_flashback' && nextScenario === 'lap2_flashback') {
        const snapPreFlbk = buildF1TrackMapSnapshot(nowMs + 10);
        assert.equal(snapPreFlbk.available, true);
        assert.equal(snapPreFlbk.source, 'player_confirmed');
        assert.equal(snapPreFlbk.closed, true);
        assert.ok(snapPreFlbk.coverage >= 0.95, `Expected coverage >= 0.95 after full lap 1, got ${snapPreFlbk.coverage}`);
        assert.ok(snapPreFlbk.freshness.confirmedLaps >= 1, `Expected confirmedLaps >= 1, got ${snapPreFlbk.freshness.confirmedLaps}`);
        assert.ok(snapPreFlbk.freshness.pendingLapBuckets >= 12, `Expected Lap 2 pending buckets >= 12 before FLBK, got ${snapPreFlbk.freshness.pendingLapBuckets}`);
        confirmedAfterLap1 = true;
        preFlashbackPendingBuckets = snapPreFlbk.freshness.pendingLapBuckets;
      }

      if (scenario === 'lap2_flashback') {
        assert.equal(outcome.flashbackDetected, true);
        const snapPostFlbk = buildF1TrackMapSnapshot(nowMs + 10);
        // Confirmed Lap 1 geometry MUST survive Flashback intact
        assert.equal(snapPostFlbk.closed, true);
        assert.equal(snapPostFlbk.source, 'player_confirmed');
        assert.ok(snapPostFlbk.freshness.confirmedLaps >= 1);
        // Pending Lap 2 buckets after rewind target MUST be pruned strictly
        postFlashbackPendingBuckets = snapPostFlbk.freshness.pendingLapBuckets;
        assert.ok(
          postFlashbackPendingBuckets < preFlashbackPendingBuckets,
          `Expected FLBK to prune pendingLapBuckets (${postFlashbackPendingBuckets} < ${preFlashbackPendingBuckets})`
        );
        sawFlashbackStep = true;
      }
    }

    assert.equal(confirmedAfterLap1, true);
    assert.equal(sawFlashbackStep, true);

    // After post-flashback valid progression, pending buckets grow again cleanly
    const finalMapSnap = buildF1TrackMapSnapshot(nowMs + 20);
    assert.equal(finalMapSnap.closed, true);
    assert.equal(finalMapSnap.source, 'player_confirmed');
    assert.ok(finalMapSnap.coverage >= 0.95);
    assert.ok(
      finalMapSnap.freshness.pendingLapBuckets > postFlashbackPendingBuckets,
      `Expected post-flashback progression to grow pendingLapBuckets (${finalMapSnap.freshness.pendingLapBuckets} > ${postFlashbackPendingBuckets})`
    );

    // Coherence check across HUD API Snapshot and Read-Only Overlay Snapshot
    const apiSnap = buildF1TelemetryApiSnapshot(nowMs + 20);
    assert.equal(apiSnap.active, true);
    assert.equal(apiSnap.currentLap, 2);

    const overlaySnap = buildReadOnlyF1OverlayTelemetrySnapshot(nowMs + 20);
    assert.equal(overlaySnap.type, 'telemetry');
    assert.equal(overlaySnap.active, true);
    assert.equal(overlaySnap.mapMeta.closed, true);
    assert.equal(overlaySnap.mapMeta.source, 'player_confirmed');
    assert.ok(overlaySnap.mapMeta.coveragePct >= 95);
    assert.ok(overlaySnap.mapMeta.confirmedLaps >= 1);
  });
});
