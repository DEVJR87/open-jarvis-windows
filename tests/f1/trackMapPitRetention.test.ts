/**
 * STARK VALIDATION — HF-F1-C PERMANENT REGRESSION SUITE (AUD-F1-03)
 *
 * Covers Track Map partial geometry retention during pit stops with an active UDP 2026 session:
 *  1. Partial geometry retained across pit stays of 12s, 16s, 30s, 60s, and 120s (sessionFresh=true, sampleFresh=false)
 *  2. Confirmed geometry retained and fresh during prolonged pit stops
 *  3. Pit entry with carPosition === 0 (P1-02 + HF-F1-C interoperability)
 *  4. In-lap (driverStatus=2), garage (driverStatus=0), pit lane (pitStatus=1/2), and out-lap (driverStatus=3) isolation
 *  5. Return to track with collection recovery (pitStatus=0, driverStatus=1/4, resultStatus=2, moving)
 *  6. Absence of initial geometry remains unavailable (SEM GEOMETRIA)
 *  7. UDP disconnection / expired session (!sessionFresh) & stale Motion car-marker suppression
 *  8. Identity isolation across sessionUID, trackId, trackLength, and playerCarIndex changes
 *  9. Flashback before pit entry (pruned buckets never reappear; surviving partial geometry retained)
 * 10. Anomalous coordinates, teleports, delayed/stale packets, and packet loss protection
 * 11. Exact preservation of coverage, segments, bounds, closed, confirmedLaps, timestamps, and memory bounds
 * 12. End-to-end coherence across API snapshot, HUD resolveTrackMapStatusMeta, and Overlay geometry/telemetry contracts
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';

import {
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  f1TelemetryState,
  buildF1TelemetryApiSnapshot,
  type F1CarMotionRecord,
  type F1CarLapDataRecord,
} from '../../src/server/f1TelemetryEngine.ts';
import {
  resetF1TrackMapState,
  ingestF1TrackMapSample,
  buildF1TrackMapSnapshot,
  getF1TrackMapMemoryStats,
} from '../../src/server/f1TrackMapEngine.ts';
import {
  buildReadOnlyF1OverlayTrackMapGeometryMessage,
  computeOverlayTrackMapGeometrySignature,
  buildReadOnlyF1OverlayTelemetrySnapshot,
} from '../../src/server/f1OverlayEngine.ts';
import { resetRadioArbiterState } from '../../src/server/radioArbiter.ts';
import { resolveTrackMapStatusMeta } from '../../src/components/F1TrackMapPanel.tsx';

import {
  buildSessionPacket,
  buildLapDataPacket,
  buildMotionPacket,
  buildEventPacket,
} from './fixtures/udpPacketBuilder.ts';

const FORMAT_2026 = 2026 as const;
const MADRID_TRACK_ID = 42;
const MADRID_TRACK_LENGTH = 5470;
const MADRID_RADIUS = MADRID_TRACK_LENGTH / (2 * Math.PI);

interface SyntheticStreamState {
  sessionUID: bigint;
  trackId: number;
  trackLength: number;
  playerCarIndex: number;
  nowMs: number;
  frame: number;
  sessionTime: number;
}

function sendSessionHeartbeat(
  ctx: SyntheticStreamState,
  opts?: { totalLaps?: number; sessionType?: number }
): void {
  const buf = buildSessionPacket(
    FORMAT_2026,
    {
      sessionUID: ctx.sessionUID,
      sessionTime: ctx.sessionTime,
      frameIdentifier: ctx.frame,
      overallFrameIdentifier: ctx.frame,
      playerCarIndex: ctx.playerCarIndex,
    },
    {
      trackId: ctx.trackId,
      trackLengthM: ctx.trackLength,
      totalLaps: opts?.totalLaps ?? 14,
      sessionType: opts?.sessionType ?? 15,
    }
  );
  const res = processF1UdpPacketBuffer(buf, ctx.nowMs);
  assert.equal(res.accepted, true, `Session packet should be accepted, got ${res.reason}`);
}

function feedOnTrackArc(
  ctx: SyntheticStreamState,
  params: {
    startDistM: number;
    steps: number;
    stepMeters?: number;
    dtMs?: number;
    lapNum?: number;
    carPosition?: number;
    driverStatus?: number;
    includeOpponent?: boolean;
  }
): number {
  const stepMeters = params.stepMeters ?? 12;
  const dtMs = params.dtMs ?? 200;
  const lapNum = params.lapNum ?? 3;
  const carPosition = params.carPosition ?? 22;
  const driverStatus = params.driverStatus ?? 4;
  const radius = ctx.trackLength / (2 * Math.PI);
  const speedMs = (stepMeters / (dtMs / 1000));
  let lastAcceptedMs = ctx.nowMs;

  for (let i = 0; i < params.steps; i++) {
    ctx.frame += 1;
    ctx.sessionTime += dtMs / 1000;
    ctx.nowMs += dtMs;
    const dist = params.startDistM + i * stepMeters;
    const angle = (dist / ctx.trackLength) * Math.PI * 2;
    const wx = Math.cos(angle) * radius;
    const wz = Math.sin(angle) * radius;
    const vx = -Math.sin(angle) * speedMs;
    const vz = Math.cos(angle) * speedMs;

    const motionCars = [
      { carIndex: ctx.playerCarIndex, x: wx, y: 0, z: wz, vx, vy: 0, vz, yaw: angle },
    ];
    const lapCars = [
      {
        carIndex: ctx.playerCarIndex,
        carPosition,
        currentLapNum: lapNum,
        lapDistance: dist,
        totalDistance: (lapNum - 1) * ctx.trackLength + dist,
        pitStatus: 0,
        driverStatus,
        resultStatus: 2,
      },
    ];

    if (params.includeOpponent) {
      const oppIdx = ctx.playerCarIndex === 0 ? 1 : 0;
      const oppDist = (dist + 180) % ctx.trackLength;
      const oppAngle = (oppDist / ctx.trackLength) * Math.PI * 2;
      motionCars.push({
        carIndex: oppIdx,
        x: Math.cos(oppAngle) * radius,
        y: 0,
        z: Math.sin(oppAngle) * radius,
        vx: -Math.sin(oppAngle) * speedMs,
        vy: 0,
        vz: Math.cos(oppAngle) * speedMs,
        yaw: oppAngle,
      });
      lapCars.push({
        carIndex: oppIdx,
        carPosition: 1,
        currentLapNum: lapNum,
        lapDistance: oppDist,
        totalDistance: (lapNum - 1) * ctx.trackLength + oppDist,
        pitStatus: 0,
        driverStatus: 4,
        resultStatus: 2,
      });
    }

    const mRes = processF1UdpPacketBuffer(
      buildMotionPacket(
        FORMAT_2026,
        {
          sessionUID: ctx.sessionUID,
          sessionTime: ctx.sessionTime,
          frameIdentifier: ctx.frame,
          overallFrameIdentifier: ctx.frame,
          playerCarIndex: ctx.playerCarIndex,
        },
        motionCars
      ),
      ctx.nowMs
    );
    assert.equal(mRes.accepted, true, `Motion packet should be accepted, got ${mRes.reason}`);

    const lRes = processF1UdpPacketBuffer(
      buildLapDataPacket(
        FORMAT_2026,
        {
          sessionUID: ctx.sessionUID,
          sessionTime: ctx.sessionTime,
          frameIdentifier: ctx.frame,
          overallFrameIdentifier: ctx.frame,
          playerCarIndex: ctx.playerCarIndex,
        },
        lapCars
      ),
      ctx.nowMs
    );
    assert.equal(lRes.accepted, true, `LapData packet should be accepted, got ${lRes.reason}`);
    lastAcceptedMs = ctx.nowMs;
  }

  return lastAcceptedMs;
}

function feedPitFrame(
  ctx: SyntheticStreamState,
  params: {
    dtMs: number;
    pitStatus: number;
    driverStatus: number;
    carPosition?: number;
    lapNum?: number;
    lapDistance?: number;
    worldX?: number;
    worldZ?: number;
    speedX?: number;
    speedZ?: number;
    includeSessionHeartbeat?: boolean;
    includeOpponent?: boolean;
  }
): void {
  ctx.frame += 1;
  ctx.sessionTime += params.dtMs / 1000;
  ctx.nowMs += params.dtMs;

  if (params.includeSessionHeartbeat) {
    sendSessionHeartbeat(ctx);
  }

  const pitX = params.worldX ?? 2400;
  const pitZ = params.worldZ ?? -1850;
  const lapNum = params.lapNum ?? 3;
  const lapDist = params.lapDistance ?? 1500;
  const motionCars = [
    {
      carIndex: ctx.playerCarIndex,
      x: pitX,
      y: 0,
      z: pitZ,
      vx: params.speedX ?? 0,
      vy: 0,
      vz: params.speedZ ?? 0,
      yaw: 0,
    },
  ];
  const lapCars = [
    {
      carIndex: ctx.playerCarIndex,
      carPosition: params.carPosition ?? 22,
      currentLapNum: lapNum,
      lapDistance: lapDist,
      totalDistance: (lapNum - 1) * ctx.trackLength + lapDist,
      pitStatus: params.pitStatus,
      driverStatus: params.driverStatus,
      resultStatus: 2,
    },
  ];

  if (params.includeOpponent) {
    const oppIdx = ctx.playerCarIndex === 0 ? 1 : 0;
    const oppAngle = (ctx.sessionTime * 0.08) % (Math.PI * 2);
    const radius = ctx.trackLength / (2 * Math.PI);
    motionCars.push({
      carIndex: oppIdx,
      x: Math.cos(oppAngle) * radius,
      y: 0,
      z: Math.sin(oppAngle) * radius,
      vx: -Math.sin(oppAngle) * 65,
      vy: 0,
      vz: Math.cos(oppAngle) * 65,
      yaw: oppAngle,
    });
    lapCars.push({
      carIndex: oppIdx,
      carPosition: 1,
      currentLapNum: lapNum + 1,
      lapDistance: ((oppAngle / (Math.PI * 2)) * ctx.trackLength) % ctx.trackLength,
      totalDistance: lapNum * ctx.trackLength + ((oppAngle / (Math.PI * 2)) * ctx.trackLength),
      pitStatus: 0,
      driverStatus: 4,
      resultStatus: 2,
    });
  }

  const mRes = processF1UdpPacketBuffer(
    buildMotionPacket(
      FORMAT_2026,
      {
        sessionUID: ctx.sessionUID,
        sessionTime: ctx.sessionTime,
        frameIdentifier: ctx.frame,
        overallFrameIdentifier: ctx.frame,
        playerCarIndex: ctx.playerCarIndex,
      },
      motionCars
    ),
    ctx.nowMs
  );
  assert.equal(mRes.accepted, true);

  const lRes = processF1UdpPacketBuffer(
    buildLapDataPacket(
      FORMAT_2026,
      {
        sessionUID: ctx.sessionUID,
        sessionTime: ctx.sessionTime,
        frameIdentifier: ctx.frame,
        overallFrameIdentifier: ctx.frame,
        playerCarIndex: ctx.playerCarIndex,
      },
      lapCars
    ),
    ctx.nowMs
  );
  assert.equal(lRes.accepted, true);
}

describe('HF-F1-C (AUD-F1-03) — Track Map Geometry Retention During Pit Stops', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  beforeEach(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('hf_f1_c_test_reset');
  });

  after(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('hf_f1_c_suite_cleanup');
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('1. retains partial geometry across pit stays of 12s, 16s, 30s, 60s, and 120s with active UDP session without falsifying timestamps', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420101n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_600_000_000,
      frame: 100,
      sessionTime: 120.0,
    };

    sendSessionHeartbeat(ctx);
    const lastOnTrackMs = feedOnTrackArc(ctx, {
      startDistM: 60,
      steps: 110,
      lapNum: 3,
      carPosition: 22,
      includeOpponent: true,
    });

    const prePit = buildF1TrackMapSnapshot(lastOnTrackMs + 50, f1TelemetryState);
    assert.equal(prePit.available, true);
    assert.equal(prePit.source, 'player_live_partial');
    assert.equal(prePit.closed, false);
    assert.equal(prePit.freshness.confirmedLaps, 0);
    assert.equal(prePit.freshness.fresh, true);
    assert.equal(prePit.freshness.sessionFresh, true);
    assert.equal(prePit.freshness.sampleFresh, true);
    assert.ok(prePit.observedBuckets >= 100);

    const checkpointsMs = [11_500, 12_000, 16_000, 30_000, 60_000, 120_000];
    let elapsed = 0;

    for (const targetMs of checkpointsMs) {
      while (elapsed < targetMs) {
        elapsed += 500;
        feedPitFrame(ctx, {
          dtMs: 500,
          pitStatus: 2,
          driverStatus: 2,
          carPosition: 22,
          lapNum: 3,
          lapDistance: 1450,
          includeSessionHeartbeat: elapsed % 2000 === 0,
          includeOpponent: true,
        });
      }

      const snap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
      assert.equal(snap.available, true, `Expected retained partial geometry at +${targetMs}ms`);
      assert.equal(snap.source, 'player_live_partial');
      assert.equal(snap.closed, false);
      assert.equal(snap.freshness.confirmedLaps, 0);
      assert.equal(snap.freshness.sessionFresh, true);
      assert.equal(snap.updatedAtMs, lastOnTrackMs, 'updatedAtMs must never be falsified');
      assert.equal(snap.freshness.lastSampleAtMs, lastOnTrackMs, 'lastSampleAtMs must never be falsified');
      assert.equal(snap.freshness.ageMs, targetMs, 'ageMs must reflect exact real elapsed time');
      assert.equal(snap.observedBuckets, prePit.observedBuckets);
      assert.equal(snap.coverage, prePit.coverage);

      if (targetMs < 12_000) {
        assert.equal(snap.freshness.sampleFresh, true);
        assert.equal(snap.freshness.fresh, true);
      } else {
        assert.equal(snap.freshness.sampleFresh, false);
        assert.equal(snap.freshness.fresh, false);
      }
    }
  });

  it('2. preserves confirmed circuit geometry as available and fresh during prolonged pit stops (12s to 120s)', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420102n,
      trackId: MADRID_TRACK_ID,
      trackLength: 1200,
      playerCarIndex: 0,
      nowMs: 1_760_610_000_000,
      frame: 100,
      sessionTime: 50.0,
    };

    sendSessionHeartbeat(ctx);
    // Complete full clean Lap 1 (0..1197 m with <= 5 m bucket step) and cross into Lap 2 to confirm geometry
    feedOnTrackArc(ctx, {
      startDistM: 2,
      steps: 266,
      stepMeters: 4.5,
      dtMs: 80,
      lapNum: 1,
      carPosition: 5,
    });
    const lastOnTrackMs = feedOnTrackArc(ctx, {
      startDistM: 3,
      steps: 8,
      stepMeters: 4.5,
      dtMs: 80,
      lapNum: 2,
      carPosition: 5,
    });

    const prePit = buildF1TrackMapSnapshot(lastOnTrackMs + 20, f1TelemetryState);
    assert.equal(prePit.available, true);
    assert.equal(prePit.source, 'player_confirmed');
    assert.equal(prePit.closed, true);
    assert.ok(prePit.freshness.confirmedLaps >= 1);

    let elapsed = 0;
    for (const targetMs of [12_000, 30_000, 60_000, 120_000]) {
      while (elapsed < targetMs) {
        elapsed += 1000;
        feedPitFrame(ctx, {
          dtMs: 1000,
          pitStatus: 2,
          driverStatus: 0,
          carPosition: 5,
          lapNum: 2,
          lapDistance: 120,
          includeSessionHeartbeat: elapsed % 2000 === 0,
        });
      }
      const snap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
      assert.equal(snap.available, true);
      assert.equal(snap.source, 'player_confirmed');
      assert.equal(snap.closed, true);
      assert.ok(snap.freshness.confirmedLaps >= 1);
      assert.equal(snap.freshness.sessionFresh, true);
      assert.equal(snap.freshness.sampleFresh, false);
      assert.equal(snap.freshness.fresh, true);
      assert.equal(snap.freshness.ageMs, targetMs);
    }
  });

  it('3. handles pit entry with carPosition === 0 without rejecting LapData or dropping retained partial geometry', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420103n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_620_000_000,
      frame: 200,
      sessionTime: 80.0,
    };

    sendSessionHeartbeat(ctx);
    const lastOnTrackMs = feedOnTrackArc(ctx, {
      startDistM: 120,
      steps: 60,
      lapNum: 3,
      carPosition: 22,
    });
    const prePit = buildF1TrackMapSnapshot(lastOnTrackMs + 20, f1TelemetryState);
    assert.equal(prePit.available, true);
    assert.equal(prePit.source, 'player_live_partial');

    // Pit entry + box dwell for 30s with carPosition === 0
    for (let elapsed = 500; elapsed <= 30_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: elapsed < 4000 ? 1 : 2,
        driverStatus: 2,
        carPosition: 0,
        lapNum: 3,
        lapDistance: 900,
        worldX: 5500,
        worldZ: -4400,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    assert.equal(f1TelemetryState.pitStatus, 2);
    const snap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(snap.available, true);
    assert.equal(snap.source, 'player_live_partial');
    assert.equal(snap.freshness.sessionFresh, true);
    assert.equal(snap.freshness.sampleFresh, false);
    assert.equal(snap.freshness.fresh, false);
    assert.equal(snap.observedBuckets, prePit.observedBuckets);
    assert.deepEqual(snap.bounds, prePit.bounds);
  });

  it('4. excludes in-lap (2), pit lane (1/2), garage (0), and out-lap (3) coordinates while retaining prior partial geometry', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420104n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_630_000_000,
      frame: 300,
      sessionTime: 90.0,
    };

    sendSessionHeartbeat(ctx);
    const lastOnTrackMs = feedOnTrackArc(ctx, {
      startDistM: 80,
      steps: 55,
      lapNum: 3,
      carPosition: 18,
    });
    const prePit = buildF1TrackMapSnapshot(lastOnTrackMs + 20, f1TelemetryState);
    assert.equal(prePit.available, true);
    assert.ok(prePit.bounds !== null);

    // Phase A: In-lap (pitStatus=0, driverStatus=2) — 5s with extreme off-track pit-entry coords
    for (let i = 0; i < 10; i++) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 0,
        driverStatus: 2,
        carPosition: 18,
        lapNum: 3,
        lapDistance: 800 + i * 20,
        worldX: 9000,
        worldZ: 9000,
        speedX: 35,
        speedZ: 0,
        includeSessionHeartbeat: i % 4 === 0,
      });
    }

    // Phase B: Pit lane (pitStatus=1) — 5s
    for (let i = 0; i < 10; i++) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 1,
        driverStatus: 2,
        carPosition: 18,
        lapNum: 3,
        lapDistance: 1000 + i * 10,
        worldX: -9500,
        worldZ: 8500,
        speedX: 22,
        speedZ: 0,
        includeSessionHeartbeat: i % 4 === 0,
      });
    }

    // Phase C: Pit area & garage (pitStatus=2, driverStatus=0) — 15s (total > 25s)
    for (let i = 0; i < 30; i++) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 0,
        carPosition: 18,
        lapNum: 3,
        lapDistance: 1120,
        worldX: -8800,
        worldZ: -8800,
        speedX: 0,
        speedZ: 0,
        includeSessionHeartbeat: i % 4 === 0,
      });
    }

    // Phase D: Out-lap on next lap (pitStatus=0, driverStatus=3, lapNum=4) — 8s (total 33s)
    for (let i = 0; i < 16; i++) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 0,
        driverStatus: 3,
        carPosition: 20,
        lapNum: 4,
        lapDistance: 100 + i * 25,
        worldX: 7777,
        worldZ: -7777,
        speedX: 40,
        speedZ: 10,
        includeSessionHeartbeat: i % 4 === 0,
      });
    }

    const postCycle = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(postCycle.available, true);
    assert.equal(postCycle.source, 'player_live_partial');
    assert.equal(postCycle.closed, false);
    assert.equal(postCycle.freshness.confirmedLaps, 0);
    assert.equal(postCycle.freshness.sessionFresh, true);
    assert.equal(postCycle.freshness.sampleFresh, false);
    assert.equal(postCycle.freshness.fresh, false);
    assert.equal(postCycle.observedBuckets, prePit.observedBuckets);
    assert.deepEqual(postCycle.bounds, prePit.bounds, 'Garage/pit/in-lap/out-lap coords must NEVER alter track bounds');
    assert.equal(postCycle.updatedAtMs, lastOnTrackMs);
  });

  it('5. resumes normal track collection cleanly after pit exit into eligible on-track conditions', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420105n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_640_000_000,
      frame: 400,
      sessionTime: 100.0,
    };

    sendSessionHeartbeat(ctx);
    const prePitSampleMs = feedOnTrackArc(ctx, {
      startDistM: 100,
      steps: 50,
      lapNum: 3,
      carPosition: 22,
    });
    const prePit = buildF1TrackMapSnapshot(prePitSampleMs + 20, f1TelemetryState);

    // Stay in pits for 30s
    for (let elapsed = 500; elapsed <= 30_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 22,
        lapNum: 3,
        lapDistance: 750,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    const duringPit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(duringPit.available, true);
    assert.equal(duringPit.freshness.sampleFresh, false);
    assert.equal(duringPit.freshness.fresh, false);

    // Exit pits onto track on Lap 4 at a new track section (dist 1200..1680 m, driverStatus=4, pitStatus=0)
    const resumedMs = feedOnTrackArc(ctx, {
      startDistM: 1200,
      steps: 40,
      lapNum: 4,
      carPosition: 21,
      driverStatus: 4,
    });

    const afterRecovery = buildF1TrackMapSnapshot(resumedMs + 50, f1TelemetryState);
    assert.equal(afterRecovery.available, true);
    assert.equal(afterRecovery.source, 'player_live_partial');
    assert.equal(afterRecovery.freshness.sessionFresh, true);
    assert.equal(afterRecovery.freshness.sampleFresh, true);
    assert.equal(afterRecovery.freshness.fresh, true);
    assert.equal(afterRecovery.updatedAtMs, resumedMs);
    assert.ok(
      afterRecovery.observedBuckets > prePit.observedBuckets,
      `Expected resumed collection to grow observedBuckets (${afterRecovery.observedBuckets} > ${prePit.observedBuckets})`
    );
    assert.ok(
      afterRecovery.coverage > prePit.coverage,
      `Expected resumed collection to grow coverage (${afterRecovery.coverage} > ${prePit.coverage})`
    );
    assert.ok(
      afterRecovery.segments.length >= 2,
      'Disjoint pre-pit and post-pit arcs must remain separate segments without bridging across pit gap'
    );
  });

  it('6. remains unavailable (SEM GEOMETRIA) when no initial track geometry has been collected', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420106n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_650_000_000,
      frame: 50,
      sessionTime: 10.0,
    };

    sendSessionHeartbeat(ctx);
    // Only garage/pit samples for 20s, zero valid on-track samples
    for (let elapsed = 500; elapsed <= 20_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 0,
        carPosition: 22,
        lapNum: 1,
        lapDistance: 0,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    const snap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(snap.available, false);
    assert.equal(snap.source, 'none');
    assert.equal(snap.observedBuckets, 0);
    assert.deepEqual(snap.segments, []);
    assert.equal(snap.bounds, null);
    assert.equal(snap.freshness.fresh, false);

    const hudMeta = resolveTrackMapStatusMeta(snap, true);
    assert.equal(hudMeta.label, 'SEM GEOMETRIA');

    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    assert.equal(ovGeom.available, false);
  });

  it('7. expires retained geometry on UDP disconnection (!sessionFresh) and never shows obsolete car markers when Motion expires', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420107n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_660_000_000,
      frame: 100,
      sessionTime: 50.0,
    };

    sendSessionHeartbeat(ctx);
    feedOnTrackArc(ctx, {
      startDistM: 100,
      steps: 50,
      lapNum: 3,
      carPosition: 10,
      includeOpponent: true,
    });

    // Subcase A: Motion/LapData stop for 15s, ONLY Session heartbeats keep arriving (sessionFresh=true, motionFresh=false)
    for (let i = 1; i <= 5; i++) {
      ctx.frame += 1;
      ctx.sessionTime += 3.0;
      ctx.nowMs += 3000;
      sendSessionHeartbeat(ctx);
    }

    const snapSessionOnly = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(snapSessionOnly.available, true, 'Partial geometry remains retained while sessionFresh=true');
    assert.equal(snapSessionOnly.freshness.sessionFresh, true);
    assert.equal(snapSessionOnly.freshness.sampleFresh, false);
    assert.equal(snapSessionOnly.freshness.fresh, false);

    const apiSnapStaleMotion = buildF1TelemetryApiSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(apiSnapStaleMotion.playerMotion, null, 'Expired Motion must NEVER expose obsolete playerMotion');
    for (const opp of apiSnapStaleMotion.opponents) {
      assert.equal(opp.motionAvailable, false, 'Expired Motion must NEVER expose obsolete opponent coordinates');
    }
    const ovStaleMotion = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    assert.equal(ovStaleMotion.cars.length, 0, 'Overlay must NEVER present obsolete car markers when Motion expired');

    // Subcase B: Full UDP disconnection (advance 13s with zero UDP packets -> sessionFresh=false)
    const disconnectedMs = ctx.nowMs + 13_000;
    const snapDisconnected = buildF1TrackMapSnapshot(disconnectedMs, f1TelemetryState);
    assert.equal(snapDisconnected.available, false);
    assert.equal(snapDisconnected.source, 'none');
    assert.equal(snapDisconnected.observedBuckets, 0);
    assert.deepEqual(snapDisconnected.segments, []);
    assert.equal(snapDisconnected.bounds, null);
    assert.equal(snapDisconnected.freshness.sessionFresh, false);
    assert.equal(snapDisconnected.freshness.fresh, false);

    // Subcase C: Session marked INACTIVE must immediately hide geometry even with recent lastPacketAtMs
    const snapInactive = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      sessionLifecycleState: 'INACTIVE',
    });
    assert.equal(snapInactive.available, false);
    assert.equal(snapInactive.freshness.sessionFresh, false);
  });

  it('8. never reuses retained partial geometry across sessionUID, trackId, trackLength, or playerCarIndex changes', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420108n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_670_000_000,
      frame: 100,
      sessionTime: 50.0,
    };

    sendSessionHeartbeat(ctx);
    feedOnTrackArc(ctx, {
      startDistM: 100,
      steps: 45,
      lapNum: 2,
      carPosition: 12,
    });

    // Enter pits past 15s so partial geometry is in retained state
    for (let elapsed = 500; elapsed <= 15_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 12,
        lapNum: 2,
        lapDistance: 700,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    const baseRetained = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(baseRetained.available, true);

    // Direct snapshot identity guards (all 4 dimensions)
    const diffSession = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      sessionUID: '999999999999',
    });
    assert.equal(diffSession.available, false);
    assert.equal(diffSession.observedBuckets, 0);

    const diffTrackId = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      trackId: 3,
    });
    assert.equal(diffTrackId.available, false);
    assert.equal(diffTrackId.observedBuckets, 0);

    const diffTrackLen = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      trackLength: 5412,
    });
    assert.equal(diffTrackLen.available, false);
    assert.equal(diffTrackLen.observedBuckets, 0);

    const diffPlayerIdx = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      playerCarIndex: 5,
    });
    assert.equal(diffPlayerIdx.available, false);
    assert.equal(diffPlayerIdx.observedBuckets, 0);

    // Non-2026 format guard (must NEVER expand Track Map geometry beyond UDP 2026)
    const non2026 = buildF1TrackMapSnapshot(ctx.nowMs, {
      ...f1TelemetryState,
      packetFormat: 2025,
    });
    assert.equal(non2026.available, false);

    // Real UDP session switch resets Track Map state completely
    ctx.sessionUID = 20260420999n;
    ctx.frame = 1;
    ctx.sessionTime = 1.0;
    ctx.nowMs += 500;
    sendSessionHeartbeat(ctx);
    const afterSwitch = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterSwitch.available, false);
    assert.equal(afterSwitch.observedBuckets, 0);
  });

  it('9. preserves Flashback pruning before pit entry and never resurrects pruned buckets during pit stay', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420109n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_680_000_000,
      frame: 100,
      sessionTime: 50.0,
    };

    sendSessionHeartbeat(ctx);
    // Collect 60 buckets across frames 101..160
    feedOnTrackArc(ctx, {
      startDistM: 100,
      steps: 60,
      lapNum: 3,
      carPosition: 14,
    });
    const preFlbk = buildF1TrackMapSnapshot(ctx.nowMs + 20, f1TelemetryState);
    assert.ok(preFlbk.observedBuckets >= 55);

    // Trigger Flashback event rewinding to frame 125 (pruning frames >= 125)
    ctx.frame += 1;
    ctx.sessionTime += 0.2;
    ctx.nowMs += 200;
    const flbkPacket = buildEventPacket(
      FORMAT_2026,
      {
        sessionUID: ctx.sessionUID,
        sessionTime: ctx.sessionTime,
        frameIdentifier: ctx.frame,
        overallFrameIdentifier: ctx.frame,
        playerCarIndex: ctx.playerCarIndex,
      },
      'FLBK',
      { flashbackFrameIdentifier: 125, flashbackSessionTime: 55.0 }
    );
    const flbkRes = processF1UdpPacketBuffer(flbkPacket, ctx.nowMs);
    assert.equal(flbkRes.accepted, true);
    assert.equal(flbkRes.flashbackDetected, true);

    const postFlbk = buildF1TrackMapSnapshot(ctx.nowMs + 20, f1TelemetryState);
    assert.ok(postFlbk.observedBuckets > 0);
    assert.ok(
      postFlbk.observedBuckets < preFlbk.observedBuckets,
      `Expected FLBK to prune buckets (${postFlbk.observedBuckets} < ${preFlbk.observedBuckets})`
    );

    // Immediately enter pits for 30s with active UDP session
    for (let elapsed = 500; elapsed <= 30_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 14,
        lapNum: 3,
        lapDistance: 420,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    const pitAfterFlbk = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(pitAfterFlbk.available, true);
    assert.equal(pitAfterFlbk.source, 'player_live_partial');
    assert.equal(pitAfterFlbk.freshness.sessionFresh, true);
    assert.equal(pitAfterFlbk.freshness.sampleFresh, false);
    assert.equal(pitAfterFlbk.freshness.fresh, false);
    assert.equal(
      pitAfterFlbk.observedBuckets,
      postFlbk.observedBuckets,
      'Pruned pre-flashback buckets must NEVER reappear during pit retention'
    );
  });

  it('10. rejects anomalous coordinates, teleports, delayed/stale packets, and survives packet loss without corruption', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420110n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_690_000_000,
      frame: 100,
      sessionTime: 50.0,
    };

    sendSessionHeartbeat(ctx);
    const lastValidMs = feedOnTrackArc(ctx, {
      startDistM: 100,
      steps: 45,
      lapNum: 3,
      carPosition: 15,
    });
    const baselineSnap = buildF1TrackMapSnapshot(lastValidMs + 20, f1TelemetryState);
    assert.equal(baselineSnap.available, true);

    // Direct anomalous sample injections (NaN, teleportation jump, stale packet >12s old, frame misalignment)
    const baseMotion: F1CarMotionRecord = {
      carIdx: 0,
      worldPositionX: Math.cos(650 / MADRID_RADIUS) * MADRID_RADIUS,
      worldPositionY: 0,
      worldPositionZ: Math.sin(650 / MADRID_RADIUS) * MADRID_RADIUS,
      worldVelocityX: 50,
      worldVelocityY: 0,
      worldVelocityZ: 20,
      worldForwardDirX: 1,
      worldForwardDirY: 0,
      worldForwardDirZ: 0,
      worldRightDirX: 0,
      worldRightDirY: 0,
      worldRightDirZ: 1,
      gForceLateral: 0.2,
      gForceLongitudinal: 0.1,
      gForceVertical: 1.0,
      yaw: 0.5,
      pitch: 0,
      roll: 0,
      sessionUID: ctx.sessionUID.toString(),
      overallFrameIdentifier: ctx.frame + 1,
      frameIdentifier: ctx.frame + 1,
      sessionTime: ctx.sessionTime + 0.2,
      receivedAtMs: ctx.nowMs + 200,
    };
    const baseLap: F1CarLapDataRecord = {
      carIdx: 0,
      carPosition: 15,
      currentLapNum: 3,
      lapDistance: 650,
      totalDistance: 2 * MADRID_TRACK_LENGTH + 650,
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
      sessionUID: ctx.sessionUID.toString(),
      overallFrameIdentifier: ctx.frame + 1,
      frameIdentifier: ctx.frame + 1,
      sessionTime: ctx.sessionTime + 0.2,
      receivedAtMs: ctx.nowMs + 200,
    };

    // 10a. Non-finite coordinates
    const nanRes = ingestF1TrackMapSample({
      packetFormat: 2026,
      sessionUID: ctx.sessionUID.toString(),
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      sessionType: 15,
      playerCarIndex: 0,
      motion: { ...baseMotion, worldPositionX: Number.NaN },
      lap: baseLap,
      nowMs: ctx.nowMs + 200,
    });
    assert.equal(nanRes.accepted, false);
    assert.equal(nanRes.reason, 'non_finite_coordinates');

    // 10b. Teleport / shortcut jump (+4000m in 0.2s)
    const teleportRes = ingestF1TrackMapSample({
      packetFormat: 2026,
      sessionUID: ctx.sessionUID.toString(),
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      sessionType: 15,
      playerCarIndex: 0,
      motion: { ...baseMotion, worldPositionX: baseMotion.worldPositionX + 4000 },
      lap: baseLap,
      nowMs: ctx.nowMs + 200,
    });
    assert.equal(teleportRes.accepted, false);
    assert.equal(teleportRes.reason, 'spatial_outlier');

    // 10c. Delayed / stale packet (received 15s ago)
    const staleRes = ingestF1TrackMapSample({
      packetFormat: 2026,
      sessionUID: ctx.sessionUID.toString(),
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      sessionType: 15,
      playerCarIndex: 0,
      motion: { ...baseMotion, receivedAtMs: ctx.nowMs - 15_000 },
      lap: baseLap,
      nowMs: ctx.nowMs + 200,
    });
    assert.equal(staleRes.accepted, false);
    assert.equal(staleRes.reason, 'stale_packet');

    // 10d. Misaligned motion/lap frames
    const misalignRes = ingestF1TrackMapSample({
      packetFormat: 2026,
      sessionUID: ctx.sessionUID.toString(),
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      sessionType: 15,
      playerCarIndex: 0,
      motion: { ...baseMotion, overallFrameIdentifier: ctx.frame + 10 },
      lap: baseLap,
      nowMs: ctx.nowMs + 200,
    });
    assert.equal(misalignRes.accepted, false);
    assert.equal(misalignRes.reason, 'motion_lap_misaligned');

    // 10e. Simulate 20s pit stay with intermittent packet loss (2s gaps between frames)
    for (let i = 0; i < 10; i++) {
      ctx.frame += 5; // dropped frames
      feedPitFrame(ctx, {
        dtMs: 2000,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 15,
        lapNum: 3,
        lapDistance: 640,
        includeSessionHeartbeat: true,
      });
    }

    const afterAnomalies = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterAnomalies.available, true);
    assert.equal(afterAnomalies.freshness.fresh, false);
    assert.equal(afterAnomalies.observedBuckets, baselineSnap.observedBuckets);
    assert.deepEqual(afterAnomalies.bounds, baselineSnap.bounds);
    assert.equal(afterAnomalies.updatedAtMs, lastValidMs);
  });

  it('11. preserves exact coverage, segments, bounds, closed, confirmedLaps, and bounded memory across prolonged pit stop', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420111n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_700_000_000,
      frame: 100,
      sessionTime: 40.0,
    };

    sendSessionHeartbeat(ctx);
    const lastValidMs = feedOnTrackArc(ctx, {
      startDistM: 120,
      steps: 80,
      lapNum: 3,
      carPosition: 19,
    });

    const beforePit = buildF1TrackMapSnapshot(lastValidMs + 20, f1TelemetryState);
    const memBefore = getF1TrackMapMemoryStats();

    // 120s pit stay (240 frames)
    for (let elapsed = 500; elapsed <= 120_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 19,
        lapNum: 3,
        lapDistance: 1100,
        includeSessionHeartbeat: elapsed % 2000 === 0,
      });
    }

    const after120sPit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const memAfter = getF1TrackMapMemoryStats();

    assert.equal(after120sPit.available, true);
    assert.equal(after120sPit.source, 'player_live_partial');
    assert.equal(after120sPit.coverage, beforePit.coverage);
    assert.equal(after120sPit.observedBuckets, beforePit.observedBuckets);
    assert.equal(after120sPit.closed, false);
    assert.equal(after120sPit.freshness.confirmedLaps, 0);
    assert.deepEqual(after120sPit.bounds, beforePit.bounds);
    assert.deepEqual(after120sPit.segments, beforePit.segments);
    assert.equal(after120sPit.updatedAtMs, lastValidMs);
    assert.equal(after120sPit.freshness.lastSampleAtMs, lastValidMs);
    assert.equal(after120sPit.freshness.ageMs, 120_000);

    // Memory bounds & lazy cache stability (zero growth during pit dwell)
    assert.equal(memAfter.typedArrayBytes, memBefore.typedArrayBytes);
    assert.equal(memAfter.cachedPointsCount, memBefore.cachedPointsCount);
    assert.ok(memAfter.typedArrayBytes <= memAfter.maxTheoreticalTypedArrayBytes);
  });

  it('12. maintains end-to-end coherence across API, HUD resolveTrackMapStatusMeta, and Overlay geometry/telemetry snapshots', () => {
    const ctx: SyntheticStreamState = {
      sessionUID: 20260420112n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 0,
      nowMs: 1_760_710_000_000,
      frame: 100,
      sessionTime: 60.0,
    };

    sendSessionHeartbeat(ctx);
    const prePitMs = feedOnTrackArc(ctx, {
      startDistM: 60,
      steps: 90,
      lapNum: 3,
      carPosition: 22,
      includeOpponent: true,
    });

    // Stage 1: Active on-track partial geometry (fresh)
    const snapFresh = buildF1TrackMapSnapshot(prePitMs + 50, f1TelemetryState);
    const hudFresh = resolveTrackMapStatusMeta(snapFresh, true);
    const ovGeomFresh = buildReadOnlyF1OverlayTrackMapGeometryMessage(prePitMs + 50);
    const ovSigFresh = computeOverlayTrackMapGeometrySignature(ovGeomFresh);
    const ovTelFresh = buildReadOnlyF1OverlayTelemetrySnapshot(prePitMs + 50);

    assert.equal(snapFresh.available, true);
    assert.equal(snapFresh.freshness.fresh, true);
    assert.equal(hudFresh.label, 'EM CONSTRUÇÃO');
    assert.equal(hudFresh.isStale, false);
    assert.equal(ovGeomFresh.available, true);
    assert.equal(ovGeomFresh.fresh, true);
    assert.equal(ovGeomFresh.source, 'player_live_partial');
    assert.equal(ovTelFresh.mapMeta.available, true);
    assert.equal(ovTelFresh.mapMeta.fresh, true);
    assert.ok(ovTelFresh.cars.length >= 2);

    // Stage 2: In pits past 16s (retained partial geometry, DESATUALIZADO)
    for (let elapsed = 500; elapsed <= 16_000; elapsed += 500) {
      feedPitFrame(ctx, {
        dtMs: 500,
        pitStatus: 2,
        driverStatus: 2,
        carPosition: 22,
        lapNum: 3,
        lapDistance: 1200,
        includeSessionHeartbeat: elapsed % 2000 === 0,
        includeOpponent: true,
      });
    }

    const snapPitStale = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const hudPitStale = resolveTrackMapStatusMeta(snapPitStale, true);
    const ovGeomPitStale = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovSigPitStale = computeOverlayTrackMapGeometrySignature(ovGeomPitStale);
    const ovTelPitStale = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);

    assert.equal(snapPitStale.available, true);
    assert.equal(snapPitStale.freshness.fresh, false);
    assert.equal(hudPitStale.label, 'DESATUALIZADO');
    assert.equal(hudPitStale.isStale, true);
    assert.notEqual(hudPitStale.label, 'SEM GEOMETRIA');
    assert.equal(ovGeomPitStale.available, true);
    assert.equal(ovGeomPitStale.fresh, false);
    assert.equal(ovGeomPitStale.source, 'player_live_partial');
    assert.equal(ovGeomPitStale.closed, false);
    assert.ok(ovGeomPitStale.segments.length > 0);
    assert.notEqual(
      ovSigPitStale,
      ovSigFresh,
      'Overlay geometry signature must change when fresh flips true -> false so worker updates to DESATUALIZADO'
    );
    assert.equal(ovTelPitStale.mapMeta.available, true);
    assert.equal(ovTelPitStale.mapMeta.fresh, false);
    assert.equal(ovTelPitStale.mapMeta.source, 'player_live_partial');
    assert.equal(ovTelPitStale.mapMeta.confirmedLaps, 0);
    assert.ok(ovTelPitStale.cars.length >= 2, 'Live cars keep projecting onto retained geometry while Motion is fresh');

    // Stage 3: Exit pits and resume track collection -> transitions back to EM CONSTRUÇÃO / fresh=true
    const resumedMs = feedOnTrackArc(ctx, {
      startDistM: 1500,
      steps: 30,
      lapNum: 4,
      carPosition: 21,
      driverStatus: 4,
      includeOpponent: true,
    });

    const snapResumed = buildF1TrackMapSnapshot(resumedMs + 50, f1TelemetryState);
    const hudResumed = resolveTrackMapStatusMeta(snapResumed, true);
    const ovGeomResumed = buildReadOnlyF1OverlayTrackMapGeometryMessage(resumedMs + 50);
    const ovSigResumed = computeOverlayTrackMapGeometrySignature(ovGeomResumed);
    const ovTelResumed = buildReadOnlyF1OverlayTelemetrySnapshot(resumedMs + 50);

    assert.equal(snapResumed.available, true);
    assert.equal(snapResumed.freshness.fresh, true);
    assert.equal(snapResumed.freshness.sampleFresh, true);
    assert.equal(hudResumed.label, 'EM CONSTRUÇÃO');
    assert.equal(hudResumed.isStale, false);
    assert.equal(ovGeomResumed.available, true);
    assert.equal(ovGeomResumed.fresh, true);
    assert.notEqual(ovSigResumed, ovSigPitStale);
    assert.equal(ovTelResumed.mapMeta.available, true);
    assert.equal(ovTelResumed.mapMeta.fresh, true);
  });
});
