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
  SUPPORTED_F1_UDP_FORMAT_SPECS,
  getSupportedF1FormatSpec,
  parseAndValidateF1PacketHeader,
  processF1UdpPacketBuffer,
  buildF1TelemetryApiSnapshot,
  getF1TelemetryDiagnosticsSnapshot,
  evaluateF1EffectiveCombatAuthorization,
  f1TelemetryState,
  F1SafetyCarStatus,
  F1_FINAL_CLASSIFICATION_STRIDE_BYTES,
} from '../../src/server/f1TelemetryEngine.ts';

import {
  OFFICIAL_EA_UDP_LAYOUTS,
  INFERRED_UDP_2026_LAYOUT,
} from './fixtures/officialUdpLayouts.ts';

import {
  buildMotionPacket,
  buildSessionPacket,
  buildLapDataPacket,
  buildEventPacket,
  buildParticipantsPacket,
  buildCarTelemetryPacket,
  buildCarStatusPacket,
  buildFinalClassificationPacket,
  buildCarDamagePacket,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';

import {
  createReplayRecordFromBuffer,
  serializeReplayToJsonl,
  parseReplayFromJsonl,
  replayUdpPacketsOffline,
} from './replay/udpReplayHarness.ts';

describe('Block 4 — B11: Independent EA F1 UDP Formats (2023–2026), Packet 8, PENA, SCAR Contradiction & Replay', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  after(() => {
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('proves fixture independence: zero imports from production f1TelemetryEngine and detects authentic layout divergences', () => {
    const layoutsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/f1/fixtures/officialUdpLayouts.ts'),
      'utf8'
    );
    const builderSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/f1/fixtures/udpPacketBuilder.ts'),
      'utf8'
    );

    assert.equal(
      /from\s+['"][^'"]*src\/server\/f1TelemetryEngine/.test(layoutsSrc),
      false,
      'officialUdpLayouts.ts must NEVER import from src/server/f1TelemetryEngine.ts'
    );
    assert.equal(
      /from\s+['"][^'"]*src\/server\/f1TelemetryEngine/.test(builderSrc),
      false,
      'udpPacketBuilder.ts must NEVER import from src/server/f1TelemetryEngine.ts'
    );

    // Official vs Inferred segregation check
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2023].status, 'OFFICIAL_EA_SPEC');
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2024].status, 'OFFICIAL_EA_SPEC');
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2025].status, 'OFFICIAL_EA_SPEC');
    assert.equal(INFERRED_UDP_2026_LAYOUT.status, 'INFERRED_UNVERIFIED');

    // P2-01 fixed (HF-F1-F): official EA F1 24 CarDamage (42B/+24) now matches production spec,
    // while official EA F1 24 FinalClassification (45B/1020B, tracked as P2-02) still diverges from hardcoded 46B/1042B.
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.stride, 42);
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.frontLeftWingOffset, 24);
    assert.equal(
      OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.stride,
      SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.officialStride
    );
    assert.equal(
      OFFICIAL_EA_UDP_LAYOUTS[2024].carDamage.frontLeftWingOffset,
      SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.wingDamageOffset
    );
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2024].finalClassification.stride, 45);
    assert.equal(OFFICIAL_EA_UDP_LAYOUTS[2024].finalClassification.packetSize, 1020);
    assert.notEqual(
      OFFICIAL_EA_UDP_LAYOUTS[2024].finalClassification.stride,
      F1_FINAL_CLASSIFICATION_STRIDE_BYTES
    );

    // Deliberately corrupted stride packet (F1 25 CarDamage truncated to 42B) MUST be rejected by engine
    const uid = 40404040401n;
    const nowMs = 1_760_000_050_000;
    processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1 }), nowMs);
    const corruptedF125Damage = buildCarDamagePacket(
      2025,
      { sessionUID: uid, frameIdentifier: 2 },
      { strideOverride: 42, wingOffsetOverride: 24, flWing: 50 }
    );
    const corruptedRes = processF1UdpPacketBuffer(corruptedF125Damage, nowMs + 40);
    assert.equal(corruptedRes.accepted, false);
    assert.equal(corruptedRes.reason, 'payload_truncated');
  });

  it('validates 29-byte headers and rejects truncated or unsupported UDP formats safely', () => {
    assert.ok(getSupportedF1FormatSpec(2023));
    assert.ok(getSupportedF1FormatSpec(2024));
    assert.ok(getSupportedF1FormatSpec(2025));
    assert.ok(getSupportedF1FormatSpec(2026));
    assert.equal(getSupportedF1FormatSpec(2020), null);
    assert.equal(getSupportedF1FormatSpec(9999), null);

    // Truncated buffer < 29 bytes
    const shortHeader = parseAndValidateF1PacketHeader(Buffer.alloc(16, 0));
    assert.equal(shortHeader.ok, false);
    assert.equal(shortHeader.reason, 'packet_too_short');
    const shortRes = processF1UdpPacketBuffer(Buffer.alloc(12, 0), 1_760_000_000_000);
    assert.equal(shortRes.accepted, false);
    assert.equal(shortRes.reason, 'packet_too_short');

    // Unsupported format (2022)
    const unsupportedBuf = Buffer.alloc(64, 0);
    unsupportedBuf.writeUInt16LE(2022, 0);
    const unsupportedRes = processF1UdpPacketBuffer(unsupportedBuf, 1_760_000_000_100);
    assert.equal(unsupportedRes.accepted, false);
    assert.equal(unsupportedRes.reason, 'unsupported_format');
  });

  it('ingests Session, LapData, CarTelemetry, CarStatus, CarDamage, and Motion across formats 2023, 2024, 2025, and 2026 (inferred)', () => {
    const formats: SupportedF1Format[] = [2023, 2024, 2025, 2026];
    let nowMs = 1_760_000_100_000;

    for (let i = 0; i < formats.length; i++) {
      const fmt = formats[i];
      const sessionUID = BigInt(900000 + fmt);
      const spec = SUPPORTED_F1_UDP_FORMAT_SPECS[fmt];

      const sessionRes = processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID, frameIdentifier: 10, overallFrameIdentifier: 10, playerCarIndex: 0 }),
        (nowMs += 50)
      );
      assert.equal(sessionRes.accepted, true, `Format ${fmt} Session packet should be accepted`);
      assert.equal(sessionRes.packetFormat, fmt);

      const lapRes = processF1UdpPacketBuffer(
        buildLapDataPacket(
          fmt,
          { sessionUID, frameIdentifier: 11, overallFrameIdentifier: 11, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 4, currentLapNum: 5, pitStatus: 0, resultStatus: 2 }]
        ),
        (nowMs += 50)
      );
      assert.equal(lapRes.accepted, true, `Format ${fmt} LapData packet should be accepted`);
      assert.equal(f1TelemetryState.position, 4);
      assert.equal(f1TelemetryState.currentLap, 5);

      const telRes = processF1UdpPacketBuffer(
        buildCarTelemetryPacket(
          fmt,
          { sessionUID, frameIdentifier: 12, overallFrameIdentifier: 12, playerCarIndex: 0 },
          { speedKmh: 295, throttle: 0.95, gear: 8, engineTempC: 104 }
        ),
        (nowMs += 50)
      );
      assert.equal(telRes.accepted, true, `Format ${fmt} CarTelemetry should be accepted`);
      assert.equal(f1TelemetryState.speedKmh, 295);

      const statusRes = processF1UdpPacketBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID, frameIdentifier: 13, overallFrameIdentifier: 13, playerCarIndex: 0 },
          { visualTyreCompound: 17, tyresAgeLaps: 6, ersStoreEnergy: 2_600_000, vehicleFiaFlags: 1 }
        ),
        (nowMs += 50)
      );
      assert.equal(statusRes.accepted, true, `Format ${fmt} CarStatus should be accepted`);

      const dmgRes = processF1UdpPacketBuffer(
        buildCarDamagePacket(
          fmt,
          { sessionUID, frameIdentifier: 14, overallFrameIdentifier: 14, playerCarIndex: 0 },
          { tyresWear: [20, 21, 24, 23], flWing: 12 }
        ),
        (nowMs += 50)
      );
      assert.equal(dmgRes.accepted, true, `Format ${fmt} CarDamage should be accepted`);
      // Across F1 23, F1 24 (P2-01 fixed), F1 25, and F1 26 (inferred), flWing must decode accurately
      assert.equal(f1TelemetryState.frontLeftWingDamage, 12, `Format ${fmt} should decode flWing=12`);

      const motionRes = processF1UdpPacketBuffer(
        buildMotionPacket(
          fmt,
          { sessionUID, frameIdentifier: 15, overallFrameIdentifier: 15, playerCarIndex: 0 },
          [
            { carIndex: 0, x: 120, z: 340, vx: 65, vz: 5 },
            { carIndex: 1, x: 150, z: 345, vx: 64, vz: 5 },
          ]
        ),
        (nowMs += 50)
      );
      assert.equal(motionRes.accepted, true, `Format ${fmt} Motion should be accepted`);
      assert.equal(f1TelemetryState.packetFormat, fmt);
      assert.ok(spec.maxCars >= 22);

      if (fmt === 2025 || fmt === 2026) {
        const partRes = processF1UdpPacketBuffer(
          buildParticipantsPacket(
            fmt,
            { sessionUID, frameIdentifier: 16, overallFrameIdentifier: 16, playerCarIndex: 0 },
            [
              { carIndex: 0, name: 'PLAYER ONE', driverId: 1, teamId: 0 },
              { carIndex: 1, name: 'VERSTAPPEN', driverId: 2, teamId: 1 },
            ]
          ),
          (nowMs += 50)
        );
        assert.equal(partRes.accepted, true, `Format ${fmt} Participants should be accepted`);
      }
    }
  });

  it('validates Packet ID 8 (FinalClassification) for F1 25 (1042B) and F1 26 inferred (1134B), and rejects truncated/invalid payloads', () => {
    let nowMs = 1_760_000_500_000;

    for (const fmt of [2025, 2026] as const) {
      const uid = BigInt(8080000 + fmt);
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 25 }),
        (nowMs += 40)
      );

      // 1. Truncated Packet 8 -> payload_truncated
      const truncated = buildFinalClassificationPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 100 },
        [{ carIndex: 0, position: 2 }],
        { byteLengthOverride: 400 }
      );
      const truncRes = processF1UdpPacketBuffer(truncated, (nowMs += 40));
      assert.equal(truncRes.accepted, false);
      assert.equal(truncRes.reason, 'payload_truncated');

      // 2. Oversized Packet 8 -> layout_unverified
      const oversized = buildFinalClassificationPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 101, overallFrameIdentifier: 101 },
        [{ carIndex: 0, position: 2 }],
        { byteLengthOverride: (fmt === 2025 ? 1042 : 1134) + 12 }
      );
      const overRes = processF1UdpPacketBuffer(oversized, (nowMs += 40));
      assert.equal(overRes.accepted, false);
      assert.equal(overRes.reason, 'layout_unverified');

      // 3. Invalid numCars (0) -> layout_unverified
      const zeroCars = buildFinalClassificationPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 102, overallFrameIdentifier: 102 },
        [{ carIndex: 0, position: 2 }],
        { numCarsOverride: 0 }
      );
      const zeroCarsRes = processF1UdpPacketBuffer(zeroCars, (nowMs += 40));
      assert.equal(zeroCarsRes.accepted, false);
      assert.equal(zeroCarsRes.reason, 'layout_unverified');

      // 4. Invalid player position (> maxCars) -> layout_unverified
      const badPos = buildFinalClassificationPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 103, overallFrameIdentifier: 103, playerCarIndex: 0 },
        [{ carIndex: 0, position: 99, numLaps: 25, points: 25 }]
      );
      const badPosRes = processF1UdpPacketBuffer(badPos, (nowMs += 40));
      assert.equal(badPosRes.accepted, false);
      assert.equal(badPosRes.reason, 'layout_unverified');

      // 5. Valid Packet 8 -> accepted, transitions lifecycle to PLAYER_FINISHED & populates finalClassification
      const validP8 = buildFinalClassificationPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 110, overallFrameIdentifier: 110, playerCarIndex: 0 },
        [
          {
            carIndex: 0,
            position: 2,
            gridPosition: 5,
            numLaps: 25,
            points: 18,
            numPitStops: 2,
            resultStatus: 3,
            resultReason: 0,
            bestLapTimeMs: 88_910,
            totalRaceTimeSec: 2295.321,
            penaltiesTimeSec: 5,
            numPenalties: 1,
            tyreStintsActual: [16, 17, 18],
            tyreStintsVisual: [16, 17, 18],
            tyreStintsEndLaps: [8, 17, 25],
          },
        ]
      );
      const okRes = processF1UdpPacketBuffer(validP8, (nowMs += 40));
      assert.equal(okRes.accepted, true, `Valid Packet 8 for format ${fmt} must be accepted`);
      assert.equal(f1TelemetryState.hasFinalClassificationPacket, true);
      assert.equal(f1TelemetryState.sessionLifecycleState, 'PLAYER_FINISHED');
      assert.equal(f1TelemetryState.finalClassification?.position, 2);
      assert.equal(f1TelemetryState.finalClassification?.gridPosition, 5);
      assert.equal(f1TelemetryState.finalClassification?.points, 18);
      assert.equal(f1TelemetryState.finalClassification?.numPitStops, 2);
      assert.equal(f1TelemetryState.finalClassification?.penaltiesTimeSec, 5);
      assert.deepEqual(f1TelemetryState.finalClassification?.tyreStintsVisual, [16, 17, 18]);
      assert.equal(f1TelemetryState.lastCompletedRaceSummary?.position, 2);
    }
  });

  it('validates Event PENA: records player penalty, deduplicates retransmissions, ignores rivals, rejects out-of-range vehicleIdx', () => {
    const uid = 707000111222n;
    let nowMs = 1_760_000_750_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1, playerCarIndex: 0 }),
      (nowMs += 40)
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20, playerCarIndex: 0 },
        [{ carIndex: 0, carPosition: 3, currentLapNum: 7, currentLapInvalid: 1, penaltiesSec: 5 }]
      ),
      (nowMs += 40)
    );

    // 1. Invalid vehicleIdx (>= maxCars) -> layout_unverified
    const invalidPena = buildEventPacket(
      2025,
      { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21, playerCarIndex: 0 },
      'PENA',
      { vehicleIdx: 30, otherVehicleIdx: 255, penaltyType: 4, infringementType: 3, timeSec: 5, lapNum: 7 }
    );
    const invalidRes = processF1UdpPacketBuffer(invalidPena, (nowMs += 40));
    assert.equal(invalidRes.accepted, false);
    assert.equal(invalidRes.reason, 'layout_unverified');

    // 2. Rival penalty (vehicleIdx=2 != playerCarIndex=0) -> accepted but NOT pushed to player penaltyHistory
    const rivalPena = buildEventPacket(
      2025,
      { sessionUID: uid, frameIdentifier: 22, overallFrameIdentifier: 22, playerCarIndex: 0 },
      'PENA',
      { vehicleIdx: 2, otherVehicleIdx: 255, penaltyType: 4, infringementType: 3, timeSec: 5, lapNum: 7 }
    );
    assert.equal(processF1UdpPacketBuffer(rivalPena, (nowMs += 40)).accepted, true);
    assert.equal(f1TelemetryState.penaltyHistory.length, 0);

    // 3. Player penalty -> recorded in penaltyHistory
    const playerPena1 = buildEventPacket(
      2025,
      { sessionUID: uid, frameIdentifier: 25, overallFrameIdentifier: 25, sessionTime: 120.0, playerCarIndex: 0 },
      'PENA',
      { vehicleIdx: 0, otherVehicleIdx: 255, penaltyType: 4, infringementType: 3, timeSec: 5, lapNum: 7 }
    );
    assert.equal(processF1UdpPacketBuffer(playerPena1, (nowMs += 40)).accepted, true);
    assert.equal(f1TelemetryState.penaltyHistory.length, 1);
    assert.equal(f1TelemetryState.lastPenaltyRecord?.penaltyType, 4);
    assert.equal(f1TelemetryState.lastPenaltyRecord?.timeSec, 5);
    assert.equal(f1TelemetryState.lastPenaltyRecord?.lapNum, 7);

    // 4. Retransmission within dedup window (+3 frames, +100ms) -> accepted without duplicating penaltyHistory
    const playerPenaDup = buildEventPacket(
      2025,
      { sessionUID: uid, frameIdentifier: 28, overallFrameIdentifier: 28, sessionTime: 120.1, playerCarIndex: 0 },
      'PENA',
      { vehicleIdx: 0, otherVehicleIdx: 255, penaltyType: 4, infringementType: 3, timeSec: 5, lapNum: 7 }
    );
    assert.equal(processF1UdpPacketBuffer(playerPenaDup, (nowMs += 100)).accepted, true);
    assert.equal(f1TelemetryState.penaltyHistory.length, 1, 'Duplicate PENA retransmission must be deduplicated');

    // 5. Distinct later penalty (beyond dedup window) -> appended as second record
    const playerPena2 = buildEventPacket(
      2025,
      { sessionUID: uid, frameIdentifier: 90, overallFrameIdentifier: 90, sessionTime: 124.0, playerCarIndex: 0 },
      'PENA',
      { vehicleIdx: 0, otherVehicleIdx: 255, penaltyType: 5, infringementType: 2, timeSec: 0, lapNum: 8 }
    );
    assert.equal(processF1UdpPacketBuffer(playerPena2, (nowMs += 4000)).accepted, true);
    assert.equal(f1TelemetryState.penaltyHistory.length, 2);
  });

  it('detects contradictory SCAR vs Packet 1 Session after propagation lag and blocks combat authorization', () => {
    const uid = 708000111222n;
    let nowMs = 1_760_000_900_000;

    // Fresh active green session
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { safetyCarStatus: F1SafetyCarStatus.NONE }),
      nowMs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 }, [{ carIndex: 0, carPosition: 2, currentLapNum: 4 }]),
      (nowMs += 50)
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2025, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 }, { vehicleFiaFlags: 1 }),
      (nowMs += 50)
    );

    // SCAR event reports Full Safety Car deployed at frame 100
    const scarEvt = processF1UdpPacketBuffer(
      buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 100 }, 'SCAR', {
        safetyCarType: F1SafetyCarStatus.FULL_SAFETY_CAR,
        safetyCarEventType: 0, // deployed
      }),
      (nowMs += 100)
    );
    assert.equal(scarEvt.accepted, true);
    assert.equal(f1TelemetryState.scarContradictionActive, false);

    // Packet 1 Session arrives >1500ms AND >45 frames later (within 180-frame window) still reporting safetyCarStatus=0
    const contradictingSession = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 160, overallFrameIdentifier: 160 }, { safetyCarStatus: F1SafetyCarStatus.NONE }),
      (nowMs += 2000)
    );
    assert.equal(contradictingSession.accepted, true);
    assert.equal(
      f1TelemetryState.scarContradictionActive,
      true,
      'Contradictory Packet 1 (NONE) after SCAR (FULL_SC) beyond propagation lag must activate scarContradictionActive'
    );

    // Combat authorization must be blocked while SCAR contradiction is active
    const auth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
    assert.equal(auth.effectiveCombatAuthorized, false);
    assert.equal(auth.raceControlAuthorized, false);
  });

  it('handles Safety Car, VSC, Formation Lap (never Red Flag), Red Flag, Pit transitions, and Flashback invalidation', () => {
    const uid = 777000111222n;
    let nowMs = 1_760_001_000_000;

    // Start fresh F1 25 race session
    const s0 = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { safetyCarStatus: F1SafetyCarStatus.FORMATION_LAP }),
      (nowMs += 40)
    );
    assert.equal(s0.accepted, true);
    assert.equal(s0.sessionResetTriggered, true);
    // Formation lap must NEVER be classified as Red Flag
    assert.equal(f1TelemetryState.redFlagActive, false);

    // Green race -> VSC -> Full Safety Car
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { safetyCarStatus: F1SafetyCarStatus.VIRTUAL_SAFETY_CAR }),
      (nowMs += 100)
    );
    assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.VIRTUAL_SAFETY_CAR);

    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { safetyCarStatus: F1SafetyCarStatus.FULL_SAFETY_CAR }),
      (nowMs += 100)
    );
    assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.FULL_SAFETY_CAR);

    // Pit entry -> in pit -> pit exit
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, [{ carIndex: 0, carPosition: 3, currentLapNum: 8, pitStatus: 1 }]),
      (nowMs += 50)
    );
    assert.equal(f1TelemetryState.pitStatus, 1);

    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 22, overallFrameIdentifier: 22 }, [{ carIndex: 0, carPosition: 6, currentLapNum: 8, pitStatus: 2 }]),
      (nowMs += 50)
    );
    assert.equal(f1TelemetryState.pitStatus, 2);

    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 23, overallFrameIdentifier: 23 }, [{ carIndex: 0, carPosition: 6, currentLapNum: 9, pitStatus: 0 }]),
      (nowMs += 50)
    );
    assert.equal(f1TelemetryState.pitStatus, 0);

    // Duplicate & out-of-order frames are rejected cleanly
    const dupLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 23, overallFrameIdentifier: 23 }, [{ carIndex: 0, carPosition: 6, currentLapNum: 9, pitStatus: 0 }]),
      (nowMs += 50)
    );
    assert.equal(dupLap.accepted, false);
    assert.equal(dupLap.reason, 'duplicate_frame');

    const oldLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 15, overallFrameIdentifier: 15 }, [{ carIndex: 0, carPosition: 3, currentLapNum: 8, pitStatus: 0 }]),
      (nowMs += 50)
    );
    assert.equal(oldLap.accepted, false);
    assert.equal(oldLap.reason, 'out_of_order_frame');

    // Red Flag event
    const redEvt = processF1UdpPacketBuffer(
      buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 25, overallFrameIdentifier: 25 }, 'RDFL'),
      (nowMs += 50)
    );
    assert.equal(redEvt.accepted, true);
    assert.equal(f1TelemetryState.redFlagActive, true);

    // Flashback event marks flashbackDetected
    const flbk = processF1UdpPacketBuffer(
      buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'FLBK', {
        flashbackFrameIdentifier: 20,
        flashbackSessionTime: 100,
      }),
      (nowMs += 50)
    );
    assert.equal(flbk.accepted, true);
    assert.equal(flbk.flashbackDetected, true);

    // Session change triggers clean reset
    const newSession = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid + 1n, frameIdentifier: 1, overallFrameIdentifier: 1 }, { safetyCarStatus: F1SafetyCarStatus.NONE }),
      (nowMs += 50)
    );
    assert.equal(newSession.accepted, true);
    assert.equal(newSession.sessionResetTriggered, true);
    assert.equal(f1TelemetryState.redFlagActive, false);
  });

  it('tolerates corrupt opponent motion slot while rejecting corrupt player motion slot', () => {
    const uid = 888000222333n;
    const nowMs = 1_760_002_000_000;

    processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }), nowMs);

    // Opponent carIndex=1 has absurd position (>25000m), player carIndex=0 is valid -> accepted
    const badOpp = buildMotionPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2, playerCarIndex: 0 }, [
      { carIndex: 0, x: 100, z: 200 },
      { carIndex: 1, x: 99_999, z: 200 },
    ]);
    assert.equal(processF1UdpPacketBuffer(badOpp, nowMs + 50).accepted, true);

    // Player carIndex=0 has absurd position -> rejected as layout_unverified
    const badPlayer = buildMotionPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3, playerCarIndex: 0 }, [
      { carIndex: 0, x: 99_999, z: 200 },
    ]);
    const badPlayerRes = processF1UdpPacketBuffer(badPlayer, nowMs + 100);
    assert.equal(badPlayerRes.accepted, false);
    assert.equal(badPlayerRes.reason, 'layout_unverified');
  });

  it('replays a deterministic JSONL synthetic session offline preserving timing, sequence, and telemetry snapshot', () => {
    const uid = 999111222333n;
    const rawPackets = [
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 20 }),
      buildParticipantsPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, name: 'DRIVER A', driverId: 10 },
        { carIndex: 1, name: 'NORRIS', driverId: 11 },
      ]),
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 2, currentLapNum: 4, pitStatus: 0 },
      ]),
      buildCarTelemetryPacket(2025, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { speedKmh: 312, gear: 8 }),
      buildCarStatusPacket(2025, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { visualTyreCompound: 16, tyresAgeLaps: 4 }),
      buildCarDamagePacket(2025, { sessionUID: uid, frameIdentifier: 6, overallFrameIdentifier: 6 }, { tyresWear: [15, 16, 18, 17], flWing: 5 }),
    ];

    const records = rawPackets.map((buf, idx) =>
      createReplayRecordFromBuffer(idx + 1, idx === 0 ? 0 : 40, buf, {
        source: 'synthetic',
        scenario: 'bahrain_race_lap4',
      })
    );

    const jsonl = serializeReplayToJsonl(records);
    const parsed = parseReplayFromJsonl(jsonl);
    assert.equal(parsed.length, rawPackets.length);

    const summary = replayUdpPacketsOffline(parsed, 1_760_005_000_000);
    assert.equal(summary.totalPackets, rawPackets.length);
    assert.equal(summary.acceptedPackets, rawPackets.length);
    assert.equal(summary.rejectedPackets, 0);

    const snap = buildF1TelemetryApiSnapshot(1_760_005_000_300);
    assert.equal(snap.active, true);
    assert.equal(snap.position, 2);
    assert.equal(snap.speedKmh, 312);

    const diag = getF1TelemetryDiagnosticsSnapshot(1_760_005_000_300);
    assert.equal(diag.sessionUID, String(uid));
    assert.equal(f1TelemetryState.packetFormat, 2025);
  });
});
