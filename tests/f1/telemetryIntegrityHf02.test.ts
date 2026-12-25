/**
 * STARK TELEMETRY INTEGRITY — HF02 Regression & Behavioral Test Suite (A–N).
 *
 * NOTE ON FIXTURE PROVENANCE:
 * Synthetic UDP 2026 packets built via `udpPacketBuilder.ts` remain
 * `SYNTHETIC — INFERRED_UNVERIFIED` and MUST NOT be presented as authentic
 * live EA Sports F1 25 captures. Real Windows 11 / PowerShell 5.1 / WPF
 * execution and live race validation remain mandatory on Windows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  F1_CATEGORY_DEFAULT_MAX_AGE_MS,
  buildF1TelemetryApiSnapshot,
  f1TelemetryState,
  matchF1RadioLocalQuery,
  parseF1RequestedStandingsTarget,
  popNextValidF1VoiceAlert,
  processF1UdpPacketBuffer,
  resetF1SessionTelemetryState,
  setF1TelemetryDiagnosticsEnabled,
} from '../../src/server/f1TelemetryEngine.ts';
import { buildReadOnlyF1OverlayTelemetrySnapshot } from '../../src/server/f1OverlayEngine.ts';
import {
  buildLiveF1FreshContextBlockForLlm,
  evaluateF1VisionToolGate,
  guardF1StrategicLlmReply,
} from '../../src/server/commandOrchestrationEngine.ts';
import {
  buildCarDamagePacket,
  buildCarStatusPacket,
  buildCarTelemetryPacket,
  buildEventPacket,
  buildFinalClassificationPacket,
  buildLapDataPacket,
  buildMotionPacket,
  buildParticipantsPacket,
  buildSessionPacket,
  type CarDamageInput,
  type F1HeaderOptions,
  type LapCarInput,
  type SupportedF1Format,
} from './fixtures/udpPacketBuilder.ts';
import { getIndependentUdpLayout } from './fixtures/officialUdpLayouts.ts';
import {
  isF1TelemetryPartiallyStale,
  isF1TelemetryStale,
  resolveF1FaultsDisplayLabel,
  resolveF1SpeedGearRpmDisplay,
  resolveF1TyreCornerVisual,
  resolveF1UdpStatusBadge,
  type F1ClientTelemetryData,
} from '../../src/components/F1TelemetryHudPanel';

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

interface ExtendedLapInput extends LapCarInput {
  unservedDriveThroughPens?: number;
  unservedStopGoPens?: number;
  pitStopShouldServePen?: number;
  safetyCarDeltaSec?: number;
  deltaToRaceLeaderSec?: number;
}

interface ExtendedCarDamageInput extends CarDamageInput {
  drsFault?: number;
  ersFault?: number;
  engineDamage?: number;
  gearBoxDamage?: number;
  engineBlown?: number;
  engineSeized?: number;
}

function buildExtendedCarDamagePacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  playerData: ExtendedCarDamageInput = {}
): Buffer {
  const buf = buildCarDamagePacket(format, header, playerData);
  const layout = getIndependentUdpLayout(format);
  const stride = playerData.strideOverride ?? layout.carDamage.stride;
  const playerIdx = header.playerCarIndex ?? 0;
  const base = layout.headerSize + playerIdx * stride;
  if (stride >= 46) {
    if (playerData.drsFault !== undefined) {
      buf.writeUInt8(playerData.drsFault, base + 34);
    }
    if (playerData.ersFault !== undefined) {
      buf.writeUInt8(playerData.ersFault, base + 35);
    }
    if (playerData.gearBoxDamage !== undefined) {
      buf.writeUInt8(playerData.gearBoxDamage, base + 36);
    }
    if (playerData.engineDamage !== undefined) {
      buf.writeUInt8(playerData.engineDamage, base + 37);
    }
    if (playerData.engineBlown !== undefined) {
      buf.writeUInt8(playerData.engineBlown, base + 44);
    }
    if (playerData.engineSeized !== undefined) {
      buf.writeUInt8(playerData.engineSeized, base + 45);
    }
  }
  return buf;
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
    if (car.deltaToRaceLeaderSec !== undefined && l.stride >= 57) {
      const totalMs = Math.max(0, Math.round(car.deltaToRaceLeaderSec * 1000));
      const minutes = Math.floor(totalMs / 60000);
      const msPart = totalMs % 60000;
      buf.writeUInt16LE(msPart, base + 17);
      buf.writeUInt8(minutes, base + 19);
    }
    if (car.unservedDriveThroughPens !== undefined) {
      buf.writeUInt8(car.unservedDriveThroughPens, base + l.carPositionOffset + 9);
    }
    if (car.unservedStopGoPens !== undefined) {
      buf.writeUInt8(car.unservedStopGoPens, base + l.carPositionOffset + 10);
    }
    if (car.pitStopShouldServePen !== undefined) {
      buf.writeUInt8(car.pitStopShouldServePen, base + l.carPositionOffset + 19);
    }
    if (car.safetyCarDeltaSec !== undefined && l.stride >= 57) {
      buf.writeFloatLE(car.safetyCarDeltaSec, base + 28);
    }
  }
  return buf;
}

function drainAlerts(nowMs: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < 30; i++) {
    const msg = popNextValidF1VoiceAlert(nowMs);
    if (!msg) break;
    out.push(msg.text);
  }
  return out;
}

function seedRace24Cars(opts: {
  sessionUID?: bigint;
  nowMs?: number;
  frame?: number;
  safetyCarStatus?: number;
  playerCarIdx?: number;
  playerPos?: number;
  playerLap?: number;
  speedKmh?: number;
  gear?: number;
  engineRpm?: number;
  pitStatus?: number;
  frontLeftWingDamage?: number;
  frontRightWingDamage?: number;
  rearWingDamage?: number;
  engineDamage?: number;
  unservedDriveThroughPens?: number;
  unservedStopGoPens?: number;
  retiredCarIndices?: number[];
  omitParticipantNameForIdx?: number[];
  activeCarCount?: number;
  safetyCarDeltaSec?: number;
  populateRaceLeaderDeltas?: boolean;
}) {
  const uid = opts.sessionUID ?? 202604010001n;
  const nowMs = opts.nowMs ?? 9_000_000;
  const frame = opts.frame ?? 120;
  const playerCarIdx = opts.playerCarIdx ?? 0;
  const playerPos = opts.playerPos ?? 17;
  const playerLap = opts.playerLap ?? 3;
  const totalCars = opts.activeCarCount ?? 22;
  const retiredSet = new Set(opts.retiredCarIndices ?? []);
  const omitNameSet = new Set(opts.omitParticipantNameForIdx ?? []);

  resetF1SessionTelemetryState();
  setF1TelemetryDiagnosticsEnabled(true);

  const driverNames = [
    'Verstappen',
    'Norris',
    'Leclerc',
    'Piastri',
    'Hamilton',
    'Russell',
    'Sainz',
    'Alonso',
    'Gasly',
    'Ocon',
    'Albon',
    'Tsunoda',
    'Stroll',
    'Hulkenberg',
    'Lawson',
    'Bearman',
    'Bortoleto',
    'Hadjar',
    'Antonelli',
    'Doohan',
    'Bottas',
    'Zhou',
    'Colapinto',
    'Perez',
  ];

  // Map positions 1..totalCars placing player at playerPos
  const posByCarIdx = new Map<number, number>();
  posByCarIdx.set(playerCarIdx, playerPos);
  let nextPos = 1;
  for (let i = 0; i < totalCars; i++) {
    if (i === playerCarIdx) continue;
    if (nextPos === playerPos) nextPos++;
    posByCarIdx.set(i, nextPos++);
  }

  const hdr = {
    sessionUID: uid,
    frameIdentifier: frame,
    overallFrameIdentifier: frame,
    playerCarIndex: playerCarIdx,
    sessionTime: frame * 0.1,
  };

  processF1UdpPacketBuffer(
    buildSessionPacket(2026, hdr, {
      sessionType: 15,
      trackId: 42,
      trackLengthM: 5200,
      totalLaps: 14,
      safetyCarStatus: opts.safetyCarStatus ?? 0,
      marshalZones:
        (opts.safetyCarStatus ?? 0) === 0 ? GREEN_ZONES : NEUTRAL_ZONES,
    }),
    nowMs
  );

  const participants = [];
  for (let i = 0; i < totalCars; i++) {
    const pos = posByCarIdx.get(i) ?? i + 1;
    participants.push({
      carIndex: i,
      driverId: i + 1,
      teamId: i % 11,
      raceNumber: i + 1,
      name: omitNameSet.has(i) ? '' : driverNames[pos - 1] ?? `Driver${pos}`,
      yourTelemetry: 1,
      showOnlineNames: omitNameSet.has(i) ? 0 : 1,
    });
  }
  processF1UdpPacketBuffer(
    buildParticipantsPacket(2026, hdr, participants, totalCars),
    nowMs + 5
  );

  const lapCars: ExtendedLapInput[] = [];
  for (let i = 0; i < totalCars; i++) {
    const pos = posByCarIdx.get(i) ?? i + 1;
    const isPlayer = i === playerCarIdx;
    const isRet = retiredSet.has(i);
    lapCars.push({
      carIndex: i,
      carPosition: pos,
      currentLapNum: playerLap,
      lapDistance: Math.max(100, 4500 - pos * 120),
      totalDistance: playerLap * 5200 - pos * 120,
      pitStatus: isPlayer ? (opts.pitStatus ?? 0) : 0,
      driverStatus: 4,
      resultStatus: isRet ? 4 : 2,
      safetyCarDeltaSec: opts.safetyCarDeltaSec,
      deltaToRaceLeaderSec: opts.populateRaceLeaderDeltas
        ? pos === 1
          ? 0
          : (pos - 1) * 3.0
        : undefined,
      unservedDriveThroughPens: isPlayer
        ? (opts.unservedDriveThroughPens ?? 0)
        : 0,
      unservedStopGoPens: isPlayer ? (opts.unservedStopGoPens ?? 0) : 0,
    });
  }
  for (let i = totalCars; i < 24; i++) {
    lapCars.push({
      carIndex: i,
      carPosition: 0,
      currentLapNum: 0,
      lapDistance: 0,
      totalDistance: 0,
      pitStatus: 0,
      driverStatus: 0,
      resultStatus: 0, // INVALID / empty slot in 24-slot 2026 packet
    });
  }
  processF1UdpPacketBuffer(
    buildExtendedLapDataPacket(2026, hdr, lapCars),
    nowMs + 10
  );

  const motionCars = [];
  for (let i = 0; i < totalCars; i++) {
    const pos = posByCarIdx.get(i) ?? i + 1;
    motionCars.push({
      carIndex: i,
      x: 100 + pos * 18,
      y: 0,
      z: -50 + pos * 12,
    });
  }
  processF1UdpPacketBuffer(
    buildMotionPacket(2026, hdr, motionCars),
    nowMs + 12
  );

  processF1UdpPacketBuffer(
    buildCarTelemetryPacket(2026, hdr, {
      speedKmh: opts.speedKmh ?? 166,
      gear: opts.gear ?? 5,
      engineRpm: opts.engineRpm ?? 9400,
      drs: 0,
      engineTempC: 98,
    }),
    nowMs + 14
  );

  processF1UdpPacketBuffer(
    buildCarStatusPacket(2026, hdr, {
      fuelInTank: 21.6,
      fuelRemainingLaps: 12.4,
      fuelMix: 1,
      ersStoreEnergy: 2_800_000,
      ersDeployMode: 1,
      visualTyreCompound: 17,
      tyresAgeLaps: 2,
      drsAllowed: 0,
      vehicleFiaFlags: (opts.safetyCarStatus ?? 0) > 0 ? 3 : 1,
    }),
    nowMs + 16
  );

  processF1UdpPacketBuffer(
    buildExtendedCarDamagePacket(2026, hdr, {
      tyresWear: [12, 12, 14, 14],
      flWing: opts.frontLeftWingDamage ?? 0,
      frWing: opts.frontRightWingDamage ?? 0,
      rearWing: opts.rearWingDamage ?? 0,
      engineDamage: opts.engineDamage ?? 0,
    }),
    nowMs + 18
  );

  return { uid, nowMs: nowMs + 20, frame, playerCarIdx, posByCarIdx };
}

describe('STARK TELEMETRY INTEGRITY — HF02 (A–N)', () => {
  it('A & B — verifies static PowerShell 5.1 safety of ResolveRaceControlVisual across all Race Control states and runs real PS 5.1 matrix on Windows', (t) => {
    const workerPath = path.resolve(
      process.cwd(),
      'src',
      'server',
      'workers',
      'f1OverlayWorker.ps1'
    );
    const ps1 = fs.readFileSync(workerPath, 'utf8');

    // Static anti-pattern guard: NO bare statement keywords directly inside grouping parens (...)
    // which compile cleanly in PS 5.1 but throw CommandNotFoundException at runtime.
    const invalidGroupingRe = /\((if|switch|foreach|for|while|try)\s*(\(|\{)/g;
    const matches = [...ps1.matchAll(invalidGroupingRe)];
    assert.equal(
      matches.length,
      0,
      `Found invalid PowerShell 5.1 grouping-paren statement expression(s): ${matches
        .map((m) => m[0])
        .join(', ')}`
    );

    // Must use precomputed $deltaPrefix for FULL_SAFETY_CAR, VIRTUAL_SAFETY_CAR, and VSC_ENDING
    assert.match(ps1, /\$deltaPrefix\s*=\s*if\s*\(\$deltaStr\)/);
    assert.match(ps1, /"FULL_SAFETY_CAR"[\s\S]{0,220}\$\{deltaPrefix\}ATAQUE BLOQUEADO/);
    assert.match(ps1, /"VIRTUAL_SAFETY_CAR"[\s\S]{0,220}\$\{deltaPrefix\}RESPEITAR DELTA VSC/);
    assert.match(ps1, /"VSC_ENDING"[\s\S]{0,220}\$\{deltaPrefix\}AGUARDA BANDEIRA VERDE/);

    // Must explicitly gate speed/gear/RPM on availability flags so stale != 0 KM/H · MN · 0 RPM
    assert.match(ps1, /GetJsonProp \$msg "carTelemetryAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "speedAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "gearAvailable"/);
    assert.match(ps1, /GetJsonProp \$msg "rpmAvailable"/);
    assert.match(ps1, /"-- KM\/H"/);
    assert.match(ps1, /"M-"/);
    assert.match(ps1, /"---- RPM"/);

    // D4 & D8 static contract checks on f1OverlayWorker.ps1:
    // - InvariantCulture for delta formatting (decimal-comma locales like pt-PT must emit +1.25s, not +1,25s)
    // - GetTyreCornerVisual neutral slate when $wearAvail = $false (no green #34D399 fake 0% healthy tyre)
    // - "--%" tyre wear text & persisted $script:lastWearAvailable for resize safety
    assert.match(ps1, /\[System\.Globalization\.CultureInfo\]::InvariantCulture/);
    assert.match(ps1, /function GetTyreCornerVisual\(\[int\]\$wear, \$dmgObj, \[bool\]\$dmgAvail, \[bool\]\$wearAvail = \$true\)/);
    assert.match(ps1, /if \(-not \$wearAvail\)[\s\S]{0,220}#64748B/);
    assert.match(ps1, /\$script:lastWearAvailable/);
    assert.match(ps1, /DESG \$wearPctStr/);

    // HF02-REV02 Defeito #1: Extração integral e validação de contratos das funções PS 5.1
    // executam SEMPRE (também em Linux); apenas o spawn de powershell.exe depende de Windows.
    const startIdx = ps1.indexOf('function ResolveRaceControlVisual(');
    const endIdx = ps1.indexOf('function GetDamagePalette(', startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, 'Could not locate ResolveRaceControlVisual');
    const fnBody = ps1.slice(startIdx, endIdx);
    assert.match(fnBody, /Label\s*=\s*"\$WORD_SESSAO INATIVA"/);
    assert.match(fnBody, /Label\s*=\s*"SAFETY CAR EM PISTA"/);
    assert.match(fnBody, /Label\s*=\s*"VIRTUAL SAFETY CAR"/);
    assert.match(fnBody, /Label\s*=\s*"SAFETY CAR A RECOLHER"/);
    assert.match(fnBody, /Label\s*=\s*"VSC A TERMINAR"/);
    assert.match(fnBody, /Label\s*=\s*"RELARGADA IMINENTE"/);
    assert.match(fnBody, /Label\s*=\s*"BANDEIRA AMARELA LOCAL"/);
    assert.match(fnBody, /Label\s*=\s*"BANDEIRA VERMELHA"/);
    assert.match(fnBody, /Label\s*=\s*"BANDEIRA VERDE"/);
    assert.match(fnBody, /Label\s*=\s*"VOLTA DE \$WORD_FORMACAO"/);
    assert.match(fnBody, /Label\s*=\s*"\$WORD_SESSAO TERMINADA"/);
    assert.match(fnBody, /Label\s*=\s*"RACE CONTROL DESCONHECIDO"/);

    const tyreStartIdx = ps1.indexOf('function GetTyreCornerVisual(');
    const tyreEndIdx = ps1.indexOf('function TyreTempColorHex(', tyreStartIdx);
    assert.ok(tyreStartIdx > 0 && tyreEndIdx > tyreStartIdx, 'Could not locate GetTyreCornerVisual');
    const tyreFnBody = ps1.slice(tyreStartIdx, tyreEndIdx);
    assert.match(tyreFnBody, /Stroke\s*=\s*"#475569"/);
    assert.match(tyreFnBody, /Fill\s*=\s*"#1E293B"/);
    assert.match(tyreFnBody, /WearColor\s*=\s*"#94A3B8"/);
    assert.match(tyreFnBody, /DmgColor\s*=/);
    assert.doesNotMatch(tyreFnBody, /\bBarHex\b/);
    assert.doesNotMatch(tyreFnBody, /function TyreTempColorHex\(/);
    assert.doesNotMatch(tyreFnBody, /function RefreshProportionalMeters\(/);

    const harness = `
$ErrorActionPreference = 'Stop'
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('pt-PT')
$SYM_DOT = [char]0x00B7
$SYM_C_CED = [char]0x00C7
$SYM_A_TILDE = [char]0x00C3
$WORD_SESSAO = 'SESSAO'
$WORD_FORMACAO = 'FORMACAO'
$WORD_TRAVOES = 'TRAVOES'
${fnBody}
${tyreFnBody}
$states = @(
  'GREEN','FULL_SAFETY_CAR','VIRTUAL_SAFETY_CAR','SAFETY_CAR_RETURNING',
  'VSC_ENDING','RESTART_PENDING','YELLOW_LOCAL','RED_FLAG',
  'FORMATION_LAP','SESSION_TERMINAL','SESSION_INACTIVE','UNKNOWN'
)
$deltas = @($null, -0.45, 0.0, 1.25)
$stales = @($false, $true)
$count = 0
foreach ($st in $states) {
  foreach ($d in $deltas) {
    foreach ($isSt in $stales) {
      $r = ResolveRaceControlVisual $st $d $true $isSt
      if ([string]::IsNullOrWhiteSpace($r.Label) -or [string]::IsNullOrWhiteSpace($r.Sub)) {
        throw "Empty visual for $st"
      }
      if ($isSt -and ($r.Sub -notlike '*DADOS DESATUALIZADOS*')) {
        throw "Expected DADOS DESATUALIZADOS in Sub for stale $st, got: $($r.Sub)"
      }
      if ((-not $isSt) -and ($r.Sub -like '*DADOS DESATUALIZADOS*')) {
        throw "Unexpected DADOS DESATUALIZADOS in Sub for fresh $st, got: $($r.Sub)"
      }
      if ($st -eq 'FULL_SAFETY_CAR') {
        if ($r.Label -ne 'SAFETY CAR EM PISTA') { throw "Bad SC label: $($r.Label)" }
        if ($r.Sub -notlike '*ATAQUE BLOQUEADO*') { throw "Bad SC sub: $($r.Sub)" }
      } elseif ($st -eq 'VIRTUAL_SAFETY_CAR') {
        if ($r.Label -ne 'VIRTUAL SAFETY CAR') { throw "Bad VSC label: $($r.Label)" }
        if ($r.Sub -notlike '*RESPEITAR DELTA VSC*') { throw "Bad VSC sub: $($r.Sub)" }
      } elseif ($st -eq 'VSC_ENDING') {
        if ($r.Label -ne 'VSC A TERMINAR') { throw "Bad VSC_ENDING label: $($r.Label)" }
        if ($r.Sub -notlike '*AGUARDA BANDEIRA VERDE*') { throw "Bad VSC_ENDING sub: $($r.Sub)" }
      } elseif ($st -eq 'SAFETY_CAR_RETURNING') {
        if ($r.Label -ne 'SAFETY CAR A RECOLHER') { throw "Bad SC_RET label: $($r.Label)" }
        if ($r.Sub -notlike '*PREPARA RELARGADA*') { throw "Bad SC_RET sub: $($r.Sub)" }
      } elseif ($st -eq 'RESTART_PENDING') {
        if ($r.Label -ne 'RELARGADA IMINENTE') { throw "Bad RESTART_PENDING label: $($r.Label)" }
        if ($r.Sub -notlike '*AGUARDA BANDEIRA VERDE*') { throw "Bad RESTART_PENDING sub: $($r.Sub)" }
      } elseif ($st -eq 'YELLOW_LOCAL') {
        if ($r.Label -ne 'BANDEIRA AMARELA LOCAL') { throw "Bad YELLOW_LOCAL label: $($r.Label)" }
      } elseif ($st -eq 'GREEN') {
        if ($r.Label -ne 'BANDEIRA VERDE') { throw "Bad GREEN label: $($r.Label)" }
        if ((-not $isSt) -and ($r.Sub -ne 'CORRIDA EM REGIME NORMAL')) { throw "Bad GREEN sub: $($r.Sub)" }
      } elseif ($st -eq 'RED_FLAG') {
        if ($r.Label -ne 'BANDEIRA VERMELHA') { throw "Bad RED_FLAG label: $($r.Label)" }
        if ($r.Sub -notlike '*SESSAO INTERROMPIDA*') { throw "Bad RED_FLAG sub: $($r.Sub)" }
      } elseif ($st -eq 'FORMATION_LAP') {
        if ($r.Label -ne 'VOLTA DE FORMACAO') { throw "Bad FORMATION_LAP label: $($r.Label)" }
      } elseif ($st -eq 'SESSION_TERMINAL') {
        if ($r.Label -ne 'SESSAO TERMINADA') { throw "Bad SESSION_TERMINAL label: $($r.Label)" }
        if ($r.Sub -notlike '*BANDEIRA DE XADREZ*') { throw "Bad SESSION_TERMINAL sub: $($r.Sub)" }
      } elseif ($st -eq 'SESSION_INACTIVE') {
        if ($r.Label -ne 'SESSAO INATIVA') { throw "Bad SESSION_INACTIVE label: $($r.Label)" }
      } elseif ($st -eq 'UNKNOWN') {
        if ($r.Label -ne 'RACE CONTROL DESCONHECIDO') { throw "Bad UNKNOWN label: $($r.Label)" }
      }
      if ($st -in @('FULL_SAFETY_CAR','VIRTUAL_SAFETY_CAR','VSC_ENDING')) {
        if ($null -eq $d) {
          if ($r.Sub -match 'DELTA [+-][0-9]') { throw "Unexpected DELTA for null delta on $($st): $($r.Sub)" }
        } elseif ($d -eq 1.25) {
          if ($r.Sub -notlike '*DELTA +1.25s*') { throw "Expected InvariantCulture DELTA +1.25s on $st, got: $($r.Sub)" }
        } elseif ($d -eq -0.45) {
          if ($r.Sub -notlike '*DELTA -0.45s*') { throw "Expected InvariantCulture DELTA -0.45s on $st, got: $($r.Sub)" }
        } elseif ($d -eq 0.0) {
          if ($r.Sub -notlike '*DELTA +0.00s*') { throw "Expected InvariantCulture DELTA +0.00s on $st, got: $($r.Sub)" }
        }
      }
      $count++
    }
  }
}
$rInactive = ResolveRaceControlVisual 'UNKNOWN' $null $false $false
if ($rInactive.Label -ne 'SESSAO INATIVA') { throw "Bad inactive label: $($rInactive.Label)" }
if ($rInactive.Sub -notlike '*UDP 20777*AGUARDANDO TELEMETRIA*') { throw "Bad inactive sub: $($rInactive.Sub)" }
$tyreUnavail = GetTyreCornerVisual 0 $null $false $false
foreach ($k in @('Stroke','Fill','WearColor','DmgColor')) {
  if (-not $tyreUnavail.ContainsKey($k)) { throw "Missing key $k on GetTyreCornerVisual" }
}
if ($tyreUnavail.Stroke -ne '#475569') { throw "Expected neutral Stroke #475569 when wearAvail=false & dmgVal<0, got $($tyreUnavail.Stroke)" }
if ($tyreUnavail.Fill -ne '#1E293B') { throw "Expected neutral Fill #1E293B when wearAvail=false, got $($tyreUnavail.Fill)" }
if ($tyreUnavail.WearColor -ne '#94A3B8') { throw "Expected neutral WearColor #94A3B8 when wearAvail=false, got $($tyreUnavail.WearColor)" }
if ($tyreUnavail.DmgColor -ne '#64748B') { throw "Expected neutral DmgColor #64748B when dmgAvail=false, got $($tyreUnavail.DmgColor)" }
$tyreFreshZero = GetTyreCornerVisual 0 $null $false $true
if ($tyreFreshZero.Stroke -ne '#34D399') { throw "Expected green Stroke #34D399 when wearAvail=true and 0%, got $($tyreFreshZero.Stroke)" }
if ($tyreFreshZero.Fill -ne '#062D24') { throw "Expected green Fill #062D24 when wearAvail=true and 0%, got $($tyreFreshZero.Fill)" }
if ($tyreFreshZero.WearColor -ne '#34D399') { throw "Expected green WearColor #34D399 when wearAvail=true and 0%, got $($tyreFreshZero.WearColor)" }
$tyreDmgNoWear = GetTyreCornerVisual 0 40 $true $false
if ($tyreDmgNoWear.Stroke -ne '#FB923C') { throw "Expected orange Stroke #FB923C when dmg=40 & wearAvail=false, got $($tyreDmgNoWear.Stroke)" }
if ($tyreDmgNoWear.WearColor -ne '#94A3B8') { throw "Expected neutral WearColor #94A3B8 when dmg=40 & wearAvail=false, got $($tyreDmgNoWear.WearColor)" }
Write-Output "PS51_MATRIX_OK:$count"
`;
    assert.doesNotMatch(harness, /\.BarHex\b/);
    assert.match(harness, /SAFETY CAR EM PISTA/);
    assert.match(harness, /VIRTUAL SAFETY CAR/);
    assert.match(harness, /SAFETY CAR A RECOLHER/);
    assert.match(harness, /SESSAO INATIVA/);
    assert.match(harness, /#475569/);

    // Functional execution in real Windows PowerShell 5.1 when running on Windows
    const psExe = process.platform === 'win32' ? 'powershell.exe' : null;
    if (!psExe) {
      t.diagnostic('WINDOWS POWERSHELL 5.1 VALIDATION PENDING');
      return;
    }

    const run = spawnSync(
      psExe,
      ['-NoProfile', '-NonInteractive', '-Command', harness],
      { encoding: 'utf8', timeout: 15000 }
    );
    assert.equal(
      run.status,
      0,
      `Windows PowerShell 5.1 ResolveRaceControlVisual/GetTyreCornerVisual matrix failed: ${run.stderr || run.stdout}`
    );
    assert.match(run.stdout, /PS51_MATRIX_OK:96/);
  });

  it('B & C — maintains intact overlay & HUD snapshots across FULL_SAFETY_CAR, VIRTUAL_SAFETY_CAR, Flashback, SC returning, and GREEN', () => {
    // 1. FULL_SAFETY_CAR active (22/24 cars, 166 km/h, P17)
    const s1 = seedRace24Cars({
      safetyCarStatus: 1,
      playerPos: 17,
      speedKmh: 166,
      gear: 5,
      engineRpm: 9400,
      safetyCarDeltaSec: 0.42,
      activeCarCount: 22,
    });
    const ovSc = buildReadOnlyF1OverlayTelemetrySnapshot(s1.nowMs);
    const apiSc = buildF1TelemetryApiSnapshot(s1.nowMs);
    assert.equal(ovSc.raceControlState, 'FULL_SAFETY_CAR');
    assert.equal(apiSc.raceControlState, 'FULL_SAFETY_CAR');
    assert.equal(ovSc.position, 17);
    assert.equal(ovSc.speedKmh, 166);
    assert.equal(ovSc.speedAvailable, true);
    assert.equal(ovSc.cars.length, 22);
    assert.equal(ovSc.dataStale, false);
    assert.equal(ovSc.mapMeta.trackName, 'Circuito #42');

    // 2. VIRTUAL_SAFETY_CAR active
    const tVsc = s1.nowMs + 400;
    const hdrVsc = {
      sessionUID: s1.uid,
      frameIdentifier: s1.frame + 5,
      overallFrameIdentifier: s1.frame + 5,
      playerCarIndex: s1.playerCarIdx,
      sessionTime: (s1.frame + 5) * 0.1,
    };
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdrVsc, {
        sessionType: 15,
        trackId: 42,
        trackLengthM: 5200,
        totalLaps: 14,
        safetyCarStatus: 2,
        marshalZones: NEUTRAL_ZONES,
      }),
      tVsc
    );
    const ovVsc = buildReadOnlyF1OverlayTelemetrySnapshot(tVsc + 10);
    assert.equal(ovVsc.raceControlState, 'VIRTUAL_SAFETY_CAR');
    assert.equal(ovVsc.speedAvailable, true);
    assert.equal(ovVsc.cars.length, 22);

    // 3. Back to FULL_SAFETY_CAR -> Flashback event -> SC returning -> GREEN
    const tSc2 = tVsc + 400;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: s1.uid,
          frameIdentifier: s1.frame + 10,
          overallFrameIdentifier: s1.frame + 10,
          playerCarIndex: s1.playerCarIdx,
          sessionTime: (s1.frame + 10) * 0.1,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
        }
      ),
      tSc2
    );

    const tFlbk = tSc2 + 200;
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        {
          sessionUID: s1.uid,
          frameIdentifier: s1.frame + 11,
          overallFrameIdentifier: s1.frame + 11,
          playerCarIndex: s1.playerCarIdx,
          sessionTime: (s1.frame + 11) * 0.1,
        },
        'FLBK',
        { flashbackFrameIdentifier: s1.frame - 10, flashbackSessionTime: 10.0 }
      ),
      tFlbk
    );

    // Immediately post-Flashback: Race Control invalidated (UNKNOWN) until fresh Session arrives
    const ovFlbk = buildReadOnlyF1OverlayTelemetrySnapshot(tFlbk + 20);
    assert.equal(ovFlbk.raceControlState, 'UNKNOWN');

    // Fresh Session restores SC, then SCAR(1,1) SC Returning, then GREEN
    const tAfterFlbk = tFlbk + 300;
    const hdrAfter = {
      sessionUID: s1.uid,
      frameIdentifier: s1.frame + 15,
      overallFrameIdentifier: s1.frame + 15,
      playerCarIndex: s1.playerCarIdx,
      sessionTime: (s1.frame + 15) * 0.1,
    };
    processF1UdpPacketBuffer(
      buildSessionPacket(2026, hdrAfter, {
        sessionType: 15,
        trackId: 42,
        trackLengthM: 5200,
        totalLaps: 14,
        safetyCarStatus: 1,
        marshalZones: NEUTRAL_ZONES,
      }),
      tAfterFlbk
    );
    assert.equal(
      buildReadOnlyF1OverlayTelemetrySnapshot(tAfterFlbk + 10).raceControlState,
      'FULL_SAFETY_CAR'
    );

    const tRet = tAfterFlbk + 300;
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        { ...hdrAfter, frameIdentifier: s1.frame + 18, overallFrameIdentifier: s1.frame + 18 },
        'SCAR',
        { safetyCarType: 1, safetyCarEventType: 1 }
      ),
      tRet
    );
    assert.equal(
      buildReadOnlyF1OverlayTelemetrySnapshot(tRet + 10).raceControlState,
      'SAFETY_CAR_RETURNING'
    );

    const tGreen = tRet + 300;
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        { ...hdrAfter, frameIdentifier: s1.frame + 21, overallFrameIdentifier: s1.frame + 21 },
        'SCAR',
        { safetyCarType: 1, safetyCarEventType: 3 }
      ),
      tGreen
    );
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { ...hdrAfter, frameIdentifier: s1.frame + 22, overallFrameIdentifier: s1.frame + 22 },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      tGreen + 10
    );
    processF1UdpPacketBuffer(
      buildCarStatusPacket(
        2026,
        { ...hdrAfter, frameIdentifier: s1.frame + 23, overallFrameIdentifier: s1.frame + 23 },
        {
          fuelInTank: 21.0,
          fuelRemainingLaps: 12.0,
          fuelMix: 1,
          ersStoreEnergy: 2_800_000,
          ersDeployMode: 1,
          visualTyreCompound: 17,
          tyresAgeLaps: 2,
          drsAllowed: 0,
          vehicleFiaFlags: 1,
        }
      ),
      tGreen + 12
    );
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(
        2026,
        { ...hdrAfter, frameIdentifier: s1.frame + 24, overallFrameIdentifier: s1.frame + 24 },
        [{ carIndex: 0, carPosition: 17, currentLapNum: 4, lapDistance: 900, resultStatus: 2 }]
      ),
      tGreen + 14
    );
    const ovGreen = buildReadOnlyF1OverlayTelemetrySnapshot(tGreen + 20);
    assert.equal(ovGreen.raceControlState, 'GREEN');
  });

  it('D, E, F & G — distinguishes legitimate 0 km/h from stale/unavailable, handles partial staleness, recovery, and HUD/Overlay parity', () => {
    // 1. Legitimate stopped car (0 km/h, neutral gear 0, 0 RPM) with FRESH CarTelemetry
    const stopped = seedRace24Cars({
      speedKmh: 0,
      gear: 0,
      engineRpm: 0,
      playerPos: 12,
    });
    const apiStopped = buildF1TelemetryApiSnapshot(stopped.nowMs);
    const ovStopped = buildReadOnlyF1OverlayTelemetrySnapshot(stopped.nowMs);
    assert.equal(apiStopped.speedAvailable, true);
    assert.equal(apiStopped.gearAvailable, true);
    assert.equal(apiStopped.rpmAvailable, true);
    assert.equal(apiStopped.speedKmh, 0);
    assert.equal(ovStopped.speedAvailable, true);
    assert.equal(ovStopped.gearAvailable, true);
    assert.equal(ovStopped.rpmAvailable, true);
    assert.equal(ovStopped.speedKmh, 0);
    assert.equal(ovStopped.dataStale, false);
    assert.equal(ovStopped.telemetryPartiallyStale, false);

    // 2. Partial staleness: CarTelemetry & Lap expire (>4.5s) while Session stays fresh
    const partialMs = stopped.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 600;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: stopped.uid,
          frameIdentifier: stopped.frame + 40,
          overallFrameIdentifier: stopped.frame + 40,
          playerCarIndex: stopped.playerCarIdx,
          sessionTime: (stopped.frame + 40) * 0.1,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
        }
      ),
      partialMs
    );
    const apiPartial = buildF1TelemetryApiSnapshot(partialMs + 10);
    const ovPartial = buildReadOnlyF1OverlayTelemetrySnapshot(partialMs + 10);
    // Parity between HUD API and Overlay snapshots:
    assert.equal(apiPartial.speedAvailable, false);
    assert.equal(ovPartial.speedAvailable, false);
    assert.equal(apiPartial.carTelemetryAvailable, false);
    assert.equal(ovPartial.carTelemetryAvailable, false);
    assert.equal(apiPartial.lapDataAvailable, false);
    assert.equal(ovPartial.lapDataAvailable, false);
    assert.equal(apiPartial.position, 0);
    assert.equal(ovPartial.position, 0);
    assert.equal(apiPartial.sessionDataAvailable, true);
    assert.equal(ovPartial.sessionDataAvailable, true);
    assert.equal(apiPartial.telemetryPartiallyStale, true);
    assert.equal(ovPartial.telemetryPartiallyStale, true);
    assert.equal(ovPartial.dataStale, false);
    // Motion also expired -> zero frozen cars reported as valid live markers
    assert.equal(ovPartial.motionAvailable, false);
    assert.equal(ovPartial.cars.length, 0);

    // 3a. Full core staleness while UDP link stays live (e.g. only Participants heartbeat arrives while all 4 core categories exceed F1_CATEGORY_DEFAULT_MAX_AGE_MS)
    const fullStaleLiveMs = partialMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 500;
    processF1UdpPacketBuffer(
      buildParticipantsPacket(
        2026,
        {
          sessionUID: stopped.uid,
          frameIdentifier: stopped.frame + 70,
          overallFrameIdentifier: stopped.frame + 70,
          playerCarIndex: stopped.playerCarIdx,
          sessionTime: (stopped.frame + 70) * 0.1,
        },
        [{ carIndex: 0, driverId: 1, teamId: 0, raceNumber: 1, name: 'Verstappen', yourTelemetry: 1, showOnlineNames: 1 }],
        1
      ),
      fullStaleLiveMs
    );
    const apiStaleLive = buildF1TelemetryApiSnapshot(fullStaleLiveMs + 10);
    const ovStaleLive = buildReadOnlyF1OverlayTelemetrySnapshot(fullStaleLiveMs + 10);
    assert.equal(apiStaleLive.dataStale, true);
    assert.equal(ovStaleLive.dataStale, true);
    assert.equal(ovStaleLive.active, true);
    assert.equal(apiStaleLive.speedAvailable, false);
    assert.equal(ovStaleLive.speedAvailable, false);
    assert.equal(ovStaleLive.position, 0);
    assert.equal(apiStaleLive.position, 0);
    assert.equal(ovStaleLive.cars.length, 0);

    // 3b. Full UDP silence (pause / Alt+Tab > 12s) -> overlay drops active and never emits false 0 km/h
    const fullSilentMs = fullStaleLiveMs + 13_000;
    const apiSilent = buildF1TelemetryApiSnapshot(fullSilentMs);
    const ovSilent = buildReadOnlyF1OverlayTelemetrySnapshot(fullSilentMs);
    assert.equal(apiSilent.dataStale, true);
    assert.equal(apiSilent.speedAvailable, false);
    assert.equal(ovSilent.active, false);
    assert.equal(ovSilent.speedAvailable, false);
    assert.equal(ovSilent.position, 0);
    assert.equal(ovSilent.cars.length, 0);

    // 4. Recovery after fresh packets return
    const recMs = fullSilentMs + 200;
    const recHdr = {
      sessionUID: stopped.uid,
      frameIdentifier: stopped.frame + 90,
      overallFrameIdentifier: stopped.frame + 90,
      playerCarIndex: stopped.playerCarIdx,
      sessionTime: (stopped.frame + 90) * 0.1,
    };
    processF1UdpPacketBuffer(
      buildCarTelemetryPacket(2026, recHdr, { speedKmh: 215, gear: 6, engineRpm: 10500 }),
      recMs
    );
    const recLapCars: ExtendedLapInput[] = [
      { carIndex: 0, carPosition: 12, currentLapNum: 4, lapDistance: 1200, resultStatus: 2 },
    ];
    for (let i = 1; i < 24; i++) {
      recLapCars.push({ carIndex: i, carPosition: 0, currentLapNum: 0, lapDistance: 0, resultStatus: 0 });
    }
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(2026, recHdr, recLapCars),
      recMs + 5
    );
    processF1UdpPacketBuffer(
      buildMotionPacket(2026, recHdr, [
        { carIndex: 0, x: 220, y: 0, z: 40 },
      ]),
      recMs + 8
    );
    const apiRec = buildF1TelemetryApiSnapshot(recMs + 20);
    const ovRec = buildReadOnlyF1OverlayTelemetrySnapshot(recMs + 20);
    assert.equal(apiRec.speedAvailable, true);
    assert.equal(ovRec.speedAvailable, true);
    assert.equal(apiRec.speedKmh, 215);
    assert.equal(ovRec.speedKmh, 215);
    assert.equal(apiRec.position, 12);
    assert.equal(ovRec.position, 12);
    assert.equal(ovRec.cars.length, 1);
  });

  it('H, I, J & K — enforces post-pit front-wing mechanical integrity (38% residual, 0% unproven replacement, expired/Flashback CarDamage, pit-exit callout, and mandatory penalties)', () => {
    // H. Front-left wing maintains 38% residual damage after pit stop
    const s38 = seedRace24Cars({
      pitStatus: 2, // in pit area
      frontLeftWingDamage: 38,
      frontRightWingDamage: 0,
      playerPos: 17,
    });
    drainAlerts(s38.nowMs);

    // Transition pitStatus 2 -> 0 (pit exit) while FL wing still has 38% damage
    const exitMs = s38.nowMs + 400;
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(
        2026,
        {
          sessionUID: s38.uid,
          frameIdentifier: s38.frame + 5,
          overallFrameIdentifier: s38.frame + 5,
          playerCarIndex: s38.playerCarIdx,
          sessionTime: (s38.frame + 5) * 0.1,
        },
        [
          {
            carIndex: 0,
            carPosition: 17,
            currentLapNum: 3,
            lapDistance: 400,
            pitStatus: 0,
            resultStatus: 2,
          },
        ]
      ),
      exitMs
    );
    const exitAlerts = drainAlerts(exitMs + 10);
    const pitExitMsg = exitAlerts.find((a) => /Saída da box/i.test(a));
    assert.ok(pitExitMsg, 'Expected pit-exit alert');
    assert.doesNotMatch(pitExitMsg, /Saída da box limpa/i);
    assert.match(pitExitMsg, /38%|dano residual/i);

    // Deterministic natural post-pit questions MUST report 38% residual damage
    for (const q of [
      'A asa foi reparada?',
      'A asa dianteira foi substituída?',
      'Trocaram a asa?',
      'Como está o carro depois das boxes?',
      'Ainda tenho danos depois da paragem?',
    ]) {
      const local = matchF1RadioLocalQuery(q, (t) => t, exitMs + 20, {
        userKey: 'hf02-pit-user',
      });
      assert.ok(local && local.reply, `Expected deterministic reply for "${q}"`);
      assert.match(local.reply, /38%/i, `Reply for "${q}" must report 38% residual damage: ${local.reply}`);
      assert.doesNotMatch(local.reply, /foi substituída com sucesso|está limpa/i);
    }

    // Post-LLM guardrail blocks false replacement claim when FL wing is 38%
    const guard38 = guardF1StrategicLlmReply({
      rawReply: 'Sim, a asa dianteira foi substituída na paragem e está limpa.',
      userMessage: 'A asa foi substituída?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: exitMs + 30,
    });
    assert.equal(guard38.blockedByGuard, true);
    assert.equal(guard38.blockReason, 'mechanical_contradicts_live_front_wing_damage');
    assert.match(guard38.reply, /38%/);

    // I. Front wing at 0% does NOT prove physical replacement
    const s0 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 0,
      frontRightWingDamage: 0,
      playerPos: 15,
    });
    const local0 = matchF1RadioLocalQuery(
      'A asa dianteira foi substituída?',
      (t) => t,
      s0.nowMs,
      { userKey: 'hf02-pit-user' }
    );
    assert.ok(local0 && local0.reply);
    assert.match(local0.reply, /0%/);
    assert.match(local0.reply, /não prova/i);

    const guard0 = guardF1StrategicLlmReply({
      rawReply: 'Sim, trocaram a asa dianteira nas boxes.',
      userMessage: 'Trocaram a asa?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: s0.nowMs + 10,
    });
    assert.equal(guard0.blockedByGuard, true);
    assert.equal(guard0.blockReason, 'mechanical_unproven_front_wing_replacement_claim');
    assert.match(guard0.reply, /0%.*não prova/i);

    // J. CarDamage expired OR invalidated by Flashback -> cannot confirm repair
    const sExp = seedRace24Cars({ frontLeftWingDamage: 38 });
    const tLate = sExp.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 1000;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        { sessionUID: sExp.uid, frameIdentifier: 300, overallFrameIdentifier: 300, playerCarIndex: 0 },
        { sessionType: 15, trackId: 42, trackLengthM: 5200, totalLaps: 14, safetyCarStatus: 0, marshalZones: GREEN_ZONES }
      ),
      tLate
    );
    const localExp = matchF1RadioLocalQuery(
      'A asa dianteira foi substituída?',
      (t) => t,
      tLate + 10,
      { userKey: 'hf02-pit-user' }
    );
    assert.ok(localExp && localExp.reply);
    assert.match(localExp.reply, /Não consigo confirmar/i);

    const guardExp = guardF1StrategicLlmReply({
      rawReply: 'Sim, a asa dianteira foi reparada.',
      userMessage: 'A asa foi reparada?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: tLate + 20,
    });
    assert.equal(guardExp.blockedByGuard, true);
    assert.equal(guardExp.blockReason, 'mechanical_unconfirmed_front_wing_repair_claim');
    assert.match(guardExp.reply, /Não consigo confirmar/i);

    // Flashback invalidates CarDamage
    const sFlbk = seedRace24Cars({ frontLeftWingDamage: 38 });
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        { sessionUID: sFlbk.uid, frameIdentifier: 125, overallFrameIdentifier: 125, playerCarIndex: 0 },
        'FLBK',
        { flashbackFrameIdentifier: 100, flashbackSessionTime: 10.0 }
      ),
      sFlbk.nowMs + 50
    );
    const localFlbk = matchF1RadioLocalQuery(
      'A asa foi reparada?',
      (t) => t,
      sFlbk.nowMs + 80,
      { userKey: 'hf02-pit-user' }
    );
    assert.ok(localFlbk && localFlbk.reply);
    assert.match(localFlbk.reply, /Não consigo confirmar.*Flashback/i);

    // K. Coexistence of mandatory penalties (Drive-Through / Stop-and-Go) with 38% wing damage
    const sPen = seedRace24Cars({
      pitStatus: 2,
      frontLeftWingDamage: 38,
      unservedDriveThroughPens: 1,
      unservedStopGoPens: 1,
      playerPos: 17,
    });
    drainAlerts(sPen.nowMs);
    const penExitMs = sPen.nowMs + 300;
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(
        2026,
        {
          sessionUID: sPen.uid,
          frameIdentifier: sPen.frame + 5,
          overallFrameIdentifier: sPen.frame + 5,
          playerCarIndex: 0,
        },
        [
          {
            carIndex: 0,
            carPosition: 17,
            currentLapNum: 3,
            lapDistance: 400,
            pitStatus: 0,
            resultStatus: 2,
            unservedDriveThroughPens: 1,
            unservedStopGoPens: 1,
          },
        ]
      ),
      penExitMs
    );
    const penExitAlerts = drainAlerts(penExitMs + 10);
    const penExitMsg = penExitAlerts.find((a) => /Saída da box/i.test(a));
    assert.ok(penExitMsg);
    assert.match(penExitMsg, /penalização continua por cumprir/i);
    assert.match(penExitMsg, /38%/);

    const localPenDmg = matchF1RadioLocalQuery(
      'A asa dianteira foi substituída?',
      (t) => t,
      penExitMs + 20,
      { userKey: 'hf02-pit-user' }
    );
    assert.ok(localPenDmg && localPenDmg.reply);
    assert.match(localPenDmg.reply, /38%/);
    assert.match(localPenDmg.reply, /Drive-Through/i);
    assert.match(localPenDmg.reply, /Stop-and-Go/i);

    const guardPen = guardF1StrategicLlmReply({
      rawReply: 'A asa dianteira foi substituída nas boxes.',
      userMessage: 'Trocaram a asa?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: penExitMs + 30,
    });
    assert.equal(guardPen.blockedByGuard, true);
    assert.match(guardPen.reply, /38%/);
    assert.match(guardPen.reply, /Drive-Through/i);
  });

  it('L, M & N — resolves P1–P24 standings & STT variants deterministically, enforces UDP priority over vision/LLM, separates retired drivers, and prevents false positives', () => {
    // 24 cars where P22 is Zhou (active), P23 & P24 are retired (DNF)
    const s = seedRace24Cars({
      activeCarCount: 24,
      playerCarIdx: 0,
      playerPos: 17,
      retiredCarIndices: [22, 23], // indices whose positions are P23 (Colapinto) and P24 (Perez)
    });

    // Verify all natural PT-PT / STT variants resolve deterministically to Zhou (P22) WITHOUT calling vision
    const p22Queries = [
      'Quem é o P22?',
      'Quem é o P 22?',
      'Quem é o 22?',
      'Quem é o 22º?',
      'Quem está em vigésimo segundo?',
      'Quem é o último piloto?',
      'Quem está na última posição?',
      'Qual é o último classificado?',
    ];

    for (const q of p22Queries) {
      const res = matchF1RadioLocalQuery(q, (t) => t, s.nowMs, {
        userKey: 'hf02-standings-user',
      });
      assert.ok(res && res.reply, `Expected deterministic reply for "${q}"`);
      assert.equal(
        res.functionCalls.length,
        0,
        `UDP has fresh name for "${q}" -> must NOT call analisarTelaWindows`
      );
      assert.match(res.reply, /Zhou/i, `Expected Zhou for "${q}", got: ${res.reply}`);
      assert.match(res.reply, /P22/i, `Expected P22 for "${q}", got: ${res.reply}`);
    }

    // Last active query clearly distinguishes retired drivers (does not confuse Zhou P22 with retired P23/P24)
    const lastActiveRes = matchF1RadioLocalQuery(
      'Quem é o último piloto?',
      (t) => t,
      s.nowMs,
      { userKey: 'hf02-standings-user' }
    );
    assert.ok(lastActiveRes);
    assert.match(lastActiveRes.reply, /Zhou.*P22/i);
    assert.match(lastActiveRes.reply, /retirad|fora de corrida/i);

    // P24 (retired) explicitly identified as Perez (fora de corrida)
    const p24Res = matchF1RadioLocalQuery(
      'Quem está em vigésimo quarto?',
      (t) => t,
      s.nowMs,
      { userKey: 'hf02-standings-user' }
    );
    assert.ok(p24Res);
    assert.match(p24Res.reply, /Perez.*P24/i);
    assert.match(p24Res.reply, /fora de corrida/i);

    // LLM context includes compact P1..P24 grid and explicit Último Ativo=P22:Zhou
    const llmCtx = buildLiveF1FreshContextBlockForLlm(s.nowMs);
    assert.match(llmCtx, /P22:Zhou/);
    assert.match(llmCtx, /Último Ativo=P22:Zhou/);

    // Vision gate: when UDP HAS Zhou's name, vision is blocked for P22 & last queries
    assert.equal(
      evaluateF1VisionToolGate({ userMessage: 'Quem é o P 22?', nowMs: s.nowMs }).allowVision,
      false
    );
    assert.equal(
      evaluateF1VisionToolGate({ userMessage: 'Quem está em vigésimo segundo?', nowMs: s.nowMs }).allowVision,
      false
    );
    assert.equal(
      evaluateF1VisionToolGate({ userMessage: 'Qual é o último classificado?', nowMs: s.nowMs }).allowVision,
      false
    );

    // Vision gate fix verification: when P2 HAS a name (Norris) but P22 has NO name in UDP,
    // evaluateF1VisionToolGate MUST resolve P22 (allowVision: true), NOT fall back to P2!
    const sMissingP22Name = seedRace24Cars({
      activeCarCount: 22,
      playerCarIdx: 0,
      playerPos: 17,
      omitParticipantNameForIdx: [21], // carIdx 21 -> P22
    });
    const gateP2 = evaluateF1VisionToolGate({
      userMessage: 'Quem é o P2?',
      nowMs: sMissingP22Name.nowMs,
    });
    assert.equal(gateP2.allowVision, false);
    const gateP22 = evaluateF1VisionToolGate({
      userMessage: 'Quem é o P 22?',
      nowMs: sMissingP22Name.nowMs,
    });
    assert.equal(gateP22.allowVision, true);
    assert.equal(gateP22.reason, 'participant_name_unavailable_in_udp');
    const gateLast = evaluateF1VisionToolGate({
      userMessage: 'Quem está na última posição?',
      nowMs: sMissingP22Name.nowMs,
    });
    assert.equal(gateLast.allowVision, true);
    assert.equal(gateLast.reason, 'participant_name_unavailable_in_udp');

    // N. False-positive protection: fuel, laps, sectors, and non-F1 Windows tasks must NOT match standings parser
    const nonStandingsQueries = [
      'Tenho combustível para 22 voltas?',
      'Quanto combustível temos na volta 22?',
      'Cria uma tarefa 22 para amanhã',
      'Abre o bloco de notas',
      'Fecha o Chrome',
      'O segundo setor está molhado?',
      'No último stint tivemos muito desgaste',
    ];
    for (const q of nonStandingsQueries) {
      assert.equal(
        parseF1RequestedStandingsTarget(q),
        null,
        `Unexpected standings match for non-standings utterance: "${q}"`
      );
    }

    // Non-F1 Windows commands must return null from matchF1RadioLocalQuery (preserved for Windows automation)
    for (const winCmd of [
      'Cria uma tarefa 22 para amanhã',
      'Abre o bloco de notas',
      'Fecha o Chrome',
    ]) {
      assert.equal(
        matchF1RadioLocalQuery(winCmd, (t) => t, s.nowMs, {
          userKey: 'hf02-non-f1',
        }),
        null,
        `Non-F1 command must not be intercepted by F1 radio: "${winCmd}"`
      );
    }
  });

  it('HF02-REV01 D1 — browser HUD helpers enforce explicit partial/full staleness and distinguish legitimate 0 km/h from unavailable telemetry', () => {
    // 1. Fresh stopped car (0 km/h, neutral gear 0, 0 RPM)
    const stopped = seedRace24Cars({
      speedKmh: 0,
      gear: 0,
      engineRpm: 0,
      playerPos: 12,
    });
    const apiStopped = buildF1TelemetryApiSnapshot(stopped.nowMs) as unknown as F1ClientTelemetryData;
    assert.equal(isF1TelemetryStale(apiStopped), false);
    assert.equal(isF1TelemetryPartiallyStale(apiStopped), false);
    assert.deepEqual(resolveF1SpeedGearRpmDisplay(apiStopped), {
      carTelemetryAvailable: true,
      speedAvailable: true,
      gearAvailable: true,
      rpmAvailable: true,
      speedText: '0',
      gearText: 'N',
      rpmText: '0',
      drsActive: false,
    });
    assert.equal(resolveF1UdpStatusBadge(apiStopped).text, 'UDP 20777 ATIVO');

    // 2. Partial staleness: CarTelemetry & CarDamage expire (>4.5s) while Session stays fresh
    const partialMs = stopped.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 600;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: stopped.uid,
          frameIdentifier: stopped.frame + 40,
          overallFrameIdentifier: stopped.frame + 40,
          playerCarIndex: stopped.playerCarIdx,
          sessionTime: (stopped.frame + 40) * 0.1,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 1,
          marshalZones: NEUTRAL_ZONES,
        }
      ),
      partialMs
    );
    const apiPartial = buildF1TelemetryApiSnapshot(partialMs + 10) as unknown as F1ClientTelemetryData;
    assert.equal(isF1TelemetryStale(apiPartial), false);
    assert.equal(isF1TelemetryPartiallyStale(apiPartial), true);
    assert.equal(resolveF1UdpStatusBadge(apiPartial).text, 'TELEMETRIA PARCIAL');
    assert.deepEqual(resolveF1SpeedGearRpmDisplay(apiPartial), {
      carTelemetryAvailable: false,
      speedAvailable: false,
      gearAvailable: false,
      rpmAvailable: false,
      speedText: '--',
      gearText: '-',
      rpmText: '----',
      drsActive: false,
    });
    const tyrePartial = resolveF1TyreCornerVisual('fl', apiPartial);
    assert.equal(tyrePartial.wearSeverity, 'unavailable');
    assert.equal(tyrePartial.combinedSeverity, 'unavailable');
    assert.equal(tyrePartial.wearPct, null);
    assert.equal(tyrePartial.surfaceTempC, null);
    assert.equal(tyrePartial.innerTempC, null);

    // 3. Full core staleness while UDP heartbeat stays active
    const fullStaleMs = partialMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 500;
    processF1UdpPacketBuffer(
      buildParticipantsPacket(
        2026,
        {
          sessionUID: stopped.uid,
          frameIdentifier: stopped.frame + 70,
          overallFrameIdentifier: stopped.frame + 70,
          playerCarIndex: stopped.playerCarIdx,
          sessionTime: (stopped.frame + 70) * 0.1,
        },
        [{ carIndex: 0, driverId: 1, teamId: 0, raceNumber: 1, name: 'Verstappen', yourTelemetry: 1, showOnlineNames: 1 }],
        1
      ),
      fullStaleMs
    );
    const apiStale = buildF1TelemetryApiSnapshot(fullStaleMs + 10) as unknown as F1ClientTelemetryData;
    assert.equal(isF1TelemetryStale(apiStale), true);
    assert.equal(resolveF1UdpStatusBadge(apiStale).text, 'DADOS DESATUALIZADOS');
    assert.equal(resolveF1SpeedGearRpmDisplay(apiStale).speedText, '--');

    // 4. Inactive UDP
    assert.equal(
      resolveF1UdpStatusBadge({ ...apiStale, active: false }).text,
      'UDP INATIVO'
    );
  });

  it('HF02-REV01 D2 — closes post-LLM negation bypasses while preserving side-specific truth, historical, conditional, and uncertainty clauses', () => {
    const s38 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 38,
      frontRightWingDamage: 0,
      playerPos: 17,
    });

    // All 3 previously bypassed claims MUST be blocked when FL wing has 38% damage
    const bypassedFalseClaims = [
      'Sim, a asa dianteira foi substituída e já não tem danos.',
      'Sim, a asa dianteira foi reparada e nunca mais vai falhar.',
      'A asa dianteira foi substituída com 0% de dano residual.',
      'A asa dianteira esquerda está intacta.',
    ];
    for (const rawReply of bypassedFalseClaims) {
      const guarded = guardF1StrategicLlmReply({
        rawReply,
        userMessage: 'A asa dianteira foi substituída?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s38.nowMs + 10,
      });
      assert.equal(
        guarded.blockedByGuard,
        true,
        `False claim MUST be blocked at FL=38%: "${rawReply}"`
      );
      assert.equal(guarded.blockReason, 'mechanical_contradicts_live_front_wing_damage');
      assert.match(guarded.reply, /38%/);
    }

    // Legitimate side-specific truth (FR=0% while FL=38%), past-state historical context (without unproven replacement), conditional, and uncertainty MUST PASS
    const legitimateReplies = [
      'A asa dianteira direita está intacta.',
      'A asa dianteira direita está sem danos, mas a esquerda mantém 38% de dano.',
      'Antes da colisão na volta 5, a asa dianteira estava intacta.',
      'Se a asa dianteira fosse substituída, perderíamos posição.',
      'Não consigo confirmar se a asa dianteira foi reparada.',
    ];
    for (const rawReply of legitimateReplies) {
      const guarded = guardF1StrategicLlmReply({
        rawReply,
        userMessage: 'Como está a asa?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s38.nowMs + 10,
      });
      assert.equal(
        guarded.blockedByGuard,
        false,
        `Legitimate reply MUST NOT be falsely blocked: "${rawReply}" -> blocked (${guarded.blockReason})`
      );
    }
  });

  it('HF02-REV01 D3 — resolves relational standings, feminine ordinals (22ª), and gap-to-P22/last deterministically without vision fallback errors or false positives', () => {
    // 24 cars with explicit race-leader deltas: P17 player (48s), P21 Bottas (60s), P22 Zhou (63s, active), P23 Colapinto (retired), P24 Perez (retired)
    const s = seedRace24Cars({
      activeCarCount: 24,
      playerCarIdx: 0,
      playerPos: 17,
      retiredCarIndices: [22, 23],
      populateRaceLeaderDeltas: true,
    });

    // 1. Relational queries anchored to P22 and last active
    const aheadP22 = matchF1RadioLocalQuery('Quem está à frente do P22?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(aheadP22 && aheadP22.reply);
    assert.equal(aheadP22.functionCalls.length, 0);
    assert.match(aheadP22.reply, /Bottas/i);
    assert.match(aheadP22.reply, /P21/i);

    const behindP22 = matchF1RadioLocalQuery('Quem está atrás do P22?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(behindP22 && behindP22.reply);
    assert.equal(behindP22.functionCalls.length, 0);
    assert.match(behindP22.reply, /Colapinto/i);
    assert.match(behindP22.reply, /P23/i);
    assert.match(behindP22.reply, /fora de corrida/i);

    const aheadLast = matchF1RadioLocalQuery('Quem é o piloto à frente do último?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(aheadLast && aheadLast.reply);
    assert.equal(aheadLast.functionCalls.length, 0);
    assert.match(aheadLast.reply, /Bottas/i);
    assert.match(aheadLast.reply, /P21/i);

    // 2. Feminine ordinals 22ª
    for (const q of ['Quem está na 22ª posição?', 'Qual é a 22ª posição?']) {
      const r = matchF1RadioLocalQuery(q, (t) => t, s.nowMs, { userKey: 'hf02-rev01-d3' });
      assert.ok(r && r.reply, `Expected reply for "${q}"`);
      assert.equal(r.functionCalls.length, 0);
      assert.match(r.reply, /Zhou/i);
      assert.match(r.reply, /P22/i);
    }

    // 3. Gap to P22 & gap to last active (player P17=48s, Zhou P22=63s -> 15.0s behind us)
    const gapP22 = matchF1RadioLocalQuery('Qual é a diferença para o P22?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(gapP22 && gapP22.reply);
    assert.equal(gapP22.functionCalls.length, 0);
    assert.match(gapP22.reply, /Zhou/i);
    assert.match(gapP22.reply, /15[.,]0/);
    assert.match(gapP22.reply, /atrás de ti/i);
    assert.equal(
      evaluateF1VisionToolGate({ userMessage: 'Qual é a diferença para o P22?', nowMs: s.nowMs }).allowVision,
      false
    );

    const gapLast = matchF1RadioLocalQuery('Qual é a diferença para o último?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(gapLast && gapLast.reply);
    assert.equal(gapLast.functionCalls.length, 0);
    assert.match(gapLast.reply, /Zhou/i);
    assert.match(gapLast.reply, /15[.,]0/);

    // 4. Boundary P1 ahead -> nobody ahead of P1
    const aheadP1 = matchF1RadioLocalQuery('Quem está à frente do P1?', (t) => t, s.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(aheadP1 && aheadP1.reply);
    assert.match(aheadP1.reply, /líder|não existe nenhum carro à frente/i);

    // 5. Vision gate checks ACTUAL relative target (P21), NOT anchor (P22)
    // carIdx 20 is P21 when playerCarIdx=0 at P17 -> omit name for carIdx 20 only
    const sMissingP21 = seedRace24Cars({
      activeCarCount: 22,
      playerCarIdx: 0,
      playerPos: 17,
      omitParticipantNameForIdx: [20],
    });
    const gateAheadP22 = evaluateF1VisionToolGate({
      userMessage: 'Quem está à frente do P22?',
      nowMs: sMissingP21.nowMs,
    });
    assert.equal(gateAheadP22.allowVision, true);
    assert.equal(gateAheadP22.reason, 'participant_name_unavailable_in_udp');
    assert.equal(
      evaluateF1VisionToolGate({
        userMessage: 'Quem está na 22ª posição?',
        nowMs: sMissingP21.nowMs,
      }).allowVision,
      false
    );

    // 6. Gap when UDP lacks temporal deltas -> honest unavailability, ZERO fabrication
    const gapNoDelta = matchF1RadioLocalQuery(
      'Qual é a diferença para o P22?',
      (t) => t,
      sMissingP21.nowMs,
      { userKey: 'hf02-rev01-d3' }
    );
    assert.ok(gapNoDelta && gapNoDelta.reply);
    assert.match(gapNoDelta.reply, /não está disponível na telemetria/i);

    // 7. Incomplete 18-car grid -> P22 absent
    const s18 = seedRace24Cars({ activeCarCount: 18, playerCarIdx: 0, playerPos: 10 });
    const absentP22 = matchF1RadioLocalQuery('Quem está na 22ª posição?', (t) => t, s18.nowMs, {
      userKey: 'hf02-rev01-d3',
    });
    assert.ok(absentP22 && absentP22.reply);
    assert.match(absentP22.reply, /Não existe nenhum carro ativo registado em P22/i);

    // 8. Expired LapData -> honest staleness
    const staleRes = matchF1RadioLocalQuery(
      'Quem está à frente do P22?',
      (t) => t,
      s18.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 1000,
      { userKey: 'hf02-rev01-d3' }
    );
    assert.ok(staleRes && staleRes.reply);
    assert.match(staleRes.reply, /desatualizados/i);

    // 9. Strict non-F1 & non-standings false-positive rejection
    for (const q of [
      'Tenho combustível para 22 voltas?',
      'Avisa-me daqui a 22 minutos.',
      'Qual é o desgaste dos pneus?',
      'Abre a aplicação número 22.',
      'Quem ganhou a corrida de 2021?',
    ]) {
      assert.equal(
        parseF1RequestedStandingsTarget(q),
        null,
        `Must NOT match standings parser: "${q}"`
      );
    }
  });

  it('HF02-REV01 D5 — preserves validated terminal FinalClassification position across HUD API and Overlay when LapData expires and resets on new session', () => {
    const s = seedRace24Cars({
      sessionUID: 202604050001n,
      playerCarIdx: 0,
      playerPos: 2,
      activeCarCount: 22,
    });

    // Deliver Packet 8 FinalClassification confirming P2 (FINISHED = 3)
    const finMs = s.nowMs + 200;
    processF1UdpPacketBuffer(
      buildFinalClassificationPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 10,
          overallFrameIdentifier: s.frame + 10,
          playerCarIndex: 0,
        },
        [
          { carIndex: 1, position: 1, numLaps: 14, gridPosition: 1, points: 25, resultStatus: 3 },
          { carIndex: 0, position: 2, numLaps: 14, gridPosition: 2, points: 18, resultStatus: 3 },
        ]
      ),
      finMs
    );

    // Advance past LapData TTL while keeping Session fresh
    const postFinMs = finMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 800;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 50,
          overallFrameIdentifier: s.frame + 50,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      postFinMs
    );

    const apiFinal = buildF1TelemetryApiSnapshot(postFinMs + 10);
    const ovFinal = buildReadOnlyF1OverlayTelemetrySnapshot(postFinMs + 10);
    assert.equal(apiFinal.lapDataAvailable, false);
    assert.equal(ovFinal.lapDataAvailable, false);
    assert.equal(apiFinal.position, 2);
    assert.equal(ovFinal.position, 2);
    assert.equal(ovFinal.isLastPosition, false);

    // New sessionUID without LapData must reset cleanly (no P2 leakage)
    const newSessMs = postFinMs + 500;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: 202604050099n,
          frameIdentifier: 1,
          overallFrameIdentifier: 1,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      newSessMs
    );
    const ovNew = buildReadOnlyF1OverlayTelemetrySnapshot(newSessMs + 10);
    assert.equal(ovNew.position, 0);
  });

  it('HF02-REV01 D6 — reports critical non-repairable engine damage (85%) alongside 38% residual front-wing damage on post-pit check without URGENT_BOX escalation', () => {
    const s = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 38,
      frontRightWingDamage: 0,
      engineDamage: 85,
      playerPos: 17,
    });

    const res = matchF1RadioLocalQuery(
      'A asa dianteira foi substituída?',
      (t) => t,
      s.nowMs + 10,
      { userKey: 'hf02-rev01-d6' }
    );
    assert.ok(res && res.reply);
    assert.match(res.reply, /38%/);
    assert.match(res.reply, /motor/i);
    assert.match(res.reply, /85%/);
    assert.match(res.reply, /não (?:são|é) reparáve|não reparável/i);
    assert.doesNotMatch(res.reply, /URGENT_BOX|entra nas boxes imediatamente/i);
  });

  it('HF02-REV01 D7 — enforces uniform esta/ficou/foi reparada handling at 38% and 0% and notes unconfirmed damage on pit-exit with pending penalty', () => {
    // 1. At 38% FL wing: "está", "ficou", "foi" all route deterministically & block LLM claims uniformly
    const s38 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 38,
      frontRightWingDamage: 0,
    });
    for (const q of ['A asa está reparada?', 'A asa ficou reparada?', 'A asa foi reparada?']) {
      const local = matchF1RadioLocalQuery(q, (t) => t, s38.nowMs + 10, { userKey: 'hf02-rev01-d7' });
      assert.ok(local && local.reply, `Expected deterministic reply for "${q}"`);
      assert.match(local.reply, /38%/);
    }
    for (const claim of ['A asa está reparada.', 'A asa ficou reparada.', 'A asa foi reparada.']) {
      const g = guardF1StrategicLlmReply({
        rawReply: claim,
        userMessage: 'A asa está reparada?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s38.nowMs + 15,
      });
      assert.equal(g.blockedByGuard, true, `Must block "${claim}" at 38%`);
      assert.equal(g.blockReason, 'mechanical_contradicts_live_front_wing_damage');
    }

    // 2. At 0% fresh wing: all three "está/ficou/foi reparada" are uniformly blocked as unproven replacement,
    // while factual "está limpa (0% de dano)" is allowed
    const s0 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 0,
      frontRightWingDamage: 0,
    });
    for (const claim of ['A asa está reparada.', 'A asa ficou reparada.', 'A asa foi reparada.']) {
      const g = guardF1StrategicLlmReply({
        rawReply: claim,
        userMessage: 'A asa foi reparada?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s0.nowMs + 10,
      });
      assert.equal(g.blockedByGuard, true, `Must uniformly block unproven replacement "${claim}" at 0%`);
      assert.equal(g.blockReason, 'mechanical_unproven_front_wing_replacement_claim');
    }
    const gClean = guardF1StrategicLlmReply({
      rawReply: 'A asa dianteira está limpa, com 0% de dano na telemetria atual.',
      userMessage: 'Como está a asa dianteira?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: s0.nowMs + 10,
    });
    assert.equal(gClean.blockedByGuard, false);

    // 3. Pit-exit with pending Drive-Through AND expired CarDamage:
    // prioritizes pending penalty AND notes unconfirmed damage
    const sPenStale = seedRace24Cars({
      pitStatus: 2,
      frontLeftWingDamage: 0,
      unservedDriveThroughPens: 1,
      playerPos: 14,
    });
    drainAlerts(sPenStale.nowMs);
    const exitStaleMs = sPenStale.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 600;
    processF1UdpPacketBuffer(
      buildExtendedLapDataPacket(
        2026,
        {
          sessionUID: sPenStale.uid,
          frameIdentifier: sPenStale.frame + 40,
          overallFrameIdentifier: sPenStale.frame + 40,
          playerCarIndex: 0,
        },
        [
          {
            carIndex: 0,
            carPosition: 14,
            currentLapNum: 4,
            lapDistance: 450,
            pitStatus: 0,
            resultStatus: 2,
            unservedDriveThroughPens: 1,
          },
        ]
      ),
      exitStaleMs
    );
    const penStaleAlerts = drainAlerts(exitStaleMs + 10);
    const penStaleMsg = penStaleAlerts.find((a) => /Saída da box/i.test(a));
    assert.ok(penStaleMsg, 'Expected pit-exit alert for pending penalty with stale CarDamage');
    assert.match(penStaleMsg, /penalização continua por cumprir/i);
    assert.match(penStaleMsg, /Sem confirmação atualizada de danos/i);
    assert.doesNotMatch(penStaleMsg, /limpa|reparada/i);
  });

  it('HF02-REV02 Defeito #2 — closes historicalContextRe bypass for current-state contradictions and unproven historical wing replacements while preserving legitimate past-state context', () => {
    // 1. FL=38%, FR=0% with coexisting engineDamage=85% and unserved Drive-Through
    const s38 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 38,
      frontRightWingDamage: 0,
      engineDamage: 85,
      unservedDriveThroughPens: 1,
      playerPos: 17,
    });

    const mandatoryBlockedAt38 = [
      'Na volta 5 a asa dianteira foi substituída e já não tem danos.',
      'No primeiro stint a asa dianteira foi reparada e já não tem danos.',
      'Antes da colisão a asa dianteira foi substituída e está intacta.',
      'Quando a asa dianteira foi substituída, já não tens danos.',
      'Quando substituímos a asa na volta 5, perdemos 12 segundos.',
      'Antes da colisão a asa dianteira estava intacta e agora está intacta.',
      'Na volta 5 a asa estava limpa e já não tens danos.',
    ];
    for (const rawReply of mandatoryBlockedAt38) {
      const g = guardF1StrategicLlmReply({
        rawReply,
        userMessage: 'A asa dianteira foi substituída?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s38.nowMs + 10,
      });
      assert.equal(
        g.blockedByGuard,
        true,
        `MUST block contradictory/unproven historical claim at FL=38%: "${rawReply}"`
      );
      assert.equal(g.blockReason, 'mechanical_contradicts_live_front_wing_damage');
      assert.match(g.reply, /38%/);
      assert.match(g.reply, /85%/);
      assert.match(g.reply, /Drive-Through/i);
    }

    // 2. Legitimate past-state historical context, rear wing, side-specific truth, conditionals, negation, uncertainty MUST PASS
    const legitimateAt38 = [
      'Antes da colisão a asa dianteira estava intacta.',
      'No primeiro stint a asa dianteira não tinha danos, mas agora mantém 38%.',
      'Na volta 5 parámos nas boxes e perdemos 12 segundos.',
      'A asa dianteira direita está intacta.',
      'A asa dianteira direita está limpa e já não tem danos.',
      'A asa traseira está intacta.',
      'A asa dianteira não foi substituída.',
      'Se a asa dianteira fosse substituída, perderíamos posição.',
      'Não consigo confirmar se a asa dianteira foi substituída na volta 5.',
    ];
    for (const rawReply of legitimateAt38) {
      const g = guardF1StrategicLlmReply({
        rawReply,
        userMessage: 'Como está a asa?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: s38.nowMs + 10,
      });
      assert.equal(
        g.blockedByGuard,
        false,
        `MUST NOT falsely block legitimate reply at FL=38%/FR=0%: "${rawReply}" -> blocked (${g.blockReason})`
      );
    }

    // 3. FR=38%, FL=0% -> left intact allowed, right intact blocked
    const sRight = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 0,
      frontRightWingDamage: 38,
      playerPos: 12,
    });
    assert.equal(
      guardF1StrategicLlmReply({
        rawReply: 'A asa dianteira esquerda está intacta.',
        userMessage: 'Como está a asa?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: sRight.nowMs + 10,
      }).blockedByGuard,
      false
    );
    assert.equal(
      guardF1StrategicLlmReply({
        rawReply: 'A asa dianteira direita está intacta.',
        userMessage: 'Como está a asa?',
        isF1RelatedQuery: true,
        isEngineerPersonaActive: true,
        nowMs: sRight.nowMs + 10,
      }).blockedByGuard,
      true
    );

    // 4. FL=0%, FR=0% -> unproven historical replacement MUST STILL BE BLOCKED
    const s0 = seedRace24Cars({
      pitStatus: 0,
      frontLeftWingDamage: 0,
      frontRightWingDamage: 0,
      playerPos: 12,
    });
    const gHist0 = guardF1StrategicLlmReply({
      rawReply: 'Quando substituímos a asa na volta 5, perdemos 12 segundos.',
      userMessage: 'A asa foi substituída?',
      isF1RelatedQuery: true,
      isEngineerPersonaActive: true,
      nowMs: s0.nowMs + 10,
    });
    assert.equal(gHist0.blockedByGuard, true);
    assert.equal(gHist0.blockReason, 'mechanical_unproven_front_wing_replacement_claim');
    assert.match(gHist0.reply, /0%.*não prova/i);
  });

  it('HF02-REV02 Defeito #3 — gates FALHAS display strictly on faults.available and gates top-level legacy API fields by exact source category without cross-category invalidation', () => {
    // 1. Authentic partial 42-byte CarDamage layout (UDP 2024 -> damage.available=true, faults.available=false)
    resetF1SessionTelemetryState();
    const uid24 = 202409010099n;
    const t24 = 1_795_800_000_000;
    const resSess24 = processF1UdpPacketBuffer(
      buildSessionPacket(
        2024,
        { sessionUID: uid24, frameIdentifier: 10, overallFrameIdentifier: 10, playerCarIndex: 0 },
        { sessionType: 15, trackId: 42, trackLengthM: 5200, totalLaps: 14, safetyCarStatus: 0, marshalZones: GREEN_ZONES }
      ),
      t24
    );
    assert.equal(resSess24.accepted, true);
    const resDmg24 = processF1UdpPacketBuffer(
      buildCarDamagePacket(
        2024,
        { sessionUID: uid24, frameIdentifier: 11, overallFrameIdentifier: 11, playerCarIndex: 0 },
        { tyresWear: [15, 16, 17, 18], flWing: 24, frWing: 0, rearWing: 0, floor: 0 }
      ),
      t24 + 20
    );
    assert.equal(resDmg24.accepted, true);
    const apiPartialLayout = buildF1TelemetryApiSnapshot(
      t24 + 30
    ) as unknown as F1ClientTelemetryData;
    assert.equal(apiPartialLayout.damage?.available, true);
    assert.equal(apiPartialLayout.faults?.available, false);
    assert.equal(apiPartialLayout.frontLeftWingDamage, 24);
    assert.equal(apiPartialLayout.drsFault, null);
    assert.equal(apiPartialLayout.ersFault, null);
    assert.equal(apiPartialLayout.engineDamage, null);
    assert.equal(apiPartialLayout.gearBoxDamage, null);
    assert.equal(apiPartialLayout.tyresDamage, null);
    assert.equal(apiPartialLayout.brakesDamage, null);
    assert.equal(apiPartialLayout.tyreBlisters, null);
    assert.equal(apiPartialLayout.diffuserDamage, null);
    assert.equal(apiPartialLayout.sidepodDamage, null);
    assert.equal(resolveF1FaultsDisplayLabel(apiPartialLayout), 'N/D');

    // 2. Full 46-byte CarDamage layout (UDP 2026): no faults -> NENHUMA; DRS+ERS -> DRS ERS; engineBlown -> MOTOR CRÍTICO
    const s = seedRace24Cars({
      frontLeftWingDamage: 24,
      frontRightWingDamage: 0,
      engineDamage: 85,
      playerPos: 10,
    });
    const fullDmgMs = s.nowMs + 50;
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 3,
          overallFrameIdentifier: s.frame + 3,
          playerCarIndex: 0,
        },
        {
          tyresWear: [15, 16, 17, 18],
          flWing: 24,
          frWing: 0,
          engineDamage: 85,
          gearBoxDamage: 40,
        }
      ),
      fullDmgMs
    );
    const apiFull = buildF1TelemetryApiSnapshot(fullDmgMs + 10);
    assert.equal(apiFull.faults.available, true);
    assert.equal(apiFull.frontLeftWingDamage, 24);
    assert.equal(apiFull.engineDamage, 85);
    assert.equal(apiFull.gearBoxDamage, 40);
    assert.equal(apiFull.drsFault, 0);
    assert.equal(
      resolveF1FaultsDisplayLabel(apiFull as unknown as F1ClientTelemetryData),
      'NENHUMA'
    );

    const drsErsFaultMs = fullDmgMs + 20;
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 4,
          overallFrameIdentifier: s.frame + 4,
          playerCarIndex: 0,
        },
        {
          tyresWear: [15, 16, 17, 18],
          flWing: 24,
          frWing: 0,
          drsFault: 1,
          ersFault: 1,
          engineDamage: 85,
          gearBoxDamage: 40,
        }
      ),
      drsErsFaultMs
    );
    const apiDrsErs = buildF1TelemetryApiSnapshot(drsErsFaultMs + 10);
    assert.equal(apiDrsErs.faults.available, true);
    assert.equal(apiDrsErs.drsFault, 1);
    assert.equal(apiDrsErs.ersFault, 1);
    assert.equal(
      resolveF1FaultsDisplayLabel(apiDrsErs as unknown as F1ClientTelemetryData),
      'DRS ERS'
    );

    const activeFaultMs = drsErsFaultMs + 20;
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 5,
          overallFrameIdentifier: s.frame + 5,
          playerCarIndex: 0,
        },
        {
          tyresWear: [15, 16, 17, 18],
          flWing: 24,
          frWing: 0,
          drsFault: 1,
          ersFault: 1,
          engineBlown: 1,
          engineDamage: 95,
          gearBoxDamage: 40,
        }
      ),
      activeFaultMs
    );
    const apiActiveFault = buildF1TelemetryApiSnapshot(activeFaultMs + 10);
    assert.equal(apiActiveFault.faults.available, true);
    assert.equal(apiActiveFault.drsFault, 1);
    assert.equal(apiActiveFault.ersFault, 1);
    assert.equal(apiActiveFault.engineBlown, 1);
    assert.equal(
      resolveF1FaultsDisplayLabel(apiActiveFault as unknown as F1ClientTelemetryData),
      'MOTOR CRÍTICO'
    );

    // 3. CarDamage expires while CarTelemetry stays fresh -> damage/wear/faults legacy fields become null (NOT 0/false),
    // while CarTelemetry legacy fields (tyresSurfaceTempC/tyresInnerTempC) remain populated!
    const dmgExpMs = activeFaultMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 500;
    processF1UdpPacketBuffer(
      buildCarTelemetryPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 60,
          overallFrameIdentifier: s.frame + 60,
          playerCarIndex: 0,
        },
        { speedKmh: 245, gear: 6, engineRpm: 11000 }
      ),
      dmgExpMs
    );
    const apiDmgExp = buildF1TelemetryApiSnapshot(dmgExpMs + 10);
    assert.equal(apiDmgExp.damage.available, false);
    assert.equal(apiDmgExp.faults.available, false);
    assert.equal(apiDmgExp.tyresWear, null);
    assert.equal(apiDmgExp.maxTyreWear, null);
    assert.equal(apiDmgExp.mostWornTyreLabelPt, '');
    assert.equal(apiDmgExp.tyresDamage, null);
    assert.equal(apiDmgExp.brakesDamage, null);
    assert.equal(apiDmgExp.tyreBlisters, null);
    assert.equal(apiDmgExp.frontLeftWingDamage, null);
    assert.equal(apiDmgExp.frontRightWingDamage, null);
    assert.equal(apiDmgExp.rearWingDamage, null);
    assert.equal(apiDmgExp.floorDamage, null);
    assert.equal(apiDmgExp.diffuserDamage, null);
    assert.equal(apiDmgExp.sidepodDamage, null);
    assert.equal(apiDmgExp.drsFault, null);
    assert.equal(apiDmgExp.ersFault, null);
    assert.equal(apiDmgExp.gearBoxDamage, null);
    assert.equal(apiDmgExp.engineDamage, null);
    assert.equal(apiDmgExp.engineBlown, null);
    assert.equal(apiDmgExp.engineSeized, null);
    assert.ok(apiDmgExp.tyresSurfaceTempC !== null, 'Fresh CarTelemetry tyresSurfaceTempC must not be invalidated by expired CarDamage');
    assert.ok(apiDmgExp.tyresInnerTempC !== null, 'Fresh CarTelemetry tyresInnerTempC must not be invalidated by expired CarDamage');
    assert.equal(
      resolveF1FaultsDisplayLabel(apiDmgExp as unknown as F1ClientTelemetryData),
      'N/D'
    );

    // 4. CarTelemetry expires while CarDamage is refreshed -> tyresSurfaceTempC/tyresInnerTempC become null,
    // while CarDamage legacy fields stay fresh!
    const telemExpMs = dmgExpMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 500;
    processF1UdpPacketBuffer(
      buildExtendedCarDamagePacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 120,
          overallFrameIdentifier: s.frame + 120,
          playerCarIndex: 0,
        },
        { tyresWear: [20, 21, 22, 23], flWing: 12, frWing: 0, engineDamage: 30 }
      ),
      telemExpMs
    );
    const apiTelemExp = buildF1TelemetryApiSnapshot(telemExpMs + 10);
    assert.equal(apiTelemExp.tyresSurfaceTempC, null);
    assert.equal(apiTelemExp.tyresInnerTempC, null);
    assert.equal(apiTelemExp.frontLeftWingDamage, 12);
    assert.equal(apiTelemExp.engineDamage, 30);
    assert.ok(apiTelemExp.tyresWear !== null);
  });

  it('HF02-REV02 Defeito #4 — enforces API/HUD/Overlay parity for terminal FinalClassification position across SESSION_ENDED, expired stream, Flashback, sessionUID mismatch, and absent classification', () => {
    const s = seedRace24Cars({
      sessionUID: 202609010001n,
      playerCarIdx: 0,
      playerPos: 2,
      activeCarCount: 22,
    });

    // 1. Valid FinalClassification (P2) + SEND (SESSION_ENDED) + expired LapData with live Session heartbeat -> position=2 in BOTH API & Overlay
    const finMs = s.nowMs + 100;
    processF1UdpPacketBuffer(
      buildFinalClassificationPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 5,
          overallFrameIdentifier: s.frame + 5,
          playerCarIndex: 0,
        },
        [
          { carIndex: 1, position: 1, numLaps: 14, gridPosition: 1, points: 25, resultStatus: 3 },
          { carIndex: 0, position: 2, numLaps: 14, gridPosition: 2, points: 18, resultStatus: 3 },
        ]
      ),
      finMs
    );
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 6,
          overallFrameIdentifier: s.frame + 6,
          playerCarIndex: 0,
        },
        'SEND',
        {}
      ),
      finMs + 20
    );

    const postLapExpMs = finMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 600;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 50,
          overallFrameIdentifier: s.frame + 50,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      postLapExpMs
    );
    const apiLiveTerm = buildF1TelemetryApiSnapshot(postLapExpMs + 10);
    const ovLiveTerm = buildReadOnlyF1OverlayTelemetrySnapshot(postLapExpMs + 10);
    assert.equal(apiLiveTerm.sessionState, 'SESSION_ENDED');
    assert.equal(apiLiveTerm.lapDataAvailable, false);
    assert.equal(apiLiveTerm.position, 2);
    assert.equal(ovLiveTerm.position, 2);

    // 2. Full stream expiration (> 12s silence after SESSION_ENDED) -> position=0 in BOTH API & Overlay,
    // while historical finalClassification remains preserved in state!
    const deadStreamMs = postLapExpMs + 13_000;
    const apiDeadTerm = buildF1TelemetryApiSnapshot(deadStreamMs);
    const ovDeadTerm = buildReadOnlyF1OverlayTelemetrySnapshot(deadStreamMs);
    assert.equal(apiDeadTerm.position, 0);
    assert.equal(ovDeadTerm.position, 0);
    assert.equal(f1TelemetryState.finalClassification?.position, 2);

    // 3. Flashback after FinalClassification -> position=0 in BOTH API & Overlay
    const flbkMs = postLapExpMs + 200;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 55,
          overallFrameIdentifier: s.frame + 55,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      flbkMs
    );
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        {
          sessionUID: s.uid,
          frameIdentifier: s.frame + 56,
          overallFrameIdentifier: s.frame + 56,
          playerCarIndex: 0,
        },
        'FLBK',
        { flashbackFrameIdentifier: s.frame, flashbackSessionTime: s.frame * 0.1 }
      ),
      flbkMs + 10
    );
    const apiFlbk = buildF1TelemetryApiSnapshot(flbkMs + 20);
    const ovFlbk = buildReadOnlyF1OverlayTelemetrySnapshot(flbkMs + 20);
    assert.equal(apiFlbk.position, 0);
    assert.equal(ovFlbk.position, 0);

    // 4. Residual finalClassification with mismatched sessionUID -> NEVER reused
    const sMis = seedRace24Cars({
      sessionUID: 202609010002n,
      playerCarIdx: 0,
      playerPos: 4,
      activeCarCount: 22,
    });
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        {
          sessionUID: sMis.uid,
          frameIdentifier: sMis.frame + 5,
          overallFrameIdentifier: sMis.frame + 5,
          playerCarIndex: 0,
        },
        'SEND',
        {}
      ),
      sMis.nowMs + 50
    );
    // Simulate expired LapData + live Session without FinalClassification for this sessionUID
    const noFinMs = sMis.nowMs + F1_CATEGORY_DEFAULT_MAX_AGE_MS + 600;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: sMis.uid,
          frameIdentifier: sMis.frame + 50,
          overallFrameIdentifier: sMis.frame + 50,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      noFinMs
    );
    assert.equal(buildF1TelemetryApiSnapshot(noFinMs + 10).position, 0);
    assert.equal(buildReadOnlyF1OverlayTelemetrySnapshot(noFinMs + 10).position, 0);

    // 5. Explicit mismatched sessionUID on finalClassification -> NEVER promoted even with hasFinalClassificationPacket=true
    f1TelemetryState.hasFinalClassificationPacket = true;
    f1TelemetryState.finalClassification = {
      sessionUID: '999999999999',
      packetFormat: 2026,
      recordedAtMs: noFinMs,
      isOfficial: true,
      position: 1,
      gridPosition: 1,
      numLaps: 14,
      points: 25,
      numPitStops: 1,
      resultStatus: 3,
      resultStatusLabelPt: 'Terminado',
      resultReason: 0,
      resultReasonLabelPt: '',
      bestLapTimeMs: 88000,
      bestLapTimeFormatted: '1:28.000',
      totalRaceTimeSec: 1200,
      penaltiesTimeSec: 0,
      numPenalties: 0,
      numTyreStints: 1,
      tyreStintsVisual: [16],
      tyreStintsActual: [16],
      tyreStintsEndLaps: [14],
    };
    assert.equal(buildF1TelemetryApiSnapshot(noFinMs + 20).position, 0);
    assert.equal(buildReadOnlyF1OverlayTelemetrySnapshot(noFinMs + 20).position, 0);
  });

  it('HF02-REV03 B1 — maintains API/Overlay parity for valid post-Flashback Packet 8 FinalClassification while keeping stale LapData invalidated and isLastPosition unpromoted', () => {
    const uid = 202609040001n;
    const baseMs = 1_796_000_000_000;
    const s = seedRace24Cars({
      sessionUID: uid,
      nowMs: baseMs,
      frame: 100,
      playerCarIdx: 0,
      playerPos: 2,
      activeCarCount: 2,
    });

    // F. Active race position intact before terminal classification
    const apiActive = buildF1TelemetryApiSnapshot(s.nowMs + 10);
    const ovActive = buildReadOnlyF1OverlayTelemetrySnapshot(s.nowMs + 10);
    assert.equal(apiActive.sessionState, 'ACTIVE');
    assert.equal(apiActive.position, 2);
    assert.equal(ovActive.position, 2);
    assert.equal(ovActive.lapDataAvailable, true);
    assert.equal(ovActive.isLastPosition, true); // P2 of 2 active cars during live LapData

    // A. Initial Packet 8 (frame 105, P2) -> P2 in both API and Overlay
    const p8InitMs = s.nowMs + 100;
    processF1UdpPacketBuffer(
      buildFinalClassificationPacket(
        2026,
        {
          sessionUID: uid,
          frameIdentifier: 105,
          overallFrameIdentifier: 105,
          playerCarIndex: 0,
        },
        [
          { carIndex: 1, position: 1, numLaps: 14, gridPosition: 1, points: 25, resultStatus: 3 },
          { carIndex: 0, position: 2, numLaps: 14, gridPosition: 2, points: 18, resultStatus: 3 },
        ]
      ),
      p8InitMs
    );
    const apiInitP8 = buildF1TelemetryApiSnapshot(p8InitMs + 10);
    const ovInitP8 = buildReadOnlyF1OverlayTelemetrySnapshot(p8InitMs + 10);
    assert.equal(apiInitP8.position, 2);
    assert.equal(ovInitP8.position, 2);
    assert.equal(apiInitP8.sessionState, 'PLAYER_FINISHED');
    assert.equal(ovInitP8.sessionState, 'PLAYER_FINISHED');

    // B & H. Flashback (frame 110 / target 100) -> invalidates prior FinalClassification & LapData in BOTH interfaces
    const flbkMs = p8InitMs + 100;
    processF1UdpPacketBuffer(
      buildEventPacket(
        2026,
        {
          sessionUID: uid,
          frameIdentifier: 110,
          overallFrameIdentifier: 110,
          playerCarIndex: 0,
        },
        'FLBK',
        { flashbackFrameIdentifier: 100, flashbackSessionTime: 10.0 }
      ),
      flbkMs
    );
    const apiPostFlbk = buildF1TelemetryApiSnapshot(flbkMs + 10);
    const ovPostFlbk = buildReadOnlyF1OverlayTelemetrySnapshot(flbkMs + 10);
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, true);
    assert.equal(f1TelemetryState.hasFinalClassificationPacket, false);
    assert.equal(f1TelemetryState.finalClassification, null);
    assert.equal(apiPostFlbk.position, 0);
    assert.equal(ovPostFlbk.position, 0);
    assert.equal(apiPostFlbk.lapDataAvailable, false);
    assert.equal(ovPostFlbk.lapDataAvailable, false);

    // H (continued). Without a new valid Packet 8, live Session heartbeat does NOT restore old classification
    const noNewP8Ms = flbkMs + 80;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: uid,
          frameIdentifier: 115,
          overallFrameIdentifier: 115,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      noNewP8Ms
    );
    assert.equal(buildF1TelemetryApiSnapshot(noNewP8Ms + 10).position, 0);
    assert.equal(buildReadOnlyF1OverlayTelemetrySnapshot(noNewP8Ms + 10).position, 0);

    // C, D & I. New valid Packet 8 (frame 130, P2) -> P2 in BOTH API & Overlay,
    // old LapData stays invalidated, and isLastPosition is NOT promoted by terminal classification
    const newP8Ms = noNewP8Ms + 120;
    const newP8Outcome = processF1UdpPacketBuffer(
      buildFinalClassificationPacket(
        2026,
        {
          sessionUID: uid,
          frameIdentifier: 130,
          overallFrameIdentifier: 130,
          playerCarIndex: 0,
        },
        [
          { carIndex: 1, position: 1, numLaps: 14, gridPosition: 1, points: 25, resultStatus: 3 },
          { carIndex: 0, position: 2, numLaps: 14, gridPosition: 2, points: 18, resultStatus: 3 },
        ]
      ),
      newP8Ms
    );
    assert.equal(newP8Outcome.accepted, true);
    const apiNewP8 = buildF1TelemetryApiSnapshot(newP8Ms + 10);
    const ovNewP8 = buildReadOnlyF1OverlayTelemetrySnapshot(newP8Ms + 10);
    assert.equal(apiNewP8.position, 2);
    assert.equal(ovNewP8.position, 2);
    assert.equal(apiNewP8.sessionState, 'PLAYER_FINISHED');
    assert.equal(ovNewP8.sessionState, 'PLAYER_FINISHED');
    assert.equal(f1TelemetryState.lapDataInvalidatedByFlashback, true);
    assert.equal(apiNewP8.lapDataAvailable, false);
    assert.equal(ovNewP8.lapDataAvailable, false);
    assert.equal(ovNewP8.isLastPosition, false);

    // G. Expired stream (> 12s silence) maintains unavailability semantics in BOTH API and Overlay
    const expiredMs = newP8Ms + 13_000;
    assert.equal(buildF1TelemetryApiSnapshot(expiredMs).position, 0);
    assert.equal(buildReadOnlyF1OverlayTelemetrySnapshot(expiredMs).position, 0);

    // E. New sessionUID does NOT reuse previous session's terminal classification
    const nextSessionUid = 202609040002n;
    const nextSessionMs = newP8Ms + 500;
    processF1UdpPacketBuffer(
      buildSessionPacket(
        2026,
        {
          sessionUID: nextSessionUid,
          frameIdentifier: 10,
          overallFrameIdentifier: 10,
          playerCarIndex: 0,
        },
        {
          sessionType: 15,
          trackId: 42,
          trackLengthM: 5200,
          totalLaps: 14,
          safetyCarStatus: 0,
          marshalZones: GREEN_ZONES,
        }
      ),
      nextSessionMs
    );
    assert.equal(f1TelemetryState.hasFinalClassificationPacket, false);
    assert.equal(f1TelemetryState.finalClassification, null);
    assert.equal(buildF1TelemetryApiSnapshot(nextSessionMs + 10).position, 0);
    assert.equal(buildReadOnlyF1OverlayTelemetrySnapshot(nextSessionMs + 10).position, 0);
  });
});
