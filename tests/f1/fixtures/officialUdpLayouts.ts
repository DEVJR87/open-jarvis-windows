/**
 * Independent EA Sports F1 UDP Binary Layout Reference (Test Fixture Ground Truth).
 *
 * CRITICAL INDEPENDENCE INVARIANT (F-01 / HF01):
 * - This module MUST NEVER import from `src/server/f1TelemetryEngine.ts` or any other
 *   production module under `src/`.
 * - All byte sizes and field offsets for formats 2023, 2024, and 2025 are transcribed
 *   independently from the published EA Sports F1 23, F1 24, and F1 25 UDP Specifications
 *   (EA Forums official specification threads & established independent parsers).
 * - Format 2026 (`F1 25 2026 Season Pack`, 24 cars) is explicitly segregated and tagged
 *   `status: 'INFERRED_UNVERIFIED'` because EA Sports has not published an official 2026
 *   UDP PDF specification confirming those 24-car struct changes.
 *
 * Primary External References (Formats 2023–2025):
 * - EA Sports F1 23 UDP Specification (EA Answers HQ / EA Forums): PacketHeader 29B,
 *   Motion 1349B (60B/car), Session 644B, LapData 1131B (50B/car + 2B), Event 45B,
 *   Participants 1306B/1262B, CarTelemetry 1352B (60B/car + 3B), CarStatus 1239B (55B/car),
 *   FinalClassification 1020B (45B/car, no m_resultReason), CarDamage 953B (42B/car, flWing +24).
 * - EA Sports F1 24 UDP Specification (EA Forums): PacketHeader 29B,
 *   Motion 1349B (60B/car), Session 753B, LapData 1285B (57B/car + 2B), Event 45B,
 *   Participants 1350B (60B/car), CarTelemetry 1352B (60B/car + 3B), CarStatus 1239B (55B/car),
 *   FinalClassification 1020B (45B/car, no m_resultReason), CarDamage 953B (42B/car, flWing +24).
 * - EA Sports F1 25 UDP Specification (EA Forums): PacketHeader 29B,
 *   Motion 1349B (60B/car), Session 753B, LapData 1285B (57B/car + 2B), Event 45B,
 *   Participants 1284B (57B/car, 32B name + livery colours), CarTelemetry 1352B (60B/car + 3B),
 *   CarStatus 1239B (55B/car), FinalClassification 1042B (46B/car, added m_resultReason uint8 at +6),
 *   CarDamage 1041B (46B/car, added m_tyresBlisters[4] at +24..+27, flWing shifted to +28).
 */

export type OfficialEaF1Format = 2023 | 2024 | 2025;
export type SupportedF1Format = OfficialEaF1Format | 2026;

export type LayoutVerificationStatus = 'OFFICIAL_EA_SPEC' | 'INFERRED_UNVERIFIED';

export interface IndependentF1UdpLayoutSpec {
  readonly format: SupportedF1Format;
  readonly status: LayoutVerificationStatus;
  readonly specSource: string;
  readonly headerSize: 29;
  readonly maxCars: number;
  readonly motion: {
    readonly stride: number;
    readonly packetSize: number;
    readonly gForceEncoding: 'float32' | 'int16_scaled_1000';
    readonly gForceLateralOffset: number;
    readonly gForceLongitudinalOffset: number;
    readonly gForceVerticalOffset: number;
    readonly yawOffset: number;
    readonly pitchOffset: number;
    readonly rollOffset: number;
  };
  readonly session: {
    readonly packetSize: number;
    readonly numMarshalZonesOffset: number;
    readonly marshalZonesStartOffset: number;
    readonly marshalZoneStride: number;
    readonly safetyCarStatusOffset: number;
    readonly numWeatherForecastSamplesOffset: number;
    readonly weatherForecastStartOffset: number;
    readonly weatherForecastCount: number;
    readonly weatherForecastStride: number;
    readonly numRedFlagPeriodsOffset: number;
    readonly redFlagsSettingOffset: number | null;
  };
  readonly lapData: {
    readonly stride: number;
    readonly trailingBytes: number;
    readonly packetSize: number;
    readonly lapDistanceOffset: number;
    readonly totalDistanceOffset: number;
    readonly carPositionOffset: number;
    readonly currentLapNumOffset: number;
    readonly pitStatusOffset: number;
    readonly numPitStopsOffset: number;
    readonly sectorOffset: number;
    readonly currentLapInvalidOffset: number;
    readonly penaltiesSecOffset: number;
    readonly driverStatusOffset: number;
    readonly resultStatusOffset: number;
  };
  readonly event: {
    readonly packetSize: 45;
    readonly eventCodeOffset: 29;
    readonly detailsOffset: 33;
  };
  readonly participants: {
    readonly numActiveCarsOffset: 29;
    readonly arrayStartOffset: 30;
    readonly stride: number;
    readonly packetSize: number;
    readonly idFieldType: 'uint8' | 'uint16';
    readonly driverIdOffset: number;
    readonly teamIdOffset: number;
    readonly raceNumberOffset: number;
    readonly nameOffset: number;
    readonly nameLength: number;
    readonly yourTelemetryOffset: number;
    readonly showOnlineNamesOffset: number;
  };
  readonly carTelemetry: {
    readonly stride: number;
    readonly trailingBytes: 3;
    readonly packetSize: number;
    readonly engineTempOffset: number;
    readonly engineTempType: 'uint16' | 'uint8';
  };
  readonly carStatus: {
    readonly stride: number;
    readonly packetSize: number;
    readonly maxGearsOffset: number;
    readonly drsAllowedOffset: number;
    readonly ersStoreEnergyOffset: number;
    readonly ersDeployModeOffset: number;
  };
  readonly finalClassification: {
    readonly numCarsOffset: 29;
    readonly arrayStartOffset: 30;
    readonly stride: number;
    readonly packetSize: number;
    readonly hasResultReason: boolean;
    readonly bestLapTimeOffset: number;
    readonly totalRaceTimeOffset: number;
    readonly penaltiesTimeOffset: number;
    readonly numPenaltiesOffset: number;
    readonly numTyreStintsOffset: number;
    readonly tyreStintsActualOffset: number;
    readonly tyreStintsVisualOffset: number;
    readonly tyreStintsEndLapsOffset: number;
  };
  readonly carDamage: {
    readonly stride: number;
    readonly packetSize: number;
    readonly hasTyresBlisters: boolean;
    readonly frontLeftWingOffset: number;
  };
}

export const OFFICIAL_EA_UDP_LAYOUTS: Readonly<Record<OfficialEaF1Format, IndependentF1UdpLayoutSpec>> = {
  2023: {
    format: 2023,
    status: 'OFFICIAL_EA_SPEC',
    specSource: 'EA Sports F1 23 Official UDP Specification (22 cars, tightly packed little-endian)',
    headerSize: 29,
    maxCars: 22,
    motion: {
      stride: 60,
      packetSize: 1349, // 29 + 22 * 60
      gForceEncoding: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    session: {
      packetSize: 644,
      numMarshalZonesOffset: 47,
      marshalZonesStartOffset: 48,
      marshalZoneStride: 5,
      safetyCarStatusOffset: 153,
      numWeatherForecastSamplesOffset: 155,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 56,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 643,
      redFlagsSettingOffset: null,
    },
    lapData: {
      stride: 50,
      trailingBytes: 2,
      packetSize: 1131, // 29 + 22 * 50 + 2
      lapDistanceOffset: 18,
      totalDistanceOffset: 22,
      carPositionOffset: 30,
      currentLapNumOffset: 31,
      pitStatusOffset: 32,
      numPitStopsOffset: 33,
      sectorOffset: 34,
      currentLapInvalidOffset: 35,
      penaltiesSecOffset: 36,
      driverStatusOffset: 42,
      resultStatusOffset: 43,
    },
    event: {
      packetSize: 45,
      eventCodeOffset: 29,
      detailsOffset: 33,
    },
    participants: {
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 58,
      packetSize: 1306, // 29 + 1 + 22 * 58
      idFieldType: 'uint8',
      driverIdOffset: 1,
      teamIdOffset: 3,
      raceNumberOffset: 5,
      nameOffset: 7,
      nameLength: 48,
      yourTelemetryOffset: 55,
      showOnlineNamesOffset: 56,
    },
    carTelemetry: {
      stride: 60,
      trailingBytes: 3,
      packetSize: 1352, // 29 + 22 * 60 + 3
      engineTempOffset: 38,
      engineTempType: 'uint16',
    },
    carStatus: {
      stride: 55,
      packetSize: 1239, // 29 + 22 * 55
      maxGearsOffset: 21,
      drsAllowedOffset: 22,
      ersStoreEnergyOffset: 37,
      ersDeployModeOffset: 41,
    },
    finalClassification: {
      numCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 45,
      packetSize: 1020, // 29 + 1 + 22 * 45 (no m_resultReason in F1 23)
      hasResultReason: false,
      bestLapTimeOffset: 6,
      totalRaceTimeOffset: 10,
      penaltiesTimeOffset: 18,
      numPenaltiesOffset: 19,
      numTyreStintsOffset: 20,
      tyreStintsActualOffset: 21,
      tyreStintsVisualOffset: 29,
      tyreStintsEndLapsOffset: 37,
    },
    carDamage: {
      stride: 42,
      packetSize: 953, // 29 + 22 * 42
      hasTyresBlisters: false,
      frontLeftWingOffset: 24,
    },
  },

  2024: {
    format: 2024,
    status: 'OFFICIAL_EA_SPEC',
    specSource: 'EA Sports F1 24 Official UDP Specification (22 cars, tightly packed little-endian)',
    headerSize: 29,
    maxCars: 22,
    motion: {
      stride: 60,
      packetSize: 1349, // 29 + 22 * 60
      gForceEncoding: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    session: {
      packetSize: 753,
      numMarshalZonesOffset: 47,
      marshalZonesStartOffset: 48,
      marshalZoneStride: 5,
      safetyCarStatusOffset: 153,
      numWeatherForecastSamplesOffset: 155,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 64,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 707,
      redFlagsSettingOffset: 729,
    },
    lapData: {
      stride: 57,
      trailingBytes: 2,
      packetSize: 1285, // 29 + 22 * 57 + 2
      lapDistanceOffset: 20,
      totalDistanceOffset: 24,
      carPositionOffset: 32,
      currentLapNumOffset: 33,
      pitStatusOffset: 34,
      numPitStopsOffset: 35,
      sectorOffset: 36,
      currentLapInvalidOffset: 37,
      penaltiesSecOffset: 38,
      driverStatusOffset: 44,
      resultStatusOffset: 45,
    },
    event: {
      packetSize: 45,
      eventCodeOffset: 29,
      detailsOffset: 33,
    },
    participants: {
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 60,
      packetSize: 1350, // 29 + 1 + 22 * 60
      idFieldType: 'uint8',
      driverIdOffset: 1,
      teamIdOffset: 3,
      raceNumberOffset: 5,
      nameOffset: 7,
      nameLength: 48,
      yourTelemetryOffset: 55,
      showOnlineNamesOffset: 56,
    },
    carTelemetry: {
      stride: 60,
      trailingBytes: 3,
      packetSize: 1352, // 29 + 22 * 60 + 3
      engineTempOffset: 38,
      engineTempType: 'uint16',
    },
    carStatus: {
      stride: 55,
      packetSize: 1239, // 29 + 22 * 55
      maxGearsOffset: 21,
      drsAllowedOffset: 22,
      ersStoreEnergyOffset: 37,
      ersDeployModeOffset: 41,
    },
    finalClassification: {
      numCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 45,
      packetSize: 1020, // 29 + 1 + 22 * 45 (m_resultReason was NOT added until F1 25)
      hasResultReason: false,
      bestLapTimeOffset: 6,
      totalRaceTimeOffset: 10,
      penaltiesTimeOffset: 18,
      numPenaltiesOffset: 19,
      numTyreStintsOffset: 20,
      tyreStintsActualOffset: 21,
      tyreStintsVisualOffset: 29,
      tyreStintsEndLapsOffset: 37,
    },
    carDamage: {
      stride: 42,
      packetSize: 953, // 29 + 22 * 42 (m_tyresBlisters[4] was NOT added until F1 25)
      hasTyresBlisters: false,
      frontLeftWingOffset: 24,
    },
  },

  2025: {
    format: 2025,
    status: 'OFFICIAL_EA_SPEC',
    specSource: 'EA Sports F1 25 Official UDP Specification (22 cars, tightly packed little-endian)',
    headerSize: 29,
    maxCars: 22,
    motion: {
      stride: 60,
      packetSize: 1349, // 29 + 22 * 60
      gForceEncoding: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    session: {
      packetSize: 753,
      numMarshalZonesOffset: 47,
      marshalZonesStartOffset: 48,
      marshalZoneStride: 5,
      safetyCarStatusOffset: 153,
      numWeatherForecastSamplesOffset: 155,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 64,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 707,
      redFlagsSettingOffset: 729,
    },
    lapData: {
      stride: 57,
      trailingBytes: 2,
      packetSize: 1285, // 29 + 22 * 57 + 2
      lapDistanceOffset: 20,
      totalDistanceOffset: 24,
      carPositionOffset: 32,
      currentLapNumOffset: 33,
      pitStatusOffset: 34,
      numPitStopsOffset: 35,
      sectorOffset: 36,
      currentLapInvalidOffset: 37,
      penaltiesSecOffset: 38,
      driverStatusOffset: 44,
      resultStatusOffset: 45,
    },
    event: {
      packetSize: 45,
      eventCodeOffset: 29,
      detailsOffset: 33,
    },
    participants: {
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 57,
      packetSize: 1284, // 29 + 1 + 22 * 57 (name reduced to 32B + livery colours)
      idFieldType: 'uint8',
      driverIdOffset: 1,
      teamIdOffset: 3,
      raceNumberOffset: 5,
      nameOffset: 7,
      nameLength: 32,
      yourTelemetryOffset: 39,
      showOnlineNamesOffset: 40,
    },
    carTelemetry: {
      stride: 60,
      trailingBytes: 3,
      packetSize: 1352, // 29 + 22 * 60 + 3
      engineTempOffset: 38,
      engineTempType: 'uint16',
    },
    carStatus: {
      stride: 55,
      packetSize: 1239, // 29 + 22 * 55
      maxGearsOffset: 21,
      drsAllowedOffset: 22,
      ersStoreEnergyOffset: 37,
      ersDeployModeOffset: 41,
    },
    finalClassification: {
      numCarsOffset: 29,
      arrayStartOffset: 30,
      stride: 46,
      packetSize: 1042, // 29 + 1 + 22 * 46 (adds m_resultReason uint8 at +6)
      hasResultReason: true,
      bestLapTimeOffset: 7,
      totalRaceTimeOffset: 11,
      penaltiesTimeOffset: 19,
      numPenaltiesOffset: 20,
      numTyreStintsOffset: 21,
      tyreStintsActualOffset: 22,
      tyreStintsVisualOffset: 30,
      tyreStintsEndLapsOffset: 38,
    },
    carDamage: {
      stride: 46,
      packetSize: 1041, // 29 + 22 * 46 (adds m_tyresBlisters[4] at +24..+27)
      hasTyresBlisters: true,
      frontLeftWingOffset: 28,
    },
  },
};

/**
 * INFERRED / UNVERIFIED UDP 2026 Layout (24 cars).
 *
 * Explicitly kept separate from `OFFICIAL_EA_UDP_LAYOUTS` because no official EA Sports
 * F1 26 / 2026 Season Pack UDP PDF specification has been published to confirm these
 * 24-car struct sizes (`Motion` 54B, `Participants` 60B, `CarTelemetry` 59B, `CarStatus` 59B).
 */
export const INFERRED_UDP_2026_LAYOUT: IndependentF1UdpLayoutSpec = {
  format: 2026,
  status: 'INFERRED_UNVERIFIED',
  specSource: 'INFERRED_UNVERIFIED (24-car layout hypothesis — pending official EA 2026 spec or real capture)',
  headerSize: 29,
  maxCars: 24,
  motion: {
    stride: 54,
    packetSize: 1325, // 29 + 24 * 54
    gForceEncoding: 'int16_scaled_1000',
    gForceLateralOffset: 36,
    gForceLongitudinalOffset: 38,
    gForceVerticalOffset: 40,
    yawOffset: 42,
    pitchOffset: 46,
    rollOffset: 50,
  },
  session: {
    packetSize: 926,
    numMarshalZonesOffset: 47,
    marshalZonesStartOffset: 48,
    marshalZoneStride: 5,
    safetyCarStatusOffset: 153,
    numWeatherForecastSamplesOffset: 155,
    weatherForecastStartOffset: 156,
    weatherForecastCount: 64,
    weatherForecastStride: 8,
    numRedFlagPeriodsOffset: 707,
    redFlagsSettingOffset: 729,
  },
  lapData: {
    stride: 57,
    trailingBytes: 2,
    packetSize: 1399, // 29 + 24 * 57 + 2
    lapDistanceOffset: 20,
    totalDistanceOffset: 24,
    carPositionOffset: 32,
    currentLapNumOffset: 33,
    pitStatusOffset: 34,
    numPitStopsOffset: 35,
    sectorOffset: 36,
    currentLapInvalidOffset: 37,
    penaltiesSecOffset: 38,
    driverStatusOffset: 44,
    resultStatusOffset: 45,
  },
  event: {
    packetSize: 45,
    eventCodeOffset: 29,
    detailsOffset: 33,
  },
  participants: {
    numActiveCarsOffset: 29,
    arrayStartOffset: 30,
    stride: 60,
    packetSize: 1470, // 29 + 1 + 24 * 60
    idFieldType: 'uint16',
    driverIdOffset: 1,
    teamIdOffset: 5,
    raceNumberOffset: 8,
    nameOffset: 10,
    nameLength: 32,
    yourTelemetryOffset: 42,
    showOnlineNamesOffset: 43,
  },
  carTelemetry: {
    stride: 59,
    trailingBytes: 3,
    packetSize: 1448, // 29 + 24 * 59 + 3
    engineTempOffset: 38,
    engineTempType: 'uint8',
  },
  carStatus: {
    stride: 59,
    packetSize: 1445, // 29 + 24 * 59
    maxGearsOffset: 21,
    drsAllowedOffset: 22,
    ersStoreEnergyOffset: 37,
    ersDeployModeOffset: 41,
  },
  finalClassification: {
    numCarsOffset: 29,
    arrayStartOffset: 30,
    stride: 46,
    packetSize: 1134, // 29 + 1 + 24 * 46
    hasResultReason: true,
    bestLapTimeOffset: 7,
    totalRaceTimeOffset: 11,
    penaltiesTimeOffset: 19,
    numPenaltiesOffset: 20,
    numTyreStintsOffset: 21,
    tyreStintsActualOffset: 22,
    tyreStintsVisualOffset: 30,
    tyreStintsEndLapsOffset: 38,
  },
  carDamage: {
    stride: 46,
    packetSize: 1133, // 29 + 24 * 46
    hasTyresBlisters: true,
    frontLeftWingOffset: 28,
  },
};

export function getIndependentUdpLayout(format: SupportedF1Format): IndependentF1UdpLayoutSpec {
  if (format === 2026) {
    return INFERRED_UDP_2026_LAYOUT;
  }
  return OFFICIAL_EA_UDP_LAYOUTS[format];
}
