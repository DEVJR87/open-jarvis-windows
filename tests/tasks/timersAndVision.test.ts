import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';
import {
  captureFileDigestSnapshot,
  assertFileUntouched,
  type FileDigestSnapshot,
} from '../helpers/tempDir.ts';

import {
  normalizePortugueseNumberWordsForTimers,
  parseTargetClockTimeFromVoiceCommand,
  parseCountdownDurationFromVoiceCommand,
  isDeleteOrCancelAlarmOrTimerCommand,
  isClockAlarmTimerItem,
  extractAlarmHHMMFromTimerItem,
} from '../../src/server/authoritativeTimersAndAlarmsEngine.ts';
import {
  evaluateSafeArithmeticExpression,
  matchDeterministicMathQuery,
  matchCurrentCalendarDateQuery,
} from '../../src/server/deterministicUtilities.ts';
import {
  evaluateF1VisionToolGate,
  evaluateF1OverlayVsEngineerGuard,
  matchF1BlockedCombatFreeQuery,
} from '../../src/server/commandOrchestrationEngine.ts';
import {
  f1TelemetryState,
  processF1UdpPacketBuffer,
  F1SafetyCarStatus,
} from '../../src/server/f1TelemetryEngine.ts';
import {
  buildSessionPacket,
  buildLapDataPacket,
  buildCarStatusPacket,
  buildCarDamagePacket,
} from '../f1/fixtures/udpPacketBuilder.ts';

describe('Block 3 — B08 & B09: Timers/Alarms Parsing, Utilities & F1 Vision Tool Gate', () => {
  let realMemorySnapshot: FileDigestSnapshot;

  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
    realMemorySnapshot = captureFileDigestSnapshot(path.resolve(process.cwd(), 'jarvis-memory.json'));
  });

  after(() => {
    assertFileUntouched(realMemorySnapshot);
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  it('parses Portuguese countdown durations, clock alarm times, and cancel intents accurately', () => {
    assert.match(normalizePortugueseNumberWordsForTimers('cinco minutos'), /5/);

    const countdown = parseCountdownDurationFromVoiceCommand('mete um temporizador de 10 minutos');
    assert.ok(countdown);
    assert.equal(countdown.totalSeconds, 600);

    const countdownSec = parseCountdownDurationFromVoiceCommand('cria um timer de 45 segundos');
    assert.ok(countdownSec);
    assert.equal(countdownSec.totalSeconds, 45);

    const clockAlarm = parseTargetClockTimeFromVoiceCommand('acorda-me às 07:30');
    assert.ok(clockAlarm);
    assert.equal(clockAlarm.targetH, 7);
    assert.equal(clockAlarm.targetM, 30);
    assert.equal(clockAlarm.hhmm, '07:30');

    const clockAlarmSpoken = parseTargetClockTimeFromVoiceCommand('alarme para as 19 horas');
    assert.ok(clockAlarmSpoken);
    assert.equal(clockAlarmSpoken.targetH, 19);
    assert.equal(clockAlarmSpoken.targetM, 0);

    assert.equal(isDeleteOrCancelAlarmOrTimerCommand('cancela o alarme das 7:30'), true);
    assert.equal(isDeleteOrCancelAlarmOrTimerCommand('apaga todos os temporizadores'), true);
    assert.equal(isDeleteOrCancelAlarmOrTimerCommand('que horas são'), false);

    const sampleAlarm = {
      id: 'alarm-1',
      label: 'Alarme 07:30',
      kind: 'alarm',
      targetTimeHHMM: '07:30',
    };
    assert.equal(isClockAlarmTimerItem(sampleAlarm), true);
    assert.equal(extractAlarmHHMMFromTimerItem(sampleAlarm), '07:30');
  });

  it('evaluates deterministic arithmetic and calendar queries without LLM dependency', () => {
    const arith = evaluateSafeArithmeticExpression('(12 + 8) * 3');
    assert.equal(arith.ok, true);
    if (arith.ok) {
      assert.equal(arith.value, 60);
    }

    const divZero = evaluateSafeArithmeticExpression('10 / 0');
    assert.equal(divZero.ok, false);

    const mathReply = matchDeterministicMathQuery('quanto é 25 mais 17?');
    assert.ok(typeof mathReply === 'string' && mathReply.includes('42'));

    const dateReply = matchCurrentCalendarDateQuery('que dia é hoje?');
    assert.equal(typeof dateReply === 'string' && dateReply.length > 0, true);
  });

  it('enforces F1 Vision Tool Gate and deterministic blocked-combat free query interception (SC vs Green Flag)', () => {
    const nowMs = 1_760_300_000_000;
    const explicitScreen = evaluateF1VisionToolGate({
      userMessage: 'Jarvis olha para o ecrã e descreve o menu',
      nowMs,
    });
    assert.equal(explicitScreen.allowVision, true);
    assert.equal(explicitScreen.reason, 'explicit_screen_request');

    const overlayQuery = evaluateF1VisionToolGate({
      userMessage: 'a overlay F1 está ativa?',
      nowMs,
    });
    assert.equal(overlayQuery.allowVision, false);

    const futureWatchQuery = evaluateF1VisionToolGate({
      userMessage: 'avisa-me quando o Verstappen fizer pit stop',
      nowMs,
    });
    assert.equal(futureWatchQuery.allowVision, false);

    // Overlay vs Race Engineer disambiguation
    const guard = evaluateF1OverlayVsEngineerGuard('abre a overlay F1', {
      name: 'controlarOverlayF1',
      args: { acao: 'ativar_overlay' },
    });
    assert.equal(guard.allow, true);

    const prevRaceEngineerMode = f1TelemetryState.raceEngineerMode;
    try {
      // 1. Stale UDP lap data -> allows vision fallback for gap/standings query
      f1TelemetryState.lastLapPacketAtMs = 0;
      const staleTelemetry = evaluateF1VisionToolGate({
        userMessage: 'qual é o gap para o carro da frente?',
        nowMs,
      });
      assert.equal(staleTelemetry.allowVision, true);
      assert.equal(staleTelemetry.reason, 'udp_unavailable_or_stale');

      // 2. Fresh UDP session under Full Safety Car -> blocks vision for gap query AND intercepts offensive combat queries
      const uidSc = 30303030301n;
      f1TelemetryState.raceEngineerMode = true;
      processF1UdpPacketBuffer(
        buildSessionPacket(2025, { sessionUID: uidSc, frameIdentifier: 1, overallFrameIdentifier: 1 }, { safetyCarStatus: F1SafetyCarStatus.FULL_SAFETY_CAR }),
        nowMs
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: uidSc, frameIdentifier: 2, overallFrameIdentifier: 2 }, [{ carIndex: 0, carPosition: 3, currentLapNum: 5 }]),
        nowMs + 40
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2025, { sessionUID: uidSc, frameIdentifier: 3, overallFrameIdentifier: 3 }, { vehicleFiaFlags: 3 }),
        nowMs + 80
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(2025, { sessionUID: uidSc, frameIdentifier: 4, overallFrameIdentifier: 4 }, { tyresWear: [20, 20, 20, 20], flWing: 0 }),
        nowMs + 120
      );

      const freshTelemetryGate = evaluateF1VisionToolGate({
        userMessage: 'qual é o gap para o carro da frente?',
        nowMs: nowMs + 150,
      });
      assert.equal(freshTelemetryGate.allowVision, false);

      const blockedAttack = matchF1BlockedCombatFreeQuery(
        'posso atacar e ultrapassar agora?',
        (t) => t,
        nowMs + 150
      );
      assert.ok(blockedAttack !== null, 'Offensive attack query under Full Safety Car must be deterministically intercepted');
      assert.equal(typeof blockedAttack.reply, 'string');
      assert.ok(blockedAttack.reply.length > 10);
      assert.deepEqual(blockedAttack.functionCalls, []);

      // Non-combat telemetry question under Safety Car MUST NOT be intercepted as blocked combat
      const nonCombatSc = matchF1BlockedCombatFreeQuery(
        'qual a temperatura dos pneus?',
        (t) => t,
        nowMs + 150
      );
      assert.equal(nonCombatSc, null);

      // 3. Switch to clean Green Flag + healthy car -> attack query must NOT be blocked (returns null)
      const uidGreen = 30303030302n;
      const greenMs = nowMs + 500;
      processF1UdpPacketBuffer(
        buildSessionPacket(2025, { sessionUID: uidGreen, frameIdentifier: 1, overallFrameIdentifier: 1 }, { safetyCarStatus: F1SafetyCarStatus.NONE }),
        greenMs
      );
      processF1UdpPacketBuffer(
        buildLapDataPacket(2025, { sessionUID: uidGreen, frameIdentifier: 2, overallFrameIdentifier: 2 }, [{ carIndex: 0, carPosition: 3, currentLapNum: 6 }]),
        greenMs + 40
      );
      processF1UdpPacketBuffer(
        buildCarStatusPacket(2025, { sessionUID: uidGreen, frameIdentifier: 3, overallFrameIdentifier: 3 }, { vehicleFiaFlags: 1 }),
        greenMs + 80
      );
      processF1UdpPacketBuffer(
        buildCarDamagePacket(2025, { sessionUID: uidGreen, frameIdentifier: 4, overallFrameIdentifier: 4 }, { tyresWear: [18, 18, 18, 18], flWing: 0 }),
        greenMs + 120
      );

      const greenAttack = matchF1BlockedCombatFreeQuery(
        'posso atacar e ultrapassar agora?',
        (t) => t,
        greenMs + 150
      );
      assert.equal(greenAttack, null, 'Offensive attack query under clean Green Flag must NOT be intercepted as blocked');
    } finally {
      f1TelemetryState.raceEngineerMode = prevRaceEngineerMode;
    }
  });
});
