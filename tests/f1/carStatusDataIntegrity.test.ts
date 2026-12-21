/**
 * STARK HF-2026-A — CarStatus (Packet 7) Data Integrity & Independent Fixture Verification
 *
 * Covers exclusively AUD-2026-06 (independent fixture offset +21 m_maxGears / +22 m_drsAllowed)
 * and AUD-2026-02 (per-field validity & freshness control for Packet 7 CarStatus).
 *
 * Priority: F1 25 — 2026 Season Pack (UDP 2026, 24 cars, 1445B Packet 7),
 * while preserving full UDP 2023–2025 compatibility.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts';
type TestUdpFormatYear = 2023 | 2024 | 2025 | 2026;
import {
  buildSessionPacket,
  buildLapDataPacket,
  buildEventPacket,
  buildCarTelemetryPacket,
  buildCarStatusPacket,
  buildCarDamagePacket,
} from './fixtures/udpPacketBuilder';
import {
  f1TelemetryState,
  resetF1SessionTelemetryState,
  processF1UdpPacketBuffer,
  isF1CarStatusFieldFresh,
  isF1CarStatusAnyDataFieldFresh,
  isF1PacketCategoryFresh,
  buildF1TelemetryApiSnapshot,
  buildF1StrategicFacts,
  evaluateF1MechanicalUrgency,
  evaluateF1RaceControlState,
  evaluateF1StintAdvisorForState,
  resolveF1DrsContextState,
  matchF1RadioLocalQuery,
  clearF1PendingVoiceAlerts,
  F1_CATEGORY_DEFAULT_MAX_AGE_MS,
  type F1CarStatusFieldKey,
} from '../../src/server/f1TelemetryEngine';
import { buildLiveF1FreshContextBlockForLlm } from '../../src/server/commandOrchestrationEngine';

const ALL_CAR_STATUS_FIELDS: readonly F1CarStatusFieldKey[] = [
  'fuelMix',
  'fuelInTank',
  'fuelRemainingLaps',
  'drsAllowed',
  'visualTyreCompound',
  'tyresAgeLaps',
  'ersBatteryPct',
  'ersDeployMode',
];

function seedActiveRaceContext(
  format: TestUdpFormatYear,
  sessionUID: bigint,
  playerCarIndex: number,
  t0: number,
  lap = 5
): number {
  let now = t0;
  processF1UdpPacketBuffer(
    buildSessionPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 10,
        overallFrameIdentifier: 10,
        playerCarIndex,
      },
      {
        sessionType: 15, // Race
        totalLaps: 20,
        trackId: 11,
        trackLengthM: 5793,
        safetyCarStatus: 0,
        weather: 0,
        trackTempC: 31,
        airTempC: 22,
      }
    ),
    now
  );
  now += 20;
  processF1UdpPacketBuffer(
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
          carPosition: 4,
          currentLapNum: lap,
          pitStatus: 0,
          driverStatus: 4,
          resultStatus: 2,
          lapDistance: 1200,
          totalDistance: 25000,
        },
      ]
    ),
    now
  );
  now += 20;
  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(
      format,
      {
        sessionUID,
        frameIdentifier: 12,
        overallFrameIdentifier: 12,
        playerCarIndex,
      },
      {
        speedKmh: 295,
        gear: 7,
        engineRpm: 11200,
        drs: 0,
        engineTempC: 102,
        tyresInnerTemp: [96, 97, 98, 99],
        tyresSurfaceTemp: [92, 93, 94, 95],
      }
    ),
    now
  );
  now += 20;
  processF1UdpPacketBuffer(
    buildCarDamagePacket(
      format,
      {
        sessionUID,
        frameIdentifier: 13,
        overallFrameIdentifier: 13,
        playerCarIndex,
      },
      {
        tyresWear: [18, 19, 20, 21],
        flWing: 0,
        frWing: 0,
        rearWing: 0,
        floor: 0,
      }
    ),
    now
  );
  clearF1PendingVoiceAlerts('manual', false);
  return now;
}

describe('STARK HF-2026-A — CarStatus (Packet 7) Data Integrity & Fixture Alignment', () => {
  beforeEach(() => {
    resetF1SessionTelemetryState();
    f1TelemetryState.alertsEnabled = true;
    clearF1PendingVoiceAlerts('manual', false);
  });

  it('1. AUD-2026-06: independent UDP fixtures write m_maxGears at +21 and m_drsAllowed at +22 across 2023–2026 with zero src/ imports', () => {
    const layoutsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/f1/fixtures/officialUdpLayouts.ts'),
      'utf8'
    );
    const builderSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/f1/fixtures/udpPacketBuilder.ts'),
      'utf8'
    );
    assert.equal(/\bfrom\s+['"][^'"]*src\//.test(layoutsSrc), false);
    assert.equal(/\bfrom\s+['"][^'"]*src\//.test(builderSrc), false);

    let now = 1_790_000_000_000;
    for (const fmt of [2023, 2024, 2025, 2026] as const) {
      resetF1SessionTelemetryState();
      const layout = getIndependentUdpLayout(fmt);
      assert.equal(layout.carStatus.maxGearsOffset, 21);
      assert.equal(layout.carStatus.drsAllowedOffset, 22);

      const uid = BigInt(8100000 + fmt);
      const playerIdx = layout.maxCars - 1;
      now = seedActiveRaceContext(fmt, uid, playerIdx, now + 1000);

      const pktOn = buildCarStatusPacket(
        fmt,
        {
          sessionUID: uid,
          frameIdentifier: 20,
          overallFrameIdentifier: 20,
          playerCarIndex: playerIdx,
        },
        {
          maxGears: 8,
          drsAllowed: 1,
          vehicleFiaFlags: 1,
        }
      );
      const base = layout.headerSize + playerIdx * layout.carStatus.stride;
      assert.equal(pktOn.readUInt8(base + 21), 8);
      assert.equal(pktOn.readUInt8(base + 22), 1);

      const resOn = processF1UdpPacketBuffer(pktOn, (now += 50));
      assert.equal(resOn.accepted, true);
      assert.equal(f1TelemetryState.drsAllowed, true);
      assert.equal(isF1CarStatusFieldFresh('drsAllowed', now), true);
      assert.equal(resolveF1DrsContextState(now), 'available');
      assert.equal(buildF1TelemetryApiSnapshot(now).drsAllowed, true);

      // maxGears = 1 must NEVER leak into drsAllowed when drsAllowed = 0
      const pktOff = buildCarStatusPacket(
        fmt,
        {
          sessionUID: uid,
          frameIdentifier: 21,
          overallFrameIdentifier: 21,
          playerCarIndex: playerIdx,
        },
        {
          maxGears: 1,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      );
      assert.equal(pktOff.readUInt8(base + 21), 1);
      assert.equal(pktOff.readUInt8(base + 22), 0);

      const resOff = processF1UdpPacketBuffer(pktOff, (now += 50));
      assert.equal(resOff.accepted, true);
      assert.equal(f1TelemetryState.drsAllowed, false);
      assert.equal(isF1CarStatusFieldFresh('drsAllowed', now), true);
      assert.equal(resolveF1DrsContextState(now), 'none');
      assert.equal(buildF1TelemetryApiSnapshot(now).drsAllowed, false);
    }
  });

  it('2. accepts valid UDP 2026 Packet 7 (1445B, 24 cars, playerCarIndex=23) and exposes accurate per-field data across all consumers', () => {
    const uid = 8202026n;
    const playerIdx = 23;
    let now = seedActiveRaceContext(2026, uid, playerIdx, 1_790_010_000_000);

    const pkt = buildCarStatusPacket(
      2026,
      {
        sessionUID: uid,
        frameIdentifier: 25,
        overallFrameIdentifier: 25,
        playerCarIndex: playerIdx,
      },
      {
        fuelMix: 2,
        fuelInTank: 42.3,
        fuelRemainingLaps: 1.75,
        maxGears: 8,
        drsAllowed: 1,
        visualTyreCompound: 17, // MEDIUM
        tyresAgeLaps: 9,
        vehicleFiaFlags: 1,
        ersStoreEnergy: 3_400_000, // 85%
        ersDeployMode: 3, // Overtake
      }
    );
    assert.equal(pkt.length, 1445);

    const res = processF1UdpPacketBuffer(pkt, (now += 50));
    assert.equal(res.accepted, true);
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(
        isF1CarStatusFieldFresh(field, now),
        true,
        `Expected field ${field} to be fresh`
      );
    }
    assert.equal(isF1CarStatusAnyDataFieldFresh(now), true);

    const api = buildF1TelemetryApiSnapshot(now);
    assert.equal(api.fuel.available, true);
    assert.equal(api.fuel.inTankKg, 42.3);
    assert.equal(api.fuel.remainingLaps, 1.75);
    assert.equal(api.fuel.mix, 2);
    assert.equal(api.fuelInTankKg, 42.3);
    assert.equal(api.fuelRemainingLaps, 1.75);
    assert.equal(api.fuelMix, 2);
    assert.equal(api.ers.available, true);
    assert.equal(api.ers.batteryPct, 85);
    assert.equal(api.ers.deployMode, 3);
    assert.equal(api.ersBatteryPct, 85);
    assert.equal(api.ersDeployMode, 3);
    assert.equal(api.drsAllowed, true);
    assert.equal(api.tyres.visualCompound, 'MEDIUM');
    assert.equal(api.tyres.visualLabelPt, 'Médio');
    assert.equal(api.tyres.ageLaps, 9);

    const facts = buildF1StrategicFacts(now);
    assert.equal(facts.freshness.carStatus, true);
    assert.equal(facts.fuel.available, true);
    assert.equal(facts.fuel.fuelInTankKg, 42.3);
    assert.equal(facts.fuel.fuelMarginLaps, 1.75);
    assert.equal(facts.ers.fresh, true);
    assert.equal(facts.ers.batteryPct, 85);
    assert.equal(facts.ers.deployMode, 3);
    assert.equal(facts.ers.deployLabelPt, 'Ultrapassagem');
    assert.equal(facts.mechanical.tyresAgeLaps, 9);
    assert.equal(facts.mechanical.visualTyreLabelPt, 'Médio');
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');

    const llmCtx = buildLiveF1FreshContextBlockForLlm(now);
    assert.match(llmCtx, /DRS Permitido = DISPONÍVEL/);
    assert.match(llmCtx, /Composto = Médio \(9 voltas\)/);
    assert.match(llmCtx, /Combustível Físico = 42\.3 kg/);
    assert.match(llmCtx, /Bateria ERS = 85% \(Modo 3 \(Ultrapassagem\)\)/);

    const fuelRadio = matchF1RadioLocalQuery('como esta o combustivel', undefined, now);
    assert.ok(fuelRadio && /42,3 kg/.test(fuelRadio.reply));
    const ersRadio = matchF1RadioLocalQuery('quanto temos de bateria ers', undefined, now);
    assert.ok(ersRadio && /85%/.test(ersRadio.reply));
  });

  it('3. AUD-2026-02: partially invalid Packet 7 keeps valid fields fresh while immediately invalidating corrupt fields without stale retention or fabricated labels', () => {
    const uid = 8202027n;
    let now = seedActiveRaceContext(2026, uid, 0, 1_790_020_000_000);

    // Step 1: Valid baseline Packet 7
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30, playerCarIndex: 0 },
        {
          fuelMix: 2,
          fuelInTank: 42.3,
          fuelRemainingLaps: 1.75,
          drsAllowed: 1,
          visualTyreCompound: 17, // MEDIUM
          tyresAgeLaps: 9,
          vehicleFiaFlags: 1,
          ersStoreEnergy: 3_400_000, // 85%
          ersDeployMode: 3,
        }
      ),
      (now += 50)
    );

    // Step 2: Partially invalid Packet 7 (valid fuelInTank, visualTyreCompound, ersStoreEnergy; invalid fuelRemainingLaps, fuelMix, drsAllowed, tyresAgeLaps, ersDeployMode)
    const partialCorrupt = buildCarStatusPacket(
      2026,
      { sessionUID: uid, frameIdentifier: 31, overallFrameIdentifier: 31, playerCarIndex: 0 },
      {
        fuelMix: 9, // invalid (>3)
        fuelInTank: 41.8, // valid
        fuelRemainingLaps: Number.NaN, // invalid
        drsAllowed: 2, // invalid (not 0|1)
        visualTyreCompound: 18, // valid HARD
        tyresAgeLaps: 250, // invalid (>200)
        vehicleFiaFlags: 1,
        ersStoreEnergy: 2_800_000, // valid 70%
        ersDeployMode: 4, // invalid (>3)
      }
    );
    const res = processF1UdpPacketBuffer(partialCorrupt, (now += 200));
    assert.equal(res.accepted, true);

    // Valid fields remain fresh and updated
    assert.equal(isF1CarStatusFieldFresh('fuelInTank', now), true);
    assert.equal(isF1CarStatusFieldFresh('visualTyreCompound', now), true);
    assert.equal(isF1CarStatusFieldFresh('ersBatteryPct', now), true);
    assert.equal(isF1CarStatusAnyDataFieldFresh(now), true);

    // Invalid fields immediately lose validity (never retain prior values)
    assert.equal(isF1CarStatusFieldFresh('fuelRemainingLaps', now), false);
    assert.equal(isF1CarStatusFieldFresh('fuelMix', now), false);
    assert.equal(isF1CarStatusFieldFresh('drsAllowed', now), false);
    assert.equal(isF1CarStatusFieldFresh('tyresAgeLaps', now), false);
    assert.equal(isF1CarStatusFieldFresh('ersDeployMode', now), false);

    const api = buildF1TelemetryApiSnapshot(now);
    assert.equal(api.fuel.available, true);
    assert.equal(api.fuel.inTankKg, 41.8);
    assert.equal(api.fuel.remainingLaps, null);
    assert.equal(api.fuel.mix, null);
    assert.equal(api.fuelInTankKg, 41.8);
    assert.equal(api.fuelRemainingLaps, null);
    assert.equal(api.fuelMix, null);
    assert.equal(api.drsAllowed, false);
    assert.equal(resolveF1DrsContextState(now), 'none');
    assert.equal(api.tyres.visualCompound, 'HARD');
    assert.equal(api.tyres.visualLabelPt, 'Duro');
    assert.equal(api.tyres.ageLaps, null);
    assert.equal(api.tyresAgeLaps, null);
    assert.equal(api.ers.available, true);
    assert.equal(api.ers.batteryPct, 70);
    assert.equal(api.ers.deployMode, null);
    assert.equal(api.ersDeployMode, null);

    const facts = buildF1StrategicFacts(now);
    assert.equal(facts.fuel.available, false);
    assert.equal(facts.fuel.fuelInTankKg, 41.8);
    assert.equal(facts.fuel.fuelMarginLaps, null);
    assert.equal(facts.ers.fresh, true);
    assert.equal(facts.ers.batteryPct, 70);
    assert.equal(facts.ers.deployMode, null);
    assert.equal(facts.ers.deployLabelPt, 'N/D'); // Must NEVER fabricate 'Médio'
    assert.equal(facts.mechanical.visualTyreLabelPt, 'Duro');
    assert.equal(facts.mechanical.tyresAgeLaps, null);
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');

    const llmCtx = buildLiveF1FreshContextBlockForLlm(now);
    assert.match(llmCtx, /DRS Permitido = N\/D/);
    assert.match(llmCtx, /Composto = Duro \(idade N\/D\)/);
    assert.match(llmCtx, /Combustível Físico = 41\.8 kg/);
    assert.match(llmCtx, /Campo m_fuelRemainingLaps = N\/D voltas/);
    assert.match(llmCtx, /Bateria ERS = 70% \(Modo N\/D\)/);

    const fuelRadio = matchF1RadioLocalQuery('como esta o combustivel', undefined, now);
    assert.ok(fuelRadio && /desatualizados/i.test(fuelRadio.reply));
    assert.ok(!/1,75/.test(fuelRadio.reply));

    const tyresRadio = matchF1RadioLocalQuery('como estao os pneus', undefined, now);
    assert.ok(tyresRadio && !/9 voltas/.test(tyresRadio.reply));
  });

  it('4. AUD-2026-02: totally invalid Packet 7 fields never treat initial zeros as confirmed, never retain stale values, and never trigger false critical alerts', () => {
    // Subcase A: Initial Packet 7 ever with all data fields invalid (NaN, Infinity, -Infinity, out-of-range)
    const uidA = 8202028n;
    let now = seedActiveRaceContext(2026, uidA, 0, 1_790_030_000_000);

    const initialCorrupt = buildCarStatusPacket(
      2026,
      { sessionUID: uidA, frameIdentifier: 40, overallFrameIdentifier: 40, playerCarIndex: 0 },
      {
        fuelMix: 99,
        fuelInTank: Number.NaN,
        fuelRemainingLaps: Number.NEGATIVE_INFINITY,
        drsAllowed: 2,
        visualTyreCompound: 255,
        tyresAgeLaps: 255,
        vehicleFiaFlags: 1,
        ersStoreEnergy: Number.POSITIVE_INFINITY,
        ersDeployMode: 255,
      }
    );
    const resInit = processF1UdpPacketBuffer(initialCorrupt, (now += 50));
    assert.equal(resInit.accepted, true);

    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, now), false, `Initial corrupt field ${field} must be invalid`);
    }
    assert.equal(isF1CarStatusAnyDataFieldFresh(now), false);

    const apiInit = buildF1TelemetryApiSnapshot(now);
    assert.equal(apiInit.fuel.available, false);
    assert.equal(apiInit.fuel.inTankKg, null);
    assert.equal(apiInit.fuel.remainingLaps, null);
    assert.equal(apiInit.fuel.mix, null);
    assert.equal(apiInit.ers.available, false);
    assert.equal(apiInit.ers.batteryPct, null);
    assert.equal(apiInit.ers.deployMode, null);
    assert.equal(apiInit.tyres.visualCompound, null);
    assert.equal(apiInit.tyres.visualLabelPt, null);
    assert.equal(apiInit.tyres.ageLaps, null);
    assert.equal(apiInit.drsAllowed, false);

    const factsInit = buildF1StrategicFacts(now);
    assert.equal(factsInit.freshness.carStatus, false);
    assert.equal(factsInit.fuel.available, false);
    assert.equal(factsInit.fuel.fuelInTankKg, null);
    assert.equal(factsInit.fuel.fuelMarginLaps, null);
    assert.equal(factsInit.ers.fresh, false);
    assert.equal(factsInit.ers.batteryPct, null);
    assert.equal(factsInit.ers.deployMode, null);
    assert.equal(factsInit.ers.deployLabelPt, 'N/D');
    assert.equal(factsInit.mechanical.visualTyreLabelPt, 'N/D');
    assert.equal(factsInit.mechanical.tyresAgeLaps, null);
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');
    assert.equal(f1TelemetryState.mechanicalUrgencyLevel, 'normal');
    assert.equal(f1TelemetryState.pendingVoiceAlerts.length, 0);
    assert.match(
      buildLiveF1FreshContextBlockForLlm(now),
      /\[Packet 7 CarStatus: SEM DADOS FRESCOS\]/
    );

    // Subcase B: Valid Packet 7 followed 200ms and 10_000ms later by totally corrupt Packet 7 (repro 3A)
    const uidB = 8202029n;
    now = seedActiveRaceContext(2026, uidB, 0, now + 20_000);
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uidB, frameIdentifier: 50, overallFrameIdentifier: 50, playerCarIndex: 0 },
        {
          fuelMix: 2,
          fuelInTank: 42.3,
          fuelRemainingLaps: 1.75,
          drsAllowed: 1,
          visualTyreCompound: 17,
          tyresAgeLaps: 9,
          vehicleFiaFlags: 1,
          ersStoreEnergy: 3_400_000,
          ersDeployMode: 3,
        }
      ),
      (now += 50)
    );
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.inTankKg, 42.3);
    assert.equal(buildF1TelemetryApiSnapshot(now).drsAllowed, true);

    for (const [frame, deltaMs] of [
      [51, 200],
      [52, 10_000],
    ] as const) {
      const corruptAfterValid = buildCarStatusPacket(
        2026,
        { sessionUID: uidB, frameIdentifier: frame, overallFrameIdentifier: frame, playerCarIndex: 0 },
        {
          fuelMix: 99,
          fuelInTank: -5.0, // out of range (< 0)
          fuelRemainingLaps: 999.0, // out of range (> 150)
          drsAllowed: 7,
          visualTyreCompound: 255,
          tyresAgeLaps: 255,
          vehicleFiaFlags: 1,
          ersStoreEnergy: 9_999_999, // out of range (> 4.5M)
          ersDeployMode: 4,
        }
      );
      processF1UdpPacketBuffer(corruptAfterValid, (now += deltaMs));
      for (const field of ALL_CAR_STATUS_FIELDS) {
        assert.equal(isF1CarStatusFieldFresh(field, now), false, `Stale field ${field} must not survive corrupt packet`);
      }
      const apiAfter = buildF1TelemetryApiSnapshot(now);
      assert.equal(apiAfter.fuel.available, false);
      assert.equal(apiAfter.fuel.inTankKg, null);
      assert.equal(apiAfter.fuel.remainingLaps, null);
      assert.equal(apiAfter.ers.available, false);
      assert.equal(apiAfter.ers.batteryPct, null);
      assert.equal(apiAfter.ers.deployMode, null);
      assert.equal(apiAfter.drsAllowed, false);
      assert.equal(apiAfter.tyres.visualCompound, null);
      assert.equal(apiAfter.tyres.ageLaps, null);
      assert.equal(resolveF1DrsContextState(now), 'none');
      assert.equal(buildF1StrategicFacts(now).freshness.carStatus, false);
      assert.equal(buildF1StrategicFacts(now).ers.deployLabelPt, 'N/D');
    }

    // Subcase C: Invalid ersDeployMode=255 with 16% ERS must NOT trigger priority-2 high-deploy alert
    clearF1PendingVoiceAlerts('manual', false);
    const pktInvalidDeploy = buildCarStatusPacket(
      2026,
      { sessionUID: uidB, frameIdentifier: 53, overallFrameIdentifier: 53, playerCarIndex: 0 },
      {
        fuelInTank: 30,
        fuelRemainingLaps: 2.0,
        drsAllowed: 0,
        visualTyreCompound: 17,
        tyresAgeLaps: 5,
        vehicleFiaFlags: 1,
        ersStoreEnergy: 640_000, // 16% (> 14%, < 18%)
        ersDeployMode: 255, // invalid
      }
    );
    processF1UdpPacketBuffer(pktInvalidDeploy, (now += 60_000));
    assert.equal(isF1CarStatusFieldFresh('ersBatteryPct', now), true);
    assert.equal(isF1CarStatusFieldFresh('ersDeployMode', now), false);
    assert.equal(f1TelemetryState.pendingVoiceAlerts.length, 0);
    assert.equal(buildF1StrategicFacts(now).ers.deployLabelPt, 'N/D');
  });

  it('5. AUD-2026-02: distinguishes legitimate zero values from missing/invalid data across all Packet 7 fields', () => {
    const uid = 8202030n;
    let now = seedActiveRaceContext(2026, uid, 0, 1_790_040_000_000);

    const zeroPkt = buildCarStatusPacket(
      2026,
      { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60, playerCarIndex: 0 },
      {
        fuelMix: 0, // Lean
        fuelInTank: 0.0,
        fuelRemainingLaps: 0.0,
        drsAllowed: 0,
        visualTyreCompound: 16, // SOFT
        tyresAgeLaps: 0,
        vehicleFiaFlags: 1,
        ersStoreEnergy: 0.0, // 0%
        ersDeployMode: 0, // Desativado
      }
    );
    const res = processF1UdpPacketBuffer(zeroPkt, (now += 50));
    assert.equal(res.accepted, true);

    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(
        isF1CarStatusFieldFresh(field, now),
        true,
        `Legitimate zero field ${field} must be valid and fresh`
      );
    }

    const api = buildF1TelemetryApiSnapshot(now);
    assert.equal(api.fuel.available, true);
    assert.equal(api.fuel.inTankKg, 0);
    assert.equal(api.fuel.remainingLaps, 0);
    assert.equal(api.fuel.mix, 0);
    assert.equal(api.ers.available, true);
    assert.equal(api.ers.batteryPct, 0);
    assert.equal(api.ers.deployMode, 0);
    assert.equal(api.tyres.visualCompound, 'SOFT');
    assert.equal(api.tyres.ageLaps, 0);
    assert.equal(api.drsAllowed, false);

    const facts = buildF1StrategicFacts(now);
    assert.equal(facts.fuel.available, true);
    assert.equal(facts.fuel.fuelInTankKg, 0);
    assert.equal(facts.fuel.fuelMarginLaps, 0);
    assert.equal(facts.fuel.marginKind, 'zero');
    assert.equal(facts.ers.fresh, true);
    assert.equal(facts.ers.batteryPct, 0);
    assert.equal(facts.ers.deployMode, 0);
    assert.equal(facts.ers.deployLabelPt, 'Desativado');
    assert.equal(facts.mechanical.tyresAgeLaps, 0);

    // Genuine confirmed 0.0 laps remaining IS mechanically critical (< 0.4)
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'critical');
  });

  it('6. AUD-2026-02: evaluates mechanical urgency strictly AFTER reading and validating Packet 7 fields (no premature critical on first healthy packet)', () => {
    const uid = 8202031n;
    let now = seedActiveRaceContext(2026, uid, 0, 1_790_050_000_000, 6);

    assert.equal(f1TelemetryState.hasCarStatusPacket, false);
    assert.equal(f1TelemetryState.fuelRemainingLaps, 0);
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');

    const healthyFirstP7 = buildCarStatusPacket(
      2026,
      { sessionUID: uid, frameIdentifier: 70, overallFrameIdentifier: 70, playerCarIndex: 0 },
      {
        fuelInTank: 38.0,
        fuelRemainingLaps: 2.5,
        drsAllowed: 0,
        visualTyreCompound: 17,
        tyresAgeLaps: 4,
        vehicleFiaFlags: 1,
        ersStoreEnergy: 3_000_000,
        ersDeployMode: 1,
      }
    );
    processF1UdpPacketBuffer(healthyFirstP7, (now += 50));

    assert.equal(f1TelemetryState.mechanicalUrgencyLevel, 'normal');
    assert.notEqual(f1TelemetryState.urgencyLevel, 'critical');
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');
  });

  it('7. AUD-2026-02: expires Packet 7 per-field validity after TTL and recovers cleanly on subsequent valid Packet 7', () => {
    const uid = 8202032n;
    let now = seedActiveRaceContext(2026, uid, 0, 1_790_060_000_000);

    const tValid = now + 50;
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 80, overallFrameIdentifier: 80, playerCarIndex: 0 },
        {
          fuelMix: 1,
          fuelInTank: 35.0,
          fuelRemainingLaps: 0.2, // critical while fresh
          drsAllowed: 1,
          visualTyreCompound: 16,
          tyresAgeLaps: 6,
          vehicleFiaFlags: 1,
          ersStoreEnergy: 2_000_000,
          ersDeployMode: 2,
        }
      ),
      tValid
    );

    // Just before TTL expiration
    const tStillFresh = tValid + F1_CATEGORY_DEFAULT_MAX_AGE_MS - 1;
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, tStillFresh), true);
    }
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, tStillFresh), 'critical');

    // Past TTL expiration
    const tExpired = tValid + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 1;
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, tExpired), false);
    }
    assert.equal(isF1CarStatusAnyDataFieldFresh(tExpired), false);
    const apiExp = buildF1TelemetryApiSnapshot(tExpired);
    assert.equal(apiExp.fuel.available, false);
    assert.equal(apiExp.fuel.inTankKg, null);
    assert.equal(apiExp.fuel.remainingLaps, null);
    assert.equal(apiExp.ers.available, false);
    assert.equal(apiExp.ers.batteryPct, null);
    assert.equal(apiExp.tyres.visualCompound, null);
    assert.equal(apiExp.tyres.ageLaps, null);
    assert.equal(apiExp.drsAllowed, false);
    assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, tExpired), 'normal');
    assert.equal(buildF1StrategicFacts(tExpired).freshness.carStatus, false);

    // Corrupt packet followed by clean recovery packet
    const tCorrupt = tExpired + 100;
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 81, overallFrameIdentifier: 81, playerCarIndex: 0 },
        {
          fuelInTank: Number.NaN,
          fuelRemainingLaps: Number.NaN,
          drsAllowed: 9,
          visualTyreCompound: 255,
          tyresAgeLaps: 255,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 9,
          fuelMix: 9,
          vehicleFiaFlags: 1,
        }
      ),
      tCorrupt
    );
    assert.equal(isF1CarStatusAnyDataFieldFresh(tCorrupt), false);

    const tRecover = tCorrupt + 100;
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 82, overallFrameIdentifier: 82, playerCarIndex: 0 },
        {
          fuelMix: 1,
          fuelInTank: 31.4,
          fuelRemainingLaps: 1.45,
          drsAllowed: 1,
          visualTyreCompound: 18, // HARD
          tyresAgeLaps: 12,
          vehicleFiaFlags: 1,
          ersStoreEnergy: 3_600_000, // 90%
          ersDeployMode: 1, // Médio
        }
      ),
      tRecover
    );

    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, tRecover), true);
    }
    const apiRec = buildF1TelemetryApiSnapshot(tRecover);
    assert.equal(apiRec.fuel.available, true);
    assert.equal(apiRec.fuel.inTankKg, 31.4);
    assert.equal(apiRec.fuel.remainingLaps, 1.45);
    assert.equal(apiRec.ers.batteryPct, 90);
    assert.equal(apiRec.ers.deployMode, 1);
    assert.equal(apiRec.tyres.visualCompound, 'HARD');
    assert.equal(apiRec.tyres.ageLaps, 12);
    assert.equal(apiRec.drsAllowed, true);
    assert.equal(evaluateF1StintAdvisorForState(f1TelemetryState, tRecover).ers.kind !== 'UNAVAILABLE', true);
  });

  it('8. AUD-2026-02: invalidates Packet 7 field validity cleanly on session change, playerCarIndex change, format change, and Flashback (FLBK)', () => {
    const uid1 = 8202040n;
    let now = seedActiveRaceContext(2026, uid1, 0, 1_790_070_000_000);

    const sendValidP7 = (
      fmt: TestUdpFormatYear,
      uid: bigint,
      frame: number,
      overallFrame: number,
      playerIdx: number,
      ts: number,
      fuelKg = 40.0
    ) =>
      processF1UdpPacketBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: overallFrame, playerCarIndex: playerIdx },
          {
            fuelMix: 1,
            fuelInTank: fuelKg,
            fuelRemainingLaps: 2.0,
            drsAllowed: 1,
            visualTyreCompound: 17,
            tyresAgeLaps: 5,
            vehicleFiaFlags: 1,
            ersStoreEnergy: 3_200_000,
            ersDeployMode: 2,
          }
        ),
        ts
      );

    // 1) Flashback (FLBK)
    sendValidP7(2026, uid1, 100, 100, 0, (now += 50), 40.0);
    assert.equal(isF1CarStatusFieldFresh('fuelInTank', now), true);

    const flbk = buildEventPacket(
      2026,
      { sessionUID: uid1, frameIdentifier: 101, overallFrameIdentifier: 101, playerCarIndex: 0 },
      'FLBK',
      { flashbackFrameIdentifier: 90, flashbackSessionTime: 50.0 }
    );
    const flbkRes = processF1UdpPacketBuffer(flbk, (now += 50));
    assert.equal(flbkRes.accepted, true);
    assert.equal(f1TelemetryState.carStatusInvalidatedByFlashback, true);
    assert.equal(isF1PacketCategoryFresh('carStatus', now), false);
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, now), false);
    }
    const apiFlbk = buildF1TelemetryApiSnapshot(now);
    assert.equal(apiFlbk.fuel.available, false);
    assert.equal(apiFlbk.ers.available, false);
    assert.equal(apiFlbk.drsAllowed, false);
    assert.equal(apiFlbk.tyres.visualCompound, null);
    assert.equal(buildF1StrategicFacts(now).freshness.carStatus, false);

    // Post-Flashback Packet 7 (rewound frameIdentifier=95, monotonic overallFrameIdentifier=102)
    // recovers CarStatus fields while preserving DEF-04 raceStateInvalidatedByFlashback
    const postFlbkP7 = sendValidP7(2026, uid1, 95, 102, 0, (now += 50), 41.2);
    assert.equal(postFlbkP7.accepted, true);
    assert.equal(f1TelemetryState.carStatusInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, true);
    assert.equal(isF1CarStatusFieldFresh('fuelInTank', now), true);
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.inTankKg, 41.2);

    // 2) Player car change (playerCarIndex 0 -> 5)
    processF1UdpPacketBuffer(
      buildLapDataPacket(
        2026,
        { sessionUID: uid1, frameIdentifier: 96, overallFrameIdentifier: 105, playerCarIndex: 5 },
        [{ carIndex: 5, carPosition: 7, currentLapNum: 5, pitStatus: 0, driverStatus: 4, resultStatus: 2 }]
      ),
      (now += 50)
    );
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, now), false);
    }
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.available, false);

    // Recover for car 5
    sendValidP7(2026, uid1, 97, 106, 5, (now += 50), 29.5);
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.inTankKg, 29.5);

    // 3) Format change (2026 -> 2025)
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid1, frameIdentifier: 98, overallFrameIdentifier: 108, playerCarIndex: 5 },
        { sessionType: 15, totalLaps: 20, trackId: 11, trackLengthM: 5793 }
      ),
      (now += 50)
    );
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, now), false);
    }
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.available, false);

    // Recover in 2025
    sendValidP7(2025, uid1, 99, 109, 5, (now += 50), 28.0);
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.inTankKg, 28.0);

    // 4) Session UID change
    const uid2 = 8202041n;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uid2, frameIdentifier: 1, overallFrameIdentifier: 1, playerCarIndex: 0 },
        { sessionType: 15, totalLaps: 14, trackId: 42, trackLengthM: 5278 }
      ),
      (now += 50)
    );
    for (const field of ALL_CAR_STATUS_FIELDS) {
      assert.equal(isF1CarStatusFieldFresh(field, now), false);
    }
    assert.equal(buildF1TelemetryApiSnapshot(now).fuel.available, false);
    assert.equal(buildF1TelemetryApiSnapshot(now).ers.available, false);
  });

  it('9. preserves defensive Red Flag (vehicleFiaFlags === 4) across UDP 2023–2026 even when Packet 7 data fields are corrupt/invalid', () => {
    let now = 1_790_080_000_000;

    for (const fmt of [2023, 2024, 2025, 2026] as const) {
      resetF1SessionTelemetryState();
      f1TelemetryState.alertsEnabled = true;
      const uid = BigInt(8300000 + fmt);
      now = seedActiveRaceContext(fmt, uid, 0, now + 1000);

      const redFlagCorruptData = buildCarStatusPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 120, overallFrameIdentifier: 120, playerCarIndex: 0 },
        {
          fuelMix: 99,
          fuelInTank: Number.NaN,
          fuelRemainingLaps: Number.POSITIVE_INFINITY,
          drsAllowed: 2,
          visualTyreCompound: 255,
          tyresAgeLaps: 255,
          vehicleFiaFlags: 4, // RED FLAG
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 99,
        }
      );

      const res = processF1UdpPacketBuffer(redFlagCorruptData, (now += 50));
      assert.equal(res.accepted, true);
      assert.equal(f1TelemetryState.vehicleFiaFlags, 4);
      assert.equal(f1TelemetryState.vehicleRedFlagObserved, true);
      assert.equal(evaluateF1RaceControlState(f1TelemetryState, now), 'RED_FLAG');
      assert.ok(
        f1TelemetryState.pendingVoiceAlerts.some((a) =>
          /bandeira vermelha/i.test(a.text)
        ),
        `Format ${fmt} must still emit defensive Red Flag alert`
      );

      // While data fields remain strictly invalid & unfabricated
      assert.equal(isF1CarStatusAnyDataFieldFresh(now), false);
      const api = buildF1TelemetryApiSnapshot(now);
      assert.equal(api.vehicleFiaFlag, 4);
      assert.equal(api.redFlagActive, true);
      assert.equal(api.fuel.available, false);
      assert.equal(api.ers.available, false);
      assert.equal(api.drsAllowed, false);
      assert.equal(evaluateF1MechanicalUrgency(f1TelemetryState, now), 'normal');
    }
  });
});
