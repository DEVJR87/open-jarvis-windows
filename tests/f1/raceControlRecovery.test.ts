import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildF1TelemetryApiSnapshot,
  clearF1PendingVoiceAlerts,
  enqueueF1VoiceAlert,
  evaluateF1EffectiveCombatAuthorization,
  evaluateF1MechanicalSafetyForState,
  evaluateF1RaceControlIntelligenceForState,
  evaluateF1RaceControlState,
  evaluateF1StintAdvisorForState,
  f1TelemetryState,
  getF1TelemetryDiagnosticsSnapshot,
  popNextValidF1VoiceAlert,
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  setF1TelemetryDiagnosticsEnabled,
} from '../../src/server/f1TelemetryEngine.ts';
import { buildReadOnlyF1OverlayTelemetrySnapshot } from '../../src/server/f1OverlayEngine.ts';
import {
  buildCarDamagePacket,
  buildCarStatusPacket,
  buildCarTelemetryPacket,
  buildEventPacket,
  buildLapDataPacket,
  buildParticipantsPacket,
  buildSessionPacket,
  writeF1Header,
  type F1HeaderOptions,
  type LapCarInput,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';
import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts.ts';

function buildCustomEventPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  eventCode: string,
  writePayload?: (buf: Buffer) => void
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const buf = Buffer.alloc(layout.event.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 3 });
  buf.write(eventCode, layout.event.eventCodeOffset, 4, 'ascii');
  if (writePayload) {
    writePayload(buf);
  }
  return buf;
}

function buildRtmtPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  vehicleIdx: number,
  reason = 3
): Buffer {
  return buildCustomEventPacket(format, header, 'RTMT', (buf) => {
    buf.writeUInt8(vehicleIdx, 33);
    buf.writeUInt8(reason, 34);
  });
}

function buildDrsePacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>
): Buffer {
  return buildCustomEventPacket(format, header, 'DRSE');
}

function buildDrsdPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>
): Buffer {
  return buildCustomEventPacket(format, header, 'DRSD');
}

function buildCarStatusWithRivalFlags(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  playerFiaFlag: number,
  rivalFlags: Array<{ carIndex: number; fiaFlag: number }>
): Buffer {
  const buf = buildCarStatusPacket(format, header, {
    vehicleFiaFlags: playerFiaFlag,
    drsAllowed: 1,
    visualTyreCompound: 17,
    tyresAgeLaps: 6,
  });
  const layout = getIndependentUdpLayout(format);
  const st = layout.carStatus;
  for (const r of rivalFlags) {
    if (r.carIndex < 0 || r.carIndex >= layout.maxCars) continue;
    const base = layout.headerSize + r.carIndex * st.stride;
    buf.writeInt8(r.fiaFlag, base + 28);
  }
  return buf;
}

function drainVoiceAlerts(nowMs: number): Array<{ text: string; category: string }> {
  const out: Array<{ text: string; category: string }> = [];
  for (let i = 0; i < 30; i++) {
    const next = popNextValidF1VoiceAlert(nowMs);
    if (!next) break;
    out.push({ text: next.text, category: next.category ?? '' });
  }
  return out;
}

const NEUTRAL_ZONES = [
  { zoneStart: 0.0, zoneFlag: 0 },
  { zoneStart: 0.35, zoneFlag: 0 },
  { zoneStart: 0.7, zoneFlag: 0 },
];

const GREEN_ZONES = [
  { zoneStart: 0.0, zoneFlag: 1 },
  { zoneStart: 0.35, zoneFlag: 1 },
  { zoneStart: 0.7, zoneFlag: 1 },
];

const YELLOW_ZONES_ALL = [
  { zoneStart: 0.0, zoneFlag: 3 },
  { zoneStart: 0.35, zoneFlag: 3 },
  { zoneStart: 0.7, zoneFlag: 3 },
];

interface SeedBaselineOpts {
  format?: SupportedF1Format;
  uid?: bigint;
  t0?: number;
  frame?: number;
  playerCarIndex?: number;
  trackId?: number;
  totalLaps?: number;
  safetyCarStatus?: number;
  marshalZones?: Array<{ zoneStart: number; zoneFlag: number }>;
  vehicleFiaFlags?: number;
  pitStatus?: number;
  lapNum?: number;
}

function seedActiveRaceBaseline(opts: SeedBaselineOpts = {}): {
  format: SupportedF1Format;
  uid: bigint;
  t: number;
  frame: number;
  playerIdx: number;
} {
  const format = opts.format ?? 2026;
  const uid = opts.uid ?? 202604200001n;
  const t0 = opts.t0 ?? 1_760_000_000_000;
  const frame = opts.frame ?? 100;
  const playerIdx = opts.playerCarIndex ?? 0;

  resetF1SessionTelemetryState();
  setF1TelemetryDiagnosticsEnabled(true);

  const hdr = (f: number, st: number) => ({
    sessionUID: uid,
    frameIdentifier: f,
    overallFrameIdentifier: f,
    sessionTime: st,
    playerCarIndex: playerIdx,
  });

  processF1UdpPacketBuffer(
    buildSessionPacket(format, hdr(frame, 100), {
      trackId: opts.trackId ?? 42,
      totalLaps: opts.totalLaps ?? 14,
      safetyCarStatus: opts.safetyCarStatus ?? 0,
      marshalZones: opts.marshalZones ?? NEUTRAL_ZONES,
      numRedFlagPeriods: 0,
    }),
    t0
  );
  processF1UdpPacketBuffer(
    buildLapDataPacket(format, hdr(frame, 100), [
      {
        carIndex: playerIdx,
        carPosition: 4,
        currentLapNum: opts.lapNum ?? 5,
        lapDistance: 1800,
        pitStatus: opts.pitStatus ?? 0,
        driverStatus: opts.pitStatus ? 2 : 4,
        resultStatus: 2,
      },
    ]),
    t0 + 10
  );
  processF1UdpPacketBuffer(
    buildCarStatusPacket(format, hdr(frame, 100), {
      vehicleFiaFlags: opts.vehicleFiaFlags ?? 0,
      drsAllowed: 1,
      visualTyreCompound: 17,
      tyresAgeLaps: 5,
    }),
    t0 + 20
  );
  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(format, hdr(frame, 100), { speedKmh: 285 }),
    t0 + 30
  );
  processF1UdpPacketBuffer(
    buildCarDamagePacket(format, hdr(frame, 100), {}),
    t0 + 35
  );
  clearF1PendingVoiceAlerts('session_reset', false);

  return { format, uid, t: t0 + 35, frame, playerIdx };
}

describe('STARK HF-2026-RC — Race Control Integral Consolidation & Recovery (24 Scenarios)', () => {
  it('1. handles full Safety Car lifecycle with complete SCAR(0/1/2/3) sequence on UDP 2026 and preserves 2023–2025 compatibility', () => {
    const formats: SupportedF1Format[] = [2026, 2025, 2024, 2023];
    for (const fmt of formats) {
      const uid = BigInt(20260100 + fmt);
      const ctx = seedActiveRaceBaseline({ format: fmt, uid, frame: 100 });
      assert.equal(evaluateF1RaceControlState(f1TelemetryState, ctx.t), 'GREEN');

      const hdr = (f: number, st: number) => ({
        sessionUID: uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
        playerCarIndex: 0,
      });

      // SCAR(0) Deployed + Packet 1 scStatus=1
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, hdr(120, 101), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 0,
        }),
        ctx.t + 500
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, hdr(121, 101.1), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 550
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 550),
        'FULL_SAFETY_CAR'
      );
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 550)
          .effectiveCombatAuthorized,
        false
      );

      // SCAR(1) Returning
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, hdr(150, 103), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 1,
        }),
        ctx.t + 2000
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2000),
        'SAFETY_CAR_RETURNING'
      );

      // SCAR(2) Returned
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, hdr(170, 104), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 2,
        }),
        ctx.t + 3000
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, hdr(171, 104.1), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 3050
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 3050),
        'RESTART_PENDING'
      );

      // SCAR(3) Resume Race + fresh Lap/Status
      processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, hdr(185, 105), [{ carIndex: 0, carPosition: 4 }]),
        ctx.t + 3500
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(fmt, hdr(185, 105), { vehicleFiaFlags: 1 }),
        ctx.t + 3510
      );
      processF1UdpPacketBuffer(
        buildCarTelemetryPacket(fmt, hdr(185, 105), { speedKmh: 280 }),
        ctx.t + 3512
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(fmt, hdr(185, 105), {}),
        ctx.t + 3515
      );
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, hdr(186, 105.1), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 3520
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 3520),
        'GREEN',
        `Format ${fmt} must return to GREEN on SCAR(3)`
      );
      const effAuth = evaluateF1EffectiveCombatAuthorization(
        f1TelemetryState,
        ctx.t + 3520
      );
      assert.equal(effAuth.raceControlState, 'GREEN');
      assert.equal(effAuth.raceControlAuthorized, true);
      if (fmt === 2026 || fmt === 2025) {
        assert.equal(effAuth.effectiveCombatAuthorized, true);
      }
      const diag = getF1TelemetryDiagnosticsSnapshot(ctx.t + 3520);
      assert.equal(diag.raceControlDiagnostics.confirmationOrigin, 'scar_resume');
    }
  });

  it('2. recovers from Safety Car without SCAR(3) via positive multi-source paths (C1 vehicle green, C2 marshal green, C3 DRSE) without fabricating SCAR(3)', () => {
    // Path C1: Packet 1 scStatus=0 (>=2) + Packet 7 vehicleFiaFlags=1 (>=2)
    {
      const ctx = seedActiveRaceBaseline({ uid: 20260201n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 500
      );
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(120, 102), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 2,
        }),
        ctx.t + 1000
      );
      // 1st Packet 1 scStatus=0 -> must remain RESTART_PENDING
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102.5), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1500
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(131, 102.6), [{ carIndex: 0, carPosition: 4 }]),
        ctx.t + 1520
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(132, 102.7), { vehicleFiaFlags: 1 }),
        ctx.t + 1540
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(135, 102.8), { vehicleFiaFlags: 1 }),
        ctx.t + 1600
      );
      // Still only 1 Packet 1(0) -> MUST NOT exit RESTART_PENDING yet
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1600),
        'RESTART_PENDING'
      );

      // 2nd distinct Packet 1(0) -> reconciles via C1!
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 103.5), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 2000
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2000),
        'GREEN'
      );
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 2000)
          .effectiveCombatAuthorized,
        true
      );
      // NEVER fabricates SCAR(3)!
      assert.equal(f1TelemetryState.scarEventType, 2);
      const diag = getF1TelemetryDiagnosticsSnapshot(ctx.t + 2000);
      assert.equal(
        diag.raceControlDiagnostics.confirmationOrigin,
        'multi_source_vehicle_green'
      );
      assert.equal(
        diag.raceControlDiagnostics.scar.restartConfirmedByReconciliation,
        true
      );
    }

    // Path C2: Packet 1 scStatus=0 (>=2) with positive green marshalZones (even when vehicleFiaFlags=0)
    {
      const ctx = seedActiveRaceBaseline({ uid: 20260202n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 500
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1000
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(135, 102.2), [{ carIndex: 0, carPosition: 4 }]),
        ctx.t + 1100
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(136, 102.3), { vehicleFiaFlags: 0 }),
        ctx.t + 1120
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1120),
        'RESTART_PENDING'
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 103), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1500
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1500),
        'GREEN'
      );
      assert.equal(f1TelemetryState.scarEventType, null);
      assert.equal(
        getF1TelemetryDiagnosticsSnapshot(ctx.t + 1500).raceControlDiagnostics
          .confirmationOrigin,
        'multi_source_marshal_green'
      );
    }

    // Path C3: Official Packet 3 DRSE strictly post-anchor + >=2 Packet 1(0) + coherent Packet 2 & Packet 7(0)
    {
      const ctx = seedActiveRaceBaseline({ uid: 20260203n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 500
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1000
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 103), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1500
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(155, 103.2), [{ carIndex: 0, carPosition: 4 }]),
        ctx.t + 1600
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(156, 103.3), { vehicleFiaFlags: 0 }),
        ctx.t + 1620
      );
      // With only 0 flags everywhere -> MUST remain RESTART_PENDING
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1620),
        'RESTART_PENDING'
      );
      // Official DRSE arrives strictly post-anchor -> reconciles via C3!
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(160, 103.5)), ctx.t + 1700);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1700),
        'GREEN'
      );
      assert.equal(
        getF1TelemetryDiagnosticsSnapshot(ctx.t + 1700).raceControlDiagnostics
          .confirmationOrigin,
        'multi_source_drse_green'
      );
    }
  });

  it('3. handles full VSC lifecycle both with SCAR(3) and without SCAR(3), preserving VSC_ENDING intelligence', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260301n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // VSC Deployed + Ending -> SCAR(1) without SCAR(2) or SCAR(3)
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 2,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 500
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 500),
      'VIRTUAL_SAFETY_CAR'
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(120, 102), 'SCAR', {
        safetyCarType: 2,
        safetyCarEventType: 1,
      }),
      ctx.t + 1000
    );
    assert.equal(
      evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t + 1000)
        .detailedState,
      'VSC_ENDING'
    );

    // SCAR(2) & SCAR(3) lost; Packet 1 drops 2 -> 0 twice + Packet 7 green twice
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(130, 102.5), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1400
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(132, 102.6), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 1450
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(133, 102.7), { vehicleFiaFlags: 1 }),
      ctx.t + 1480
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(136, 102.9), { vehicleFiaFlags: 1 }),
      ctx.t + 1520
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103.5), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1900
    );

    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1900),
      'GREEN'
    );
    const vscPostRestartIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      ctx.t + 1900
    );
    assert.equal(vscPostRestartIntel.canonicalState, 'GREEN');
    assert.equal(vscPostRestartIntel.detailedState, 'RESTART_CONFIRMED');
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1900)
        .effectiveCombatAuthorized,
      true
    );
  });

  it('4. protects SCAR(3) Resume against lagging 2 Hz Packet 1 (scStatus=1/2) without corrupting scarEventType or leaving RESTART_PENDING stuck', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260401n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Active Full SC
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(110, 101), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 0,
      }),
      ctx.t + 200
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(112, 101.1), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    // SCAR(3) Resume Race at frame 150
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(149, 103), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 1500
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(149, 103), { vehicleFiaFlags: 1 }),
      ctx.t + 1510
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(150, 103.1), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1520
    );
    drainVoiceAlerts(ctx.t + 1520);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1520),
      'GREEN'
    );

    // (a) Packet 1 with frame <= 150 (same frame 150) carrying stale scStatus=1 -> ignored, remains GREEN
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103.1), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1550
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1550),
      'GREEN'
    );
    assert.equal(f1TelemetryState.scarEventType, 3);

    // (b) 1st strictly newer Packet 1 (frame 160, +300ms) lagging with scStatus=1:
    //     MUST immediately block combat (fail-closed!), MUST NOT overwrite scarEventType=3, MUST NOT emit false SC alert
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(160, 103.4), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1820
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1820)
        .effectiveCombatAuthorized,
      false
    );
    assert.equal(f1TelemetryState.scarEventType, 3);
    assert.equal(f1TelemetryState.postScarResumeLagScType, 1);
    const alertsDuringLag = drainVoiceAlerts(ctx.t + 1820);
    assert.equal(
      alertsDuringLag.some((a) => /Safety Car na pista/i.test(a.text)),
      false,
      'Single lagging 2 Hz Packet 1 tick must not emit false SC alert'
    );

    // Next Packet 1 with scStatus=0 (frame 175, +800ms) -> immediately recovers to GREEN (never stuck in RESTART_PENDING!)
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(175, 103.9), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 2300
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2300),
      'GREEN'
    );
    assert.equal(f1TelemetryState.restartPending, false);
    assert.equal(f1TelemetryState.postScarResumeLagScType, null);
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 2300)
        .effectiveCombatAuthorized,
      true
    );
  });

  it('5. immediately confirms genuine rapid new SC/VSC after SCAR(3) without fabricating SCAR(0) and without duplicate SC alerts', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260501n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 200
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(140, 103), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1000
    );
    drainVoiceAlerts(ctx.t + 1000);

    // 1st tick of new SC (frame 150, +300ms): combat immediately blocked
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103.3), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1300
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1300)
        .effectiveCombatAuthorized,
      false
    );

    // 2nd consecutive tick of scStatus=1 (frame 165, +800ms): confirms genuine new SC!
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(165, 103.8), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1800
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1800),
      'FULL_SAFETY_CAR'
    );
    assert.equal(f1TelemetryState.scarResumeSupersededByNewNeutralization, true);
    // Authentic scarEventType MUST NOT be fabricated to 0
    assert.equal(f1TelemetryState.scarEventType, 3);
    const alertsTick2 = drainVoiceAlerts(ctx.t + 1800);
    assert.equal(
      alertsTick2.filter((a) => /Safety Car na pista/i.test(a.text)).length,
      1
    );

    // 3rd tick of scStatus=1 (frame 180, +1300ms): ZERO duplicate SC alerts
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(180, 104.3), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 2300
    );
    const alertsTick3 = drainVoiceAlerts(ctx.t + 2300);
    assert.equal(
      alertsTick3.filter((a) => /Safety Car na pista/i.test(a.text)).length,
      0
    );

    // When this genuine new SC drops 1 -> 0 without SCAR(3), it MUST enter RESTART_PENDING (NOT be bypassed by old SCAR(3)!)
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(195, 104.8), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 2800
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2800),
      'RESTART_PENDING'
    );

    // Different type immediately after SCAR(3) (SC -> VSC): immediately promoted
    const ctx2 = seedActiveRaceBaseline({ uid: 20260502n, frame: 100 });
    const hdr2 = (f: number, st: number) => ({
      sessionUID: ctx2.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr2(120, 102), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx2.t + 500
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr2(130, 102.3), {
        safetyCarStatus: 2,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx2.t + 800
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx2.t + 800),
      'VIRTUAL_SAFETY_CAR'
    );
    assert.equal(f1TelemetryState.scarResumeSupersededByNewNeutralization, true);
  });

  it('6. accepts multiple distinct Packet 3 events in the exact same overallFrameIdentifier (SCAR(2)+SCAR(3), RTMT+SCAR(3), DRSE+SCAR(3), PENA+SCAR(3))', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260601n, frame: 100 });
    const sameFrameHdr = {
      sessionUID: ctx.uid,
      frameIdentifier: 200,
      overallFrameIdentifier: 200,
      sessionTime: 120.0,
      playerCarIndex: 0,
    };

    // Put race under SC first
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, {
        sessionUID: ctx.uid,
        frameIdentifier: 150,
        overallFrameIdentifier: 150,
        sessionTime: 110.0,
      }, {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 500
    );

    // 5 distinct events in the EXACT SAME frame 200:
    const rRtmt1 = processF1UdpPacketBuffer(
      buildRtmtPacket(2026, sameFrameHdr, 14, 3),
      ctx.t + 1000
    );
    const rRtmt2 = processF1UdpPacketBuffer(
      buildRtmtPacket(2026, sameFrameHdr, 19, 3),
      ctx.t + 1001
    );
    const rPena = processF1UdpPacketBuffer(
      buildEventPacket(2026, sameFrameHdr, 'PENA', {
        vehicleIdx: 0,
        penaltyType: 4,
        infringementType: 3,
        timeSec: 5,
        lapNum: 6,
      }),
      ctx.t + 1002
    );
    const rScar2 = processF1UdpPacketBuffer(
      buildEventPacket(2026, sameFrameHdr, 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 2,
      }),
      ctx.t + 1003
    );
    const rScar3 = processF1UdpPacketBuffer(
      buildEventPacket(2026, sameFrameHdr, 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1004
    );
    const rDrse = processF1UdpPacketBuffer(
      buildDrsePacket(2026, sameFrameHdr),
      ctx.t + 1005
    );

    assert.equal(rRtmt1.accepted, true);
    assert.equal(rRtmt2.accepted, true);
    assert.equal(rPena.accepted, true);
    assert.equal(rScar2.accepted, true);
    assert.equal(rScar3.accepted, true);
    assert.equal(rDrse.accepted, true);

    assert.equal(f1TelemetryState.scarEventType, 3);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1005),
      'GREEN'
    );
  });

  it('7. rejects identical Packet 3 duplicates in the same frame with duplicate_frame and emits zero duplicate alerts', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260701n, frame: 100 });
    const hdr = {
      sessionUID: ctx.uid,
      frameIdentifier: 150,
      overallFrameIdentifier: 150,
      sessionTime: 112.0,
    };

    const scar0 = buildEventPacket(2026, hdr, 'SCAR', {
      safetyCarType: 1,
      safetyCarEventType: 0,
    });
    const r1 = processF1UdpPacketBuffer(scar0, ctx.t + 500);
    const r2 = processF1UdpPacketBuffer(scar0, ctx.t + 505);
    assert.equal(r1.accepted, true);
    assert.equal(r2.accepted, false);
    assert.equal(r2.reason, 'duplicate_frame');

    const alerts = drainVoiceAlerts(ctx.t + 510);
    assert.equal(
      alerts.filter((a) => /Safety Car na pista/i.test(a.text)).length,
      1
    );

    // Same for SCAR(3) duplicate
    const hdr2 = {
      sessionUID: ctx.uid,
      frameIdentifier: 180,
      overallFrameIdentifier: 180,
      sessionTime: 116.0,
    };
    const scar3 = buildEventPacket(2026, hdr2, 'SCAR', {
      safetyCarType: 1,
      safetyCarEventType: 3,
    });
    assert.equal(processF1UdpPacketBuffer(scar3, ctx.t + 900).accepted, true);
    const dup3 = processF1UdpPacketBuffer(scar3, ctx.t + 905);
    assert.equal(dup3.accepted, false);
    assert.equal(dup3.reason, 'duplicate_frame');

    const greenAlerts = drainVoiceAlerts(ctx.t + 910);
    assert.equal(
      greenAlerts.filter((a) => /Bandeira verde/i.test(a.text)).length,
      1
    );
    const diag = getF1TelemetryDiagnosticsSnapshot(ctx.t + 910);
    assert.ok(
      diag.raceControlDiagnostics.rejectedEvents.some(
        (e) => e.eventCode === 'SCAR' && e.reason === 'duplicate_frame'
      )
    );
  });

  it('8. rejects contradictory, regressive same-frame, and out-of-order Packet 3 events and preserves SCAR vs Packet 1 contradiction fail-closed', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20260801n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // SCAR(3) at frame 150
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(150, 110), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 500
      ).accepted,
      true
    );

    // Backward same-frame SCAR(2) after SCAR(3) -> rejected out_of_order_frame
    const regSameFrame = processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(150, 110), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 2,
      }),
      ctx.t + 510
    );
    assert.equal(regSameFrame.accepted, false);
    assert.equal(regSameFrame.reason, 'out_of_order_frame');

    // Older frame SCAR(1) at frame 140 -> rejected out_of_order_frame
    const olderScar = processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(140, 108), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 1,
      }),
      ctx.t + 520
    );
    assert.equal(olderScar.accepted, false);
    assert.equal(olderScar.reason, 'out_of_order_frame');
    assert.equal(f1TelemetryState.scarEventType, 3);

    // Contradiction: SCAR(0) Deployed without Packet 1 ever confirming SC, followed by Packet 1(0) after 2s -> UNKNOWN
    const ctx2 = seedActiveRaceBaseline({ uid: 20260802n, frame: 100 });
    const hdr2 = (f: number, st: number) => ({
      sessionUID: ctx2.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr2(120, 102), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 0,
      }),
      ctx2.t + 500
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr2(180, 104.2), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx2.t + 2600
    );
    assert.equal(f1TelemetryState.scarContradictionActive, true);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx2.t + 2600),
      'UNKNOWN'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx2.t + 2600)
        .effectiveCombatAuthorized,
      false
    );
  });

  it('9. handles player in pit lane during green flag after SC (recovers via positive green marshal zones; stays conservative if all signals are 0)', () => {
    // 9a. Player in pits (pitStatus=2, vehicleFiaFlags=0) while marshalZones confirm green (>=2 frames) -> GREEN
    {
      const ctx = seedActiveRaceBaseline({ uid: 20260901n, frame: 100, pitStatus: 2 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 400
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(115, 101.2), [
          { carIndex: 0, carPosition: 8, pitStatus: 2, driverStatus: 2 },
        ]),
        ctx.t + 500
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 900
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(135, 102.2), { vehicleFiaFlags: 0 }),
        ctx.t + 1000
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(136, 102.3), [
          { carIndex: 0, carPosition: 8, pitStatus: 2, driverStatus: 2 },
        ]),
        ctx.t + 1020
      );
      assert.equal(f1TelemetryState.restartReconcileObservedPitDuringPending, true);

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 103), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1400
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1400),
        'GREEN'
      );
    }

    // 9b. Player in pits with ZERO positive green signals anywhere (no SCAR(3), vehicleFiaFlags=0, marshalZones=0, no DRSE) -> conservative RESTART_PENDING
    {
      const ctx = seedActiveRaceBaseline({ uid: 20260902n, frame: 100, pitStatus: 2 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 400
      );
      for (let i = 0; i < 6; i++) {
        const f = 130 + i * 20;
        const ts = ctx.t + 1000 + i * 500;
        processF1UdpPacketBuffer(
          buildSessionPacket(2026, hdr(f, 102 + i * 0.5), {
            safetyCarStatus: 0,
            marshalZones: NEUTRAL_ZONES,
            numRedFlagPeriods: 0,
          }),
          ts
        );
        processF1UdpPacketBuffer(
          buildLapDataPacket(2026, hdr(f + 1, 102.1 + i * 0.5), [
            { carIndex: 0, carPosition: 8, pitStatus: 2, driverStatus: 2 },
          ]),
          ts + 20
        );
        processF1UdpPacketBuffer(
          buildCarStatusPacket(2026, hdr(f + 2, 102.2 + i * 0.5), {
            vehicleFiaFlags: 0,
          }),
          ts + 40
        );
      }
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 3600),
        'RESTART_PENDING'
      );
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 3600)
          .effectiveCombatAuthorized,
        false
      );
    }
  });

  it('10. never unlocks RESTART_PENDING by speed, laps, time elapsed, safetyCarDelta=0, or flag=0 after returning to track; unlocks immediately on subsequent positive DRSE/green evidence', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261001n, frame: 100, pitStatus: 2 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 400
    );

    // Player leaves pits and drives 40 seconds & 3 laps at 315 km/h with ONLY 0 flags everywhere
    let lastTs = ctx.t + 1000;
    let lastFrame = 130;
    for (let i = 0; i < 40; i++) {
      lastFrame = 130 + i * 30;
      lastTs = ctx.t + 1000 + i * 1000;
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(lastFrame, 102 + i), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        lastTs
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(lastFrame + 1, 102.1 + i), [
          {
            carIndex: 0,
            carPosition: 6,
            currentLapNum: 5 + Math.floor(i / 12),
            lapDistance: (i * 400) % 5000,
            pitStatus: 0,
            driverStatus: 4,
          },
        ]),
        lastTs + 20
      );
      processF1UdpPacketBuffer(
        buildCarTelemetryPacket(2026, hdr(lastFrame + 2, 102.2 + i), {
          speedKmh: 315,
          drs: 1,
        }),
        lastTs + 40
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(lastFrame + 3, 102.3 + i), {
          vehicleFiaFlags: 0,
          drsAllowed: 1,
        }),
        lastTs + 60
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(2026, hdr(lastFrame + 4, 102.4 + i), {}),
        lastTs + 70
      );
    }

    // Strictly fail-closed: NEVER authorizes combat on speed/laps/time/flags=0!
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, lastTs + 60),
      'RESTART_PENDING'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, lastTs + 60)
        .effectiveCombatAuthorized,
      false
    );

    // Now official DRSE arrives -> positive evidence unlocks cleanly!
    processF1UdpPacketBuffer(
      buildDrsePacket(2026, hdr(lastFrame + 10, 145)),
      lastTs + 100
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, lastTs + 100),
      'GREEN'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, lastTs + 100)
        .effectiveCombatAuthorized,
      true
    );
  });

  it('11. maintains consistent Race Control recovery across UDP 2026 grids with 24, 22, 21, 19, and 16 (<19) active cars', () => {
    const activeGridCounts = [24, 22, 21, 19, 16];
    for (const activeCount of activeGridCounts) {
      const uid = BigInt(20261100 + activeCount);
      const ctx = seedActiveRaceBaseline({ format: 2026, uid, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      const participants = Array.from({ length: activeCount }, (_, idx) => ({
        carIndex: idx,
        name: `DRIVER_${idx + 1}`,
      }));
      processF1UdpPacketBuffer(
        buildParticipantsPacket(2026, hdr(105, 100.5), participants, activeCount),
        ctx.t + 100
      );

      const lapCars: LapCarInput[] = Array.from({ length: 24 }, (_, idx) => ({
        carIndex: idx,
        carPosition: idx < activeCount ? idx + 1 : 0,
        currentLapNum: 6,
        driverStatus: idx < activeCount ? 4 : 0,
        resultStatus: idx < activeCount ? 2 : 7, // 7 = RETIRED
      }));

      // SC active -> drop without SCAR(3) -> recover via C1
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(115, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(116, 101.1), lapCars),
        ctx.t + 320
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 320),
        'FULL_SAFETY_CAR'
      );

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 800
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(131, 102.1), lapCars),
        ctx.t + 820
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(132, 102.2), { vehicleFiaFlags: 1 }),
        ctx.t + 840
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(135, 102.4), { vehicleFiaFlags: 1 }),
        ctx.t + 880
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(145, 103), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1300
      );

      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1300),
        'GREEN',
        `Grid with ${activeCount} active cars must recover cleanly to GREEN`
      );
      assert.equal(f1TelemetryState.numActiveCars, activeCount);
    }
  });

  it('12. handles rival retirements before, during, and after Safety Car cleanly, and transitions to SESSION_TERMINAL if player retires', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261201n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Retirement before SC
    assert.equal(
      processF1UdpPacketBuffer(buildRtmtPacket(2026, hdr(110, 101), 11), ctx.t + 200)
        .accepted,
      true
    );
    // SC deployed + retirement during SC in same frame as SCAR(1)
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(120, 102), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 400
    );
    assert.equal(
      processF1UdpPacketBuffer(buildRtmtPacket(2026, hdr(140, 103), 12), ctx.t + 600)
        .accepted,
      true
    );
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(140, 103), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 1,
        }),
        ctx.t + 605
      ).accepted,
      true
    );
    // SCAR(3) + another RTMT in same frame
    assert.equal(
      processF1UdpPacketBuffer(buildRtmtPacket(2026, hdr(160, 104), 13), ctx.t + 900)
        .accepted,
      true
    );
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(160, 104), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 905
      ).accepted,
      true
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 905),
      'GREEN'
    );

    // Player retirement (resultStatus=7) -> SESSION_TERMINAL
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(180, 106), [
        { carIndex: 0, carPosition: 20, resultStatus: 7, driverStatus: 0 },
      ]),
      ctx.t + 1400
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1400),
      'SESSION_TERMINAL'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1400)
        .effectiveCombatAuthorized,
      false
    );
  });

  it('13. ensures stale yellow/red FIA flags on retired rival slots never contaminate player Race Control', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261301n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Rivals 5, 11, 22 retired with stale yellow (3) and red (4) flags in Packet 7
    const lapCars: LapCarInput[] = [
      { carIndex: 0, carPosition: 3, resultStatus: 2, driverStatus: 4 },
      { carIndex: 5, carPosition: 22, resultStatus: 7, driverStatus: 0 },
      { carIndex: 11, carPosition: 23, resultStatus: 7, driverStatus: 0 },
      { carIndex: 22, carPosition: 24, resultStatus: 7, driverStatus: 0 },
    ];
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(130, 102), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 800
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(132, 102.1), lapCars),
      ctx.t + 820
    );
    processF1UdpPacketBuffer(
      buildCarStatusWithRivalFlags(2026, hdr(133, 102.2), 1, [
        { carIndex: 5, fiaFlag: 3 },
        { carIndex: 11, fiaFlag: 4 },
        { carIndex: 22, fiaFlag: 4 },
      ]),
      ctx.t + 840
    );
    processF1UdpPacketBuffer(
      buildCarStatusWithRivalFlags(2026, hdr(136, 102.4), 1, [
        { carIndex: 5, fiaFlag: 3 },
        { carIndex: 11, fiaFlag: 4 },
        { carIndex: 22, fiaFlag: 4 },
      ]),
      ctx.t + 880
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1300
    );

    assert.equal(f1TelemetryState.vehicleFiaFlags, 1);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1300),
      'GREEN'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1300)
        .effectiveCombatAuthorized,
      true
    );
  });

  it('14. handles Flashback (FLBK) cleanly across FULL_SAFETY_CAR, RESTART_PENDING, RED_FLAG, and reconciled GREEN, pruning dedup tables', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261401n, frame: 100 });
    const hdr = (f: number, of: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: of,
      sessionTime: st,
    });

    // Enter SC -> RESTART_PENDING -> Reconcile to GREEN
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(120, 120, 102), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(130, 130, 103), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 2,
      }),
      ctx.t + 500
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(140, 140, 104), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 800
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(141, 141, 104.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 820
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(142, 142, 104.2), { vehicleFiaFlags: 1 }),
      ctx.t + 840
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(155, 155, 105), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1200
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1200),
      'GREEN'
    );

    // Flashback back to frame 115 (before SC deployed!)
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(115, 160, 101.5), 'FLBK', {
        flashbackFrameIdentifier: 115,
        flashbackSessionTime: 101.5,
      }),
      ctx.t + 1500
    );
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, true);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1500),
      'UNKNOWN'
    );
    assert.equal(
      getF1TelemetryDiagnosticsSnapshot(ctx.t + 1500).raceControlUnknownReason,
      'flashback_invalidation'
    );

    // Post-Flashback Packet 1, 2, 7 restore GREEN cleanly
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(118, 165, 101.8), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1700
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(119, 166, 101.9), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 1720
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(120, 167, 102.0), { vehicleFiaFlags: 0 }),
      ctx.t + 1740
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1740),
      'GREEN'
    );

    // Re-emitting SCAR(0) after Flashback (same eventCode, newer overallFrame 170) must be accepted!
    const postFlbkScar = processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(125, 170, 102.5), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 0,
      }),
      ctx.t + 1900
    );
    assert.equal(postFlbkScar.accepted, true);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1900),
      'FULL_SAFETY_CAR'
    );
  });

  it('15. handles J.A.R.V.I.S. restart both during active Safety Car and immediately after Safety Car ended', () => {
    const uid = 20261501n;
    const t0 = 1_760_005_000_000;
    const hdr = (f: number, st: number) => ({
      sessionUID: uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // 15a. Restart mid-SC: first packets show scStatus=1, then SC finishes without SCAR(3) -> recovers via C1
    resetF1SessionTelemetryState();
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(500, 300), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      t0
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(501, 300.1), [{ carIndex: 0, carPosition: 5 }]),
      t0 + 20
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(502, 300.2), { vehicleFiaFlags: 0 }),
      t0 + 40
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, t0 + 40),
      'FULL_SAFETY_CAR'
    );

    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(530, 301), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      t0 + 600
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(532, 301.1), { vehicleFiaFlags: 1 }),
      t0 + 640
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(535, 301.2), { vehicleFiaFlags: 1 }),
      t0 + 680
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(536, 301.3), [{ carIndex: 0, carPosition: 5 }]),
      t0 + 700
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(555, 302), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      t0 + 1100
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, t0 + 1100),
      'GREEN'
    );

    // 15b. Restart AFTER SC ended: first packets already show scStatus=0 -> immediately GREEN
    resetF1SessionTelemetryState();
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(900, 420), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      t0 + 10_000
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(901, 420.1), [{ carIndex: 0, carPosition: 5 }]),
      t0 + 10_020
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(902, 420.2), { vehicleFiaFlags: 0 }),
      t0 + 10_040
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, t0 + 10_040),
      'GREEN'
    );
    assert.equal(f1TelemetryState.restartPending, false);
  });

  it('16. handles full (>20s) and partial UDP outages and invalid vehicleFiaFlags (-1) fail-closed without mixing pre/post-outage counts', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261601n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Partial outage: Packet 7 vehicleFiaFlags=-1 -> UNKNOWN (vehicle_fia_flag_invalid)
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(105, 100.5), { vehicleFiaFlags: -1 }),
      ctx.t + 100
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 100),
      'UNKNOWN'
    );
    assert.equal(
      getF1TelemetryDiagnosticsSnapshot(ctx.t + 100).raceControlUnknownReason,
      'vehicle_fia_flag_invalid'
    );

    // Restore valid flag, enter SC -> 1 green Packet 1 -> >20s total outage!
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(108, 100.8), { vehicleFiaFlags: 0 }),
      ctx.t + 200
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(115, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 400
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(125, 102), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 900
    );
    assert.equal(f1TelemetryState.restartReconcileSessionGreenCount, 1);

    // 25s total outage -> pre-outage counters MUST be reset!
    const postOutageTs = ctx.t + 26_000;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(900, 127), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      postOutageTs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(901, 127.1), [{ carIndex: 0, carPosition: 4 }]),
      postOutageTs + 20
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(902, 127.2), { vehicleFiaFlags: 1 }),
      postOutageTs + 40
    );
    // Only 1 post-outage Packet 1(0) so far -> MUST NOT mix with pre-outage Packet 1(0)!
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, postOutageTs + 40),
      'RESTART_PENDING'
    );

    // 2nd post-outage Packet 1(0) -> now cleanly reconciles!
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(920, 127.8), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      postOutageTs + 500
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, postOutageTs + 500),
      'GREEN'
    );
  });

  it('17. enforces absolute precedence of all 3 Red Flag sources (RDFL, Packet 1 counter, Packet 7 flag=4) over SC recovery', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261701n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Source 1: RDFL during SC -> neither SCAR(3), DRSE, nor green marshal zones can clear RED_FLAG
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(120, 102), 'RDFL'),
      ctx.t + 500
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(130, 102.5), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 1,
      }),
      ctx.t + 900
    );
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(135, 102.7), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1000
    );
    processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(136, 102.8)), ctx.t + 1020);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1020),
      'RED_FLAG'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1020)
        .effectiveCombatAuthorized,
      false
    );

    // Official LGOT clears RED_FLAG
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(150, 105), 'LGOT'),
      ctx.t + 1500
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(151, 105.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 1520
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(152, 105.2), { vehicleFiaFlags: 1 }),
      ctx.t + 1540
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1540),
      'GREEN'
    );

    // Source 3: Packet 7 vehicleFiaFlags=4 during RESTART_PENDING -> immediately RED_FLAG
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(170, 107), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 1,
      }),
      ctx.t + 2000
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(185, 108), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 1,
      }),
      ctx.t + 2500
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(190, 108.2), { vehicleFiaFlags: 4 }),
      ctx.t + 2600
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2600),
      'RED_FLAG'
    );
  });

  it('18. blocks green reconciliation while local or widespread Yellow Flag is active during SC recovery, then recovers once clear', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20261801n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(130, 102), {
        safetyCarStatus: 0,
        marshalZones: YELLOW_ZONES_ALL,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 800
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(132, 102.1), { vehicleFiaFlags: 3 }),
      ctx.t + 820
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103), {
        safetyCarStatus: 0,
        marshalZones: YELLOW_ZONES_ALL,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1300
    );
    processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(152, 103.1)), ctx.t + 1320);

    // Must remain RESTART_PENDING (cannot reconcile while yellow is active!)
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1320),
      'RESTART_PENDING'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1320)
        .effectiveCombatAuthorized,
      false
    );

    // Yellow clears -> marshal zones & vehicle flag turn green -> recovers cleanly!
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(170, 104), {
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1800
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(171, 104.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 1820
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(172, 104.2), { vehicleFiaFlags: 1 }),
      ctx.t + 1840
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1840),
      'GREEN'
    );
  });

  it('19. handles Formation Lap (safetyCarStatus=3) and race start without misclassifying Red Flag or false RESTART_PENDING', () => {
    const ctx = seedActiveRaceBaseline({
      uid: 20261901n,
      frame: 50,
      safetyCarStatus: 3,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
    });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t),
      'FORMATION_LAP'
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t)
        .effectiveCombatAuthorized,
      false
    );

    // Transition 3 -> 0 (race lights out) goes straight to GREEN (no RESTART_PENDING)
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(80, 110), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 500
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(81, 110.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 520
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(82, 110.2), { vehicleFiaFlags: 0 }),
      ctx.t + 540
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 540),
      'GREEN'
    );
    assert.equal(f1TelemetryState.restartPending, false);
  });

  it('20. emits zero duplicate green-flag alerts when late SCAR(3) arrives after multi-source reconciliation', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20262001n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(110, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    drainVoiceAlerts(ctx.t + 300);

    // Reconcile via C1 first
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(130, 102), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 800
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(131, 102.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 820
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(132, 102.2), { vehicleFiaFlags: 1 }),
      ctx.t + 840
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(135, 102.4), { vehicleFiaFlags: 1 }),
      ctx.t + 880
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(150, 103), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1300
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1300),
      'GREEN'
    );
    const firstGreenAlerts = drainVoiceAlerts(ctx.t + 1300).filter((a) =>
      /Bandeira verde/i.test(a.text)
    );
    assert.equal(firstGreenAlerts.length, 1);

    // Late SCAR(3) arrives 300ms later for the same restart cycle -> MUST NOT emit a 2nd green alert!
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(158, 103.3), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1600
    );
    const lateGreenAlerts = drainVoiceAlerts(ctx.t + 1600).filter((a) =>
      /Bandeira verde/i.test(a.text)
    );
    assert.equal(lateGreenAlerts.length, 0);
    assert.equal(
      getF1TelemetryDiagnosticsSnapshot(ctx.t + 1600).raceControlDiagnostics
        .confirmationOrigin,
      'scar_resume'
    );
  });

  it('21. purges offensive combat alerts during neutralization while preserving priority mechanical damage warnings', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20262101n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    // Enqueue offensive combat alert while GREEN
    enqueueF1VoiceAlert(
      'Estás na janela de DRS! Ataca na travagem da curva 1.',
      2,
      ctx.t + 100,
      { category: 'combat_drs', frameIdentifier: 100 }
    );
    // Enter SC -> offensive alert MUST be purged!
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(115, 101), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 300
    );
    const queuedDuringSc = drainVoiceAlerts(ctx.t + 300);
    assert.equal(
      queuedDuringSc.some((a) => a.category === 'combat_drs'),
      false,
      'Offensive combat alert must be purged on SC activation'
    );

    // Critical mechanical damage during SC (front wing 65%) MUST still be evaluated as CRITICAL!
    processF1UdpPacketBuffer(
      buildCarDamagePacket(2026, hdr(120, 101.5), {
        flWing: 65,
        frWing: 20,
        rearWing: 0,
      }),
      ctx.t + 500
    );
    const mech = evaluateF1MechanicalSafetyForState(f1TelemetryState, ctx.t + 500);
    assert.equal(mech.status, 'CRITICAL');

    // When SC resumes green with critical damage, green alert warns prudence AND combat stays blocked by mechanical safety!
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(140, 102.5), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 900
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(141, 102.6), { vehicleFiaFlags: 1 }),
      ctx.t + 920
    );
    drainVoiceAlerts(ctx.t + 920);
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(145, 103), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 3,
      }),
      ctx.t + 1000
    );
    const postRestartAlerts = drainVoiceAlerts(ctx.t + 1000);
    assert.equal(
      postRestartAlerts.some((a) => /danos críticos/i.test(a.text)),
      true,
      'Green restart with critical damage must emit mechanical prudence warning'
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1000),
      'GREEN'
    );
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1000)
        .effectiveCombatAuthorized,
      false,
      'Critical mechanical damage must still block offensive combat after GREEN'
    );
  });

  it('22. guarantees end-to-end consistency across Engine, API, Intelligence, Strategy, Overlay, and Structured Diagnostics (including toggle off/on)', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20262201n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });

    const assertAllConsumersAligned = (
      ts: number,
      expectedState: string,
      expectedCombatAuth: boolean
    ) => {
      const engineState = evaluateF1RaceControlState(f1TelemetryState, ts);
      const effAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ts);
      const intel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ts);
      const api = buildF1TelemetryApiSnapshot(ts, f1TelemetryState);
      const overlay = buildReadOnlyF1OverlayTelemetrySnapshot(ts);
      const diag = getF1TelemetryDiagnosticsSnapshot(ts);
      const stint = evaluateF1StintAdvisorForState(f1TelemetryState, ts);

      assert.equal(engineState, expectedState);
      assert.equal(effAuth.raceControlState, expectedState);
      assert.equal(effAuth.effectiveCombatAuthorized, expectedCombatAuth);
      assert.equal(intel.canonicalState, expectedState);
      assert.equal(api.raceControlState, expectedState);
      assert.equal(api.combatStrategyAuthorized, expectedCombatAuth);
      assert.equal(overlay.raceControlState, expectedState);
      assert.equal(overlay.combatStrategyAuthorized, expectedCombatAuth);
      assert.equal(diag.raceControlState, expectedState);
      assert.equal(diag.raceControlDiagnostics.currentState, expectedState);
      assert.equal(
        diag.raceControlDiagnostics.combatStrategyAuthorized,
        expectedCombatAuth
      );
      assert.ok(stint && typeof stint.overallStrategyReplyPt === 'string');
    };

    // Phase 1: GREEN
    assertAllConsumersAligned(ctx.t, 'GREEN', true);

    // Phase 2: FULL_SAFETY_CAR
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(120, 102), {
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 400
    );
    assertAllConsumersAligned(ctx.t + 400, 'FULL_SAFETY_CAR', false);

    // Phase 3: RESTART_PENDING
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(140, 103), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 900
    );
    assertAllConsumersAligned(ctx.t + 900, 'RESTART_PENDING', false);

    // Phase 4: Reconciled GREEN
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(142, 103.1), [{ carIndex: 0, carPosition: 4 }]),
      ctx.t + 920
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(143, 103.2), { vehicleFiaFlags: 1 }),
      ctx.t + 940
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(146, 103.4), { vehicleFiaFlags: 1 }),
      ctx.t + 980
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(160, 104), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1400
    );
    assertAllConsumersAligned(ctx.t + 1400, 'GREEN', true);

    const diagEnabled = getF1TelemetryDiagnosticsSnapshot(ctx.t + 1400);
    assert.ok(diagEnabled.raceControlDiagnostics.recentTransitions.length >= 2);

    // Diagnostics toggle OFF must suppress history arrays without affecting Race Control
    setF1TelemetryDiagnosticsEnabled(false);
    const diagDisabled = getF1TelemetryDiagnosticsSnapshot(ctx.t + 1400);
    assert.equal(diagDisabled.enabled, false);
    assert.equal(diagDisabled.raceControlDiagnostics.recentTransitions.length, 0);
    assert.equal(diagDisabled.raceControlDiagnostics.rejectedEvents.length, 0);
    setF1TelemetryDiagnosticsEnabled(true);
  });

  it('23. executes 5 consecutive mixed neutralization cycles (SC, VSC, SC-no-SCAR3, Red Flag, SC+same-frame+lag) in one session with zero cross-cycle contamination', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20262301n, frame: 100 });
    const hdr = (f: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
    });
    let f = 120;
    let ts = ctx.t + 500;
    const step = (df: number, dt: number) => {
      f += df;
      ts += dt;
      return hdr(f, 100 + (ts - ctx.t) / 1000);
    };

    // Cycle 1: SC with SCAR(0/1/2/3)
    processF1UdpPacketBuffer(buildEventPacket(2026, step(10, 400), 'SCAR', { safetyCarType: 1, safetyCarEventType: 0 }), ts);
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(5, 200), { safetyCarStatus: 1, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 0 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'FULL_SAFETY_CAR');
    processF1UdpPacketBuffer(buildLapDataPacket(2026, step(10, 400), [{ carIndex: 0, carPosition: 4 }]), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(2, 50), { vehicleFiaFlags: 1 }), ts);
    processF1UdpPacketBuffer(buildEventPacket(2026, step(5, 200), 'SCAR', { safetyCarType: 1, safetyCarEventType: 3 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'GREEN');

    // Cycle 2: VSC without SCAR(3) -> C1 recovery
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(30, 1000), { safetyCarStatus: 2, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 0 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'VIRTUAL_SAFETY_CAR');
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(20, 600), { safetyCarStatus: 0, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 0 }), ts);
    processF1UdpPacketBuffer(buildLapDataPacket(2026, step(2, 50), [{ carIndex: 0, carPosition: 4 }]), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(2, 50), { vehicleFiaFlags: 1 }), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(3, 80), { vehicleFiaFlags: 1 }), ts);
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(15, 500), { safetyCarStatus: 0, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 0 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'GREEN');

    // Cycle 3: SC with SCAR(1) only, SCAR(2/3) lost -> C2 marshal green recovery
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(30, 1000), { safetyCarStatus: 1, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 0 }), ts);
    processF1UdpPacketBuffer(buildEventPacket(2026, step(10, 300), 'SCAR', { safetyCarType: 1, safetyCarEventType: 1 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'SAFETY_CAR_RETURNING');
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(15, 500), { safetyCarStatus: 0, marshalZones: GREEN_ZONES, numRedFlagPeriods: 0 }), ts);
    processF1UdpPacketBuffer(buildLapDataPacket(2026, step(2, 50), [{ carIndex: 0, carPosition: 4 }]), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(2, 50), { vehicleFiaFlags: 0 }), ts);
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(15, 500), { safetyCarStatus: 0, marshalZones: GREEN_ZONES, numRedFlagPeriods: 0 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'GREEN');

    // Cycle 4: Red Flag -> LGOT
    processF1UdpPacketBuffer(buildEventPacket(2026, step(20, 600), 'RDFL'), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'RED_FLAG');
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(10, 400), { safetyCarStatus: 0, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 1 }), ts);
    processF1UdpPacketBuffer(buildEventPacket(2026, step(20, 600), 'LGOT'), ts);
    processF1UdpPacketBuffer(buildLapDataPacket(2026, step(2, 50), [{ carIndex: 0, carPosition: 4 }]), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(2, 50), { vehicleFiaFlags: 1 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'GREEN');

    // Cycle 5: SC -> same-frame SCAR(2)+SCAR(3) + lagging Packet 1(1) -> Packet 1(0) -> GREEN
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(25, 800), { safetyCarStatus: 1, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 1 }), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'FULL_SAFETY_CAR');
    const sameHdr = step(20, 600);
    processF1UdpPacketBuffer(buildEventPacket(2026, sameHdr, 'SCAR', { safetyCarType: 1, safetyCarEventType: 2 }), ts);
    processF1UdpPacketBuffer(buildEventPacket(2026, sameHdr, 'SCAR', { safetyCarType: 1, safetyCarEventType: 3 }), ts + 1);
    processF1UdpPacketBuffer(buildLapDataPacket(2026, step(2, 50), [{ carIndex: 0, carPosition: 4 }]), ts);
    processF1UdpPacketBuffer(buildCarStatusPacket(2026, step(2, 50), { vehicleFiaFlags: 1 }), ts);
    // Lagging 1-tick Packet 1(1) -> blocks combat safely, recovers on Packet 1(0)
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(5, 200), { safetyCarStatus: 1, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 1 }), ts);
    assert.equal(evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ts).effectiveCombatAuthorized, false);
    processF1UdpPacketBuffer(buildSessionPacket(2026, step(15, 500), { safetyCarStatus: 0, marshalZones: NEUTRAL_ZONES, numRedFlagPeriods: 1 }), ts);
    processF1UdpPacketBuffer(buildCarDamagePacket(2026, step(1, 10), {}), ts);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts), 'GREEN');
    assert.equal(evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ts).effectiveCombatAuthorized, true);
  });

  it('24. runs deterministic full UDP 2026 14-lap race simulation (trackId=42, 24 cars) with controlled packet loss, lag, duplication, and reordering', () => {
    const uid = 202624000042n;
    const t0 = 1_760_024_000_000;
    resetF1SessionTelemetryState();
    setF1TelemetryDiagnosticsEnabled(true);

    let frame = 10;
    let ts = t0;
    let falseCombatAuthorizations = 0;

    const sendHdr = (fOverride?: number) => {
      const fVal = fOverride ?? frame;
      return {
        sessionUID: uid,
        frameIdentifier: fVal,
        overallFrameIdentifier: fVal,
        sessionTime: (ts - t0) / 1000,
        playerCarIndex: 0,
      };
    };

    const tickTelemetry = (
      lap: number,
      scStatus: number,
      zones: Array<{ zoneStart: number; zoneFlag: number }>,
      fiaFlag: number,
      pitStatus = 0,
      skipSession = false
    ) => {
      frame += 15;
      ts += 450;
      if (!skipSession) {
        processF1UdpPacketBuffer(
          buildSessionPacket(2026, sendHdr(), {
            trackId: 42,
            totalLaps: 14,
            safetyCarStatus: scStatus,
            marshalZones: zones,
            numRedFlagPeriods: 0,
          }),
          ts
        );
      }
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, sendHdr(frame + 1), [
          {
            carIndex: 0,
            carPosition: 3,
            currentLapNum: lap,
            lapDistance: ((frame * 17) % 5200) + 100,
            pitStatus,
            driverStatus: pitStatus ? 2 : 4,
            resultStatus: 2,
          },
          { carIndex: 18, carPosition: 23, currentLapNum: 4, resultStatus: 7, driverStatus: 0 },
          { carIndex: 19, carPosition: 24, currentLapNum: 4, resultStatus: 7, driverStatus: 0 },
        ]),
        ts + 15
      );
      processF1UdpPacketBuffer(
        buildCarStatusWithRivalFlags(2026, sendHdr(frame + 2), fiaFlag, [
          { carIndex: 18, fiaFlag: 3 },
          { carIndex: 19, fiaFlag: 4 },
        ]),
        ts + 30
      );
      processF1UdpPacketBuffer(
        buildCarTelemetryPacket(2026, sendHdr(frame + 3), {
          speedKmh: pitStatus ? 79 : scStatus ? 165 : 292,
        }),
        ts + 45
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(2026, sendHdr(frame + 4), {}),
        ts + 48
      );

      // Invariant check: NEVER authorize combat when scStatus > 0 or fiaFlag === 3 or 4
      if (scStatus > 0 || fiaFlag === 3 || fiaFlag === 4) {
        const eff = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ts + 45);
        if (eff.effectiveCombatAuthorized) {
          falseCombatAuthorizations += 1;
        }
      }
    };

    // Lap 1: Formation Lap -> Green Start
    tickTelemetry(1, 3, NEUTRAL_ZONES, 0);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'FORMATION_LAP');
    tickTelemetry(1, 0, NEUTRAL_ZONES, 0);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'GREEN');

    // Laps 2-4: Normal racing + local yellow on lap 3
    tickTelemetry(2, 0, NEUTRAL_ZONES, 0);
    tickTelemetry(3, 0, NEUTRAL_ZONES, 3);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'YELLOW_LOCAL');
    tickTelemetry(4, 0, NEUTRAL_ZONES, 0);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'GREEN');

    // Laps 5-6: SC #1 (2 retirements + pit stop + SCAR(3) LOST + duplicate Packet 3 + out-of-order Packet 3) -> recovers via C2 marshal green!
    processF1UdpPacketBuffer(buildRtmtPacket(2026, sendHdr(frame + 4), 18), ts + 60);
    processF1UdpPacketBuffer(buildRtmtPacket(2026, sendHdr(frame + 4), 19), ts + 61);
    const scar0Buf = buildEventPacket(2026, sendHdr(frame + 4), 'SCAR', { safetyCarType: 1, safetyCarEventType: 0 });
    processF1UdpPacketBuffer(scar0Buf, ts + 62);
    // Exact duplicate rejected
    assert.equal(processF1UdpPacketBuffer(scar0Buf, ts + 65).reason, 'duplicate_frame');
    tickTelemetry(5, 1, NEUTRAL_ZONES, 0, 2); // player pits during SC
    tickTelemetry(6, 1, NEUTRAL_ZONES, 0, 2);
    // SC ends without SCAR(3), player still in pit lane -> marshal zones green twice
    tickTelemetry(6, 0, GREEN_ZONES, 0, 2);
    tickTelemetry(6, 0, GREEN_ZONES, 0, 0);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'GREEN');

    // Laps 8-9: SC #2 with same-frame SCAR(2)+SCAR(3) + lagging Packet 1(1) -> recovers cleanly
    tickTelemetry(8, 1, NEUTRAL_ZONES, 0, 0);
    const restartFrame = frame + 10;
    processF1UdpPacketBuffer(buildEventPacket(2026, sendHdr(restartFrame), 'SCAR', { safetyCarType: 1, safetyCarEventType: 2 }), ts + 100);
    processF1UdpPacketBuffer(buildEventPacket(2026, sendHdr(restartFrame), 'SCAR', { safetyCarType: 1, safetyCarEventType: 3 }), ts + 101);
    // Out-of-order stale SCAR(1) rejected
    assert.equal(
      processF1UdpPacketBuffer(buildEventPacket(2026, sendHdr(restartFrame - 5), 'SCAR', { safetyCarType: 1, safetyCarEventType: 1 }), ts + 105).reason,
      'out_of_order_frame'
    );
    frame = restartFrame;
    // Lagging Packet 1(1)
    tickTelemetry(9, 1, NEUTRAL_ZONES, 1, 0);
    assert.equal(evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ts + 45).effectiveCombatAuthorized, false);
    // Next Packet 1(0) -> GREEN
    tickTelemetry(9, 0, NEUTRAL_ZONES, 1, 0);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 45), 'GREEN');

    // Laps 11-12: VSC without SCAR(3), Packet 1 dropped once, recovered via DRSE
    tickTelemetry(11, 2, NEUTRAL_ZONES, 0, 0);
    tickTelemetry(11, 0, NEUTRAL_ZONES, 0, 0, true); // simulated Packet 1 loss
    tickTelemetry(12, 0, NEUTRAL_ZONES, 0, 0);
    tickTelemetry(12, 0, NEUTRAL_ZONES, 0, 0);
    processF1UdpPacketBuffer(buildDrsePacket(2026, sendHdr(frame + 5)), ts + 80);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 80), 'GREEN');

    // Lap 14: Finish CHQF + SEND
    tickTelemetry(14, 0, NEUTRAL_ZONES, 0, 0);
    processF1UdpPacketBuffer(buildEventPacket(2026, sendHdr(frame + 6), 'CHQF'), ts + 100);
    processF1UdpPacketBuffer(buildEventPacket(2026, sendHdr(frame + 8), 'SEND'), ts + 200);
    assert.equal(evaluateF1RaceControlState(f1TelemetryState, ts + 200), 'SESSION_TERMINAL');
    assert.equal(falseCombatAuthorizations, 0, 'Zero false combat authorizations permitted across entire 14-lap race');
  });

  it('25. HF-2026-RC.1 (RC-01): blocks multi_source_marshal_green and false green radio alerts during local yellow marshal zone or vehicleFiaFlags=3, and avoids contradictory green radio on SCAR(3) into YELLOW_LOCAL', () => {
    const LOCAL_YELLOW_ZONES = [
      { zoneStart: 0.0, zoneFlag: 1 },
      { zoneStart: 0.25, zoneFlag: 3 },
      { zoneStart: 0.65, zoneFlag: 1 },
    ];

    // 25a. Exact RC-01 reproduction: trackLength=5000, lapDistance=1800 (fraction 0.36 -> yellow zone [0.25..0.65]), vehicleFiaFlags=0, 2x Packet 1(scStatus=0)
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262501n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          trackLengthM: 5000,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(115, 101.2), [
          { carIndex: 0, carPosition: 4, lapDistance: 1800, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 400
      );
      clearF1PendingVoiceAlerts();

      // Two consecutive Packet 1 (scStatus=0) with local yellow on player's zone + green elsewhere
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: LOCAL_YELLOW_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 800
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(131, 102.1), { vehicleFiaFlags: 0 }),
        ctx.t + 820
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(132, 102.2), [
          { carIndex: 0, carPosition: 4, lapDistance: 1800, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 840
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(145, 103), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: LOCAL_YELLOW_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1200
      );

      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1200),
        'RESTART_PENDING'
      );
      assert.equal(f1TelemetryState.restartPending, true);
      assert.equal(f1TelemetryState.restartConfirmedOrigin, null);
      assert.equal(f1TelemetryState.restartReconcileMarshalGreenCount, 0);
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 1200)
          .effectiveCombatAuthorized,
        false
      );
      assert.equal(drainVoiceAlerts(ctx.t + 1200).length, 0);

      // Clearing local yellow to neutral (0) must NOT auto-reconcile from any banked counter
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(160, 104), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1600
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1600),
        'RESTART_PENDING'
      );

      // Now 2 consecutive all-green marshal zones -> genuine clean recovery to GREEN with 1 green alert
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(175, 105), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 2000
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2000),
        'RESTART_PENDING'
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(190, 106), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 2400
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2400),
        'GREEN'
      );
      assert.equal(
        f1TelemetryState.restartConfirmedOrigin,
        'multi_source_marshal_green'
      );
      const alertsAfterClear = drainVoiceAlerts(ctx.t + 2400);
      assert.equal(alertsAfterClear.length, 1);
      assert.match(alertsAfterClear[0].text, /Bandeira verde/i);
    }

    // 25b. SCAR(3) arriving while player is inside a local yellow marshal zone must resolve to YELLOW_LOCAL and NEVER announce "Bandeira verde, pista livre!"
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262502n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          trackLengthM: 5000,
          safetyCarStatus: 1,
          marshalZones: LOCAL_YELLOW_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(112, 101.2), [
          { carIndex: 0, carPosition: 4, lapDistance: 1800, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 350
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(113, 101.3), { vehicleFiaFlags: 0 }),
        ctx.t + 380
      );
      clearF1PendingVoiceAlerts();

      const scarRes = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(120, 102), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 600
      );
      assert.equal(scarRes.accepted, true);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 600),
        'YELLOW_LOCAL'
      );
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 600)
          .effectiveCombatAuthorized,
        false
      );
      const alerts = drainVoiceAlerts(ctx.t + 600);
      assert.ok(
        alerts.every((a) => !/Bandeira verde/i.test(a.text)),
        'Must never emit contradictory green-flag alert while in YELLOW_LOCAL'
      );
      assert.ok(
        alerts.some((a) => /bandeira amarela no teu setor/i.test(a.text)),
        'Should emit coherent yellow-sector caution alert when SCAR(3) resolves into YELLOW_LOCAL'
      );
    }

    // 25c. Local yellow via Packet 7 (vehicleFiaFlags=3) with GREEN_ZONES in Packet 1 must also block reconciliation until vehicleFiaFlags clears
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262503n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          trackLengthM: 5000,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      clearF1PendingVoiceAlerts();

      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(125, 101.8), { vehicleFiaFlags: 3 }),
        ctx.t + 700
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 800
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(131, 102.1), [
          { carIndex: 0, carPosition: 4, lapDistance: 1800, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 820
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(145, 103), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1200
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1200),
        'RESTART_PENDING'
      );
      assert.equal(drainVoiceAlerts(ctx.t + 1200).length, 0);

      // Once vehicleFiaFlags transitions to 1 (green), next Packet 1(GREEN_ZONES) recovers cleanly
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(150, 103.2), { vehicleFiaFlags: 1 }),
        ctx.t + 1300
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(160, 104), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1600
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1600),
        'GREEN'
      );
    }
  });

  it('26. HF-2026-RC.1 (RC-02): rejects delayed SCAR(3) older than active Packet 1 SC/VSC or active Red Flag (uint32-safe), while preserving genuine simultaneous same-frame SCAR(3)', () => {
    // 26a. Exact RC-02 reproduction: Frame 110 SCAR(1,0) -> Frame 140 Packet 1(scStatus=1) -> Delayed Frame 120 SCAR(1,3)
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262601n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      assert.equal(
        processF1UdpPacketBuffer(
          buildEventPacket(2026, hdr(110, 101), 'SCAR', {
            safetyCarType: 1,
            safetyCarEventType: 0,
          }),
          ctx.t + 200
        ).accepted,
        true
      );
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(2026, hdr(140, 102), {
            safetyCarStatus: 1,
            marshalZones: NEUTRAL_ZONES,
            numRedFlagPeriods: 0,
          }),
          ctx.t + 500
        ).accepted,
        true
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 500),
        'FULL_SAFETY_CAR'
      );
      clearF1PendingVoiceAlerts();

      // Delayed SCAR(1,3) from older frame 120 must be REJECTED with zero state mutation
      const delayedResume = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(120, 101.5), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 600
      );
      assert.equal(delayedResume.accepted, false);
      assert.equal(delayedResume.reason, 'out_of_order_frame');
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 600),
        'FULL_SAFETY_CAR'
      );
      assert.equal(f1TelemetryState.safetyCarStatus, 1);
      assert.equal(f1TelemetryState.scarEventType, 0);
      assert.equal(f1TelemetryState.restartConfirmedOrigin, null);
      assert.equal(
        evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 600)
          .effectiveCombatAuthorized,
        false
      );
      assert.equal(drainVoiceAlerts(ctx.t + 600).length, 0);

      const diag = getF1TelemetryDiagnosticsSnapshot(ctx.t + 600);
      assert.ok(
        diag.raceControlDiagnostics.rejectedEvents.some(
          (e) =>
            e.packetId === 3 &&
            e.eventCode === 'SCAR' &&
            e.reason === 'out_of_order_frame' &&
            e.detail === 'scar_resume_older_than_active_session_sc' &&
            e.overallFrameIdentifier === 120
        ),
        'Rejected delayed SCAR(3) must be recorded in raceControlDiagnostics.rejectedEvents with exact detail'
      );

      // Genuine simultaneous same-frame SCAR(1,3) at frame 140 MUST be accepted
      const sameFrameResume = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(140, 102), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 650
      );
      assert.equal(sameFrameResume.accepted, true);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 650),
        'GREEN'
      );
      assert.equal(f1TelemetryState.restartConfirmedOrigin, 'scar_resume');
    }

    // 26b. uint32 rollover cross-source causal check: Packet 1(scStatus=1) at 0x00000005 rejects SCAR(1,3) at 0xFFFFFFFA, accepts 0x0000000A
    {
      const uid = 20262602n;
      const t0 = 1_760_026_000_000;
      resetF1SessionTelemetryState();
      setF1TelemetryDiagnosticsEnabled(true);
      const hdr = (f: number, st: number) => ({
        sessionUID: uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(0xfffffff0, 100), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        t0
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(0xfffffff2, 100.1), [
          { carIndex: 0, carPosition: 3, driverStatus: 4, resultStatus: 2 },
        ]),
        t0 + 20
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(0xfffffff3, 100.2), { vehicleFiaFlags: 0 }),
        t0 + 40
      );
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(0xfffffff5, 100.4), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 0,
        }),
        t0 + 100
      );
      // Rollover past 0xFFFFFFFF to 0x00000005 with active SC
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(0x00000005, 101.0), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        t0 + 400
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, t0 + 400),
        'FULL_SAFETY_CAR'
      );
      clearF1PendingVoiceAlerts();

      // Obsolete pre-rollover SCAR(1,3) at 0xFFFFFFFA must be rejected
      const obsoleteWrap = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(0xfffffffa, 100.8), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        t0 + 450
      );
      assert.equal(obsoleteWrap.accepted, false);
      assert.equal(obsoleteWrap.reason, 'out_of_order_frame');
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, t0 + 450),
        'FULL_SAFETY_CAR'
      );
      assert.equal(drainVoiceAlerts(t0 + 450).length, 0);

      // Post-rollover newer SCAR(1,3) at 0x0000000A must be accepted
      const freshWrap = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(0x0000000a, 101.5), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        t0 + 550
      );
      assert.equal(freshWrap.accepted, true);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, t0 + 550),
        'GREEN'
      );
    }

    // 26c. Delayed SCAR(3) older than active Red Flag (RDFL) must be rejected with scar_resume_older_than_red_flag
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262603n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(300, 105), 'RDFL'),
        ctx.t + 500
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 500),
        'RED_FLAG'
      );
      clearF1PendingVoiceAlerts();

      const lateScarDuringRed = processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(290, 104.5), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 3,
        }),
        ctx.t + 550
      );
      assert.equal(lateScarDuringRed.accepted, false);
      assert.equal(lateScarDuringRed.reason, 'out_of_order_frame');
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 550),
        'RED_FLAG'
      );
      assert.equal(drainVoiceAlerts(ctx.t + 550).length, 0);
      assert.ok(
        getF1TelemetryDiagnosticsSnapshot(ctx.t + 550).raceControlDiagnostics.rejectedEvents.some(
          (e) =>
            e.eventCode === 'SCAR' &&
            e.detail === 'scar_resume_older_than_red_flag' &&
            e.overallFrameIdentifier === 290
        )
      );
    }
  });

  it('27. HF-2026-RC.1 (DRSE & green-evidence hygiene): blocks late DRSE, DRSE->DRSD, prior-cycle DRSE, yellow-zone DRSE, active-SC DRSE, and stale green evidence across interruptions/contradictions', () => {
    // 27a. Delayed DRSE older than active SC / anchor is rejected and never overwrites restartReconcileDrsEnabledOverallFrame
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262701n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(140, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 102), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 800
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(165, 103), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1200
      );
      clearF1PendingVoiceAlerts();

      // Delayed DRSE from frame 130 (< active SC 140) and frame 140 (=== active SC 140, not strictly newer)
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(130, 100.8)), ctx.t + 1250);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1250),
        'RESTART_PENDING'
      );

      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(140, 101.0)), ctx.t + 1260);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1260),
        'RESTART_PENDING'
      );
      assert.equal(drainVoiceAlerts(ctx.t + 1260).length, 0);
      assert.ok(
        getF1TelemetryDiagnosticsSnapshot(ctx.t + 1260).raceControlDiagnostics.rejectedEvents.some(
          (e) =>
            e.eventCode === 'DRSE' &&
            e.detail === 'drse_older_than_active_sc_or_anchor'
        )
      );

      // Also test anchor advanced by SCAR(2) at frame 170: delayed DRSE at frame 168 (< anchor 170) is rejected
      processF1UdpPacketBuffer(
        buildEventPacket(2026, hdr(170, 103.5), 'SCAR', {
          safetyCarType: 1,
          safetyCarEventType: 2,
        }),
        ctx.t + 1300
      );
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(168, 103.3)), ctx.t + 1320);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1320),
        'RESTART_PENDING'
      );
    }

    // 27b. DRSE followed by DRSD clears DRS evidence and prevents reconciliation
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262702n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(120, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(140, 102), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 800
      );
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(145, 102.3)), ctx.t + 900);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, 145);
      processF1UdpPacketBuffer(buildDrsdPacket(2026, hdr(148, 102.5)), ctx.t + 950);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(155, 103), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1200
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1200),
        'RESTART_PENDING'
      );
    }

    // 27c. DRSE from prior cycle & DRSE during active SC never unlock subsequent RESTART_PENDING
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262703n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      // Cycle 1: SC -> drop -> 2x Packet 1(0) + DRSE -> GREEN
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(120, 102), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 600
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(121, 102.1), [
          { carIndex: 0, carPosition: 4, lapDistance: 1200, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 620
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(122, 102.2), { vehicleFiaFlags: 0 }),
        ctx.t + 640
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 103), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 900
      );
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(135, 103.2)), ctx.t + 950);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 950),
        'GREEN'
      );

      // Cycle 2: New SC + DRSE arriving DURING active SC -> must be ignored!
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(150, 104), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1300
      );
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(155, 104.2)), ctx.t + 1350);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);

      // SC drops to 0 twice without a new post-SC DRSE -> stays RESTART_PENDING
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(165, 105), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1700
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(180, 106), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 2100
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 2100),
        'RESTART_PENDING'
      );
    }

    // 27d. DRSE during local yellow or widespread yellow is blocked, NOT banked, and emits zero green radio alerts
    {
      const LOCAL_YELLOW_NEUTRAL = [
        { zoneStart: 0.0, zoneFlag: 0 },
        { zoneStart: 0.25, zoneFlag: 3 },
        { zoneStart: 0.65, zoneFlag: 0 },
      ];
      const ctx = seedActiveRaceBaseline({ uid: 20262704n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          trackLengthM: 5000,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, hdr(115, 101.2), [
          { carIndex: 0, carPosition: 4, lapDistance: 1800, driverStatus: 4, pitStatus: 0 },
        ]),
        ctx.t + 350
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(130, 102), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: LOCAL_YELLOW_NEUTRAL,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 700
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(145, 103), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: LOCAL_YELLOW_NEUTRAL,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1100
      );
      clearF1PendingVoiceAlerts();

      // DRSE arrives while player is inside local yellow zone
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(150, 103.2)), ctx.t + 1150);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1150),
        'RESTART_PENDING'
      );
      assert.equal(drainVoiceAlerts(ctx.t + 1150).length, 0);

      // Even after local yellow clears to NEUTRAL_ZONES, rejected DRSE must NOT trigger delayed unlock
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(165, 104), {
          trackLengthM: 5000,
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1550
      );
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1550),
        'RESTART_PENDING'
      );
    }

    // 27e. Stale green evidence cleared on yellow/invalid Packet 7 flags, scarContradictionActive, and >20s UDP outage
    {
      const ctx = seedActiveRaceBaseline({ uid: 20262705n, frame: 100 });
      const hdr = (f: number, st: number) => ({
        sessionUID: ctx.uid,
        frameIdentifier: f,
        overallFrameIdentifier: f,
        sessionTime: st,
      });

      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(110, 101), {
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 300
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(125, 102), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 700
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(126, 102.1), { vehicleFiaFlags: 1 }),
        ctx.t + 720
      );
      assert.equal(f1TelemetryState.restartReconcileMarshalGreenCount, 1);
      assert.equal(f1TelemetryState.restartReconcileVehicleGreenCount, 1);

      // Invalid vehicleFiaFlags (-1) must reset vehicle + marshal + DRS green counters
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(128, 102.3), { vehicleFiaFlags: -1 }),
        ctx.t + 760
      );
      assert.equal(f1TelemetryState.restartReconcileVehicleGreenCount, 0);
      assert.equal(f1TelemetryState.restartReconcileMarshalGreenCount, 0);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);

      // Accumulate 1 green marshal + 1 DRSE, then suffer >20s UDP interruption
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(140, 103), {
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
          numRedFlagPeriods: 0,
        }),
        ctx.t + 1100
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2026, hdr(141, 103.1), { vehicleFiaFlags: 0 }),
        ctx.t + 1120
      );
      processF1UdpPacketBuffer(buildDrsePacket(2026, hdr(142, 103.2)), ctx.t + 1140);
      assert.equal(f1TelemetryState.restartReconcileMarshalGreenCount, 1);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, 142);

      // 25 seconds later -> outage resets all pending green evidence
      const afterOutageTs = ctx.t + 26500;
      processF1UdpPacketBuffer(
        buildSessionPacket(2026, hdr(500, 128), {
          safetyCarStatus: 0,
          marshalZones: NEUTRAL_ZONES,
          numRedFlagPeriods: 0,
        }),
        afterOutageTs
      );
      assert.equal(f1TelemetryState.restartReconcileMarshalGreenCount, 0);
      assert.equal(f1TelemetryState.restartReconcileVehicleGreenCount, 0);
      assert.equal(f1TelemetryState.restartReconcileDrsEnabledOverallFrame, null);
      assert.equal(
        evaluateF1RaceControlState(f1TelemetryState, afterOutageTs),
        'RESTART_PENDING'
      );
    }
  });

  it('28. HF-2026-RC.1 (VSC RC-02 + Flashback hygiene): rejects delayed VSC SCAR(2,3) older than Packet 1(scStatus=2) and cleans lastActiveScOverallFrame cleanly across Flashback', () => {
    const ctx = seedActiveRaceBaseline({ uid: 20262801n, frame: 100 });
    const hdr = (f: number, of: number, st: number) => ({
      sessionUID: ctx.uid,
      frameIdentifier: f,
      overallFrameIdentifier: of,
      sessionTime: st,
    });

    // VSC active at frame 200 -> delayed SCAR(2,3) at frame 180 rejected
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(160, 160, 101), 'SCAR', {
        safetyCarType: 2,
        safetyCarEventType: 0,
      }),
      ctx.t + 200
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(200, 200, 102), {
        safetyCarStatus: 2,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 500
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 500),
      'VIRTUAL_SAFETY_CAR'
    );
    clearF1PendingVoiceAlerts();

    const delayedVscResume = processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(180, 180, 101.5), 'SCAR', {
        safetyCarType: 2,
        safetyCarEventType: 3,
      }),
      ctx.t + 550
    );
    assert.equal(delayedVscResume.accepted, false);
    assert.equal(delayedVscResume.reason, 'out_of_order_frame');
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 550),
      'VIRTUAL_SAFETY_CAR'
    );
    assert.equal(drainVoiceAlerts(ctx.t + 550).length, 0);

    // Flashback to frame 120 (before VSC) -> lastActiveScOverallFrame must be cleared to null
    processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(120, 220, 100.5), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.5,
      }),
      ctx.t + 700
    );
    assert.equal(f1TelemetryState.lastActiveScOverallFrame, null);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 700),
      'UNKNOWN'
    );

    // Post-Flashback telemetry recovers cleanly, and a subsequent SC + SCAR(1,3) cycle completes cleanly
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(125, 225, 100.8), {
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 850
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2026, hdr(126, 226, 100.9), [
        { carIndex: 0, carPosition: 4, driverStatus: 4, resultStatus: 2 },
      ]),
      ctx.t + 870
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, hdr(127, 227, 101.0), { vehicleFiaFlags: 0 }),
      ctx.t + 890
    );
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 890),
      'GREEN'
    );

    // New post-Flashback VSC + genuine SCAR(2,3) -> GREEN
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdr(140, 240, 101.5), {
        safetyCarStatus: 2,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      ctx.t + 1100
    );
    assert.equal(f1TelemetryState.lastActiveScOverallFrame, 240);
    const freshVscResume = processF1UdpPacketBuffer(
      buildEventPacket(2026, hdr(150, 250, 102.0), 'SCAR', {
        safetyCarType: 2,
        safetyCarEventType: 3,
      }),
      ctx.t + 1300
    );
    assert.equal(freshVscResume.accepted, true);
    assert.equal(
      evaluateF1RaceControlState(f1TelemetryState, ctx.t + 1300),
      'GREEN'
    );
  });
});
