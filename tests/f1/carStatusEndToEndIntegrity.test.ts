/**
 * STARK HF-2026-A.1 — CarStatus (Packet 7) End-to-End Integrity
 * (UDP -> Engine -> API -> HUD -> Overlay -> Radio)
 *
 * Verifies per-field validity propagation for partially invalid Packet 7 payloads,
 * distinguishing unavailable values (null / false / -- / N/D) from legitimate zeros (0),
 * clean recovery on valid data, residual CarStatus radio consumers, and static worker contract.
 *
 * ZERO real PowerShell worker launches.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSessionPacket,
  buildLapDataPacket,
  buildCarTelemetryPacket,
  buildCarStatusPacket,
} from './fixtures/udpPacketBuilder';
import {
  f1TelemetryState,
  resetF1SessionTelemetryState,
  processF1UdpPacketBuffer,
  buildF1TelemetryApiSnapshot,
  isF1CarStatusFieldFresh,
  isF1PacketCategoryFresh,
  matchF1RadioLocalQuery,
  clearF1PendingVoiceAlerts,
  F1_CATEGORY_DEFAULT_MAX_AGE_MS,
} from '../../src/server/f1TelemetryEngine';
import {
  buildReadOnlyF1OverlayTelemetrySnapshot,
} from '../../src/server/f1OverlayEngine';
import {
  resolveF1FuelDisplay,
  resolveF1ErsDisplay,
  type F1ClientTelemetryData,
} from '../../src/components/F1TelemetryHudPanel';

type TestUdpFormatYear = 2023 | 2024 | 2025 | 2026;

function writeLapDeltas2026(
  buf: Buffer,
  carIndex: number,
  aheadMs: number,
  leaderMs: number
) {
  const cBase = 29 + carIndex * 57; // UDP 2026 header=29, LapData stride=57
  buf.writeUInt16LE(aheadMs % 60000, cBase + 14);
  buf.writeUInt8(Math.floor(aheadMs / 60000), cBase + 16);
  buf.writeUInt16LE(leaderMs % 60000, cBase + 17);
  buf.writeUInt8(Math.floor(leaderMs / 60000), cBase + 19);
}

function seedRaceSession(
  format: TestUdpFormatYear,
  uid: bigint,
  nowMs: number,
  options?: {
    sessionType?: number;
    playerPosition?: number;
    gapBehindMs?: number;
  }
) {
  const sessionType = options?.sessionType ?? 15; // Race
  const playerPos = options?.playerPosition ?? 2;
  const gapBehindMs = options?.gapBehindMs ?? 500;

  processF1UdpPacketBuffer(
    buildSessionPacket(
      format,
      { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
      { sessionType, totalLaps: 20, trackId: 3, safetyCarStatus: 0 }
    ),
    nowMs
  );

  const lapBuf = buildLapDataPacket(
    format,
    { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 },
    [
      {
        carIndex: 0,
        carPosition: playerPos,
        currentLapNum: 5,
        driverStatus: 1,
        pitStatus: 0,
      },
      {
        carIndex: 1,
        carPosition: playerPos === 1 ? 2 : 1,
        currentLapNum: 5,
        driverStatus: 1,
        pitStatus: 0,
      },
      {
        carIndex: 2,
        carPosition: 3,
        currentLapNum: 5,
        driverStatus: 1,
        pitStatus: 0,
      },
    ]
  );
  if (format === 2026) {
    if (playerPos === 2) {
      writeLapDeltas2026(lapBuf, 0, 850, 850);
      writeLapDeltas2026(lapBuf, 2, gapBehindMs, 850 + gapBehindMs);
    } else if (playerPos === 1) {
      writeLapDeltas2026(lapBuf, 1, gapBehindMs, gapBehindMs);
      writeLapDeltas2026(lapBuf, 2, 1400, gapBehindMs + 1400);
    }
  }
  processF1UdpPacketBuffer(lapBuf, nowMs + 10);

  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(
      format,
      { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 },
      { speedKmh: 288, gear: 7, engineRpm: 11200, drs: 0 }
    ),
    nowMs + 15
  );
}

describe('STARK HF-2026-A.1 — CarStatus End-to-End Integrity (UDP -> API -> HUD -> Overlay -> Radio)', () => {
  beforeEach(() => {
    resetF1SessionTelemetryState();
    clearF1PendingVoiceAlerts();
  });

  it('reproduces and fixes the exact UDP 2026 partially invalid Packet 7 propagation across API, Overlay, HUD, and Radio', () => {
    const uid = 9920261001n;
    const now = 5_000_000;
    seedRaceSession(2026, uid, now);

    // Exact confirmed regression payload from independent audit
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 41.8,
          fuelRemainingLaps: Number.NaN,
          fuelMix: 9,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 1,
          visualTyreCompound: 18, // HARD / Duro
          tyresAgeLaps: 250, // invalid (> 200)
          drsAllowed: 1,
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    const checkMs = now + 30;
    const api = buildF1TelemetryApiSnapshot(checkMs);
    const overlay = buildReadOnlyF1OverlayTelemetrySnapshot(checkMs);
    const hudFuel = resolveF1FuelDisplay(api as unknown as F1ClientTelemetryData);
    const hudErs = resolveF1ErsDisplay(api as unknown as F1ClientTelemetryData);

    // 1. API integrity
    assert.equal(api.fuel.available, true);
    assert.equal(api.fuel.inTankKg, 41.8);
    assert.equal(api.fuel.remainingLaps, null);
    assert.equal(api.fuel.mix, null);
    assert.equal(api.ers.available, true);
    assert.equal(api.ers.batteryPct, null);
    assert.equal(api.ers.deployMode, 1);
    assert.equal(api.tyres.visualCompound, 'HARD');
    assert.equal(api.tyres.visualLabelPt, 'Duro');
    assert.equal(api.tyres.ageLaps, null);
    assert.equal(api.drsAllowed, true);
    assert.equal(api.drsAllowedAvailable, true);

    // 2. Overlay snapshot integrity (NO null-to-zero coercion!)
    assert.equal(overlay.active, true);
    assert.equal(overlay.fuelAvailable, true);
    assert.equal(overlay.fuelInTankAvailable, true);
    assert.equal(overlay.fuelInTankKg, 41.8);
    assert.equal(overlay.fuelRemainingLapsAvailable, false);
    assert.equal(overlay.fuelRemainingLaps, null);
    assert.equal(overlay.fuelMixAvailable, false);
    assert.equal(overlay.fuelMix, null);

    assert.equal(overlay.ersAvailable, true);
    assert.equal(overlay.ersBatteryAvailable, false);
    assert.equal(overlay.ersBatteryPct, null);
    assert.equal(overlay.ersDeployModeAvailable, true);
    assert.equal(overlay.ersDeployMode, 1);

    assert.equal(overlay.tyresCompoundAvailable, true);
    assert.equal(overlay.visualTyreCompound, 'HARD');
    assert.equal(overlay.visualTyreLabelPt, 'Duro');
    assert.equal(overlay.tyresAgeAvailable, false);
    assert.equal(overlay.tyresAgeLaps, null);

    assert.equal(overlay.drsAllowedAvailable, true);
    assert.equal(overlay.drsAllowed, true);

    // 3. HUD resolvers preserve valid fields while marking unconfirmed fields -- / N/D
    assert.equal(hudFuel.available, true);
    assert.equal(hudFuel.tankKgText, '41,8 kg');
    assert.equal(hudFuel.secondaryValueText, '--');
    assert.equal(hudFuel.statusLabelPt, 'MARGEM N/D');

    assert.equal(hudErs.available, false);
    assert.equal(hudErs.pct, null);
    assert.equal(hudErs.pctText, '--%');
    assert.equal(hudErs.modeText, 'MÉDIO');
    assert.equal(hudErs.barWidthPct, 0);

    // 4. Radio ERS query refuses stale/invalid battery (never invents 0%)
    const ersRadio = matchF1RadioLocalQuery(
      'como está a bateria ers',
      (t) => t,
      checkMs
    );
    assert.ok(ersRadio);
    assert.doesNotMatch(ersRadio.reply, /\b0%/);
    assert.match(ersRadio.reply, /desatualizados|aguardar/i);
  });

  it('handles reverse & mixed partial invalidations and decouples drsAllowed from ersAvailable', () => {
    const uid = 9920261002n;
    const now = 5_100_000;
    seedRaceSession(2026, uid, now);

    // Subcase A: valid fuelRemainingLaps + invalid fuelInTank; valid ersBattery + invalid ersDeployMode;
    // valid tyresAgeLaps + invalid compound; invalid drsAllowed
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: Number.NaN,
          fuelRemainingLaps: 1.65,
          fuelMix: 2,
          ersStoreEnergy: 2_800_000, // 70%
          ersDeployMode: 9, // invalid (> 3)
          visualTyreCompound: 255, // invalid
          tyresAgeLaps: 7,
          drsAllowed: 9, // invalid (not 0 or 1)
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    const apiA = buildF1TelemetryApiSnapshot(now + 30);
    const ovA = buildReadOnlyF1OverlayTelemetrySnapshot(now + 30);
    const hudFuelA = resolveF1FuelDisplay(apiA as unknown as F1ClientTelemetryData);
    const hudErsA = resolveF1ErsDisplay(apiA as unknown as F1ClientTelemetryData);

    assert.equal(ovA.fuelAvailable, true);
    assert.equal(ovA.fuelInTankAvailable, false);
    assert.equal(ovA.fuelInTankKg, null);
    assert.equal(ovA.fuelRemainingLapsAvailable, true);
    assert.equal(ovA.fuelRemainingLaps, 1.65);
    assert.equal(ovA.fuelMixAvailable, true);
    assert.equal(ovA.fuelMix, 2);

    assert.equal(hudFuelA.available, true);
    assert.equal(hudFuelA.tankKgText, '-- kg');
    assert.equal(hudFuelA.secondaryValueText, '+1,65 V');

    assert.equal(ovA.ersAvailable, true);
    assert.equal(ovA.ersBatteryAvailable, true);
    assert.equal(ovA.ersBatteryPct, 70);
    assert.equal(ovA.ersDeployModeAvailable, false);
    assert.equal(ovA.ersDeployMode, null);

    assert.equal(hudErsA.available, true);
    assert.equal(hudErsA.pct, 70);
    assert.equal(hudErsA.pctText, '70%');
    assert.equal(hudErsA.modeText, 'N/D');

    assert.equal(ovA.tyresCompoundAvailable, false);
    assert.equal(ovA.visualTyreCompound, '');
    assert.equal(ovA.tyresAgeAvailable, true);
    assert.equal(ovA.tyresAgeLaps, 7);

    assert.equal(ovA.drsAllowedAvailable, false);
    assert.equal(ovA.drsAllowed, false);
    assert.equal(apiA.drsAllowedAvailable, false);

    // Subcase B: BOTH ERS fields invalid (ersAvailable = false) while drsAllowed = 1 (valid!)
    resetF1SessionTelemetryState();
    seedRaceSession(2026, uid + 1n, now + 1000);
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid + 1n, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: Number.NaN,
          fuelRemainingLaps: Number.NaN,
          fuelMix: 9,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 9,
          visualTyreCompound: 255,
          tyresAgeLaps: 255,
          drsAllowed: 1,
          vehicleFiaFlags: 1,
        }
      ),
      now + 1020
    );

    const ovB = buildReadOnlyF1OverlayTelemetrySnapshot(now + 1030);
    assert.equal(ovB.ersAvailable, false);
    assert.equal(ovB.ersBatteryPct, null);
    assert.equal(ovB.ersDeployMode, null);
    assert.equal(ovB.fuelAvailable, false);
    assert.equal(ovB.fuelInTankKg, null);
    assert.equal(ovB.fuelRemainingLaps, null);
    assert.equal(ovB.tyresAgeLaps, null);
    // drsAllowed MUST NOT be blocked by ersAvailable = false
    assert.equal(ovB.drsAllowedAvailable, true);
    assert.equal(ovB.drsAllowed, true);

    // Subcase C: Qualifying (timed session) with valid tank & NaN remainingLaps
    resetF1SessionTelemetryState();
    seedRaceSession(2026, uid + 2n, now + 2000, { sessionType: 5 });
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid + 2n, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 6.2,
          fuelRemainingLaps: Number.NaN,
          fuelMix: 1,
          ersStoreEnergy: 4_000_000,
          ersDeployMode: 2,
          visualTyreCompound: 16,
          tyresAgeLaps: 0,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      ),
      now + 2020
    );
    const apiC = buildF1TelemetryApiSnapshot(now + 2030);
    const hudFuelC = resolveF1FuelDisplay(apiC as unknown as F1ClientTelemetryData);
    assert.equal(hudFuelC.available, true);
    assert.equal(hudFuelC.tankKgText, '6,2 kg');
    assert.equal(hudFuelC.secondaryValueText, '--');
    assert.equal(hudFuelC.secondaryLabelPt, 'ESTIMATIVA SAÍDA');
  });

  it('preserves legitimate zeros end-to-end across API, Overlay, and HUD without confusing them with unavailable', () => {
    const uid = 9920261003n;
    const now = 5_200_000;
    seedRaceSession(2026, uid, now);

    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 0.0,
          fuelRemainingLaps: 0.0,
          fuelMix: 0, // Lean
          ersStoreEnergy: 0.0, // 0%
          ersDeployMode: 0, // OFF
          visualTyreCompound: 16, // SOFT / Macio
          tyresAgeLaps: 0, // brand new tyres
          drsAllowed: 0, // confirmed OFF
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    const checkMs = now + 30;
    const api = buildF1TelemetryApiSnapshot(checkMs);
    const overlay = buildReadOnlyF1OverlayTelemetrySnapshot(checkMs);
    const hudFuel = resolveF1FuelDisplay(api as unknown as F1ClientTelemetryData);
    const hudErs = resolveF1ErsDisplay(api as unknown as F1ClientTelemetryData);

    // Overlay preserves every legitimate zero and marks every field available
    assert.equal(overlay.fuelAvailable, true);
    assert.equal(overlay.fuelInTankAvailable, true);
    assert.equal(overlay.fuelInTankKg, 0);
    assert.equal(overlay.fuelRemainingLapsAvailable, true);
    assert.equal(overlay.fuelRemainingLaps, 0);
    assert.equal(overlay.fuelMixAvailable, true);
    assert.equal(overlay.fuelMix, 0);

    assert.equal(overlay.ersAvailable, true);
    assert.equal(overlay.ersBatteryAvailable, true);
    assert.equal(overlay.ersBatteryPct, 0);
    assert.equal(overlay.ersDeployModeAvailable, true);
    assert.equal(overlay.ersDeployMode, 0);

    assert.equal(overlay.tyresCompoundAvailable, true);
    assert.equal(overlay.visualTyreCompound, 'SOFT');
    assert.equal(overlay.tyresAgeAvailable, true);
    assert.equal(overlay.tyresAgeLaps, 0);

    assert.equal(overlay.drsAllowedAvailable, true);
    assert.equal(overlay.drsAllowed, false);

    // HUD renders legitimate zeros (never -- or INDISPONÍVEL)
    assert.equal(hudFuel.available, true);
    assert.equal(hudFuel.tankKgText, '0,0 kg');
    assert.equal(hudFuel.secondaryValueText, '+0,00 V');

    assert.equal(hudErs.available, true);
    assert.equal(hudErs.pct, 0);
    assert.equal(hudErs.pctText, '0%');
    assert.equal(hudErs.modeText, 'OFF');
    assert.equal(hudErs.barWidthPct, 0);
  });

  it('recovers cleanly across API, Overlay, HUD, and Radio when valid Packet 7 arrives after partial invalidation', () => {
    const uid = 9920261004n;
    const now = 5_300_000;
    seedRaceSession(2026, uid, now);

    // Step 1: partially invalid Packet 7
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 41.8,
          fuelRemainingLaps: Number.NaN,
          fuelMix: 9,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 1,
          visualTyreCompound: 18,
          tyresAgeLaps: 250,
          drsAllowed: 9,
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    const ovBefore = buildReadOnlyF1OverlayTelemetrySnapshot(now + 30);
    assert.equal(ovBefore.fuelRemainingLaps, null);
    assert.equal(ovBefore.ersBatteryPct, null);
    assert.equal(ovBefore.tyresAgeLaps, null);
    assert.equal(ovBefore.drsAllowedAvailable, false);

    // Step 2: valid Packet 7 arrives -> full clean recovery
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 },
        {
          fuelInTank: 38.4,
          fuelRemainingLaps: 1.35,
          fuelMix: 1,
          ersStoreEnergy: 3_200_000, // 80%
          ersDeployMode: 2, // HOTLAP
          visualTyreCompound: 18,
          tyresAgeLaps: 11,
          drsAllowed: 1,
          vehicleFiaFlags: 1,
        }
      ),
      now + 200
    );

    const recMs = now + 220;
    const apiRec = buildF1TelemetryApiSnapshot(recMs);
    const ovRec = buildReadOnlyF1OverlayTelemetrySnapshot(recMs);
    const hudFuelRec = resolveF1FuelDisplay(apiRec as unknown as F1ClientTelemetryData);
    const hudErsRec = resolveF1ErsDisplay(apiRec as unknown as F1ClientTelemetryData);

    assert.equal(ovRec.fuelInTankAvailable, true);
    assert.equal(ovRec.fuelInTankKg, 38.4);
    assert.equal(ovRec.fuelRemainingLapsAvailable, true);
    assert.equal(ovRec.fuelRemainingLaps, 1.35);
    assert.equal(ovRec.fuelMixAvailable, true);
    assert.equal(ovRec.fuelMix, 1);
    assert.equal(ovRec.ersBatteryAvailable, true);
    assert.equal(ovRec.ersBatteryPct, 80);
    assert.equal(ovRec.ersDeployModeAvailable, true);
    assert.equal(ovRec.ersDeployMode, 2);
    assert.equal(ovRec.tyresAgeAvailable, true);
    assert.equal(ovRec.tyresAgeLaps, 11);
    assert.equal(ovRec.drsAllowedAvailable, true);
    assert.equal(ovRec.drsAllowed, true);

    assert.equal(hudFuelRec.tankKgText, '38,4 kg');
    assert.equal(hudFuelRec.secondaryValueText, '+1,35 V');
    assert.equal(hudErsRec.available, true);
    assert.equal(hudErsRec.pctText, '80%');
    assert.equal(hudErsRec.modeText, 'HOTLAP');

    const ersRadioRec = matchF1RadioLocalQuery(
      'como está a bateria ers',
      (t) => t,
      recMs
    );
    assert.ok(ersRadioRec);
    assert.match(ersRadioRec.reply, /80%/);
  });

  it('prevents residual radio & overtake callouts from recommending battery usage when ersBatteryPct is invalid despite fresh CarStatus', () => {
    const uid = 9920261005n;
    const now = 5_400_000;
    seedRaceSession(2026, uid, now, { playerPosition: 2, gapBehindMs: 450 });

    // Partially valid Packet 7: carStatus category IS fresh (valid fuel & deployMode),
    // but ersStoreEnergy is NaN (so ersBatteryPct is NOT fresh!)
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 41.8,
          fuelRemainingLaps: 1.5,
          fuelMix: 1,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 1,
          visualTyreCompound: 18,
          tyresAgeLaps: 6,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    assert.equal(isF1PacketCategoryFresh('carStatus', now + 30), true);
    assert.equal(isF1CarStatusFieldFresh('ersBatteryPct', now + 30), false);

    // 1. Gap-behind close defense query: cycle multiple times to hit all variants
    const repliesInvalid: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = matchF1RadioLocalQuery('qual o gap de trás', (t) => t, now + 30 + i);
      assert.ok(r);
      repliesInvalid.push(r.reply);
    }
    assert.ok(
      repliesInvalid.some((rep) => /prepara a defesa/i.test(rep)),
      `Expected safe defense variant without battery when ersBatteryPct is invalid, got: ${JSON.stringify(repliesInvalid)}`
    );
    for (const rep of repliesInvalid) {
      assert.doesNotMatch(
        rep,
        /usa a bateria/i,
        `Must not recommend battery usage when ersBatteryPct is invalid, got: ${rep}`
      );
    }

    // 2. P2 -> P1 overtake callout (variant index 2 normally recommends managing battery)
    clearF1PendingVoiceAlerts();
    f1TelemetryState.lastAlertAtMs = 0;
    f1TelemetryState.lastOvertakeVariant = 1; // next variant = index 2
    const overtakeBaseMs = now + 3_000;
    // Keep CarStatus fresh with invalid ersStoreEnergy
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 },
        {
          fuelInTank: 41.6,
          fuelRemainingLaps: 1.5,
          fuelMix: 1,
          ersStoreEnergy: Number.NaN,
          ersDeployMode: 1,
          visualTyreCompound: 18,
          tyresAgeLaps: 6,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      ),
      overtakeBaseMs - 50
    );
    for (let step = 0; step < 6; step++) {
      const fid = 5 + step;
      const p1LapBuf = buildLapDataPacket(
        2026,
        { sessionUID: uid, frameIdentifier: fid, overallFrameIdentifier: fid },
        [
          { carIndex: 0, carPosition: 1, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
          { carIndex: 1, carPosition: 2, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
          { carIndex: 2, carPosition: 3, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
        ]
      );
      writeLapDeltas2026(p1LapBuf, 1, 450, 450);
      writeLapDeltas2026(p1LapBuf, 2, 1200, 1650);
      processF1UdpPacketBuffer(p1LapBuf, overtakeBaseMs + step * 350);
    }
    const p1AlertInvalid = f1TelemetryState.pendingVoiceAlerts.find((a) =>
      /P1|liderança/i.test(a.text)
    );
    assert.ok(p1AlertInvalid, 'Expected P1 overtake callout alert');
    assert.doesNotMatch(
      p1AlertInvalid.text,
      /bateria/i,
      `Must not recommend battery management in P1 callout when ersBatteryPct is invalid, got: ${p1AlertInvalid.text}`
    );

    // 3. Now send fresh Session + LapData + valid ersStoreEnergy and confirm battery recommendation is re-enabled
    const validMs = overtakeBaseMs + 2_500;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 },
        { sessionType: 15, totalLaps: 20, trackId: 3, safetyCarStatus: 0 }
      ),
      validMs - 20
    );
    const validLapBuf = buildLapDataPacket(
      2026,
      { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 },
      [
        { carIndex: 0, carPosition: 1, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
        { carIndex: 1, carPosition: 2, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
        { carIndex: 2, carPosition: 3, currentLapNum: 5, driverStatus: 1, pitStatus: 0 },
      ]
    );
    writeLapDeltas2026(validLapBuf, 1, 450, 450);
    writeLapDeltas2026(validLapBuf, 2, 1200, 1650);
    processF1UdpPacketBuffer(validLapBuf, validMs - 10);
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 },
        {
          fuelInTank: 41.5,
          fuelRemainingLaps: 1.5,
          fuelMix: 1,
          ersStoreEnergy: 2_600_000, // 65%
          ersDeployMode: 1,
          visualTyreCompound: 18,
          tyresAgeLaps: 6,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      ),
      validMs
    );
    assert.equal(isF1CarStatusFieldFresh('ersBatteryPct', validMs + 10), true);

    const repliesValid: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = matchF1RadioLocalQuery('qual o gap de trás', (t) => t, validMs + 10 + i);
      assert.ok(r);
      repliesValid.push(r.reply);
    }
    assert.ok(
      repliesValid.some((rep) => /usa a bateria/i.test(rep)),
      `Expected battery defense recommendation once ersBatteryPct is valid, got: ${JSON.stringify(repliesValid)}`
    );
  });

  it('returns null / false CarStatus fields on inactive session and after stale expiry in Overlay and HUD', () => {
    // 1. Inactive session (no UDP packets yet)
    const ovIdle = buildReadOnlyF1OverlayTelemetrySnapshot(5_500_000);
    assert.equal(ovIdle.active, false);
    assert.equal(ovIdle.fuelAvailable, false);
    assert.equal(ovIdle.fuelInTankAvailable, false);
    assert.equal(ovIdle.fuelInTankKg, null);
    assert.equal(ovIdle.fuelRemainingLapsAvailable, false);
    assert.equal(ovIdle.fuelRemainingLaps, null);
    assert.equal(ovIdle.fuelMixAvailable, false);
    assert.equal(ovIdle.fuelMix, null);
    assert.equal(ovIdle.ersAvailable, false);
    assert.equal(ovIdle.ersBatteryAvailable, false);
    assert.equal(ovIdle.ersBatteryPct, null);
    assert.equal(ovIdle.ersDeployModeAvailable, false);
    assert.equal(ovIdle.ersDeployMode, null);
    assert.equal(ovIdle.tyresAgeAvailable, false);
    assert.equal(ovIdle.tyresAgeLaps, null);
    assert.equal(ovIdle.drsAllowedAvailable, false);
    assert.equal(ovIdle.drsAllowed, false);

    // 2. Active session -> valid Packet 7 -> stale expiry
    const uid = 9920261006n;
    const now = 5_500_000;
    seedRaceSession(2026, uid, now);
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
        {
          fuelInTank: 30.0,
          fuelRemainingLaps: 1.2,
          fuelMix: 1,
          ersStoreEnergy: 2_000_000,
          ersDeployMode: 1,
          visualTyreCompound: 17,
          tyresAgeLaps: 5,
          drsAllowed: 1,
          vehicleFiaFlags: 1,
        }
      ),
      now + 20
    );

    const expiredMs = now + 20 + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 500;
    const apiExp = buildF1TelemetryApiSnapshot(expiredMs);
    const ovExp = buildReadOnlyF1OverlayTelemetrySnapshot(expiredMs);
    const hudFuelExp = resolveF1FuelDisplay(apiExp as unknown as F1ClientTelemetryData);
    const hudErsExp = resolveF1ErsDisplay(apiExp as unknown as F1ClientTelemetryData);

    assert.equal(ovExp.fuelAvailable, false);
    assert.equal(ovExp.fuelInTankKg, null);
    assert.equal(ovExp.fuelRemainingLaps, null);
    assert.equal(ovExp.ersAvailable, false);
    assert.equal(ovExp.ersBatteryPct, null);
    assert.equal(ovExp.ersDeployMode, null);
    assert.equal(ovExp.tyresAgeLaps, null);
    assert.equal(ovExp.drsAllowedAvailable, false);
    assert.equal(ovExp.drsAllowed, false);

    assert.equal(hudFuelExp.available, false);
    assert.equal(hudFuelExp.tankKgText, '-- kg');
    assert.equal(hudFuelExp.secondaryValueText, '--');
    assert.equal(hudErsExp.available, false);
    assert.equal(hudErsExp.pctText, '--%');
    assert.equal(hudErsExp.modeText, 'INDISPONÍVEL');
  });

  it('verifies static contract of src/server/workers/f1OverlayWorker.ps1 without spawning PowerShell', () => {
    const workerPath = path.resolve(
      process.cwd(),
      'src',
      'server',
      'workers',
      'f1OverlayWorker.ps1'
    );
    const ps1 = fs.readFileSync(workerPath, 'utf8');

    // Must read per-field availability and raw nullable values without defaulting to 0
    assert.match(ps1, /GetJsonProp \$msg "drsAllowedAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "tyresAgeLaps" \$null/);
    assert.match(ps1, /GetJsonProp \$msg "tyresAgeAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "ersBatteryPct" \$null/);
    assert.match(ps1, /GetJsonProp \$msg "ersBatteryAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "ersDeployMode" \$null/);
    assert.match(ps1, /GetJsonProp \$msg "ersDeployModeAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "fuelInTankKg" \$null/);
    assert.match(ps1, /GetJsonProp \$msg "fuelRemainingLaps" \$null/);
    assert.match(ps1, /GetJsonProp \$msg "fuelInTankAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "fuelRemainingLapsAvailable"/);

    // Must never coerce unavailable fields with legacy zero defaults
    assert.doesNotMatch(ps1, /\[int\]\(GetJsonProp \$msg "tyresAgeLaps" 0\)/);
    assert.doesNotMatch(ps1, /\[int\]\(GetJsonProp \$msg "ersBatteryPct" 0\)/);
    assert.doesNotMatch(ps1, /\[double\]\(GetJsonProp \$msg "fuelInTankKg" 0\.0\)/);
    assert.doesNotMatch(ps1, /\[double\]\(GetJsonProp \$msg "fuelRemainingLaps" 0\.0\)/);
    assert.doesNotMatch(ps1, /\[int\]\(GetJsonProp \$msg "ersDeployMode" 0\)/);

    // Must explicitly handle unavailable markers (-- / N/D / DRS --) and $null -ne checks (preserving legitimate 0)
    assert.match(ps1, /\$drsText\.Text = "DRS --"/);
    assert.match(ps1, /\$ageAvail -and \$null -ne \$ageRaw/);
    assert.match(ps1, /\$ersBatteryAvail -and \$null -ne \$ersPctRaw/);
    assert.match(ps1, /\$fuelTankAvail -and \$null -ne \$fKgRaw/);
    assert.match(ps1, /\$fuelLapsAvail -and \$null -ne \$fLapsRaw/);
    assert.match(ps1, /CARGA N\/D/);
  });

  it('maintains consistent partially-invalid Packet 7 end-to-end integrity across UDP formats 2023–2026', () => {
    const formats: TestUdpFormatYear[] = [2023, 2024, 2025, 2026];
    for (const [idx, fmt] of formats.entries()) {
      resetF1SessionTelemetryState();
      const uid = BigInt(9920262000 + idx);
      const now = 5_600_000 + idx * 10_000;
      seedRaceSession(fmt, uid, now);

      processF1UdpPacketBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 },
          {
            fuelInTank: 41.8,
            fuelRemainingLaps: Number.NaN,
            fuelMix: 9,
            ersStoreEnergy: Number.NaN,
            ersDeployMode: 1,
            visualTyreCompound: 18,
            tyresAgeLaps: 250,
            drsAllowed: 1,
            vehicleFiaFlags: 1,
          }
        ),
        now + 20
      );

      const api = buildF1TelemetryApiSnapshot(now + 30);
      const overlay = buildReadOnlyF1OverlayTelemetrySnapshot(now + 30);
      const hudFuel = resolveF1FuelDisplay(api as unknown as F1ClientTelemetryData);
      const hudErs = resolveF1ErsDisplay(api as unknown as F1ClientTelemetryData);

      assert.equal(overlay.fuelInTankKg, 41.8, `UDP ${fmt}: fuelInTankKg`);
      assert.equal(overlay.fuelRemainingLaps, null, `UDP ${fmt}: fuelRemainingLaps`);
      assert.equal(overlay.fuelMix, null, `UDP ${fmt}: fuelMix`);
      assert.equal(overlay.ersBatteryPct, null, `UDP ${fmt}: ersBatteryPct`);
      assert.equal(overlay.ersDeployMode, 1, `UDP ${fmt}: ersDeployMode`);
      assert.equal(overlay.tyresAgeLaps, null, `UDP ${fmt}: tyresAgeLaps`);
      assert.equal(overlay.drsAllowed, true, `UDP ${fmt}: drsAllowed`);
      assert.equal(overlay.drsAllowedAvailable, true, `UDP ${fmt}: drsAllowedAvailable`);
      assert.equal(hudFuel.tankKgText, '41,8 kg', `UDP ${fmt}: hudFuel tank`);
      assert.equal(hudFuel.secondaryValueText, '--', `UDP ${fmt}: hudFuel margin`);
      assert.equal(hudErs.pctText, '--%', `UDP ${fmt}: hudErs pct`);
      assert.equal(hudErs.modeText, 'MÉDIO', `UDP ${fmt}: hudErs mode`);
    }
  });
});
