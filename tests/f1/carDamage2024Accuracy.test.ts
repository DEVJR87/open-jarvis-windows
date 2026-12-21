/**
 * STARK F1 HF-F1-F (P2-01) — F1 24 (UDP 2024) CarDamageData (Packet 10) Accuracy & Strict Validation.
 *
 * Migrated from `tests/diagnostics/known-issues.diagnostic.test.ts` (P2-01) to permanent offline regression.
 * Uses independent EA Sports F1 24 layout fixtures (`OFFICIAL_EA_UDP_LAYOUTS[2024]`: 42B/car, 22 cars, 953B total,
 * `m_frontLeftWingDamage` at +24, `m_frontRightWingDamage` at +25, `m_rearWingDamage` at +26, `m_floorDamage` at +27).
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
  evaluateF1MechanicalSafetyForState,
  evaluateF1EffectiveCombatAuthorization,
} from '../../src/server/f1TelemetryEngine.ts';

import {
  buildSessionPacket,
  buildLapDataPacket,
  buildCarTelemetryPacket,
  buildCarStatusPacket,
  buildCarDamagePacket,
} from './fixtures/udpPacketBuilder.ts';

import {
  OFFICIAL_EA_UDP_LAYOUTS,
  getIndependentUdpLayout,
  type SupportedF1Format,
} from './fixtures/officialUdpLayouts.ts';

function resizeBuffer(buf: Buffer, targetLength: number): Buffer {
  if (targetLength <= buf.length) {
    return Buffer.from(buf.subarray(0, targetLength));
  }
  const expanded = Buffer.alloc(targetLength, 0);
  buf.copy(expanded);
  return expanded;
}

function captureDamageStateSnapshot() {
  return {
    sessionUID: f1TelemetryState.sessionUID,
    packetFormat: f1TelemetryState.packetFormat,
    lockedPacketFormat: f1TelemetryState.lockedPacketFormat,
    playerCarIndex: f1TelemetryState.playerCarIndex,
    lastPacketAtMs: f1TelemetryState.lastPacketAtMs,
    frameIdentifier: f1TelemetryState.frameIdentifier,
    overallFrameIdentifier: f1TelemetryState.overallFrameIdentifier,
    p10OverallFrame: f1TelemetryState.lastOverallFrameByPacketId[10],
    p10Frame: f1TelemetryState.lastFrameByPacketId[10],
    p10ReceivedAt: f1TelemetryState.packetReceivedAtMs[10],
    lastCarDamagePacketAtMs: f1TelemetryState.lastCarDamagePacketAtMs,
    carDamageFullLayoutAvailable: f1TelemetryState.carDamageFullLayoutAvailable,
    carDamageInvalidatedByFlashback:
      f1TelemetryState.carDamageInvalidatedByFlashback,
    tyresWear: { ...f1TelemetryState.tyresWear },
    frontLeftWingDamage: f1TelemetryState.frontLeftWingDamage,
    frontRightWingDamage: f1TelemetryState.frontRightWingDamage,
    rearWingDamage: f1TelemetryState.rearWingDamage,
    floorDamage: f1TelemetryState.floorDamage,
    pendingVoiceAlertsCount: f1TelemetryState.pendingVoiceAlerts.length,
    pendingVoiceAlertsTexts: f1TelemetryState.pendingVoiceAlerts.map(
      (a) => a.text
    ),
  };
}

function seedF124RaceBaseline(
  sessionUID: bigint,
  playerCarIndex: number,
  baseTimeMs: number,
  initialDamage: {
    tyresWear?: [number, number, number, number];
    flWing?: number;
    frWing?: number;
    rearWing?: number;
    floor?: number;
  } = {}
): number {
  resetF1SessionTelemetryState();
  let t = baseTimeMs;

  assert.equal(
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2024,
        {
          sessionUID,
          frameIdentifier: 10,
          overallFrameIdentifier: 10,
          playerCarIndex,
        },
        { safetyCarStatus: 0, totalLaps: 20, numRedFlagPeriods: 0 }
      ),
      t
    ).accepted,
    true
  );

  t += 50;
  assert.equal(
    processF1UdpPacketBuffer(
      buildLapDataPacket(
        2024,
        {
          sessionUID,
          frameIdentifier: 11,
          overallFrameIdentifier: 11,
          playerCarIndex,
        },
        [
          {
            carIndex: playerCarIndex,
            carPosition: 4,
            currentLapNum: 5,
            pitStatus: 0,
            driverStatus: 4,
            resultStatus: 2,
          },
        ]
      ),
      t
    ).accepted,
    true
  );

  t += 50;
  assert.equal(
    processF1UdpPacketBuffer(
      buildCarTelemetryPacket(
        2024,
        {
          sessionUID,
          frameIdentifier: 12,
          overallFrameIdentifier: 12,
          playerCarIndex,
        },
        { speedKmh: 280, gear: 7, engineTempC: 101 }
      ),
      t
    ).accepted,
    true
  );

  t += 50;
  assert.equal(
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2024,
        {
          sessionUID,
          frameIdentifier: 13,
          overallFrameIdentifier: 13,
          playerCarIndex,
        },
        { vehicleFiaFlags: 1, drsAllowed: 1, visualTyreCompound: 17, tyresAgeLaps: 5 }
      ),
      t
    ).accepted,
    true
  );

  t += 50;
  assert.equal(
    processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2024,
        {
          sessionUID,
          frameIdentifier: 14,
          overallFrameIdentifier: 14,
          playerCarIndex,
        },
        {
          tyresWear: initialDamage.tyresWear ?? [10, 11, 12, 13],
          flWing: initialDamage.flWing ?? 0,
          frWing: initialDamage.frWing ?? 0,
          rearWing: initialDamage.rearWing ?? 0,
          floor: initialDamage.floor ?? 0,
        }
      ),
      t
    ).accepted,
    true
  );

  return t;
}

describe('STARK F1 HF-F1-F (P2-01) — F1 24 CarDamageData (953B, 42B/car) Accuracy & Strict Validation', () => {
  before(() => {
    installStrictNetworkGuard();
  });

  after(() => {
    resetF1SessionTelemetryState();
    restoreNetworkGuard();
  });

  it('1. [P2-01 MIGRATED] decodes authentic 953B F1 24 CarDamageData with flWing=45 at +24, distinct wings/floor offsets, and exact 4-tyre wear', () => {
    const uid = 7100001n;
    let nowMs = 1_795_000_000_000;

    assert.equal(SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.officialStride, 42);
    assert.equal(SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.wingDamageOffset, 24);
    assert.equal(
      SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.officialStride,
      OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.stride
    );
    assert.equal(
      SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.wingDamageOffset,
      OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.frontLeftWingOffset
    );

    nowMs = seedF124RaceBaseline(uid, 0, nowMs);

    const pkt = buildCarDamagePacket(
      2024,
      {
        sessionUID: uid,
        frameIdentifier: 20,
        overallFrameIdentifier: 20,
        playerCarIndex: 0,
      },
      {
        tyresWear: [14, 19, 27, 33], // RL, RR, FL, FR
        flWing: 45,
        frWing: 31,
        rearWing: 18,
        floor: 22,
        diffuser: 9,
        sidepod: 7,
      }
    );
    assert.equal(pkt.length, 953);

    const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
    assert.equal(res.accepted, true);
    assert.equal(res.reason, 'none');
    assert.equal(f1TelemetryState.frontLeftWingDamage, 45);
    assert.equal(f1TelemetryState.frontRightWingDamage, 31);
    assert.equal(f1TelemetryState.rearWingDamage, 18);
    assert.equal(f1TelemetryState.floorDamage, 22);
    assert.deepEqual(f1TelemetryState.tyresWear, {
      rl: 14,
      rr: 19,
      fl: 27,
      fr: 33,
    });
    assert.equal(f1TelemetryState.maxTyreWear, 33);
    assert.equal(f1TelemetryState.mostWornTyreLabelPt, 'dianteiro direito');
  });

  it('2. decodes playerCarIndex 0 and 21 independently on UDP 2024 with distinct trap data in car 0', () => {
    let nowMs = 1_795_010_000_000;
    const layout24 = OFFICIAL_EA_UDP_LAYOUTS[2024];

    for (const idx of [0, 21]) {
      const uid = BigInt(7100100 + idx);
      nowMs = seedF124RaceBaseline(uid, idx, nowMs + 1000);

      const pkt = buildCarDamagePacket(
        2024,
        {
          sessionUID: uid,
          frameIdentifier: 25,
          overallFrameIdentifier: 25,
          playerCarIndex: idx,
        },
        {
          tyresWear: [16 + idx, 18 + idx, 20 + idx, 22 + idx],
          flWing: 42 - idx,
          frWing: 29,
          rearWing: 15,
          floor: 11,
        }
      );

      // Distinct trap values in car 0 whenever playerCarIndex > 0
      if (idx > 0) {
        const car0Base = layout24.headerSize;
        pkt.writeFloatLE(94, car0Base + 0);
        pkt.writeFloatLE(93, car0Base + 4);
        pkt.writeFloatLE(92, car0Base + 8);
        pkt.writeFloatLE(91, car0Base + 12);
        pkt.writeUInt8(88, car0Base + 24);
        pkt.writeUInt8(77, car0Base + 25);
        pkt.writeUInt8(66, car0Base + 26);
        pkt.writeUInt8(55, car0Base + 27);
      }

      assert.equal(pkt.length, 953);
      const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
      assert.equal(res.accepted, true);
      assert.equal(f1TelemetryState.playerCarIndex, idx);
      assert.equal(f1TelemetryState.frontLeftWingDamage, 42 - idx);
      assert.equal(f1TelemetryState.frontRightWingDamage, 29);
      assert.equal(f1TelemetryState.rearWingDamage, 15);
      assert.equal(f1TelemetryState.floorDamage, 11);
      assert.deepEqual(f1TelemetryState.tyresWear, {
        rl: 16 + idx,
        rr: 18 + idx,
        fl: 20 + idx,
        fr: 22 + idx,
      });
    }
  });

  it('3. rejects invalid playerCarIndex 22 and 255 on UDP 2024 Packet 10 without ever falling back to car 0 or mutating state', () => {
    let nowMs = 1_795_020_000_000;

    for (const badIdx of [22, 255]) {
      const uid = BigInt(7100200 + badIdx);
      nowMs = seedF124RaceBaseline(uid, 3, nowMs + 1000, {
        tyresWear: [15, 16, 17, 18],
        flWing: 6,
        frWing: 4,
        rearWing: 2,
        floor: 3,
      });
      const before = captureDamageStateSnapshot();

      const pkt = buildCarDamagePacket(
        2024,
        {
          sessionUID: uid,
          frameIdentifier: 40,
          overallFrameIdentifier: 40,
          playerCarIndex: 0,
        },
        {
          tyresWear: [85, 86, 87, 88],
          flWing: 90,
          frWing: 80,
          rearWing: 70,
          floor: 60,
        }
      );
      pkt.writeUInt8(badIdx, 27);

      const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
      assert.equal(res.accepted, false);
      assert.equal(res.reason, 'invalid_header');
      assert.deepEqual(captureDamageStateSnapshot(), before);
    }
  });

  it('4. strictly accepts 953B and rejects truncated, oversized, 20-car grid, and mislabeled 46B (1041B) UDP 2024 packets BEFORE mutating state, then recovers on valid 953B packet', () => {
    let nowMs = 1_795_030_000_000;

    const malformedCases: Array<{
      label: string;
      build: (uid: bigint) => Buffer;
      expectedReason: 'payload_truncated' | 'layout_unverified';
    }> = [
      {
        label: 'trunc_952B_-1B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
              { flWing: 75, frWing: 65, rearWing: 55, floor: 45 }
            ),
            952
          ),
        expectedReason: 'payload_truncated',
      },
      {
        label: 'trunc_913B_-40B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
              { flWing: 75 }
            ),
            913
          ),
        expectedReason: 'payload_truncated',
      },
      {
        label: 'trunc_853B_-100B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
              { flWing: 75 }
            ),
            853
          ),
        expectedReason: 'payload_truncated',
      },
      {
        label: 'grid_20cars_869B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 21 },
              { flWing: 75 }
            ),
            29 + 20 * 42
          ),
        expectedReason: 'payload_truncated',
      },
      {
        label: 'oversized_954B_+1B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
              { flWing: 75 }
            ),
            954
          ),
        expectedReason: 'layout_unverified',
      },
      {
        label: 'oversized_973B_+20B',
        build: (uid) =>
          resizeBuffer(
            buildCarDamagePacket(
              2024,
              { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
              { flWing: 75 }
            ),
            973
          ),
        expectedReason: 'layout_unverified',
      },
      {
        label: 'mislabeled_46B_1041B_as_2024',
        build: (uid) =>
          buildCarDamagePacket(
            2024,
            { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 3 },
            {
              strideOverride: 46,
              wingOffsetOverride: 28,
              tyresWear: [50, 51, 52, 53],
              flWing: 60,
              frWing: 40,
              rearWing: 20,
              floor: 15,
            }
          ),
        expectedReason: 'layout_unverified',
      },
    ];

    for (let i = 0; i < malformedCases.length; i++) {
      const mc = malformedCases[i];
      const uid = BigInt(7100300 + i);
      nowMs = seedF124RaceBaseline(uid, 3, nowMs + 1000, {
        tyresWear: [12, 13, 14, 15],
        flWing: 8,
        frWing: 5,
        rearWing: 2,
        floor: 4,
      });
      const before = captureDamageStateSnapshot();

      // Inject different sessionUID to prove zero session reset happens before rejection
      const badBuf = mc.build(uid + 999n);
      const badRes = processF1UdpPacketBuffer(badBuf, (nowMs += 100));

      assert.equal(badRes.accepted, false, `${mc.label} must be rejected`);
      assert.equal(badRes.reason, mc.expectedReason, `${mc.label} reason`);
      assert.equal(badRes.sessionResetTriggered, false);
      assert.equal(badRes.playerCarChanged, false);
      assert.equal(badRes.formatChanged, false);
      assert.equal(badRes.flashbackDetected, false);
      assert.deepEqual(
        captureDamageStateSnapshot(),
        before,
        `${mc.label} must not mutate any state`
      );

      // Immediate valid 953B packet on frame 50 (not consumed by rejected packet) MUST recover cleanly
      const recoveryBuf = buildCarDamagePacket(
        2024,
        {
          sessionUID: uid,
          frameIdentifier: 50,
          overallFrameIdentifier: 50,
          playerCarIndex: 3,
        },
        {
          tyresWear: [20, 21, 22, 23],
          flWing: 27,
          frWing: 19,
          rearWing: 11,
          floor: 9,
        }
      );
      assert.equal(recoveryBuf.length, 953);
      const okRes = processF1UdpPacketBuffer(recoveryBuf, (nowMs += 50));
      assert.equal(okRes.accepted, true, `Recovery after ${mc.label} must succeed`);
      assert.equal(f1TelemetryState.frontLeftWingDamage, 27);
      assert.equal(f1TelemetryState.frontRightWingDamage, 19);
      assert.equal(f1TelemetryState.rearWingDamage, 11);
      assert.equal(f1TelemetryState.floorDamage, 9);
      assert.equal(f1TelemetryState.lastOverallFrameByPacketId[10], 50);
    }
  });

  it('5. preserves Packet 10 decoding and strict sizing across formats 2023 (953B), 2025 (1041B), and 2026 (1133B)', () => {
    let nowMs = 1_795_040_000_000;
    const otherFormats: readonly SupportedF1Format[] = [2023, 2025, 2026];

    for (const fmt of otherFormats) {
      const layout = getIndependentUdpLayout(fmt);
      const uid = BigInt(7100400 + fmt);
      const lastIdx = layout.maxCars - 1;

      resetF1SessionTelemetryState();
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, {
            sessionUID: uid,
            frameIdentifier: 1,
            overallFrameIdentifier: 1,
            playerCarIndex: lastIdx,
          }),
          (nowMs += 500)
        ).accepted,
        true
      );

      const pkt = buildCarDamagePacket(
        fmt,
        {
          sessionUID: uid,
          frameIdentifier: 2,
          overallFrameIdentifier: 2,
          playerCarIndex: lastIdx,
        },
        {
          tyresWear: [24, 25, 26, 27],
          flWing: 34,
          frWing: 21,
          rearWing: 14,
          floor: 10,
        }
      );
      assert.equal(pkt.length, layout.carDamage.packetSize);

      const res = processF1UdpPacketBuffer(pkt, (nowMs += 50));
      assert.equal(res.accepted, true, `Format ${fmt} Packet 10 must be accepted`);
      assert.equal(f1TelemetryState.frontLeftWingDamage, 34);
      assert.equal(f1TelemetryState.frontRightWingDamage, 21);
      assert.equal(f1TelemetryState.rearWingDamage, 14);
      assert.equal(f1TelemetryState.floorDamage, 10);
      assert.equal(
        f1TelemetryState.carDamageFullLayoutAvailable,
        fmt === 2025 || fmt === 2026
      );
    }
  });

  it('6. preserves Flashback invalidation and post-Flashback recovery on UDP 2024 Packet 10', () => {
    const uid = 7100501n;
    let nowMs = 1_795_050_000_000;

    nowMs = seedF124RaceBaseline(uid, 4, nowMs, {
      tyresWear: [18, 19, 20, 21],
      flWing: 0,
      frWing: 0,
      rearWing: 0,
      floor: 0,
    });

    // Advance to frame 100 with 45% front-left wing damage
    assert.equal(
      processF1UdpPacketBuffer(
        buildCarDamagePacket(
          2024,
          { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 100, playerCarIndex: 4 },
          { tyresWear: [25, 26, 27, 28], flWing: 45, frWing: 10, rearWing: 0, floor: 5 }
        ),
        (nowMs += 100)
      ).accepted,
      true
    );
    assert.equal(f1TelemetryState.frontLeftWingDamage, 45);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, false);

    // Legitimate Flashback via CarTelemetry (overall advances 12 -> 105, frame rewinds 12 -> 8)
    const fbRes = processF1UdpPacketBuffer(
      buildCarTelemetryPacket(
        2024,
        { sessionUID: uid, frameIdentifier: 8, overallFrameIdentifier: 105, playerCarIndex: 4 },
        { speedKmh: 240, gear: 5 }
      ),
      (nowMs += 100)
    );
    assert.equal(fbRes.accepted, true);
    assert.equal(fbRes.flashbackDetected, true);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, true);

    // Malformed 46B packet (1041B) mislabeled as 2024 MUST NOT clear Flashback invalidation
    const badAfterFb = processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2024,
        { sessionUID: uid, frameIdentifier: 9, overallFrameIdentifier: 106, playerCarIndex: 4 },
        { strideOverride: 46, wingOffsetOverride: 28, flWing: 0 }
      ),
      (nowMs += 50)
    );
    assert.equal(badAfterFb.accepted, false);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, true);

    // Valid post-Flashback 953B Packet 10 clears invalidation and applies new damage cleanly
    const postFbValid = processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2024,
        { sessionUID: uid, frameIdentifier: 9, overallFrameIdentifier: 107, playerCarIndex: 4 },
        { tyresWear: [22, 23, 24, 25], flWing: 12, frWing: 0, rearWing: 0, floor: 0 }
      ),
      (nowMs += 50)
    );
    assert.equal(postFbValid.accepted, true);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.frontLeftWingDamage, 12);
  });

  it('7. preserves radio alerts for genuine UDP 2024 wing damage (45%) and tyre wear (>= 50%)', () => {
    const uid = 7100601n;
    let nowMs = 1_795_060_000_000;

    nowMs = seedF124RaceBaseline(uid, 2, nowMs, {
      tyresWear: [20, 21, 22, 23],
      flWing: 0,
      frWing: 0,
      rearWing: 0,
      floor: 0,
    });
    // Clear any initial position/baseline radio items
    f1TelemetryState.pendingVoiceAlerts = [];

    const dmgRes = processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2024,
        { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30, playerCarIndex: 2 },
        {
          tyresWear: [48, 49, 58, 52],
          flWing: 45,
          frWing: 0,
          rearWing: 0,
          floor: 0,
        }
      ),
      (nowMs += 200)
    );
    assert.equal(dmgRes.accepted, true);
    assert.equal(f1TelemetryState.frontLeftWingDamage, 45);
    assert.equal(f1TelemetryState.maxTyreWear, 58);

    const alertTexts = f1TelemetryState.pendingVoiceAlerts.map((a) => a.text);
    assert.ok(
      alertTexts.some((t) => /45%/.test(t) && /asa dianteira esquerda/i.test(t)),
      `Expected front-left wing 45% radio alert on UDP 2024; got: ${JSON.stringify(alertTexts)}`
    );
    assert.ok(
      alertTexts.some((t) => /58%/.test(t) && /dianteiro esquerdo/i.test(t)),
      `Expected 58% tyre wear radio alert on UDP 2024; got: ${JSON.stringify(alertTexts)}`
    );
  });

  it('8. does not promote carDamageFullLayoutAvailable or emit false intact-car status for unconfirmed 42B subsystems on UDP 2024', () => {
    const uid = 7100701n;
    let nowMs = 1_795_070_000_000;

    nowMs = seedF124RaceBaseline(uid, 5, nowMs, {
      tyresWear: [12, 13, 14, 15],
      flWing: 0,
      frWing: 0,
      rearWing: 0,
      floor: 0,
    });

    // 42B F1 24 CarDamage does not contain m_tyreBlisters[4]; full 46B layout MUST remain false
    assert.equal(f1TelemetryState.carDamageFullLayoutAvailable, false);

    const mech = evaluateF1MechanicalSafetyForState(f1TelemetryState, nowMs);
    assert.equal(mech.dataState, 'PARTIAL_FRESH');
    assert.equal(mech.mechanicalDataPartial, true);
    assert.notEqual(mech.status, 'HEALTHY');
    assert.equal(mech.status, 'UNKNOWN');
    assert.equal(mech.mechanicalCombatAuthorized, false);
    assert.ok(
      mech.unknownComponentsPt.length > 0,
      'Unconfirmed subsystems in 42B partial layout must be reported as unknown, never assumed 0% intact'
    );

    const effectiveAuth = evaluateF1EffectiveCombatAuthorization(
      f1TelemetryState,
      nowMs
    );
    assert.equal(effectiveAuth.raceControlState, 'GREEN');
    assert.equal(effectiveAuth.raceControlAuthorized, true);
    assert.equal(effectiveAuth.mechanicalAuthorized, false);
    assert.equal(effectiveAuth.effectiveCombatAuthorized, false);
  });
});
