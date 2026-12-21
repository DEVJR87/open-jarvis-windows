/**
 * STARK VALIDATION — HF-2026-PIT-EXIT PERMANENT REGRESSION SUITE
 *
 * Covers the three proven defects from AUD-2026-PIT-EXIT on F1 25 Season Pack 2026 (UDP 2026, 24-car grid, Circuit #42):
 *  - Pending -> Staged visual availability after invalidated pre-pit lap without relaxing definitive confirmation
 *  - driverStatus validation executed BEFORE destructive pending lap transition/clearing (in-lap, out-lap, garage)
 *  - Equivalent partial-geometry viewport framing across HUD (F1TrackMapPanel.tsx) and Overlay math parity (f1OverlayWorker.ps1)
 *  - Off-viewport opponent label suppression and outlier/corrupt coordinate rejection
 */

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
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  f1TelemetryState,
  buildF1TelemetryApiSnapshot,
} from '../../src/server/f1TelemetryEngine.ts';
import {
  resetF1TrackMapState,
  buildF1TrackMapSnapshot,
} from '../../src/server/f1TrackMapEngine.ts';
import {
  buildReadOnlyF1OverlayTrackMapGeometryMessage,
  buildReadOnlyF1OverlayTelemetrySnapshot,
} from '../../src/server/f1OverlayEngine.ts';
import { resetRadioArbiterState } from '../../src/server/radioArbiter.ts';
import {
  computeTrackMapTransform,
  projectTrackPoint,
  resolveActiveTrackMapCars,
  resolveEffectiveTrackMapFramingBounds,
  resolveTrackMapStatusMeta,
  createInitialTrackMapFramingRetentionState,
  resolvePlayerIdentityFromTrackMapInputs,
  stepTrackMapFramingRetentionState,
  type F1TrackMapClientBounds,
  type F1TrackMapFramingRetentionState,
  type F1TrackMapFramingInvalidationReason,
} from '../../src/components/F1TrackMapPanel.tsx';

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
const PLAYER_IDX = 21; // P22 in a 24-car grid (22 active cars: 0..21, 2 inactive: 22..23)

interface GridSimCtx {
  sessionUID: bigint;
  trackId: number;
  trackLength: number;
  playerCarIndex: number;
  nowMs: number;
  frame: number;
  overallFrame?: number;
  sessionTime: number;
}

function pointOnCircuit(distM: number, trackLength: number, radialOffsetM = 0) {
  const radius = trackLength / (2 * Math.PI) + radialOffsetM;
  const angle = (((distM % trackLength) + trackLength) % trackLength) / trackLength * Math.PI * 2;
  const x = Math.cos(angle) * radius;
  const z = Math.sin(angle) * radius;
  const tx = -Math.sin(angle);
  const tz = Math.cos(angle);
  return { x, z, tx, tz, yaw: Math.atan2(tx, tz) };
}

function sendSession(
  ctx: GridSimCtx,
  opts?: { totalLaps?: number; sessionType?: number; allowDuplicate?: boolean }
): void {
  const buf = buildSessionPacket(
    FORMAT_2026,
    {
      sessionUID: ctx.sessionUID,
      sessionTime: ctx.sessionTime,
      frameIdentifier: ctx.frame,
      overallFrameIdentifier: ctx.overallFrame ?? ctx.frame,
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
  if (!opts?.allowDuplicate) {
    assert.equal(res.accepted, true, `Session packet must be accepted, got ${res.reason}`);
  }
}

function sendGridFrame(
  ctx: GridSimCtx,
  opts: {
    playerDistM: number;
    playerLap: number;
    playerPitStatus?: number;
    playerDriverStatus?: number;
    playerLapInvalid?: number;
    playerCarPos?: number;
    playerSpeedMs?: number;
    playerRadialOffsetM?: number;
    overridePlayerWorld?: { x: number; z: number };
    activeCarCount?: number;
    motionFrameOffset?: number;
    motionTimeOffset?: number;
    corruptSlots?: Record<number, { x: number; z: number }>;
    dtMs?: number;
    freezeTime?: boolean;
  }
): void {
  const dtMs = opts.dtMs ?? 75;
  ctx.nowMs += dtMs;
  if (!opts.freezeTime) {
    ctx.frame += 1;
    if (typeof ctx.overallFrame === 'number') {
      ctx.overallFrame += 1;
    }
    ctx.sessionTime += dtMs / 1000;
  }

  const activeCount = opts.activeCarCount ?? 22;
  const speed = opts.playerSpeedMs ?? 55;
  const lapCars: Array<Record<string, number>> = [];
  const motionCars: Array<Record<string, number>> = [];

  for (let i = 0; i < 24; i++) {
    const isPlayer = i === ctx.playerCarIndex;
    const isActive = isPlayer || i < activeCount;

    if (isPlayer) {
      const pt = pointOnCircuit(
        opts.playerDistM,
        ctx.trackLength,
        opts.playerRadialOffsetM ?? 0
      );
      lapCars.push({
        carIndex: i,
        carPosition: opts.playerCarPos ?? 22,
        currentLapNum: opts.playerLap,
        pitStatus: opts.playerPitStatus ?? 0,
        driverStatus: opts.playerDriverStatus ?? 4,
        resultStatus: 2,
        currentLapInvalid: opts.playerLapInvalid ?? 0,
        lapDistance: opts.playerDistM,
        totalDistance: (opts.playerLap - 1) * ctx.trackLength + opts.playerDistM,
      });
      motionCars.push({
        carIndex: i,
        x: opts.overridePlayerWorld ? opts.overridePlayerWorld.x : pt.x,
        y: 0,
        z: opts.overridePlayerWorld ? opts.overridePlayerWorld.z : pt.z,
        vx: pt.tx * speed,
        vy: 0,
        vz: pt.tz * speed,
        yaw: pt.yaw,
      });
    } else if (isActive) {
      const oppDist = (opts.playerDistM + 260 + i * 235) % ctx.trackLength;
      const pt = pointOnCircuit(oppDist, ctx.trackLength, i % 2 === 0 ? 2.5 : -2.5);
      const corrupt = opts.corruptSlots?.[i];
      lapCars.push({
        carIndex: i,
        carPosition: i + 1,
        currentLapNum: opts.playerLap,
        pitStatus: 0,
        driverStatus: 4,
        resultStatus: 2,
        currentLapInvalid: 0,
        lapDistance: oppDist,
        totalDistance: (opts.playerLap - 1) * ctx.trackLength + oppDist,
      });
      motionCars.push({
        carIndex: i,
        x: corrupt ? corrupt.x : pt.x,
        y: 0,
        z: corrupt ? corrupt.z : pt.z,
        vx: pt.tx * 60,
        vy: 0,
        vz: pt.tz * 60,
        yaw: pt.yaw,
      });
    } else {
      lapCars.push({
        carIndex: i,
        carPosition: 0,
        currentLapNum: 0,
        pitStatus: 0,
        driverStatus: 0,
        resultStatus: 0,
        currentLapInvalid: 0,
        lapDistance: 0,
        totalDistance: 0,
      });
      motionCars.push({
        carIndex: i,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: 0,
      });
    }
  }

  const mFrame = ctx.frame + (opts.motionFrameOffset ?? 0);
  const oFrame = (ctx.overallFrame ?? ctx.frame) + (opts.motionFrameOffset ?? 0);
  const mTime = ctx.sessionTime + (opts.motionTimeOffset ?? 0);

  processF1UdpPacketBuffer(
    buildMotionPacket(
      FORMAT_2026,
      {
        sessionUID: ctx.sessionUID,
        sessionTime: mTime,
        frameIdentifier: mFrame,
        overallFrameIdentifier: oFrame,
        playerCarIndex: ctx.playerCarIndex,
      },
      motionCars as any
    ),
    ctx.nowMs
  );
  processF1UdpPacketBuffer(
    buildLapDataPacket(
      FORMAT_2026,
      {
        sessionUID: ctx.sessionUID,
        sessionTime: ctx.sessionTime,
        frameIdentifier: ctx.frame,
        overallFrameIdentifier: ctx.overallFrame ?? ctx.frame,
        playerCarIndex: ctx.playerCarIndex,
      },
      lapCars as any
    ),
    ctx.nowMs
  );
}

function driveArc(
  ctx: GridSimCtx,
  opts: {
    startM: number;
    endM: number;
    stepM?: number;
    lap: number;
    invalid?: number;
    pitStatus?: number;
    driverStatus?: number;
    carPos?: number;
    speedMs?: number;
    radialOffsetM?: number;
  }
): void {
  const step = opts.stepM ?? 4;
  for (let d = opts.startM; d <= opts.endM; d += step) {
    sendGridFrame(ctx, {
      playerDistM: d,
      playerLap: opts.lap,
      playerLapInvalid: opts.invalid ?? 0,
      playerPitStatus: opts.pitStatus ?? 0,
      playerDriverStatus: opts.driverStatus ?? 4,
      playerCarPos: opts.carPos ?? 22,
      playerSpeedMs: opts.speedMs ?? 55,
      playerRadialOffsetM: opts.radialOffsetM ?? 0,
      dtMs: 75,
    });
  }
}

/**
 * Pure mathematical mirror of f1OverlayWorker.ps1's ResolveEffectiveTrackBounds + ComputeTrackTransform + ProjectTrackPoint.
 * Note: This verifies mathematical projection parity offline and is NOT a live Windows WPF execution.
 */
function evaluateOverlayMathProjection(params: {
  ovGeom: ReturnType<typeof buildReadOnlyF1OverlayTrackMapGeometryMessage>;
  ovTel: ReturnType<typeof buildReadOnlyF1OverlayTelemetrySnapshot>;
  retainedBounds: F1TrackMapClientBounds | null;
  viewportW?: number;
  viewportH?: number;
}): {
  tfValid: boolean;
  inView: number;
  oob: number;
  effectiveBounds: F1TrackMapClientBounds | null;
  scale: number;
  centerX: number;
  centerZ: number;
} {
  const vw = params.viewportW ?? 360;
  const vh = params.viewportH ?? 180;
  const { ovGeom, ovTel } = params;
  if (!ovGeom.available || ovGeom.segments.length === 0 || !ovGeom.bounds) {
    return {
      tfValid: false,
      inView: 0,
      oob: 0,
      effectiveBounds: null,
      scale: 0,
      centerX: 0,
      centerZ: 0,
    };
  }

  const framing = resolveEffectiveTrackMapFramingBounds({
    geomBounds: {
      minX: ovGeom.bounds.minX,
      maxX: ovGeom.bounds.maxX,
      minZ: ovGeom.bounds.minZ,
      maxZ: ovGeom.bounds.maxZ,
      width: ovGeom.bounds.maxX - ovGeom.bounds.minX,
      height: ovGeom.bounds.maxZ - ovGeom.bounds.minZ,
    },
    closed: ovGeom.closed,
    coverage: ovGeom.coverage,
    source: ovGeom.source,
    trackLength: ovGeom.trackLength,
    activeCars: ovTel.cars.map((c) => ({
      worldPositionX: c.x,
      worldPositionZ: c.z,
      isOut: c.out,
    })),
    retainedBounds: params.retainedBounds,
  });

  if (!framing) {
    return {
      tfValid: false,
      inView: 0,
      oob: 0,
      effectiveBounds: null,
      scale: 0,
      centerX: 0,
      centerZ: 0,
    };
  }

  const b = framing.bounds;
  const rawSpanX = Math.max(0, b.maxX - b.minX);
  const rawSpanZ = Math.max(0, b.maxZ - b.minZ);
  const isEarly = !ovGeom.closed && ovGeom.coverage < 0.35;
  const minSpan = isEarly
    ? ovGeom.trackLength && ovGeom.trackLength > 0
      ? Math.max(20, Math.min(200, ovGeom.trackLength * 0.06))
      : 50
    : 20;
  const pad = Math.max(14, Math.min(20, Math.min(vw, vh) * 0.085));
  const safeSpanX = Math.max(rawSpanX, minSpan);
  const safeSpanZ = Math.max(rawSpanZ, minSpan);
  const scale = Math.min((vw - pad * 2) / safeSpanX, (vh - pad * 2) / safeSpanZ);
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;

  let inView = 0;
  let oob = 0;
  for (const c of ovTel.cars) {
    const sx = vw / 2 + (c.x - cx) * scale;
    const sy = vh / 2 + (c.z - cz) * scale;
    if (sx >= 0 && sx <= vw && sy >= 0 && sy <= vh) {
      inView += 1;
    } else {
      oob += 1;
    }
  }

  return {
    tfValid: Number.isFinite(scale) && scale > 0,
    inView,
    oob,
    effectiveBounds: framing.nextRetainedBounds,
    scale,
    centerX: cx,
    centerZ: cz,
  };
}

function countHudProjectedCars(
  nowMs: number,
  retainedBounds: F1TrackMapClientBounds | null,
  vw = 380,
  vh = 200
) {
  const tm = buildF1TrackMapSnapshot(nowMs, f1TelemetryState);
  const api = buildF1TelemetryApiSnapshot(nowMs);
  const activeCars = resolveActiveTrackMapCars({
    opponents: api.opponents as any,
    playerMotion: api.playerMotion as any,
    playerCarIndex: api.playerCarIndex,
    playerPosition: api.position,
    playerPitStatus: api.pitStatus,
    sessionUID: api.sessionUID,
  });
  const framing = resolveEffectiveTrackMapFramingBounds({
    geomBounds: tm.bounds,
    closed: tm.closed,
    coverage: tm.coverage,
    source: tm.source,
    trackLength: tm.trackLength,
    activeCars,
    retainedBounds,
  });
  const tf = computeTrackMapTransform({
    bounds: framing?.bounds ?? tm.bounds,
    segments: tm.segments,
    viewportWidth: vw,
    viewportHeight: vh,
    padding: 16,
    trackLength: tm.trackLength,
    closed: tm.closed,
    coverage: tm.coverage,
    source: tm.source,
    allowAutoRotate: false,
  });
  let inView = 0;
  let oob = 0;
  if (tf) {
    for (const c of activeCars) {
      const pt = projectTrackPoint(c.worldPositionX, c.worldPositionZ, tf);
      if (pt && pt.sx >= 0 && pt.sx <= vw && pt.sy >= 0 && pt.sy <= vh) {
        inView += 1;
      } else {
        oob += 1;
      }
    }
  }
  return { tm, api, activeCars, framing, tf, inView, oob };
}

describe('STARK HF-2026-PIT-EXIT — Track Map Geometry & Opponent Visibility (UDP 2026, 24-car grid)', () => {
  before(() => {
    installStrictNetworkGuard();
  });

  after(() => {
    restoreNetworkGuard();
  });

  beforeEach(() => {
    resetNetworkGuardCounters();
    resetF1SessionTelemetryState();
    resetF1TrackMapState('test_init');
    resetRadioArbiterState();
  });

  it('1. preserves ~90% geometry across invalidated pre-pit lap -> >20s pit stop -> pit exit (driverStatus=4) without collapsing to 0%/3% and without falsely confirming the lap', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050101n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_000_000_000,
      frame: 100,
      sessionTime: 10.0,
    };

    sendSession(ctx);
    // Scenario 1: Invalidated lap with ~90% geometry before pit entry
    driveArc(ctx, { startM: 8, endM: 4950, lap: 2, invalid: 1 });
    const prePit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(prePit.available, true);
    assert.ok(prePit.coverage >= 0.88, `Expected >=88% pre-pit coverage, got ${prePit.coverage}`);
    assert.equal(prePit.source, 'player_live_partial');
    assert.equal(prePit.freshness.confirmedLaps, 0);

    // Scenario 2: Pit entry + >20s pit stay (25s total) crossing finish line inside pit lane (Lap 2 -> Lap 3)
    for (let i = 0; i < 5; i++) {
      sendGridFrame(ctx, {
        playerDistM: 5050 + i * 60,
        playerLap: 2,
        playerPitStatus: 1,
        playerDriverStatus: 4,
        playerLapInvalid: 1,
        playerSpeedMs: 22,
        dtMs: 400,
      });
    }
    for (let s = 0; s < 25; s++) {
      sendSession(ctx);
      sendGridFrame(ctx, {
        playerDistM: 50,
        playerLap: 3,
        playerPitStatus: 2,
        playerDriverStatus: 4,
        playerLapInvalid: 0,
        playerSpeedMs: 0,
        dtMs: 1000,
      });
    }
    const inPit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(inPit.available, true);
    assert.equal(inPit.observedBuckets, prePit.observedBuckets);
    assert.equal(inPit.freshness.sessionFresh, true);
    assert.equal(inPit.freshness.sampleFresh, false);

    // Scenario 3: Pit exit with driverStatus=4 on Frame 0 and 165m (~3%) into Lap 3
    sendGridFrame(ctx, {
      playerDistM: 180,
      playerLap: 3,
      playerPitStatus: 0,
      playerDriverStatus: 4,
      playerLapInvalid: 0,
      playerSpeedMs: 44.4,
      dtMs: 100,
    });
    const exitFrame0 = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(exitFrame0.available, true);
    assert.ok(
      exitFrame0.observedBuckets >= prePit.observedBuckets,
      `90% -> 0% collapse forbidden on pit exit frame 0 (had ${prePit.observedBuckets}, got ${exitFrame0.observedBuckets})`
    );
    assert.equal(exitFrame0.source, 'player_live_partial', 'Must NOT promote invalidated lap to confirmed');
    assert.equal(exitFrame0.closed, false);
    assert.equal(exitFrame0.freshness.confirmedLaps, 0);

    driveArc(ctx, { startM: 184, endM: 344, lap: 3, invalid: 0, pitStatus: 0, driverStatus: 4, speedMs: 44.4 });
    const hudAfterExit = countHudProjectedCars(ctx.nowMs, null);
    assert.ok(
      hudAfterExit.tm.coverage >= 0.88,
      `90% -> 3% collapse forbidden after pit exit (got ${(hudAfterExit.tm.coverage * 100).toFixed(1)}%)`
    );
    assert.equal(hudAfterExit.tm.source, 'player_live_partial');
    assert.equal(hudAfterExit.tm.freshness.confirmedLaps, 0);
    assert.equal(hudAfterExit.activeCars.length, 22);
    assert.equal(hudAfterExit.inView, 22, 'All 22 active cars must be framed inside HUD viewport');
    assert.equal(hudAfterExit.oob, 0);

    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTel = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    const ovProj = evaluateOverlayMathProjection({ ovGeom, ovTel, retainedBounds: null });
    assert.equal(ovProj.tfValid, true);
    assert.equal(ovTel.cars.length, 22);
    assert.equal(ovProj.inView, 22, 'All 22 active cars must be framed inside Overlay equivalent projection');
    assert.equal(ovProj.oob, 0);
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
  });

  it('2. preserves pending geometry on pit exit with driverStatus=3 (out-lap) and across a complete out-lap without destructive clearPendingLapBuffers', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050102n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_010_000_000,
      frame: 200,
      sessionTime: 20.0,
    };

    sendSession(ctx);
    driveArc(ctx, { startM: 8, endM: 4950, lap: 2, invalid: 1 });
    const prePit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.ok(prePit.coverage >= 0.88);

    // Pit stay (Lap 2 -> Lap 3)
    sendGridFrame(ctx, { playerDistM: 50, playerLap: 3, playerPitStatus: 2, playerDriverStatus: 4, playerSpeedMs: 0, dtMs: 1000 });

    // Scenario 4: Pit exit with driverStatus=3 (out-lap)
    sendGridFrame(ctx, {
      playerDistM: 180,
      playerLap: 3,
      playerPitStatus: 0,
      playerDriverStatus: 3,
      playerLapInvalid: 0,
      playerSpeedMs: 44.4,
      dtMs: 100,
    });
    const atOutLapExit = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(atOutLapExit.available, true);
    assert.equal(
      atOutLapExit.observedBuckets,
      prePit.observedBuckets,
      'driverStatus=3 guard must run BEFORE clearPendingLapBuffers'
    );
    assert.equal(atOutLapExit.freshness.pendingLapBuckets, prePit.freshness.pendingLapBuckets);
    assert.deepEqual(atOutLapExit.bounds, prePit.bounds);

    // Scenario 5: Complete out-lap with driverStatus=3 (must not wipe geometry or inject off-track coords)
    for (let d = 200; d <= 5400; d += 40) {
      if (d % 400 === 0) sendSession(ctx);
      sendGridFrame(ctx, {
        playerDistM: d,
        playerLap: 3,
        playerPitStatus: 0,
        playerDriverStatus: 3,
        playerLapInvalid: 0,
        playerSpeedMs: 65,
        overridePlayerWorld: { x: 8500, z: -8500 },
        dtMs: 250,
      });
    }
    const endOutLap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(endOutLap.available, true);
    assert.equal(endOutLap.observedBuckets, prePit.observedBuckets);
    assert.deepEqual(endOutLap.bounds, prePit.bounds, 'Out-lap coordinates must never pollute bounds');
    assert.equal(endOutLap.source, 'player_live_partial');

    // Return to flying lap (driverStatus=1) on Lap 4 -> clean transition & collection resumes
    driveArc(ctx, { startM: 12, endM: 220, lap: 4, invalid: 0, pitStatus: 0, driverStatus: 1, speedMs: 60 });
    const afterOutLap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterOutLap.available, true);
    assert.ok(afterOutLap.observedBuckets >= prePit.observedBuckets);
    assert.equal(afterOutLap.freshness.fresh, true);
  });

  it('3. handles Drive Through without stopping (pitStatus 0->1->0) and two consecutive pit lane passes cleanly without dropping geometry or opponents', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050103n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_020_000_000,
      frame: 300,
      sessionTime: 30.0,
    };

    sendSession(ctx);
    // Lap 2 invalidated (~90%) -> First pit stop (with pitStatus=2) -> Lap 3
    driveArc(ctx, { startM: 8, endM: 4950, lap: 2, invalid: 1 });
    const lap2Snap = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    for (let i = 0; i < 6; i++) {
      sendSession(ctx);
      sendGridFrame(ctx, { playerDistM: 40, playerLap: 3, playerPitStatus: 2, playerDriverStatus: 4, playerSpeedMs: 0, dtMs: 1000 });
    }
    // Exit pit 1 into Lap 3 and drive full Lap 3 (also invalidated)
    driveArc(ctx, { startM: 180, endM: 4950, lap: 3, invalid: 1, pitStatus: 0, driverStatus: 4, speedMs: 62 });
    const midLap3 = countHudProjectedCars(ctx.nowMs, null);
    assert.ok(midLap3.tm.coverage >= 0.88);
    assert.equal(midLap3.inView, 22);
    assert.equal(midLap3.oob, 0);

    // Scenario 6 & 7: Drive Through (pitStatus 0->1->0, NEVER pitStatus=2) as second consecutive pit pass -> Lap 4
    for (let i = 0; i < 6; i++) {
      sendGridFrame(ctx, {
        playerDistM: 5050 + i * 70,
        playerLap: 3,
        playerPitStatus: 1,
        playerDriverStatus: 4,
        playerLapInvalid: 1,
        playerSpeedMs: 22,
        dtMs: 400,
      });
    }
    sendGridFrame(ctx, {
      playerDistM: 120,
      playerLap: 4,
      playerPitStatus: 1,
      playerDriverStatus: 4,
      playerLapInvalid: 0,
      playerSpeedMs: 22,
      dtMs: 400,
    });
    // Exit Drive Through on Lap 4
    driveArc(ctx, { startM: 180, endM: 340, lap: 4, invalid: 0, pitStatus: 0, driverStatus: 4, speedMs: 52 });

    const afterDtHud = countHudProjectedCars(ctx.nowMs, null);
    assert.equal(afterDtHud.tm.available, true);
    assert.ok(afterDtHud.tm.observedBuckets >= lap2Snap.observedBuckets);
    assert.equal(afterDtHud.tm.freshness.confirmedLaps, 0, 'Drive-through laps must never inflate confirmedValidLaps');
    assert.equal(afterDtHud.inView, 22);
    assert.equal(afterDtHud.oob, 0);

    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTel = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    const ovProj = evaluateOverlayMathProjection({ ovGeom, ovTel, retainedBounds: null });
    assert.equal(ovProj.inView, 22);
    assert.equal(ovProj.oob, 0);
  });

  it('4. Circuit #42 (24-car grid, 22 active) with <10% partial geometry (~3%) frames all 22 distributed opponents in both HUD and Overlay math without fabricating track segments', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050104n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_030_000_000,
      frame: 400,
      sessionTime: 40.0,
    };

    sendSession(ctx);
    // Scenario 8, 9, 10: Only 160m (~3% coverage, <10%) collected on Circuit #42 with 22 active cars spread around full 5470m loop
    driveArc(ctx, { startM: 180, endM: 340, lap: 1, invalid: 0, speedMs: 45 });

    const hud = countHudProjectedCars(ctx.nowMs, null);
    assert.equal(hud.tm.available, true);
    assert.ok(hud.tm.coverage > 0 && hud.tm.coverage < 0.1, `Expected <10% partial coverage, got ${(hud.tm.coverage * 100).toFixed(1)}%`);
    assert.equal(hud.tm.segments.length, 1, 'Must never fabricate fictitious circuit segments');
    assert.ok(hud.tm.observedBuckets <= 45, 'Real geometry buckets must remain strictly real');
    assert.equal(hud.activeCars.length, 22);
    assert.equal(hud.inView, 22, 'All 22 active cars must stay inside HUD viewport even at 3% geometry');
    assert.equal(hud.oob, 0);

    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTel = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    const ovProj = evaluateOverlayMathProjection({ ovGeom, ovTel, retainedBounds: null });
    assert.equal(ovGeom.segments.length, 1);
    assert.equal(ovTel.cars.length, 22);
    assert.equal(ovTel.mapMeta.activeCars, 22);
    assert.equal(ovProj.inView, 22, 'All 22 active cars must stay inside Overlay equivalent projection even at 3% geometry');
    assert.equal(ovProj.oob, 0);
  });

  it('5. rejects NaN, Infinity, (0,0), extreme coordinates, and isolated teleport outliers during partial framing without distorting viewport scale', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050105n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_040_000_000,
      frame: 500,
      sessionTime: 50.0,
    };

    sendSession(ctx);
    driveArc(ctx, { startM: 180, endM: 340, lap: 1, invalid: 0, speedMs: 45 });

    // Inject corrupt / outlier coordinates into slots 2, 3, 4, 5
    sendGridFrame(ctx, {
      playerDistM: 344,
      playerLap: 1,
      corruptSlots: {
        2: { x: Number.NaN, z: 100 },
        3: { x: 0, z: 0 },
        4: { x: 50000, z: -50000 },
        5: { x: 3200, z: 3200 }, // Isolated teleport inside 25km but far outside circuit consensus
      },
      dtMs: 80,
    });

    const tm = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const api = buildF1TelemetryApiSnapshot(ctx.nowMs);
    const activeCars = resolveActiveTrackMapCars({
      opponents: api.opponents as any,
      playerMotion: api.playerMotion as any,
      playerCarIndex: api.playerCarIndex,
      playerPosition: api.position,
      playerPitStatus: api.pitStatus,
      sessionUID: api.sessionUID,
    });

    const framing = resolveEffectiveTrackMapFramingBounds({
      geomBounds: tm.bounds,
      closed: tm.closed,
      coverage: tm.coverage,
      source: tm.source,
      trackLength: tm.trackLength,
      activeCars: [
        ...activeCars,
        { worldPositionX: Number.POSITIVE_INFINITY, worldPositionZ: 10 },
        { worldPositionX: 0, worldPositionZ: 0 },
        { worldPositionX: 45000, worldPositionZ: 45000 },
        { worldPositionX: 3300, worldPositionZ: 3300 },
      ],
      retainedBounds: null,
    });

    assert.ok(framing !== null);
    assert.ok(framing.rejectedOutliers >= 4, `Expected >=4 rejected outliers, got ${framing.rejectedOutliers}`);
    const spanX = framing.bounds.maxX - framing.bounds.minX;
    const spanZ = framing.bounds.maxZ - framing.bounds.minZ;
    assert.ok(spanX <= MADRID_RADIUS * 2.15, `Outliers must not inflate X span (got ${spanX.toFixed(1)}m)`);
    assert.ok(spanZ <= MADRID_RADIUS * 2.15, `Outliers must not inflate Z span (got ${spanZ.toFixed(1)}m)`);
  });

  it('6. preserves previous framing within the same session/circuit (no abrupt zoom oscillation) and resets immediately on session, circuit, or player change', () => {
    const geomSmall: F1TrackMapClientBounds = {
      minX: 800,
      maxX: 870,
      minZ: 100,
      maxZ: 250,
      width: 70,
      height: 150,
    };
    const fullCircuitRetained: F1TrackMapClientBounds = {
      minX: -870,
      maxX: 870,
      minZ: -870,
      maxZ: 870,
      width: 1740,
      height: 1740,
    };

    // Same session/circuit: retained bounds prevent sudden inward zoom snap even if fewer cars appear briefly
    const retainedRes = resolveEffectiveTrackMapFramingBounds({
      geomBounds: geomSmall,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [{ worldPositionX: 850, worldPositionZ: 180 }],
      retainedBounds: fullCircuitRetained,
    });
    assert.ok(retainedRes !== null);
    assert.equal(retainedRes.usedRetainedBounds, true);
    assert.equal(retainedRes.bounds.minX, -870);
    assert.equal(retainedRes.bounds.maxX, 870);

    // Distant/incoherent retained bounds (e.g. different track origin far away) must be rejected even if mistakenly passed
    const incoherentRetained: F1TrackMapClientBounds = {
      minX: 9000,
      maxX: 10500,
      minZ: 9000,
      maxZ: 10500,
      width: 1500,
      height: 1500,
    };
    const resetRes = resolveEffectiveTrackMapFramingBounds({
      geomBounds: geomSmall,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [{ worldPositionX: 850, worldPositionZ: 180 }],
      retainedBounds: incoherentRetained,
    });
    assert.ok(resetRes !== null);
    assert.equal(resetRes.usedRetainedBounds, false);
    assert.equal(resetRes.bounds.minX, geomSmall.minX);
  });

  it('7. preserves geometry during Motion/LapData desynchronization and temporary carPosition === 0', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050107n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_060_000_000,
      frame: 600,
      sessionTime: 60.0,
    };

    sendSession(ctx);
    driveArc(ctx, { startM: 8, endM: 2500, lap: 2, invalid: 1 });
    const baseline = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.ok(baseline.observedBuckets > 400);

    // Scenario 12: Motion/LapData desync (frameDelta = 5, dt = 0.5s)
    for (let i = 0; i < 12; i++) {
      sendGridFrame(ctx, {
        playerDistM: 2520 + i * 20,
        playerLap: 2,
        playerLapInvalid: 1,
        motionFrameOffset: -5,
        motionTimeOffset: -0.5,
        dtMs: 150,
      });
    }
    const afterDesync = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterDesync.available, true);
    assert.equal(afterDesync.observedBuckets, baseline.observedBuckets);

    // Scenario 13: Temporary carPosition === 0
    sendGridFrame(ctx, {
      playerDistM: 2780,
      playerLap: 2,
      playerCarPos: 0,
      playerLapInvalid: 1,
      dtMs: 150,
    });
    const afterZeroPos = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterZeroPos.available, true);
    assert.ok(afterZeroPos.observedBuckets >= baseline.observedBuckets);
  });

  it('8. handles game pause (frozen frames > 12s & UDP silence > 12s) and recovers immediately upon resume without losing geometry', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050108n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_070_000_000,
      frame: 700,
      sessionTime: 70.0,
    };

    sendSession(ctx);
    driveArc(ctx, { startM: 8, endM: 3200, lap: 2, invalid: 1 });
    const beforePause = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.ok(beforePause.coverage >= 0.55);

    // Scenario 14a: Paused game emitting frozen frames for 15s (duplicate frames rejected by engine)
    for (let s = 0; s < 15; s++) {
      sendSession(ctx, { allowDuplicate: true });
      sendGridFrame(ctx, {
        playerDistM: 3200,
        playerLap: 2,
        playerSpeedMs: 44.4,
        dtMs: 1000,
        freezeTime: true,
      });
    }
    const pausedFrozen = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(pausedFrozen.available, false);
    assert.equal(pausedFrozen.freshness.sessionFresh, false);

    // Scenario 14b: Total UDP silence > 12s
    ctx.nowMs += 13_000;
    const pausedSilent = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(pausedSilent.available, false);

    // Scenario 14c: Resume -> immediate geometry recovery + all 22 cars in viewport
    ctx.frame += 1;
    ctx.sessionTime += 0.1;
    sendSession(ctx);
    sendGridFrame(ctx, { playerDistM: 3208, playerLap: 2, playerSpeedMs: 52, dtMs: 100 });
    const resumedHud = countHudProjectedCars(ctx.nowMs, null);
    assert.equal(resumedHud.tm.available, true);
    assert.ok(resumedHud.tm.observedBuckets >= beforePause.observedBuckets);
    assert.equal(resumedHud.inView, 22);
    assert.equal(resumedHud.oob, 0);
  });

  it('9. preserves Flashback pruning and full isolation across sessionUID, trackId, trackLength, and playerCarIndex changes', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050109n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_080_000_000,
      frame: 800,
      sessionTime: 80.0,
    };

    sendSession(ctx);
    driveArc(ctx, { startM: 8, endM: 3500, lap: 2, invalid: 1 });
    const preFlbk = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);

    // Scenario 15: Flashback prunes recent buckets cleanly
    const targetFrame = ctx.frame - 35;
    const targetTime = ctx.sessionTime - 2.6;
    ctx.nowMs += 100;
    processF1UdpPacketBuffer(
      buildEventPacket(
        FORMAT_2026,
        {
          sessionUID: ctx.sessionUID,
          sessionTime: targetTime,
          frameIdentifier: targetFrame,
          overallFrameIdentifier: ctx.frame + 1,
          playerCarIndex: ctx.playerCarIndex,
        },
        'FLBK',
        { flashbackFrameIdentifier: targetFrame, flashbackSessionTime: targetTime }
      ),
      ctx.nowMs
    );
    const postFlbk = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(postFlbk.available, true);
    assert.ok(
      postFlbk.observedBuckets < preFlbk.observedBuckets,
      'Flashback must prune reverted buckets from pending'
    );
    assert.ok(postFlbk.observedBuckets > 500, 'Valid buckets prior to Flashback target must survive');

    // Scenario 16a: Legitimate sessionUID change resets Track Map cleanly
    ctx.sessionUID = 2026059999n;
    ctx.nowMs += 500;
    ctx.frame = 10;
    ctx.sessionTime = 1.0;
    sendSession(ctx);
    const afterSessionChange = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterSessionChange.available, false);
    assert.equal(afterSessionChange.observedBuckets, 0);

    // Scenario 16b: Track change resets Track Map cleanly
    driveArc(ctx, { startM: 8, endM: 600, lap: 1, invalid: 0 });
    assert.equal(buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState).available, true);
    ctx.trackId = 5; // Monaco
    ctx.trackLength = 3337;
    ctx.nowMs += 200;
    ctx.frame += 1;
    ctx.sessionTime += 0.2;
    sendSession(ctx);
    const afterTrackChange = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterTrackChange.available, false);
    assert.equal(afterTrackChange.observedBuckets, 0);

    // Scenario 16c: Player car index change resets Track Map cleanly
    driveArc(ctx, { startM: 8, endM: 400, lap: 1, invalid: 0 });
    assert.equal(buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState).available, true);
    ctx.playerCarIndex = 4;
    ctx.nowMs += 200;
    ctx.frame += 1;
    ctx.sessionTime += 0.2;
    sendSession(ctx);
    const afterPlayerChange = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(afterPlayerChange.available, false);
    assert.equal(afterPlayerChange.observedBuckets, 0);
  });

  it('10. preserves shortcut rejection (>12m grass cut in invalidated lap) and supersedes single-pass invalid staged preview with clean lap trajectory', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050110n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_090_000_000,
      frame: 900,
      sessionTime: 90.0,
    };

    sendSession(ctx);
    // Clean initial segment on Lap 2 up to 1000m, then invalidated + attempted 45m grass shortcut within neighbor window
    driveArc(ctx, { startM: 8, endM: 1000, lap: 2, invalid: 0 });
    const preShortcut = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    for (let d = 1004; d <= 1020; d += 4) {
      sendGridFrame(ctx, {
        playerDistM: d,
        playerLap: 2,
        playerLapInvalid: 1,
        playerRadialOffsetM: 45, // 45m off-track shortcut -> must be rejected as spatial_outlier
        dtMs: 75,
      });
    }
    const afterShortcut = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    assert.equal(
      afterShortcut.observedBuckets,
      preShortcut.observedBuckets,
      '45m grass shortcut during invalidated lap must be rejected as spatial_outlier'
    );
    assert.deepEqual(
      afterShortcut.bounds,
      preShortcut.bounds,
      'Rejected shortcut coordinates must never alter Track Map bounds'
    );

    // Now test clean-lap superseding a slightly offset (~14m? no, ~6m valid then 16m on next clean lap) single-pass invalid staged bucket
    resetF1SessionTelemetryState();
    resetF1TrackMapState('clean_supersede_test');
    const ctx2: GridSimCtx = {
      sessionUID: 2026050111n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_095_000_000,
      frame: 100,
      sessionTime: 10.0,
    };
    sendSession(ctx2);
    // Invalidated Lap 2 shifted +14m radially (smoothly continuous along itself, never confirmed)
    driveArc(ctx2, { startM: 8, endM: 1200, lap: 2, invalid: 1, radialOffsetM: 14 });
    // Pit stop -> exit on Lap 3 cleanly on the true 0m racing line (14m > 12m invalid max divergence)
    sendGridFrame(ctx2, { playerDistM: 40, playerLap: 3, playerPitStatus: 2, playerSpeedMs: 0, dtMs: 1000 });
    driveArc(ctx2, { startM: 8, endM: 400, lap: 3, invalid: 0, radialOffsetM: 0 });

    const snapLap3 = buildF1TrackMapSnapshot(ctx2.nowMs, f1TelemetryState);
    assert.equal(snapLap3.available, true);
    assert.equal(snapLap3.source, 'player_live_partial');
    assert.equal(snapLap3.freshness.confirmedLaps, 0);
    // Bucket at ~200m (bucketIndex 40) must reflect the clean 0m racing line rather than blending with +14m invalid staged
    const pt200 = snapLap3.segments.flat().find((p) => p.bucketIndex === 40);
    assert.ok(pt200 !== undefined);
    const truePt200 = pointOnCircuit(200, MADRID_TRACK_LENGTH, 0);
    const errFromCleanM = Math.hypot(pt200.x - truePt200.x, pt200.z - truePt200.z);
    assert.ok(
      errFromCleanM < 6,
      `Clean pending bucket must supersede disagreeing 1-pass invalid staged preview (error=${errFromCleanM.toFixed(2)}m)`
    );
  });

  it('11. verifies 100% confirmed geometry remains authoritative, closed, and undisturbed by off-track cars', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050112n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_100_000_000,
      frame: 1000,
      sessionTime: 100.0,
    };

    sendSession(ctx);
    // Scenario 19: Full 100% clean Lap 1 -> confirmed
    driveArc(ctx, { startM: 4, endM: 5464, lap: 1, invalid: 0 });
    driveArc(ctx, { startM: 8, endM: 120, lap: 2, invalid: 0 });

    const hud = countHudProjectedCars(ctx.nowMs, null);
    assert.equal(hud.tm.available, true);
    assert.equal(hud.tm.source, 'player_confirmed');
    assert.equal(hud.tm.closed, true);
    assert.ok(hud.tm.coverage >= 0.99);
    assert.equal(hud.tm.freshness.confirmedLaps, 1);
    assert.equal(resolveTrackMapStatusMeta(hud.tm as any, true).label, 'CIRCUITO FECHADO');
    assert.equal(hud.inView, 22);
    assert.equal(hud.oob, 0);

    // In confirmed complete mode, framing uses exact circuit bounds and ignores distant car outliers
    const framing = resolveEffectiveTrackMapFramingBounds({
      geomBounds: hud.tm.bounds,
      closed: true,
      coverage: hud.tm.coverage,
      source: 'player_confirmed',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [{ worldPositionX: 2800, worldPositionZ: 2800 }],
      retainedBounds: null,
    });
    assert.ok(framing !== null);
    assert.equal(framing.expandedByCars, false);
    assert.equal(framing.bounds.minX, hud.tm.bounds!.minX);
    assert.equal(framing.bounds.maxX, hud.tm.bounds!.maxX);
  });

  it('12. verifies HUD and Overlay mathematical projection parity + structural guardrails in f1OverlayWorker.ps1 (offline static verification, not live WPF execution)', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026050113n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_110_000_000,
      frame: 1100,
      sessionTime: 110.0,
    };

    sendSession(ctx);
    // Partial 3% geometry with 22 cars spread around Circuit #42
    driveArc(ctx, { startM: 180, endM: 340, lap: 1, invalid: 0, speedMs: 45 });

    const hud = countHudProjectedCars(ctx.nowMs, null, 360, 180);
    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTel = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    const ov = evaluateOverlayMathProjection({
      ovGeom,
      ovTel,
      retainedBounds: null,
      viewportW: 360,
      viewportH: 180,
    });

    assert.ok(hud.tf !== null && ov.tfValid);
    assert.equal(hud.inView, 22);
    assert.equal(ov.inView, 22);
    assert.equal(hud.oob, 0);
    assert.equal(ov.oob, 0);
    assert.ok(
      Math.abs(hud.tf.centerX - ov.centerX) <= 0.15 &&
        Math.abs(hud.tf.centerZ - ov.centerZ) <= 0.15,
      `HUD and Overlay mathematical framing centers must match within IPC 0.1m rounding (dx=${Math.abs(hud.tf.centerX - ov.centerX).toFixed(4)}, dz=${Math.abs(hud.tf.centerZ - ov.centerZ).toFixed(4)})`
    );

    // Static verification of f1OverlayWorker.ps1 parity clauses (does NOT spawn PowerShell/WPF)
    const ps1Path = path.join(process.cwd(), 'src', 'server', 'workers', 'f1OverlayWorker.ps1');
    const ps1Source = fs.readFileSync(ps1Path, 'utf8');
    assert.match(ps1Source, /function ResolveEffectiveTrackBounds\(/);
    assert.match(ps1Source, /\$script:retainedTrackBounds\s*=/);
    assert.match(ps1Source, /\$edgePad\s*=\s*4\.0/);
    assert.match(ps1Source, /HF-2026-PIT-EXIT/);
  });

  // ============================================================================
  // STARK HF-2026-PIT-EXIT.1 — TRACK MAP FRAMING INTEGRITY (DEFEITOS A, B E C)
  // ============================================================================

  it('13. [Defeito A] rejects exact audit reproduction (5470m, 3%, geom=[100..150,100..200], Car C=(3450,150)) keeping 50m span and immediately rejecting pre-contaminated 3350m retainedBounds', () => {
    const auditGeom: F1TrackMapClientBounds = {
      minX: 100,
      maxX: 150,
      minZ: 100,
      maxZ: 200,
      width: 50,
      height: 100,
    };
    const auditCars = [
      { worldPositionX: 125, worldPositionZ: 150 }, // Car A
      { worldPositionX: 130, worldPositionZ: 155 }, // Car B
      { worldPositionX: 3450, worldPositionZ: 150 }, // Car C (anomalous outlier +3300m)
    ];

    const res = resolveEffectiveTrackMapFramingBounds({
      geomBounds: auditGeom,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: auditCars,
      retainedBounds: null,
    });

    assert.ok(res !== null);
    assert.equal(res.bounds.minX, 100);
    assert.equal(res.bounds.maxX, 150, 'Must stay 50m wide, never 3350m');
    assert.equal(res.bounds.width, 50);
    assert.equal(res.bounds.height, 100);
    assert.equal(res.acceptedCars, 2);
    assert.equal(res.rejectedOutliers, 1);
    assert.equal(res.expandedByCars, false);

    // Even if contaminated 3350m bounds were somehow retained previously, they are rejected immediately
    const contaminatedRetained: F1TrackMapClientBounds = {
      minX: 100,
      maxX: 3450,
      minZ: 100,
      maxZ: 200,
      width: 3350,
      height: 100,
    };
    const recovered = resolveEffectiveTrackMapFramingBounds({
      geomBounds: auditGeom,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150 },
        { worldPositionX: 130, worldPositionZ: 155 },
      ],
      retainedBounds: contaminatedRetained,
    });
    assert.ok(recovered !== null);
    assert.equal(recovered.usedRetainedBounds, false);
    assert.equal(recovered.recoveredFromStaleRetained, true);
    assert.equal(recovered.bounds.width, 50);
    assert.equal(recovered.bounds.maxX, 150);
  });

  it('14. [Defeito A] rejects anomalous coordinates consistently with 1, 2, 3, and 4+ cars available (zero candidates.length >= 4 dependency)', () => {
    const geom: F1TrackMapClientBounds = {
      minX: 100,
      maxX: 150,
      minZ: 100,
      maxZ: 200,
      width: 50,
      height: 100,
    };

    // Test both physical-limit outlier (3450,150 -> d=3300m > 2461.5m)
    // and unbridged mid-range outlier (2200,150 -> d=2050m > maxDirectDist=1914.5m)
    for (const outlierX of [3450, 2200]) {
      const carSets = [
        // 1 car
        [{ worldPositionX: outlierX, worldPositionZ: 150 }],
        // 2 cars
        [
          { worldPositionX: 125, worldPositionZ: 150 },
          { worldPositionX: outlierX, worldPositionZ: 150 },
        ],
        // 3 cars
        [
          { worldPositionX: 125, worldPositionZ: 150 },
          { worldPositionX: 130, worldPositionZ: 155 },
          { worldPositionX: outlierX, worldPositionZ: 150 },
        ],
        // 5 cars (4+ cars)
        [
          { worldPositionX: 115, worldPositionZ: 120 },
          { worldPositionX: 125, worldPositionZ: 150 },
          { worldPositionX: 130, worldPositionZ: 155 },
          { worldPositionX: 140, worldPositionZ: 185 },
          { worldPositionX: outlierX, worldPositionZ: 150 },
        ],
      ];

      for (const cars of carSets) {
        const res = resolveEffectiveTrackMapFramingBounds({
          geomBounds: geom,
          closed: false,
          coverage: 0.03,
          source: 'player_live_partial',
          trackLength: MADRID_TRACK_LENGTH,
          activeCars: cars,
          retainedBounds: null,
        });
        assert.ok(res !== null);
        assert.equal(
          res.bounds.maxX,
          150,
          `Outlier x=${outlierX} must be rejected with ${cars.length} car(s)`
        );
        assert.equal(res.bounds.width, 50);
        assert.equal(res.rejectedOutliers, 1);
      }
    }
  });

  it('15. [Defeito A] rejects two seemingly agreeing disconnected outliers while accepting legitimately bridged circuit chains', () => {
    const geom: F1TrackMapClientBounds = {
      minX: 100,
      maxX: 150,
      minZ: 100,
      maxZ: 200,
      width: 50,
      height: 100,
    };

    // Two agreeing outliers 8.9m apart, both unbridged at ~2050m (> maxDirectDist=1914.5m)
    const agreeingMid = resolveEffectiveTrackMapFramingBounds({
      geomBounds: geom,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150 },
        { worldPositionX: 130, worldPositionZ: 155 },
        { worldPositionX: 2200, worldPositionZ: 150 },
        { worldPositionX: 2208, worldPositionZ: 154 },
      ],
      retainedBounds: null,
    });
    assert.ok(agreeingMid !== null);
    assert.equal(agreeingMid.bounds.width, 50);
    assert.equal(agreeingMid.bounds.maxX, 150);
    assert.equal(agreeingMid.rejectedOutliers, 2);
    assert.equal(agreeingMid.acceptedCars, 2);

    // Two agreeing extreme outliers at ~3300m
    const agreeingFar = resolveEffectiveTrackMapFramingBounds({
      geomBounds: geom,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150 },
        { worldPositionX: 3450, worldPositionZ: 150 },
        { worldPositionX: 3455, worldPositionZ: 152 },
      ],
      retainedBounds: null,
    });
    assert.ok(agreeingFar !== null);
    assert.equal(agreeingFar.bounds.width, 50);
    assert.equal(agreeingFar.rejectedOutliers, 2);
    assert.equal(agreeingFar.acceptedCars, 1);

    // Contrast: a legitimately bridged chain along a long straight (steps <= maxBridgeStep=1300m, total <= maxDistFromGeom=2461.5m) IS accepted
    const bridgedChain = resolveEffectiveTrackMapFramingBounds({
      geomBounds: geom,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      trackLength: MADRID_TRACK_LENGTH,
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150 },
        { worldPositionX: 1200, worldPositionZ: 150 }, // within maxDirectDist=1914.5m
        { worldPositionX: 2200, worldPositionZ: 150 }, // 1000m from bridge car (<=1300m) and span 2100m <= 2461.5m
      ],
      retainedBounds: null,
    });
    assert.ok(bridgedChain !== null);
    assert.equal(bridgedChain.acceptedCars, 3);
    assert.equal(bridgedChain.rejectedOutliers, 0);
    assert.equal(bridgedChain.bounds.maxX, 2200);
  });

  it('16. [Defeito A] recovers framing automatically after transient anomalous expansion disappears while preserving retention during 0-car Motion outages', () => {
    const geom: F1TrackMapClientBounds = {
      minX: 100,
      maxX: 150,
      minZ: 100,
      maxZ: 200,
      width: 50,
      height: 100,
    };

    let state: F1TrackMapFramingRetentionState = createInitialTrackMapFramingRetentionState();

    // Frame 1: transient car within maxDirectDist (1400m <= 1914.5m) expands framing to 1450m
    const step1 = stepTrackMapFramingRetentionState(state, {
      telemetryActive: true,
      sessionUID: '2026060101',
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      currentLap: 1,
      trackMapAvailable: true,
      geomBounds: geom,
      observedBuckets: 30,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150, carIdx: PLAYER_IDX, isPlayer: true },
        { worldPositionX: 1550, worldPositionZ: 150, carIdx: 2, isPlayer: false },
      ],
    });
    state = step1.state;
    assert.ok(step1.bounds !== null);
    assert.equal(step1.bounds.width, 1450);

    // Frames 2..4: temporary Motion outage (0 active cars) -> MUST preserve retention without decaying
    for (let f = 0; f < 3; f++) {
      const outage = stepTrackMapFramingRetentionState(state, {
        telemetryActive: true,
        sessionUID: '2026060101',
        trackId: MADRID_TRACK_ID,
        trackLength: MADRID_TRACK_LENGTH,
        playerCarIndex: PLAYER_IDX,
        currentLap: 1,
        trackMapAvailable: true,
        geomBounds: geom,
        observedBuckets: 30,
        closed: false,
        coverage: 0.03,
        source: 'player_live_partial',
        activeCars: [],
      });
      state = outage.state;
      assert.equal(outage.bounds?.width, 1450, 'Temporary 0-car outage must preserve retained framing');
      assert.equal(outage.state.retainedUnsupportedFrames, 0);
      assert.equal(outage.invalidatedReason, 'none');
    }

    // Frames 5..11 (7 unsupported frames with normal cars only): holds smoothly against flicker
    for (let f = 1; f <= 7; f++) {
      const hold = stepTrackMapFramingRetentionState(state, {
        telemetryActive: true,
        sessionUID: '2026060101',
        trackId: MADRID_TRACK_ID,
        trackLength: MADRID_TRACK_LENGTH,
        playerCarIndex: PLAYER_IDX,
        currentLap: 1,
        trackMapAvailable: true,
        geomBounds: geom,
        observedBuckets: 30,
        closed: false,
        coverage: 0.03,
        source: 'player_live_partial',
        activeCars: [
          { worldPositionX: 125, worldPositionZ: 150, carIdx: PLAYER_IDX, isPlayer: true },
          { worldPositionX: 130, worldPositionZ: 155, carIdx: 1, isPlayer: false },
        ],
      });
      state = hold.state;
      assert.equal(hold.bounds?.width, 1450);
      assert.equal(hold.state.retainedUnsupportedFrames, f);
      assert.equal(hold.invalidatedReason, 'none');
    }

    // Frame 12 (8th consecutive unsupported frame): automatic self-healing back to 50m
    const healed = stepTrackMapFramingRetentionState(state, {
      telemetryActive: true,
      sessionUID: '2026060101',
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      currentLap: 1,
      trackMapAvailable: true,
      geomBounds: geom,
      observedBuckets: 30,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: [
        { worldPositionX: 125, worldPositionZ: 150, carIdx: PLAYER_IDX, isPlayer: true },
        { worldPositionX: 130, worldPositionZ: 155, carIdx: 1, isPlayer: false },
      ],
    });
    assert.equal(healed.invalidatedReason, 'stale_recovery');
    assert.equal(healed.resolution?.recoveredFromStaleRetained, true);
    assert.equal(healed.bounds?.width, 50, 'Framing must recover back to real 50m bounds');
    assert.equal(healed.bounds?.maxX, 150);
    assert.equal(healed.state.retainedUnsupportedFrames, 0);
  });

  it('17. [Defeito A] preserves a single legitimate isolated opponent on the opposite side of Circuit #42 in both HUD and Overlay math', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026060102n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_200_000_000,
      frame: 100,
      sessionTime: 10.0,
    };

    sendSession(ctx);
    // Partial ~3% geometry with ONLY the player + 1 legitimate isolated opponent on the opposite side (~2735m away along track, ~1673m Euclidean)
    const oppDist = (260 + MADRID_TRACK_LENGTH / 2) % MADRID_TRACK_LENGTH;
    const oppPt = pointOnCircuit(oppDist, MADRID_TRACK_LENGTH, 0);

    for (let d = 180; d <= 340; d += 4) {
      sendGridFrame(ctx, {
        playerDistM: d,
        playerLap: 1,
        activeCarCount: 1, // only slot 0 + player (slot 21) active
        corruptSlots: {
          0: { x: oppPt.x, z: oppPt.z },
        },
        dtMs: 75,
      });
    }

    const hud = countHudProjectedCars(ctx.nowMs, null, 360, 180);
    assert.equal(hud.activeCars.length, 2);
    assert.ok(hud.framing !== null);
    assert.equal(hud.framing.rejectedOutliers, 0, 'Legitimate isolated opponent must never be rejected');
    assert.equal(hud.framing.expandedByCars, true);
    assert.equal(hud.inView, 2, 'Player and isolated opponent must both fit inside HUD viewport');
    assert.equal(hud.oob, 0);

    const ovGeom = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTel = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);
    const ov = evaluateOverlayMathProjection({
      ovGeom,
      ovTel,
      retainedBounds: null,
      viewportW: 360,
      viewportH: 180,
    });
    assert.equal(ov.tfValid, true);
    assert.equal(ovTel.cars.length, 2);
    assert.equal(ov.inView, 2, 'Player and isolated opponent must both fit inside Overlay projection');
    assert.equal(ov.oob, 0);
  });

  it('18. [Defeito B] invalidates visual framing retention immediately when player identity changes within the SAME session and circuit (HUD + Overlay IPC cars[].p/cars[].i)', () => {
    const sameSession = '2026060200';
    const smallGeom: F1TrackMapClientBounds = {
      minX: 800,
      maxX: 860,
      minZ: 100,
      maxZ: 220,
      width: 60,
      height: 120,
    };

    // --- HUD visual retention cycle ---
    let hudState = createInitialTrackMapFramingRetentionState();
    const p21Frame = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: true,
      sessionUID: sameSession,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 21,
      currentLap: 2,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 35,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: [
        { carIdx: 21, isPlayer: true, worldPositionX: 830, worldPositionZ: 160 },
        { carIdx: 1, isPlayer: false, worldPositionX: -800, worldPositionZ: -600 },
      ],
    });
    hudState = p21Frame.state;
    assert.equal(hudState.lastKnownPlayerCarIdx, 21);
    assert.equal(hudState.framingKey, `${sameSession}|42|5470|21`);
    assert.ok(p21Frame.bounds !== null && p21Frame.bounds.width > 1600);

    // Transient empty frame (no player reported): must NOT thrash identity or invent an ID
    const emptyTransient = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: true,
      sessionUID: sameSession,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: null,
      currentLap: 2,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 35,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: [],
    });
    hudState = emptyTransient.state;
    assert.equal(hudState.lastKnownPlayerCarIdx, 21);
    assert.equal(emptyTransient.invalidatedReason, 'none');
    assert.ok(emptyTransient.bounds !== null && emptyTransient.bounds.width > 1600);

    // Player changes 21 -> 4 in the EXACT SAME sessionUID, trackId, and trackLength
    const p4Frame = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: true,
      sessionUID: sameSession,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: 4,
      currentLap: 2,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 35,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: [
        { carIdx: 4, isPlayer: true, worldPositionX: 825, worldPositionZ: 155 },
      ],
    });
    assert.equal(p4Frame.invalidatedReason, 'player_change');
    assert.equal(p4Frame.state.lastKnownPlayerCarIdx, 4);
    assert.equal(p4Frame.state.framingKey, `${sameSession}|42|5470|4`);
    assert.equal(p4Frame.bounds?.width, 60, 'Old player retained bounds (1600m+) must be invalidated immediately');

    // --- Overlay IPC parity check (extracting identity strictly from existing cars[].p + cars[].i) ---
    let ovState = createInitialTrackMapFramingRetentionState();
    const ovCarsP21 = [
      { i: 21, p: true, x: 830, z: 160, out: false },
      { i: 1, p: false, x: -800, z: -600, out: false },
    ];
    const ovStep1 = stepTrackMapFramingRetentionState(ovState, {
      telemetryActive: true,
      sessionUID: sameSession,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: null, // Overlay telemetry IPC does not carry a separate playerCarIndex field
      currentLap: 2,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 35,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: ovCarsP21.map((c) => ({
        carIdx: c.i,
        isPlayer: c.p,
        worldPositionX: c.x,
        worldPositionZ: c.z,
        isOut: c.out,
      })),
    });
    ovState = ovStep1.state;
    assert.equal(ovState.lastKnownPlayerCarIdx, 21);
    assert.equal(ovState.framingKey, `${sameSession}|42|5470|21`);
    assert.ok(ovStep1.bounds !== null && ovStep1.bounds.width > 1600);

    // Overlay receives cars[] with new player p=true, i=4 in the same session/circuit
    const ovCarsP4 = [{ i: 4, p: true, x: 825, z: 155, out: false }];
    const ovStep2 = stepTrackMapFramingRetentionState(ovState, {
      telemetryActive: true,
      sessionUID: sameSession,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: null,
      currentLap: 2,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 35,
      closed: false,
      coverage: 0.03,
      source: 'player_live_partial',
      activeCars: ovCarsP4.map((c) => ({
        carIdx: c.i,
        isPlayer: c.p,
        worldPositionX: c.x,
        worldPositionZ: c.z,
        isOut: c.out,
      })),
    });
    assert.equal(ovStep2.invalidatedReason, 'player_change');
    assert.equal(ovStep2.state.lastKnownPlayerCarIdx, 4);
    assert.equal(ovStep2.state.framingKey, `${sameSession}|42|5470|4`);
    assert.equal(ovStep2.bounds?.width, 60);

    // Never invents an ID if no real player flag or index exists
    assert.equal(
      resolvePlayerIdentityFromTrackMapInputs({
        playerCarIndex: null,
        playerMotionCarIdx: null,
        activeCars: [{ carIdx: 3, isPlayer: false }],
        referenceCarIdx: null,
      }),
      null
    );
  });

  it('19. [Defeito C] invalidates visual framing retention on Flashback with partial geometry (HUD + Overlay IPC signals) and lap-boundary Flashback without retaining pruned segments', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026060301n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_300_000_000,
      frame: 200,
      sessionTime: 20.0,
    };

    sendSession(ctx);
    // Drive an arc along the first quarter of the circuit (8m -> 1500m) with ONLY the player active so framing tracks real geometry cleanly
    for (let d = 8; d <= 1500; d += 8) {
      sendGridFrame(ctx, {
        playerDistM: d,
        playerLap: 2,
        playerLapInvalid: 0,
        activeCarCount: 0, // only player (slot 21) active
        dtMs: 100,
      });
    }

    let hudState = createInitialTrackMapFramingRetentionState();
    let ovState = createInitialTrackMapFramingRetentionState();

    const tmPre = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const apiPre = buildF1TelemetryApiSnapshot(ctx.nowMs);
    const ovGeomPre = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTelPre = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);

    const hudPre = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: apiPre.active,
      sessionUID: apiPre.sessionUID,
      trackId: tmPre.trackId,
      trackLength: tmPre.trackLength,
      playerCarIndex: apiPre.playerCarIndex,
      playerMotionCarIdx: apiPre.playerMotion?.carIdx ?? null,
      playerSessionTime: apiPre.playerMotion?.sessionTime ?? null,
      playerFrameIdentifier: apiPre.playerMotion?.frameIdentifier ?? null,
      currentLap: apiPre.currentLap,
      trackMapAvailable: tmPre.available,
      geomBounds: tmPre.bounds,
      observedBuckets: tmPre.observedBuckets,
      closed: tmPre.closed,
      coverage: tmPre.coverage,
      source: tmPre.source,
      referenceCarIdx: tmPre.referenceCarIdx,
      activeCars: resolveActiveTrackMapCars({
        opponents: apiPre.opponents as any,
        playerMotion: apiPre.playerMotion as any,
        playerCarIndex: apiPre.playerCarIndex,
        playerPosition: apiPre.position,
        playerPitStatus: apiPre.pitStatus,
        sessionUID: apiPre.sessionUID,
      }),
    });
    hudState = hudPre.state;

    const ovPre = stepTrackMapFramingRetentionState(ovState, {
      telemetryActive: ovTelPre.active,
      sessionUID: ovGeomPre.sessionUID,
      trackId: ovGeomPre.trackId,
      trackLength: ovGeomPre.trackLength,
      playerCarIndex: null,
      currentLap: ovTelPre.currentLap,
      trackMapAvailable: ovGeomPre.available,
      geomBounds: ovGeomPre.bounds
        ? {
            minX: ovGeomPre.bounds.minX,
            maxX: ovGeomPre.bounds.maxX,
            minZ: ovGeomPre.bounds.minZ,
            maxZ: ovGeomPre.bounds.maxZ,
            width: ovGeomPre.bounds.maxX - ovGeomPre.bounds.minX,
            height: ovGeomPre.bounds.maxZ - ovGeomPre.bounds.minZ,
          }
        : null,
      observedBuckets: ovGeomPre.observedBuckets,
      closed: ovGeomPre.closed,
      coverage: ovGeomPre.coverage,
      source: ovGeomPre.source,
      activeCars: ovTelPre.cars.map((c) => ({
        carIdx: c.i,
        isPlayer: c.p,
        worldPositionX: c.x,
        worldPositionZ: c.z,
        isOut: c.out,
      })),
    });
    ovState = ovPre.state;

    assert.ok(tmPre.bounds !== null && hudPre.bounds !== null && ovPre.bounds !== null);

    // Trigger real FLBK rewinding ~7s (prunes the upper part of the arc, shrinking both observedBuckets and bounds)
    // Per EA F1 25 UDP spec, overallFrameIdentifier keeps advancing monotonically while frameIdentifier & sessionTime rewind.
    const targetFrame = ctx.frame - 70;
    const targetTime = ctx.sessionTime - 7.0;
    ctx.overallFrame = ctx.frame + 1;
    ctx.nowMs += 100;
    processF1UdpPacketBuffer(
      buildEventPacket(
        FORMAT_2026,
        {
          sessionUID: ctx.sessionUID,
          sessionTime: targetTime,
          frameIdentifier: targetFrame,
          overallFrameIdentifier: ctx.overallFrame,
          playerCarIndex: ctx.playerCarIndex,
        },
        'FLBK',
        { flashbackFrameIdentifier: targetFrame, flashbackSessionTime: targetTime }
      ),
      ctx.nowMs
    );
    // Emit post-Flashback frame at the rewound position (~900m) with monotonic overallFrameIdentifier
    ctx.frame = targetFrame;
    ctx.sessionTime = targetTime;
    sendGridFrame(ctx, {
      playerDistM: 900,
      playerLap: 2,
      playerLapInvalid: 0,
      activeCarCount: 0,
      dtMs: 100,
    });

    const tmPost = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const apiPost = buildF1TelemetryApiSnapshot(ctx.nowMs);
    const ovGeomPost = buildReadOnlyF1OverlayTrackMapGeometryMessage(ctx.nowMs);
    const ovTelPost = buildReadOnlyF1OverlayTelemetrySnapshot(ctx.nowMs);

    assert.ok(tmPost.available === true);
    assert.ok(tmPost.observedBuckets < tmPre.observedBuckets, 'Engine must prune post-Flashback buckets');
    assert.ok(tmPost.bounds !== null);

    const hudPost = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: apiPost.active,
      sessionUID: apiPost.sessionUID,
      trackId: tmPost.trackId,
      trackLength: tmPost.trackLength,
      playerCarIndex: apiPost.playerCarIndex,
      playerMotionCarIdx: apiPost.playerMotion?.carIdx ?? null,
      playerSessionTime: apiPost.playerMotion?.sessionTime ?? null,
      playerFrameIdentifier: apiPost.playerMotion?.frameIdentifier ?? null,
      currentLap: apiPost.currentLap,
      trackMapAvailable: tmPost.available,
      geomBounds: tmPost.bounds,
      observedBuckets: tmPost.observedBuckets,
      closed: tmPost.closed,
      coverage: tmPost.coverage,
      source: tmPost.source,
      referenceCarIdx: tmPost.referenceCarIdx,
      activeCars: resolveActiveTrackMapCars({
        opponents: apiPost.opponents as any,
        playerMotion: apiPost.playerMotion as any,
        playerCarIndex: apiPost.playerCarIndex,
        playerPosition: apiPost.position,
        playerPitStatus: apiPost.pitStatus,
        sessionUID: apiPost.sessionUID,
      }),
    });
    assert.equal(hudPost.invalidatedReason, 'flashback_pruned');
    assert.equal(hudPost.resolution?.usedRetainedBounds, false, 'HUD must not retain pre-Flashback pruned bounds');
    assert.ok(
      hudPost.bounds !== null && hudPost.bounds.width < hudPre.bounds.width - 20,
      `HUD post-Flashback width (${hudPost.bounds?.width.toFixed(1)}m) must contract vs pre-Flashback (${hudPre.bounds.width.toFixed(1)}m)`
    );

    const ovPost = stepTrackMapFramingRetentionState(ovState, {
      telemetryActive: ovTelPost.active,
      sessionUID: ovGeomPost.sessionUID,
      trackId: ovGeomPost.trackId,
      trackLength: ovGeomPost.trackLength,
      playerCarIndex: null,
      currentLap: ovTelPost.currentLap,
      trackMapAvailable: ovGeomPost.available,
      geomBounds: ovGeomPost.bounds
        ? {
            minX: ovGeomPost.bounds.minX,
            maxX: ovGeomPost.bounds.maxX,
            minZ: ovGeomPost.bounds.minZ,
            maxZ: ovGeomPost.bounds.maxZ,
            width: ovGeomPost.bounds.maxX - ovGeomPost.bounds.minX,
            height: ovGeomPost.bounds.maxZ - ovGeomPost.bounds.minZ,
          }
        : null,
      observedBuckets: ovGeomPost.observedBuckets,
      closed: ovGeomPost.closed,
      coverage: ovGeomPost.coverage,
      source: ovGeomPost.source,
      activeCars: ovTelPost.cars.map((c) => ({
        carIdx: c.i,
        isPlayer: c.p,
        worldPositionX: c.x,
        worldPositionZ: c.z,
        isOut: c.out,
      })),
    });
    assert.equal(ovPost.invalidatedReason, 'flashback_pruned');
    assert.equal(ovPost.resolution?.usedRetainedBounds, false, 'Overlay must not retain pre-Flashback pruned bounds');
    assert.ok(
      ovPost.bounds !== null && ovPost.bounds.width < ovPre.bounds.width - 20,
      `Overlay post-Flashback width (${ovPost.bounds?.width.toFixed(1)}m) must contract vs pre-Flashback (${ovPre.bounds.width.toFixed(1)}m)`
    );

    // Also verify lap-boundary Flashback (currentLap 3 -> 2 even if observedBuckets unchanged)
    let lapState = createInitialTrackMapFramingRetentionState();
    const smallGeom: F1TrackMapClientBounds = { minX: 100, maxX: 150, minZ: 100, maxZ: 200, width: 50, height: 100 };
    lapState = stepTrackMapFramingRetentionState(lapState, {
      telemetryActive: true,
      sessionUID: '2026060302',
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      currentLap: 3,
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 80,
      closed: false,
      coverage: 0.08,
      source: 'player_live_partial',
      activeCars: [
        { carIdx: PLAYER_IDX, isPlayer: true, worldPositionX: 125, worldPositionZ: 150 },
        { carIdx: 2, isPlayer: false, worldPositionX: 1400, worldPositionZ: 150 },
      ],
    }).state;
    const afterLapFlbk = stepTrackMapFramingRetentionState(lapState, {
      telemetryActive: true,
      sessionUID: '2026060302',
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      currentLap: 2, // regressed from Lap 3 -> Lap 2
      trackMapAvailable: true,
      geomBounds: smallGeom,
      observedBuckets: 80,
      closed: false,
      coverage: 0.08,
      source: 'player_live_partial',
      activeCars: [
        { carIdx: PLAYER_IDX, isPlayer: true, worldPositionX: 125, worldPositionZ: 150 },
      ],
    });
    assert.equal(afterLapFlbk.invalidatedReason, 'flashback_lap');
    assert.equal(afterLapFlbk.bounds?.width, 50);
  });

  it('20. [Defeito C] preserves confirmed 100% geometry and exact viewport framing across Flashback', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026060401n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_400_000_000,
      frame: 100,
      sessionTime: 10.0,
    };

    sendSession(ctx);
    // Complete full clean Lap 1 -> confirmed closed circuit
    driveArc(ctx, { startM: 4, endM: 5464, lap: 1, invalid: 0 });
    driveArc(ctx, { startM: 8, endM: 400, lap: 2, invalid: 0 });

    let hudState = createInitialTrackMapFramingRetentionState();
    const tmPre = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const apiPre = buildF1TelemetryApiSnapshot(ctx.nowMs);
    assert.equal(tmPre.source, 'player_confirmed');
    assert.equal(tmPre.closed, true);

    const preStep = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: apiPre.active,
      sessionUID: apiPre.sessionUID,
      trackId: tmPre.trackId,
      trackLength: tmPre.trackLength,
      playerCarIndex: apiPre.playerCarIndex,
      playerMotionCarIdx: apiPre.playerMotion?.carIdx ?? null,
      playerSessionTime: apiPre.playerMotion?.sessionTime ?? null,
      playerFrameIdentifier: apiPre.playerMotion?.frameIdentifier ?? null,
      currentLap: apiPre.currentLap,
      trackMapAvailable: tmPre.available,
      geomBounds: tmPre.bounds,
      observedBuckets: tmPre.observedBuckets,
      closed: tmPre.closed,
      coverage: tmPre.coverage,
      source: tmPre.source,
      referenceCarIdx: tmPre.referenceCarIdx,
      activeCars: resolveActiveTrackMapCars({
        opponents: apiPre.opponents as any,
        playerMotion: apiPre.playerMotion as any,
        playerCarIndex: apiPre.playerCarIndex,
        playerPosition: apiPre.position,
        playerPitStatus: apiPre.pitStatus,
        sessionUID: apiPre.sessionUID,
      }),
    });
    hudState = preStep.state;

    // Trigger FLBK on Lap 2 (monotonic overallFrameIdentifier, rewound frameIdentifier & sessionTime)
    const targetFrame = ctx.frame - 25;
    const targetTime = ctx.sessionTime - 2.0;
    ctx.overallFrame = ctx.frame + 1;
    ctx.nowMs += 100;
    processF1UdpPacketBuffer(
      buildEventPacket(
        FORMAT_2026,
        {
          sessionUID: ctx.sessionUID,
          sessionTime: targetTime,
          frameIdentifier: targetFrame,
          overallFrameIdentifier: ctx.overallFrame,
          playerCarIndex: ctx.playerCarIndex,
        },
        'FLBK',
        { flashbackFrameIdentifier: targetFrame, flashbackSessionTime: targetTime }
      ),
      ctx.nowMs
    );
    ctx.frame = targetFrame;
    ctx.sessionTime = targetTime;
    sendGridFrame(ctx, { playerDistM: 220, playerLap: 2, playerLapInvalid: 0, dtMs: 100 });

    const tmPost = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
    const apiPost = buildF1TelemetryApiSnapshot(ctx.nowMs);
    const postStep = stepTrackMapFramingRetentionState(hudState, {
      telemetryActive: apiPost.active,
      sessionUID: apiPost.sessionUID,
      trackId: tmPost.trackId,
      trackLength: tmPost.trackLength,
      playerCarIndex: apiPost.playerCarIndex,
      playerMotionCarIdx: apiPost.playerMotion?.carIdx ?? null,
      playerSessionTime: apiPost.playerMotion?.sessionTime ?? null,
      playerFrameIdentifier: apiPost.playerMotion?.frameIdentifier ?? null,
      currentLap: apiPost.currentLap,
      trackMapAvailable: tmPost.available,
      geomBounds: tmPost.bounds,
      observedBuckets: tmPost.observedBuckets,
      closed: tmPost.closed,
      coverage: tmPost.coverage,
      source: tmPost.source,
      referenceCarIdx: tmPost.referenceCarIdx,
      activeCars: resolveActiveTrackMapCars({
        opponents: apiPost.opponents as any,
        playerMotion: apiPost.playerMotion as any,
        playerCarIndex: apiPost.playerCarIndex,
        playerPosition: apiPost.position,
        playerPitStatus: apiPost.pitStatus,
        sessionUID: apiPost.sessionUID,
      }),
    });

    assert.equal(tmPost.available, true);
    assert.equal(tmPost.closed, true);
    assert.equal(tmPost.source, 'player_confirmed');
    assert.equal(postStep.invalidatedReason, 'flashback_temporal');
    assert.deepEqual(
      postStep.bounds,
      tmPost.bounds,
      'Confirmed circuit bounds must remain exact and authoritative after Flashback'
    );
    const hudCheck = countHudProjectedCars(ctx.nowMs, postStep.state.retainedBounds);
    assert.equal(hudCheck.inView, 22);
    assert.equal(hudCheck.oob, 0);
  });

  it('21. [Defeitos A/B/C] preserves visual framing retention continuously across pit entry, >20s pit stay, pit exit, Drive Through, temporary Motion loss, and legitimate car count reduction (zero false Flashback)', () => {
    const ctx: GridSimCtx = {
      sessionUID: 2026060501n,
      trackId: MADRID_TRACK_ID,
      trackLength: MADRID_TRACK_LENGTH,
      playerCarIndex: PLAYER_IDX,
      nowMs: 1_761_500_000_000,
      frame: 100,
      sessionTime: 10.0,
    };

    sendSession(ctx);
    let hudState = createInitialTrackMapFramingRetentionState();
    const seenReasons: F1TrackMapFramingInvalidationReason[] = [];

    const tickHud = (overrideEmptyCars = false) => {
      const tm = buildF1TrackMapSnapshot(ctx.nowMs, f1TelemetryState);
      const api = buildF1TelemetryApiSnapshot(ctx.nowMs);
      const cars = overrideEmptyCars
        ? []
        : resolveActiveTrackMapCars({
            opponents: api.opponents as any,
            playerMotion: api.playerMotion as any,
            playerCarIndex: api.playerCarIndex,
            playerPosition: api.position,
            playerPitStatus: api.pitStatus,
            sessionUID: api.sessionUID,
          });
      const step = stepTrackMapFramingRetentionState(hudState, {
        telemetryActive: api.active,
        sessionUID: api.sessionUID,
        trackId: tm.trackId,
        trackLength: tm.trackLength,
        playerCarIndex: api.playerCarIndex,
        playerMotionCarIdx: api.playerMotion?.carIdx ?? null,
        playerSessionTime: api.playerMotion?.sessionTime ?? null,
        playerFrameIdentifier: api.playerMotion?.frameIdentifier ?? null,
        currentLap: api.currentLap,
        trackMapAvailable: tm.available,
        geomBounds: tm.bounds,
        observedBuckets: tm.observedBuckets,
        closed: tm.closed,
        coverage: tm.coverage,
        source: tm.source,
        referenceCarIdx: tm.referenceCarIdx,
        activeCars: cars,
      });
      hudState = step.state;
      if (step.invalidatedReason !== 'none') {
        seenReasons.push(step.invalidatedReason);
      }
      return { tm, step };
    };

    // 1. Invalidated partial lap (~40%) before pit entry
    driveArc(ctx, { startM: 8, endM: 2200, lap: 2, invalid: 1 });
    const beforePit = tickHud();
    assert.equal(beforePit.tm.available, true);
    assert.ok(beforePit.step.bounds !== null);

    // 2. Pit entry (pitStatus=1) + >20s pit stay (pitStatus=2) crossing finish line to Lap 3
    for (let i = 0; i < 4; i++) {
      sendGridFrame(ctx, {
        playerDistM: 5100 + i * 70,
        playerLap: 2,
        playerPitStatus: 1,
        playerDriverStatus: 4,
        playerLapInvalid: 1,
        playerSpeedMs: 22,
        dtMs: 400,
      });
      tickHud();
    }
    for (let s = 0; s < 22; s++) {
      sendSession(ctx);
      sendGridFrame(ctx, {
        playerDistM: 50,
        playerLap: 3,
        playerPitStatus: 2,
        playerDriverStatus: 4,
        playerLapInvalid: 0,
        playerSpeedMs: 0,
        dtMs: 1000,
      });
      const inPitStep = tickHud();
      assert.equal(inPitStep.tm.available, true);
      assert.ok(inPitStep.step.bounds !== null);
    }

    // 3. Pit exit (pitStatus=0, driverStatus=4) + temporary Motion loss (0 cars)
    sendGridFrame(ctx, {
      playerDistM: 185,
      playerLap: 3,
      playerPitStatus: 0,
      playerDriverStatus: 4,
      playerSpeedMs: 46,
      dtMs: 100,
    });
    const afterPitExit = tickHud();
    assert.equal(afterPitExit.tm.available, true);
    assert.ok(afterPitExit.step.bounds !== null);

    const motionOutage = tickHud(true);
    assert.equal(motionOutage.tm.available, true);
    assert.deepEqual(motionOutage.step.bounds, afterPitExit.step.bounds);
    assert.deepEqual(
      seenReasons,
      [],
      `Pit entry, >20s pit stay, pit exit, and Motion outage must produce ZERO invalidations (got: ${seenReasons.join(', ')})`
    );

    // 4. Legitimate reduction of active cars (22 -> 14 cars, e.g., retirements)
    for (let i = 0; i < 4; i++) {
      sendGridFrame(ctx, {
        playerDistM: 220 + i * 40,
        playerLap: 3,
        activeCarCount: 14,
        dtMs: 100,
      });
      tickHud();
    }

    // 5. Drive Through (pitStatus 0 -> 1 -> 0, crossing to Lap 4)
    for (let i = 0; i < 4; i++) {
      sendGridFrame(ctx, {
        playerDistM: 5150 + i * 70,
        playerLap: 3,
        playerPitStatus: 1,
        playerDriverStatus: 4,
        playerSpeedMs: 22,
        activeCarCount: 14,
        dtMs: 350,
      });
      tickHud();
    }
    sendGridFrame(ctx, {
      playerDistM: 120,
      playerLap: 4,
      playerPitStatus: 1,
      playerDriverStatus: 4,
      playerSpeedMs: 22,
      activeCarCount: 14,
      dtMs: 350,
    });
    tickHud();
    sendGridFrame(ctx, {
      playerDistM: 190,
      playerLap: 4,
      playerPitStatus: 0,
      playerDriverStatus: 4,
      playerSpeedMs: 50,
      activeCarCount: 14,
      dtMs: 100,
    });
    const afterDt = tickHud();
    assert.equal(afterDt.tm.available, true);
    assert.ok(afterDt.step.bounds !== null);

    // Verify ZERO false Flashback, player_change, context_change, or inactive triggers across the entire flow
    const forbiddenFalseTriggers = seenReasons.filter((r) => r !== 'stale_recovery');
    assert.deepEqual(
      forbiddenFalseTriggers,
      [],
      `Pit stop, Drive Through, Motion outage, and car reduction must NEVER falsely trigger Flashback/player/context invalidation (got: ${forbiddenFalseTriggers.join(', ')})`
    );
    const hudAfterDt = countHudProjectedCars(ctx.nowMs, hudState.retainedBounds);
    assert.equal(hudAfterDt.activeCars.length, 15);
    assert.equal(hudAfterDt.inView, 15, 'All 15 remaining active cars must fit inside HUD viewport after Drive Through');
    assert.equal(hudAfterDt.oob, 0);
  });

  it('22. [Paridade HUD/Overlay] verifies 1:1 math parity across all HF-2026-PIT-EXIT.1 cases and static structural integrity of f1OverlayWorker.ps1 (compact/race/engineer preserved, offline check)', () => {
    // Independent exact mirror of f1OverlayWorker.ps1 ResolveEffectiveTrackBounds constants & BFS
    const ps1MirrorResolve = (params: {
      geom: F1TrackMapClientBounds;
      trackLen: number;
      cars: Array<{ x: number; z: number; out?: boolean }>;
      retained: F1TrackMapClientBounds | null;
      unsupportedFrames: number;
    }) => {
      const effLen = params.trackLen > 200 && params.trackLen <= 25000 ? params.trackLen : 5500;
      const maxDistFromGeom = Math.max(900, Math.min(3200, effLen * 0.45));
      const maxSumSpan = Math.max(1500, Math.min(5200, effLen * 0.74));
      const maxDirectDist = Math.max(850, Math.min(2100, effLen * 0.35));
      const maxBridgeStep = Math.max(600, Math.min(1300, effLen * 0.24));
      const distBox = (x: number, z: number, b: F1TrackMapClientBounds) => {
        const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
        const dz = z < b.minZ ? b.minZ - z : z > b.maxZ ? z - b.maxZ : 0;
        return Math.sqrt(dx * dx + dz * dz);
      };

      const cands: Array<{ x: number; z: number; d: number }> = [];
      for (const c of params.cars) {
        if (c.out) continue;
        if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
        if (Math.abs(c.x) > 25000 || Math.abs(c.z) > 25000) continue;
        if (Math.abs(c.x) < 0.05 && Math.abs(c.z) < 0.05) continue;
        const d = distBox(c.x, c.z, params.geom);
        if (d > maxDistFromGeom) continue;
        const sx = Math.max(params.geom.maxX, c.x) - Math.min(params.geom.minX, c.x);
        const sz = Math.max(params.geom.maxZ, c.z) - Math.min(params.geom.minZ, c.z);
        if (sx > maxDistFromGeom || sz > maxDistFromGeom || sx + sz > maxSumSpan) continue;
        cands.push({ x: c.x, z: c.z, d });
      }
      const anchored = new Array<boolean>(cands.length).fill(false);
      const q: number[] = [];
      for (let i = 0; i < cands.length; i++) {
        if (cands[i].d <= maxDirectDist) {
          anchored[i] = true;
          q.push(i);
        }
      }
      let qh = 0;
      while (qh < q.length) {
        const u = q[qh++];
        for (let v = 0; v < cands.length; v++) {
          if (anchored[v]) continue;
          if (Math.hypot(cands[u].x - cands[v].x, cands[u].z - cands[v].z) <= maxBridgeStep) {
            anchored[v] = true;
            q.push(v);
          }
        }
      }
      const reach = cands.filter((_, idx) => anchored[idx]).sort((a, b) => a.d - b.d || a.x - b.x || a.z - b.z);
      let lMinX = params.geom.minX;
      let lMaxX = params.geom.maxX;
      let lMinZ = params.geom.minZ;
      let lMaxZ = params.geom.maxZ;
      let acc = 0;
      for (const rc of reach) {
        const nx1 = Math.min(lMinX, rc.x);
        const nx2 = Math.max(lMaxX, rc.x);
        const nz1 = Math.min(lMinZ, rc.z);
        const nz2 = Math.max(lMaxZ, rc.z);
        if (nx2 - nx1 > maxDistFromGeom || nz2 - nz1 > maxDistFromGeom || nx2 - nx1 + (nz2 - nz1) > maxSumSpan) {
          continue;
        }
        lMinX = nx1;
        lMaxX = nx2;
        lMinZ = nz1;
        lMaxZ = nz2;
        acc += 1;
      }

      let eMinX = lMinX;
      let eMaxX = lMaxX;
      let eMinZ = lMinZ;
      let eMaxZ = lMaxZ;
      let nextUnsup = 0;
      if (params.retained) {
        const rb = params.retained;
        const rCx = (rb.minX + rb.maxX) / 2;
        const rCz = (rb.minZ + rb.maxZ) / 2;
        const rSx = rb.maxX - rb.minX;
        const rSz = rb.maxZ - rb.minZ;
        const uSx = Math.max(params.geom.maxX, rb.maxX) - Math.min(params.geom.minX, rb.minX);
        const uSz = Math.max(params.geom.maxZ, rb.maxZ) - Math.min(params.geom.minZ, rb.minZ);
        const plausible =
          distBox(rCx, rCz, params.geom) <= maxDistFromGeom &&
          rSx <= maxDistFromGeom &&
          rSz <= maxDistFromGeom &&
          rSx + rSz <= maxSumSpan &&
          uSx <= maxDistFromGeom &&
          uSz <= maxDistFromGeom &&
          uSx + uSz <= maxSumSpan;
        if (plausible) {
          const exceeds =
            rb.minX < lMinX - 25 || rb.maxX > lMaxX + 25 || rb.minZ < lMinZ - 25 || rb.maxZ > lMaxZ + 25;
          if (!exceeds) {
            eMinX = Math.min(eMinX, rb.minX);
            eMaxX = Math.max(eMaxX, rb.maxX);
            eMinZ = Math.min(eMinZ, rb.minZ);
            eMaxZ = Math.max(eMaxZ, rb.maxZ);
          } else if (acc === 0) {
            nextUnsup = params.unsupportedFrames;
            eMinX = Math.min(eMinX, rb.minX);
            eMaxX = Math.max(eMaxX, rb.maxX);
            eMinZ = Math.min(eMinZ, rb.minZ);
            eMaxZ = Math.max(eMaxZ, rb.maxZ);
          } else if (params.unsupportedFrames + 1 < 8) {
            nextUnsup = params.unsupportedFrames + 1;
            eMinX = Math.min(eMinX, rb.minX);
            eMaxX = Math.max(eMaxX, rb.maxX);
            eMinZ = Math.min(eMinZ, rb.minZ);
            eMaxZ = Math.max(eMaxZ, rb.maxZ);
          }
        }
      }
      return { minX: eMinX, maxX: eMaxX, minZ: eMinZ, maxZ: eMaxZ, nextUnsup };
    };

    const g: F1TrackMapClientBounds = { minX: 100, maxX: 150, minZ: 100, maxZ: 200, width: 50, height: 100 };
    const parityCases = [
      {
        label: 'audit_50m_vs_3350m',
        cars: [{ x: 125, z: 150 }, { x: 130, z: 155 }, { x: 3450, z: 150 }],
        retained: null,
        unsupportedFrames: 0,
      },
      {
        label: 'two_agreeing_outliers',
        cars: [{ x: 125, z: 150 }, { x: 2200, z: 150 }, { x: 2208, z: 154 }],
        retained: null,
        unsupportedFrames: 0,
      },
      {
        label: 'isolated_legitimate_opponent',
        cars: [{ x: 125, z: 150 }, { x: 1800, z: 150 }],
        retained: null,
        unsupportedFrames: 0,
      },
      {
        label: 'contaminated_retained_immediate_reject',
        cars: [{ x: 125, z: 150 }],
        retained: { minX: 100, maxX: 3450, minZ: 100, maxZ: 200, width: 3350, height: 100 },
        unsupportedFrames: 0,
      },
      {
        label: 'stale_retained_recovery_on_8th_frame',
        cars: [{ x: 125, z: 150 }],
        retained: { minX: 100, maxX: 1550, minZ: 100, maxZ: 200, width: 1450, height: 100 },
        unsupportedFrames: 7,
      },
      {
        label: 'motion_outage_0_cars_preserve',
        cars: [],
        retained: { minX: 100, maxX: 1550, minZ: 100, maxZ: 200, width: 1450, height: 100 },
        unsupportedFrames: 3,
      },
    ];

    for (const tc of parityCases) {
      const hudRes = resolveEffectiveTrackMapFramingBounds({
        geomBounds: g,
        closed: false,
        coverage: 0.03,
        source: 'player_live_partial',
        trackLength: MADRID_TRACK_LENGTH,
        activeCars: tc.cars.map((c) => ({ worldPositionX: c.x, worldPositionZ: c.z })),
        retainedBounds: tc.retained,
        retainedUnsupportedFrames: tc.unsupportedFrames,
      });
      const ps1Res = ps1MirrorResolve({
        geom: g,
        trackLen: MADRID_TRACK_LENGTH,
        cars: tc.cars,
        retained: tc.retained,
        unsupportedFrames: tc.unsupportedFrames,
      });
      assert.ok(hudRes !== null);
      assert.equal(hudRes.bounds.minX, ps1Res.minX, `Parity minX failed on ${tc.label}`);
      assert.equal(hudRes.bounds.maxX, ps1Res.maxX, `Parity maxX failed on ${tc.label}`);
      assert.equal(hudRes.bounds.minZ, ps1Res.minZ, `Parity minZ failed on ${tc.label}`);
      assert.equal(hudRes.bounds.maxZ, ps1Res.maxZ, `Parity maxZ failed on ${tc.label}`);
      assert.equal(hudRes.nextRetainedUnsupportedFrames, ps1Res.nextUnsup, `Parity unsupportedFrames failed on ${tc.label}`);
    }

    // Static verification of f1OverlayWorker.ps1 HF-2026-PIT-EXIT.1 guards & 3 overlay modes (offline static check, NOT live WPF)
    const ps1Path = path.join(process.cwd(), 'src', 'server', 'workers', 'f1OverlayWorker.ps1');
    const ps1Source = fs.readFileSync(ps1Path, 'utf8');
    assert.match(ps1Source, /function ResetOverlayFramingRetention\(/);
    assert.match(ps1Source, /function ResolveOverlayPlayerCarIdx\(/);
    assert.match(ps1Source, /function UpdateOverlayPlayerIdentity\(/);
    assert.match(ps1Source, /function IsOverlayBoundsContracted\(/);
    assert.match(ps1Source, /\$maxDirectDist\s*=/);
    assert.match(ps1Source, /\$maxBridgeStep\s*=/);
    assert.match(ps1Source, /\$maxSumSpan\s*=/);
    assert.match(ps1Source, /\$maxUnsupportedFrames\s*=\s*8/);
    assert.match(ps1Source, /\$playerChanged\s*=\s*UpdateOverlayPlayerIdentity/);
    assert.match(ps1Source, /\$flashbackInvalidated\s*=/);
    assert.match(ps1Source, /\[Math\]::Abs\(\[double\]\$nextBox\.MinX - \[double\]\$curTf\.MinX\)/);
    assert.match(ps1Source, /["']compact["']/);
    assert.match(ps1Source, /["']race["']/);
    assert.match(ps1Source, /["']engineer["']/);
  });
});

