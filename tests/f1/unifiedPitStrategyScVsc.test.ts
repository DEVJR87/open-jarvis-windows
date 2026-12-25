/**
 * STARK RACE CONTROL — HF01 + REVISION 02 Behavioral & Regression Test Suite (T01–T24, B1–B4, D1–D6).
 *
 * NOTE ON FIXTURE PROVENANCE:
 * These tests construct synthetic UDP format 2026 packets via `udpPacketBuilder.ts`
 * (`officialUdpLayouts.ts` status: `INFERRED_UNVERIFIED`) to exercise the real production
 * engines (`processF1UdpPacketBuffer`, `evaluateF1RaceControlIntelligenceForState`,
 * `evaluateF1StintAdvisorForState`, `matchF1RadioLocalQuery`). They are deterministic
 * behavioral regression tests and MUST NOT be presented as authentic live F1 25 captures.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateF1EffectiveCombatAuthorization,
  evaluateF1RaceControlIntelligenceForState,
  evaluateF1RaceControlState,
  evaluateF1StintAdvisorForState,
  f1TelemetryState,
  matchF1RadioLocalQuery,
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  setF1TelemetryDiagnosticsEnabled,
} from '../../src/server/f1TelemetryEngine.ts';
import {
  buildCarDamagePacket,
  buildCarStatusPacket,
  buildCarTelemetryPacket,
  buildEventPacket,
  buildLapDataPacket,
  buildSessionPacket,
  type CarDamageInput,
  type F1HeaderOptions,
  type LapCarInput,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';
import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts.ts';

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

interface ExtendedDamageInput extends CarDamageInput {
  tyresDamage?: [number, number, number, number];
  brakesDamage?: [number, number, number, number];
  gearBoxDamage?: number;
  engineDamage?: number;
  engineBlown?: number;
  engineSeized?: number;
}

function buildExtendedCarDamagePacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  input: ExtendedDamageInput = {}
): Buffer {
  const buf = buildCarDamagePacket(format, header, input);
  const layout = getIndependentUdpLayout(format);
  const playerIdx = header.playerCarIndex ?? 0;
  const stride = input.strideOverride ?? layout.carDamage.stride;
  const base = layout.headerSize + playerIdx * stride;
  if (stride >= 46) {
    if (input.tyresDamage) {
      for (let i = 0; i < 4; i++) buf.writeUInt8(input.tyresDamage[i], base + 16 + i);
    }
    if (input.brakesDamage) {
      for (let i = 0; i < 4; i++) buf.writeUInt8(input.brakesDamage[i], base + 20 + i);
    }
    if (input.gearBoxDamage !== undefined) buf.writeUInt8(input.gearBoxDamage, base + 36);
    if (input.engineDamage !== undefined) buf.writeUInt8(input.engineDamage, base + 37);
    if (input.engineBlown !== undefined) buf.writeUInt8(input.engineBlown, base + 44);
    if (input.engineSeized !== undefined) buf.writeUInt8(input.engineSeized, base + 45);
  }
  return buf;
}

interface ExtendedLapInput extends LapCarInput {
  unservedDriveThroughPens?: number;
  unservedStopGoPens?: number;
  pitStopShouldServePen?: number;
}

function buildExtendedLapDataPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  cars: ExtendedLapInput[]
): Buffer {
  const buf = buildLapDataPacket(format, header, cars);
  const layout = getIndependentUdpLayout(format);
  const l = layout.lapData;
  for (const car of cars) {
    const base = layout.headerSize + car.carIndex * l.stride;
    if (car.unservedDriveThroughPens !== undefined) {
      buf.writeUInt8(car.unservedDriveThroughPens, base + l.carPositionOffset + 9);
    }
    if (car.unservedStopGoPens !== undefined) {
      buf.writeUInt8(car.unservedStopGoPens, base + l.carPositionOffset + 10);
    }
    if (car.pitStopShouldServePen !== undefined) {
      buf.writeUInt8(car.pitStopShouldServePen, base + l.carPositionOffset + 19);
    }
  }
  return buf;
}

function askLocal(msg: string, nowMs: number): string {
  const res = matchF1RadioLocalQuery(msg, (t) => t, nowMs, { userKey: 'hf01-test-user' });
  assert.ok(res && typeof res.reply === 'string' && res.reply.length > 0, `Expected reply for "${msg}"`);
  return res.reply;
}

interface SeedScenarioOpts {
  uid?: bigint;
  t0?: number;
  frame?: number;
  totalLaps?: number;
  currentLap?: number;
  sessionType?: number; // 15=Race (F1 25/26), 1=Practice, 5=Qualifying
  safetyCarStatus?: number;
  marshalZones?: Array<{ zoneStart: number; zoneFlag: number }>;
  vehicleFiaFlags?: number;
  pitStatus?: number;
  driverStatus?: number;
  tyresWear?: [number, number, number, number];
  damage?: ExtendedDamageInput;
  lapPenalties?: Pick<
    ExtendedLapInput,
    'penaltiesSec' | 'unservedDriveThroughPens' | 'unservedStopGoPens' | 'pitStopShouldServePen'
  >;
  skipDamagePacket?: boolean;
}

function seedScenario(opts: SeedScenarioOpts = {}): {
  uid: bigint;
  t: number;
  frame: number;
  hdr: (f: number, st: number) => Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>;
} {
  const format: SupportedF1Format = 2026;
  const uid = opts.uid ?? 2026990001n;
  const t0 = opts.t0 ?? 1_765_000_000_000;
  const frame = opts.frame ?? 200;

  resetF1SessionTelemetryState();
  setF1TelemetryDiagnosticsEnabled(true);

  const hdr = (f: number, st: number) => ({
    sessionUID: uid,
    frameIdentifier: f,
    overallFrameIdentifier: f,
    sessionTime: st,
    playerCarIndex: 0,
  });

  processF1UdpPacketBuffer(
    buildSessionPacket(format, hdr(frame, 120.0), {
      sessionType: opts.sessionType ?? 15,
      totalLaps: opts.totalLaps ?? 17,
      safetyCarStatus: opts.safetyCarStatus ?? 0,
      marshalZones: opts.marshalZones ?? GREEN_ZONES,
      numRedFlagPeriods: 0,
    }),
    t0
  );

  processF1UdpPacketBuffer(
    buildExtendedLapDataPacket(format, hdr(frame + 1, 120.1), [
      {
        carIndex: 0,
        carPosition: 7,
        currentLapNum: opts.currentLap ?? 8,
        pitStatus: opts.pitStatus ?? 0,
        driverStatus: opts.driverStatus ?? 4,
        sector: 1,
        ...opts.lapPenalties,
      },
    ]),
    t0 + 20
  );

  processF1UdpPacketBuffer(
    buildCarStatusPacket(format, hdr(frame + 2, 120.2), {
      vehicleFiaFlags: opts.vehicleFiaFlags ?? 1,
      drsAllowed: 0,
      visualTyreCompound: 17,
      tyresAgeLaps: 8,
      fuelRemainingLaps: 2.5,
      ersStoreEnergy: 2_600_000,
    }),
    t0 + 40
  );

  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(format, hdr(frame + 3, 120.3), {
      speedKmh: 210,
      gear: 5,
      engineRpm: 9_800,
    }),
    t0 + 60
  );

  if (!opts.skipDamagePacket) {
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(format, hdr(frame + 4, 120.4), {
        tyresWear: opts.tyresWear ?? [48, 49, 50, 47],
        ...opts.damage,
      }),
      t0 + 80
    );
  }

  return { uid, t: t0 + 100, frame: frame + 10, hdr };
}

function assertNoFabricatedPitOpenOrGuaranteedGain(reply: string): void {
  assert.equal(
    /pit\s+lane\s+aberta|boxes?\s+abertas?|janela\s+aberta|perda\s+m[ií]nima|ganho\s+garantido|garanto\s+ganho/i.test(
      reply
    ),
    false,
    `Reply must never fabricate pit-open status or guaranteed gain: "${reply}"`
  );
}

describe('STARK RACE CONTROL — HF01: Unified Pit Strategy & SC/VSC Consistency (T01–T24)', () => {
  it('T01, T02, T03, T24 — unifies generic and explicit Safety Car pit queries with Race Control Intelligence & Stint Advisor without fabricated claims', () => {
    const ctx = seedScenario({
      uid: 2026990101n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [46, 48, 52, 47],
      totalLaps: 17,
      currentLap: 8,
    });

    const rcIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t);
    const stint = evaluateF1StintAdvisorForState(f1TelemetryState, ctx.t);
    assert.equal(rcIntel.detailedState, 'FULL_SAFETY_CAR');
    assert.equal(rcIntel.neutralizationPit.applicable, true);
    assert.equal(rcIntel.neutralizationPit.recommendation, 'CONSIDER_BOX');
    assert.equal(stint.pit.decision, 'POTENTIAL_WINDOW');
    assert.equal(stint.pit.summaryPt, rcIntel.neutralizationPit.summaryPt);

    const generic1 = askLocal('Devo ir às boxes?', ctx.t);
    const generic2 = askLocal('Box agora?', ctx.t);
    const generic3 = askLocal('Vale a pena parar?', ctx.t);
    const explicit1 = askLocal('Compensa parar durante o Safety Car?', ctx.t);
    const explicit2 = askLocal('Devo aproveitar o Safety Car?', ctx.t);

    // T03: Coerência exata entre perguntas genéricas, explícitas, INT-05 e INT-06
    assert.equal(generic1, rcIntel.neutralizationPit.summaryPt);
    assert.equal(generic2, generic1);
    assert.equal(generic3, generic1);
    assert.equal(explicit1, generic1);
    assert.equal(explicit2, generic1);
    assert.match(generic1, /Safety Car/i);
    assert.match(generic1, /condicional/i);
    assert.match(generic1, /não posso garantir ganho/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(generic1);

    // Também validar caso de pneus frescos (< 42%) sob SC -> STAY_OUT unificado
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, ctx.hdr(ctx.frame + 1, 121.0), {
        tyresWear: [18, 20, 22, 19],
      }),
      ctx.t + 100
    );
    const freshIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t + 120);
    assert.equal(freshIntel.neutralizationPit.recommendation, 'STAY_OUT');
    assert.equal(askLocal('Devo ir às boxes?', ctx.t + 120), freshIntel.neutralizationPit.summaryPt);
    assert.equal(
      askLocal('Compensa parar durante o Safety Car?', ctx.t + 120),
      freshIntel.neutralizationPit.summaryPt
    );
  });

  it('T04 — identifies Virtual Safety Car (VSC) distinctly across generic, explicit, and Stint Advisor paths without mislabeling as conventional Safety Car', () => {
    const ctx = seedScenario({
      uid: 2026990104n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [44, 46, 50, 45],
    });

    const rcIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t);
    const stint = evaluateF1StintAdvisorForState(f1TelemetryState, ctx.t);
    assert.equal(rcIntel.detailedState, 'VIRTUAL_SAFETY_CAR');
    assert.equal(rcIntel.neutralizationPit.regime, 'VIRTUAL_SAFETY_CAR');
    assert.equal(rcIntel.neutralizationPit.recommendation, 'CONSIDER_BOX');
    assert.equal(stint.pit.summaryPt, rcIntel.neutralizationPit.summaryPt);

    const genericReply = askLocal('Devo ir às boxes?', ctx.t);
    const explicitReply = askLocal('Devo aproveitar o VSC?', ctx.t);
    const explicitPitReply = askLocal('Vale a pena parar durante o VSC?', ctx.t);

    assert.equal(genericReply, explicitReply);
    assert.equal(explicitPitReply, genericReply);
    assert.match(genericReply, /Safety Car Virtual \(VSC\)/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(genericReply);
  });

  it('T05, T06, T07 — blocks opportunistic pit recommendations during VSC_ENDING, SC_RETURNING, and RESTART_PENDING while keeping urgent critical risks active', () => {
    // T05: VSC_ENDING sem urgência mecânica -> STAY_OUT
    const vscCtx = seedScenario({
      uid: 2026990105n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 54, 49],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, vscCtx.hdr(vscCtx.frame + 1, 121.0), 'SCAR', {
        safetyCarType: 2,
        safetyCarEventType: 1, // VSC_ENDING
      }),
      vscCtx.t + 100
    );
    const vscEndingIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      vscCtx.t + 120
    );
    assert.equal(vscEndingIntel.detailedState, 'VSC_ENDING');
    assert.equal(vscEndingIntel.neutralizationPit.recommendation, 'STAY_OUT');
    const vscEndGeneric = askLocal('Devo ir às boxes?', vscCtx.t + 120);
    const vscEndExplicit = askLocal('Devo aproveitar o VSC?', vscCtx.t + 120);
    assert.equal(vscEndGeneric, vscEndExplicit);
    assert.match(vscEndGeneric, /Safety Car Virtual \(VSC\) está em encerramento/i);
    assert.match(vscEndGeneric, /Evita uma paragem precipitada/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(vscEndGeneric);

    // T05 urgente: durante VSC_ENDING com dano crítico reparável (asa dianteira 60%) -> URGENT_BOX preservado!
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, vscCtx.hdr(vscCtx.frame + 2, 121.2), {
        tyresWear: [48, 50, 54, 49],
        flWing: 60,
      }),
      vscCtx.t + 200
    );
    const vscEndUrgentIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      vscCtx.t + 220
    );
    assert.equal(vscEndUrgentIntel.neutralizationPit.recommendation, 'URGENT_BOX');
    assert.match(
      askLocal('Devo ir às boxes?', vscCtx.t + 220),
      /necessidade crítica/i
    );

    // T06: SC_RETURNING sem urgência mecânica -> STAY_OUT
    const scCtx = seedScenario({
      uid: 2026990106n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 55, 49],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, scCtx.hdr(scCtx.frame + 1, 121.0), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 1, // SC_RETURNING
      }),
      scCtx.t + 100
    );
    const scRetIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, scCtx.t + 120);
    assert.equal(scRetIntel.detailedState, 'SC_RETURNING');
    assert.equal(scRetIntel.neutralizationPit.recommendation, 'STAY_OUT');
    const scRetReply = askLocal('Devo ir às boxes?', scCtx.t + 120);
    assert.equal(scRetReply, askLocal('Compensa parar durante o Safety Car?', scCtx.t + 120));
    assert.match(scRetReply, /recolher às boxes/i);
    assert.match(scRetReply, /Evita uma paragem precipitada/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(scRetReply);

    // T07: RESTART_PENDING (Packet 1 cai 1 -> 0 sem SCAR(3) nem evidência verde) -> STAY_OUT unificado
    const rpCtx = seedScenario({
      uid: 2026990107n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 55, 49],
    });
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, rpCtx.hdr(rpCtx.frame + 2, 121.2), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      rpCtx.t + 150
    );
    const rpIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, rpCtx.t + 180);
    const rpStint = evaluateF1StintAdvisorForState(f1TelemetryState, rpCtx.t + 180);
    assert.equal(rpIntel.detailedState, 'RESTART_PENDING');
    assert.equal(rpIntel.neutralizationPit.applicable, true);
    assert.equal(rpIntel.neutralizationPit.recommendation, 'STAY_OUT');
    assert.equal(rpStint.pit.decision, 'CONTINUE_STINT');
    const rpReply = askLocal('Devo ir às boxes?', rpCtx.t + 180);
    assert.equal(rpReply, rpIntel.neutralizationPit.summaryPt);
    assert.match(rpReply, /relançamento pendente/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(rpReply);
  });

  it('T08, T09, T10, T11 — distinguishes pit entry (1), pit area (2), pit exit out-lap (driverStatus=3), and stale/unknown pitStatus without ordering redundant entries', () => {
    // T08: Jogador a entrar nas boxes (pitStatus = 1) sob Safety Car com desgaste e penalização
    const t08 = seedScenario({
      uid: 2026990108n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 1,
      driverStatus: 2,
      tyresWear: [55, 58, 60, 54],
      lapPenalties: { penaltiesSec: 5 },
    });
    const r08 = askLocal('Devo ir às boxes?', t08.t);
    const stint08 = evaluateF1StintAdvisorForState(f1TelemetryState, t08.t);
    assert.equal(r08, stint08.pit.summaryPt);
    assert.match(r08, /Já estás a entrar na via das boxes/i);
    assert.match(r08, /não é necessária nova ordem de entrada/i);
    assert.match(r08, /60%/);
    assert.match(r08, /5s/);

    // T09: Jogador já na área das boxes (pitStatus = 2) sob GREEN — nunca inventa conclusão da paragem
    const t09 = seedScenario({
      uid: 2026990109n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      pitStatus: 2,
      driverStatus: 0,
      tyresWear: [68, 70, 72, 66],
      damage: { flWing: 35 },
    });
    const r09 = askLocal('Devo ir às boxes?', t09.t);
    const stint09 = evaluateF1StintAdvisorForState(f1TelemetryState, t09.t);
    assert.equal(stint09.pit.decision, 'CONTINUE_STINT');
    assert.match(r09, /Já estás na área das boxes/i);
    assert.match(r09, /não posso confirmar que a paragem já esteja concluída/i);
    assert.match(r09, /asa dianteira/i);

    // T10: Saída das boxes / volta de saída (pitStatus = 0, driverStatus = 3) sob VSC sem urgência nem penalização
    const t10 = seedScenario({
      uid: 2026990110n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 0,
      driverStatus: 3, // OUT_LAP
      tyresWear: [45, 45, 46, 44],
    });
    const r10 = askLocal('Devo ir às boxes?', t10.t);
    const intel10 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, t10.t);
    const stint10 = evaluateF1StintAdvisorForState(f1TelemetryState, t10.t);
    assert.equal(intel10.neutralizationPit.recommendation, 'STAY_OUT');
    assert.equal(stint10.pit.decision, 'CONTINUE_STINT');
    assert.equal(r10, intel10.neutralizationPit.summaryPt);
    assert.equal(stint10.pit.summaryPt, intel10.neutralizationPit.summaryPt);
    assert.match(r10, /volta de saída das boxes/i);
    assert.match(r10, /não há justificação para voltar a entrar/i);

    // T10b: Dano crítico novo durante out-lap (pitStatus = 0, driverStatus = 3) permite avaliação legítima de nova paragem
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, t10.hdr(t10.frame + 1, 121.0), {
        tyresWear: [15, 16, 17, 15],
        flWing: 60,
      }),
      t10.t + 100
    );
    const intel10Crit = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, t10.t + 120);
    const stint10Crit = evaluateF1StintAdvisorForState(f1TelemetryState, t10.t + 120);
    assert.equal(intel10Crit.neutralizationPit.recommendation, 'URGENT_BOX');
    assert.equal(stint10Crit.pit.decision, 'URGENT_BOX');
    const r10Crit = askLocal('Devo ir às boxes?', t10.t + 120);
    assert.equal(r10Crit, intel10Crit.neutralizationPit.summaryPt);
    assert.match(r10Crit, /volta de saída/i);
    assert.match(r10Crit, /risco crítico/i);

    // T11: Estado das boxes obsoleto (> 2500ms sem Packet 2) durante SC com Session fresca -> não infere pitStatus antigo!
    const t11 = seedScenario({
      uid: 2026990111n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 0,
      tyresWear: [52, 54, 56, 51],
    });
    // Renovar Session e Damage aos +3000ms mas deixar LapData (>2500ms) obsoleto
    const staleLapNow = t11.t + 3000;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, t11.hdr(t11.frame + 5, 123.0), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
        numRedFlagPeriods: 0,
      }),
      staleLapNow - 200
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, t11.hdr(t11.frame + 6, 123.1), {
        tyresWear: [52, 54, 56, 51],
      }),
      staleLapNow - 100
    );
    const intel11 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, staleLapNow);
    assert.equal(intel11.detailedState, 'FULL_SAFETY_CAR');
    assert.equal(intel11.neutralizationPit.recommendation, 'INSUFFICIENT_DATA');
    const r11 = askLocal('Devo ir às boxes?', staleLapNow);
    assert.equal(r11, intel11.neutralizationPit.summaryPt);
    assert.match(r11, /não tenho confirmação fresca da tua posição relativamente à via das boxes/i);
  });

  it('T12 — blocks opportunistic pit stop on the last lap (both SC/VSC and GREEN) and distinguishes timed sessions (Practice/Qualifying)', () => {
    // Última volta sob Safety Car sem urgência crítica -> STAY_OUT
    const lastSc = seedScenario({
      uid: 2026990112n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      totalLaps: 14,
      currentLap: 14,
      tyresWear: [54, 56, 58, 52],
    });
    const lastScIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, lastSc.t);
    assert.equal(lastScIntel.neutralizationPit.recommendation, 'STAY_OUT');
    const lastScReply = askLocal('Devo ir às boxes?', lastSc.t);
    assert.equal(lastScReply, lastScIntel.neutralizationPit.summaryPt);
    assert.match(lastScReply, /última volta/i);

    // Última volta sob GREEN com desgaste moderado (52%) -> não recomenda box
    const lastGreen = seedScenario({
      uid: 2026990113n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      totalLaps: 14,
      currentLap: 14,
      tyresWear: [50, 52, 51, 49],
    });
    const lastGreenReply = askLocal('Devo ir às boxes?', lastGreen.t);
    const lastGreenStint = evaluateF1StintAdvisorForState(f1TelemetryState, lastGreen.t);
    assert.equal(lastGreenStint.pit.decision, 'CONTINUE_STINT');
    assert.match(lastGreenReply, /última volta/i);
    assert.match(lastGreenReply, /permanece em pista/i);

    // Sessão temporizada (Qualifying = sessionType 5, totalLaps = 0) sob VSC não inventa voltas restantes nem última volta
    const quali = seedScenario({
      uid: 2026990114n,
      sessionType: 5,
      totalLaps: 0,
      currentLap: 2,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 52, 49],
    });
    const qualiIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, quali.t);
    const qualiStint = evaluateF1StintAdvisorForState(f1TelemetryState, quali.t);
    assert.equal(qualiIntel.neutralizationPit.recommendation, 'CONSIDER_BOX');
    assert.equal(qualiStint.pit.decision, 'POTENTIAL_WINDOW');
    assert.equal(
      qualiIntel.neutralizationPit.factorsPt.some((f) => /volta/i.test(f)),
      false,
      'Timed Qualifying session must not fabricate remaining laps'
    );

    // Sessão temporizada de Treinos Livres (Practice = sessionType 1, totalLaps = 0) sob SC e GREEN
    const prac = seedScenario({
      uid: 2026990144n,
      sessionType: 1,
      totalLaps: 0,
      currentLap: 5,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 52, 49],
    });
    const pracIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, prac.t);
    const pracStint = evaluateF1StintAdvisorForState(f1TelemetryState, prac.t);
    assert.equal(pracIntel.neutralizationPit.recommendation, 'CONSIDER_BOX');
    assert.equal(pracStint.pit.summaryPt, pracIntel.neutralizationPit.summaryPt);
    assert.equal(
      pracIntel.neutralizationPit.factorsPt.some((f) => /volta/i.test(f)),
      false,
      'Timed Practice session must not fabricate remaining laps'
    );
  });

  it('T13, T14 — never uses expired safetyCarStatus (4.5s..12s) or contradictory SCAR as active neutralization when Race Control is UNKNOWN', () => {
    // T13: Session expirou (> 4500ms, < 12000ms) após SC -> Race Control = UNKNOWN -> NUNCA recomenda box por SC!
    const t13 = seedScenario({
      uid: 2026990115n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [50, 52, 55, 51],
    });
    // Avançar 6500ms sem Packet 1 (Session), renovando Lap, CarStatus e CarDamage
    const now13 = t13.t + 6500;
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, t13.hdr(t13.frame + 10, 126.5), [
        { carIndex: 0, carPosition: 7, currentLapNum: 8, pitStatus: 0, driverStatus: 4 },
      ]),
      now13 - 200
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, t13.hdr(t13.frame + 11, 126.6), {
        vehicleFiaFlags: 0,
        visualTyreCompound: 17,
      }),
      now13 - 150
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, t13.hdr(t13.frame + 12, 126.7), {
        tyresWear: [50, 52, 55, 51],
      }),
      now13 - 100
    );

    assert.equal(evaluateF1RaceControlState(f1TelemetryState, now13), 'UNKNOWN');
    const intel13 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, now13);
    assert.equal(intel13.unknownReason, 'session_stale_or_missing');
    assert.equal(intel13.neutralizationPit.applicable, false);
    const stint13 = evaluateF1StintAdvisorForState(f1TelemetryState, now13);
    assert.equal(stint13.pit.decision, 'INSUFFICIENT_DATA');

    const reply13Generic = askLocal('Devo ir às boxes?', now13);
    const reply13Explicit = askLocal('Compensa parar durante o Safety Car?', now13);
    assert.equal(reply13Generic, reply13Explicit);
    assert.match(reply13Generic, /por confirmar/i);
    assert.equal(/Safety Car ativo|Aproveita o Safety Car/i.test(reply13Generic), false);
    assertNoFabricatedPitOpenOrGuaranteedGain(reply13Generic);

    // T14: Contradição SCAR(1,0) vs Packet 1 (safetyCarStatus=0) após lag de propagação -> UNKNOWN (scar_contradiction)
    const t14 = seedScenario({
      uid: 2026990116n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [50, 52, 55, 51],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, t14.hdr(t14.frame + 1, 121.0), 'SCAR', {
        safetyCarType: 1,
        safetyCarEventType: 0, // Deployed
      }),
      t14.t + 100
    );
    const now14 = t14.t + 2600;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, t14.hdr(t14.frame + 10, 123.6), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0, // Contradiz SCAR Deployed após > 2s
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      now14 - 100
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, t14.hdr(t14.frame + 11, 123.7), [
        { carIndex: 0, carPosition: 7, currentLapNum: 8, pitStatus: 0, driverStatus: 4 },
      ]),
      now14 - 80
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, t14.hdr(t14.frame + 12, 123.8), {
        vehicleFiaFlags: 1,
      }),
      now14 - 60
    );
    const intel14 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, now14);
    const stint14 = evaluateF1StintAdvisorForState(f1TelemetryState, now14);
    assert.equal(intel14.canonicalState, 'UNKNOWN');
    assert.equal(intel14.unknownReason, 'scar_contradiction');
    assert.equal(stint14.pit.decision, 'INSUFFICIENT_DATA');
    const r14 = askLocal('Devo ir às boxes?', now14);
    const r14Explicit = askLocal('Compensa parar durante o Safety Car?', now14);
    assert.equal(r14, r14Explicit);
    assert.match(r14, /contradição|reconciliação/i);
    assert.match(stint14.pit.summaryPt, /contradição|reconciliação/i);
    assert.equal(/Safety Car ativo|Aproveita o Safety Car/i.test(r14), false);
    assertNoFabricatedPitOpenOrGuaranteedGain(r14);
  });

  it('T15, T16, T17, T18 — handles RED_FLAG, critical repairable risk, non-repairable damage, and terminal engine failure coherently across SC/VSC and GREEN', () => {
    // T15: RED_FLAG nunca ordena paragem estratégica
    const t15 = seedScenario({
      uid: 2026990117n,
      safetyCarStatus: 0,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 4,
      tyresWear: [55, 56, 58, 54],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, t15.hdr(t15.frame + 1, 121.0), 'RDFL'),
      t15.t + 50
    );
    const r15 = askLocal('Devo ir às boxes?', t15.t + 80);
    const stint15 = evaluateF1StintAdvisorForState(f1TelemetryState, t15.t + 80);
    assert.equal(stint15.pit.decision, 'CONTINUE_STINT');
    assert.match(r15, /bandeira vermelha/i);
    assert.equal(/box nesta volta/i.test(r15), false);

    // T15b: RED_FLAG com dano crítico reparável (possível furo 95%) preserva alerta factual crítico mas não ordena entrada estratégica
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, t15.hdr(t15.frame + 2, 121.2), {
        tyresWear: [30, 32, 34, 31],
        tyresDamage: [0, 0, 95, 0],
      }),
      t15.t + 100
    );
    const r15Crit = askLocal('Devo ir às boxes?', t15.t + 120);
    const stint15Crit = evaluateF1StintAdvisorForState(f1TelemetryState, t15.t + 120);
    assert.equal(stint15Crit.pit.decision, 'CONTINUE_STINT');
    assert.match(r15Crit, /bandeira vermelha/i);
    assert.match(r15Crit, /95%|furo|crítica/i);
    assert.match(stint15Crit.pit.summaryPt, /bandeira vermelha/i);
    assert.equal(/box nesta volta/i.test(r15Crit), false);

    // T16: Risco crítico reparável (possível furo 95% dano no pneu) sob VSC -> URGENT_BOX preservado
    const t16 = seedScenario({
      uid: 2026990118n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [20, 22, 24, 21],
      damage: { tyresDamage: [0, 0, 95, 0] },
    });
    const intel16 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, t16.t);
    const stint16 = evaluateF1StintAdvisorForState(f1TelemetryState, t16.t);
    assert.equal(intel16.neutralizationPit.recommendation, 'URGENT_BOX');
    assert.equal(stint16.pit.decision, 'URGENT_BOX');
    const r16 = askLocal('Devo ir às boxes?', t16.t);
    assert.equal(r16, intel16.neutralizationPit.summaryPt);
    assert.match(r16, /necessidade crítica/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(r16);

    // T17: Dano não reparável (motor 55% + travão 40%) sob SC sem urgência reparável -> explica que parar não resolve
    const t17 = seedScenario({
      uid: 2026990119n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [22, 24, 25, 23],
      damage: { engineDamage: 55, brakesDamage: [0, 0, 40, 0] },
    });
    const intel17 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, t17.t);
    const stint17 = evaluateF1StintAdvisorForState(f1TelemetryState, t17.t);
    assert.equal(intel17.neutralizationPit.recommendation, 'STAY_OUT');
    assert.equal(stint17.pit.decision, 'CONTINUE_STINT');
    const r17 = askLocal('Devo ir às boxes?', t17.t);
    assert.equal(r17, intel17.neutralizationPit.summaryPt);
    assert.match(r17, /não são reparáveis nas boxes/i);

    // T18a: Falha terminal (engineBlown = 1) sob Safety Car -> nunca recomenda paragem nas boxes
    const t18 = seedScenario({
      uid: 2026990120n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [55, 56, 58, 54],
      damage: { engineBlown: 1 },
    });
    const r18Generic = askLocal('Devo ir às boxes?', t18.t);
    const r18Explicit = askLocal('Compensa parar durante o Safety Car?', t18.t);
    const stint18 = evaluateF1StintAdvisorForState(f1TelemetryState, t18.t);
    assert.equal(r18Generic, r18Explicit);
    assert.match(r18Generic, /Falha terminal confirmada/i);
    assert.match(stint18.pit.summaryPt, /Falha terminal confirmada/i);
    assert.equal(/box nesta volta|janela condicional/i.test(r18Generic), false);

    // T18b: Falha terminal (engineSeized = 1) sob VSC e GREEN -> nunca recomenda paragem nas boxes
    const t18Seized = seedScenario({
      uid: 2026990148n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [55, 56, 58, 54],
      damage: { engineSeized: 1 },
    });
    const r18SeizedGeneric = askLocal('Devo ir às boxes?', t18Seized.t);
    const r18SeizedExplicit = askLocal('Devo aproveitar o VSC?', t18Seized.t);
    const stint18Seized = evaluateF1StintAdvisorForState(f1TelemetryState, t18Seized.t);
    assert.equal(r18SeizedGeneric, r18SeizedExplicit);
    assert.match(r18SeizedGeneric, /motor gripado|gripou/i);
    assert.match(stint18Seized.pit.summaryPt, /motor gripado/i);
    assert.equal(/box nesta volta|janela condicional/i.test(r18SeizedGeneric), false);
  });

  it('T19, T20, T21 — handles pending penalties safely under SC/VSC vs GREEN, insufficient data, and preserves normal GREEN strategy', () => {
    // T19a: Drive-Through isolado durante SC -> nunca garante cumprimento sob SC
    const t19DtSc = seedScenario({
      uid: 2026990121n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [20, 22, 24, 21],
      lapPenalties: { unservedDriveThroughPens: 1, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
    });
    const r19DtSc = askLocal('Devo ir às boxes?', t19DtSc.t);
    const stint19DtSc = evaluateF1StintAdvisorForState(f1TelemetryState, t19DtSc.t);
    assert.equal(r19DtSc, stint19DtSc.pit.summaryPt);
    assert.match(r19DtSc, /Drive-Through/i);
    assert.match(r19DtSc, /não posso garantir que possa ser cumprida/i);

    // T19b: Stop-and-Go isolado sob GREEN -> recomenda avaliar entrada mencionando Stop-and-Go
    const t19SgGreen = seedScenario({
      uid: 2026990122n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 22, 24, 21],
      lapPenalties: { unservedDriveThroughPens: 0, unservedStopGoPens: 1, pitStopShouldServePen: 0 },
    });
    const r19SgGreen = askLocal('Devo ir às boxes?', t19SgGreen.t);
    const stint19SgGreen = evaluateF1StintAdvisorForState(f1TelemetryState, t19SgGreen.t);
    assert.equal(stint19SgGreen.pit.decision, 'URGENT_BOX');
    assert.match(r19SgGreen, /Stop-and-Go/i);
    assert.match(stint19SgGreen.pit.summaryPt, /Stop-and-Go/i);

    // T19c: pitStopShouldServePen = 1 isolado sob GREEN e sob VSC
    const t19ServeGreen = seedScenario({
      uid: 2026990151n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 22, 24, 21],
      lapPenalties: { unservedDriveThroughPens: 0, unservedStopGoPens: 0, pitStopShouldServePen: 1 },
    });
    assert.match(askLocal('Devo ir às boxes?', t19ServeGreen.t), /penalização obrigatória/i);
    assert.equal(evaluateF1StintAdvisorForState(f1TelemetryState, t19ServeGreen.t).pit.decision, 'URGENT_BOX');

    // T19d: Penalização temporal isolada (penaltiesSec = 5) sob VSC com janela condicional
    const t19TimeVsc = seedScenario({
      uid: 2026990152n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [48, 50, 52, 49],
      lapPenalties: { penaltiesSec: 5, unservedDriveThroughPens: 0, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
    });
    const r19TimeVsc = askLocal('Devo ir às boxes?', t19TimeVsc.t);
    assert.match(r19TimeVsc, /5s/);
    assert.match(r19TimeVsc, /Safety Car Virtual \(VSC\)/i);

    // T20: Ausência de Packet 10 (carDamage) sob Safety Car -> INSUFFICIENT_DATA, sem recomendar box
    const t20 = seedScenario({
      uid: 2026990123n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      skipDamagePacket: true,
    });
    const intel20 = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, t20.t);
    const stint20 = evaluateF1StintAdvisorForState(f1TelemetryState, t20.t);
    assert.equal(intel20.neutralizationPit.recommendation, 'INSUFFICIENT_DATA');
    assert.equal(stint20.pit.decision, 'INSUFFICIENT_DATA');
    const r20 = askLocal('Devo ir às boxes?', t20.t);
    assert.equal(r20, intel20.neutralizationPit.summaryPt);
    assert.match(r20, /não tenho dados frescos suficientes/i);

    // T21: Estratégia normal sob GREEN preservada + esclarecimento em "Devo ir para as boxes no VSC?" sem VSC ativo
    const t21 = seedScenario({
      uid: 2026990124n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 22, 24, 21],
    });
    const r21Stay = askLocal('Devo ir às boxes?', t21.t);
    assert.match(r21Stay, /Fica na pista|Negativo para box/i);
    const r21ExplicitNoSc = askLocal('Compensa parar durante o Safety Car?', t21.t);
    assert.match(r21ExplicitNoSc, /Não há Safety Car nem Safety Car Virtual ativo/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(r21ExplicitNoSc);

    const r21ParaBoxesVsc = askLocal('Devo ir para as boxes no VSC?', t21.t);
    assert.match(
      r21ParaBoxesVsc,
      /Não há Safety Car nem Safety Car Virtual ativo/i,
      '"Devo ir para as boxes no VSC?" under GREEN must clarify that VSC is not active'
    );
    assertNoFabricatedPitOpenOrGuaranteedGain(r21ParaBoxesVsc);

    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, t21.hdr(t21.frame + 1, 121.0), {
        tyresWear: [68, 70, 72, 69],
      }),
      t21.t + 100
    );
    const r21Wear = askLocal('Devo ir às boxes?', t21.t + 120);
    assert.match(r21Wear, /box|paragem/i);
    assertNoFabricatedPitOpenOrGuaranteedGain(r21Wear);
  });

  it('T22, T23 — handles Flashback and sessionUID change cleanly and preserves combat authorization blocking throughout SC/VSC', () => {
    const ctx = seedScenario({
      uid: 2026990125n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [50, 52, 54, 49],
    });

    // T23: Bloqueio de combate preservado sob SC
    const authSc = evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t);
    assert.equal(authSc.effectiveCombatAuthorized, false);
    assert.equal(authSc.drsOffensiveAuthorized, false);
    assert.equal(authSc.ersOffensiveAuthorized, false);

    // T22a: Flashback invalida avaliação de paragem até novos dados frescos
    processF1UdpPacketBuffer(
      buildEventPacket(2026, ctx.hdr(ctx.frame + 1, 121.0), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.0,
      }),
      ctx.t + 100
    );
    const fbGeneric = askLocal('Devo ir às boxes?', ctx.t + 120);
    const fbExplicit = askLocal('Compensa parar durante o Safety Car?', ctx.t + 120);
    assert.equal(fbGeneric, fbExplicit);
    assert.match(fbGeneric, /Flashback/i);
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, ctx.t + 120)
        .effectiveCombatAuthorized,
      false
    );

    // T22b: Mudança de sessionUID limpa completamente o estado de SC anterior (sem fuga de neutralização)
    const newUid = 2026999999n;
    const tNew = ctx.t + 500;
    const newHdr = (f: number, st: number) => ({
      sessionUID: newUid,
      frameIdentifier: f,
      overallFrameIdentifier: f,
      sessionTime: st,
      playerCarIndex: 0,
    });
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, newHdr(10, 5.0), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      tNew
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, newHdr(11, 5.1), [
        { carIndex: 0, carPosition: 4, currentLapNum: 2, pitStatus: 0, driverStatus: 4 },
      ]),
      tNew + 20
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, newHdr(12, 5.2), {
        vehicleFiaFlags: 1,
        drsAllowed: 1,
      }),
      tNew + 40
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, newHdr(13, 5.3), {
        tyresWear: [15, 16, 17, 15],
      }),
      tNew + 60
    );

    assert.equal(evaluateF1RaceControlState(f1TelemetryState, tNew + 80), 'GREEN');
    assert.equal(
      evaluateF1EffectiveCombatAuthorization(f1TelemetryState, tNew + 80)
        .effectiveCombatAuthorized,
      true
    );
    const newSessReply = askLocal('Devo ir às boxes?', tNew + 80);
    assert.match(newSessReply, /Fica na pista|Negativo para box/i);
    assert.equal(/Safety Car/i.test(newSessReply), false);
  });

  it('B1 — never escalates critical non-repairable engine damage + non-critical degraded front wing into URGENT_BOX under SC, VSC, or GREEN', () => {
    // Motor 55% (CRITICAL não reparável) + asa dianteira 18% (DEGRADED reparável, não crítica) + pneus 24%
    for (const regimeCase of [
      { name: 'SC', uid: 2026990201n, sc: 1, zones: NEUTRAL_ZONES, flag: 0 },
      { name: 'VSC', uid: 2026990202n, sc: 2, zones: NEUTRAL_ZONES, flag: 0 },
    ]) {
      const ctx = seedScenario({
        uid: regimeCase.uid,
        safetyCarStatus: regimeCase.sc,
        marshalZones: regimeCase.zones,
        vehicleFiaFlags: regimeCase.flag,
        tyresWear: [22, 24, 24, 21],
        damage: { engineDamage: 55, flWing: 18 },
      });
      const rcIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t);
      const stint = evaluateF1StintAdvisorForState(f1TelemetryState, ctx.t);
      const genericReply = askLocal('Devo ir às boxes?', ctx.t);
      const pitTimingReply = askLocal('Quando devo entrar nas boxes?', ctx.t);

      assert.notEqual(
        rcIntel.neutralizationPit.recommendation,
        'URGENT_BOX',
        `B1 [${regimeCase.name}]: must NOT trigger URGENT_BOX for non-repairable CRITICAL engine + DEGRADED front wing`
      );
      assert.equal(rcIntel.neutralizationPit.recommendation, 'CONSIDER_BOX');
      assert.equal(stint.pit.decision, 'POTENTIAL_WINDOW');
      assert.equal(genericReply, rcIntel.neutralizationPit.summaryPt);
      assert.equal(pitTimingReply, stint.pit.summaryPt);
      assert.match(genericReply, /não repara/i);
      assertNoFabricatedPitOpenOrGuaranteedGain(genericReply);
    }

    // Sob GREEN com a mesma combinação -> não recomenda URGENT_BOX
    const greenCtx = seedScenario({
      uid: 2026990203n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [22, 24, 24, 21],
      damage: { engineDamage: 55, flWing: 18 },
    });
    const greenStint = evaluateF1StintAdvisorForState(f1TelemetryState, greenCtx.t);
    const greenReply = askLocal('Devo ir às boxes?', greenCtx.t);
    assert.equal(greenStint.pit.decision, 'CONTINUE_STINT');
    assert.match(greenReply, /não é reparável nas boxes/i);
    assert.equal(/box nesta volta|paragem urgente/i.test(greenReply), false);
  });

  it('B2 — preserves pending mandatory penalties during out-lap (driverStatus=3) under GREEN and SC/VSC without assuming served or fabricating neutralization rules', () => {
    // Out-lap sob GREEN com Drive-Through pendente -> não pode suprimir nem dizer que não há justificação
    const dtGreen = seedScenario({
      uid: 2026990211n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      pitStatus: 0,
      driverStatus: 3, // OUT_LAP
      tyresWear: [10, 12, 11, 10],
      lapPenalties: { unservedDriveThroughPens: 1, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
    });
    const rDtGreen = askLocal('Devo ir às boxes?', dtGreen.t);
    const stintDtGreen = evaluateF1StintAdvisorForState(f1TelemetryState, dtGreen.t);
    assert.equal(stintDtGreen.pit.decision, 'URGENT_BOX');
    assert.match(rDtGreen, /volta de saída/i);
    assert.match(rDtGreen, /Drive-Through/i);
    assert.equal(/não há justificação para voltar a entrar/i.test(rDtGreen), false);
    assert.equal(/já foi cumprida/i.test(rDtGreen), false);
    assert.match(stintDtGreen.pit.summaryPt, /Drive-Through/i);

    // Out-lap sob GREEN com Stop-and-Go pendente
    const sgGreen = seedScenario({
      uid: 2026990212n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      pitStatus: 0,
      driverStatus: 3,
      tyresWear: [10, 12, 11, 10],
      lapPenalties: { unservedDriveThroughPens: 0, unservedStopGoPens: 1, pitStopShouldServePen: 0 },
    });
    assert.match(askLocal('Devo ir às boxes?', sgGreen.t), /Stop-and-Go/i);
    assert.equal(evaluateF1StintAdvisorForState(f1TelemetryState, sgGreen.t).pit.decision, 'URGENT_BOX');

    // Out-lap sob GREEN com pitStopShouldServePen=1 isolado
    const serveGreen = seedScenario({
      uid: 2026990213n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      pitStatus: 0,
      driverStatus: 3,
      tyresWear: [10, 12, 11, 10],
      lapPenalties: { unservedDriveThroughPens: 0, unservedStopGoPens: 0, pitStopShouldServePen: 1 },
    });
    assert.match(askLocal('Devo ir às boxes?', serveGreen.t), /penalização obrigatória/i);
    assert.equal(evaluateF1StintAdvisorForState(f1TelemetryState, serveGreen.t).pit.decision, 'URGENT_BOX');

    // Out-lap sob Safety Car com Drive-Through pendente -> preserva info da penalização, sem inventar autorização sob SC
    const dtSc = seedScenario({
      uid: 2026990214n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 0,
      driverStatus: 3,
      tyresWear: [10, 12, 11, 10],
      lapPenalties: { unservedDriveThroughPens: 1, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
    });
    const intelDtSc = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, dtSc.t);
    const stintDtSc = evaluateF1StintAdvisorForState(f1TelemetryState, dtSc.t);
    const rDtSc = askLocal('Devo ir às boxes?', dtSc.t);
    assert.equal(intelDtSc.neutralizationPit.recommendation, 'STAY_OUT');
    assert.equal(stintDtSc.pit.decision, 'CONTINUE_STINT');
    assert.equal(rDtSc, intelDtSc.neutralizationPit.summaryPt);
    assert.match(rDtSc, /volta de saída/i);
    assert.match(rDtSc, /Drive-Through/i);
    assert.match(rDtSc, /não posso garantir/i);
  });

  it('B3 — preserves fresh LapData mandatory penalty when CarDamage is stale or absent without fabricating healthy car status', () => {
    // Caso 1: CarDamage recebido mas expirado (> 12000ms), enquanto Session/Lap/CarStatus permanecem frescos com Drive-Through
    const b3Stale = seedScenario({
      uid: 2026990221n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [18, 20, 19, 18],
      lapPenalties: { unservedDriveThroughPens: 1, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
    });
    const laterMs = b3Stale.t + 14_000;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, b3Stale.hdr(b3Stale.frame + 10, 134.0), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      laterMs - 200
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, b3Stale.hdr(b3Stale.frame + 11, 134.1), [
        {
          carIndex: 0,
          carPosition: 7,
          currentLapNum: 9,
          pitStatus: 0,
          driverStatus: 4,
          unservedDriveThroughPens: 1,
        },
      ]),
      laterMs - 150
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, b3Stale.hdr(b3Stale.frame + 12, 134.2), {
        vehicleFiaFlags: 1,
      }),
      laterMs - 100
    );

    const rStale = askLocal('Devo ir às boxes?', laterMs);
    const stintStale = evaluateF1StintAdvisorForState(f1TelemetryState, laterMs);
    const pitTimingStale = askLocal('Quando devo entrar nas boxes?', laterMs);
    assert.equal(stintStale.pit.decision, 'URGENT_BOX');
    assert.equal(pitTimingStale, stintStale.pit.summaryPt);
    assert.match(rStale, /Drive-Through/i);
    assert.match(rStale, /desatualizados|indisponíveis/i);
    assert.equal(/em bom estado|estrutura limpa/i.test(rStale), false);
    assert.match(stintStale.pit.summaryPt, /Drive-Through/i);
    assert.match(stintStale.pit.summaryPt, /sem dados frescos|desatualizados|indisponíveis/i);

    // Caso 2: CarDamage ausente de todo (skipDamagePacket) com Stop-and-Go fresco
    const b3Absent = seedScenario({
      uid: 2026990222n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      skipDamagePacket: true,
      lapPenalties: { unservedDriveThroughPens: 0, unservedStopGoPens: 1, pitStopShouldServePen: 0 },
    });
    const rAbsent = askLocal('Devo ir às boxes?', b3Absent.t);
    const stintAbsent = evaluateF1StintAdvisorForState(f1TelemetryState, b3Absent.t);
    assert.equal(stintAbsent.pit.decision, 'URGENT_BOX');
    assert.match(rAbsent, /Stop-and-Go/i);
    assert.equal(/em bom estado|estrutura limpa/i.test(rAbsent), false);
  });

  it('B4 — preserves valid post-Flashback critical damage warning when only Race Control is invalidated, while never reusing invalidated pre-Flashback damage', () => {
    const ctx = seedScenario({
      uid: 2026990231n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [25, 26, 28, 25],
      damage: { flWing: 60 },
    });

    // Flashback invalida Race Control, LapData e CarDamage (pré-Flashback NÃO pode ser usado!)
    processF1UdpPacketBuffer(
      buildEventPacket(2026, ctx.hdr(ctx.frame + 1, 121.0), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.0,
      }),
      ctx.t + 100
    );
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, true);
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, true);
    const rInvalidated = askLocal('Devo ir às boxes?', ctx.t + 120);
    const stintInvalidated = evaluateF1StintAdvisorForState(f1TelemetryState, ctx.t + 120);
    assert.equal(stintInvalidated.pit.decision, 'INSUFFICIENT_DATA');
    assert.match(rInvalidated, /Flashback/i);
    assert.equal(/60%|asa dianteira|risco crítico/i.test(rInvalidated), false);

    // Chegam Packet 2 (LapData) e Packet 10 (CarDamage) pós-Flashback com dano crítico real (furo 95%),
    // mas Packet 1 (Session / Race Control) ainda não chegou -> apenas raceStateInvalidatedByFlashback = true!
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, ctx.hdr(ctx.frame + 5, 121.4), [
        { carIndex: 0, carPosition: 7, currentLapNum: 8, pitStatus: 0, driverStatus: 4 },
      ]),
      ctx.t + 200
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, ctx.hdr(ctx.frame + 6, 121.5), {
        tyresWear: [25, 26, 28, 25],
        tyresDamage: [0, 0, 95, 0],
      }),
      ctx.t + 220
    );
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, true);

    const rcIntelAfter = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, ctx.t + 240);
    assert.equal(rcIntelAfter.canonicalState, 'UNKNOWN');
    assert.equal(rcIntelAfter.unknownReason, 'flashback_invalidation');

    const rPostFbCrit = askLocal('Devo ir às boxes?', ctx.t + 240);
    const rPostFbCritExplicit = askLocal('Compensa parar durante o Safety Car?', ctx.t + 240);
    const stintPostFbCrit = evaluateF1StintAdvisorForState(f1TelemetryState, ctx.t + 240);
    assert.equal(rPostFbCrit, rPostFbCritExplicit);
    assert.equal(stintPostFbCrit.pit.decision, 'URGENT_BOX');
    assert.match(rPostFbCrit, /Flashback/i);
    assert.match(rPostFbCrit, /risco crítico/i);
    assert.match(stintPostFbCrit.pit.summaryPt, /Flashback/i);
    assert.match(stintPostFbCrit.pit.summaryPt, /risco crítico/i);
    assert.equal(/bandeira verde confirmada|Safety Car ativo/i.test(rPostFbCrit), false);
    assertNoFabricatedPitOpenOrGuaranteedGain(rPostFbCrit);
  });

  it('D1 — preserves cumulative penalties, repairable & non-repairable damage, and tyre wear in UNKNOWN without losing facts or presuming pit authorization', () => {
    const penaltyCases: Array<{
      name: string;
      uid: bigint;
      lapPen: Pick<ExtendedLapInput, 'unservedDriveThroughPens' | 'unservedStopGoPens' | 'pitStopShouldServePen'>;
      expectedRe: RegExp;
    }> = [
      {
        name: 'Drive-Through',
        uid: 2026990301n,
        lapPen: { unservedDriveThroughPens: 1, unservedStopGoPens: 0, pitStopShouldServePen: 0 },
        expectedRe: /1 Drive-Through/i,
      },
      {
        name: 'Stop-and-Go',
        uid: 2026990302n,
        lapPen: { unservedDriveThroughPens: 0, unservedStopGoPens: 1, pitStopShouldServePen: 0 },
        expectedRe: /1 Stop-and-Go/i,
      },
      {
        name: 'pitStopShouldServePen',
        uid: 2026990303n,
        lapPen: { unservedDriveThroughPens: 0, unservedStopGoPens: 0, pitStopShouldServePen: 1 },
        expectedRe: /penalização obrigatória/i,
      },
    ];

    for (const pc of penaltyCases) {
      const ctx = seedScenario({
        uid: pc.uid,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        vehicleFiaFlags: 1,
        tyresWear: [20, 20, 20, 20],
        damage: { engineDamage: 55, flWing: 18 },
        lapPenalties: pc.lapPen,
      });
      // Flashback seguido de LapData + CarDamage pós-Flashback, deixando apenas raceStateInvalidatedByFlashback = true (UNKNOWN)
      processF1UdpPacketBuffer(
        buildEventPacket(2026, ctx.hdr(ctx.frame + 1, 121.0), 'FLBK', {
          flashbackFrameIdentifier: 120,
          flashbackSessionTime: 100.0,
        }),
        ctx.t + 20
      );
      processF1UdpPacketBuffer(
        buildExtendedLapDataPacket(2026, ctx.hdr(ctx.frame + 2, 121.2), [
          {
            carIndex: 0,
            carPosition: 5,
            currentLapNum: 8,
            pitStatus: 0,
            driverStatus: 4,
            ...pc.lapPen,
          },
        ]),
        ctx.t + 40
      );
      processF1UdpPacketBuffer(
        buildExtendedCarDamagePacket(2026, ctx.hdr(ctx.frame + 3, 121.3), {
          tyresWear: [20, 20, 20, 20],
          engineDamage: 55,
          flWing: 18,
        }),
        ctx.t + 60
      );

      const tCheck = ctx.t + 80;
      const rcIntel = evaluateF1RaceControlIntelligenceForState(f1TelemetryState, tCheck);
      assert.equal(rcIntel.canonicalState, 'UNKNOWN', `D1 [${pc.name}]: expected UNKNOWN`);

      const genericReply = askLocal('Devo ir às boxes?', tCheck);
      const explicitReply = askLocal('Compensa parar durante o Safety Car?', tCheck);
      const stint = evaluateF1StintAdvisorForState(f1TelemetryState, tCheck);
      const pitTimingReply = askLocal('Quando devo entrar nas boxes?', tCheck);

      assert.equal(genericReply, explicitReply);
      assert.equal(pitTimingReply, stint.pit.summaryPt);
      assert.equal(stint.pit.decision, 'INSUFFICIENT_DATA');

      // Ambos GENERIC e STINT têm de preservar cumulativamente penalização + asa 18% + motor 55% + desgaste 20% + não reparável
      for (const [label, reply] of [
        ['GENERIC', genericReply],
        ['STINT', stint.pit.summaryPt],
      ] as const) {
        assert.match(reply, pc.expectedRe, `D1 [${pc.name}][${label}]: must preserve pending penalty`);
        assert.match(reply, /asa dianteira.*18%|18%.*asa dianteira/i, `D1 [${pc.name}][${label}]: must preserve repairable front wing`);
        assert.match(reply, /motor.*55%|55%.*motor/i, `D1 [${pc.name}][${label}]: must preserve non-repairable engine`);
        assert.match(reply, /20%/, `D1 [${pc.name}][${label}]: must preserve tyre wear`);
        assert.match(reply, /não resolve|não reparáveis/i, `D1 [${pc.name}][${label}]: must note non-repairable limitation`);
        assert.equal(/box nesta volta|entra nas boxes agora/i.test(reply), false);
        assertNoFabricatedPitOpenOrGuaranteedGain(reply);
      }
    }
  });

  it('D2 — returns INSUFFICIENT_DATA in Stint Advisor when CarDamage is stale (14s) or absent without pending penalty, while preserving fresh penalties', () => {
    // Caso 1: CarDamage expirado há 14s (mesmo após último pacote com engineBlown=1), sem penalização pendente
    const staleCtx = seedScenario({
      uid: 2026990311n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 22, 21, 20],
      damage: { engineBlown: 1 },
    });
    const laterMs = staleCtx.t + 14_000;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, staleCtx.hdr(staleCtx.frame + 10, 134.0), {
        sessionType: 15,
        totalLaps: 20,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      laterMs - 200
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, staleCtx.hdr(staleCtx.frame + 11, 134.1), [
        { carIndex: 0, carPosition: 5, currentLapNum: 8, pitStatus: 0, driverStatus: 4 },
      ]),
      laterMs - 150
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, staleCtx.hdr(staleCtx.frame + 12, 134.2), {
        vehicleFiaFlags: 1,
      }),
      laterMs - 100
    );

    const genericStale = askLocal('Devo ir às boxes?', laterMs);
    const stintStale = evaluateF1StintAdvisorForState(f1TelemetryState, laterMs);
    const pitTimingStale = askLocal('Quando devo entrar nas boxes?', laterMs);
    assert.equal(stintStale.pit.decision, 'INSUFFICIENT_DATA');
    assert.equal(pitTimingStale, stintStale.pit.summaryPt);
    assert.match(genericStale, /desatualizados/i);
    assert.match(stintStale.pit.summaryPt, /desatualizados/i);
    assert.equal(/Continua em pista|dados confirmados do carro/i.test(stintStale.pit.summaryPt), false);
    assert.equal(/motor partiu|Falha terminal/i.test(genericStale), false);
    assert.equal(/motor partiu|Falha terminal/i.test(stintStale.pit.summaryPt), false);

    // Caso 2: CarDamage ausente de todo, sem penalização pendente
    const absentCtx = seedScenario({
      uid: 2026990312n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      skipDamagePacket: true,
    });
    const genericAbsent = askLocal('Devo ir às boxes?', absentCtx.t);
    const stintAbsent = evaluateF1StintAdvisorForState(f1TelemetryState, absentCtx.t);
    assert.equal(stintAbsent.pit.decision, 'INSUFFICIENT_DATA');
    assert.match(genericAbsent, /não recebi|desgaste/i);
    assert.match(stintAbsent.pit.summaryPt, /não tenho dados frescos/i);

    // Caso 3: CarDamage expirado há 14s COM Drive-Through fresco -> preserva penalização sem afirmar carro saudável
    const stalePenCtx = seedScenario({
      uid: 2026990313n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [18, 19, 20, 18],
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    const penLaterMs = stalePenCtx.t + 14_000;
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, stalePenCtx.hdr(stalePenCtx.frame + 10, 134.0), {
        sessionType: 15,
        totalLaps: 20,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      penLaterMs - 200
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, stalePenCtx.hdr(stalePenCtx.frame + 11, 134.1), [
        {
          carIndex: 0,
          carPosition: 5,
          currentLapNum: 8,
          pitStatus: 0,
          driverStatus: 4,
          unservedDriveThroughPens: 1,
        },
      ]),
      penLaterMs - 150
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(2026, stalePenCtx.hdr(stalePenCtx.frame + 12, 134.2), {
        vehicleFiaFlags: 1,
      }),
      penLaterMs - 100
    );
    const stintStaleWithPen = evaluateF1StintAdvisorForState(f1TelemetryState, penLaterMs);
    const genericStaleWithPen = askLocal('Devo ir às boxes?', penLaterMs);
    assert.equal(stintStaleWithPen.pit.decision, 'URGENT_BOX');
    assert.match(stintStaleWithPen.pit.summaryPt, /1 Drive-Through/i);
    assert.match(stintStaleWithPen.pit.summaryPt, /desatualizados|indisponíveis/i);
    assert.match(genericStaleWithPen, /1 Drive-Through/i);
    assert.match(genericStaleWithPen, /desatualizados|indisponíveis/i);
  });

  it('D3 — preserves fresh mandatory penalties during RED_FLAG alongside critical damage without recommending incompatible maneuvers', () => {
    const ctx = seedScenario({
      uid: 2026990321n,
      safetyCarStatus: 0,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 4,
      tyresWear: [20, 20, 20, 20],
      damage: { tyresDamage: [0, 0, 95, 0] },
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, ctx.hdr(ctx.frame + 1, 121.0), 'RDFL'),
      ctx.t + 20
    );
    const tCheck = ctx.t + 40;
    const genericRed = askLocal('Devo ir às boxes?', tCheck);
    const explicitRed = askLocal('Compensa parar durante o Safety Car?', tCheck);
    const stintRed = evaluateF1StintAdvisorForState(f1TelemetryState, tCheck);

    assert.equal(genericRed, explicitRed);
    assert.equal(stintRed.pit.decision, 'CONTINUE_STINT');
    assert.match(genericRed, /bandeira vermelha/i);
    assert.match(genericRed, /95%|furo/i);
    assert.match(genericRed, /1 Drive-Through/i);
    assert.match(stintRed.pit.summaryPt, /bandeira vermelha/i);
    assert.match(stintRed.pit.summaryPt, /1 Drive-Through/i);
    assert.equal(/box nesta volta|entra nas boxes agora/i.test(genericRed), false);

    // Variante Stop-and-Go + asa dianteira grave sob RED_FLAG
    const ctxSg = seedScenario({
      uid: 2026990322n,
      safetyCarStatus: 0,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 4,
      tyresWear: [25, 25, 25, 25],
      damage: { flWing: 40 },
      lapPenalties: { unservedStopGoPens: 1 },
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, ctxSg.hdr(ctxSg.frame + 1, 121.0), 'RDFL'),
      ctxSg.t + 20
    );
    const genericRedSg = askLocal('Devo ir às boxes?', ctxSg.t + 40);
    const stintRedSg = evaluateF1StintAdvisorForState(f1TelemetryState, ctxSg.t + 40);
    assert.match(genericRedSg, /bandeira vermelha/i);
    assert.match(genericRedSg, /asa dianteira/i);
    assert.match(genericRedSg, /1 Stop-and-Go/i);
    assert.match(stintRedSg.pit.summaryPt, /1 Stop-and-Go/i);
  });

  it('D4 — preserves minor/degraded repairable damage info when coexisting with non-repairable damage under GREEN', () => {
    // Motor 55% (não reparável) + asa dianteira 18% (reparável degradada)
    const ctxDeg = seedScenario({
      uid: 2026990331n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [22, 24, 23, 21],
      damage: { engineDamage: 55, flWing: 18 },
    });
    const rDeg = askLocal('Devo ir às boxes?', ctxDeg.t);
    const stintDeg = evaluateF1StintAdvisorForState(f1TelemetryState, ctxDeg.t);
    assert.equal(stintDeg.pit.decision, 'CONTINUE_STINT');
    assert.match(rDeg, /motor.*55%|55%.*motor/i);
    assert.match(rDeg, /não é reparável nas boxes/i);
    assert.match(rDeg, /asa dianteira.*18%|18%.*asa dianteira/i);
    assert.match(stintDeg.pit.summaryPt, /asa dianteira.*18%|18%.*asa dianteira/i);
    assert.equal(/box nesta volta|paragem urgente/i.test(rDeg), false);

    // Asa traseira 30% (não reparável) + toque ligeiro asa dianteira 10% (reparável ligeiro)
    const ctxMinor = seedScenario({
      uid: 2026990332n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 21, 22, 20],
      damage: { rearWing: 30, flWing: 10 },
    });
    const rMinor = askLocal('Devo ir às boxes?', ctxMinor.t);
    const stintMinor = evaluateF1StintAdvisorForState(f1TelemetryState, ctxMinor.t);
    assert.equal(stintMinor.pit.decision, 'CONTINUE_STINT');
    assert.match(rMinor, /30%/);
    assert.match(rMinor, /não é reparável nas boxes/i);
    assert.match(rMinor, /asa dianteira.*10%|10%.*asa dianteira/i);
    assert.match(stintMinor.pit.summaryPt, /asa dianteira.*10%|10%.*asa dianteira/i);
  });

  it('D5 — eliminates duplicate Drive-Through mention during out-lap under VSC and GREEN', () => {
    // Out-lap sob VSC com asa crítica (60%) + 1 Drive-Through -> exatamente 1 ocorrência de Drive-Through
    const ctxCrit = seedScenario({
      uid: 2026990341n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 0,
      driverStatus: 3, // OUT_LAP
      tyresWear: [10, 10, 10, 10],
      damage: { flWing: 60 },
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    const rCrit = askLocal('Devo ir às boxes?', ctxCrit.t);
    const stintCrit = evaluateF1StintAdvisorForState(f1TelemetryState, ctxCrit.t);
    assert.equal(rCrit, stintCrit.pit.summaryPt);
    assert.equal((rCrit.match(/Drive-Through/gi) ?? []).length, 1, `Expected single Drive-Through mention, got: "${rCrit}"`);
    assert.match(rCrit, /60%/);
    assert.match(rCrit, /não posso garantir/i);

    // Out-lap sob VSC sem dano crítico + 1 Drive-Through -> exatamente 1 ocorrência de Drive-Through
    const ctxNormal = seedScenario({
      uid: 2026990342n,
      safetyCarStatus: 2,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      pitStatus: 0,
      driverStatus: 3,
      tyresWear: [10, 10, 10, 10],
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    const rNormal = askLocal('Devo ir às boxes?', ctxNormal.t);
    const stintNormal = evaluateF1StintAdvisorForState(f1TelemetryState, ctxNormal.t);
    assert.equal(rNormal, stintNormal.pit.summaryPt);
    assert.equal((rNormal.match(/Drive-Through/gi) ?? []).length, 1, `Expected single Drive-Through mention, got: "${rNormal}"`);

    // Out-lap sob GREEN + 1 Drive-Through -> exatamente 1 ocorrência de Drive-Through
    const ctxGreen = seedScenario({
      uid: 2026990343n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      pitStatus: 0,
      driverStatus: 3,
      tyresWear: [10, 10, 10, 10],
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    const rGreen = askLocal('Devo ir às boxes?', ctxGreen.t);
    const stintGreen = evaluateF1StintAdvisorForState(f1TelemetryState, ctxGreen.t);
    assert.equal((rGreen.match(/Drive-Through/gi) ?? []).length, 1, `Expected single Drive-Through mention, got: "${rGreen}"`);
    assert.equal(
      (stintGreen.pit.summaryPt.match(/Drive-Through/gi) ?? []).length,
      1,
      `Expected single Drive-Through mention in STINT, got: "${stintGreen.pit.summaryPt}"`
    );
  });

  it('D6 — reports only the actually invalidated telemetry domains after Flashback and preserves post-Flashback terminal & critical damage', () => {
    // 1. Apenas CarDamage invalidado (Session + LapData já chegaram pós-Flashback, com Drive-Through fresco)
    const c1 = seedScenario({
      uid: 2026990351n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 20, 20, 20],
      damage: { flWing: 60 },
      lapPenalties: { unservedDriveThroughPens: 1 },
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, c1.hdr(c1.frame + 1, 121.0), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.0,
      }),
      c1.t + 20
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, c1.hdr(c1.frame + 2, 121.1), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      c1.t + 40
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, c1.hdr(c1.frame + 3, 121.2), [
        {
          carIndex: 0,
          carPosition: 7,
          currentLapNum: 8,
          pitStatus: 0,
          driverStatus: 4,
          unservedDriveThroughPens: 1,
        },
      ]),
      c1.t + 60
    );
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, true);
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, false);

    const rCarDmgOnly = askLocal('Devo ir às boxes?', c1.t + 80);
    const stintCarDmgOnly = evaluateF1StintAdvisorForState(f1TelemetryState, c1.t + 80);
    assert.equal(stintCarDmgOnly.pit.decision, 'INSUFFICIENT_DATA');
    assert.match(rCarDmgOnly, /integridade do carro/i);
    assert.equal(/dados de voltas|direção de corrida/i.test(rCarDmgOnly), false, `Must only name car damage, got: "${rCarDmgOnly}"`);
    assert.equal(/60%|asa dianteira/i.test(rCarDmgOnly), false, 'Must never reuse pre-Flashback damage');
    assert.match(rCarDmgOnly, /1 Drive-Through/i);
    assert.match(stintCarDmgOnly.pit.summaryPt, /integridade do carro/i);
    assert.equal(/dados de voltas|direção de corrida/i.test(stintCarDmgOnly.pit.summaryPt), false);
    assert.match(stintCarDmgOnly.pit.summaryPt, /1 Drive-Through/i);

    // 2. Apenas LapData invalidado (Session + CarDamage já chegaram pós-Flashback)
    const c2 = seedScenario({
      uid: 2026990352n,
      safetyCarStatus: 0,
      marshalZones: GREEN_ZONES,
      vehicleFiaFlags: 1,
      tyresWear: [20, 20, 20, 20],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, c2.hdr(c2.frame + 1, 121.0), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.0,
      }),
      c2.t + 20
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, c2.hdr(c2.frame + 2, 121.1), {
        sessionType: 15,
        totalLaps: 17,
        safetyCarStatus: 0,
        marshalZones: GREEN_ZONES,
        numRedFlagPeriods: 0,
      }),
      c2.t + 40
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, c2.hdr(c2.frame + 3, 121.2), {
        tyresWear: [20, 20, 20, 20],
      }),
      c2.t + 60
    );
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, true);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, false);

    const rLapOnly = askLocal('Devo ir às boxes?', c2.t + 80);
    const stintLapOnly = evaluateF1StintAdvisorForState(f1TelemetryState, c2.t + 80);
    assert.equal(stintLapOnly.pit.decision, 'INSUFFICIENT_DATA');
    assert.match(rLapOnly, /voltas/i);
    assert.equal(/integridade do carro|direção de corrida/i.test(rLapOnly), false, `Must only name lap data, got: "${rLapOnly}"`);
    assert.match(stintLapOnly.pit.summaryPt, /voltas/i);
    assert.equal(/integridade do carro|direção de corrida/i.test(stintLapOnly.pit.summaryPt), false);

    // 2b. Apenas LapData invalidado + dano crítico reparável pós-Flashback (asa dianteira 60%)
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, c2.hdr(c2.frame + 4, 121.3), {
        tyresWear: [20, 20, 20, 20],
        flWing: 60,
      }),
      c2.t + 100
    );
    const rLapOnlyCrit = askLocal('Devo ir às boxes?', c2.t + 120);
    const stintLapOnlyCrit = evaluateF1StintAdvisorForState(f1TelemetryState, c2.t + 120);
    assert.equal(stintLapOnlyCrit.pit.decision, 'URGENT_BOX');
    assert.match(rLapOnlyCrit, /voltas/i);
    assert.match(rLapOnlyCrit, /risco crítico/i);
    assert.equal(/direção de corrida/i.test(rLapOnlyCrit), false, `Race state is not invalidated, got: "${rLapOnlyCrit}"`);
    assert.equal(/direção de corrida/i.test(stintLapOnlyCrit.pit.summaryPt), false);

    // 2c. Apenas LapData invalidado + falha terminal pós-Flashback (engineBlown = 1)
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, c2.hdr(c2.frame + 5, 121.4), {
        tyresWear: [20, 20, 20, 20],
        engineBlown: 1,
      }),
      c2.t + 140
    );
    const rLapOnlyTerm = askLocal('Devo ir às boxes?', c2.t + 160);
    const rLapOnlyTermExplicit = askLocal('Compensa parar durante o Safety Car?', c2.t + 160);
    const stintLapOnlyTerm = evaluateF1StintAdvisorForState(f1TelemetryState, c2.t + 160);
    assert.equal(rLapOnlyTerm, rLapOnlyTermExplicit);
    assert.match(rLapOnlyTerm, /Falha terminal confirmada/i);
    assert.match(stintLapOnlyTerm.pit.summaryPt, /Falha terminal confirmada/i);

    // 3. Apenas raceStateInvalidatedByFlashback + falha terminal pós-Flashback (engineSeized = 1)
    const c3 = seedScenario({
      uid: 2026990353n,
      safetyCarStatus: 1,
      marshalZones: NEUTRAL_ZONES,
      vehicleFiaFlags: 0,
      tyresWear: [20, 20, 20, 20],
    });
    processF1UdpPacketBuffer(
      buildEventPacket(2026, c3.hdr(c3.frame + 1, 121.0), 'FLBK', {
        flashbackFrameIdentifier: 120,
        flashbackSessionTime: 100.0,
      }),
      c3.t + 20
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, c3.hdr(c3.frame + 2, 121.1), [
        { carIndex: 0, carPosition: 7, currentLapNum: 8, pitStatus: 0, driverStatus: 4 },
      ]),
      c3.t + 40
    );
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(2026, c3.hdr(c3.frame + 3, 121.2), {
        tyresWear: [20, 20, 20, 20],
        engineSeized: 1,
      }),
      c3.t + 60
    );
    assert.equal(f1TelemetryState.raceStateInvalidatedByFlashback, true);
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, false);
    assert.equal(f1TelemetryState.carDamageInvalidatedByFlashback, false);
    const rRcOnlyTerm = askLocal('Devo ir às boxes?', c3.t + 80);
    const stintRcOnlyTerm = evaluateF1StintAdvisorForState(f1TelemetryState, c3.t + 80);
    assert.match(rRcOnlyTerm, /motor gripou|Falha terminal/i);
    assert.match(stintRcOnlyTerm.pit.summaryPt, /motor gripado|Falha terminal/i);
  });
});
