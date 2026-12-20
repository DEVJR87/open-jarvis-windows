import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  F1SafetyCarStatus,
  SUPPORTED_F1_UDP_FORMAT_SPECS,
  clearF1PendingVoiceAlerts,
  enqueueF1VoiceAlert,
  evaluateF1EffectiveCombatAuthorization,
  f1TelemetryState,
  popNextValidF1VoiceAlert,
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
} from '../../src/server/f1TelemetryEngine.ts';

import {
  buildCarDamagePacket,
  buildCarStatusPacket,
  buildCarTelemetryPacket,
  buildEventPacket,
  buildLapDataPacket,
  buildSessionPacket,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';
import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts.ts';

const ALL_FORMATS: readonly SupportedF1Format[] = [2023, 2024, 2025, 2026];

function drainVoiceAlertTexts(nowMs: number): string[] {
  const texts: string[] = [];
  let item = popNextValidF1VoiceAlert(nowMs);
  while (item) {
    texts.push(item.text);
    item = popNextValidF1VoiceAlert(nowMs);
  }
  return texts;
}

function seedGreenCombatBaseline(
  format: SupportedF1Format,
  sessionUID: bigint,
  baseNowMs: number
): void {
  processF1UdpPacketBuffer(
    buildSessionPacket(
      format,
      { sessionUID, frameIdentifier: 10, overallFrameIdentifier: 10, playerCarIndex: 0 },
      { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 0 }
    ),
    baseNowMs
  );
  processF1UdpPacketBuffer(
    buildLapDataPacket(
      format,
      { sessionUID, frameIdentifier: 11, overallFrameIdentifier: 11, playerCarIndex: 0 },
      [{ carIndex: 0, carPosition: 4, currentLapNum: 5, lapDistance: 1200, pitStatus: 0 }]
    ),
    baseNowMs + 50
  );
  processF1UdpPacketBuffer(
    buildCarStatusPacket(
      format,
      { sessionUID, frameIdentifier: 12, overallFrameIdentifier: 12, playerCarIndex: 0 },
      { vehicleFiaFlags: 1, drsAllowed: 1 }
    ),
    baseNowMs + 100
  );
  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(
      format,
      { sessionUID, frameIdentifier: 13, overallFrameIdentifier: 13, playerCarIndex: 0 },
      { speedKmh: 295, throttle: 1, brake: 0, gear: 8, engineTempC: 100 }
    ),
    baseNowMs + 120
  );
  processF1UdpPacketBuffer(
    buildCarDamagePacket(
      format,
      { sessionUID, frameIdentifier: 14, overallFrameIdentifier: 14, playerCarIndex: 0 },
      { flWing: 0, frWing: 0, rearWing: 0, floor: 0, diffuser: 0, sidepod: 0, tyresWear: [12, 12, 14, 14] }
    ),
    baseNowMs + 140
  );
  clearF1PendingVoiceAlerts();
}

describe('F1 HF-F1-B (AUD-F1-02) — Red Flag Detection & Session Packet Correction', () => {
  beforeEach(() => {
    resetF1SessionTelemetryState();
    clearF1PendingVoiceAlerts();
    f1TelemetryState.alertsEnabled = true;
  });

  afterEach(() => {
    resetF1SessionTelemetryState();
    clearF1PendingVoiceAlerts();
  });

  it('1. validates official Session Packet sizes and m_numRedFlagPeriods offsets across UDP 2023, 2024, 2025, and 2026', () => {
    const expected: Record<
      SupportedF1Format,
      { size: number; redFlagOffset: number; weatherCount: number; redFlagsSettingOffset: number | null }
    > = {
      2023: { size: 644, redFlagOffset: 643, weatherCount: 56, redFlagsSettingOffset: null },
      2024: { size: 753, redFlagOffset: 707, weatherCount: 64, redFlagsSettingOffset: 729 },
      2025: { size: 753, redFlagOffset: 707, weatherCount: 64, redFlagsSettingOffset: 729 },
      2026: { size: 926, redFlagOffset: 707, weatherCount: 64, redFlagsSettingOffset: 729 },
    };

    for (const fmt of ALL_FORMATS) {
      const exp = expected[fmt];
      const engineSpec = SUPPORTED_F1_UDP_FORMAT_SPECS[fmt].sessionPacket;
      const independentLayout = getIndependentUdpLayout(fmt).session;

      assert.equal(engineSpec.officialPacketSize, exp.size, `engine officialPacketSize for ${fmt}`);
      assert.equal(engineSpec.numRedFlagPeriodsOffset, exp.redFlagOffset, `engine numRedFlagPeriodsOffset for ${fmt}`);
      assert.equal(engineSpec.weatherForecastCount, exp.weatherCount, `engine weatherForecastCount for ${fmt}`);
      assert.equal(engineSpec.redFlagsSettingOffset, exp.redFlagsSettingOffset, `engine redFlagsSettingOffset for ${fmt}`);

      assert.equal(independentLayout.packetSize, exp.size, `fixture packetSize for ${fmt}`);
      assert.equal(independentLayout.numRedFlagPeriodsOffset, exp.redFlagOffset, `fixture numRedFlagPeriodsOffset for ${fmt}`);
      assert.equal(independentLayout.weatherForecastCount, exp.weatherCount, `fixture weatherForecastCount for ${fmt}`);
      assert.equal(independentLayout.redFlagsSettingOffset, exp.redFlagsSettingOffset, `fixture redFlagsSettingOffset for ${fmt}`);

      // Verify byte 667 sits strictly inside m_weatherForecastSamples[63] for 2024/2025/2026
      if (fmt >= 2024) {
        const lastRainByte =
          independentLayout.weatherForecastStartOffset +
          (independentLayout.weatherForecastCount - 1) * independentLayout.weatherForecastStride +
          7;
        assert.equal(lastRainByte, 667, `last forecast rainPercentage byte for ${fmt}`);
        assert.notEqual(engineSpec.numRedFlagPeriodsOffset, 667, `must never read byte 667 as numRedFlags for ${fmt}`);
      }
    }
  });

  it('2. does NOT trigger a false Red Flag when weather forecast rain probability (including byte 667) or m_redFlags rules setting changes across 2023/2024/2025/2026', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const layout = getIndependentUdpLayout(fmt).session;
      const lastSlot = layout.weatherForecastCount - 1; // 55 for 2023 (byte 603), 63 for 2024/2025/2026 (byte 667)
      const uid = BigInt(200000 + fmt);
      let nowMs = 1_761_000_000_000 + fmt * 10_000;

      const p1 = buildSessionPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 },
        {
          safetyCarStatus: F1SafetyCarStatus.NONE,
          numRedFlagPeriods: 0,
          redFlagsSetting: 0,
          weatherForecastSamples: [
            { index: 0, rainPercentage: 0 },
            { index: lastSlot, rainPercentage: 0 },
          ],
        }
      );
      assert.equal(p1.length, layout.packetSize);
      assert.equal(processF1UdpPacketBuffer(p1, nowMs).accepted, true);
      clearF1PendingVoiceAlerts();

      // Rain forecast jumps to 85% on the final forecast sample (byte 667 on 2024/2025/2026; byte 603 on 2023)
      // AND m_redFlags rules setting changes from 0 -> 3 (byte 729 on 2024/2025/2026)
      const p2 = buildSessionPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 },
        {
          safetyCarStatus: F1SafetyCarStatus.NONE,
          numRedFlagPeriods: 0,
          redFlagsSetting: 3,
          weatherForecastSamples: [
            { index: 0, rainPercentage: 30 },
            { index: lastSlot, rainPercentage: 85 },
          ],
        }
      );
      if (fmt >= 2024) {
        assert.equal(p2.readUInt8(667), 85, `byte 667 must hold rainPercentage=85 for ${fmt}`);
        assert.equal(p2.readUInt8(707), 0, `byte 707 must hold m_numRedFlagPeriods=0 for ${fmt}`);
        assert.equal(p2.readUInt8(729), 3, `byte 729 must hold m_redFlags=3 for ${fmt}`);
      } else {
        assert.equal(p2.readUInt8(603), 85, 'byte 603 must hold rainPercentage=85 for 2023');
        assert.equal(p2.readUInt8(643), 0, 'byte 643 must hold m_numRedFlagPeriods=0 for 2023');
      }

      assert.equal(processF1UdpPacketBuffer(p2, (nowMs += 500)).accepted, true);
      assert.equal(f1TelemetryState.numRedFlags, 0, `numRedFlags must remain 0 for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, false, `redFlagActive must remain false for ${fmt}`);
      assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), [], `no false red flag alert for ${fmt}`);
    }
  });

  it('3. detects genuine m_numRedFlagPeriods counter increments across UDP 2023 (643), 2024 (707), 2025 (707), and 2026 (707)', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(300000 + fmt);
      let nowMs = 1_761_100_000_000 + fmt * 10_000;

      // Baseline at 0
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 },
            { numRedFlagPeriods: 0 }
          ),
          nowMs
        ).accepted,
        true
      );
      assert.equal(f1TelemetryState.numRedFlags, 0);
      assert.equal(f1TelemetryState.redFlagActive, false);
      clearF1PendingVoiceAlerts();

      // Genuine increment 0 -> 1
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 },
            { numRedFlagPeriods: 1 }
          ),
          (nowMs += 500)
        ).accepted,
        true
      );
      assert.equal(f1TelemetryState.numRedFlags, 1, `numRedFlags=1 for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, true, `redFlagActive=true for ${fmt}`);
      const alerts = drainVoiceAlertTexts(nowMs + 50);
      assert.equal(alerts.length, 1, `exactly 1 red flag alert for ${fmt}`);
      assert.match(alerts[0], /Bandeira vermelha/i);
    }
  });

  it('4. does NOT announce or activate Red Flag when first read has historical m_numRedFlagPeriods > 0 across all formats', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(400000 + fmt);
      let nowMs = 1_761_200_000_000 + fmt * 10_000;

      // First Session packet arrives mid-session with historical count = 2
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 500, overallFrameIdentifier: 500 },
            { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 2 }
          ),
          nowMs
        ).accepted,
        true
      );
      assert.equal(f1TelemetryState.numRedFlags, 2, `historical baseline=2 for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, false, `must not activate redFlagActive on baseline for ${fmt}`);
      assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), [], `no alert on historical baseline for ${fmt}`);

      // Steady packet still reporting 2 -> still inactive and silent
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 520, overallFrameIdentifier: 520 },
            { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 2 }
          ),
          (nowMs += 500)
        ).accepted,
        true
      );
      assert.equal(f1TelemetryState.redFlagActive, false);
      assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

      // Subsequent genuine live increment 2 -> 3 MUST trigger Red Flag
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 540, overallFrameIdentifier: 540 },
            { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 3 }
          ),
          (nowMs += 500)
        ).accepted,
        true
      );
      assert.equal(f1TelemetryState.numRedFlags, 3);
      assert.equal(f1TelemetryState.redFlagActive, true);
      const liveAlerts = drainVoiceAlertTexts(nowMs + 50);
      assert.equal(liveAlerts.length, 1);
      assert.match(liveAlerts[0], /Bandeira vermelha/i);
    }
  });

  it('5. emits ZERO duplicate alerts when RDFL event is followed by m_numRedFlagPeriods increment', () => {
    const uid = 500001n;
    let nowMs = 1_761_300_000_000;

    seedGreenCombatBaseline(2025, uid, nowMs);

    // 1) RDFL arrives first -> activates redFlagActive and emits 1 alert
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'RDFL'),
        (nowMs += 500)
      ).accepted,
      true
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    const firstAlerts = drainVoiceAlertTexts(nowMs + 50);
    assert.equal(firstAlerts.length, 1);
    assert.match(firstAlerts[0], /Bandeira vermelha/i);

    // 2) Packet 1 arrives 12s later (outside queue text cooldown) with m_numRedFlagPeriods incremented 0 -> 1
    assert.equal(
      processF1UdpPacketBuffer(
        buildSessionPacket(
          2025,
          { sessionUID: uid, frameIdentifier: 400, overallFrameIdentifier: 400 },
          { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
        ),
        (nowMs += 12_000)
      ).accepted,
      true
    );
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('6. emits ZERO duplicate alerts when m_numRedFlagPeriods increment is followed by RDFL event or repeated RDFL', () => {
    const uid = 600001n;
    let nowMs = 1_761_400_000_000;

    seedGreenCombatBaseline(2025, uid, nowMs);

    // 1) Packet 1 arrives first with m_numRedFlagPeriods 0 -> 1 -> emits 1 alert
    assert.equal(
      processF1UdpPacketBuffer(
        buildSessionPacket(
          2025,
          { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 },
          { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
        ),
        (nowMs += 500)
      ).accepted,
      true
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    const firstAlerts = drainVoiceAlertTexts(nowMs + 50);
    assert.equal(firstAlerts.length, 1);
    assert.match(firstAlerts[0], /Bandeira vermelha/i);

    // 2) RDFL arrives 12s later (well outside voice text-dedup window) while redFlagActive is already true
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 400, overallFrameIdentifier: 400 }, 'RDFL'),
        (nowMs += 12_000)
      ).accepted,
      true
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

    // 3) Another repeated RDFL at newer frame also emits zero duplicate alerts
    assert.equal(
      processF1UdpPacketBuffer(
        buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 450, overallFrameIdentifier: 450 }, 'RDFL'),
        (nowMs += 12_000)
      ).accepted,
      true
    );
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('7. preserves Flashback rollback of both redFlagActive and numRedFlags without false post-Flashback triggers', () => {
    const uid = 700001n;
    let nowMs = 1_761_500_000_000;

    // Frame 10: green race, numRedFlags = 0
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 0 }
      ),
      nowMs
    );
    clearF1PendingVoiceAlerts();

    // Frame 50: Red Flag via m_numRedFlagPeriods 0 -> 1
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
      ),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.equal(drainVoiceAlertTexts(nowMs + 50).length, 1);

    // Frame 55: Flashback rewinds simulation to frame 10 (before the red flag)
    const flbk = processF1UdpPacketBuffer(
      buildEventPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 55, overallFrameIdentifier: 55 },
        'FLBK',
        { flashbackFrameIdentifier: 10, flashbackSessionTime: 10.0 }
      ),
      (nowMs += 500)
    );
    assert.equal(flbk.accepted, true);
    assert.equal(flbk.flashbackDetected, true);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 0);

    // Post-Flashback Session packet at frame 12 (overallFrame=60) with numRedFlags=0 stays green and silent
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 60 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 0 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 0);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

    // Later new genuine Red Flag (0 -> 1) after Flashback IS detected cleanly
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 80, overallFrameIdentifier: 90 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
      ),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.equal(drainVoiceAlertTexts(nowMs + 50).length, 1);

    // Restart via LGOT -> frame 100 (numRedFlags=1, redFlagActive=false)
    processF1UdpPacketBuffer(
      buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 110 }, 'LGOT'),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    clearF1PendingVoiceAlerts();

    // Second Red Flag at frame 140 (numRedFlags 1 -> 2), then Flashback to frame 100
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 140, overallFrameIdentifier: 150 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 2 }
      ),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 2);
    clearF1PendingVoiceAlerts();

    processF1UdpPacketBuffer(
      buildEventPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 145, overallFrameIdentifier: 155 },
        'FLBK',
        { flashbackFrameIdentifier: 100, flashbackSessionTime: 100.0 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 1);

    // Post-Flashback Session packet carrying historical count 1 must NOT re-trigger Red Flag
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 105, overallFrameIdentifier: 160 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('8. handles mid-session reconnection (both fresh reset and >20s telemetry blackout on same sessionUID) without false Red Flag', () => {
    const uid = 800001n;
    let nowMs = 1_761_600_000_000;

    // Active green session with numRedFlags = 0
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 0 }
      ),
      nowMs
    );
    assert.equal(f1TelemetryState.numRedFlags, 0);
    clearF1PendingVoiceAlerts();

    // Telemetry drops completely for 35 seconds while a red flag happened and race already resumed
    nowMs += 35_000;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 2100, overallFrameIdentifier: 2100 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
      ),
      nowMs
    );
    // Must re-baseline numRedFlags=1 without falsely triggering an active red flag or stale announcement
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

    // Once connected again, a genuine new Red Flag (1 -> 2) IS detected immediately
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 2130, overallFrameIdentifier: 2130 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 2 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.numRedFlags, 2);
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(drainVoiceAlertTexts(nowMs + 50).length, 1);

    // Full process/session reset reconnect mid-race with historical count = 2 -> baseline only
    resetF1SessionTelemetryState();
    clearF1PendingVoiceAlerts();
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 2500, overallFrameIdentifier: 2500 },
        { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 2 }
      ),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.numRedFlags, 2);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('9. resets redFlagActive and numRedFlags cleanly on sessionUID change without false carryover', () => {
    const uidA = 900001n;
    const uidB = 900002n;
    let nowMs = 1_761_700_000_000;

    // Session A enters active Red Flag
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uidA, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 0 }),
      nowMs
    );
    clearF1PendingVoiceAlerts();
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uidA, frameIdentifier: 20, overallFrameIdentifier: 20 }, { numRedFlagPeriods: 1 }),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    clearF1PendingVoiceAlerts();

    // Switch to Session B starting with historical numRedFlagPeriods = 2
    const switchRes = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uidB, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 2 }),
      (nowMs += 500)
    );
    assert.equal(switchRes.accepted, true);
    assert.equal(switchRes.sessionResetTriggered, true);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 2);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('10. safely guards truncated Session packets (both < minLength and < numRedFlagPeriodsOffset + 1) across all formats', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const layout = getIndependentUdpLayout(fmt).session;
      const uid = BigInt(1000000 + fmt);
      let nowMs = 1_761_800_000_000 + fmt * 10_000;

      // 1) Shorter than minLength (154) -> rejected as payload_truncated
      const tooShort = buildSessionPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { byteLengthOverride: 153 }
      );
      const shortRes = processF1UdpPacketBuffer(tooShort, nowMs);
      assert.equal(shortRes.accepted, false, `153B Session packet must be rejected for ${fmt}`);
      assert.equal(shortRes.reason, 'payload_truncated');
      assert.equal(f1TelemetryState.numRedFlags, null);
      assert.equal(f1TelemetryState.redFlagActive, false);

      // 2) Establish valid baseline at 0
      assert.equal(
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 },
            { numRedFlagPeriods: 0 }
          ),
          (nowMs += 500)
        ).accepted,
        true
      );
      clearF1PendingVoiceAlerts();

      // 3) Truncated right before m_numRedFlagPeriods (length === numRedFlagPeriodsOffset: 643 for 2023, 707 for 2024/2025/2026)
      //    with non-zero rain percentage at last weather forecast slot -> never reads out-of-bounds, never activates redFlagActive
      const truncBeforeCounter = buildSessionPacket(
        fmt,
        { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 },
        {
          byteLengthOverride: layout.numRedFlagPeriodsOffset,
          weatherForecastSamples: [{ index: layout.weatherForecastCount - 1, rainPercentage: 90 }],
        }
      );
      assert.equal(truncBeforeCounter.length, layout.numRedFlagPeriodsOffset);
      const truncRes = processF1UdpPacketBuffer(truncBeforeCounter, (nowMs += 500));
      assert.equal(truncRes.accepted, true);
      assert.equal(f1TelemetryState.numRedFlags, 0, `truncated packet must not mutate numRedFlags for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, false, `truncated packet must not activate redFlagActive for ${fmt}`);
      assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
    }
  });

  it('11. rejects duplicate and out-of-order Session packets before mutating numRedFlags or redFlagActive', () => {
    const uid = 1100001n;
    let nowMs = 1_761_900_000_000;

    assert.equal(
      processF1UdpPacketBuffer(
        buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { numRedFlagPeriods: 0 }),
        nowMs
      ).accepted,
      true
    );
    clearF1PendingVoiceAlerts();

    // Exact duplicate frame carrying higher m_numRedFlagPeriods -> rejected
    const dupRes = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { numRedFlagPeriods: 2 }),
      (nowMs += 200)
    );
    assert.equal(dupRes.accepted, false);
    assert.equal(dupRes.reason, 'duplicate_frame');
    assert.equal(f1TelemetryState.numRedFlags, 0);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

    // Out-of-order older frame carrying higher m_numRedFlagPeriods -> rejected
    const oldRes = processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 40, overallFrameIdentifier: 40 }, { numRedFlagPeriods: 3 }),
      (nowMs += 200)
    );
    assert.equal(oldRes.accepted, false);
    assert.equal(oldRes.reason, 'out_of_order_frame');
    assert.equal(f1TelemetryState.numRedFlags, 0);
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);
  });

  it('12. clears Red Flag on LGOT restart without re-triggering on steady counter and preserves Safety Car, VSC, and Yellow Flags', () => {
    const uid = 1200001n;
    let nowMs = 1_762_000_000_000;

    seedGreenCombatBaseline(2025, uid, nowMs);

    // 1) Red Flag triggered by Packet 1 counter increment 0 -> 1
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, { numRedFlagPeriods: 1 }),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, true);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    clearF1PendingVoiceAlerts();

    // 2) LGOT restart clears redFlagActive and announces resume
    processF1UdpPacketBuffer(
      buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, 'LGOT'),
      (nowMs += 1000)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    const restartAlerts = drainVoiceAlertTexts(nowMs + 50);
    assert.equal(restartAlerts.length, 1);
    assert.match(restartAlerts[0], /Luzes apagadas|retomada/i);

    // 3) Subsequent Packet 1 still carrying m_numRedFlagPeriods=1 MUST NOT re-activate Red Flag
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 70, overallFrameIdentifier: 70 }, { numRedFlagPeriods: 1 }),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.numRedFlags, 1);
    assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

    // 4) Safety Car, VSC, and Yellow Flag marshal zone still operate cleanly
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 80, overallFrameIdentifier: 80 },
        { safetyCarStatus: F1SafetyCarStatus.VIRTUAL_SAFETY_CAR, numRedFlagPeriods: 1 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.VIRTUAL_SAFETY_CAR);
    assert.equal(f1TelemetryState.redFlagActive, false);

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 90, overallFrameIdentifier: 90 },
        { safetyCarStatus: F1SafetyCarStatus.FULL_SAFETY_CAR, numRedFlagPeriods: 1 }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.safetyCarStatus, F1SafetyCarStatus.FULL_SAFETY_CAR);
    assert.equal(f1TelemetryState.redFlagActive, false);

    // Yellow flag zone in green session still blocks combat without false Red Flag
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 100 },
        {
          safetyCarStatus: F1SafetyCarStatus.NONE,
          numRedFlagPeriods: 1,
          marshalZones: [
            { zoneStart: 0.0, zoneFlag: 3 }, // Yellow flag covering lap fraction 1200/5412 (~0.22)
            { zoneStart: 0.5, zoneFlag: 1 },
          ],
        }
      ),
      (nowMs += 500)
    );
    assert.equal(f1TelemetryState.redFlagActive, false);
    assert.equal(f1TelemetryState.marshalZones[0].zoneFlag, 3);
  });

  it('13. blocks combat recommendations and purges pending tactical combat alerts during active Red Flag (Packet 1 & RDFL), restoring after LGOT', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(1300000 + fmt);
      let nowMs = 1_762_100_000_000 + fmt * 10_000;

      seedGreenCombatBaseline(fmt, uid, nowMs);

      // Verify Race Control authorizes combat under green conditions (and full combat when full 46B damage layout is available: 2025/2026)
      const greenAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 160);
      assert.equal(greenAuth.raceControlState, 'GREEN', `green raceControlState for ${fmt}`);
      assert.equal(greenAuth.raceControlAuthorized, true, `green raceControlAuthorized for ${fmt}`);
      if (fmt >= 2025) {
        assert.equal(greenAuth.effectiveCombatAuthorized, true, `green effectiveCombatAuthorized for ${fmt}`);
      }

      // Enqueue a pending combat alert right before Red Flag
      enqueueF1VoiceAlert('Podes atacar o carro da frente na reta principal.', 2, nowMs + 170, {
        category: 'combat_attack',
        frameIdentifier: 14,
      });

      // Trigger real Red Flag via m_numRedFlagPeriods increment (0 -> 1)
      processF1UdpPacketBuffer(
        buildSessionPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30, playerCarIndex: 0 },
          { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
        ),
        (nowMs += 500)
      );

      const redAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
      assert.equal(redAuth.raceControlState, 'RED_FLAG', `red flag raceControlState for ${fmt}`);
      assert.equal(redAuth.effectiveCombatAuthorized, false, `combat must be blocked during red flag for ${fmt}`);
      assert.equal(redAuth.raceControlAuthorized, false, `race control must block combat during red flag for ${fmt}`);

      // Pending combat alert must have been purged; only the Red Flag race_control alert remains
      const alerts = drainVoiceAlertTexts(nowMs + 50);
      assert.equal(alerts.length, 1, `only red flag alert should remain for ${fmt}`);
      assert.match(alerts[0], /Bandeira vermelha/i);

      // LGOT restart + fresh green telemetry restores Race Control / combat authorization
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60, playerCarIndex: 0 }, 'LGOT'),
        (nowMs += 500)
      );
      processF1UdpPacketBuffer(
        buildSessionPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 65, overallFrameIdentifier: 65, playerCarIndex: 0 },
          { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }
        ),
        (nowMs += 200)
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 66, overallFrameIdentifier: 66, playerCarIndex: 0 },
          [{ carIndex: 0, carPosition: 4, currentLapNum: 6, lapDistance: 1300, pitStatus: 0 }]
        ),
        (nowMs += 50)
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 67, overallFrameIdentifier: 67, playerCarIndex: 0 },
          { vehicleFiaFlags: 1, drsAllowed: 1 }
        ),
        (nowMs += 50)
      );
      processF1UdpPacketBuffer(
        buildCarTelemetryPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 68, overallFrameIdentifier: 68, playerCarIndex: 0 },
          { speedKmh: 295, throttle: 1, brake: 0, gear: 8, engineTempC: 100 }
        ),
        (nowMs += 50)
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 69, overallFrameIdentifier: 69, playerCarIndex: 0 },
          { flWing: 0, frWing: 0, rearWing: 0, floor: 0, diffuser: 0, sidepod: 0, tyresWear: [14, 14, 16, 16] }
        ),
        (nowMs += 50)
      );

      const postRestartAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
      assert.equal(postRestartAuth.raceControlState, 'GREEN', `post-LGOT raceControlState for ${fmt}`);
      assert.equal(postRestartAuth.raceControlAuthorized, true, `race control restored after LGOT for ${fmt}`);
      if (fmt >= 2025) {
        assert.equal(postRestartAuth.effectiveCombatAuthorized, true, `combat restored after LGOT for ${fmt}`);
      }
    }
  });

  it('14. passes the full 28-scenario HF-F1-B.1 matrix (chuva, incremento, direto, carro, curto, retoma, descida) across 2023/2024/2025/2026 and detects post-recalibration 1 -> 2', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(1400000 + fmt * 100);
      const t0 = 1_762_000_000_000 + fmt * 100_000;

      // 14a. chuva — byte 667 (or 603 on 2023) rain jump must never trigger Red Flag
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        const lastSlot = getIndependentUdpLayout(fmt).session.weatherForecastCount - 1;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 },
            { numRedFlagPeriods: 0, weatherForecastSamples: [{ index: lastSlot, rainPercentage: 90 }] }
          ),
          t0 + 1_000
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `chuva redFlagActive for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 0, `chuva numRedFlags for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 1_050), [], `chuva alerts for ${fmt}`);
      }

      // 14b. incremento — normal 0 -> 1 triggers Red Flag
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { numRedFlagPeriods: 1 }),
          t0 + 1_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `incremento redFlagActive for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `incremento numRedFlags for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1, `incremento alerts for ${fmt}`);
      }

      // 14c. direto — >20s global blackout followed directly by Session(1) recalibrates silently, then 1 -> 2 triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 3n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { numRedFlagPeriods: 1 }),
          t0 + 35_000
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `direto recalibration must stay silent for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `direto calibrated numRedFlags=1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 35_050), [], `direto alerts=0 for ${fmt}`);

        // Subsequent genuine increment 1 -> 2 MUST trigger
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, { numRedFlagPeriods: 2 }),
          t0 + 36_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `direto post-recalibration 1->2 must trigger for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2, `direto numRedFlags=2 for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 36_050).length, 1, `direto 1->2 alert for ${fmt}`);
      }

      // 14d. carro — >20s blackout -> Packet 6 (CarTelemetry) -> Session(1) 100ms later MUST still recalibrate silently, then 1 -> 2 triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 4n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { speedKmh: 280 }),
          t0 + 35_000
        );
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, { numRedFlagPeriods: 1 }),
          t0 + 35_100
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `carro recalibration must survive intervening Packet 6 for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `carro calibrated numRedFlags=1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 35_150), [], `carro alerts=0 for ${fmt}`);

        // Subsequent genuine increment 1 -> 2 MUST trigger
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, { numRedFlagPeriods: 2 }),
          t0 + 36_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `carro post-recalibration 1->2 must trigger for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2, `carro numRedFlags=2 for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 36_050).length, 1, `carro 1->2 alert for ${fmt}`);
      }

      // 14e. curto — >20s blackout -> truncated 200-byte Session packet -> full Session(1) 100ms later MUST still recalibrate silently, then 1 -> 2 triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 5n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildSessionPacket(
            fmt,
            { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 },
            { byteLengthOverride: 200 }
          ),
          t0 + 35_000
        );
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, { numRedFlagPeriods: 1 }),
          t0 + 35_100
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `curto recalibration must survive short Session packet for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `curto calibrated numRedFlags=1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 35_150), [], `curto alerts=0 for ${fmt}`);

        // Subsequent genuine increment 1 -> 2 MUST trigger
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, { numRedFlagPeriods: 2 }),
          t0 + 36_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `curto post-recalibration 1->2 must trigger for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2, `curto numRedFlags=2 for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 36_050).length, 1, `curto 1->2 alert for ${fmt}`);
      }

      // 14f. retoma — 0 -> RDFL -> LGOT -> Session(1) reconciles delayed counter without false re-trigger
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 6n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'RDFL'),
          t0 + 1_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `retoma RDFL must activate for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1, `retoma RDFL alert=1 for ${fmt}`);

        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'),
          t0 + 2_000
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `retoma LGOT clears redFlagActive for ${fmt}`);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 1 }),
          t0 + 3_000
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `retoma delayed Session(1) must not re-activate for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `retoma numRedFlags reconciled to 1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 3_050), [], `retoma delayed Session(1) alerts=0 for ${fmt}`);
      }

      // 14g. descida — 0 -> 1 -> LGOT -> anomalous 0 -> 1 on forward frames without FLBK must stay green
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 7n;
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
          t0
        );
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { numRedFlagPeriods: 1 }),
          t0 + 1_000
        );
        assert.equal(f1TelemetryState.redFlagActive, true, `descida 0->1 activates for ${fmt}`);
        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'),
          t0 + 2_000
        );
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 0 }),
          t0 + 3_000
        );
        assert.equal(f1TelemetryState.numRedFlags, 1, `descida anomalous drop 1->0 must be ignored for ${fmt}`);
        assert.equal(f1TelemetryState.redFlagActive, false, `descida redFlagActive stays false on drop for ${fmt}`);

        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { numRedFlagPeriods: 1 }),
          t0 + 4_000
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `descida return to 1 must stay false for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `descida numRedFlags remains 1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 4_050), [], `descida alerts=0 for ${fmt}`);
      }
    }
  });

  it('15. preserves a genuine live RDFL event arriving during outage recovery without duplicate alerts and detects subsequent increments', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(1500000 + fmt);
      const t0 = 1_762_100_000_000 + fmt * 10_000;

      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 1 }),
        t0
      );
      clearF1PendingVoiceAlerts();

      // 35s global outage -> Packet 6 arrives -> live RDFL arrives -> Session(2) arrives
      processF1UdpPacketBuffer(
        buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { speedKmh: 210 }),
        t0 + 35_000
      );
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, 'RDFL'),
        t0 + 35_050
      );
      assert.equal(f1TelemetryState.redFlagActive, true, `live RDFL during recovery must activate for ${fmt}`);
      const rdflAlerts = drainVoiceAlertTexts(t0 + 35_080);
      assert.equal(rdflAlerts.length, 1, `live RDFL emits 1 alert for ${fmt}`);
      assert.match(rdflAlerts[0], /Bandeira vermelha/i);

      // First Session packet after outage calibrates numRedFlags=2 while PRESERVING active RDFL and without duplicating alert
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 52, overallFrameIdentifier: 52 }, { numRedFlagPeriods: 2 }),
        t0 + 35_150
      );
      assert.equal(f1TelemetryState.redFlagActive, true, `recalibration must preserve live RDFL active state for ${fmt}`);
      assert.equal(f1TelemetryState.numRedFlags, 2, `numRedFlags calibrated to 2 for ${fmt}`);
      assert.deepEqual(drainVoiceAlertTexts(t0 + 35_200), [], `no duplicate alert on Session(2) calibration for ${fmt}`);

      // Restart via LGOT, then a subsequent genuine 2 -> 3 triggers cleanly
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, 'LGOT'),
        t0 + 38_000
      );
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 70, overallFrameIdentifier: 70 }, { numRedFlagPeriods: 3 }),
        t0 + 39_000
      );
      assert.equal(f1TelemetryState.redFlagActive, true, `subsequent 2->3 must trigger after recovery for ${fmt}`);
      assert.equal(f1TelemetryState.numRedFlags, 3, `numRedFlags=3 for ${fmt}`);
      assert.equal(drainVoiceAlertTexts(t0 + 39_050).length, 1, `subsequent 2->3 emits 1 alert for ${fmt}`);
    }
  });

  it('16. does NOT treat a >35s gap between Session packets as an outage when CarTelemetry packets keep the UDP stream alive', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(1600000 + fmt);
      let nowMs = 1_762_200_000_000 + fmt * 10_000;

      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }),
        nowMs
      );
      clearF1PendingVoiceAlerts();

      // Stream stays continuously alive via Packet 6 every 10s for 40s (40s between Packet 1 samples, but max gap is 10s < 20s)
      for (let i = 1; i <= 4; i++) {
        nowMs += 10_000;
        processF1UdpPacketBuffer(
          buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 10 * i, overallFrameIdentifier: 10 * i }, { speedKmh: 290 }),
          nowMs
        );
      }

      // Now Session(1) arrives 41s after Session(0) -> MUST trigger real Red Flag (not silently recalibrate!)
      nowMs += 1_000;
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { numRedFlagPeriods: 1 }),
        nowMs
      );
      assert.equal(f1TelemetryState.redFlagActive, true, `Packet 1 gap without global outage must trigger Red Flag for ${fmt}`);
      assert.equal(f1TelemetryState.numRedFlags, 1, `numRedFlags=1 for ${fmt}`);
      const alerts = drainVoiceAlertTexts(nowMs + 50);
      assert.equal(alerts.length, 1, `must emit Red Flag alert for ${fmt}`);
      assert.match(alerts[0], /Bandeira vermelha/i);
    }
  });

  it('17. enforces bounded RDFL/LGOT reconciliation without masking any subsequent or unannounced Red Flag across 2023–2026', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(1700000 + fmt * 100);
      const t0 = 1_762_300_000_000 + fmt * 100_000;

      // Case A: 0 -> RDFL -> Packet 1(1) -> LGOT -> Packet 1(2) MUST trigger on 2
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'RDFL'), t0 + 1_000);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, { numRedFlagPeriods: 1 }), t0 + 1_500);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 1_550), [], `Case A no duplicate alert on Packet 1(1) for ${fmt}`);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, 'LGOT'), t0 + 2_000);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { numRedFlagPeriods: 2 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `Case A 1->2 after LGOT must trigger for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2);
        assert.equal(drainVoiceAlertTexts(t0 + 3_050).length, 1, `Case A alert on 2 for ${fmt}`);
      }

      // Case B: 0 -> RDFL -> LGOT -> Packet 1(1) -> Packet 1(2) reconciles 1 silently, triggers on 2
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'RDFL'), t0 + 1_000);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 1 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, false, `Case B delayed 1 absorbed for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 3_050), [], `Case B no alert on delayed 1 for ${fmt}`);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { numRedFlagPeriods: 2 }), t0 + 4_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `Case B subsequent 2 must trigger for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2);
        assert.equal(drainVoiceAlertTexts(t0 + 4_050).length, 1, `Case B alert on 2 for ${fmt}`);
      }

      // Case C: 0 -> RDFL -> LGOT -> Packet 1(2) (jumped above pending floor 1) MUST trigger immediately
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 3n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'RDFL'), t0 + 1_000);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 2 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `Case C Packet 1(2) > floor(1) must trigger immediately for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2);
        assert.equal(drainVoiceAlertTexts(t0 + 3_050).length, 1, `Case C immediate alert for ${fmt}`);
      }

      // Case D: 0 -> LGOT (normal race start without prior RDFL) -> Packet 1(1) MUST trigger immediately
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 4n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'LGOT'), t0 + 1_000);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, { numRedFlagPeriods: 1 }), t0 + 2_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `Case D LGOT without prior RDFL must never mask 0->1 for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1);
        assert.equal(drainVoiceAlertTexts(t0 + 2_050).length, 1, `Case D alert on 1 for ${fmt}`);
      }

      // Case E: 0 -> RDFL -> LGOT -> Packet 1(0) -> Packet 1(1) expires pending floor on first post-LGOT sample so later 1 triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 5n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, 'RDFL'), t0 + 1_000);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        clearF1PendingVoiceAlerts();
        // First valid counter sample after LGOT still reads 0 -> expires reconciliation window
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 0 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, false, `Case E post-LGOT 0 stays green for ${fmt}`);
        // Subsequent genuine increment 0 -> 1 MUST trigger
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { numRedFlagPeriods: 1 }), t0 + 4_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `Case E expired floor must not mask subsequent 0->1 for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1);
        assert.equal(drainVoiceAlertTexts(t0 + 4_050).length, 1, `Case E alert on subsequent 1 for ${fmt}`);
      }
    }
  });

  it('18. ignores incoherent downward counter drops on forward frames, still detects 1 -> 2, and never unlocks combat due to missing data during active Red Flag', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(1800000 + fmt);
      let nowMs = 1_762_400_000_000 + fmt * 10_000;

      seedGreenCombatBaseline(fmt, uid, nowMs);

      // Genuine Red Flag 0 -> 1
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { numRedFlagPeriods: 1 }),
        (nowMs += 500)
      );
      assert.equal(f1TelemetryState.redFlagActive, true);
      clearF1PendingVoiceAlerts();

      // Missing counter data (short 200-byte Session packet) during active Red Flag MUST NEVER unlock combat authorization
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, { byteLengthOverride: 200 }),
        (nowMs += 200)
      );
      const duringShortAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
      assert.equal(f1TelemetryState.redFlagActive, true, `short packet must not clear active Red Flag for ${fmt}`);
      assert.equal(duringShortAuth.raceControlState, 'RED_FLAG', `short packet keeps RED_FLAG for ${fmt}`);
      assert.equal(duringShortAuth.raceControlAuthorized, false, `short packet keeps raceControlAuthorized=false for ${fmt}`);
      assert.equal(duringShortAuth.effectiveCombatAuthorized, false, `short packet keeps effectiveCombatAuthorized=false for ${fmt}`);

      // LGOT clears active Red Flag
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'LGOT'),
        (nowMs += 500)
      );
      clearF1PendingVoiceAlerts();

      // Anomalous non-monotonic drop 1 -> 0 -> 1 on increasing frames without FLBK
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 31, overallFrameIdentifier: 31 }, { numRedFlagPeriods: 0 }),
        (nowMs += 500)
      );
      assert.equal(f1TelemetryState.numRedFlags, 1, `incoherent 1->0 drop ignored for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, false);

      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 32, overallFrameIdentifier: 32 }, { numRedFlagPeriods: 1 }),
        (nowMs += 500)
      );
      assert.equal(f1TelemetryState.numRedFlags, 1);
      assert.equal(f1TelemetryState.redFlagActive, false, `return to 1 does not false-trigger for ${fmt}`);
      assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), []);

      // Genuine next Red Flag 1 -> 2 MUST trigger
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 33, overallFrameIdentifier: 33 }, { numRedFlagPeriods: 2 }),
        (nowMs += 500)
      );
      assert.equal(f1TelemetryState.numRedFlags, 2, `1->2 accepted for ${fmt}`);
      assert.equal(f1TelemetryState.redFlagActive, true, `1->2 activates Red Flag for ${fmt}`);
      assert.equal(drainVoiceAlertTexts(nowMs + 50).length, 1, `1->2 emits 1 alert for ${fmt}`);
    }
  });

  it('19. allows legitimate downward counter resets on Flashback (FLBK), session change, format change, and post-outage recalibration', () => {
    const t0 = 1_762_500_000_000;

    // 19a. Flashback (FLBK) legitimately lowers numRedFlags from 2 -> 0 and allows subsequent 0 -> 1
    {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = 1900001n;
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 0 }), t0);
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { numRedFlagPeriods: 2 }), t0 + 500);
      assert.equal(f1TelemetryState.numRedFlags, 2);
      assert.equal(f1TelemetryState.redFlagActive, true);
      clearF1PendingVoiceAlerts();

      // Rewind to frame 10 via FLBK
      processF1UdpPacketBuffer(
        buildEventPacket(2025, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, 'FLBK', {
          flashbackFrameIdentifier: 10,
          flashbackSessionTime: 10.0,
        }),
        t0 + 1_000
      );
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 22 }, { numRedFlagPeriods: 0 }), t0 + 1_200);
      assert.equal(f1TelemetryState.numRedFlags, 0, 'FLBK must allow downward counter reset 2 -> 0');
      assert.equal(f1TelemetryState.redFlagActive, false, 'FLBK clears active Red Flag');
      clearF1PendingVoiceAlerts();

      // Subsequent 0 -> 1 triggers cleanly
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 15, overallFrameIdentifier: 25 }, { numRedFlagPeriods: 1 }), t0 + 1_800);
      assert.equal(f1TelemetryState.numRedFlags, 1);
      assert.equal(f1TelemetryState.redFlagActive, true);
      assert.equal(drainVoiceAlertTexts(t0 + 1_850).length, 1);
    }

    // 19b. Session UID switch resets numRedFlags 2 -> 0 cleanly
    {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: 1900010n, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 2 }), t0);
      assert.equal(f1TelemetryState.numRedFlags, 2);
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: 1900011n, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0 + 500);
      assert.equal(f1TelemetryState.numRedFlags, 0, 'session switch resets numRedFlags to 0');
      assert.equal(f1TelemetryState.redFlagActive, false);
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: 1900011n, frameIdentifier: 2, overallFrameIdentifier: 2 }, { numRedFlagPeriods: 1 }), t0 + 1_000);
      assert.equal(f1TelemetryState.redFlagActive, true);
      assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1);
    }

    // 19c. Packet format switch (2025 -> 2024) resets numRedFlags 2 -> 0 cleanly
    {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = 1900020n;
      processF1UdpPacketBuffer(buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 2 }), t0);
      assert.equal(f1TelemetryState.numRedFlags, 2);
      processF1UdpPacketBuffer(buildSessionPacket(2024, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 }, { numRedFlagPeriods: 0 }), t0 + 500);
      assert.equal(f1TelemetryState.numRedFlags, 0, 'format switch resets numRedFlags to 0');
      assert.equal(f1TelemetryState.redFlagActive, false);
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(buildSessionPacket(2024, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 }, { numRedFlagPeriods: 1 }), t0 + 1_000);
      assert.equal(f1TelemetryState.redFlagActive, true);
      assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1);
    }

    // 19d. Post-outage (>20s) recalibration allows downward reset 2 -> 0 and subsequent 0 -> 1 triggers
    {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = 1900030n;
      processF1UdpPacketBuffer(buildSessionPacket(2026, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 2 }), t0);
      assert.equal(f1TelemetryState.numRedFlags, 2);
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(buildCarTelemetryPacket(2026, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { speedKmh: 260 }), t0 + 35_000);
      processF1UdpPacketBuffer(buildSessionPacket(2026, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, { numRedFlagPeriods: 0 }), t0 + 35_100);
      assert.equal(f1TelemetryState.numRedFlags, 0, 'post-outage recalibration resets numRedFlags 2 -> 0');
      assert.equal(f1TelemetryState.redFlagActive, false);
      assert.deepEqual(drainVoiceAlertTexts(t0 + 35_150), []);
      processF1UdpPacketBuffer(buildSessionPacket(2026, { sessionUID: uid, frameIdentifier: 55, overallFrameIdentifier: 55 }, { numRedFlagPeriods: 1 }), t0 + 36_000);
      assert.equal(f1TelemetryState.redFlagActive, true, '0->1 after downward recalibration triggers cleanly');
      assert.equal(drainVoiceAlertTexts(t0 + 36_050).length, 1);
    }
  });

  it('20. rolls back pending RDFL reconciliation floor on Flashback (FLBK) so a subsequent real 0 -> 1 is never masked', () => {
    for (const fmt of ALL_FORMATS) {
      resetF1SessionTelemetryState();
      clearF1PendingVoiceAlerts();
      const uid = BigInt(2000000 + fmt);
      const t0 = 1_762_600_000_000 + fmt * 10_000;

      // Baseline at frame 10 with numRedFlags=0
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 0 }),
        t0
      );
      clearF1PendingVoiceAlerts();

      // Unreconciled RDFL at frame 20 sets rdflPendingCounterFloor=1
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, 'RDFL'),
        t0 + 1_000
      );
      assert.equal(f1TelemetryState.redFlagActive, true);
      clearF1PendingVoiceAlerts();

      // Flashback rewinds to frame 10 (before the RDFL)
      processF1UdpPacketBuffer(
        buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, 'FLBK', {
          flashbackFrameIdentifier: 10,
          flashbackSessionTime: 10.0,
        }),
        t0 + 1_500
      );
      assert.equal(f1TelemetryState.redFlagActive, false, `FLBK clears redFlagActive for ${fmt}`);

      // Game sends normal Session(0) then later a genuine 0 -> 1 Red Flag without RDFL
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 22 }, { numRedFlagPeriods: 0 }),
        t0 + 2_000
      );
      clearF1PendingVoiceAlerts();
      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 18, overallFrameIdentifier: 28 }, { numRedFlagPeriods: 1 }),
        t0 + 2_500
      );
      assert.equal(f1TelemetryState.redFlagActive, true, `rolled-back FLBK must not mask subsequent 0->1 for ${fmt}`);
      assert.equal(f1TelemetryState.numRedFlags, 1);
      const alerts = drainVoiceAlertTexts(t0 + 2_550);
      assert.equal(alerts.length, 1, `subsequent 0->1 emits 1 alert after FLBK rollback for ${fmt}`);
      assert.match(alerts[0], /Bandeira vermelha/i);
    }
  });

  it('21. reconciles all three Red Flag sources (Packet 1, RDFL, Packet 7 vehicleFiaFlags=4) across 2023–2026 without post-LGOT reactivation, duplicate alerts, or loss of a 2nd genuine suspension', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(2100000 + fmt * 100);
      const t0 = 1_763_000_000_000 + fmt * 100_000;

      // 21a. Defect 1: Packet 1(0) -> Packet 7(flag=4) -> LGOT -> Packet 1(1), followed by 2nd genuine suspension Packet 1(2)
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        const firstAlerts = drainVoiceAlertTexts(t0 + 1_050);
        assert.equal(firstAlerts.length, 1, `21a Packet 7 flag=4 emits 1 alert for ${fmt}`);
        assert.match(firstAlerts[0], /Bandeira vermelha/i);

        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        drainVoiceAlertTexts(t0 + 2_050);

        // Delayed Packet 1(1) from the just-ended suspension MUST NOT re-activate Red Flag
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 1 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, false, `21a delayed Packet 1(1) must not re-activate for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `21a numRedFlags reconciled to 1 for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 3_050), [], `21a no alert on delayed Packet 1(1) for ${fmt}`);

        // 2nd genuine suspension (1 -> 2) MUST activate and announce
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 2 }), t0 + 5_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `21a 2nd suspension 1->2 activates for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2, `21a numRedFlags=2 for ${fmt}`);
        const secondAlerts = drainVoiceAlertTexts(t0 + 5_050);
        assert.equal(secondAlerts.length, 1, `21a 2nd suspension emits 1 alert for ${fmt}`);
        assert.match(secondAlerts[0], /Bandeira vermelha/i);
      }

      // 21b. Defect 2: Packet 1(0) -> Packet 7(flag=4) -> RDFL (+10s) -> LGOT -> Packet 1(1) -> 2nd suspension Packet 1(2)
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1, `21b Packet 7 flag=4 emits 1 alert for ${fmt}`);

        // RDFL arrives 10s later for the SAME suspension -> promotes redFlagActive=true with 0 duplicate alerts
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, 'RDFL'), t0 + 11_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `21b RDFL promotes global redFlagActive for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 11_050), [], `21b RDFL +10s must not duplicate alert for ${fmt}`);

        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'LGOT'), t0 + 15_000);
        drainVoiceAlertTexts(t0 + 15_050);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 31, overallFrameIdentifier: 31 }, { numRedFlagPeriods: 1 }), t0 + 16_000);
        assert.equal(f1TelemetryState.redFlagActive, false, `21b post-LGOT Packet 1(1) absorbed cleanly for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 16_050), [], `21b no alert on post-LGOT Packet 1(1) for ${fmt}`);

        // 2nd genuine suspension via RDFL triggers cleanly
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 40, overallFrameIdentifier: 40 }, 'RDFL'), t0 + 18_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `21b 2nd genuine RDFL activates for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 18_050).length, 1, `21b 2nd genuine RDFL emits 1 alert for ${fmt}`);
      }

      // 21c. Defect 3: Packet 1(0) -> Packet 7(flag=4) -> Packet 1(1) (+10s) -> LGOT -> 2nd suspension Packet 1(2)
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 3n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1, `21c Packet 7 flag=4 emits 1 alert for ${fmt}`);

        // Packet 1(1) arrives 10s later for the SAME suspension -> promotes redFlagActive=true with 0 duplicate alerts
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { numRedFlagPeriods: 1 }), t0 + 11_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `21c Packet 1(1) +10s promotes global redFlagActive for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `21c numRedFlags=1 for ${fmt}`);
        assert.equal(
          evaluateF1EffectiveCombatAuthorization(f1TelemetryState, t0 + 11_050).raceControlState,
          'RED_FLAG',
          `21c Race Control stays RED_FLAG after Packet 1(1) promotion for ${fmt}`
        );
        assert.deepEqual(drainVoiceAlertTexts(t0 + 11_050), [], `21c Packet 1(1) +10s must not duplicate alert for ${fmt}`);

        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'LGOT'), t0 + 15_000);
        drainVoiceAlertTexts(t0 + 15_050);

        // 2nd genuine suspension (1 -> 2) triggers cleanly
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 40, overallFrameIdentifier: 40 }, { numRedFlagPeriods: 2 }), t0 + 17_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `21c 2nd suspension 1->2 activates for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 17_050).length, 1, `21c 2nd suspension emits 1 alert for ${fmt}`);
      }

      // 21d. All 6 arrival permutations of (P1, RDFL, P7) for the same suspension -> exactly 1 alert, then LGOT -> 2nd suspension triggers
      const permutations: Array<readonly ('P1' | 'RDFL' | 'P7')[]> = [
        ['P1', 'RDFL', 'P7'],
        ['P1', 'P7', 'RDFL'],
        ['RDFL', 'P1', 'P7'],
        ['RDFL', 'P7', 'P1'],
        ['P7', 'RDFL', 'P1'],
        ['P7', 'P1', 'RDFL'],
      ];
      for (let pIdx = 0; pIdx < permutations.length; pIdx++) {
        const order = permutations[pIdx];
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + BigInt(10 + pIdx);
        let nowMs = t0;
        let frame = 1;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, { numRedFlagPeriods: 0 }), nowMs);
        clearF1PendingVoiceAlerts();

        let totalAlerts = 0;
        for (const src of order) {
          nowMs += 5_000;
          frame += 10;
          if (src === 'P1') {
            processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, { numRedFlagPeriods: 1 }), nowMs);
          } else if (src === 'RDFL') {
            processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, 'RDFL'), nowMs);
          } else {
            processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, { vehicleFiaFlags: 4 }), nowMs);
          }
          totalAlerts += drainVoiceAlertTexts(nowMs + 50).length;
        }
        assert.equal(totalAlerts, 1, `21d permutation ${order.join('->')} must emit exactly 1 alert for ${fmt}`);
        assert.equal(f1TelemetryState.redFlagActive, true, `21d permutation ${order.join('->')} keeps redFlagActive=true for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1, `21d permutation ${order.join('->')} numRedFlags=1 for ${fmt}`);

        // LGOT clears suspension, then 2nd suspension (1 -> 2) triggers cleanly
        nowMs += 2_000;
        frame += 10;
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, 'LGOT'), nowMs);
        drainVoiceAlertTexts(nowMs + 50);

        nowMs += 2_000;
        frame += 10;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame }, { numRedFlagPeriods: 2 }), nowMs);
        assert.equal(f1TelemetryState.redFlagActive, true, `21d 2nd suspension after ${order.join('->')} activates for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(nowMs + 50).length, 1, `21d 2nd suspension after ${order.join('->')} emits 1 alert for ${fmt}`);
      }
    }
  });

  it('22. preserves anti-false-negative bounds and packet-loss resilience when Packet 7 (vehicleFiaFlags=4) initiates Red Flag across 2023–2026', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(2200000 + fmt * 100);
      const t0 = 1_763_100_000_000 + fmt * 100_000;

      // 22a. Packet loss: P1(0) -> P7(4) -> LGOT -> P1(2) (P1(1) & RDFL #2 lost) -> triggers immediately on 2 > floor(1)
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        drainVoiceAlertTexts(t0 + 1_050);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        drainVoiceAlertTexts(t0 + 2_050);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 2 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `22a P1(2) > floor(1) triggers immediately for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 3_050).length, 1, `22a P1(2) emits alert for ${fmt}`);
      }

      // 22b. Bounded post-LGOT window: P1(0) -> P7(4) -> LGOT -> P1(0) -> P1(1) triggers on later 1
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        drainVoiceAlertTexts(t0 + 1_050);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, 'LGOT'), t0 + 2_000);
        drainVoiceAlertTexts(t0 + 2_050);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, { numRedFlagPeriods: 0 }), t0 + 3_000);
        assert.equal(f1TelemetryState.redFlagActive, false);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { numRedFlagPeriods: 1 }), t0 + 4_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `22b expired floor never masks later 0->1 for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 4_050).length, 1, `22b later 0->1 emits alert for ${fmt}`);
      }

      // 22c. P7(4) arrives BEFORE first Packet 1 -> P1(0) baseline -> P1(1) (+10s) reconciles without duplicate alert
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 3n;
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { vehicleFiaFlags: 4 }), t0);
        assert.equal(drainVoiceAlertTexts(t0 + 50).length, 1, `22c initial P7(4) emits 1 alert for ${fmt}`);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { numRedFlagPeriods: 0 }), t0 + 500);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 550), []);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { numRedFlagPeriods: 1 }), t0 + 10_500);
        assert.equal(f1TelemetryState.redFlagActive, true, `22c P1(1) promotes redFlagActive=true for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 10_550), [], `22c no duplicate alert on P1(1) for ${fmt}`);
      }

      // 22d. Repeated P7(4) 10s later (past 2.5s status freshness) during same suspension -> 0 duplicate alerts
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 4n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1);
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { vehicleFiaFlags: 4 }), t0 + 11_000);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 11_050), [], `22d repeated P7(4) +10s must not duplicate alert for ${fmt}`);
      }

      // 22e. Green recovery without LGOT (newer green P1(0) + 2x green P7(1)) bounds pending floor so a later 0->1 triggers cleanly
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 5n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        drainVoiceAlertTexts(t0 + 1_050);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 0 }), t0 + 1_500);
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 6, overallFrameIdentifier: 6 }, { vehicleFiaFlags: 1 }), t0 + 1_700);
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 7, overallFrameIdentifier: 7 }, { vehicleFiaFlags: 1 }), t0 + 1_900);
        // Next Packet 1(0) expires bounded floor
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 8, overallFrameIdentifier: 8 }, { numRedFlagPeriods: 0 }), t0 + 2_200);
        // Subsequent real 0 -> 1 triggers immediately (outside 6s identical-text radio debounce)
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 }, { numRedFlagPeriods: 1 }), t0 + 9_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `22e later real 0->1 triggers after green recovery for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 9_050).length, 1, `22e later real 0->1 emits alert for ${fmt}`);
      }
    }
  });

  it('23. rolls back Packet 7 (vehicleFiaFlags=4) pending reconciliation floor cleanly on Flashback (FLBK) across 2023–2026', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(2300000 + fmt * 100);
      const t0 = 1_763_200_000_000 + fmt * 100_000;

      // 23a. P1(0)@10 -> P7(4)@20 -> FLBK->10 -> P1(0)@12 -> P1(1)@18 triggers cleanly
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        assert.equal(drainVoiceAlertTexts(t0 + 1_050).length, 1);

        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, 'FLBK', {
            flashbackFrameIdentifier: 10,
            flashbackSessionTime: 10.0,
          }),
          t0 + 1_500
        );
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 22 }, { numRedFlagPeriods: 0 }), t0 + 2_000);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 18, overallFrameIdentifier: 28 }, { numRedFlagPeriods: 1 }), t0 + 2_500);
        assert.equal(f1TelemetryState.redFlagActive, true, `23a post-FLBK 0->1 triggers for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 2_550).length, 1, `23a post-FLBK 0->1 emits alert for ${fmt}`);
      }

      // 23b. P1(0)@10 -> P7(4)@20 -> LGOT@30 -> FLBK->10 -> P1(0)@12 -> P1(1)@18 triggers cleanly
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        drainVoiceAlertTexts(t0 + 1_050);
        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, 'LGOT'), t0 + 2_000);
        drainVoiceAlertTexts(t0 + 2_050);

        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 31, overallFrameIdentifier: 31 }, 'FLBK', {
            flashbackFrameIdentifier: 10,
            flashbackSessionTime: 10.0,
          }),
          t0 + 2_500
        );
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 32 }, { numRedFlagPeriods: 0 }), t0 + 3_000);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 18, overallFrameIdentifier: 38 }, { numRedFlagPeriods: 1 }), t0 + 3_500);
        assert.equal(f1TelemetryState.redFlagActive, true, `23b post-LGOT+FLBK 0->1 triggers for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 3_550).length, 1, `23b post-LGOT+FLBK 0->1 emits alert for ${fmt}`);
      }
    }
  });

  it('24. handles reconnection (>20s outage) cleanly with Packet 7 (vehicleFiaFlags=4) both before and during recovery across 2023–2026', () => {
    for (const fmt of ALL_FORMATS) {
      const uidBase = BigInt(2400000 + fmt * 100);
      const t0 = 1_763_300_000_000 + fmt * 100_000;

      // 24a. Pre-outage P7(4) -> 35s blackout -> P6 -> P1(1) recalibrates silently -> subsequent P1(2) triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 1n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 0 }), t0);
        clearF1PendingVoiceAlerts();
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, { vehicleFiaFlags: 4 }), t0 + 1_000);
        drainVoiceAlertTexts(t0 + 1_050);

        // 35s blackout (race restarted during blackout)
        processF1UdpPacketBuffer(buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { speedKmh: 280 }), t0 + 36_000);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, { numRedFlagPeriods: 1 }), t0 + 36_100);
        assert.equal(f1TelemetryState.redFlagActive, false, `24a post-outage P1(1) recalibrates silently for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 1);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 36_150), []);

        // Genuine 2nd Red Flag (1 -> 2) triggers cleanly with alert
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, { numRedFlagPeriods: 2 }), t0 + 37_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `24a post-recalibration 1->2 activates for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 37_050).length, 1, `24a post-recalibration 1->2 emits 1 alert for ${fmt}`);
      }

      // 24b. 35s blackout -> P6 -> live P7(4) -> RDFL (+5s) -> P1(2) preserves active Red Flag with exactly 1 alert, then LGOT -> 2->3 triggers
      {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = uidBase + 2n;
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { numRedFlagPeriods: 1 }), t0);
        clearF1PendingVoiceAlerts();

        processF1UdpPacketBuffer(buildCarTelemetryPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, { speedKmh: 210 }), t0 + 35_000);
        processF1UdpPacketBuffer(buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 51, overallFrameIdentifier: 51 }, { vehicleFiaFlags: 4 }), t0 + 35_050);
        assert.equal(drainVoiceAlertTexts(t0 + 35_080).length, 1, `24b live post-outage P7(4) emits 1 alert for ${fmt}`);

        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 55, overallFrameIdentifier: 55 }, 'RDFL'), t0 + 40_050);
        assert.equal(f1TelemetryState.redFlagActive, true, `24b follow-up RDFL promotes global redFlagActive for ${fmt}`);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 40_080), [], `24b follow-up RDFL must not duplicate alert for ${fmt}`);

        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 56, overallFrameIdentifier: 56 }, { numRedFlagPeriods: 2 }), t0 + 40_150);
        assert.equal(f1TelemetryState.redFlagActive, true, `24b P1(2) calibration preserves active Red Flag for ${fmt}`);
        assert.equal(f1TelemetryState.numRedFlags, 2);
        assert.deepEqual(drainVoiceAlertTexts(t0 + 40_200), [], `24b P1(2) calibration emits 0 duplicate alerts for ${fmt}`);

        processF1UdpPacketBuffer(buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 65, overallFrameIdentifier: 65 }, 'LGOT'), t0 + 42_000);
        drainVoiceAlertTexts(t0 + 42_050);
        processF1UdpPacketBuffer(buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 70, overallFrameIdentifier: 70 }, { numRedFlagPeriods: 3 }), t0 + 43_000);
        assert.equal(f1TelemetryState.redFlagActive, true, `24b subsequent 2->3 triggers for ${fmt}`);
        assert.equal(drainVoiceAlertTexts(t0 + 43_050).length, 1, `24b subsequent 2->3 emits 1 alert for ${fmt}`);
      }
    }
  });

  it('25. preserves Safety Car and VSC lifecycles and reconciles SC/VSC escalation to Red Flag across all three sources (2023–2026)', () => {
    for (const fmt of ALL_FORMATS) {
      for (const scMode of [
        { label: 'SC', status: F1SafetyCarStatus.FULL_SAFETY_CAR, expectedState: 'FULL_SAFETY_CAR' as const },
        { label: 'VSC', status: F1SafetyCarStatus.VIRTUAL_SAFETY_CAR, expectedState: 'VIRTUAL_SAFETY_CAR' as const },
      ]) {
        resetF1SessionTelemetryState();
        clearF1PendingVoiceAlerts();
        const uid = BigInt(2500000 + fmt * 10 + scMode.status);
        let nowMs = 1_763_400_000_000 + fmt * 10_000;

        seedGreenCombatBaseline(fmt, uid, nowMs);

        // Deploy SC / VSC via Session + SCAR
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 20, overallFrameIdentifier: 20 }, { safetyCarStatus: scMode.status, numRedFlagPeriods: 0 }),
          (nowMs += 500)
        );
        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 21, overallFrameIdentifier: 21 }, 'SCAR', {
            safetyCarType: scMode.status,
            safetyCarEventType: 0,
          }),
          (nowMs += 100)
        );
        const scAuth = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
        assert.equal(scAuth.raceControlState, scMode.expectedState, `25 ${scMode.label} active for ${fmt}`);
        assert.equal(scAuth.raceControlAuthorized, false, `25 ${scMode.label} blocks combat for ${fmt}`);
        drainVoiceAlertTexts(nowMs + 50);

        // Escalate SC/VSC to Red Flag via Packet 7(flag=4) -> RDFL (+10s) -> Packet 1(1, SC=NONE) (+5s)
        processF1UdpPacketBuffer(
          buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 30, overallFrameIdentifier: 30 }, { vehicleFiaFlags: 4 }),
          (nowMs += 500)
        );
        const rf1 = drainVoiceAlertTexts(nowMs + 50);
        assert.equal(rf1.length, 1, `25 ${scMode.label}->P7(4) emits 1 Red Flag alert for ${fmt}`);
        assert.match(rf1[0], /Bandeira vermelha/i);
        assert.equal(
          evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50).raceControlState,
          'RED_FLAG',
          `25 ${scMode.label}->P7(4) escalates to RED_FLAG for ${fmt}`
        );

        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 50, overallFrameIdentifier: 50 }, 'RDFL'),
          (nowMs += 10_000)
        );
        assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), [], `25 ${scMode.label}->P7(4)->RDFL +10s emits 0 duplicate alerts for ${fmt}`);

        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 60, overallFrameIdentifier: 60 }, { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }),
          (nowMs += 5_000)
        );
        assert.deepEqual(drainVoiceAlertTexts(nowMs + 50), [], `25 ${scMode.label}->P7(4)->RDFL->P1(1) emits 0 duplicate alerts for ${fmt}`);
        assert.equal(f1TelemetryState.redFlagActive, true);
        assert.equal(f1TelemetryState.numRedFlags, 1);

        // LGOT clears Red Flag and allows normal restart
        processF1UdpPacketBuffer(
          buildEventPacket(fmt, { sessionUID: uid, frameIdentifier: 70, overallFrameIdentifier: 70 }, 'LGOT'),
          (nowMs += 2_000)
        );
        assert.equal(f1TelemetryState.redFlagActive, false, `25 ${scMode.label} post-LGOT clears Red Flag for ${fmt}`);
        drainVoiceAlertTexts(nowMs + 50);

        // Fresh green telemetry restores GREEN race control
        processF1UdpPacketBuffer(
          buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 75, overallFrameIdentifier: 75 }, { safetyCarStatus: F1SafetyCarStatus.NONE, numRedFlagPeriods: 1 }),
          (nowMs += 200)
        );
        processF1UdpPacketBuffer(
          buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 76, overallFrameIdentifier: 76, playerCarIndex: 0 }, [{ carIndex: 0, carPosition: 4, currentLapNum: 7, lapDistance: 1400, pitStatus: 0 }]),
          (nowMs += 50)
        );
        processF1UdpPacketBuffer(
          buildCarStatusPacket(fmt, { sessionUID: uid, frameIdentifier: 77, overallFrameIdentifier: 77, playerCarIndex: 0 }, { vehicleFiaFlags: 1, drsAllowed: 1 }),
          (nowMs += 50)
        );
        const greenAfter = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs + 50);
        assert.equal(greenAfter.raceControlState, 'GREEN', `25 ${scMode.label} green restored after LGOT for ${fmt}`);
        assert.equal(greenAfter.raceControlAuthorized, true, `25 ${scMode.label} raceControlAuthorized restored for ${fmt}`);
      }
    }
  });
});
