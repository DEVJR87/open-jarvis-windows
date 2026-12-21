/**
 * STARK F1 HF-F1-E (AUD-F1-04) — Strict Structural Validation for Car Telemetry (Packet 6),
 * Car Status (Packet 7), and Car Damage (Packet 10) UDP Packets.
 *
 * Offline deterministic regression suite verifying:
 * - Exact official packet sizes for Packet 6 (2023–2026), Packet 7 (2023–2026), and Packet 10 (2023, plus preserved 2025/2026)
 * - Rejection of truncations (-1, -40, -100 bytes), extra bytes (+1, +20 bytes), and incompatible 20-car / 22-car grids
 * - First (0) and last (21 / 23) valid car indices with distinct trap values in car 0
 * - Strict rejection of out-of-range playerCarIndex (22, 24, 255) without ever falling back to car 0
 * - Zero mutation of session identity, timestamps, frames, telemetry, radio alerts, reconnection or Flashback state upon rejection
 * - Clean acceptance of subsequent valid packets, session changes, Flashbacks, FIA flags (including Red Flag), and combat authorization
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
} from '../helpers/networkGuard.ts';

import {
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  f1TelemetryState,
  SUPPORTED_F1_UDP_FORMAT_SPECS,
  evaluateF1EffectiveCombatAuthorization,
  isF1CombatStrategyAuthorized,
} from '../../src/server/f1TelemetryEngine.ts';

import {
  buildSessionPacket,
  buildLapDataPacket,
  buildCarTelemetryPacket,
  buildCarStatusPacket,
  buildCarDamagePacket,
} from './fixtures/udpPacketBuilder.ts';

import {
  getIndependentUdpLayout,
  type SupportedF1Format,
} from './fixtures/officialUdpLayouts.ts';

const ALL_FORMATS: readonly SupportedF1Format[] = [2023, 2024, 2025, 2026];

function resizeBuffer(buf: Buffer, targetLength: number): Buffer {
  if (targetLength <= buf.length) {
    return Buffer.from(buf.subarray(0, targetLength));
  }
  const expanded = Buffer.alloc(targetLength, 0);
  buf.copy(expanded);
  return expanded;
}

interface TelemetryStateSnapshot {
  sessionUID: string;
  packetFormat: number;
  lockedPacketFormat: number;
  playerCarIndex: number;
  lastPacketAtMs: number;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  sessionTime: number;
  speedKmh: number;
  gear: number;
  engineTempC: number;
  vehicleFiaFlags: number | null;
  drsAllowed: boolean;
  tyresAgeLaps: number;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  redFlagActive: boolean;
  vehicleRedFlagObserved: boolean;
  raceStateInvalidatedByFlashback: boolean;
  redFlagCounterRecalibrationPending: boolean;
  p6OverallFrame: number | undefined;
  p7OverallFrame: number | undefined;
  p10OverallFrame: number | undefined;
  p6Frame: number | undefined;
  p7Frame: number | undefined;
  p10Frame: number | undefined;
  p6ReceivedAt: number | undefined;
  p7ReceivedAt: number | undefined;
  p10ReceivedAt: number | undefined;
  lastCarTelemetryPacketAtMs: number;
  lastCarStatusPacketAtMs: number;
  lastCarDamagePacketAtMs: number;
  pendingVoiceAlertsCount: number;
  pendingVoiceAlertsTexts: string[];
}

function captureStateSnapshot(): TelemetryStateSnapshot {
  return {
    sessionUID: f1TelemetryState.sessionUID,
    packetFormat: f1TelemetryState.packetFormat,
    lockedPacketFormat: f1TelemetryState.lockedPacketFormat,
    playerCarIndex: f1TelemetryState.playerCarIndex,
    lastPacketAtMs: f1TelemetryState.lastPacketAtMs,
    frameIdentifier: f1TelemetryState.frameIdentifier,
    overallFrameIdentifier: f1TelemetryState.overallFrameIdentifier,
    sessionTime: f1TelemetryState.sessionTime,
    speedKmh: f1TelemetryState.speedKmh,
    gear: f1TelemetryState.gear,
    engineTempC: f1TelemetryState.engineTempC,
    vehicleFiaFlags: f1TelemetryState.vehicleFiaFlags,
    drsAllowed: f1TelemetryState.drsAllowed,
    tyresAgeLaps: f1TelemetryState.tyresAgeLaps,
    frontLeftWingDamage: f1TelemetryState.frontLeftWingDamage,
    frontRightWingDamage: f1TelemetryState.frontRightWingDamage,
    redFlagActive: f1TelemetryState.redFlagActive,
    vehicleRedFlagObserved: f1TelemetryState.vehicleRedFlagObserved,
    raceStateInvalidatedByFlashback:
      f1TelemetryState.raceStateInvalidatedByFlashback,
    redFlagCounterRecalibrationPending:
      f1TelemetryState.redFlagCounterRecalibrationPending,
    p6OverallFrame: f1TelemetryState.lastOverallFrameByPacketId[6],
    p7OverallFrame: f1TelemetryState.lastOverallFrameByPacketId[7],
    p10OverallFrame: f1TelemetryState.lastOverallFrameByPacketId[10],
    p6Frame: f1TelemetryState.lastFrameByPacketId[6],
    p7Frame: f1TelemetryState.lastFrameByPacketId[7],
    p10Frame: f1TelemetryState.lastFrameByPacketId[10],
    p6ReceivedAt: f1TelemetryState.packetReceivedAtMs[6],
    p7ReceivedAt: f1TelemetryState.packetReceivedAtMs[7],
    p10ReceivedAt: f1TelemetryState.packetReceivedAtMs[10],
    lastCarTelemetryPacketAtMs: f1TelemetryState.lastCarTelemetryPacketAtMs,
    lastCarStatusPacketAtMs: f1TelemetryState.lastCarStatusPacketAtMs,
    lastCarDamagePacketAtMs: f1TelemetryState.lastCarDamagePacketAtMs,
    pendingVoiceAlertsCount: f1TelemetryState.pendingVoiceAlerts.length,
    pendingVoiceAlertsTexts: f1TelemetryState.pendingVoiceAlerts.map(
      (a) => a.text
    ),
  };
}

function seedBaselineSession(
  format: SupportedF1Format,
  sessionUID: bigint,
  playerCarIndex: number,
  baseTimeMs: number
): number {
  resetF1SessionTelemetryState();
  let t = baseTimeMs;

  const sRes = processF1UdpPacketBuffer(
    buildSessionPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 10,
        overallFrameIdentifier: 10,
        playerCarIndex,
      },
      { safetyCarStatus: 0, totalLaps: 20, numRedFlagPeriods: 0 }
    ),
    t
  );
  assert.equal(sRes.accepted, true);

  t += 50;
  const lRes = processF1UdpPacketBuffer(
    buildLapDataPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 11,
        overallFrameIdentifier: 11,
        playerCarIndex,
      },
      [
        {
          carIndex: playerCarIndex,
          carPosition: 5,
          currentLapNum: 3,
          pitStatus: 0,
          driverStatus: 4,
          resultStatus: 2,
        },
      ]
    ),
    t
  );
  assert.equal(lRes.accepted, true);

  t += 50;
  const p6Res = processF1UdpPacketBuffer(
    buildCarTelemetryPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 12,
        overallFrameIdentifier: 12,
        playerCarIndex,
      },
      { speedKmh: 264, gear: 6, engineTempC: 99 }
    ),
    t
  );
  assert.equal(p6Res.accepted, true);

  t += 50;
  const p7Res = processF1UdpPacketBuffer(
    buildCarStatusPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 13,
        overallFrameIdentifier: 13,
        playerCarIndex,
      },
      {
        vehicleFiaFlags: 1,
        drsAllowed: 1,
        visualTyreCompound: 17,
        tyresAgeLaps: 4,
        ersStoreEnergy: 2_500_000,
      }
    ),
    t
  );
  assert.equal(p7Res.accepted, true);

  t += 50;
  const p10Res = processF1UdpPacketBuffer(
    buildCarDamagePacket(
      format,
      {
        sessionUID,
        frameIdentifier: 14,
        overallFrameIdentifier: 14,
        playerCarIndex,
      },
      { tyresWear: [12, 13, 14, 15], flWing: 7, frWing: 5 }
    ),
    t
  );
  assert.equal(p10Res.accepted, true);

  return t;
}

describe('STARK F1 HF-F1-E (AUD-F1-04) — Strict Structural Validation for Packet 6, 7 & 10', () => {
  before(() => {
    installStrictNetworkGuard();
  });

  after(() => {
    resetF1SessionTelemetryState();
    restoreNetworkGuard();
  });

  it('1. accepts official complete Packet 6 (CarTelemetry) across 2023–2026 for first (0) and last (21/23) car indices without reading car 0 data', () => {
    let nowMs = 1_780_000_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const spec = SUPPORTED_F1_UDP_FORMAT_SPECS[fmt];
      assert.equal(
        spec.carTelemetryPacket.officialPacketSize,
        layout.carTelemetry.packetSize,
        `Format ${fmt} Packet 6 official size mismatch`
      );

      const indices = [0, 7, layout.maxCars - 1];
      for (const idx of indices) {
        const uid = BigInt(5100000 + fmt * 100 + idx);
        nowMs = seedBaselineSession(fmt, uid, idx, nowMs + 1000);

        const expectedSpeed = 300 + idx;
        const expectedGear = idx === 0 ? 7 : 8;
        const expectedEngTemp = 101 + (idx % 10);

        const pkt = buildCarTelemetryPacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 30,
            overallFrameIdentifier: 30,
            playerCarIndex: idx,
          },
          {
            speedKmh: expectedSpeed,
            gear: expectedGear,
            engineTempC: expectedEngTemp,
          }
        );

        // Inject distinct trap values in car 0 whenever playerCarIndex > 0
        if (idx > 0) {
          pkt.writeUInt16LE(111, layout.headerSize + 0);
          pkt.writeInt8(2, layout.headerSize + 15);
          if (layout.carTelemetry.engineTempType === 'uint8') {
            pkt.writeUInt8(71, layout.headerSize + layout.carTelemetry.engineTempOffset);
          } else {
            pkt.writeUInt16LE(71, layout.headerSize + layout.carTelemetry.engineTempOffset);
          }
        }

        assert.equal(pkt.length, layout.carTelemetry.packetSize);
        const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
        assert.equal(res.accepted, true, `P6 ${fmt} idx=${idx} must be accepted`);
        assert.equal(res.reason, 'none');
        assert.equal(f1TelemetryState.playerCarIndex, idx);
        assert.equal(f1TelemetryState.speedKmh, expectedSpeed);
        assert.equal(f1TelemetryState.gear, expectedGear);
        assert.equal(f1TelemetryState.engineTempC, expectedEngTemp);
      }
    }
  });

  it('2. accepts official complete Packet 7 (CarStatus) across 2023–2026 for first (0) and last (21/23) car indices without reading car 0 data', () => {
    let nowMs = 1_780_010_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const spec = SUPPORTED_F1_UDP_FORMAT_SPECS[fmt];
      assert.equal(
        spec.carStatusPacket.officialPacketSize,
        layout.carStatus.packetSize,
        `Format ${fmt} Packet 7 official size mismatch`
      );

      const indices = [0, 11, layout.maxCars - 1];
      for (const idx of indices) {
        const uid = BigInt(5200000 + fmt * 100 + idx);
        nowMs = seedBaselineSession(fmt, uid, idx, nowMs + 1000);

        const pkt = buildCarStatusPacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 31,
            overallFrameIdentifier: 31,
            playerCarIndex: idx,
          },
          {
            vehicleFiaFlags: 1,
            drsAllowed: 0,
            visualTyreCompound: 18,
            tyresAgeLaps: 12,
          }
        );

        // Inject distinct trap values (including Red Flag = 4) in car 0 whenever playerCarIndex > 0
        if (idx > 0) {
          pkt.writeUInt8(1, layout.headerSize + layout.carStatus.drsAllowedOffset);
          pkt.writeUInt8(16, layout.headerSize + 26);
          pkt.writeUInt8(99, layout.headerSize + 27);
          pkt.writeInt8(4, layout.headerSize + 28);
        }

        assert.equal(pkt.length, layout.carStatus.packetSize);
        const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
        assert.equal(res.accepted, true, `P7 ${fmt} idx=${idx} must be accepted`);
        assert.equal(res.reason, 'none');
        assert.equal(f1TelemetryState.playerCarIndex, idx);
        assert.equal(f1TelemetryState.vehicleFiaFlags, 1);
        assert.equal(f1TelemetryState.vehicleRedFlagObserved, false);
        assert.equal(f1TelemetryState.drsAllowed, false);
        assert.equal(f1TelemetryState.tyresAgeLaps, 12);
      }
    }
  });

  it('3. accepts official complete Packet 10 (CarDamage) for UDP 2023 (953B) and preserved strict 2025/2026 for first and last car indices with distinct car 0 trap data', () => {
    let nowMs = 1_780_020_000_000;

    for (const fmt of [2023, 2025, 2026] as const) {
      const layout = getIndependentUdpLayout(fmt);
      const indices = [0, 9, layout.maxCars - 1];

      for (const idx of indices) {
        const uid = BigInt(5300000 + fmt * 100 + idx);
        nowMs = seedBaselineSession(fmt, uid, idx, nowMs + 1000);

        const pkt = buildCarDamagePacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 32,
            overallFrameIdentifier: 32,
            playerCarIndex: idx,
          },
          {
            tyresWear: [21, 22, 23, 24],
            flWing: 19,
            frWing: 14,
            rearWing: 6,
            floor: 8,
          }
        );

        // Inject distinct trap damage values in car 0 whenever playerCarIndex > 0
        if (idx > 0) {
          pkt.writeFloatLE(91, layout.headerSize + 0);
          pkt.writeUInt8(88, layout.headerSize + layout.carDamage.frontLeftWingOffset);
          pkt.writeUInt8(77, layout.headerSize + layout.carDamage.frontLeftWingOffset + 1);
        }

        assert.equal(pkt.length, layout.carDamage.packetSize);
        const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
        assert.equal(res.accepted, true, `P10 ${fmt} idx=${idx} must be accepted`);
        assert.equal(res.reason, 'none');
        assert.equal(f1TelemetryState.frontLeftWingDamage, 19);
        assert.equal(f1TelemetryState.frontRightWingDamage, 14);
      }
    }
  });

  it('4. rejects malformed Packet 6 across 2023–2026 (-1, -40, -100, +1, +20 bytes, 20-car/22-car reduced grids) BEFORE mutating any state, then accepts valid Packet 6', () => {
    let nowMs = 1_780_030_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const exactSize = layout.carTelemetry.packetSize;
      const stride = layout.carTelemetry.stride;
      const trail = layout.carTelemetry.trailingBytes;

      const malformedCases: Array<{
        label: string;
        length: number;
        playerCarIndex: number;
        expectedReason: 'payload_truncated' | 'layout_unverified';
      }> = [
        { label: 'trunc_-1B', length: exactSize - 1, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-40B', length: exactSize - 40, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-100B', length: exactSize - 100, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'extra_+1B', length: exactSize + 1, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        { label: 'extra_+20B', length: exactSize + 20, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        {
          label: 'grid_20cars_lastPlayerIdx',
          length: layout.headerSize + 20 * stride + trail,
          playerCarIndex: layout.maxCars - 1,
          expectedReason: 'payload_truncated',
        },
        {
          label: 'no_trailing_bytes',
          length: layout.headerSize + layout.maxCars * stride,
          playerCarIndex: 3,
          expectedReason: 'payload_truncated',
        },
      ];

      if (fmt === 2026) {
        malformedCases.push({
          label: 'grid_22cars_on_2026',
          length: layout.headerSize + 22 * stride + trail,
          playerCarIndex: 23,
          expectedReason: 'payload_truncated',
        });
      }

      for (const mc of malformedCases) {
        const uid = BigInt(5400000 + fmt * 100);
        nowMs = seedBaselineSession(fmt, uid, 3, nowMs + 1000);
        const before = captureStateSnapshot();

        const rawValid = buildCarTelemetryPacket(
          fmt,
          {
            sessionUID: uid + 777n, // Distinct UID to prove no session reset occurs!
            frameIdentifier: 50,
            overallFrameIdentifier: 50,
            playerCarIndex: mc.playerCarIndex,
          },
          { speedKmh: 333, gear: 8, engineTempC: 118 }
        );
        rawValid.writeUInt16LE(144, layout.headerSize + 0); // Car 0 trap speed

        const badBuf = resizeBuffer(rawValid, mc.length);
        const badRes = processF1UdpPacketBuffer(badBuf, (nowMs += 100));

        assert.equal(badRes.accepted, false, `P6 ${fmt} ${mc.label} must be rejected`);
        assert.equal(badRes.reason, mc.expectedReason, `P6 ${fmt} ${mc.label} reason`);
        assert.equal(badRes.sessionResetTriggered, false);
        assert.equal(badRes.playerCarChanged, false);
        assert.equal(badRes.formatChanged, false);
        assert.equal(badRes.flashbackDetected, false);
        assert.deepEqual(
          captureStateSnapshot(),
          before,
          `P6 ${fmt} ${mc.label} must not mutate any telemetry/session/frame/timestamp state`
        );

        // Immediately following valid Packet 6 on frame 50 (not burned by rejected packet!) MUST be accepted
        const recoveryPkt = buildCarTelemetryPacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 50,
            overallFrameIdentifier: 50,
            playerCarIndex: 3,
          },
          { speedKmh: 318, gear: 8, engineTempC: 103 }
        );
        const recoveryRes = processF1UdpPacketBuffer(recoveryPkt, (nowMs += 50));
        assert.equal(recoveryRes.accepted, true, `P6 ${fmt} recovery after ${mc.label}`);
        assert.equal(f1TelemetryState.speedKmh, 318);
        assert.equal(f1TelemetryState.lastOverallFrameByPacketId[6], 50);
      }
    }
  });

  it('5. rejects malformed Packet 7 across 2023–2026 (-1, -40, -100, +1, +20 bytes, 20-car/22-car reduced grids) BEFORE mutating any state or triggering false Red Flag', () => {
    let nowMs = 1_780_040_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const exactSize = layout.carStatus.packetSize;
      const stride = layout.carStatus.stride;

      const malformedCases: Array<{
        label: string;
        length: number;
        playerCarIndex: number;
        expectedReason: 'payload_truncated' | 'layout_unverified';
      }> = [
        { label: 'trunc_-1B', length: exactSize - 1, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-40B', length: exactSize - 40, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-100B', length: exactSize - 100, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'extra_+1B', length: exactSize + 1, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        { label: 'extra_+20B', length: exactSize + 20, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        {
          label: 'grid_20cars_lastPlayerIdx',
          length: layout.headerSize + 20 * stride,
          playerCarIndex: layout.maxCars - 1,
          expectedReason: 'payload_truncated',
        },
      ];

      if (fmt === 2026) {
        malformedCases.push({
          label: 'grid_22cars_on_2026',
          length: layout.headerSize + 22 * stride,
          playerCarIndex: 23,
          expectedReason: 'payload_truncated',
        });
      }

      for (const mc of malformedCases) {
        const uid = BigInt(5500000 + fmt * 100);
        nowMs = seedBaselineSession(fmt, uid, 3, nowMs + 1000);
        const before = captureStateSnapshot();

        const rawValid = buildCarStatusPacket(
          fmt,
          {
            sessionUID: uid + 888n,
            frameIdentifier: 60,
            overallFrameIdentifier: 60,
            playerCarIndex: mc.playerCarIndex,
          },
          { vehicleFiaFlags: 4, drsAllowed: 0 }
        );
        // Car 0 trap Red Flag (4)
        rawValid.writeInt8(4, layout.headerSize + 28);

        const badBuf = resizeBuffer(rawValid, mc.length);
        const badRes = processF1UdpPacketBuffer(badBuf, (nowMs += 100));

        assert.equal(badRes.accepted, false, `P7 ${fmt} ${mc.label} must be rejected`);
        assert.equal(badRes.reason, mc.expectedReason, `P7 ${fmt} ${mc.label} reason`);
        assert.equal(badRes.sessionResetTriggered, false);
        assert.equal(badRes.playerCarChanged, false);
        assert.equal(badRes.formatChanged, false);
        assert.equal(badRes.flashbackDetected, false);
        assert.deepEqual(
          captureStateSnapshot(),
          before,
          `P7 ${fmt} ${mc.label} must not mutate any state or enqueue false Red Flag alert`
        );

        // Immediately following valid Packet 7 on frame 60 MUST be accepted
        const recoveryPkt = buildCarStatusPacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 60,
            overallFrameIdentifier: 60,
            playerCarIndex: 3,
          },
          { vehicleFiaFlags: 3, drsAllowed: 0, tyresAgeLaps: 9 }
        );
        const recoveryRes = processF1UdpPacketBuffer(recoveryPkt, (nowMs += 50));
        assert.equal(recoveryRes.accepted, true, `P7 ${fmt} recovery after ${mc.label}`);
        assert.equal(f1TelemetryState.vehicleFiaFlags, 3);
        assert.equal(f1TelemetryState.tyresAgeLaps, 9);
      }
    }
  });

  it('6. rejects malformed Packet 10 for UDP 2023 (and preserved strict 2025/2026) BEFORE mutating any state, then accepts valid Packet 10', () => {
    let nowMs = 1_780_050_000_000;

    for (const fmt of [2023, 2025, 2026] as const) {
      const layout = getIndependentUdpLayout(fmt);
      const exactSize = layout.carDamage.packetSize;
      const stride = layout.carDamage.stride;

      const malformedCases: Array<{
        label: string;
        length: number;
        playerCarIndex: number;
        expectedReason: 'payload_truncated' | 'layout_unverified';
      }> = [
        { label: 'trunc_-1B', length: exactSize - 1, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-40B', length: exactSize - 40, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'trunc_-100B', length: exactSize - 100, playerCarIndex: 3, expectedReason: 'payload_truncated' },
        { label: 'extra_+1B', length: exactSize + 1, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        { label: 'extra_+20B', length: exactSize + 20, playerCarIndex: 3, expectedReason: 'layout_unverified' },
        {
          label: 'grid_20cars_lastPlayerIdx',
          length: layout.headerSize + 20 * stride,
          playerCarIndex: layout.maxCars - 1,
          expectedReason: 'payload_truncated',
        },
      ];

      for (const mc of malformedCases) {
        const uid = BigInt(5600000 + fmt * 100);
        nowMs = seedBaselineSession(fmt, uid, 3, nowMs + 1000);
        const before = captureStateSnapshot();

        const rawValid = buildCarDamagePacket(
          fmt,
          {
            sessionUID: uid + 999n,
            frameIdentifier: 70,
            overallFrameIdentifier: 70,
            playerCarIndex: mc.playerCarIndex,
          },
          { tyresWear: [35, 36, 37, 38], flWing: 55, frWing: 44 }
        );
        // Car 0 trap wing damage
        rawValid.writeUInt8(92, layout.headerSize + layout.carDamage.frontLeftWingOffset);

        const badBuf = resizeBuffer(rawValid, mc.length);
        const badRes = processF1UdpPacketBuffer(badBuf, (nowMs += 100));

        assert.equal(badRes.accepted, false, `P10 ${fmt} ${mc.label} must be rejected`);
        assert.equal(badRes.reason, mc.expectedReason, `P10 ${fmt} ${mc.label} reason`);
        assert.equal(badRes.sessionResetTriggered, false);
        assert.equal(badRes.playerCarChanged, false);
        assert.equal(badRes.formatChanged, false);
        assert.equal(badRes.flashbackDetected, false);
        assert.deepEqual(
          captureStateSnapshot(),
          before,
          `P10 ${fmt} ${mc.label} must not mutate any state`
        );

        const recoveryPkt = buildCarDamagePacket(
          fmt,
          {
            sessionUID: uid,
            frameIdentifier: 70,
            overallFrameIdentifier: 70,
            playerCarIndex: 3,
          },
          { tyresWear: [25, 26, 27, 28], flWing: 22, frWing: 18 }
        );
        const recoveryRes = processF1UdpPacketBuffer(recoveryPkt, (nowMs += 50));
        assert.equal(recoveryRes.accepted, true, `P10 ${fmt} recovery after ${mc.label}`);
        assert.equal(f1TelemetryState.frontLeftWingDamage, 22);
        assert.equal(f1TelemetryState.frontRightWingDamage, 18);
      }
    }
  });

  it('7. rejects out-of-range playerCarIndex (22, 23, 24, 255) on Packet 6, 7 & 10 (2023) without ever falling back to car 0', () => {
    let nowMs = 1_780_060_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const invalidIndices =
        layout.maxCars === 24 ? [24, 25, 255] : [22, 23, 255];

      for (const badIdx of invalidIndices) {
        const uid = BigInt(5700000 + fmt * 100 + badIdx);
        nowMs = seedBaselineSession(fmt, uid, 4, nowMs + 1000);
        const before = captureStateSnapshot();

        // Build valid-length buffers with trap values in car 0, then overwrite playerCarIndex header byte (offset 27)
        const p6 = buildCarTelemetryPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 80, overallFrameIdentifier: 80, playerCarIndex: 0 },
          { speedKmh: 199, gear: 3, engineTempC: 121 }
        );
        p6.writeUInt8(badIdx, 27);
        const r6 = processF1UdpPacketBuffer(p6, (nowMs += 50));
        assert.equal(r6.accepted, false);
        assert.equal(r6.reason, 'invalid_header');
        assert.deepEqual(captureStateSnapshot(), before);

        const p7 = buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 81, overallFrameIdentifier: 81, playerCarIndex: 0 },
          { vehicleFiaFlags: 4, drsAllowed: 0, tyresAgeLaps: 55 }
        );
        p7.writeUInt8(badIdx, 27);
        const r7 = processF1UdpPacketBuffer(p7, (nowMs += 50));
        assert.equal(r7.accepted, false);
        assert.equal(r7.reason, 'invalid_header');
        assert.deepEqual(captureStateSnapshot(), before);

        if (fmt === 2023 || fmt === 2025 || fmt === 2026) {
          const p10 = buildCarDamagePacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 82, overallFrameIdentifier: 82, playerCarIndex: 0 },
            { flWing: 91, frWing: 89, tyresWear: [75, 76, 77, 78] }
          );
          p10.writeUInt8(badIdx, 27);
          const r10 = processF1UdpPacketBuffer(p10, (nowMs += 50));
          assert.equal(r10.accepted, false);
          assert.equal(r10.reason, 'invalid_header');
          assert.deepEqual(captureStateSnapshot(), before);
        }
      }
    }
  });

  it('8. malformed Packet 6/7/10 cannot trigger false session change, format change, or Flashback; legitimate session change and Flashback continue working cleanly', () => {
    let nowMs = 1_780_070_000_000;
    const uid1 = 5800001n;
    const uid2 = 5800002n;

    nowMs = seedBaselineSession(2023, uid1, 5, nowMs);
    // Advance frames so Flashback is detectable (frame=100, overall=100)
    const advanceRes = processF1UdpPacketBuffer(
      buildCarTelemetryPacket(
        2023,
        { sessionUID: uid1, frameIdentifier: 100, overallFrameIdentifier: 100, playerCarIndex: 5 },
        { speedKmh: 290, gear: 7 }
      ),
      (nowMs += 100)
    );
    assert.equal(advanceRes.accepted, true);
    const beforeMalformed = captureStateSnapshot();

    // 1. Malformed Packet 6 carrying a DIFFERENT sessionUID + rewound frameIdentifier (Flashback spoof) + extra byte
    const spoofSessionChange = resizeBuffer(
      buildCarTelemetryPacket(
        2023,
        { sessionUID: uid2, frameIdentifier: 20, overallFrameIdentifier: 101, playerCarIndex: 5 },
        { speedKmh: 150 }
      ),
      1353
    );
    const r1 = processF1UdpPacketBuffer(spoofSessionChange, (nowMs += 100));
    assert.equal(r1.accepted, false);
    assert.equal(r1.reason, 'layout_unverified');
    assert.equal(r1.sessionResetTriggered, false);
    assert.equal(r1.flashbackDetected, false);
    assert.deepEqual(captureStateSnapshot(), beforeMalformed);

    // 2. Malformed Packet 7 carrying a DIFFERENT packetFormat (2025) + truncated (-1B)
    const spoofFormatChange = resizeBuffer(
      buildCarStatusPacket(
        2025,
        { sessionUID: uid1, frameIdentifier: 102, overallFrameIdentifier: 102, playerCarIndex: 5 },
        { vehicleFiaFlags: 4 }
      ),
      1238
    );
    const r2 = processF1UdpPacketBuffer(spoofFormatChange, (nowMs += 100));
    assert.equal(r2.accepted, false);
    assert.equal(r2.reason, 'payload_truncated');
    assert.equal(r2.formatChanged, false);
    assert.deepEqual(captureStateSnapshot(), beforeMalformed);

    // 3. Legitimate Flashback on valid Packet 6 (overallFrame advances 100 -> 105, frame rewinds 100 -> 60)
    const validFlashback = processF1UdpPacketBuffer(
      buildCarTelemetryPacket(
        2023,
        { sessionUID: uid1, frameIdentifier: 60, overallFrameIdentifier: 105, playerCarIndex: 5 },
        { speedKmh: 242, gear: 5 }
      ),
      (nowMs += 100)
    );
    assert.equal(validFlashback.accepted, true);
    assert.equal(validFlashback.flashbackDetected, true);
    assert.equal(f1TelemetryState.speedKmh, 242);

    // 4. Legitimate session change on valid Packet 10 (2023, exact 953B) with uid2
    const validSessionChange = processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2023,
        { sessionUID: uid2, frameIdentifier: 1, overallFrameIdentifier: 1, playerCarIndex: 2 },
        { flWing: 15, tyresWear: [5, 5, 5, 5] }
      ),
      (nowMs += 100)
    );
    assert.equal(validSessionChange.accepted, true);
    assert.equal(validSessionChange.sessionResetTriggered, true);
    assert.equal(f1TelemetryState.sessionUID, uid2.toString());
    assert.equal(f1TelemetryState.frontLeftWingDamage, 15);
  });

  it('9. preserves FIA flag detection (including Packet 7 Red Flag & Yellow Flag) and combat authorization across 2023–2026 while blocking spoofed malformed Packet 7', () => {
    let nowMs = 1_780_080_000_000;

    for (const fmt of ALL_FORMATS) {
      const layout = getIndependentUdpLayout(fmt);
      const uid = BigInt(5900000 + fmt);
      const playerIdx = layout.maxCars - 1;
      nowMs = seedBaselineSession(fmt, uid, playerIdx, nowMs + 1000);

      // Baseline must be GREEN with race control combat authorized across all 2023–2026
      // (and full mechanical+raceControl effectiveCombatAuthorized on full 46B CarDamage formats 2025/2026)
      assert.equal(isF1CombatStrategyAuthorized(f1TelemetryState, nowMs), true);
      const authGreen = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs);
      assert.equal(authGreen.raceControlState, 'GREEN');
      assert.equal(authGreen.raceControlAuthorized, true);
      if (fmt === 2025 || fmt === 2026) {
        assert.equal(authGreen.effectiveCombatAuthorized, true);
      }

      // Malformed Packet 7 (truncated -1B) with Red Flag=4 MUST NOT revoke combat authorization or raise Red Flag
      const badRed = resizeBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 40, overallFrameIdentifier: 40, playerCarIndex: playerIdx },
          { vehicleFiaFlags: 4 }
        ),
        layout.carStatus.packetSize - 1
      );
      const badRedRes = processF1UdpPacketBuffer(badRed, (nowMs += 50));
      assert.equal(badRedRes.accepted, false);
      assert.equal(f1TelemetryState.vehicleRedFlagObserved, false);
      assert.equal(isF1CombatStrategyAuthorized(f1TelemetryState, nowMs), true);
      const authAfterBadRed = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs);
      assert.equal(authAfterBadRed.raceControlState, 'GREEN');
      assert.equal(authAfterBadRed.raceControlAuthorized, true);
      if (fmt === 2025 || fmt === 2026) {
        assert.equal(authAfterBadRed.effectiveCombatAuthorized, true);
      }

      // Valid Packet 7 with Yellow Flag=3 MUST immediately revoke combat authorization
      const validYellow = buildCarStatusPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 41, overallFrameIdentifier: 41, playerCarIndex: playerIdx },
        { vehicleFiaFlags: 3 }
      );
      const yRes = processF1UdpPacketBuffer(validYellow, (nowMs += 50));
      assert.equal(yRes.accepted, true);
      assert.equal(f1TelemetryState.vehicleFiaFlags, 3);
      assert.equal(isF1CombatStrategyAuthorized(f1TelemetryState, nowMs), false);
      const authYellow = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs);
      assert.equal(authYellow.raceControlAuthorized, false);
      assert.equal(authYellow.effectiveCombatAuthorized, false);

      // Valid Packet 7 with Red Flag=4 MUST trigger vehicleRedFlagObserved, radio alert, and revoke combat
      const validRed = buildCarStatusPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 42, overallFrameIdentifier: 42, playerCarIndex: playerIdx },
        { vehicleFiaFlags: 4 }
      );
      const rRes = processF1UdpPacketBuffer(validRed, (nowMs += 50));
      assert.equal(rRes.accepted, true);
      assert.equal(f1TelemetryState.vehicleFiaFlags, 4);
      assert.equal(f1TelemetryState.vehicleRedFlagObserved, true);
      assert.equal(isF1CombatStrategyAuthorized(f1TelemetryState, nowMs), false);
      const authRed = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs);
      assert.equal(authRed.raceControlState, 'RED_FLAG');
      assert.equal(authRed.raceControlAuthorized, false);
      assert.equal(authRed.effectiveCombatAuthorized, false);
      assert.ok(
        f1TelemetryState.pendingVoiceAlerts.some((a) => /bandeira vermelha/i.test(a.text)),
        `Format ${fmt} valid Packet 7 vehicleFiaFlags=4 must enqueue red flag alert`
      );
    }
  });

  it('10. accepts valid Packet 6, 7 & 10 immediately after a burst of mixed malformed packets without frame loss or state corruption', () => {
    let nowMs = 1_780_090_000_000;

    for (const fmt of [2023, 2025, 2026] as const) {
      const layout = getIndependentUdpLayout(fmt);
      const uid = BigInt(6000000 + fmt);
      const playerIdx = layout.maxCars - 1;
      nowMs = seedBaselineSession(fmt, uid, playerIdx, nowMs + 1000);
      const baselineSnapshot = captureStateSnapshot();

      // Burst of malformed Packet 6, 7, and 10 with advancing frame numbers 50..55
      const burst: Buffer[] = [
        resizeBuffer(
          buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: playerIdx }, { speedKmh: 101 }),
          layout.carTelemetry.packetSize - 1
        ),
        resizeBuffer(
          buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51, playerCarIndex: playerIdx }, { speedKmh: 102 }),
          layout.carTelemetry.packetSize + 4
        ),
        resizeBuffer(
          buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 52, overallFrameIdentifier: 52, playerCarIndex: playerIdx }, { vehicleFiaFlags: 4 }),
          layout.carStatus.packetSize - 40
        ),
        resizeBuffer(
          buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 53, overallFrameIdentifier: 53, playerCarIndex: playerIdx }, { vehicleFiaFlags: 4 }),
          layout.carStatus.packetSize + 1
        ),
        resizeBuffer(
          buildCarDamagePacket(fmt, { sessionUID: uid, frameIdentifier: 54, overallFrameIdentifier: 54, playerCarIndex: playerIdx }, { flWing: 99 }),
          layout.carDamage.packetSize - 1
        ),
        resizeBuffer(
          buildCarDamagePacket(fmt, { sessionUID: uid, frameIdentifier: 55, overallFrameIdentifier: 55, playerCarIndex: playerIdx }, { flWing: 99 }),
          layout.carDamage.packetSize + 8
        ),
      ];

      for (const pkt of burst) {
        const res = processF1UdpPacketBuffer(pkt, (nowMs += 20));
        assert.equal(res.accepted, false);
      }

      // State must be 100% unchanged after entire burst
      assert.deepEqual(captureStateSnapshot(), baselineSnapshot);

      // Valid packets reusing frames 50, 52, 54 MUST all be accepted cleanly (frames were never consumed by rejections)
      const ok6 = processF1UdpPacketBuffer(
        buildCarTelemetryPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: playerIdx },
          { speedKmh: 325, gear: 8, engineTempC: 106 }
        ),
        (nowMs += 50)
      );
      assert.equal(ok6.accepted, true);
      assert.equal(f1TelemetryState.speedKmh, 325);

      const ok7 = processF1UdpPacketBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 52, overallFrameIdentifier: 52, playerCarIndex: playerIdx },
          { vehicleFiaFlags: 1, drsAllowed: 1, tyresAgeLaps: 7 }
        ),
        (nowMs += 50)
      );
      assert.equal(ok7.accepted, true);
      assert.equal(f1TelemetryState.tyresAgeLaps, 7);

      const ok10 = processF1UdpPacketBuffer(
        buildCarDamagePacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 54, overallFrameIdentifier: 54, playerCarIndex: playerIdx },
          { tyresWear: [30, 31, 32, 33], flWing: 16, frWing: 12 }
        ),
        (nowMs += 50)
      );
      assert.equal(ok10.accepted, true);
      assert.equal(f1TelemetryState.frontLeftWingDamage, 16);
      assert.equal(f1TelemetryState.frontRightWingDamage, 12);
    }
  });
});
