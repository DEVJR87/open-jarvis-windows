/**
 * STARK VALIDATION — P1-02 PERMANENT REGRESSION SUITE
 *
 * Covers Packet 2 LapData `carPosition === 0` during grid, pit-lane, box, and flashback transitions
 * across formats 2023, 2024, 2025, and 2026 (inferred), verifying:
 * - Zero `layout_unverified` rejections on valid structural Packet 2 with `carPosition === 0`
 * - Zero `P0` leaks across voice alerts, post-race summaries, radio local queries, HUD API, and Overlay
 * - Zero stale position reuse, false overtakes, false losses, or mid-race reconnect chatter
 * - Track Map preservation and layout-lock security rejection on isolated/uncorroborated dummy buffers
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
  popNextValidF1VoiceAlert,
  confirmF1RadioAlertClientDelivery,
  clearF1PendingVoiceAlerts,
  buildF1TelemetryApiSnapshot,
  buildF1StandingsAndGapsFacts,
  buildF1StrategicFacts,
  matchF1RadioLocalQuery,
  getSupportedF1FormatSpec,
  getF1ServerGenerationId,
  getF1PositionAnnouncementTrackerSnapshot,
} from '../../src/server/f1TelemetryEngine.ts';
import { evaluateVirtualRaceStrategy } from '../../src/server/raceStrategyEngine.ts';
import {
  resetF1TrackMapState,
  buildF1TrackMapSnapshot,
} from '../../src/server/f1TrackMapEngine.ts';
import { buildReadOnlyF1OverlayTelemetrySnapshot } from '../../src/server/f1OverlayEngine.ts';
import { resetRadioArbiterState } from '../../src/server/radioArbiter.ts';

import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts.ts';
import {
  writeF1Header,
  buildSessionPacket,
  buildLapDataPacket,
  buildMotionPacket,
  buildParticipantsPacket,
  buildEventPacket,
  buildFinalClassificationPacket,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';

function drainAllQueuedAlerts(nowMs: number): Array<{ alertId?: string; text: string; category?: string }> {
  const out: Array<{ alertId?: string; text: string; category?: string }> = [];
  for (let i = 0; i < 16; i++) {
    const item = popNextValidF1VoiceAlert(nowMs + i);
    if (!item) break;
    out.push({ alertId: item.alertId, text: item.text, category: item.category });
  }
  return out;
}

function confirmAlertPlayed(alertId: string | undefined, nowMs: number): void {
  if (!alertId) return;
  confirmF1RadioAlertClientDelivery({
    alertId,
    sessionUID: f1TelemetryState.sessionUID,
    serverGenerationId: getF1ServerGenerationId(),
    state: 'PLAYED',
    nowMs,
  });
}

describe('Block 4 — P1-02: Packet 2 LapData carPosition === 0 Grid / Pit / Box Transitions', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
  });

  beforeEach(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('p1_02_test_reset');
    clearF1PendingVoiceAlerts('session_reset');
  });

  after(() => {
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('p1_02_test_cleanup');
    clearF1PendingVoiceAlerts('session_reset');
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('[P1-02 MIGRATED] accepts valid Packet 2 LapData with carPosition === 0 after lock without layout_unverified rejection', () => {
    const uid = 50505050505n;
    const nowMs = 1_760_010_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }),
      nowMs
    );
    const initialLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 1, pitStatus: 0 },
      ]),
      nowMs + 50
    );
    assert.equal(initialLap.accepted, true);
    assert.equal(f1TelemetryState.position, 5);

    const zeroPosLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, pitStatus: 2 },
      ]),
      nowMs + 100
    );
    assert.equal(zeroPosLap.accepted, true);
    assert.equal(zeroPosLap.reason, 'none');
    assert.equal(f1TelemetryState.pitStatus, 2);
    assert.equal(f1TelemetryState.position, 0);
  });

  it('handles pre-start / formation grid carPosition === 0 then start transition 0 -> P8 cleanly with zero P0 and single radio lock', () => {
    const uid = 51000000001n;
    let nowMs = 1_761_000_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { safetyCarStatus: 3, totalLaps: 14 }
      ),
      nowMs
    );

    // Pre-start grid frames before carPosition resolves (lap 0 / 1, pitStatus 0, carPos 0)
    for (let f = 2; f <= 4; f++) {
      nowMs += 50;
      const res = processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: f, overallFrameIdentifier: f }, [
          { carIndex: 0, carPosition: 0, currentLapNum: 0, pitStatus: 0, driverStatus: 4, resultStatus: 2 },
        ]),
        nowMs
      );
      assert.equal(res.accepted, true, `Grid frame ${f} with carPosition=0 must be accepted`);
      assert.equal(f1TelemetryState.position, 0);
      assert.equal(f1TelemetryState.hasAnnouncedSessionRadioLock, false);
    }

    const preStartAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of preStartAlerts) {
      assert.equal(/\bP0\b/.test(a.text), false, `Unexpected P0 in alert: ${a.text}`);
    }

    // Green start resolves carPosition = 8 on lap 1
    nowMs += 100;
    const startRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 8, currentLapNum: 1, pitStatus: 0, driverStatus: 4, resultStatus: 2 },
      ]),
      nowMs
    );
    assert.equal(startRes.accepted, true);
    assert.equal(f1TelemetryState.position, 8);
    assert.equal(f1TelemetryState.hasAnnouncedSessionRadioLock, true);

    const startAlerts = drainAllQueuedAlerts(nowMs + 20);
    const lockAlerts = startAlerts.filter((a) => /Rádio ligado/i.test(a.text));
    assert.equal(lockAlerts.length, 1);
    assert.match(lockAlerts[0].text, /P8/);
    for (const a of startAlerts) {
      assert.equal(/\bP0\b/.test(a.text), false, `Unexpected P0 in alert: ${a.text}`);
    }
  });

  it('handles pit entry / box / exit transition P22 -> 0 -> P22 across official 2023, 2024, 2025 and inferred 2026 formats', () => {
    const formats: SupportedF1Format[] = [2023, 2024, 2025, 2026];
    let nowMs = 1_761_100_000_000;

    for (const fmt of formats) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      clearF1PendingVoiceAlerts('session_reset');

      const uid = BigInt(52000000 + fmt);
      const totalCars = fmt === 2026 ? 24 : 22;
      const carP22 = 21; // carIndex=21 is car 22

      nowMs += 100;
      const sessRes = processF1UdpPacketBuffer(
        buildSessionPacket(
          fmt,
          { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1, playerCarIndex: carP22 },
          { totalLaps: 14 }
        ),
        nowMs
      );
      assert.equal(sessRes.accepted, true, `Format ${fmt} session must be accepted`);

      const overridesP22 = Array.from({ length: totalCars }, (_, idx) => ({
        carIndex: idx,
        carPosition: idx === carP22 ? 22 : idx < carP22 ? idx + 1 : idx + 1,
        currentLapNum: 3,
        pitStatus: 0,
      }));

      nowMs += 100;
      const onTrackRes = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10, playerCarIndex: carP22 }, overridesP22),
        nowMs
      );
      assert.equal(onTrackRes.accepted, true, `Format ${fmt} initial P22 must be accepted`);
      assert.equal(f1TelemetryState.position, 22);

      // Consume initial lock alert so recovery later does NOT re-announce lock
      const initAlerts = drainAllQueuedAlerts(nowMs + 20);
      assert.ok(initAlerts.length >= 1);
      confirmAlertPlayed(initAlerts[0]?.alertId, nowMs + 40);

      // Pit entry (pitStatus=1, carPos=22) -> in pit box (pitStatus=2, carPos=0)
      nowMs += 500;
      const pitEntryRes = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11, playerCarIndex: carP22 }, [
          { carIndex: carP22, carPosition: 22, currentLapNum: 3, pitStatus: 1, driverStatus: 2 },
        ]),
        nowMs
      );
      assert.equal(pitEntryRes.accepted, true);
      assert.equal(f1TelemetryState.pitStatus, 1);

      nowMs += 500;
      const pitBoxZeroRes = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12, playerCarIndex: carP22 }, [
          { carIndex: carP22, carPosition: 0, currentLapNum: 3, pitStatus: 2, driverStatus: 0 },
        ]),
        nowMs
      );
      assert.equal(pitBoxZeroRes.accepted, true, `Format ${fmt} pit box carPosition=0 must be accepted`);
      assert.equal(pitBoxZeroRes.reason, 'none');
      assert.equal(f1TelemetryState.pitStatus, 2);
      assert.equal(f1TelemetryState.position, 0);

      // Recovery back on track (pitStatus=0, carPos=22)
      nowMs += 4000;
      const recoveryRes = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 13, overallFrameIdentifier: 13, playerCarIndex: carP22 }, [
          { carIndex: carP22, carPosition: 22, currentLapNum: 3, pitStatus: 0, driverStatus: 3 },
        ]),
        nowMs
      );
      assert.equal(recoveryRes.accepted, true);
      assert.equal(f1TelemetryState.pitStatus, 0);
      assert.equal(f1TelemetryState.position, 22);

      const postAlerts = drainAllQueuedAlerts(nowMs + 20);
      for (const a of postAlerts) {
        assert.equal(/\bP0\b/.test(a.text), false, `Format ${fmt} leaked P0: ${a.text}`);
        assert.equal(/Rádio ligado|Rádio reconectado/i.test(a.text), false, `Format ${fmt} leaked false lock/reconnect: ${a.text}`);
      }
      const pitExitAlert = postAlerts.find((a) => /Saída da box/i.test(a.text));
      assert.ok(pitExitAlert, `Format ${fmt} expected pit exit alert on recovery`);
      assert.match(pitExitAlert.text, /P22/);
    }
  });

  it('recovers across P5 -> 0 -> P3 transition without false overtake P0, false loss, or mid-race lock chatter', () => {
    const uid = 53000000001n;
    let nowMs = 1_761_200_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { totalLaps: 20 }
      ),
      nowMs
    );
    nowMs += 100;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const lockAlerts = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(lockAlerts.length, 1);
    confirmAlertPlayed(lockAlerts[0].alertId, nowMs + 50);

    // On-track transient carPosition === 0
    nowMs += 3000;
    const zeroRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(zeroRes.accepted, true);
    assert.equal(f1TelemetryState.position, 0);
    assert.equal(drainAllQueuedAlerts(nowMs + 10).length, 0);

    // Reappears at P3 (improved from P5)
    nowMs += 500;
    const p3Initial = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 3, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(p3Initial.accepted, true);
    assert.equal(f1TelemetryState.position, 3);
    const recAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of recAlerts) {
      assert.equal(/\bP0\b/.test(a.text), false, `Leaked P0: ${a.text}`);
      assert.equal(/Rádio ligado|Rádio reconectado|Descemos|Caímos|Vitória/i.test(a.text), false, `Forbidden alert during P5->0->P3: ${a.text}`);
    }

    // Hold P3 for > 1s stabilizer window — must stay P3 cleanly with no crash or false P0 alert
    nowMs += 1200;
    const p3Settled = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 3, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(p3Settled.accepted, true);
    assert.equal(f1TelemetryState.position, 3);
    const settledAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of settledAlerts) {
      assert.equal(/\bP0\b/.test(a.text), false);
    }
  });

  it('never reuses stale position in standings or virtual strategy while carPosition === 0 persists', () => {
    const uid = 54000000001n;
    let nowMs = 1_761_300_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { totalLaps: 20 }
      ),
      nowMs
    );
    nowMs += 100;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 6, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(f1TelemetryState.position, 5);
    assert.equal(buildF1StandingsAndGapsFacts(nowMs + 10).playerPosition, 5);

    // Drop to sustained carPosition=0 (both on-track and pit-lane)
    nowMs += 200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 6, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(f1TelemetryState.position, 0);

    const standingsTrackZero = buildF1StandingsAndGapsFacts(nowMs + 10);
    assert.equal(standingsTrackZero.playerPosition, null);
    assert.equal(standingsTrackZero.standings.some((e) => e.carPosition === 0), false);

    const stratTrackZero = evaluateVirtualRaceStrategy(buildF1StrategicFacts(nowMs + 10));
    assert.equal(stratTrackZero.dataAvailability, 'unavailable_or_stale');
    assert.equal(stratTrackZero.actualPosition, null);

    // Pit-lane sustained carPosition=0
    nowMs += 200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 6, pitStatus: 2 },
      ]),
      nowMs
    );
    assert.equal(f1TelemetryState.position, 0);
    assert.equal(f1TelemetryState.pitStatus, 2);

    const standingsPitZero = buildF1StandingsAndGapsFacts(nowMs + 10);
    assert.equal(standingsPitZero.playerPosition, null);
    const stratPitZero = evaluateVirtualRaceStrategy(buildF1StrategicFacts(nowMs + 10));
    assert.equal(stratPitZero.dataAvailability, 'unavailable_or_stale');
    assert.equal(stratPitZero.actualPosition, null);
  });

  it('prevents P0 leaks across pit exit, lap summary, post-race summary, radio local queries, HUD API, and Overlay snapshot', () => {
    const uid = 55000000001n;
    let nowMs = 1_761_400_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { totalLaps: 14 }
      ),
      nowMs
    );
    nowMs += 50;
    processF1UdpPacketBuffer(
      buildParticipantsPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, name: 'STARK DRIVER', raceNumber: 1 },
        { carIndex: 1, name: 'VERSTAPPEN', raceNumber: 1 },
        { carIndex: 2, name: 'NORRIS', raceNumber: 4 },
      ]),
      nowMs
    );
    nowMs += 50;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 1, pitStatus: 0 },
      ]),
      nowMs
    );
    drainAllQueuedAlerts(nowMs + 10);

    // Pit entry -> pit exit while carPosition=0 + lap turnover 1 -> 4 while carPos=0
    nowMs += 3000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, pitStatus: 2 },
      ]),
      nowMs
    );
    nowMs += 8000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs
    );
    // Periodic lap summary trigger (lap 1 -> 5 on track with carPos=0)
    nowMs += 8000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 5, pitStatus: 0 },
      ]),
      nowMs
    );

    const radioAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of radioAlerts) {
      assert.equal(/\bP0\b/.test(a.text), false, `Alert contained P0: ${a.text}`);
    }

    // Check local queries while position === 0
    const queries = [
      'em que volta estamos',
      'como está a situação da corrida',
      'qual a distância para o líder',
      'quem está à nossa frente',
      'quem está atrás de nós',
      'quem é o nosso adversário direto',
    ];
    for (const q of queries) {
      const res = matchF1RadioLocalQuery(q, (t) => t, nowMs + 20);
      assert.ok(res, `Expected local query response for "${q}"`);
      assert.equal(/\bP0\b/.test(res.reply), false, `Query "${q}" leaked P0: ${res.reply}`);
      assert.equal(/\bP-1\b/.test(res.reply), false, `Query "${q}" leaked P-1: ${res.reply}`);
    }

    // Check API snapshot & Overlay telemetry snapshot while carPosition === 0
    const apiSnap = buildF1TelemetryApiSnapshot(nowMs + 20);
    assert.equal(apiSnap.position, 0);
    const overlaySnap = buildReadOnlyF1OverlayTelemetrySnapshot(nowMs + 20);
    assert.equal(overlaySnap.position, 0);

    // Check FINISHED + position === 0 post-race summary fallback (no P0!)
    nowMs += 1000;
    processF1UdpPacketBuffer(
      buildFinalClassificationPacket(2025, { sessionUID: uid, frameIdentifier: 100, overallFrameIdentifier: 100 }, [
        { carIndex: 0, position: 0, gridPosition: 5, numLaps: 14, points: 0, resultStatus: 3 },
      ]),
      nowMs
    );
    const postRacePoints = matchF1RadioLocalQuery('fizemos pontos na corrida', (t) => t, nowMs + 50);
    if (postRacePoints) {
      assert.equal(/\bP0\b/.test(postRacePoints.reply), false, `Post-race reply leaked P0: ${postRacePoints.reply}`);
    }
    const postRaceSummary = matchF1RadioLocalQuery('como correu a corrida no geral', (t) => t, nowMs + 60);
    if (postRaceSummary) {
      assert.equal(/\bP0\b/.test(postRaceSummary.reply), false, `Post-race summary leaked P0: ${postRaceSummary.reply}`);
      assert.match(postRaceSummary.reply, /sem posição final confirmada/i);
    }
  });

  it('restores silently without re-announcing "Rádio ligado" after Flashback (FLBK) followed by carPosition === 0 then P6', () => {
    const uid = 56000000001n;
    let nowMs = 1_761_500_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { totalLaps: 20 }
      ),
      nowMs
    );
    nowMs += 100;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs
    );
    const firstLock = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(firstLock.length, 1);
    confirmAlertPlayed(firstLock[0].alertId, nowMs + 40);

    // Trigger Flashback back to frame 6
    nowMs += 500;
    const flbkRes = processF1UdpPacketBuffer(
      buildEventPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 },
        'FLBK',
        { flashbackFrameIdentifier: 6, flashbackSessionTime: 10.0 }
      ),
      nowMs
    );
    assert.equal(flbkRes.accepted, true);
    assert.equal(flbkRes.flashbackDetected, true);
    assert.equal(f1TelemetryState.lastPositionLockContext, 'flashback');

    // Immediately post-FLBK LapData arrives with temporary carPosition === 0
    nowMs += 100;
    const flbkZeroRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 7, overallFrameIdentifier: 13 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(flbkZeroRes.accepted, true);
    assert.equal(f1TelemetryState.lastPositionLockContext, 'flashback');

    // Then P6 stabilizes
    nowMs += 100;
    const flbkP6Res = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 8, overallFrameIdentifier: 14 }, [
        { carIndex: 0, carPosition: 6, currentLapNum: 1, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(flbkP6Res.accepted, true);
    assert.equal(f1TelemetryState.position, 6);

    const postFlbkAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of postFlbkAlerts) {
      assert.equal(/Rádio ligado|Rádio reconectado|\bP0\b/i.test(a.text), false, `Forbidden alert post-FLBK: ${a.text}`);
    }
  });

  it('preserves Track Map availability and ingests telemetry during carPosition === 0 on UDP 2026', () => {
    const uid = 57000000001n;
    let nowMs = 1_761_600_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { trackId: 42, trackLengthM: 5200, totalLaps: 14 }
      ),
      nowMs
    );

    // Feed 5 valid on-track samples on Lap 1 within neighbor bucket distance (<= 20m) so Track Map corroborates geometry
    for (let s = 0; s < 5; s++) {
      nowMs += 200;
      const f = 2 + s;
      const lapDist = 200 + s * 10;
      const sessionTime = 10.5 + s * 0.2;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: f, overallFrameIdentifier: f, sessionTime }, [
          { carIndex: 0, carPosition: 10, currentLapNum: 1, lapDistance: lapDist, totalDistance: lapDist, pitStatus: 0, driverStatus: 1 },
        ]),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildMotionPacket(2026, { sessionUID: uid, frameIdentifier: f, overallFrameIdentifier: f, sessionTime }, [
          { carIndex: 0, x: 100 + s * 10, z: 20 },
        ]),
        nowMs + 10
      );
    }

    const beforeZeroSnap = buildF1TrackMapSnapshot(nowMs + 20, f1TelemetryState);
    assert.equal(beforeZeroSnap.available, true);
    assert.ok(beforeZeroSnap.observedBuckets >= 3);

    // On-track carPosition=0 + Motion sample: Packet 2 is accepted & Track Map remains alive
    nowMs += 200;
    const fZero = 10;
    const zeroSessionTime = 11.5;
    const zeroLapRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: fZero, overallFrameIdentifier: fZero, sessionTime: zeroSessionTime }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, lapDistance: 250, totalDistance: 250, pitStatus: 0, driverStatus: 1 },
      ]),
      nowMs
    );
    assert.equal(zeroLapRes.accepted, true);
    processF1UdpPacketBuffer(
      buildMotionPacket(2026, { sessionUID: uid, frameIdentifier: fZero, overallFrameIdentifier: fZero, sessionTime: zeroSessionTime }, [
        { carIndex: 0, x: 150, z: 20 },
      ]),
      nowMs + 10
    );

    const duringZeroSnap = buildF1TrackMapSnapshot(nowMs + 20, f1TelemetryState);
    assert.equal(duringZeroSnap.available, true);
    assert.equal(duringZeroSnap.trackId, 42);

    // Also test short pit-entry carPos=0 then recovery to P22 preserves Track Map within sampleFresh window
    nowMs += 500;
    const pitZeroRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11, sessionTime: 12.0 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, lapDistance: 300, totalDistance: 5500, pitStatus: 2, driverStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(pitZeroRes.accepted, true);

    nowMs += 500;
    const pitRecoverRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12, sessionTime: 12.5 }, [
        { carIndex: 0, carPosition: 22, currentLapNum: 2, lapDistance: 320, totalDistance: 5520, pitStatus: 0, driverStatus: 1 },
      ]),
      nowMs
    );
    assert.equal(pitRecoverRes.accepted, true);
    assert.equal(f1TelemetryState.position, 22);
    assert.equal(buildF1TrackMapSnapshot(nowMs + 20, f1TelemetryState).available, true);
  });

  it('rejects isolated uncorroborated zeroed buffers and ambiguous unknown-length carPosition=0 packets as layout_unverified', () => {
    const uid = 58000000001n;
    const nowMs = 1_761_700_000_000;
    const spec2025 = getSupportedF1FormatSpec(2025);
    assert.ok(spec2025);

    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }),
      nowMs
    );

    // 1. Official-length 1285B buffer with valid header, player carPosition=0, and ALL opponent slots empty/zero (zero corroboration)
    const layout2025 = getIndependentUdpLayout(2025);
    const zeroedOfficialLenBuf = Buffer.alloc(layout2025.lapData.packetSize, 0);
    writeF1Header(zeroedOfficialLenBuf, {
      packetFormat: 2025,
      packetId: 2,
      sessionUID: uid,
      frameIdentifier: 2,
      overallFrameIdentifier: 2,
      playerCarIndex: 0,
    });
    const resZeroed = processF1UdpPacketBuffer(zeroedOfficialLenBuf, nowMs + 50);
    assert.equal(resZeroed.accepted, false);
    assert.equal(resZeroed.reason, 'layout_unverified');

    // 2. Non-official ambiguous length buffer with only 1 active car and carPosition=0
    const nonOfficialBuf = Buffer.alloc(layout2025.lapData.packetSize + 30, 0);
    writeF1Header(nonOfficialBuf, {
      packetFormat: 2025,
      packetId: 2,
      sessionUID: uid,
      frameIdentifier: 3,
      overallFrameIdentifier: 3,
      playerCarIndex: 0,
    });
    // Put only 1 active car at slot 1 with carPos=1 (<2 activeCars), leaving player slot 0 with carPos=0
    const slot1Base = layout2025.headerSize + layout2025.lapData.stride;
    nonOfficialBuf.writeUInt8(1, slot1Base + layout2025.lapData.carPositionOffset);
    nonOfficialBuf.writeUInt8(1, slot1Base + layout2025.lapData.currentLapNumOffset);
    const resAmbiguous = processF1UdpPacketBuffer(nonOfficialBuf, nowMs + 100);
    assert.equal(resAmbiguous.accepted, false);
    assert.equal(resAmbiguous.reason, 'layout_unverified');
  });

  it('keeps negative structural controls strictly rejected after P1-02 (bounds, truncated, duplicate, out-of-order)', () => {
    const uid = 59000000001n;
    const nowMs = 1_761_800_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }),
      nowMs
    );
    const lockRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs + 50
    );
    assert.equal(lockRes.accepted, true);

    // Invalid carPos > maxCars (25)
    const badPos = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 11, overallFrameIdentifier: 11 }, [
        { carIndex: 0, carPosition: 25, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs + 100
    );
    assert.equal(badPos.accepted, false);
    assert.equal(badPos.reason, 'layout_unverified');

    // Invalid pitStatus > 3
    const badPit = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 12, overallFrameIdentifier: 12 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, pitStatus: 4 },
      ]),
      nowMs + 120
    );
    assert.equal(badPit.accepted, false);
    assert.equal(badPit.reason, 'layout_unverified');

    // Invalid lapNum > 200
    const badLap = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 13, overallFrameIdentifier: 13 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 205, pitStatus: 0 },
      ]),
      nowMs + 140
    );
    assert.equal(badLap.accepted, false);
    assert.equal(badLap.reason, 'layout_unverified');

    // Invalid sector > 3
    const badSector = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 14, overallFrameIdentifier: 14 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, pitStatus: 0, sector: 5 },
      ]),
      nowMs + 160
    );
    assert.equal(badSector.accepted, false);
    assert.equal(badSector.reason, 'layout_unverified');

    // Invalid currentLapInvalid > 1
    const badInv = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 15, overallFrameIdentifier: 15 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, pitStatus: 0, currentLapInvalid: 2 },
      ]),
      nowMs + 180
    );
    assert.equal(badInv.accepted, false);
    assert.equal(badInv.reason, 'layout_unverified');

    // Truncated Packet 2
    const validForSlice = buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 16, overallFrameIdentifier: 16 }, [
      { carIndex: 0, carPosition: 0, currentLapNum: 2, pitStatus: 2 },
    ]);
    const truncRes = processF1UdpPacketBuffer(validForSlice.subarray(0, 120), nowMs + 200);
    assert.equal(truncRes.accepted, false);
    assert.equal(truncRes.reason, 'payload_truncated');

    // Duplicate & Out-of-order frames
    const dupRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs + 220
    );
    assert.equal(dupRes.accepted, false);
    assert.equal(dupRes.reason, 'duplicate_frame');

    const oooRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 9, overallFrameIdentifier: 9 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 2, pitStatus: 0 },
      ]),
      nowMs + 240
    );
    assert.equal(oooRes.accepted, false);
    assert.equal(oooRes.reason, 'out_of_order_frame');
  });

  it('[P1-02.1 A.1] eliminates obsolete PLAYED reference on P5 -> 0 -> P3 -> P4 without false overtake or fake PLAYED promotion', () => {
    const uid = 60000000001n;
    let nowMs = 1_762_000_000_000;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2025,
        { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
        { totalLaps: 20 }
      ),
      nowMs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const lockAlerts = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(lockAlerts.length, 1);
    confirmAlertPlayed(lockAlerts[0].alertId, nowMs + 20);
    assert.equal(getF1PositionAnnouncementTrackerSnapshot().lastAnnouncedPosition, 5);

    // Após 3000 ms enviar carPosition=0
    nowMs += 3000;
    const zeroRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(zeroRes.accepted, true);
    assert.equal(f1TelemetryState.position, 0);

    // Após 500 ms recuperar em P3 e estabilizar P3 — nunca promover P3 a PLAYED artificialmente!
    nowMs += 500;
    const recP3 = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 3, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(recP3.accepted, true);
    assert.equal(f1TelemetryState.position, 3);
    assert.equal(getF1PositionAnnouncementTrackerSnapshot().lastAnnouncedPosition, 0);

    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 3, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(f1TelemetryState.position, 3);
    assert.equal(getF1PositionAnnouncementTrackerSnapshot().lastAnnouncedPosition, 0);

    // Enviar P4 repetidamente com intervalos de 1200 ms (perda real P3 -> P4)
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid, frameIdentifier: 7, overallFrameIdentifier: 7 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    assert.equal(f1TelemetryState.position, 4);

    const postAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of postAlerts) {
      assert.equal(
        /Subimos|Ganhámos|Assumimos|Rádio ligado|Rádio reconectado|\bP0\b/i.test(a.text),
        false,
        `Forbidden direction-inverted or stale alert on P5->0->P3->P4: ${a.text}`
      );
    }
    const factualP4 = postAlerts.find((a) => /Estamos em P4/i.test(a.text));
    assert.ok(factualP4, `Expected factual neutral callout "Estamos em P4...", got ${JSON.stringify(postAlerts)}`);
  });

  it('[P1-02.1 A.2] enforces factual non-inverted alerts across P5->0->P3->P5, P5->0->P3->P2, and P3->0->P5->P4', () => {
    const scenarios = [
      {
        uid: 60000000011n,
        initial: 5,
        recovery: 3,
        next: 5,
        forbidden: /Subimos|Ganhámos|Assumimos|Rádio ligado|Rádio reconectado|\bP0\b/i,
        expected: /Estamos em P5/i,
        label: 'P5->0->P3->P5',
      },
      {
        uid: 60000000012n,
        initial: 5,
        recovery: 3,
        next: 2,
        forbidden: /Descemos|Caímos|de P5 para P2|Rádio ligado|Rádio reconectado|\bP0\b/i,
        expected: /Estamos em P2/i,
        label: 'P5->0->P3->P2',
      },
      {
        uid: 60000000013n,
        initial: 3,
        recovery: 5,
        next: 4,
        forbidden: /Descemos|Caímos|Perdeste|Rádio ligado|Rádio reconectado|\bP0\b/i,
        expected: /Estamos em P4/i,
        label: 'P3->0->P5->P4',
      },
    ];

    let nowMs = 1_762_100_000_000;
    for (const sc of scenarios) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      clearF1PendingVoiceAlerts('session_reset');
      nowMs += 1000;

      processF1UdpPacketBuffer(
        buildSessionPacket(
          2025,
          { sessionUID: sc.uid, frameIdentifier: 1, overallFrameIdentifier: 1 },
          { totalLaps: 20 }
        ),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
          { carIndex: 0, carPosition: sc.initial, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );
      const initAlerts = drainAllQueuedAlerts(nowMs + 10);
      assert.equal(initAlerts.length, 1);
      confirmAlertPlayed(initAlerts[0].alertId, nowMs + 20);

      nowMs += 3000;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
          { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );

      nowMs += 500;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
          { carIndex: 0, carPosition: sc.recovery, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );
      assert.equal(getF1PositionAnnouncementTrackerSnapshot().lastAnnouncedPosition, 0, `${sc.label} must not fabricate PLAYED`);

      nowMs += 1200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
          { carIndex: 0, carPosition: sc.recovery, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );

      nowMs += 1200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
          { carIndex: 0, carPosition: sc.next, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );
      nowMs += 1200;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: sc.uid, frameIdentifier: 7, overallFrameIdentifier: 7 }, [
          { carIndex: 0, carPosition: sc.next, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );

      const alerts = drainAllQueuedAlerts(nowMs + 10);
      for (const a of alerts) {
        assert.equal(sc.forbidden.test(a.text), false, `${sc.label} emitted forbidden alert: ${a.text}`);
      }
      assert.ok(
        alerts.some((a) => sc.expected.test(a.text)),
        `${sc.label} expected factual alert matching ${sc.expected}, got ${JSON.stringify(alerts)}`
      );
    }
  });

  it('[P1-02.1 A.3] preserves P22->0->P22->P21 overtake when aligned and prevents delayed/pending/interrupted ACKs from reviving stale references', () => {
    // 1. P22 -> 0 -> P22 -> P21 with aligned PLAYED baseline preserves valid overtake
    let nowMs = 1_762_200_000_000;
    const uid1 = 60000000021n;
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid1, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 20 }),
      nowMs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid1, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 22, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const lock1 = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(lock1.length, 1);
    confirmAlertPlayed(lock1[0].alertId, nowMs + 20);

    nowMs += 3000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid1, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 2, driverStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 500;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid1, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 22, currentLapNum: 4, pitStatus: 0, driverStatus: 3 },
      ]),
      nowMs
    );
    const pitExitAlerts = drainAllQueuedAlerts(nowMs + 10);
    const pitExit = pitExitAlerts.find((a) => /Saída da box/i.test(a.text));
    assert.ok(pitExit, 'Expected pit_exit alert at P22');
    confirmAlertPlayed(pitExit.alertId, nowMs + 20);

    nowMs += 2600;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid1, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 21, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid1, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
        { carIndex: 0, carPosition: 21, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const overtakeAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of overtakeAlerts) {
      assert.equal(/Descemos|Caímos|\bP0\b/i.test(a.text), false, `Unexpected loss/P0 on P22->0->P22->P21: ${a.text}`);
    }
    assert.ok(
      overtakeAlerts.some((a) => /Subimos.*P21|Ganhámos.*P21/i.test(a.text)),
      `Expected overtake callout to P21, got ${JSON.stringify(overtakeAlerts)}`
    );

    // 2. Pending EXTRACTED (delayed ACK) for P5 arriving AFTER P5 -> 0 -> P3 MUST NOT resurrect P5!
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    clearF1PendingVoiceAlerts('session_reset');
    nowMs += 5000;
    const uid2 = 60000000022n;
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid2, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 20 }),
      nowMs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid2, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const pendingP5 = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(pendingP5.length, 1); // EXTRACTED, NOT yet PLAYED

    nowMs += 3000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid2, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 500;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid2, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 3, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    // Late PLAYED ACK for stale pre-transition P5 arrives after P3 is already active in telemetry
    confirmAlertPlayed(pendingP5[0].alertId, nowMs + 20);
    assert.equal(
      getF1PositionAnnouncementTrackerSnapshot().lastAnnouncedPosition,
      0,
      'Delayed PLAYED ACK for superseded P5 alert must NOT overwrite baseline after 0->P3'
    );

    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid2, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid2, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const delayedAckAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of delayedAckAlerts) {
      assert.equal(/Subimos|Ganhámos|Assumimos/i.test(a.text), false, `Delayed ACK revived stale P5 overtake: ${a.text}`);
    }
    assert.ok(delayedAckAlerts.some((a) => /Estamos em P4/i.test(a.text)));

    // 3. INTERRUPTED alert + P22 -> 0 -> P22 -> P21 must remain factual/safe without crash or bogus inversion
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    clearF1PendingVoiceAlerts('session_reset');
    nowMs += 5000;
    const uid3 = 60000000023n;
    processF1UdpPacketBuffer(
      buildSessionPacket(2025, { sessionUID: uid3, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 20 }),
      nowMs
    );
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid3, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
        { carIndex: 0, carPosition: 22, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const intLock = drainAllQueuedAlerts(nowMs + 10);
    assert.equal(intLock.length, 1);
    confirmF1RadioAlertClientDelivery({
      alertId: intLock[0].alertId!,
      sessionUID: f1TelemetryState.sessionUID,
      serverGenerationId: getF1ServerGenerationId(),
      state: 'INTERRUPTED',
      nowMs: nowMs + 20,
    });
    nowMs += 3000;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid3, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 500;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid3, frameIdentifier: 4, overallFrameIdentifier: 4 }, [
        { carIndex: 0, carPosition: 22, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid3, frameIdentifier: 5, overallFrameIdentifier: 5 }, [
        { carIndex: 0, carPosition: 21, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    nowMs += 1200;
    processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid3, frameIdentifier: 6, overallFrameIdentifier: 6 }, [
        { carIndex: 0, carPosition: 21, currentLapNum: 4, pitStatus: 0 },
      ]),
      nowMs
    );
    const postInterruptAlerts = drainAllQueuedAlerts(nowMs + 10);
    for (const a of postInterruptAlerts) {
      assert.equal(/Descemos|Caímos|\bP0\b/i.test(a.text), false);
    }
    assert.ok(postInterruptAlerts.some((a) => /Estamos em P21/i.test(a.text)));
  });

  it('[P1-02.1 B] rejects zeroed official-length and non-official Packet 2 payloads before AND after layout lock while preserving prior valid session state', () => {
    const formats: SupportedF1Format[] = [2023, 2024, 2025, 2026];
    let nowMs = 1_762_300_000_000;

    for (const fmt of formats) {
      resetF1SessionTelemetryState();
      resetRadioArbiterState();
      clearF1PendingVoiceAlerts('session_reset');
      nowMs += 1000;

      const uid = BigInt(61000000 + fmt);
      const layout = getIndependentUdpLayout(fmt);

      processF1UdpPacketBuffer(
        buildSessionPacket(fmt, { sessionUID: uid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 20 }),
        nowMs
      );

      // Pre-lock: zeroed official-length Packet 2 with valid header must be rejected
      const preZeroed = Buffer.alloc(layout.lapData.packetSize, 0);
      writeF1Header(preZeroed, {
        packetFormat: fmt,
        packetId: 2,
        sessionUID: uid,
        frameIdentifier: 2,
        overallFrameIdentifier: 2,
        playerCarIndex: 0,
      });
      const preRes = processF1UdpPacketBuffer(preZeroed, nowMs + 50);
      assert.equal(preRes.accepted, false, `Format ${fmt} pre-lock zeroed packet must be rejected`);
      assert.equal(preRes.reason, 'layout_unverified');
      assert.equal(f1TelemetryState.lockedHeaderSize, -1);

      // Establish legitimate layout lock and valid session state
      nowMs += 100;
      const validLock = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 10, overallFrameIdentifier: 10 }, [
          { carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0 },
        ]),
        nowMs
      );
      assert.equal(validLock.accepted, true);
      assert.ok(f1TelemetryState.lockedHeaderSize >= 0);

      const snapshotBeforeAttack = {
        position: f1TelemetryState.position,
        currentLap: f1TelemetryState.currentLap,
        lastPacketAtMs: f1TelemetryState.lastPacketAtMs,
        lastLapFrame: f1TelemetryState.lastFrameByPacketId[2],
        lapEntryCount: Object.keys(f1TelemetryState.carLapDataByIndex).length,
      };
      assert.equal(snapshotBeforeAttack.position, 5);
      assert.equal(snapshotBeforeAttack.currentLap, 4);
      assert.equal(snapshotBeforeAttack.lastLapFrame, 10);

      // Post-lock: official-length Packet 2 with valid header + next frame + 100% zero payload MUST be rejected
      const postZeroedOfficial = Buffer.alloc(layout.lapData.packetSize, 0);
      writeF1Header(postZeroedOfficial, {
        packetFormat: fmt,
        packetId: 2,
        sessionUID: uid,
        frameIdentifier: 11,
        overallFrameIdentifier: 11,
        playerCarIndex: 0,
      });
      const postRes = processF1UdpPacketBuffer(postZeroedOfficial, nowMs + 100);
      assert.equal(postRes.accepted, false, `Format ${fmt} post-lock zeroed official payload must be rejected`);
      assert.equal(postRes.reason, 'layout_unverified');

      // Post-lock: non-official zeroed payload MUST also be rejected
      const postZeroedExtra = Buffer.alloc(layout.lapData.packetSize + 30, 0);
      writeF1Header(postZeroedExtra, {
        packetFormat: fmt,
        packetId: 2,
        sessionUID: uid,
        frameIdentifier: 12,
        overallFrameIdentifier: 12,
        playerCarIndex: 0,
      });
      const postExtraRes = processF1UdpPacketBuffer(postZeroedExtra, nowMs + 150);
      assert.equal(postExtraRes.accepted, false);
      assert.equal(postExtraRes.reason, 'layout_unverified');

      // Prior valid state must be 100% untouched after rejected payloads
      assert.equal(f1TelemetryState.position, snapshotBeforeAttack.position);
      assert.equal(f1TelemetryState.currentLap, snapshotBeforeAttack.currentLap);
      assert.equal(f1TelemetryState.lastPacketAtMs, snapshotBeforeAttack.lastPacketAtMs);
      assert.equal(f1TelemetryState.lastFrameByPacketId[2], snapshotBeforeAttack.lastLapFrame);
      assert.equal(Object.keys(f1TelemetryState.carLapDataByIndex).length, snapshotBeforeAttack.lapEntryCount);

      // Contrast: legitimate corroborated pit/box carPosition === 0 after lock STILL succeeds
      const legitBoxZero = processF1UdpPacketBuffer(
        buildLapDataPacket(fmt, { sessionUID: uid, frameIdentifier: 13, overallFrameIdentifier: 13 }, [
          { carIndex: 0, carPosition: 0, currentLapNum: 4, pitStatus: 2, driverStatus: 0, resultStatus: 2 },
        ]),
        nowMs + 200
      );
      assert.equal(legitBoxZero.accepted, true, `Format ${fmt} corroborated pit-box carPosition=0 must remain accepted after lock`);
      assert.equal(legitBoxZero.reason, 'none');
      assert.equal(f1TelemetryState.position, 0);
      assert.equal(f1TelemetryState.pitStatus, 2);
    }
  });

  it('[P1-02.1 TRACK MAP CHAR] characterizes UDP 2026 pit-box carPosition=0 behavior at 11.5s, 12s/16s without confirmed lap, and 16s with 1 confirmed lap', () => {
    const uid = 62000000001n;
    const radiusM = 300;
    const trackLengthM = Math.round(2 * Math.PI * radiusM); // 1885 m
    let nowMs = 1_762_400_000_000;
    let frame = 1;

    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame },
        { trackId: 42, trackLengthM, totalLaps: 14 }
      ),
      nowMs
    );

    // Part A: partial lap 1 (confirmedLaps === 0) then enter pit box (carPosition=0, pitStatus=2, driverStatus=0)
    for (let s = 0; s < 12; s++) {
      frame += 1;
      nowMs += 100;
      const dist = 100 + s * 10;
      const angle = dist / radiusM;
      const st = 10 + s * 0.1;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, carPosition: 10, currentLapNum: 1, lapDistance: dist, totalDistance: dist, pitStatus: 0, driverStatus: 1 },
        ]),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildMotionPacket(2026, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, x: Math.cos(angle) * radiusM, z: Math.sin(angle) * radiusM },
        ]),
        nowMs + 5
      );
    }

    const lastOnTrackSampleMs = nowMs + 5;
    const prePitSnap = buildF1TrackMapSnapshot(lastOnTrackSampleMs + 50, f1TelemetryState);
    assert.equal(prePitSnap.freshness.confirmedLaps, 0);
    assert.equal(prePitSnap.available, true);

    // Feed pit-box frames while advancing Session heartbeats so sessionFresh stays true
    const pitAt11500 = lastOnTrackSampleMs + 11_500;
    frame += 1;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 22.0 },
        { trackId: 42, trackLengthM, totalLaps: 14 }
      ),
      pitAt11500 - 20
    );
    const box115Res = processF1UdpPacketBuffer(
      buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 22.0 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 1, lapDistance: 220, totalDistance: 220, pitStatus: 2, driverStatus: 0 },
      ]),
      pitAt11500
    );
    assert.equal(box115Res.accepted, true);
    const snap115 = buildF1TrackMapSnapshot(pitAt11500, f1TelemetryState);
    assert.equal(snap115.freshness.confirmedLaps, 0);
    assert.equal(snap115.freshness.sampleFresh, true);
    assert.equal(snap115.available, true);

    // At 12000 ms and 16000 ms without a confirmed lap, sampleFresh flips false while sessionFresh remains true
    for (const offsetMs of [12_000, 16_000]) {
      const checkMs = lastOnTrackSampleMs + offsetMs;
      frame += 1;
      processF1UdpPacketBuffer(
        buildSessionPacket(
          2026,
          { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 10 + offsetMs / 1000 },
          { trackId: 42, trackLengthM, totalLaps: 14 }
        ),
        checkMs - 10
      );
      const boxRes = processF1UdpPacketBuffer(
        buildLapDataPacket(2026, { sessionUID: uid, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 10 + offsetMs / 1000 }, [
          { carIndex: 0, carPosition: 0, currentLapNum: 1, lapDistance: 220, totalDistance: 220, pitStatus: 2, driverStatus: 0 },
        ]),
        checkMs
      );
      assert.equal(boxRes.accepted, true);
      const snapNoConfirmedLap = buildF1TrackMapSnapshot(checkMs, f1TelemetryState);
      assert.equal(snapNoConfirmedLap.freshness.sessionFresh, true);
      assert.equal(snapNoConfirmedLap.freshness.sampleFresh, false);
      assert.equal(snapNoConfirmedLap.freshness.confirmedLaps, 0);
      assert.equal(typeof snapNoConfirmedLap.available, 'boolean');
    }

    // Part B: complete 1 full valid lap on UDP 2026, then enter pit box for 16000 ms -> available remains true
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    resetF1TrackMapState('p1_02_1_track_map_confirmed_lap');
    clearF1PendingVoiceAlerts('session_reset');

    const uidConfirmed = 62000000002n;
    nowMs = 1_762_500_000_000;
    frame = 1;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame },
        { trackId: 42, trackLengthM, totalLaps: 14 }
      ),
      nowMs
    );

    const stepsLap1 = 472; // 472 * 4m covers every 5m bucket across 0..1884m on Lap 1
    for (let s = 0; s < stepsLap1; s++) {
      frame += 1;
      nowMs += 40;
      const dist = Math.min(trackLengthM - 1, s * 4);
      const angle = dist / radiusM;
      const st = 1 + s * 0.04;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, carPosition: 10, currentLapNum: 1, lapDistance: dist, totalDistance: dist, pitStatus: 0, driverStatus: 4 },
        ]),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildMotionPacket(2026, { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, x: Math.cos(angle) * radiusM, z: Math.sin(angle) * radiusM },
        ]),
        nowMs + 5
      );
    }
    // Cross finish line into Lap 2 so Lap 1 is confirmed
    for (let s = 0; s < 5; s++) {
      frame += 1;
      nowMs += 66;
      const dist = 5 + s * 10;
      const angle = dist / radiusM;
      const st = 20 + s * 0.066;
      processF1UdpPacketBuffer(
        buildLapDataPacket(2026, { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, carPosition: 10, currentLapNum: 2, lapDistance: dist, totalDistance: trackLengthM + dist, pitStatus: 0, driverStatus: 4 },
        ]),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildMotionPacket(2026, { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: st }, [
          { carIndex: 0, x: Math.cos(angle) * radiusM, z: Math.sin(angle) * radiusM },
        ]),
        nowMs + 5
      );
    }

    const lastConfirmedSampleMs = nowMs;
    const at16sConfirmedMs = lastConfirmedSampleMs + 16_000;
    frame += 1;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 40.0 },
        { trackId: 42, trackLengthM, totalLaps: 14 }
      ),
      at16sConfirmedMs - 10
    );
    const pit16sRes = processF1UdpPacketBuffer(
      buildLapDataPacket(2026, { sessionUID: uidConfirmed, frameIdentifier: frame, overallFrameIdentifier: frame, sessionTime: 40.0 }, [
        { carIndex: 0, carPosition: 0, currentLapNum: 2, lapDistance: 60, totalDistance: trackLengthM + 60, pitStatus: 2, driverStatus: 0 },
      ]),
      at16sConfirmedMs
    );
    assert.equal(pit16sRes.accepted, true);

    const snap16sConfirmed = buildF1TrackMapSnapshot(at16sConfirmedMs, f1TelemetryState);
    assert.ok(snap16sConfirmed.freshness.confirmedLaps >= 1, `Expected confirmedLaps >= 1, got ${snap16sConfirmed.freshness.confirmedLaps}`);
    assert.equal(snap16sConfirmed.freshness.sampleFresh, false);
    assert.equal(snap16sConfirmed.source, 'player_confirmed');
    assert.equal(snap16sConfirmed.available, true);
  });

  it('[P1-02.2] rejects truncated Packet 2 payloads after layout lock across UDP 2023-2026 while preserving state and allowing complete same-frame retransmission', () => {
    const formats: SupportedF1Format[] = [2023, 2024, 2025, 2026];
    let sessionSeq = 70_000_000;

    for (const fmt of formats) {
      const layout = getIndependentUdpLayout(fmt);
      const fullLen = layout.lapData.packetSize;
      const truncatedSizes = [fullLen - 1, fullLen - 35, fullLen - 85, 900, 120];

      for (const targetPos of [0, 6]) {
        for (const truncSize of truncatedSizes) {
          sessionSeq += 1;
          resetF1SessionTelemetryState();
          resetRadioArbiterState();
          clearF1PendingVoiceAlerts('session_reset');

          const uid = BigInt(sessionSeq);
          const baseMs = 1_762_500_000_000 + sessionSeq;
          const makeHeader = (frame: number, sessionTime: number) => ({
            sessionUID: uid,
            frameIdentifier: frame,
            overallFrameIdentifier: frame,
            sessionTime,
            playerCarIndex: 0,
          });

          processF1UdpPacketBuffer(
            buildSessionPacket(fmt, makeHeader(1, 1.0), { trackId: 42, trackLengthM: 1885, totalLaps: 14 }),
            baseMs
          );
          const lockRes = processF1UdpPacketBuffer(
            buildLapDataPacket(fmt, makeHeader(2, 2.0), [
              { carIndex: 0, carPosition: 5, currentLapNum: 4, pitStatus: 0, driverStatus: 4, resultStatus: 2 },
            ]),
            baseMs + 20
          );
          assert.equal(lockRes.accepted, true, `Format ${fmt} initial Packet 2 must lock`);
          assert.equal(f1TelemetryState.lockedLapMinBytes, fullLen);

          const beforeSnapshot = {
            position: f1TelemetryState.position,
            currentLap: f1TelemetryState.currentLap,
            lastPacketAtMs: f1TelemetryState.lastPacketAtMs,
            lastLapFrame: f1TelemetryState.lastFrameByPacketId[2],
            lastLapOverallFrame: f1TelemetryState.lastOverallFrameByPacketId[2],
            lapEntryCount: Object.keys(f1TelemetryState.carLapDataByIndex).length,
            pendingAlertsCount: f1TelemetryState.pendingVoiceAlerts.length,
            trackMapObservedBuckets: buildF1TrackMapSnapshot(baseMs + 25, f1TelemetryState).observedBuckets,
            trackMapUpdatedAtMs: buildF1TrackMapSnapshot(baseMs + 25, f1TelemetryState).updatedAtMs,
          };

          const fullNextPacket = buildLapDataPacket(fmt, makeHeader(3, 3.0), [
            {
              carIndex: 0,
              carPosition: targetPos,
              currentLapNum: 5,
              pitStatus: targetPos === 0 ? 2 : 0,
              driverStatus: targetPos === 0 ? 0 : 4,
              resultStatus: 2,
            },
          ]);
          assert.equal(fullNextPacket.length, fullLen);

          const truncatedPacket = Buffer.from(fullNextPacket.subarray(0, truncSize));
          const truncRes = processF1UdpPacketBuffer(truncatedPacket, baseMs + 50);

          assert.equal(
            truncRes.accepted,
            false,
            `Format ${fmt} pos=${targetPos} size=${truncSize}/${fullLen} must be rejected`
          );
          assert.equal(truncRes.reason, 'payload_truncated');
          assert.equal(f1TelemetryState.position, beforeSnapshot.position);
          assert.equal(f1TelemetryState.currentLap, beforeSnapshot.currentLap);
          assert.equal(f1TelemetryState.lastPacketAtMs, beforeSnapshot.lastPacketAtMs);
          assert.equal(f1TelemetryState.lastFrameByPacketId[2], beforeSnapshot.lastLapFrame);
          assert.equal(f1TelemetryState.lastOverallFrameByPacketId[2], beforeSnapshot.lastLapOverallFrame);
          assert.equal(Object.keys(f1TelemetryState.carLapDataByIndex).length, beforeSnapshot.lapEntryCount);
          assert.equal(f1TelemetryState.pendingVoiceAlerts.length, beforeSnapshot.pendingAlertsCount);
          const afterTruncTrackMap = buildF1TrackMapSnapshot(baseMs + 55, f1TelemetryState);
          assert.equal(afterTruncTrackMap.observedBuckets, beforeSnapshot.trackMapObservedBuckets);
          assert.equal(afterTruncTrackMap.updatedAtMs, beforeSnapshot.trackMapUpdatedAtMs);

          // Complete retransmission with identical frameIdentifier/overallFrameIdentifier must still be accepted
          const retransRes = processF1UdpPacketBuffer(fullNextPacket, baseMs + 80);
          assert.equal(
            retransRes.accepted,
            true,
            `Format ${fmt} pos=${targetPos} full retransmission after size=${truncSize} rejection must be accepted`
          );
          assert.equal(retransRes.reason, 'none');
          assert.equal(f1TelemetryState.candidatePosition, targetPos);
          assert.equal(f1TelemetryState.carLapDataByIndex[0]?.carPosition, targetPos);
          if (targetPos === 0) {
            assert.equal(f1TelemetryState.position, 0);
          }
          assert.equal(f1TelemetryState.currentLap, 5);
          assert.equal(f1TelemetryState.lastFrameByPacketId[2], 3);
        }
      }
    }
  });

  it('[P1-02.2 VARIANTS & RESETS] derives minBytes from confirmed 20-car variant without 1285B hardcoding and resets on session/format switches', () => {
    // 1. Legitimate 20-car UDP 2023 variant: 29B header + 20 * 50B stride + 2B trail = 1031B (< 1285B)
    resetF1SessionTelemetryState();
    resetRadioArbiterState();
    clearF1PendingVoiceAlerts('session_reset');

    const variantUid = 81_000_001n;
    const baseMs = 1_762_600_000_000;
    const layout23 = getIndependentUdpLayout(2023);
    const variantCars = 20;
    const variantLen = layout23.headerSize + variantCars * layout23.lapData.stride + 2; // 1031B
    assert.equal(variantLen, 1031);

    const build20Car2023LapPacket = (frame: number, playerPos: number, lapNum: number): Buffer => {
      const buf = Buffer.alloc(variantLen, 0);
      writeF1Header(buf, {
        packetFormat: 2023,
        packetId: 2,
        sessionUID: variantUid,
        frameIdentifier: frame,
        overallFrameIdentifier: frame,
        sessionTime: frame,
        playerCarIndex: 0,
      });
      for (let i = 0; i < variantCars; i++) {
        const b = layout23.headerSize + i * layout23.lapData.stride;
        buf.writeUInt8(i === 0 ? playerPos : i + 1, b + layout23.lapData.carPositionOffset);
        buf.writeUInt8(i === 0 ? lapNum : 3, b + layout23.lapData.currentLapNumOffset);
        buf.writeUInt8(0, b + layout23.lapData.pitStatusOffset);
      }
      return buf;
    };

    processF1UdpPacketBuffer(
      buildSessionPacket(2023, { sessionUID: variantUid, frameIdentifier: 1, overallFrameIdentifier: 1 }, { totalLaps: 15 }),
      baseMs
    );
    const variantLock = processF1UdpPacketBuffer(build20Car2023LapPacket(2, 5, 3), baseMs + 20);
    assert.equal(variantLock.accepted, true);
    assert.equal(f1TelemetryState.lockedLapNumCars, 20);
    assert.equal(f1TelemetryState.lockedLapMinBytes, 1031);

    const variantValidNext = processF1UdpPacketBuffer(build20Car2023LapPacket(3, 4, 4), baseMs + 40);
    assert.equal(variantValidNext.accepted, true);
    assert.equal(f1TelemetryState.candidatePosition, 4);
    assert.equal(f1TelemetryState.carLapDataByIndex[0]?.carPosition, 4);
    assert.equal(f1TelemetryState.currentLap, 4);

    const variantTruncated = Buffer.from(build20Car2023LapPacket(4, 3, 5).subarray(0, variantLen - 1));
    const variantTruncRes = processF1UdpPacketBuffer(variantTruncated, baseMs + 60);
    assert.equal(variantTruncRes.accepted, false);
    assert.equal(variantTruncRes.reason, 'payload_truncated');
    assert.equal(f1TelemetryState.candidatePosition, 4);
    assert.equal(f1TelemetryState.currentLap, 4);
    assert.equal(f1TelemetryState.lastFrameByPacketId[2], 3);

    const variantRetrans = processF1UdpPacketBuffer(build20Car2023LapPacket(4, 3, 5), baseMs + 80);
    assert.equal(variantRetrans.accepted, true);
    assert.equal(f1TelemetryState.candidatePosition, 3);
    assert.equal(f1TelemetryState.carLapDataByIndex[0]?.carPosition, 3);
    assert.equal(f1TelemetryState.currentLap, 5);
    assert.equal(f1TelemetryState.lastFrameByPacketId[2], 4);

    // 2. Session change from 2025 (1285B) to 2023 (1131B) resets lock cleanly
    const uid25 = 81_000_002n;
    const uid23 = 81_000_003n;
    const lock25 = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: uid25, frameIdentifier: 1, overallFrameIdentifier: 1 }, [
        { carIndex: 0, carPosition: 2, currentLapNum: 1 },
      ]),
      baseMs + 200
    );
    assert.equal(lock25.accepted, true);
    assert.equal(lock25.sessionResetTriggered, true);
    assert.equal(f1TelemetryState.lockedLapMinBytes, getIndependentUdpLayout(2025).lapData.packetSize);

    const switchTo23 = processF1UdpPacketBuffer(
      buildLapDataPacket(2023, { sessionUID: uid23, frameIdentifier: 1, overallFrameIdentifier: 1 }, [
        { carIndex: 0, carPosition: 7, currentLapNum: 2 },
      ]),
      baseMs + 300
    );
    assert.equal(switchTo23.accepted, true);
    assert.equal(switchTo23.sessionResetTriggered, true);
    assert.equal(f1TelemetryState.lockedLapMinBytes, getIndependentUdpLayout(2023).lapData.packetSize);

    // 3. Format change with sessionUID=0n from 2025 (1285B) to 2026 (1399B) updates minBytes to 1399B
    resetF1SessionTelemetryState();
    const lockZeroUid25 = processF1UdpPacketBuffer(
      buildLapDataPacket(2025, { sessionUID: 0n, frameIdentifier: 1, overallFrameIdentifier: 1 }, [
        { carIndex: 0, carPosition: 4, currentLapNum: 2 },
      ]),
      baseMs + 500
    );
    assert.equal(lockZeroUid25.accepted, true);
    assert.equal(f1TelemetryState.lockedLapMinBytes, 1285);

    const fmt26Full = buildLapDataPacket(2026, { sessionUID: 0n, frameIdentifier: 2, overallFrameIdentifier: 2 }, [
      { carIndex: 0, carPosition: 8, currentLapNum: 3 },
    ]);
    const switchTo26 = processF1UdpPacketBuffer(fmt26Full, baseMs + 600);
    assert.equal(switchTo26.accepted, true);
    assert.equal(switchTo26.formatChanged, true);
    assert.equal(f1TelemetryState.lockedLapMinBytes, getIndependentUdpLayout(2026).lapData.packetSize);

    // A 1398B truncated 2026 packet (> 1285B!) must STILL be rejected because 2026 lock requires 1399B
    const fmt26Trunc1398 = Buffer.from(
      buildLapDataPacket(2026, { sessionUID: 0n, frameIdentifier: 3, overallFrameIdentifier: 3 }, [
        { carIndex: 0, carPosition: 9, currentLapNum: 4 },
      ]).subarray(0, fmt26Full.length - 1)
    );
    assert.equal(fmt26Trunc1398.length, 1398);
    const trunc26Res = processF1UdpPacketBuffer(fmt26Trunc1398, baseMs + 700);
    assert.equal(trunc26Res.accepted, false);
    assert.equal(trunc26Res.reason, 'payload_truncated');
    assert.equal(f1TelemetryState.position, 8);
    assert.equal(f1TelemetryState.currentLap, 3);
  });
});
