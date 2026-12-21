/**
 * Independent Synthetic EA Sports F1 UDP Packet Builder (Formats 2023, 2024, 2025, 2026).
 *
 * INDEPENDENCE & PROVENANCE GUARANTEE (HF01 / F-01):
 * - ZERO imports from `src/server/f1TelemetryEngine.ts` or any production file.
 * - Uses exclusively `./officialUdpLayouts.ts`:
 *   - Formats 2023, 2024, 2025 (`OFFICIAL_EA_UDP_LAYOUTS`): derived independently from published
 *     EA Sports F1 23 / F1 24 / F1 25 UDP specifications (including authentic F1 24 CarDamage 42B
 *     with flWing at +24, and authentic F1 23/24 FinalClassification 45B/1020B without m_resultReason).
 *   - Format 2026 (`INFERRED_UDP_2026_LAYOUT`, `status: 'INFERRED_UNVERIFIED'`): explicitly segregated
 *     24-car layout hypothesis pending official EA 2026 specification or real Windows capture.
 */

import {
  getIndependentUdpLayout,
  type SupportedF1Format,
} from './officialUdpLayouts.ts';

export type { SupportedF1Format } from './officialUdpLayouts.ts';

export interface F1HeaderOptions {
  packetFormat?: number;
  gameYear?: number;
  gameMajorVersion?: number;
  gameMinorVersion?: number;
  packetVersion?: number;
  packetId: number;
  sessionUID?: bigint;
  sessionTime?: number;
  frameIdentifier?: number;
  overallFrameIdentifier?: number;
  playerCarIndex?: number;
  secondaryPlayerCarIndex?: number;
}

export function writeF1Header(buf: Buffer, opts: F1HeaderOptions): void {
  const format = opts.packetFormat ?? 2025;
  const gameYear = opts.gameYear ?? (format % 100);
  buf.writeUInt16LE(format, 0);
  buf.writeUInt8(gameYear, 2);
  buf.writeUInt8(opts.gameMajorVersion ?? 1, 3);
  buf.writeUInt8(opts.gameMinorVersion ?? 0, 4);
  buf.writeUInt8(opts.packetVersion ?? 1, 5);
  buf.writeUInt8(opts.packetId, 6);
  buf.writeBigUInt64LE(opts.sessionUID ?? 1234567890123456789n, 7);
  buf.writeFloatLE(opts.sessionTime ?? 10.5, 15);
  buf.writeUInt32LE(opts.frameIdentifier ?? 100, 19);
  buf.writeUInt32LE(opts.overallFrameIdentifier ?? opts.frameIdentifier ?? 100, 23);
  buf.writeUInt8(opts.playerCarIndex ?? 0, 27);
  buf.writeUInt8(opts.secondaryPlayerCarIndex ?? 255, 28);
}

export interface MotionCarInput {
  carIndex: number;
  x: number;
  y?: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  gLat?: number;
  gLon?: number;
  gVert?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
}

export function buildMotionPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  cars: MotionCarInput[]
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const m = layout.motion;
  const buf = Buffer.alloc(m.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 0 });

  for (const car of cars) {
    if (car.carIndex < 0 || car.carIndex >= layout.maxCars) continue;
    const base = layout.headerSize + car.carIndex * m.stride;
    buf.writeFloatLE(car.x, base + 0);
    buf.writeFloatLE(car.y ?? 0, base + 4);
    buf.writeFloatLE(car.z, base + 8);
    buf.writeFloatLE(car.vx ?? 45, base + 12);
    buf.writeFloatLE(car.vy ?? 0, base + 16);
    buf.writeFloatLE(car.vz ?? 10, base + 20);
    buf.writeInt16LE(32767, base + 24);
    buf.writeInt16LE(0, base + 26);
    buf.writeInt16LE(0, base + 28);
    buf.writeInt16LE(0, base + 30);
    buf.writeInt16LE(0, base + 32);
    buf.writeInt16LE(32767, base + 34);

    if (m.gForceEncoding === 'int16_scaled_1000') {
      buf.writeInt16LE(Math.round((car.gLat ?? 0.5) * 1000), base + m.gForceLateralOffset);
      buf.writeInt16LE(Math.round((car.gLon ?? 0.2) * 1000), base + m.gForceLongitudinalOffset);
      buf.writeInt16LE(Math.round((car.gVert ?? 1.0) * 1000), base + m.gForceVerticalOffset);
    } else {
      buf.writeFloatLE(car.gLat ?? 0.5, base + m.gForceLateralOffset);
      buf.writeFloatLE(car.gLon ?? 0.2, base + m.gForceLongitudinalOffset);
      buf.writeFloatLE(car.gVert ?? 1.0, base + m.gForceVerticalOffset);
    }
    buf.writeFloatLE(car.yaw ?? 0.1, base + m.yawOffset);
    buf.writeFloatLE(car.pitch ?? 0, base + m.pitchOffset);
    buf.writeFloatLE(car.roll ?? 0, base + m.rollOffset);
  }
  return buf;
}

export interface WeatherForecastSampleInput {
  index?: number;
  sessionType?: number;
  timeOffset?: number;
  weather?: number;
  trackTemperature?: number;
  trackTemperatureChange?: number;
  airTemperature?: number;
  airTemperatureChange?: number;
  rainPercentage?: number;
}

export interface SessionPacketInput {
  weather?: number;
  trackTempC?: number;
  airTempC?: number;
  totalLaps?: number;
  trackLengthM?: number;
  sessionType?: number;
  trackId?: number;
  formula?: number;
  sessionTimeLeft?: number;
  sessionDuration?: number;
  pitSpeedLimit?: number;
  gamePaused?: number;
  safetyCarStatus?: number; // 0=NONE, 1=FULL_SC, 2=VSC, 3=FORMATION_LAP
  marshalZones?: Array<{ zoneStart: number; zoneFlag: number }>;
  numWeatherForecastSamples?: number;
  weatherForecastSamples?: WeatherForecastSampleInput[];
  numRedFlagPeriods?: number;
  redFlagsSetting?: number; // m_redFlags rules setting (0=Off, 1=Reduced, 2=Standard, 3=Increased)
  byteLengthOverride?: number;
}

export function buildSessionPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  input: SessionPacketInput = {}
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const s = layout.session;
  const targetSize = input.byteLengthOverride ?? s.packetSize;
  const buf = Buffer.alloc(targetSize, 0);
  if (targetSize >= layout.headerSize) {
    writeF1Header(buf, { ...header, packetFormat: format, packetId: 1 });
  }
  if (targetSize < 44) {
    return buf;
  }

  buf.writeUInt8(input.weather ?? 0, 29);
  buf.writeInt8(input.trackTempC ?? 32, 30);
  buf.writeInt8(input.airTempC ?? 24, 31);
  buf.writeUInt8(input.totalLaps ?? 25, 32);
  buf.writeUInt16LE(input.trackLengthM ?? 5412, 33);
  buf.writeUInt8(input.sessionType ?? 10, 35); // 10 = Race
  buf.writeInt8(input.trackId ?? 3, 36); // 3 = Bahrain
  buf.writeUInt8(input.formula ?? 0, 37);
  buf.writeUInt16LE(input.sessionTimeLeft ?? 1800, 38);
  buf.writeUInt16LE(input.sessionDuration ?? 3600, 40);
  buf.writeUInt8(input.pitSpeedLimit ?? 80, 42);
  buf.writeUInt8(input.gamePaused ?? 0, 43);

  const zones = input.marshalZones ?? [
    { zoneStart: 0.0, zoneFlag: 1 },
    { zoneStart: 0.35, zoneFlag: 1 },
    { zoneStart: 0.7, zoneFlag: 1 },
  ];
  if (targetSize > s.numMarshalZonesOffset) {
    buf.writeUInt8(Math.min(21, zones.length), s.numMarshalZonesOffset);
  }
  for (let i = 0; i < Math.min(21, zones.length); i++) {
    const zBase = s.marshalZonesStartOffset + i * s.marshalZoneStride;
    if (zBase + s.marshalZoneStride > targetSize) break;
    buf.writeFloatLE(zones[i].zoneStart, zBase);
    buf.writeInt8(zones[i].zoneFlag, zBase + 4);
  }

  if (targetSize > s.safetyCarStatusOffset) {
    buf.writeUInt8(input.safetyCarStatus ?? 0, s.safetyCarStatusOffset);
  }

  const samples = input.weatherForecastSamples ?? [];
  if (targetSize > s.numWeatherForecastSamplesOffset) {
    const sampleCount = Math.min(
      s.weatherForecastCount,
      input.numWeatherForecastSamples ?? samples.length
    );
    buf.writeUInt8(sampleCount, s.numWeatherForecastSamplesOffset);
  }
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const slot = sample.index ?? i;
    if (slot < 0 || slot >= s.weatherForecastCount) continue;
    const base = s.weatherForecastStartOffset + slot * s.weatherForecastStride;
    if (base + s.weatherForecastStride > targetSize) continue;
    buf.writeUInt8(sample.sessionType ?? 10, base + 0);
    buf.writeUInt8(sample.timeOffset ?? 5, base + 1);
    buf.writeUInt8(sample.weather ?? 0, base + 2);
    buf.writeInt8(sample.trackTemperature ?? 32, base + 3);
    buf.writeInt8(sample.trackTemperatureChange ?? 2, base + 4);
    buf.writeInt8(sample.airTemperature ?? 24, base + 5);
    buf.writeInt8(sample.airTemperatureChange ?? 2, base + 6);
    buf.writeUInt8(sample.rainPercentage ?? 0, base + 7);
  }

  if (
    input.numRedFlagPeriods !== undefined &&
    targetSize > s.numRedFlagPeriodsOffset
  ) {
    buf.writeUInt8(input.numRedFlagPeriods, s.numRedFlagPeriodsOffset);
  }

  if (
    input.redFlagsSetting !== undefined &&
    s.redFlagsSettingOffset !== null &&
    targetSize > s.redFlagsSettingOffset
  ) {
    buf.writeUInt8(input.redFlagsSetting, s.redFlagsSettingOffset);
  }

  return buf;
}

export interface LapCarInput {
  carIndex: number;
  lastLapTimeMs?: number;
  currentLapTimeMs?: number;
  lapDistance?: number;
  totalDistance?: number;
  carPosition: number;
  currentLapNum?: number;
  pitStatus?: number; // 0=none, 1=pitting, 2=in pit area
  numPitStops?: number;
  sector?: number;
  currentLapInvalid?: number;
  penaltiesSec?: number;
  driverStatus?: number; // 0=in garage, 1=flying lap, 2=in lap, 3=out lap, 4=on track
  resultStatus?: number; // 2=ACTIVE, 3=FINISHED, etc.
}

export function buildLapDataPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  cars: LapCarInput[]
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const l = layout.lapData;
  const buf = Buffer.alloc(l.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 2 });

  // Populate valid default standings 1..maxCars across all slots
  for (let idx = 0; idx < layout.maxCars; idx++) {
    const base = layout.headerSize + idx * l.stride;
    buf.writeUInt32LE(91_200 + idx * 300, base + 0); // m_lastLapTimeInMS
    buf.writeUInt32LE(42_000, base + 4); // m_currentLapTimeInMS
    buf.writeFloatLE(2100 - idx * 60, base + l.lapDistanceOffset);
    buf.writeFloatLE(10_000 + (2100 - idx * 60), base + l.totalDistanceOffset);
    buf.writeUInt8(idx + 1, base + l.carPositionOffset);
    buf.writeUInt8(3, base + l.currentLapNumOffset);
    buf.writeUInt8(0, base + l.pitStatusOffset);
    buf.writeUInt8(4, base + l.driverStatusOffset); // ON_TRACK
    buf.writeUInt8(2, base + l.resultStatusOffset); // ACTIVE
  }

  for (const car of cars) {
    if (car.carIndex < 0 || car.carIndex >= layout.maxCars) continue;
    const base = layout.headerSize + car.carIndex * l.stride;
    if (car.lastLapTimeMs !== undefined) buf.writeUInt32LE(car.lastLapTimeMs, base + 0);
    if (car.currentLapTimeMs !== undefined) buf.writeUInt32LE(car.currentLapTimeMs, base + 4);
    if (car.lapDistance !== undefined) buf.writeFloatLE(car.lapDistance, base + l.lapDistanceOffset);
    if (car.totalDistance !== undefined) buf.writeFloatLE(car.totalDistance, base + l.totalDistanceOffset);
    buf.writeUInt8(car.carPosition, base + l.carPositionOffset);
    buf.writeUInt8(car.currentLapNum ?? 3, base + l.currentLapNumOffset);
    buf.writeUInt8(car.pitStatus ?? 0, base + l.pitStatusOffset);
    if (car.numPitStops !== undefined) buf.writeUInt8(car.numPitStops, base + l.numPitStopsOffset);
    if (car.sector !== undefined) buf.writeUInt8(car.sector, base + l.sectorOffset);
    if (car.currentLapInvalid !== undefined) buf.writeUInt8(car.currentLapInvalid, base + l.currentLapInvalidOffset);
    if (car.penaltiesSec !== undefined) buf.writeUInt8(car.penaltiesSec, base + l.penaltiesSecOffset);
    if (car.driverStatus !== undefined) buf.writeUInt8(car.driverStatus, base + l.driverStatusOffset);
    if (car.resultStatus !== undefined) buf.writeUInt8(car.resultStatus, base + l.resultStatusOffset);
  }

  return buf;
}

export interface EventPacketDetails {
  flashbackFrameIdentifier?: number;
  flashbackSessionTime?: number;
  safetyCarType?: number; // 0=none, 1=full SC, 2=VSC, 3=formation
  safetyCarEventType?: number; // 0=deployed, 1=returning, 2=returned, 3=resume race
  // PENA details (bytes 33..39 in EA F1 23/24/25 EventDataDetails::Penalty)
  penaltyType?: number;
  infringementType?: number;
  vehicleIdx?: number;
  otherVehicleIdx?: number;
  timeSec?: number;
  lapNum?: number;
  placesGained?: number;
}

export function buildEventPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  eventCode: 'SSTA' | 'SEND' | 'CHQF' | 'FLBK' | 'RDFL' | 'LGOT' | 'SCAR' | 'PENA',
  details?: EventPacketDetails
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const buf = Buffer.alloc(layout.event.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 3 });
  buf.write(eventCode, layout.event.eventCodeOffset, 4, 'ascii');

  if (eventCode === 'FLBK') {
    buf.writeUInt32LE(details?.flashbackFrameIdentifier ?? 50, 33);
    buf.writeFloatLE(details?.flashbackSessionTime ?? 8.0, 37);
  } else if (eventCode === 'SCAR') {
    buf.writeUInt8(details?.safetyCarType ?? 1, 33);
    buf.writeUInt8(details?.safetyCarEventType ?? 0, 34);
  } else if (eventCode === 'PENA') {
    buf.writeUInt8(details?.penaltyType ?? 4, 33); // 4 = Time penalty
    buf.writeUInt8(details?.infringementType ?? 3, 34); // 3 = Corner cutting gained time
    buf.writeUInt8(details?.vehicleIdx ?? (header.playerCarIndex ?? 0), 35);
    buf.writeUInt8(details?.otherVehicleIdx ?? 255, 36);
    buf.writeUInt8(details?.timeSec ?? 5, 37);
    buf.writeUInt8(details?.lapNum ?? 1, 38);
    buf.writeUInt8(details?.placesGained ?? 0, 39);
  }

  return buf;
}

export interface ParticipantInput {
  carIndex: number;
  aiControlled?: number;
  driverId?: number;
  teamId?: number;
  raceNumber?: number;
  name: string;
  yourTelemetry?: number;
  showOnlineNames?: number;
}

export function buildParticipantsPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  participants: ParticipantInput[],
  numActiveCars?: number
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const p = layout.participants;
  const buf = Buffer.alloc(p.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 4 });
  buf.writeUInt8(numActiveCars ?? Math.max(participants.length, 20), p.numActiveCarsOffset);

  for (const part of participants) {
    if (part.carIndex < 0 || part.carIndex >= layout.maxCars) continue;
    const base = p.arrayStartOffset + part.carIndex * p.stride;
    buf.writeUInt8(part.aiControlled ?? (part.carIndex === (header.playerCarIndex ?? 0) ? 0 : 1), base + 0);
    if (p.idFieldType === 'uint16') {
      buf.writeUInt16LE(part.driverId ?? part.carIndex + 1, base + p.driverIdOffset);
      buf.writeUInt16LE(part.teamId ?? 0, base + p.teamIdOffset);
    } else {
      buf.writeUInt8(part.driverId ?? part.carIndex + 1, base + p.driverIdOffset);
      buf.writeUInt8(part.teamId ?? 0, base + p.teamIdOffset);
    }
    buf.writeUInt8(part.raceNumber ?? part.carIndex + 1, base + p.raceNumberOffset);
    buf.write(part.name.slice(0, p.nameLength - 1), base + p.nameOffset, p.nameLength - 1, 'utf8');
    buf.writeUInt8(part.yourTelemetry ?? 1, base + p.yourTelemetryOffset);
    buf.writeUInt8(part.showOnlineNames ?? 1, base + p.showOnlineNamesOffset);
  }
  return buf;
}

export interface CarTelemetryInput {
  speedKmh?: number;
  throttle?: number;
  steer?: number;
  brake?: number;
  gear?: number;
  engineRpm?: number;
  drs?: number;
  engineTempC?: number;
  tyresSurfaceTemp?: [number, number, number, number];
  tyresInnerTemp?: [number, number, number, number];
}

export function buildCarTelemetryPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  playerData: CarTelemetryInput = {}
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const t = layout.carTelemetry;
  const buf = Buffer.alloc(t.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 6 });

  const playerIdx = header.playerCarIndex ?? 0;
  const base = layout.headerSize + playerIdx * t.stride;
  buf.writeUInt16LE(playerData.speedKmh ?? 286, base + 0);
  buf.writeFloatLE(playerData.throttle ?? 0.92, base + 2);
  buf.writeFloatLE(playerData.steer ?? 0.05, base + 6);
  buf.writeFloatLE(playerData.brake ?? 0.0, base + 10);
  buf.writeInt8(playerData.gear ?? 7, base + 15);
  buf.writeUInt16LE(playerData.engineRpm ?? 11_400, base + 16);
  buf.writeUInt8(playerData.drs ?? 1, base + 18);

  const surf = playerData.tyresSurfaceTemp ?? [94, 95, 96, 97];
  const inner = playerData.tyresInnerTemp ?? [98, 99, 100, 101];
  for (let i = 0; i < 4; i++) {
    buf.writeUInt8(surf[i], base + 30 + i);
    buf.writeUInt8(inner[i], base + 34 + i);
  }

  if (t.engineTempType === 'uint8') {
    buf.writeUInt8(playerData.engineTempC ?? 102, base + t.engineTempOffset);
  } else {
    buf.writeUInt16LE(playerData.engineTempC ?? 102, base + t.engineTempOffset);
  }

  return buf;
}

export interface CarStatusInput {
  fuelMix?: number; // 0=lean, 1=standard, 2=rich, 3=max
  fuelInTank?: number;
  fuelRemainingLaps?: number;
  maxGears?: number; // uint8 at +21 (typically 8 in F1)
  drsAllowed?: number; // uint8 at +22 (0=not allowed, 1=allowed)
  actualTyreCompound?: number;
  visualTyreCompound?: number; // 16=soft, 17=medium, 18=hard, 7=inter, 8=wet
  tyresAgeLaps?: number;
  vehicleFiaFlags?: number; // -1=invalid, 0=none, 1=green, 2=blue, 3=yellow, 4=red
  ersStoreEnergy?: number; // 0..4_000_000 J
  ersDeployMode?: number;
}

export function buildCarStatusPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  playerData: CarStatusInput = {}
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const st = layout.carStatus;
  const buf = Buffer.alloc(st.packetSize, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 7 });

  const playerIdx = header.playerCarIndex ?? 0;
  const base = layout.headerSize + playerIdx * st.stride;
  buf.writeUInt8(playerData.fuelMix ?? 1, base + 2);
  buf.writeFloatLE(playerData.fuelInTank ?? 18.5, base + 5);
  buf.writeFloatLE(playerData.fuelRemainingLaps ?? 1.4, base + 13);
  buf.writeUInt8(playerData.maxGears ?? 8, base + st.maxGearsOffset);
  buf.writeUInt8(playerData.drsAllowed ?? 1, base + st.drsAllowedOffset);
  buf.writeUInt8(playerData.actualTyreCompound ?? 17, base + 25);
  buf.writeUInt8(playerData.visualTyreCompound ?? 17, base + 26);
  buf.writeUInt8(playerData.tyresAgeLaps ?? 8, base + 27);
  buf.writeInt8(playerData.vehicleFiaFlags ?? 1, base + 28);
  buf.writeFloatLE(playerData.ersStoreEnergy ?? 2_800_000, base + st.ersStoreEnergyOffset);
  buf.writeUInt8(playerData.ersDeployMode ?? 1, base + st.ersDeployModeOffset);

  return buf;
}

export interface FinalClassificationEntryInput {
  carIndex: number;
  position: number;
  numLaps?: number;
  gridPosition?: number;
  points?: number;
  numPitStops?: number;
  resultStatus?: number; // 3 = FINISHED
  resultReason?: number; // F1 25+ only (0 = invalid, 1 = retired, etc.)
  bestLapTimeMs?: number;
  totalRaceTimeSec?: number;
  penaltiesTimeSec?: number;
  numPenalties?: number;
  tyreStintsActual?: number[];
  tyreStintsVisual?: number[];
  tyreStintsEndLaps?: number[];
}

export interface FinalClassificationBuildOptions {
  numCarsOverride?: number;
  byteLengthOverride?: number;
}

export function buildFinalClassificationPacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  entries: FinalClassificationEntryInput[],
  options: FinalClassificationBuildOptions = {}
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const fc = layout.finalClassification;
  const targetSize = options.byteLengthOverride ?? fc.packetSize;
  const buf = Buffer.alloc(targetSize, 0);
  if (targetSize >= layout.headerSize) {
    writeF1Header(buf, { ...header, packetFormat: format, packetId: 8 });
  }
  if (targetSize <= fc.numCarsOffset) {
    return buf;
  }

  buf.writeUInt8(options.numCarsOverride ?? Math.max(entries.length, 20), fc.numCarsOffset);

  for (const entry of entries) {
    if (entry.carIndex < 0 || entry.carIndex >= layout.maxCars) continue;
    const base = fc.arrayStartOffset + entry.carIndex * fc.stride;
    if (base + fc.stride > targetSize) continue;

    buf.writeUInt8(entry.position, base + 0);
    buf.writeUInt8(entry.numLaps ?? 25, base + 1);
    buf.writeUInt8(entry.gridPosition ?? entry.position, base + 2);
    buf.writeUInt8(entry.points ?? 18, base + 3);
    buf.writeUInt8(entry.numPitStops ?? 1, base + 4);
    buf.writeUInt8(entry.resultStatus ?? 3, base + 5); // 3 = FINISHED
    if (fc.hasResultReason) {
      buf.writeUInt8(entry.resultReason ?? 0, base + 6);
    }
    buf.writeUInt32LE(entry.bestLapTimeMs ?? 89_450, base + fc.bestLapTimeOffset);
    buf.writeDoubleLE(entry.totalRaceTimeSec ?? 2310.425, base + fc.totalRaceTimeOffset);
    buf.writeUInt8(entry.penaltiesTimeSec ?? 0, base + fc.penaltiesTimeOffset);
    buf.writeUInt8(entry.numPenalties ?? 0, base + fc.numPenaltiesOffset);

    const actual = entry.tyreStintsActual ?? [17, 18];
    const visual = entry.tyreStintsVisual ?? actual;
    const endLaps = entry.tyreStintsEndLaps ?? [12, 25];
    const count = Math.min(8, actual.length);
    buf.writeUInt8(count, base + fc.numTyreStintsOffset);
    for (let s = 0; s < count; s++) {
      buf.writeUInt8(actual[s] ?? 17, base + fc.tyreStintsActualOffset + s);
      buf.writeUInt8(visual[s] ?? actual[s] ?? 17, base + fc.tyreStintsVisualOffset + s);
      buf.writeUInt8(endLaps[s] ?? 25, base + fc.tyreStintsEndLapsOffset + s);
    }
  }

  return buf;
}

export interface CarDamageInput {
  tyresWear?: [number, number, number, number]; // RL, RR, FL, FR (0..100)
  flWing?: number;
  frWing?: number;
  rearWing?: number;
  floor?: number;
  diffuser?: number;
  sidepod?: number;
  strideOverride?: number;
  wingOffsetOverride?: number;
}

export function buildCarDamagePacket(
  format: SupportedF1Format,
  header: Omit<F1HeaderOptions, 'packetId' | 'packetFormat'>,
  playerData: CarDamageInput = {}
): Buffer {
  const layout = getIndependentUdpLayout(format);
  const stride = playerData.strideOverride ?? layout.carDamage.stride;
  const wingOffset = playerData.wingOffsetOverride ?? layout.carDamage.frontLeftWingOffset;

  const buf = Buffer.alloc(layout.headerSize + layout.maxCars * stride, 0);
  writeF1Header(buf, { ...header, packetFormat: format, packetId: 10 });

  const playerIdx = header.playerCarIndex ?? 0;
  const base = layout.headerSize + playerIdx * stride;
  const wear = playerData.tyresWear ?? [18, 19, 22, 21];
  buf.writeFloatLE(wear[0], base + 0);
  buf.writeFloatLE(wear[1], base + 4);
  buf.writeFloatLE(wear[2], base + 8);
  buf.writeFloatLE(wear[3], base + 12);

  buf.writeUInt8(playerData.flWing ?? 0, base + wingOffset + 0);
  buf.writeUInt8(playerData.frWing ?? 0, base + wingOffset + 1);
  buf.writeUInt8(playerData.rearWing ?? 0, base + wingOffset + 2);
  buf.writeUInt8(playerData.floor ?? 0, base + wingOffset + 3);
  if (wingOffset + 5 < stride) {
    buf.writeUInt8(playerData.diffuser ?? 0, base + wingOffset + 4);
    buf.writeUInt8(playerData.sidepod ?? 0, base + wingOffset + 5);
  }
  return buf;
}
