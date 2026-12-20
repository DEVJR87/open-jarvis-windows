/**
 * STARK VALIDATION — AUD-F1-06 PERMANENT REGRESSION SUITE
 *
 * Covers LapData `m_currentLapInvalid: 0 -> 1` radio announcement context eligibility across
 * UDP formats 2023, 2024, 2025, and 2026:
 *  1. Non-competitive driver/pit contexts suppressed (garage=0, in-lap=2, out-lap=3, pitStatus=1/2)
 *     using current-packet values while preserving real `currentLapInvalid` in state/API
 *  2. Formation lap (safetyCarStatus=3) and Red Flag suspension (RDFL, Packet 1 numRedFlags, Packet 7 FIA=4) suppressed
 *  3. Genuine on-track invalidations announced for Flying Lap (driverStatus=1) and On Track (driverStatus=4),
 *     plus Safety Car (1) and VSC (2) preserved
 *  4. Pit-to-track and formation-to-green transitions: suppressed invalidation NEVER creates a phantom dedup entry
 *  5. Zero duplicate alerts on repeated or toggling invalidation frames within the same competitive lap
 *  6. Official PENA events BEFORE and AFTER LapData (deduplication + preservation after suppressed LapData)
 *  7. Flashback rewind reconciliation and new-session reset across UDP 2023–2026
 *  8. Interoperability with `carPosition === 0` pit/box transition and recovery
 *  9. Preservation of official alerts and all other radio categories (pit box, penalties, warnings, race control, combat auth)
 * 10. End-to-end telemetry / API / Overlay coherence when radio is suppressed vs announced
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
  popNextValidF1VoiceAlert,
  f1TelemetryState,
  buildF1TelemetryApiSnapshot,
  evaluateF1EffectiveCombatAuthorization,
  F1SafetyCarStatus,
} from '../../src/server/f1TelemetryEngine.ts';
import { buildReadOnlyF1OverlayTelemetrySnapshot } from '../../src/server/f1OverlayEngine.ts';
import { resetRadioArbiterState } from '../../src/server/radioArbiter.ts';
import { resetF1TrackMapState } from '../../src/server/f1TrackMapEngine.ts';

import {
  buildSessionPacket,
  buildLapDataPacket,
  buildEventPacket,
  buildCarStatusPacket,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';

const ALL_FORMATS: readonly SupportedF1Format[] = [2023, 2024, 2025, 2026];

interface QueuedAlert {
  text: string;
  category?: string;
  priority: number;
}

function drainAlerts(nowMs: number): QueuedAlert[] {
  const out: QueuedAlert[] = [];
  for (let i = 0; i < 20; i++) {
    const item = popNextValidF1VoiceAlert(nowMs + i);
    if (!item) break;
    out.push({
      text: item.text,
      category: item.category,
      priority: item.priority,
    });
  }
  return out;
}

function hasLapInvalidAlert(alerts: QueuedAlert[]): boolean {
  return alerts.some(
    (a) =>
      a.category === 'lap_invalid' ||
      a.text.toLowerCase().includes('volta foi invalidada') ||
      a.text.toLowerCase().includes('foram invalidadas')
  );
}

function countLapInvalidAlerts(alerts: QueuedAlert[]): number {
  return alerts.filter(
    (a) =>
      a.category === 'lap_invalid' ||
      a.text.toLowerCase().includes('volta foi invalidada') ||
      a.text.toLowerCase().includes('foram invalidadas')
  ).length;
}

function seedActiveSessionAndBaselineLap(
  format: SupportedF1Format,
  opts: {
    sessionUID: bigint;
    nowMs: number;
    safetyCarStatus?: number;
    numRedFlags?: number;
    lapNum?: number;
    carPosition?: number;
    pitStatus?: number;
    driverStatus?: number;
  }
): { nowMs: number; frame: number; sessionTime: number } {
  let nowMs = opts.nowMs;
  let frame = 100;
  let sessionTime = 40.0;

  const sRes = processF1UdpPacketBuffer(
    buildSessionPacket(
      format,
      {
        sessionUID: opts.sessionUID,
        sessionTime,
        frameIdentifier: frame,
        overallFrameIdentifier: frame,
        playerCarIndex: 0,
      },
      {
        safetyCarStatus: opts.safetyCarStatus ?? 0,
        numRedFlagPeriods: opts.numRedFlags ?? 0,
      }
    ),
    nowMs
  );
  assert.equal(sRes.accepted, true);

  frame += 1;
  sessionTime += 0.2;
  nowMs += 200;
  const lRes = processF1UdpPacketBuffer(
    buildLapDataPacket(
      format,
      {
        sessionUID: opts.sessionUID,
        sessionTime,
        frameIdentifier: frame,
        overallFrameIdentifier: frame,
        playerCarIndex: 0,
      },
      [
        {
          carIndex: 0,
          carPosition: opts.carPosition ?? 5,
          currentLapNum: opts.lapNum ?? 4,
          pitStatus: opts.pitStatus ?? 0,
          driverStatus: opts.driverStatus ?? 4,
          currentLapInvalid: 0,
          resultStatus: 2,
        },
      ]
    ),
    nowMs
  );
  assert.equal(lRes.accepted, true);
  // Drain initial radio lock / session notifications
  drainAlerts(nowMs + 10);

  return { nowMs, frame, sessionTime };
}

describe('AUD-F1-06 — LapData Invalidation Radio Eligibility Across UDP 2023–2026', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  beforeEach(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('aud_f1_06_reset');
  });

  after(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('aud_f1_06_cleanup');
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('1. suppresses LapData invalidation radio in garage, in-lap, out-lap, pit entry, and pit area across UDP 2023–2026 using current-packet values while preserving real currentLapInvalid', () => {
    const nonCompetitiveContexts = [
      { label: 'garage', driverStatus: 0, pitStatus: 0 },
      { label: 'in_lap', driverStatus: 2, pitStatus: 0 },
      { label: 'out_lap', driverStatus: 3, pitStatus: 0 },
      { label: 'pit_entry_same_tick', driverStatus: 4, pitStatus: 1 },
      { label: 'pit_area_same_tick', driverStatus: 4, pitStatus: 2 },
    ];

    for (const format of ALL_FORMATS) {
      for (let i = 0; i < nonCompetitiveContexts.length; i++) {
        const ctx = nonCompetitiveContexts[i];
        resetF1SessionTelemetryState();
        resetRadioArbiterState();

        const uid = BigInt(format) * 1000000n + BigInt(100 + i);
        // Baseline starts on track (pitStatus=0, driverStatus=4) so pit_entry/pit_area ALSO prove current-packet pitStat is used instead of stale f1TelemetryState.pitStatus!
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_000_000_000 + i * 10_000,
          lapNum: 4,
          carPosition: 5,
          pitStatus: 0,
          driverStatus: 4,
        });

        const nextFrame = st.frame + 1;
        const nextTime = st.sessionTime + 0.2;
        const nextNow = st.nowMs + 200;

        const res = processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: nextTime,
              frameIdentifier: nextFrame,
              overallFrameIdentifier: nextFrame,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 5,
                currentLapNum: 4,
                pitStatus: ctx.pitStatus,
                driverStatus: ctx.driverStatus,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          nextNow
        );
        assert.equal(res.accepted, true);

        const alerts = drainAlerts(nextNow + 10);
        assert.equal(
          hasLapInvalidAlert(alerts),
          false,
          `UDP ${format} (${ctx.label}): MUST suppress lap_invalid radio alert`
        );
        // Real UDP field MUST remain intact in telemetry state and API snapshot
        assert.equal(
          f1TelemetryState.currentLapInvalid,
          1,
          `UDP ${format} (${ctx.label}): real state.currentLapInvalid must stay 1`
        );
        const apiSnap = buildF1TelemetryApiSnapshot(nextNow + 20, f1TelemetryState);
        assert.equal(
          apiSnap.currentLapInvalid,
          1,
          `UDP ${format} (${ctx.label}): API snapshot must expose real currentLapInvalid=1`
        );
      }
    }
  });

  it('2. suppresses LapData invalidation radio during Formation Lap and Red Flag suspension (RDFL, Packet 1 counter, and Packet 7 FIA=4) across UDP 2023–2026', () => {
    for (const format of ALL_FORMATS) {
      // 2a. Formation Lap (m_safetyCarStatus = 3)
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 201n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_010_000_000,
          safetyCarStatus: F1SafetyCarStatus.FORMATION_LAP,
          lapNum: 1,
          carPosition: 6,
          pitStatus: 0,
          driverStatus: 4,
        });

        const nextNow = st.nowMs + 200;
        const res = processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.2,
              frameIdentifier: st.frame + 1,
              overallFrameIdentifier: st.frame + 1,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 6,
                currentLapNum: 1,
                pitStatus: 0,
                driverStatus: 4,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          nextNow
        );
        assert.equal(res.accepted, true);
        const alerts = drainAlerts(nextNow + 10);
        assert.equal(
          hasLapInvalidAlert(alerts),
          false,
          `UDP ${format}: Formation Lap must suppress lap_invalid radio`
        );
        assert.equal(f1TelemetryState.currentLapInvalid, 1);
      }

      // 2b. Red Flag via Event RDFL
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 202n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_020_000_000,
          lapNum: 5,
          carPosition: 4,
        });

        const rdflNow = st.nowMs + 100;
        processF1UdpPacketBuffer(
          buildEventPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.1,
              frameIdentifier: st.frame + 1,
              overallFrameIdentifier: st.frame + 1,
              playerCarIndex: 0,
            },
            'RDFL'
          ),
          rdflNow
        );
        const rdflAlerts = drainAlerts(rdflNow + 10);
        assert.ok(
          rdflAlerts.some((a) => a.category === 'race_control'),
          `UDP ${format}: official RDFL alert must remain preserved`
        );

        const lapNow = rdflNow + 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.3,
              frameIdentifier: st.frame + 2,
              overallFrameIdentifier: st.frame + 2,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 4,
                currentLapNum: 5,
                pitStatus: 0,
                driverStatus: 4,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          lapNow
        );
        const alerts = drainAlerts(lapNow + 10);
        assert.equal(
          hasLapInvalidAlert(alerts),
          false,
          `UDP ${format}: RDFL suspension must suppress lap_invalid radio`
        );
        assert.equal(f1TelemetryState.currentLapInvalid, 1);
      }

      // 2c. Red Flag via Packet 7 CarStatus vehicleFiaFlags = 4
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 203n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_030_000_000,
          lapNum: 6,
          carPosition: 3,
        });

        const csNow = st.nowMs + 100;
        processF1UdpPacketBuffer(
          buildCarStatusPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.1,
              frameIdentifier: st.frame + 1,
              overallFrameIdentifier: st.frame + 1,
              playerCarIndex: 0,
            },
            { vehicleFiaFlags: 4 }
          ),
          csNow
        );
        drainAlerts(csNow + 10);

        const lapNow = csNow + 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.3,
              frameIdentifier: st.frame + 2,
              overallFrameIdentifier: st.frame + 2,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 3,
                currentLapNum: 6,
                pitStatus: 0,
                driverStatus: 4,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          lapNow
        );
        const alerts = drainAlerts(lapNow + 10);
        assert.equal(
          hasLapInvalidAlert(alerts),
          false,
          `UDP ${format}: Packet 7 FIA red flag (4) must suppress lap_invalid radio`
        );
        assert.equal(f1TelemetryState.currentLapInvalid, 1);
      }
    }
  });

  it('3. announces genuine on-track invalidations for Flying Lap (1) and On Track (4) across UDP 2023–2026 and preserves SC/VSC track invalidations', () => {
    for (const format of ALL_FORMATS) {
      for (const driverStatus of [1, 4]) {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + BigInt(300 + driverStatus);
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_040_000_000,
          lapNum: 4,
          carPosition: 5,
          driverStatus,
        });

        const nextNow = st.nowMs + 200;
        const res = processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.2,
              frameIdentifier: st.frame + 1,
              overallFrameIdentifier: st.frame + 1,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 5,
                currentLapNum: 4,
                pitStatus: 0,
                driverStatus,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          nextNow
        );
        assert.equal(res.accepted, true);
        const alerts = drainAlerts(nextNow + 10);
        assert.equal(
          countLapInvalidAlerts(alerts),
          1,
          `UDP ${format} driverStatus=${driverStatus}: must emit exactly 1 genuine lap_invalid alert`
        );
        assert.equal(
          alerts.find((a) => a.category === 'lap_invalid')?.text,
          'A nossa volta foi invalidada.'
        );
        assert.equal(f1TelemetryState.currentLapInvalid, 1);
      }

      // Verify Full SC (1) and VSC (2) on track still allow genuine lap invalidation announcements
      for (const scStatus of [F1SafetyCarStatus.FULL_SAFETY_CAR, F1SafetyCarStatus.VIRTUAL_SAFETY_CAR]) {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + BigInt(350 + scStatus);
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_045_000_000,
          safetyCarStatus: scStatus,
          lapNum: 7,
          carPosition: 4,
        });

        const nextNow = st.nowMs + 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            {
              sessionUID: uid,
              sessionTime: st.sessionTime + 0.2,
              frameIdentifier: st.frame + 1,
              overallFrameIdentifier: st.frame + 1,
              playerCarIndex: 0,
            },
            [
              {
                carIndex: 0,
                carPosition: 4,
                currentLapNum: 7,
                pitStatus: 0,
                driverStatus: 4,
                currentLapInvalid: 1,
                resultStatus: 2,
              },
            ]
          ),
          nextNow
        );
        const alerts = drainAlerts(nextNow + 10);
        assert.equal(
          countLapInvalidAlerts(alerts),
          1,
          `UDP ${format} safetyCarStatus=${scStatus}: on-track lap invalidation must remain active`
        );
      }
    }
  });

  it('4. pit-to-track and formation-to-green transitions: suppressed invalidation creates NO dedup entry blocking future genuine notification', () => {
    for (const format of ALL_FORMATS) {
      // 4a. Boxes/out-lap suppressed on Lap 4 -> returns to track on Lap 4 clean -> genuine invalidation on Lap 4 announces!
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 401n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_050_000_000,
          lapNum: 4,
          carPosition: 8,
        });

        // Tick 1: Pit area + lapInv=1 -> silently suppressed (NO dedup entry)
        let frame = st.frame + 1;
        let t = st.sessionTime + 0.2;
        let now = st.nowMs + 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 8, currentLapNum: 4, pitStatus: 2, driverStatus: 3, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(hasLapInvalidAlert(drainAlerts(now + 10)), false);
        assert.equal(f1TelemetryState.currentLapInvalid, 1);

        // Tick 2: Exits pits onto track still carrying stale lapInv=1 (1 -> 1) -> must NOT falsely fire on pit exit
        frame += 1;
        t += 0.2;
        now += 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 8, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(hasLapInvalidAlert(drainAlerts(now + 10)), false);

        // Tick 3: Valid state on track (lapInv=0)
        frame += 1;
        t += 0.2;
        now += 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 8, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 0, resultStatus: 2 }]
          ),
          now
        );
        drainAlerts(now + 10);

        // Tick 4: Genuine on-track invalidation on SAME Lap 4 (0 -> 1) -> MUST announce because Tick 1 created NO dedup entry!
        frame += 1;
        t += 0.2;
        now += 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 8, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        const genuineAlerts = drainAlerts(now + 10);
        assert.equal(
          countLapInvalidAlerts(genuineAlerts),
          1,
          `UDP ${format}: genuine on-track invalidation on Lap 4 after prior pit suppression must NOT be blocked`
        );
      }

      // 4b. Formation lap suppressed on Lap 1 -> Green flag on Lap 1 -> genuine invalidation on Lap 1 announces!
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 402n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_060_000_000,
          safetyCarStatus: F1SafetyCarStatus.FORMATION_LAP,
          lapNum: 1,
          carPosition: 4,
        });

        let frame = st.frame + 1;
        let t = st.sessionTime + 0.2;
        let now = st.nowMs + 200;
        // Suppressed during formation lap
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 4, currentLapNum: 1, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(hasLapInvalidAlert(drainAlerts(now + 10)), false);

        // Race starts (safetyCarStatus=0) and lap resets clean (lapInv=0)
        frame += 1;
        t += 0.5;
        now += 500;
        processF1UdpPacketBuffer(
          buildSessionPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            { safetyCarStatus: 0 }
          ),
          now
        );
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 4, currentLapNum: 1, pitStatus: 0, driverStatus: 4, currentLapInvalid: 0, resultStatus: 2 }]
          ),
          now
        );
        drainAlerts(now + 10);

        // Genuine invalidation on Lap 1 under green flag
        frame += 1;
        t += 0.2;
        now += 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 4, currentLapNum: 1, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(
          countLapInvalidAlerts(drainAlerts(now + 10)),
          1,
          `UDP ${format}: genuine Lap 1 invalidation after formation-lap suppression must announce`
        );
      }
    }
  });

  it('5. emits zero duplicate alerts across repeated or toggling invalidation frames within the same competitive lap', () => {
    for (const format of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      const uid = BigInt(format) * 1000000n + 501n;
      const st = seedActiveSessionAndBaselineLap(format, {
        sessionUID: uid,
        nowMs: 1_762_070_000_000,
        lapNum: 4,
        carPosition: 5,
      });

      const sequence = [1, 1, 0, 1, 1];
      let totalLapInvalidAlerts = 0;
      let frame = st.frame;
      let t = st.sessionTime;
      let now = st.nowMs;

      for (const inv of sequence) {
        frame += 1;
        t += 0.2;
        now += 200;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: inv, resultStatus: 2 }]
          ),
          now
        );
        totalLapInvalidAlerts += countLapInvalidAlerts(drainAlerts(now + 10));
      }

      assert.equal(
        totalLapInvalidAlerts,
        1,
        `UDP ${format}: repeated/toggling currentLapInvalid on same lap must emit exactly 1 alert`
      );
    }
  });

  it('6. preserves PENA deduplication before/after LapData and allows official PENA after context-suppressed LapData', () => {
    for (const format of ALL_FORMATS) {
      // 6a. PENA (penaltyType=10, current lap invalidated) BEFORE on-track LapData -> zero duplicates
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 601n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_080_000_000,
          lapNum: 4,
          carPosition: 5,
        });

        let frame = st.frame + 1;
        let t = st.sessionTime + 0.1;
        let now = st.nowMs + 100;
        processF1UdpPacketBuffer(
          buildEventPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            'PENA',
            { penaltyType: 10, infringementType: 7, vehicleIdx: 0, lapNum: 4 }
          ),
          now
        );
        const penaAlerts = drainAlerts(now + 10);
        assert.equal(countLapInvalidAlerts(penaAlerts), 1, `UDP ${format}: PENA before LapData must emit once`);

        frame += 1;
        t += 0.1;
        now += 100;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(
          hasLapInvalidAlert(drainAlerts(now + 10)),
          false,
          `UDP ${format}: subsequent on-track LapData must deduplicate against prior PENA`
        );
      }

      // 6b. On-track LapData BEFORE PENA (penaltyType=10) -> zero duplicates
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 602n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_090_000_000,
          lapNum: 4,
          carPosition: 5,
        });

        let frame = st.frame + 1;
        let t = st.sessionTime + 0.1;
        let now = st.nowMs + 100;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(countLapInvalidAlerts(drainAlerts(now + 10)), 1);

        frame += 1;
        t += 0.1;
        now += 100;
        processF1UdpPacketBuffer(
          buildEventPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            'PENA',
            { penaltyType: 10, infringementType: 7, vehicleIdx: 0, lapNum: 4 }
          ),
          now
        );
        assert.equal(
          hasLapInvalidAlert(drainAlerts(now + 10)),
          false,
          `UDP ${format}: subsequent PENA for same lap must deduplicate against prior on-track LapData`
        );
      }

      // 6c. Suppressed LapData in pit lane BEFORE official PENA (penaltyType=10) -> official PENA MUST still be announced!
      {
        resetF1SessionTelemetryState();
        resetRadioArbiterState();
        const uid = BigInt(format) * 1000000n + 603n;
        const st = seedActiveSessionAndBaselineLap(format, {
          sessionUID: uid,
          nowMs: 1_762_100_000_000,
          lapNum: 4,
          carPosition: 5,
        });

        let frame = st.frame + 1;
        let t = st.sessionTime + 0.1;
        let now = st.nowMs + 100;
        processF1UdpPacketBuffer(
          buildLapDataPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 1, driverStatus: 2, currentLapInvalid: 1, resultStatus: 2 }]
          ),
          now
        );
        assert.equal(hasLapInvalidAlert(drainAlerts(now + 10)), false);

        frame += 1;
        t += 0.1;
        now += 100;
        processF1UdpPacketBuffer(
          buildEventPacket(
            format,
            { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
            'PENA',
            { penaltyType: 10, infringementType: 7, vehicleIdx: 0, lapNum: 4 }
          ),
          now
        );
        const penaAlerts = drainAlerts(now + 10);
        assert.equal(
          countLapInvalidAlerts(penaAlerts),
          1,
          `UDP ${format}: official PENA must NOT be blocked by a prior context-suppressed LapData invalidation`
        );
      }
    }
  });

  it('7. handles Flashback rewind and new session reset cleanly across UDP 2023–2026', () => {
    for (const format of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      const uid1 = BigInt(format) * 1000000n + 701n;
      const st = seedActiveSessionAndBaselineLap(format, {
        sessionUID: uid1,
        nowMs: 1_762_110_000_000,
        lapNum: 4,
        carPosition: 5,
      });

      // Genuine invalidation at frame 102
      let frame = st.frame + 1; // 102
      let t = st.sessionTime + 0.2;
      let now = st.nowMs + 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid1, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
        ),
        now
      );
      assert.equal(countLapInvalidAlerts(drainAlerts(now + 10)), 1);

      // Flashback rewinds to targetFrame = 101 (before invalidation at 102)
      const flbkOverall = frame + 1; // 103
      now += 200;
      const flbkRes = processF1UdpPacketBuffer(
        buildEventPacket(
          format,
          { sessionUID: uid1, sessionTime: t + 0.1, frameIdentifier: 101, overallFrameIdentifier: flbkOverall, playerCarIndex: 0 },
          'FLBK',
          { flashbackFrameIdentifier: 101, flashbackSessionTime: st.sessionTime }
        ),
        now
      );
      assert.equal(flbkRes.accepted, true);
      assert.equal(flbkRes.flashbackDetected, true);
      assert.equal(f1TelemetryState.currentLapInvalid, 0);

      // First post-Flashback LapData tick restores clean baseline position silently (lapInv=0)
      now += 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid1, sessionTime: st.sessionTime + 0.1, frameIdentifier: 101, overallFrameIdentifier: flbkOverall + 1, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 0, resultStatus: 2 }]
        ),
        now
      );
      drainAlerts(now + 10);

      // New genuine invalidation on same Lap 4 after Flashback -> MUST announce again
      now += 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid1, sessionTime: st.sessionTime + 0.3, frameIdentifier: 102, overallFrameIdentifier: flbkOverall + 2, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
        ),
        now
      );
      assert.equal(
        countLapInvalidAlerts(drainAlerts(now + 10)),
        1,
        `UDP ${format}: genuine invalidation after Flashback rewind must announce again`
      );

      // Switch to a brand new sessionUID -> resets dedup & state cleanly
      const uid2 = BigInt(format) * 1000000n + 702n;
      const st2 = seedActiveSessionAndBaselineLap(format, {
        sessionUID: uid2,
        nowMs: now + 1000,
        lapNum: 4,
        carPosition: 5,
      });
      const nextNow = st2.nowMs + 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid2, sessionTime: st2.sessionTime + 0.2, frameIdentifier: st2.frame + 1, overallFrameIdentifier: st2.frame + 1, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
        ),
        nextNow
      );
      assert.equal(
        countLapInvalidAlerts(drainAlerts(nextNow + 10)),
        1,
        `UDP ${format}: new session must announce genuine invalidation on Lap 4 cleanly`
      );
    }
  });

  it('8. interoperates cleanly with carPosition === 0 transitions and recovery without P0 leaks or false invalidation alerts', () => {
    for (const format of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      const uid = BigInt(format) * 1000000n + 801n;
      const st = seedActiveSessionAndBaselineLap(format, {
        sessionUID: uid,
        nowMs: 1_762_120_000_000,
        lapNum: 4,
        carPosition: 22,
      });

      // Transition into box with carPosition === 0 and currentLapInvalid = 1
      let frame = st.frame + 1;
      let t = st.sessionTime + 0.2;
      let now = st.nowMs + 200;
      const zeroRes = processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 2, driverStatus: 0, currentLapInvalid: 1, resultStatus: 2 }]
        ),
        now
      );
      assert.equal(zeroRes.accepted, true);
      assert.equal(zeroRes.reason, 'none');
      assert.equal(f1TelemetryState.currentLapInvalid, 1);

      const zeroAlerts = drainAlerts(now + 10);
      assert.equal(hasLapInvalidAlert(zeroAlerts), false);
      assert.equal(
        zeroAlerts.some((a) => /\bP0\b/.test(a.text)),
        false,
        'Must never leak P0'
      );

      // Exit boxes & recover carPosition = 22 on Lap 5 (clean)
      frame += 1;
      t += 0.2;
      now += 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 22, currentLapNum: 5, pitStatus: 0, driverStatus: 4, currentLapInvalid: 0, resultStatus: 2 }]
        ),
        now
      );
      drainAlerts(now + 10);
      assert.equal(f1TelemetryState.position, 22);
      assert.equal(f1TelemetryState.currentLapInvalid, 0);

      // Genuine invalidation on Lap 5 on track -> announces normally!
      frame += 1;
      t += 0.2;
      now += 200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          format,
          { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 22, currentLapNum: 5, pitStatus: 0, driverStatus: 4, currentLapInvalid: 1, resultStatus: 2 }]
        ),
        now
      );
      assert.equal(countLapInvalidAlerts(drainAlerts(now + 10)), 1);
    }
  });

  it('9. preserves official alerts and other radio categories (pit box, time penalties, warnings, race control, and combat auth blocking)', () => {
    const format: SupportedF1Format = 2025;
    const uid = 202500901n;
    const st = seedActiveSessionAndBaselineLap(format, {
      sessionUID: uid,
      nowMs: 1_762_130_000_000,
      lapNum: 6,
      carPosition: 4,
    });

    // Enter pit lane with simultaneous +5s penalty AND currentLapInvalid=1 -> pit box + penalty preserved, lap_invalid suppressed!
    let frame = st.frame + 1;
    let t = st.sessionTime + 0.2;
    let now = st.nowMs + 200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(
        format,
        { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
        [{ carIndex: 0, carPosition: 4, currentLapNum: 6, pitStatus: 1, driverStatus: 2, currentLapInvalid: 1, penaltiesSec: 5, resultStatus: 2 }]
      ),
      now
    );
    const alerts = drainAlerts(now + 10);
    assert.equal(hasLapInvalidAlert(alerts), false, 'lap_invalid must be suppressed in pit lane');
    assert.ok(
      alerts.some((a) => a.category === 'penalty' && a.text.includes('5 segundos')),
      'Time penalty alert must remain preserved'
    );
    assert.ok(
      alerts.some((a) => a.text.toLowerCase().includes('box')),
      'Pit entry callout must remain preserved'
    );

    // Safety Car combat authorization remains strictly blocked
    frame += 1;
    t += 0.2;
    now += 200;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        format,
        { sessionUID: uid, sessionTime: t, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
        { safetyCarStatus: F1SafetyCarStatus.FULL_SAFETY_CAR }
      ),
      now
    );
    const combatAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, now + 10);
    assert.equal(combatAuth.effectiveCombatAuthorized, false);
    assert.equal(combatAuth.raceControlAuthorized, false);
  });

  it('10. maintains full telemetry, API snapshot, and Overlay coherence without confusing radio suppression with real lap validity', () => {
    const format: SupportedF1Format = 2026;
    const uid = 202601001n;
    const st = seedActiveSessionAndBaselineLap(format, {
      sessionUID: uid,
      nowMs: 1_762_140_000_000,
      lapNum: 3,
      carPosition: 10,
    });

    // Out-lap invalidation: radio suppressed, telemetry/API/Overlay coherent
    const nextNow = st.nowMs + 200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(
        format,
        { sessionUID: uid, sessionTime: st.sessionTime + 0.2, frameIdentifier: st.frame + 1, overallFrameIdentifier: st.frame + 1, playerCarIndex: 0 },
        [{ carIndex: 0, carPosition: 10, currentLapNum: 3, pitStatus: 0, driverStatus: 3, currentLapInvalid: 1, penaltiesSec: 3, resultStatus: 2 }]
      ),
      nextNow
    );

    const apiSnap = buildF1TelemetryApiSnapshot(nextNow + 20, f1TelemetryState);
    assert.equal(apiSnap.active, true);
    assert.equal(apiSnap.currentLap, 3);
    assert.equal(apiSnap.position, 10);
    assert.equal(apiSnap.currentLapInvalid, 1, 'HUD/API must still observe real currentLapInvalid=1');
    assert.equal(apiSnap.penaltiesSec, 3);

    const overlaySnap = buildReadOnlyF1OverlayTelemetrySnapshot(nextNow + 20);
    assert.equal(overlaySnap.type, 'telemetry');
    assert.equal(overlaySnap.active, true);
    assert.equal(overlaySnap.currentLap, 3);
    assert.equal(overlaySnap.position, 10);
    assert.equal(overlaySnap.penaltiesSec, 3);
    assert.equal(
      overlaySnap.lastRadioText.toLowerCase().includes('volta foi invalidada'),
      false,
      'Overlay lastRadioText must NEVER show suppressed lap invalidation copy'
    );
  });
});
