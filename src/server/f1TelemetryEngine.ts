import dgram from 'dgram';
import {
  handleF1TrackMapFlashback,
  ingestF1TrackMapSample,
  resetF1TrackMapState,
} from './f1TrackMapEngine';
import {
  buildVirtualStrategyReplyPt,
  evaluateVirtualRaceStrategy,
  type VirtualStrategyQueryKind,
} from './raceStrategyEngine';
import {
  buildMechanicalPunctureQueryReplyPt,
  buildMechanicalRepairabilityQueryReplyPt,
  buildMechanicalSafeFallbackReplyPt,
  buildMechanicalSafetyInputFromTelemetryState,
  buildMechanicalStatusQueryReplyPt,
  buildMechanicalStrategyWarningSuffixPt,
  evaluateEffectiveCombatAuthorization,
  evaluateMechanicalSafety,
  type F1EffectiveCombatAuthorization,
  type F1MechanicalSafetyEvaluation,
  type F1RepairabilityTarget,
} from './mechanicalSafetyEngine';
import {
  analyzeF1MarshalZoneSectors,
  buildRaceControlStatusQueryReplyPt,
  evaluateF1RaceControlIntelligence,
  evaluatePitLanePresenceGuidance,
  formatPendingStopPenaltyLabelPt,
  type F1RaceControlIntelligenceReport,
} from './raceControlIntelligence';
import {
  classifyStintAdvisorQueryPt,
  evaluateFullStintAdvisory,
  getStintAdvisorSampleCounts,
  recordStintAdvisorSample,
  resetStintAdvisorForFlashback,
  resetStintAdvisorForSessionChange,
  type FullStintAdvisoryReport,
  type StintAdvisorEvalContext,
} from './stintAdvisorEngine';
import {
  confirmRadioAlertClientDelivery,
  evaluateRadioArbiterAdmission,
  getRadioAlertDeliveryRecord,
  getRadioArbiterStats,
  reconcileStaleRadioDeliveryRecords,
  registerRadioAlertQueued,
  resetRadioArbiterState,
  resetRadioArbiterTopicCooldowns,
  revalidateRadioAlertCandidate,
  transitionRadioAlertServerState,
  type F1RadioArbiterStats,
  type F1RadioArbiterTier,
  type F1RadioDeliveryRecord,
  type F1RadioSemanticTopic,
  type RadioArbiterClientAckInput,
  type RadioArbiterClientAckResult,
} from './radioArbiter';
import {
  evaluateOpponentWatchesOnLapData,
  evaluateOpponentWatchesOnParticipants,
  evaluateOpponentWatchesOnPenaltyEvent,
  flushPendingOpponentWatchNotifications,
  getActiveOpponentWatchCount,
  getCancelledOpponentWatchAlertIds,
  getCancelledOpponentWatchIds,
  getCancelledOpponentWatchOverflowEpoch,
  handleOpponentWatchesOnFlashback,
  handlePlayerTerminalSessionForOpponentWatches,
  hasPendingOpponentWatchNotifications,
  isOpponentWatchAlertCancelled,
  isOpponentWatchCancelRequest,
  isOpponentWatchCapabilitiesRequest,
  isOpponentWatchCreationIntent,
  isOpponentWatchListRequest,
  notifyOpponentWatchAlertEvicted,
  notifyOpponentWatchAlertExtracted,
  resetOpponentWatchesForSessionChange,
  resolveF1DriverCandidatesConservatively,
  tryHandleF1OpponentWatchCommand,
  type OpponentWatchDispatchMeta,
  type OpponentWatchEnqueueOutcome,
} from './opponentWatchEngine';

// ============================================================================
// TELEMETRIA UDP NATIVA EA SPORTS F1 (F1 23 / F1 24 / F1 25 — PORTA 20777)
// Monitora posição na corrida, volta atual e Safety Car com 0ms de latência!
// ETAPA F1.1: Validação estrita de cabeçalho 29B, sessionUID (uint64 lossless),
// ordenação por overallFrameIdentifier (com suporte a Flashbacks e rollover uint32),
// tabela explícita de formatos suportados, Safety Car no offset 153 e validade
// por categoria de pacote sem valores predefinidos falsos.
// ============================================================================
export type F1AlertPriority = 1 | 2 | 3; // 3 = CRÍTICA (SC, VSC, Punição, Box), 2 = ALTA (Ultrapassagem/Perda), 1 = NORMAL (Volta/DRS/Volta de Formação)
export type F1EngineerUrgencyLevel = 'calm' | 'push' | 'defend' | 'critical';

export type F1SessionLifecycleState =
  | 'INACTIVE'
  | 'ACTIVE'
  | 'CHEQUERED'
  | 'PLAYER_FINISHED'
  | 'SESSION_ENDED';

/**
 * Enumeração oficial do campo m_resultStatus (Packet 2 LapData e Packet 8 FinalClassification):
 * 0 = INVALID
 * 1 = INACTIVE
 * 2 = ACTIVE
 * 3 = FINISHED
 * 4 = DID_NOT_FINISH
 * 5 = DISQUALIFIED
 * 6 = NOT_CLASSIFIED
 * 7 = RETIRED
 */
export enum F1PlayerResultStatus {
  INVALID = 0,
  INACTIVE = 1,
  ACTIVE = 2,
  FINISHED = 3,
  DID_NOT_FINISH = 4,
  DISQUALIFIED = 5,
  NOT_CLASSIFIED = 6,
  RETIRED = 7,
}

/**
 * Enumeração oficial do campo m_safetyCarStatus no Packet 1 (offset absoluto 153):
 * 0 = NONE (Sem Safety Car)
 * 1 = FULL_SAFETY_CAR (Safety Car completo)
 * 2 = VIRTUAL_SAFETY_CAR (Virtual Safety Car)
 * 3 = FORMATION_LAP (Volta de formação — NUNCA classificar como Bandeira Vermelha)
 */
export enum F1SafetyCarStatus {
  NONE = 0,
  FULL_SAFETY_CAR = 1,
  VIRTUAL_SAFETY_CAR = 2,
  FORMATION_LAP = 3,
}

export type F1PacketCategory =
  | 'motion'
  | 'session'
  | 'lap'
  | 'participants'
  | 'carTelemetry'
  | 'carStatus'
  | 'carDamage';

export type F1PacketRejectReason =
  | 'none'
  | 'packet_too_short'
  | 'unsupported_format'
  | 'invalid_header'
  | 'duplicate_frame'
  | 'out_of_order_frame'
  | 'payload_truncated'
  | 'layout_unverified';

export interface F1PacketHeaderInfo {
  packetFormat: number;
  gameYear: number;
  gameMajorVersion: number;
  gameMinorVersion: number;
  packetVersion: number;
  packetId: number;
  sessionUidBigInt: bigint;
  sessionUID: string;
  sessionTime: number;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  playerCarIndex: number;
  secondaryPlayerCarIndex: number;
}

export interface F1PacketProcessOutcome {
  accepted: boolean;
  reason: F1PacketRejectReason;
  packetId: number | null;
  packetFormat: number | null;
  sessionUID: string;
  sessionResetTriggered: boolean;
  playerCarChanged: boolean;
  formatChanged: boolean;
  flashbackDetected: boolean;
}

export interface F1UdpFormatSpec {
  packetFormat: number;
  label: string;
  headerSize: number;
  maxCars: number;
  candidateCarCounts: readonly number[];
  motionPacket: {
    officialStride: number;
    officialPacketSize: number;
    gForceType: 'float32' | 'int16_scaled_1000';
    gForceLateralOffset: number;
    gForceLongitudinalOffset: number;
    gForceVerticalOffset: number;
    yawOffset: number;
    pitchOffset: number;
    rollOffset: number;
  };
  participantsPacket: {
    supported: boolean;
    numActiveCarsOffset: number;
    arrayStartOffset: number;
    officialStride: number;
    officialPacketSize: number;
    idFieldType: 'uint8' | 'uint16';
    driverIdOffset: number;
    networkIdOffset: number;
    teamIdOffset: number;
    myTeamOffset: number;
    raceNumberOffset: number;
    nationalityOffset: number;
    nameOffset: number;
    nameLength: number;
    yourTelemetryOffset: number;
    showOnlineNamesOffset: number;
    techLevelOffset: number;
    platformOffset: number;
    numColoursOffset: number;
    liveryColoursOffset: number;
  };
  sessionPacket: {
    minLength: number;
    officialPacketSize: number;
    preMarshalFieldsBytes: number;
    marshalZoneCount: number;
    marshalZoneStride: number;
    numMarshalZonesOffset: number;
    safetyCarStatusOffset: number;
    weatherForecastStartOffset: number;
    weatherForecastCount: number;
    weatherForecastStride: number;
    numRedFlagPeriodsOffset: number;
    redFlagsSettingOffset: number | null;
  };
  lapDataPacket: {
    minStride: number;
    maxStride: number;
    officialStride: number;
    officialPosOffset: number;
    priorityPosOffsets: readonly number[];
  };
  carTelemetryPacket: {
    minStride: number;
    maxStride: number;
    officialStride: number;
    officialTrailingBytes: number;
    officialPacketSize: number;
    engineTempOffset: number;
    engineTempType: 'uint16' | 'uint8';
    tyresPressureOffset: number;
    surfaceTypeOffset: number;
  };
  carStatusPacket: {
    minStride: number;
    maxStride: number;
    officialStride: number;
    officialTrailingBytes: number;
    officialPacketSize: number;
    ersOffset: number;
  };
  carDamagePacket: {
    minStride: number;
    maxStride: number;
    officialStride: number;
    wingDamageOffset: number;
  };
}

/**
 * Tabela explícita de especificações de formato UDP com validação e limites próprios.
 * Formatos sem implementação demonstrada são rejeitados de forma segura.
 * Para Packet 1 (Session):
 * - PacketHeader: 29 bytes (offsets 0..28)
 * - Campos anteriores à matriz MarshalZone: 19 bytes (offsets 29..47, numMarshalZones no offset 47)
 * - MarshalZone: matriz fixa de 21 elementos x 5 bytes = 105 bytes (offsets 48..152)
 * - safetyCarStatus: offset absoluto 153 (29 + 19 + 21 * 5 = 153)
 *
 * Referências estruturais 2025 vs 2026:
 * - F1 25 UDP 2025 (22 carros):
 *   - CarTelemetryData: 60B/carro (Packet 6 = 29 + 22*60 + 3 = 1352B, engineTemperature = uint16 no offset 38, tyresPressure no offset 40)
 *   - CarStatusData: 55B/carro (Packet 7 = 29 + 22*55 = 1239B)
 * - F1 25 Season Pack UDP 2026 (24 carros):
 *   - CarTelemetryData: 59B/carro (Packet 6 = 29 + 24*59 + 3 = 1448B, engineTemperature = uint8 no offset 38, tyresPressure no offset 39)
 *   - CarStatusData: 59B/carro (Packet 7 = 29 + 24*59 = 1445B)
 */
export const SUPPORTED_F1_UDP_FORMAT_SPECS: Readonly<
  Record<number, F1UdpFormatSpec>
> = {
  2023: {
    packetFormat: 2023,
    label: 'F1 23 UDP 2023',
    headerSize: 29,
    maxCars: 22,
    candidateCarCounts: [22, 20],
    motionPacket: {
      officialStride: 60,
      officialPacketSize: 1349,
      gForceType: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    participantsPacket: {
      supported: false,
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      officialStride: 56,
      officialPacketSize: 1262,
      idFieldType: 'uint8',
      driverIdOffset: 1,
      networkIdOffset: 2,
      teamIdOffset: 3,
      myTeamOffset: 4,
      raceNumberOffset: 5,
      nationalityOffset: 6,
      nameOffset: 7,
      nameLength: 48,
      yourTelemetryOffset: 55,
      showOnlineNamesOffset: 55,
      techLevelOffset: 55,
      platformOffset: 55,
      numColoursOffset: 55,
      liveryColoursOffset: 55,
    },
    sessionPacket: {
      minLength: 154,
      officialPacketSize: 644,
      preMarshalFieldsBytes: 19,
      marshalZoneCount: 21,
      marshalZoneStride: 5,
      numMarshalZonesOffset: 47,
      safetyCarStatusOffset: 153,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 56,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 643,
      redFlagsSettingOffset: null,
    },
    lapDataPacket: {
      minStride: 48,
      maxStride: 64,
      officialStride: 50,
      officialPosOffset: 30,
      priorityPosOffsets: [30, 31, 32, 33, 34, 35],
    },
    carTelemetryPacket: {
      minStride: 56,
      maxStride: 68,
      officialStride: 60,
      officialTrailingBytes: 3,
      officialPacketSize: 1352,
      engineTempOffset: 38,
      engineTempType: 'uint16',
      tyresPressureOffset: 40,
      surfaceTypeOffset: 56,
    },
    carStatusPacket: {
      minStride: 52,
      maxStride: 64,
      officialStride: 55,
      officialTrailingBytes: 0,
      officialPacketSize: 1239,
      ersOffset: 37,
    },
    carDamagePacket: {
      minStride: 40,
      maxStride: 52,
      officialStride: 42,
      wingDamageOffset: 24,
    },
  },
  2024: {
    packetFormat: 2024,
    label: 'F1 24 UDP 2024',
    headerSize: 29,
    maxCars: 22,
    candidateCarCounts: [22, 20],
    motionPacket: {
      officialStride: 60,
      officialPacketSize: 1349,
      gForceType: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    participantsPacket: {
      supported: false,
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      officialStride: 60,
      officialPacketSize: 1350,
      idFieldType: 'uint8',
      driverIdOffset: 1,
      networkIdOffset: 2,
      teamIdOffset: 3,
      myTeamOffset: 4,
      raceNumberOffset: 5,
      nationalityOffset: 6,
      nameOffset: 7,
      nameLength: 48,
      yourTelemetryOffset: 55,
      showOnlineNamesOffset: 56,
      techLevelOffset: 57,
      platformOffset: 59,
      numColoursOffset: 59,
      liveryColoursOffset: 59,
    },
    sessionPacket: {
      minLength: 154,
      officialPacketSize: 753,
      preMarshalFieldsBytes: 19,
      marshalZoneCount: 21,
      marshalZoneStride: 5,
      numMarshalZonesOffset: 47,
      safetyCarStatusOffset: 153,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 64,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 707,
      redFlagsSettingOffset: 729,
    },
    lapDataPacket: {
      minStride: 50,
      maxStride: 66,
      officialStride: 57,
      officialPosOffset: 32,
      priorityPosOffsets: [32, 30, 31, 33, 34, 35],
    },
    carTelemetryPacket: {
      minStride: 56,
      maxStride: 68,
      officialStride: 60,
      officialTrailingBytes: 3,
      officialPacketSize: 1352,
      engineTempOffset: 38,
      engineTempType: 'uint16',
      tyresPressureOffset: 40,
      surfaceTypeOffset: 56,
    },
    carStatusPacket: {
      minStride: 52,
      maxStride: 64,
      officialStride: 55,
      officialTrailingBytes: 0,
      officialPacketSize: 1239,
      ersOffset: 37,
    },
    carDamagePacket: {
      minStride: 42,
      maxStride: 54,
      officialStride: 42,
      wingDamageOffset: 24,
    },
  },
  2025: {
    packetFormat: 2025,
    label: 'F1 25 UDP 2025',
    headerSize: 29,
    maxCars: 22,
    candidateCarCounts: [22, 20],
    motionPacket: {
      officialStride: 60,
      officialPacketSize: 1349,
      gForceType: 'float32',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 40,
      gForceVerticalOffset: 44,
      yawOffset: 48,
      pitchOffset: 52,
      rollOffset: 56,
    },
    participantsPacket: {
      supported: true,
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      officialStride: 57,
      officialPacketSize: 1284,
      idFieldType: 'uint8',
      driverIdOffset: 1,
      networkIdOffset: 2,
      teamIdOffset: 3,
      myTeamOffset: 4,
      raceNumberOffset: 5,
      nationalityOffset: 6,
      nameOffset: 7,
      nameLength: 32,
      yourTelemetryOffset: 39,
      showOnlineNamesOffset: 40,
      techLevelOffset: 41,
      platformOffset: 43,
      numColoursOffset: 44,
      liveryColoursOffset: 45,
    },
    sessionPacket: {
      minLength: 154,
      officialPacketSize: 753,
      preMarshalFieldsBytes: 19,
      marshalZoneCount: 21,
      marshalZoneStride: 5,
      numMarshalZonesOffset: 47,
      safetyCarStatusOffset: 153,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 64,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 707,
      redFlagsSettingOffset: 729,
    },
    lapDataPacket: {
      minStride: 50,
      maxStride: 66,
      officialStride: 57,
      officialPosOffset: 32,
      priorityPosOffsets: [32, 30, 31, 33, 34, 35],
    },
    carTelemetryPacket: {
      minStride: 56,
      maxStride: 68,
      officialStride: 60,
      officialTrailingBytes: 3,
      officialPacketSize: 1352,
      engineTempOffset: 38,
      engineTempType: 'uint16',
      tyresPressureOffset: 40,
      surfaceTypeOffset: 56,
    },
    carStatusPacket: {
      minStride: 52,
      maxStride: 64,
      officialStride: 55,
      officialTrailingBytes: 0,
      officialPacketSize: 1239,
      ersOffset: 37,
    },
    carDamagePacket: {
      minStride: 42,
      maxStride: 54,
      officialStride: 46,
      wingDamageOffset: 28,
    },
  },
  2026: {
    packetFormat: 2026,
    label: 'F1 25 2026 Season Pack (24 Carros)',
    headerSize: 29,
    maxCars: 24,
    candidateCarCounts: [24, 22, 20],
    motionPacket: {
      officialStride: 54,
      officialPacketSize: 1325,
      gForceType: 'int16_scaled_1000',
      gForceLateralOffset: 36,
      gForceLongitudinalOffset: 38,
      gForceVerticalOffset: 40,
      yawOffset: 42,
      pitchOffset: 46,
      rollOffset: 50,
    },
    participantsPacket: {
      supported: true,
      numActiveCarsOffset: 29,
      arrayStartOffset: 30,
      officialStride: 60,
      officialPacketSize: 1470,
      idFieldType: 'uint16',
      driverIdOffset: 1,
      networkIdOffset: 3,
      teamIdOffset: 5,
      myTeamOffset: 7,
      raceNumberOffset: 8,
      nationalityOffset: 9,
      nameOffset: 10,
      nameLength: 32,
      yourTelemetryOffset: 42,
      showOnlineNamesOffset: 43,
      techLevelOffset: 44,
      platformOffset: 46,
      numColoursOffset: 47,
      liveryColoursOffset: 48,
    },
    sessionPacket: {
      minLength: 154,
      officialPacketSize: 926,
      preMarshalFieldsBytes: 19,
      marshalZoneCount: 21,
      marshalZoneStride: 5,
      numMarshalZonesOffset: 47,
      safetyCarStatusOffset: 153,
      weatherForecastStartOffset: 156,
      weatherForecastCount: 64,
      weatherForecastStride: 8,
      numRedFlagPeriodsOffset: 707,
      redFlagsSettingOffset: 729,
    },
    lapDataPacket: {
      minStride: 50,
      maxStride: 68,
      officialStride: 57,
      officialPosOffset: 32,
      priorityPosOffsets: [32, 30, 31, 33, 34, 35],
    },
    carTelemetryPacket: {
      minStride: 56,
      maxStride: 68,
      officialStride: 59,
      officialTrailingBytes: 3,
      officialPacketSize: 1448,
      engineTempOffset: 38,
      engineTempType: 'uint8',
      tyresPressureOffset: 39,
      surfaceTypeOffset: 55,
    },
    carStatusPacket: {
      minStride: 52,
      maxStride: 66,
      officialStride: 59,
      officialTrailingBytes: 0,
      officialPacketSize: 1445,
      ersOffset: 37,
    },
    carDamagePacket: {
      minStride: 42,
      maxStride: 56,
      officialStride: 46,
      wingDamageOffset: 28,
    },
  },
};

export function getSupportedF1FormatSpec(
  packetFormat: number
): F1UdpFormatSpec | null {
  return Object.prototype.hasOwnProperty.call(
    SUPPORTED_F1_UDP_FORMAT_SPECS,
    packetFormat
  )
    ? SUPPORTED_F1_UDP_FORMAT_SPECS[packetFormat]
    : null;
}

export const F1_CATEGORY_DEFAULT_MAX_AGE_MS = 12000;
// Política específica de frescura para decisões de Race Control / autorização de combate (F1.4-C1.4.1, DEF-09):
// - Packet 1 (Session) emitido a 2 Hz (500 ms): 4500 ms tolera até ~8 pacotes perdidos + jitter.
// - Packet 2 (LapData) e Packet 7 (CarStatus) emitidos a 20–60 Hz (16–50 ms): 2500 ms tolera ~50–150 pacotes perdidos + jitter.
// - Packet 3 (SCAR) assíncrono: janela de correlação de 8000 ms para reconciliação com Packet 1.
export const F1_RACE_CONTROL_SESSION_MAX_AGE_MS = 4500;
export const F1_RACE_CONTROL_LAP_MAX_AGE_MS = 2500;
export const F1_RACE_CONTROL_STATUS_MAX_AGE_MS = 2500;
export const F1_RACE_CONTROL_SCAR_CORRELATION_MAX_AGE_MS = 8000;
export const F1_VOICE_ALERT_MAX_AGE_MS = 10000;
export const F1_TERMINAL_FALLBACK_TIMEOUT_MS = 15000;
export const F1_EVENT_PACKET_SIZE_BYTES = 45;
export const F1_FINAL_CLASSIFICATION_STRIDE_BYTES = 46;
export const F1_CAR_DAMAGE_OFFICIAL_STRIDE_BYTES = 46;
export const F1_COLLISION_DEDUP_WINDOW_MS = 4000;
export const F1_COLLISION_STAGE1_WAIT_MS = 350;
export const F1_COLLISION_MAX_WAIT_TIMEOUT_MS = 3000;
export const F1_MAX_DEDUP_ENTRIES = 120;
// Janela de retransmissão PENA: captura retransmissões do mesmo evento (até 15 frames de simulação ~250ms a 60Hz e 1.5s)
// sem suprimir uma segunda advertência legítima noutra curva da mesma volta.
export const F1_PENA_RETRANSMIT_MAX_FRAME_DELTA = 15;
export const F1_PENA_RETRANSMIT_WINDOW_SEC = 1.5;
export const F1_PENA_RETRANSMIT_WINDOW_MS = 1500;
// Janela de correlação bidirecional Packet 2 (LapData) <-> Packet 3 (PENA) para a mesma ocorrência oficial
export const F1_CROSS_PACKET_CORRELATION_MAX_FRAME_DELTA = 180;
export const F1_CROSS_PACKET_CORRELATION_WINDOW_MS = 3000;
export const F1_MAX_RADIO_ALERT_HISTORY = 50;

export const F1_VOICE_ALERT_QUEUE_MAX_CAPACITY = 4;

export type F1VoiceAlertSource = 'f1_tactical' | 'f1_terminal';

export type F1VoiceAlertCategory =
  | 'tactical'
  | 'terminal_summary'
  | 'terminal'
  | 'combat_attack'
  | 'combat_defend'
  | 'combat_ers'
  | 'combat_drs'
  | 'race_control'
  | 'collision_contact'
  | 'collision_inspection'
  | 'collision_damage'
  | 'car_damage'
  | 'damage'
  | 'tyre'
  | 'fuel'
  | 'penalty'
  | 'warning'
  | 'lap_invalidated'
  | 'lap_invalid'
  | 'penalty_served'
  | 'pit'
  | 'opponent_watch';

export type F1RaceControlState =
  | 'GREEN'
  | 'FULL_SAFETY_CAR'
  | 'VIRTUAL_SAFETY_CAR'
  | 'SAFETY_CAR_RETURNING'
  | 'RESTART_PENDING'
  | 'YELLOW_LOCAL'
  | 'RED_FLAG'
  | 'FORMATION_LAP'
  | 'UNKNOWN'
  | 'SESSION_INACTIVE'
  | 'SESSION_TERMINAL';

export type F1MechanicalUrgencyLevel = 'critical' | 'warning' | 'normal';

export interface F1MarshalZoneRecord {
  zoneStart: number;
  zoneFlag: number; // -1 = inválido/desconhecido, 0 = nenhuma, 1 = verde, 2 = azul, 3 = amarela
}

export function isF1CombatAlertCategory(
  category?: string | null
): boolean {
  return (
    category === 'combat_attack' ||
    category === 'combat_defend' ||
    category === 'combat_ers' ||
    category === 'combat_drs'
  );
}

export type F1CollisionSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | null;

export type F1CollisionInspectionState =
  | 'WAITING_POST_DAMAGE'
  | 'PENDING_PACKET_10'
  | 'STAGE1_ANNOUNCED_WAITING_PACKET_10'
  | 'RESOLVED'
  | 'TIMED_OUT';

export interface F1CarDamageSnapshot {
  sessionUID: string;
  playerCarIndex: number;
  overallFrameIdentifier: number;
  frameIdentifier?: number;
  recordedAtMs: number;
  tyresWear: F1TyresFour;
  tyresDamage: F1TyresFour;
  brakesDamage: F1TyresFour;
  tyreBlisters: F1TyresFour;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  diffuserDamage: number;
  sidepodDamage: number;
  drsFault: number;
  ersFault: number;
  gearBoxDamage: number;
  engineDamage: number;
  engineMGUHWear: number;
  engineESWear: number;
  engineCEWear: number;
  engineICEWear: number;
  engineMGUKWear: number;
  engineTCWear: number;
  engineBlown: number;
  engineSeized: number;
}

export interface F1PendingCollisionInspection {
  sessionUID: string;
  playerCarIndex: number;
  incidentId: string;
  collisionAtMs: number;
  collisionFrameIdentifier: number;
  vehicle1Idx: number;
  vehicle2Idx: number;
  otherVehicleIdx: number;
  collisionSeverity: F1CollisionSeverity;
  inspectionState: F1CollisionInspectionState;
  stage1AlertEmitted: boolean;
  baselineDamageSnapshot: F1CarDamageSnapshot | null;
  resolutionSummaryPt?: string;
}

export interface F1PenaltyEventRecord {
  sessionUID: string;
  recordedAtMs: number;
  overallFrameIdentifier: number;
  frameIdentifier?: number;
  sessionTime?: number;
  penaltyType: number;
  penaltyTypeLabelPt: string;
  infringementType: number;
  infringementTypeLabelPt: string;
  vehicleIdx: number;
  otherVehicleIdx: number;
  timeSec: number;
  lapNum: number;
  placesGained: number;
}

/**
 * Mapeamento oficial do campo penaltyType (Packet 3 Event 'PENA'):
 * 0  = Drive Through
 * 1  = Stop Go
 * 2  = Grid Penalty
 * 3  = Penalty Reminder
 * 4  = Time Penalty
 * 5  = Warning
 * 6  = Disqualified
 * 7  = Removed from formation lap
 * 8  = Parked too long timer
 * 9  = Tyre regulations
 * 10 = This lap invalidated
 * 11 = This and next lap invalidated
 * 12 = This lap invalidated without reason
 * 13 = This and next lap invalidated without reason
 * 14 = This and previous lap invalidated
 * 15 = This and previous lap invalidated without reason
 * 16 = Retired
 * 17 = Black flag timer
 */
export const F1_PENALTY_TYPE_LABELS_PT: Readonly<Record<number, string>> = {
  0: 'Drive Through',
  1: 'Stop Go',
  2: 'Penalização de grelha',
  3: 'Lembrete de penalização',
  4: 'Penalização de tempo',
  5: 'Advertência',
  6: 'Desqualificado',
  7: 'Removido da volta de formação',
  8: 'Temporizador por permanência excessiva parado',
  9: 'Infração de regulamento de pneus',
  10: 'Volta atual invalidada',
  11: 'Volta atual e seguinte invalidadas',
  12: 'Volta atual invalidada sem motivo especificado',
  13: 'Volta atual e seguinte invalidadas sem motivo especificado',
  14: 'Volta atual e anterior invalidadas',
  15: 'Volta atual e anterior invalidadas sem motivo especificado',
  16: 'Abandono',
  17: 'Temporizador de bandeira preta',
};

export function getF1PenaltyTypeLabelPt(penaltyType: number): string {
  if (
    Object.prototype.hasOwnProperty.call(F1_PENALTY_TYPE_LABELS_PT, penaltyType)
  ) {
    return F1_PENALTY_TYPE_LABELS_PT[penaltyType];
  }
  return `Penalização (código ${penaltyType})`;
}

/**
 * Mapeamento oficial do campo infringementType (Packet 3 Event 'PENA', códigos 0..54):
 * Cada código possui uma descrição própria e distinta em português de Portugal (PT-PT).
 */
export const F1_INFRINGEMENT_TYPE_LABELS_PT: Readonly<Record<number, string>> =
  {
    0: 'bloqueio por condução lenta',
    1: 'bloqueio por condução em sentido contrário',
    2: 'marcha-atrás na linha de partida',
    3: 'colisão grave',
    4: 'colisão ligeira',
    5: 'colisão sem devolver a posição',
    6: 'colisão sem devolver múltiplas posições',
    7: 'corte de curva com ganho de tempo',
    8: 'ultrapassagem por corte de curva',
    9: 'múltiplas ultrapassagens por corte de curva',
    10: 'transposição da linha de saída da via das boxes',
    11: 'bandeiras azuis ignoradas',
    12: 'bandeiras amarelas ignoradas',
    13: 'Drive Through ignorado',
    14: 'excesso de penalizações Drive Through',
    15: 'lembrete para cumprir Drive Through nas próximas voltas',
    16: 'lembrete para cumprir Drive Through nesta volta',
    17: 'excesso de velocidade na via das boxes',
    18: 'permanência excessiva parado',
    19: 'incumprimento do regulamento de pneus',
    20: 'acumulação excessiva de penalizações',
    21: 'acumulação de múltiplas advertências',
    22: 'aproximação ao limite de desqualificação',
    23: 'seleção inválida de composto único no regulamento de pneus',
    24: 'seleção inválida de múltiplos compostos no regulamento de pneus',
    25: 'corte de curva',
    26: 'saída larga de pista',
    27: 'corte de curva ou saída larga com ganho ligeiro de tempo',
    28: 'corte de curva ou saída larga com ganho significativo de tempo',
    29: 'corte de curva ou saída larga com ganho extremo de tempo',
    30: 'contacto com o muro',
    31: 'utilização de Flashback',
    32: 'reposição em pista',
    33: 'bloqueio na via das boxes',
    34: 'falsa partida',
    35: 'colisão com o Safety Car',
    36: 'ultrapassagem ilegal sob Safety Car',
    37: 'excesso de ritmo sob Safety Car',
    38: 'excesso de ritmo sob Safety Car Virtual',
    39: 'velocidade abaixo do permitido na volta de formação',
    40: 'paragem indevida na volta de formação',
    41: 'falha mecânica',
    42: 'danos terminais',
    43: 'distância excessiva atrás do Safety Car',
    44: 'temporizador de bandeira preta',
    45: 'penalização Stop Go não cumprida',
    46: 'penalização Drive Through não cumprida',
    47: 'alteração de componente do motor',
    48: 'substituição da caixa de velocidades',
    49: 'alteração em regime de Parque Fechado',
    50: 'penalização de grelha da liga',
    51: 'penalização por repetição de tentativa',
    52: 'ganho ilegal de tempo',
    53: 'paragem obrigatória nas boxes',
    54: 'atributo regulamentar atribuído',
  };

export function getF1InfringementTypeLabelPt(infringementType: number): string {
  if (
    infringementType >= 0 &&
    infringementType <= 54 &&
    Object.prototype.hasOwnProperty.call(
      F1_INFRINGEMENT_TYPE_LABELS_PT,
      infringementType
    )
  ) {
    return F1_INFRINGEMENT_TYPE_LABELS_PT[infringementType];
  }
  return `infração registada (código ${infringementType})`;
}

export type F1PenaltySportingConsequence =
  | 'drive_through'
  | 'stop_go'
  | 'grid_penalty'
  | 'penalty_reminder'
  | 'time_penalty'
  | 'warning'
  | 'disqualified'
  | 'removed_formation_lap'
  | 'parked_too_long_timer'
  | 'tyre_regulations'
  | 'lap_invalidated_current'
  | 'lap_invalidated_previous'
  | 'lap_invalidated_next'
  | 'lap_invalidated_current_and_next'
  | 'lap_invalidated_current_and_previous'
  | 'retired'
  | 'black_flag_timer'
  | 'other';

export interface F1ClassifiedPenaltyEvent {
  consequence: F1PenaltySportingConsequence;
  penaltyTypeLabelPt: string;
  infringementCausePt: string;
  affectedLaps: number[];
  radioMessagePt: string;
  priority: F1AlertPriority;
  category: F1VoiceAlertCategory;
  correlationKind: 'warning' | 'time_penalty' | 'drive_through' | 'stop_go' | null;
}

/**
 * Classifica rigorosamente um evento PENA (Packet 3) separando:
 * - Consequência desportiva oficial (determinada exclusivamente por `penaltyType`)
 * - Causa da infração (determinada por `infringementType`, nunca inferindo invalidação)
 * - Âmbito exato das voltas afetadas (atual, anterior, seguinte) em função de `lapNum` vs `currentLap`.
 */
export function classifyF1PenaltyEvent(params: {
  penaltyType: number;
  infringementType: number;
  otherVehicleIdx: number;
  timeSec: number;
  lapNum: number;
  currentLap: number;
}): F1ClassifiedPenaltyEvent {
  const {
    penaltyType,
    infringementType,
    otherVehicleIdx,
    timeSec,
    lapNum,
    currentLap,
  } = params;
  const penaltyTypeLabelPt = getF1PenaltyTypeLabelPt(penaltyType);
  const infringementCausePt = getF1InfringementTypeLabelPt(infringementType);
  const hasExplicitReason = infringementType !== 54;
  const validTimeSec = timeSec > 0 && timeSec !== 255 ? timeSec : 0;

  if (penaltyType === 0) {
    const msg =
      infringementType === 13 || infringementType === 46 || !hasExplicitReason
        ? 'Recebemos uma penalização de passagem pela via das boxes. Temos de a cumprir.'
        : `Recebemos uma penalização de passagem pela via das boxes por ${infringementCausePt}. Temos de a cumprir.`;
    return {
      consequence: 'drive_through',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 3,
      category: 'penalty',
      correlationKind: 'drive_through',
    };
  }

  if (penaltyType === 1) {
    const stopTimeClause =
      validTimeSec > 0 ? ` de ${validTimeSec} segundos` : '';
    const msg =
      infringementType === 45 || !hasExplicitReason
        ? `Recebemos uma penalização de Stop and Go${stopTimeClause}. Prepara a paragem para cumprir.`
        : `Recebemos uma penalização de Stop and Go${stopTimeClause} por ${infringementCausePt}. Prepara a paragem para cumprir.`;
    return {
      consequence: 'stop_go',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 3,
      category: 'penalty',
      correlationKind: 'stop_go',
    };
  }

  if (penaltyType === 2) {
    const msg =
      infringementType === 50
        ? 'Penalização de grelha da liga confirmada.'
        : !hasExplicitReason
        ? 'Recebemos uma penalização de grelha.'
        : `Recebemos uma penalização de grelha por ${infringementCausePt}.`;
    return {
      consequence: 'grid_penalty',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 2,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 3) {
    let msg: string;
    if (infringementType === 15) {
      msg =
        'Lembrete da direção de corrida: cumprir passagem pela via das boxes nas próximas voltas.';
    } else if (infringementType === 16) {
      msg =
        'Lembrete da direção de corrida: cumprir passagem pela via das boxes nesta volta.';
    } else if (infringementType === 45) {
      msg = 'Lembrete da direção de corrida: penalização Stop and Go por cumprir.';
    } else if (infringementType === 46) {
      msg =
        'Lembrete da direção de corrida: penalização de passagem pela via das boxes por cumprir.';
    } else {
      msg = `Lembrete de penalização pendente por ${infringementCausePt}.`;
    }
    return {
      consequence: 'penalty_reminder',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 2,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 4) {
    const priority: F1AlertPriority = validTimeSec >= 5 ? 3 : 2;
    const msg =
      validTimeSec > 0
        ? hasExplicitReason
          ? `Recebemos uma penalização de ${validTimeSec} segundos por ${infringementCausePt}.`
          : `Recebemos uma penalização de ${validTimeSec} segundos.`
        : hasExplicitReason
        ? `Recebemos uma penalização de tempo por ${infringementCausePt}.`
        : 'Recebemos uma penalização de tempo.';
    return {
      consequence: 'time_penalty',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority,
      category: 'penalty',
      correlationKind: 'time_penalty',
    };
  }

  if (penaltyType === 5) {
    // Advertência oficial: NUNCA anunciar como volta invalidada!
    let msg: string;
    if (infringementType === 21) {
      msg = 'Recebemos uma advertência por acumulação de avisos.';
    } else if (
      infringementType === 3 ||
      infringementType === 4 ||
      (otherVehicleIdx !== 255 &&
        (infringementType === 5 || infringementType === 6))
    ) {
      msg = 'Recebemos uma advertência por contacto com outro carro.';
    } else if (infringementType === 30) {
      msg = 'Recebemos uma advertência por contacto com o muro.';
    } else if (!hasExplicitReason) {
      msg = 'Recebemos uma advertência da direção de corrida.';
    } else {
      msg = `Recebemos uma advertência por ${infringementCausePt}.`;
    }
    return {
      consequence: 'warning',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 1,
      category: 'warning',
      correlationKind: 'warning',
    };
  }

  if (penaltyType === 6) {
    const msg =
      infringementType === 22 || !hasExplicitReason
        ? 'Desqualificado da sessão pela direção de corrida.'
        : `Desqualificado da sessão por ${infringementCausePt}.`;
    return {
      consequence: 'disqualified',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 3,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 7) {
    const msg =
      infringementType === 39
        ? 'Removido da volta de formação por velocidade abaixo do permitido.'
        : infringementType === 40
        ? 'Removido da volta de formação por paragem indevida.'
        : `Removido da volta de formação por ${infringementCausePt}.`;
    return {
      consequence: 'removed_formation_lap',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 2,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 8) {
    const msg =
      infringementType === 18
        ? 'Temporizador por permanência excessiva parado.'
        : infringementType === 40
        ? 'Temporizador por permanência excessiva parado na volta de formação.'
        : `Temporizador por permanência excessiva parado por ${infringementCausePt}.`;
    return {
      consequence: 'parked_too_long_timer',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 2,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 9) {
    const msg =
      infringementType === 19
        ? 'Infração do regulamento de pneus.'
        : infringementType === 23
        ? 'Infração do regulamento de pneus por seleção inválida de composto único.'
        : infringementType === 24
        ? 'Infração do regulamento de pneus por seleção inválida de múltiplos compostos.'
        : `Infração do regulamento de pneus por ${infringementCausePt}.`;
    return {
      consequence: 'tyre_regulations',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 2,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType >= 10 && penaltyType <= 15) {
    const isWithoutReason =
      penaltyType === 12 ||
      penaltyType === 13 ||
      penaltyType === 15 ||
      !hasExplicitReason;
    const reasonSuffix = isWithoutReason ? '' : ` por ${infringementCausePt}`;
    const targetLap = lapNum > 0 ? lapNum : currentLap;
    const hasKnownCurrentLap = currentLap > 0 && lapNum > 0;

    // 10 = This lap invalidated | 12 = This lap invalidated without reason
    if (penaltyType === 10 || penaltyType === 12) {
      const affectedLaps = targetLap > 0 ? [targetLap] : [];
      if (hasKnownCurrentLap && lapNum < currentLap) {
        return {
          consequence: 'lap_invalidated_previous',
          penaltyTypeLabelPt,
          infringementCausePt,
          affectedLaps,
          radioMessagePt:
            lapNum === currentLap - 1
              ? `A volta anterior foi invalidada${reasonSuffix}.`
              : `A volta ${lapNum} foi invalidada${reasonSuffix}.`,
          priority: 1,
          category: 'lap_invalid',
          correlationKind: null,
        };
      }
      if (hasKnownCurrentLap && lapNum > currentLap) {
        return {
          consequence: 'lap_invalidated_next',
          penaltyTypeLabelPt,
          infringementCausePt,
          affectedLaps,
          radioMessagePt:
            lapNum === currentLap + 1
              ? `A próxima volta foi invalidada${reasonSuffix}.`
              : `A volta ${lapNum} foi invalidada${reasonSuffix}.`,
          priority: 1,
          category: 'lap_invalid',
          correlationKind: null,
        };
      }
      return {
        consequence: 'lap_invalidated_current',
        penaltyTypeLabelPt,
        infringementCausePt,
        affectedLaps,
        radioMessagePt: `A nossa volta foi invalidada${reasonSuffix}.`,
        priority: 1,
        category: 'lap_invalid',
        correlationKind: null,
      };
    }

    // 11 = This and next lap invalidated | 13 = This and next lap invalidated without reason
    if (penaltyType === 11 || penaltyType === 13) {
      const affectedLaps =
        targetLap > 0 ? [targetLap, targetLap + 1] : [];
      if (hasKnownCurrentLap && lapNum < currentLap) {
        if (lapNum + 1 === currentLap) {
          return {
            consequence: 'lap_invalidated_current_and_previous',
            penaltyTypeLabelPt,
            infringementCausePt,
            affectedLaps,
            radioMessagePt: `A volta anterior e a nossa volta atual foram invalidadas${reasonSuffix}.`,
            priority: 2,
            category: 'lap_invalid',
            correlationKind: null,
          };
        }
        return {
          consequence: 'lap_invalidated_previous',
          penaltyTypeLabelPt,
          infringementCausePt,
          affectedLaps,
          radioMessagePt: `As voltas ${lapNum} e ${lapNum + 1} foram invalidadas${reasonSuffix}.`,
          priority: 1,
          category: 'lap_invalid',
          correlationKind: null,
        };
      }
      if (hasKnownCurrentLap && lapNum > currentLap) {
        return {
          consequence: 'lap_invalidated_next',
          penaltyTypeLabelPt,
          infringementCausePt,
          affectedLaps,
          radioMessagePt: `A próxima volta e a seguinte foram invalidadas${reasonSuffix}.`,
          priority: 2,
          category: 'lap_invalid',
          correlationKind: null,
        };
      }
      return {
        consequence: 'lap_invalidated_current_and_next',
        penaltyTypeLabelPt,
        infringementCausePt,
        affectedLaps,
        radioMessagePt: `A nossa volta atual e a próxima volta foram invalidadas${reasonSuffix}.`,
        priority: 2,
        category: 'lap_invalid',
        correlationKind: null,
      };
    }

    // 14 = This and previous lap invalidated | 15 = This and previous lap invalidated without reason
    const affectedLaps =
      targetLap > 1
        ? [targetLap - 1, targetLap]
        : targetLap > 0
        ? [targetLap]
        : [];
    if (hasKnownCurrentLap && lapNum < currentLap) {
      return {
        consequence: 'lap_invalidated_previous',
        penaltyTypeLabelPt,
        infringementCausePt,
        affectedLaps,
        radioMessagePt:
          targetLap > 1
            ? `As voltas ${targetLap - 1} e ${targetLap} foram invalidadas${reasonSuffix}.`
            : `A volta anterior foi invalidada${reasonSuffix}.`,
        priority: 1,
        category: 'lap_invalid',
        correlationKind: null,
      };
    }
    return {
      consequence: 'lap_invalidated_current_and_previous',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps,
      radioMessagePt: `A nossa volta atual e a volta anterior foram invalidadas${reasonSuffix}.`,
      priority: 1,
      category: 'lap_invalid',
      correlationKind: null,
    };
  }

  if (penaltyType === 16) {
    const msg =
      infringementType === 41
        ? 'Abandono confirmado por falha mecânica.'
        : infringementType === 42
        ? 'Abandono confirmado devido a danos terminais.'
        : !hasExplicitReason
        ? 'Abandono confirmado.'
        : `Abandono confirmado por ${infringementCausePt}.`;
    return {
      consequence: 'retired',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 3,
      category: 'penalty',
      correlationKind: null,
    };
  }

  if (penaltyType === 17) {
    const msg =
      infringementType === 44 || !hasExplicitReason
        ? 'Temporizador de bandeira preta ativo.'
        : `Temporizador de bandeira preta ativo por ${infringementCausePt}.`;
    return {
      consequence: 'black_flag_timer',
      penaltyTypeLabelPt,
      infringementCausePt,
      affectedLaps: [],
      radioMessagePt: msg,
      priority: 3,
      category: 'penalty',
      correlationKind: null,
    };
  }

  return {
    consequence: 'other',
    penaltyTypeLabelPt,
    infringementCausePt,
    affectedLaps: [],
    radioMessagePt: hasExplicitReason
      ? `${penaltyTypeLabelPt} por ${infringementCausePt}.`
      : `${penaltyTypeLabelPt}.`,
    priority: 2,
    category: 'penalty',
    correlationKind: null,
  };
}

export interface F1FinalClassificationSummary {
  sessionUID: string;
  packetFormat: number;
  recordedAtMs: number;
  isOfficial: boolean;
  position: number;
  gridPosition: number;
  numLaps: number;
  points: number;
  numPitStops: number;
  resultStatus: number;
  resultStatusLabelPt: string;
  resultReason: number;
  resultReasonLabelPt: string;
  bestLapTimeMs: number;
  bestLapTimeFormatted: string;
  totalRaceTimeSec: number;
  penaltiesTimeSec: number;
  numPenalties: number;
  numTyreStints: number;
  tyreStintsVisual: number[];
  tyreStintsActual: number[];
  tyreStintsEndLaps: number[];
}

export interface F1RadioQueueStats {
  purgedExpired: number;
  purgedBySessionEnd: number;
  purgedBySessionReset: number;
  purgedLowPriority: number;
  droppedInTerminalState: number;
}

export interface F1VoiceAlertItem {
  alertId?: string;
  serverGenerationId?: string;
  text: string;
  priority: F1AlertPriority;
  arbiterTier?: F1RadioArbiterTier;
  arbiterTopic?: F1RadioSemanticTopic;
  interruptLowerPriority?: boolean;
  snapshotPosition?: number;
  createdAtMs: number;
  sessionUID: string;
  lap: number;
  queueEpoch: number;
  frameIdentifier?: number;
  isTerminalSummary?: boolean;
  source?: F1VoiceAlertSource;
  category?: F1VoiceAlertCategory;
  opponentWatchNotificationId?: string;
  opponentWatchWatchId?: string;
  opponentWatchConditionId?: string;
  opponentWatchEventId?: string;
  opponentWatchCarIdx?: number;
  opponentWatchExpectedName?: string;
}

// Identificador efémero de geração desta execução do servidor (criado uma única vez por arranque; zero timers/listeners)
const F1_SERVER_GENERATION_ID = `srv_${Date.now().toString(36)}_${Math.random()
  .toString(36)
  .slice(2, 10)}`;
let f1VoiceAlertIdSeq = 0;

export interface F1DispatchedAlertMeta {
  alertId: string;
  watchId?: string;
  conditionId?: string;
  eventId?: string;
  createdAtMs: number;
  sessionUID: string;
  queueEpoch: number;
  category?: F1VoiceAlertCategory;
  arbiterTier?: F1RadioArbiterTier;
  interruptLowerPriority?: boolean;
  serverGenerationId: string;
  opponentWatchCancelEpoch?: number;
}

let lastPoppedVoiceAlertMeta: (F1DispatchedAlertMeta & { poppedAtMs: number }) | null =
  null;

export function getF1ServerGenerationId(): string {
  return F1_SERVER_GENERATION_ID;
}

interface F1TrackedPositionAlert {
  alertId: string;
  targetPosition: number;
  sessionUID: string;
  queueEpoch: number;
  positionEpoch: number;
  queuedAtMs: number;
  kind: 'lock' | 'pit_exit' | 'lap_summary' | 'position_change';
}

const F1_MAX_TRACKED_POSITION_ALERTS = 24;
let trackedPositionAlerts: F1TrackedPositionAlert[] = [];
let positionReferenceEpoch = 0;

function clearF1TrackedPositionAlerts(resetConfirmedBaseline = true): void {
  positionReferenceEpoch += 1;
  trackedPositionAlerts = [];
  f1TelemetryState.lastQueuedPosition = 0;
  f1TelemetryState.positionReferenceAmbiguous = false;
  if (resetConfirmedBaseline) {
    f1TelemetryState.lastAnnouncedPosition = 0;
  }
}

function recordF1TrackedPositionAlert(
  alertId: string,
  targetPosition: number,
  nowMs: number,
  kind: F1TrackedPositionAlert['kind']
): void {
  if (!alertId || targetPosition <= 0) return;
  trackedPositionAlerts.push({
    alertId,
    targetPosition,
    sessionUID: f1TelemetryState.sessionUID,
    queueEpoch: f1TelemetryState.radioQueueEpoch,
    positionEpoch: positionReferenceEpoch,
    queuedAtMs: nowMs,
    kind,
  });
  while (trackedPositionAlerts.length > F1_MAX_TRACKED_POSITION_ALERTS) {
    trackedPositionAlerts.shift();
  }
  f1TelemetryState.lastQueuedPosition = targetPosition;
}

function invalidateStalePositionBaselineOnSilentSync(
  syncedCarPos: number,
  nowMs: number,
  options?: { preserveMatchingCurrentTickAlerts?: boolean }
): void {
  if (syncedCarPos < 1) return;
  const activeUid = f1TelemetryState.sessionUID;
  const confirmedDiverges =
    f1TelemetryState.lastAnnouncedPosition > 0 &&
    f1TelemetryState.lastAnnouncedPosition !== syncedCarPos;
  const trackedDiverges = trackedPositionAlerts.some(
    (entry) =>
      entry.positionEpoch === positionReferenceEpoch &&
      (!activeUid || !entry.sessionUID || entry.sessionUID === activeUid) &&
      entry.targetPosition !== syncedCarPos
  );
  if (!confirmedDiverges && !trackedDiverges) {
    return;
  }

  cancelSupersededQueuedPositionAlerts(syncedCarPos, nowMs);
  const nextEpoch = positionReferenceEpoch + 1;
  positionReferenceEpoch = nextEpoch;

  if (options?.preserveMatchingCurrentTickAlerts) {
    const kept: F1TrackedPositionAlert[] = [];
    for (const entry of trackedPositionAlerts) {
      if (
        entry.targetPosition === syncedCarPos &&
        entry.queuedAtMs === nowMs &&
        (!activeUid || !entry.sessionUID || entry.sessionUID === activeUid)
      ) {
        kept.push({ ...entry, positionEpoch: nextEpoch });
      }
    }
    trackedPositionAlerts = kept;
  } else {
    trackedPositionAlerts = [];
  }

  // P1-02.1: Invalidar referência obsoleta sem nunca promover posição silenciosa não reproduzida a PLAYED
  f1TelemetryState.lastAnnouncedPosition = 0;
  f1TelemetryState.positionReferenceAmbiguous = true;
}

function applyF1RadioDeliveryAckToPositionTracker(
  result: RadioArbiterClientAckResult
): void {
  if (!result.accepted || result.duplicateIgnored || !result.record) {
    return;
  }
  const rec = result.record;
  const activeUid = f1TelemetryState.sessionUID;
  if (activeUid && rec.sessionUID && rec.sessionUID !== activeUid) {
    return;
  }
  const idx = trackedPositionAlerts.findIndex(
    (entry) =>
      entry.alertId === rec.alertId &&
      (!activeUid || !entry.sessionUID || entry.sessionUID === activeUid)
  );
  if (idx === -1) return;
  const entry = trackedPositionAlerts[idx];
  if (entry.positionEpoch !== positionReferenceEpoch) {
    trackedPositionAlerts.splice(idx, 1);
    return;
  }
  if (rec.state === 'PLAYED') {
    f1TelemetryState.lastAnnouncedPosition = entry.targetPosition;
    f1TelemetryState.positionReferenceAmbiguous = false;
    trackedPositionAlerts.splice(0, idx + 1);
  } else if (rec.state === 'INTERRUPTED') {
    f1TelemetryState.positionReferenceAmbiguous = true;
    trackedPositionAlerts.splice(idx, 1);
  } else if (rec.state === 'CANCELLED') {
    if (Boolean(rec.playingAtMs)) {
      f1TelemetryState.positionReferenceAmbiguous = true;
    }
    trackedPositionAlerts.splice(idx, 1);
  } else if (rec.state === 'EXPIRED') {
    if (Boolean(rec.extractedAtMs)) {
      f1TelemetryState.positionReferenceAmbiguous = true;
    }
    trackedPositionAlerts.splice(idx, 1);
  }
}

function cancelSupersededQueuedPositionAlerts(
  newCarPos: number,
  nowMs: number
): void {
  if (
    f1TelemetryState.pendingVoiceAlerts.length === 0 ||
    trackedPositionAlerts.length === 0
  ) {
    return;
  }
  const supersededIds = new Set<string>();
  for (const entry of trackedPositionAlerts) {
    if (
      entry.kind === 'position_change' &&
      entry.targetPosition !== newCarPos
    ) {
      supersededIds.add(entry.alertId);
    }
  }
  if (supersededIds.size === 0) return;
  const kept: F1VoiceAlertItem[] = [];
  for (const item of f1TelemetryState.pendingVoiceAlerts) {
    if (item.alertId && supersededIds.has(item.alertId)) {
      transitionRadioAlertServerState(
        item.alertId,
        'CANCELLED',
        nowMs,
        'superseded_by_position_change'
      );
      continue;
    }
    kept.push(item);
  }
  f1TelemetryState.pendingVoiceAlerts = kept;
}

function reconcileF1PositionAnnouncementReference(nowMs = Date.now()): {
  confirmedPos: number;
  ambiguous: boolean;
} {
  reconcileStaleRadioDeliveryRecords(nowMs, {
    activeSessionUID: f1TelemetryState.sessionUID,
  });
  const activeUid = f1TelemetryState.sessionUID;
  let inFlightAmbiguous = false;
  const remaining: F1TrackedPositionAlert[] = [];

  for (const entry of trackedPositionAlerts) {
    if (activeUid && entry.sessionUID && entry.sessionUID !== activeUid) {
      continue;
    }
    if (entry.positionEpoch !== positionReferenceEpoch) {
      continue;
    }
    const rec = getRadioAlertDeliveryRecord(entry.alertId, nowMs);
    if (!rec) {
      continue;
    }
    if (rec.state === 'PLAYED') {
      f1TelemetryState.lastAnnouncedPosition = entry.targetPosition;
      f1TelemetryState.positionReferenceAmbiguous = false;
      inFlightAmbiguous = false;
      remaining.length = 0;
      continue;
    }
    if (rec.state === 'INTERRUPTED') {
      f1TelemetryState.positionReferenceAmbiguous = true;
      continue;
    }
    if (rec.state === 'CANCELLED') {
      if (Boolean(rec.playingAtMs)) {
        f1TelemetryState.positionReferenceAmbiguous = true;
      }
      continue;
    }
    if (rec.state === 'EXPIRED') {
      if (Boolean(rec.extractedAtMs)) {
        f1TelemetryState.positionReferenceAmbiguous = true;
      }
      continue;
    }
    if (
      rec.state === 'EXTRACTED' ||
      rec.state === 'ACCEPTED' ||
      rec.state === 'PLAYING'
    ) {
      inFlightAmbiguous = true;
      remaining.push(entry);
      continue;
    }
    // QUEUED ou PENDING: ainda em fila do servidor, nunca extraído nem ouvido pelo cliente
    remaining.push(entry);
  }

  trackedPositionAlerts = remaining.slice(-F1_MAX_TRACKED_POSITION_ALERTS);
  return {
    confirmedPos: f1TelemetryState.lastAnnouncedPosition,
    ambiguous: f1TelemetryState.positionReferenceAmbiguous || inFlightAmbiguous,
  };
}

export function getF1PositionAnnouncementTrackerSnapshot(): {
  observedPosition: number;
  lastQueuedPosition: number;
  lastAnnouncedPosition: number;
  positionReferenceAmbiguous: boolean;
  trackedAlertsCount: number;
} {
  return {
    observedPosition: f1TelemetryState.position,
    lastQueuedPosition: f1TelemetryState.lastQueuedPosition,
    lastAnnouncedPosition: f1TelemetryState.lastAnnouncedPosition,
    positionReferenceAmbiguous: f1TelemetryState.positionReferenceAmbiguous,
    trackedAlertsCount: trackedPositionAlerts.length,
  };
}

export function confirmF1RadioAlertClientDelivery(
  input: RadioArbiterClientAckInput
): RadioArbiterClientAckResult {
  const result = confirmRadioAlertClientDelivery(
    input,
    F1_SERVER_GENERATION_ID,
    f1TelemetryState.sessionUID
  );
  applyF1RadioDeliveryAckToPositionTracker(result);
  return result;
}

export { getRadioAlertDeliveryRecord, getRadioArbiterStats };
export type { F1RadioDeliveryRecord, F1RadioArbiterStats };

export interface F1TyresFour {
  rl: number;
  rr: number;
  fl: number;
  fr: number;
}

export interface F1LiveryColourRgb {
  r: number;
  g: number;
  b: number;
}

export interface F1CarMotionRecord {
  carIdx: number;
  worldPositionX: number;
  worldPositionY: number;
  worldPositionZ: number;
  worldVelocityX: number;
  worldVelocityY: number;
  worldVelocityZ: number;
  worldForwardDirX: number;
  worldForwardDirY: number;
  worldForwardDirZ: number;
  worldRightDirX: number;
  worldRightDirY: number;
  worldRightDirZ: number;
  gForceLateral: number;
  gForceLongitudinal: number;
  gForceVertical: number;
  yaw: number;
  pitch: number;
  roll: number;
  sessionUID: string;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  sessionTime: number;
  receivedAtMs: number;
}

export interface F1ParticipantRecord {
  carIdx: number;
  aiControlled: number;
  driverId: number;
  networkId: number;
  teamId: number;
  myTeam: number;
  raceNumber: number;
  nationality: number;
  name: string;
  abbreviation: string;
  yourTelemetry: number;
  showOnlineNames: number;
  techLevel: number;
  platform: number;
  numColours: number;
  liveryColours: F1LiveryColourRgb[];
  sessionUID: string;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  sessionTime: number;
  receivedAtMs: number;
}

export interface F1CarLapDataRecord {
  carIdx: number;
  lapDistance: number | null;
  totalDistance: number | null;
  carPosition: number;
  gridPosition?: number | null;
  currentLapNum: number;
  pitStatus: number;
  numPitStops: number;
  sector: number;
  currentLapInvalid: number;
  driverStatus: number | null;
  resultStatus: number | null;
  deltaToCarInFrontMs: number | null;
  deltaToCarAheadSec: number | null;
  deltaToRaceLeaderMs: number | null;
  deltaToRaceLeaderSec: number | null;
  penaltiesAvailable: boolean;
  penaltiesComplete?: boolean;
  penaltiesSec: number | null;
  totalWarnings: number | null;
  cornerWarnings: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  pitStopShouldServePen: number | null;
  sessionUID: string;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  sessionTime: number;
  receivedAtMs: number;
}

export interface F1CarStatusBrief {
  carIdx: number;
  visualTyreCompound: string;
  visualTyreLabelPt: string;
  tyresAgeLaps: number | null;
  sessionUID: string;
  overallFrameIdentifier: number;
  receivedAtMs: number;
}

export interface F1OpponentTelemetryRecord {
  carIdx: number;
  isPlayer: boolean;
  name: string | null;
  abbreviation: string | null;
  raceNumber: number | null;
  teamId: number | null;
  liveryColours: F1LiveryColourRgb[] | null;
  carPosition: number | null;
  currentLapNum: number | null;
  lapDistance: number | null;
  totalDistance: number | null;
  pitStatus: number | null;
  numPitStops: number | null;
  sector: number | null;
  currentLapInvalid: number | null;
  driverStatus: number | null;
  resultStatus: number | null;
  worldPositionX: number | null;
  worldPositionY: number | null;
  worldPositionZ: number | null;
  worldVelocityX: number | null;
  worldVelocityY: number | null;
  worldVelocityZ: number | null;
  yaw: number | null;
  deltaToCarAheadSec: number | null;
  deltaToRaceLeaderSec: number | null;
  tyreCompound: string | null;
  tyreLabelPt: string | null;
  tyresAgeLaps: number | null;
  penaltiesAvailable: boolean;
  penaltiesComplete?: boolean;
  penaltiesSec: number | null;
  totalWarnings: number | null;
  cornerWarnings: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  pitStopShouldServePen: number | null;
  sessionUID: string;
  motionAvailable: boolean;
  lapAvailable: boolean;
  participantAvailable: boolean;
  motionLapCorrelated: boolean;
  motionLapFrameDelta: number | null;
  motionFrameIdentifier: number | null;
  lapFrameIdentifier: number | null;
  motionSessionTime: number | null;
  lapSessionTime: number | null;
}

export interface F1DomainFreshness {
  received: boolean;
  fresh: boolean;
  lastReceivedAtMs: number | null;
  ageMs: number | null;
  overallFrameIdentifier: number | null;
}

export type F1CarStatusFieldKey =
  | 'fuelMix'
  | 'fuelInTank'
  | 'fuelRemainingLaps'
  | 'drsAllowed'
  | 'visualTyreCompound'
  | 'tyresAgeLaps'
  | 'ersBatteryPct'
  | 'ersDeployMode';

export interface F1CarStatusFieldValidityEntry {
  valid: boolean;
  lastValidAtMs: number;
}

export type F1CarStatusFieldValidityMap = Record<
  F1CarStatusFieldKey,
  F1CarStatusFieldValidityEntry
>;

export function createInitialF1CarStatusFieldValidity(): F1CarStatusFieldValidityMap {
  return {
    fuelMix: { valid: false, lastValidAtMs: 0 },
    fuelInTank: { valid: false, lastValidAtMs: 0 },
    fuelRemainingLaps: { valid: false, lastValidAtMs: 0 },
    drsAllowed: { valid: false, lastValidAtMs: 0 },
    visualTyreCompound: { valid: false, lastValidAtMs: 0 },
    tyresAgeLaps: { valid: false, lastValidAtMs: 0 },
    ersBatteryPct: { valid: false, lastValidAtMs: 0 },
    ersDeployMode: { valid: false, lastValidAtMs: 0 },
  };
}

export interface F1LiveTelemetryState {
  lastPacketAtMs: number;
  packetFormat: number;
  lockedPacketFormat: number;
  gameYear: number;
  sessionUID: string; // Representação textual decimal sem perda do uint64 (offset 7)
  sessionTime: number; // float32 (offset 15)
  frameIdentifier: number; // uint32 (offset 19)
  overallFrameIdentifier: number; // uint32 (offset 23)
  playerCarIndex: number; // uint8 (offset 27), -1 antes do primeiro pacote válido
  secondaryPlayerCarIndex: number; // uint8 (offset 28), 255 quando inativo
  // Ciclo de vida da sessão e classificação final (FASE F1.3-A.2)
  sessionLifecycleState: F1SessionLifecycleState;
  hasEventPacket: boolean; // Packet 3
  hasFinalClassificationPacket: boolean; // Packet 8
  lastEventPacketAtMs: number;
  lastFinalClassificationPacketAtMs: number;
  lastEventStringCode: string;
  chequeredFlagAtMs: number;
  playerFinishedAtMs: number;
  sessionEndedAtMs: number;
  lastPlayerActiveAtMs: number;
  raceWinnerVehicleIdx: number;
  playerResultStatus: number; // 0=Invalid, 1=Inactive, 2=Active, 3=Finished, 4=DNF, 5=DSQ, 6=NotClassified, 7=Retired
  gridPosition: number;
  numPitStops: number;
  radioQueueEpoch: number;
  combatInvalidationEpoch: number;
  drsInvalidationEpoch: number;
  ersInvalidationEpoch: number;
  terminalCalloutEmitted: boolean;
  finalClassification: F1FinalClassificationSummary | null;
  lastCompletedRaceSummary: F1FinalClassificationSummary | null;
  radioQueueStats: F1RadioQueueStats;
  // Indicadores explícitos de receção por categoria
  hasMotionPacket: boolean; // Packet 0
  hasSessionPacket: boolean; // Packet 1
  hasLapPacket: boolean; // Packet 2
  hasParticipantsPacket: boolean; // Packet 4
  hasCarTelemetryPacket: boolean; // Packet 6
  hasCarStatusPacket: boolean; // Packet 7
  hasCarDamagePacket: boolean; // Packet 10
  // Timestamps de receção por categoria e por packetId
  lastMotionPacketAtMs: number;
  lastSessionPacketAtMs: number;
  lastLapPacketAtMs: number;
  lastParticipantsPacketAtMs: number;
  lastCarTelemetryPacketAtMs: number;
  lastCarStatusPacketAtMs: number;
  lastCarDamagePacketAtMs: number;
  packetReceivedAtMs: Record<number, number>;
  // Histórico de ordenação de frames por packetId
  lastOverallFrameByPacketId: Record<number, number>;
  lastFrameByPacketId: Record<number, number>;
  // INT-08: Geração monotónica de snapshot e observabilidade leve de pacotes/coordenadas
  snapshotGeneration: number;
  // Metadados de circuito e sessão (Packet 1)
  trackLength: number | null;
  sessionType: number | null;
  trackId: number | null;
  // Dados individuais da grelha (Packet 0, Packet 2, Packet 4, Packet 7)
  numActiveCars: number | null;
  playerMotion: F1CarMotionRecord | null;
  carMotionByIndex: Record<number, F1CarMotionRecord>;
  carParticipantsByIndex: Record<number, F1ParticipantRecord>;
  carLapDataByIndex: Record<number, F1CarLapDataRecord>;
  carStatusBriefByIndex: Record<number, F1CarStatusBrief>;
  position: number;
  lastQueuedPosition: number;
  lastAnnouncedPosition: number;
  positionReferenceAmbiguous: boolean;
  candidatePosition: number;
  candidatePositionSinceMs: number;
  hasAnnouncedSessionRadioLock: boolean;
  lastPositionLockContext: 'initial' | 'flashback' | 'player_change' | 'reconnect';
  currentLap: number;
  totalLaps: number;
  pitStatus: number;
  speedKmh: number;
  throttle: number | null;
  brake: number | null;
  steer: number | null;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  gapToCarAheadSec: number;
  gapToCarBehindSec: number;
  gapToCarAheadExactSec: number | null;
  gapToCarBehindExactSec: number | null;
  gapToRaceLeaderExactSec: number | null;
  lastValidGapAheadAtMs: number;
  lastValidGapBehindAtMs: number;
  lastValidGapLeaderAtMs: number;
  lastLapGapAheadSec: number;
  lastLapGapBehindSec: number;
  paceDeltaAheadSec: number;
  paceDeltaBehindSec: number;
  // Penalizações, advertências e volta invalidada (Packet 2 & Packet 3)
  currentLapInvalid: number; // 0=válida, 1=invalidada
  penaltiesSec: number;
  totalWarnings: number;
  cornerWarnings: number;
  unservedDriveThroughPens: number;
  unservedStopGoPens: number;
  pitStopShouldServePen: number;
  // INT-01 HOTFIX 02 (H2-P2-01): Indicadores explícitos de disponibilidade e valores anuláveis
  // para o jogador, garantindo simetria total com carLapDataByIndex sem quebrar contratos legados.
  playerPenaltiesAvailable: boolean;
  playerPenaltiesComplete: boolean;
  playerPenaltiesSec: number | null;
  playerTotalWarnings: number | null;
  playerCornerWarnings: number | null;
  playerUnservedDriveThroughPens: number | null;
  playerUnservedStopGoPens: number | null;
  playerPitStopShouldServePen: number | null;
  lastServedStopGoTimeSec: number;
  lastDriveThroughServedAtMs: number;
  lastStopGoServedAtMs: number;
  lastPenaltyRecord: F1PenaltyEventRecord | null;
  penaltyHistory: F1PenaltyEventRecord[];
  safetyCarStatus: number;
  numMarshalZones: number;
  marshalZones: F1MarshalZoneRecord[];
  numRedFlags: number | null;
  redFlagCounterRecalibrationPending: boolean;
  rdflPendingCounterFloor: number | null;
  rdflEndedAtOverallFrame: number | null;
  redFlagActive: boolean;
  redFlagActivatedAtFrame: number | null;
  redFlagActivatedAtOverallFrame: number | null;
  scarSafetyCarType: number | null;
  scarEventType: number | null;
  scarLastOverallFrame: number | null;
  scarLastFrameIdentifier: number | null;
  scarLastAtMs: number;
  scarContradictionActive: boolean;
  scarResumeSupersededByNewNeutralization: boolean;
  sessionPacketConfirmedNeutralization: boolean;
  lastActiveScOverallFrame: number | null;
  postScarResumeLagScType: number | null;
  postScarResumeLagFirstOverallFrame: number | null;
  postScarResumeLagFirstAtMs: number;
  restartPending: boolean;
  restartPendingSinceLap: number;
  restartPendingSinceLapDist: number | null;
  restartPendingSinceFrame: number | null;
  restartPendingSinceOverallFrame: number | null;
  restartPendingSinceMs: number;
  restartConfirmedByReconciliation: boolean;
  restartConfirmedOrigin: F1RaceControlConfirmationOrigin | null;
  restartConfirmedOverallFrame: number | null;
  restartConfirmedAtMs: number;
  lastRestartCompletedOverallFrame: number | null;
  restartReconcilePendingOrigin: F1RestartPendingOrigin | null;
  restartReconcileAnchorOverallFrame: number | null;
  restartReconcileSessionGreenCount: number;
  restartReconcileLastSessionOverallFrame: number | null;
  restartReconcileMarshalGreenCount: number;
  restartReconcileVehicleGreenCount: number;
  restartReconcileLastCarStatusOverallFrame: number | null;
  restartReconcileDrsEnabledOverallFrame: number | null;
  restartReconcileObservedPitDuringPending: boolean;
  lastConfirmedRestartAtMs: number;
  raceStateInvalidatedByFlashback: boolean;
  lapDataInvalidatedByFlashback: boolean;
  carStatusInvalidatedByFlashback: boolean;
  carDamageInvalidatedByFlashback: boolean;
  carDamageFullLayoutAvailable: boolean;
  lastFlashbackOverallFrame: number | null;
  vehicleFiaFlags: number | null;
  vehicleFiaFlagsLastFrame: number | null;
  vehicleFiaFlagsLastOverallFrame: number | null;
  vehicleFiaFlagsSessionUID: string;
  vehicleRedFlagObserved: boolean;
  vehicleRedFlagObservedAtFrame: number | null;
  vehicleRedFlagObservedAtOverallFrame: number | null;
  vehicleRedFlagContradictionPending: boolean;
  vehicleRedFlagGreenConfirmCount: number;
  safetyCarDeltaSec: number | null;
  mechanicalUrgencyLevel: F1MechanicalUrgencyLevel;
  weatherStatus: number; // 0=Clear, 1=LightCloud, 2=Overcast, 3=LightRain, 4=HeavyRain, 5=Storm
  trackTempC: number;
  airTempC: number;
  urgencyLevel: F1EngineerUrgencyLevel;
  // Packet 7 (Car Status)
  carStatusFieldValidity: F1CarStatusFieldValidityMap;
  fuelInTankKg: number;
  fuelRemainingLaps: number;
  fuelMix: number; // 0=Lean, 1=Standard, 2=Rich, 3=Max
  ersBatteryPct: number; // 0..100
  ersDeployMode: number; // 0=None, 1=Medium, 2=Hotlap, 3=Overtake
  visualTyreCompound: string; // 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET' | ''
  visualTyreLabelPt: string; // 'Macio' | 'Médio' | 'Duro' | 'Intermédio' | 'Chuva' | ''
  tyresAgeLaps: number;
  // Packet 10 (Car Damage Completo — 46 bytes por carro)
  tyresWear: F1TyresFour; // RL, RR, FL, FR (%)
  tyresDamage: F1TyresFour; // RL, RR, FL, FR (%)
  brakesDamage: F1TyresFour; // RL, RR, FL, FR (%)
  tyreBlisters: F1TyresFour; // RL, RR, FL, FR (%)
  maxTyreWear: number;
  mostWornTyreLabelPt: string;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  diffuserDamage: number;
  sidepodDamage: number;
  drsFault: number; // 0=OK, 1=Fault
  ersFault: number; // 0=OK, 1=Fault
  gearBoxDamage: number; // %
  engineDamage: number; // %
  engineMGUHWear: number; // %
  engineESWear: number; // %
  engineCEWear: number; // %
  engineICEWear: number; // %
  engineMGUKWear: number; // %
  engineTCWear: number; // %
  engineBlown: number; // 0=OK, 1=Fault
  engineSeized: number; // 0=OK, 1=Fault
  lastDamageSnapshot: F1CarDamageSnapshot | null;
  pendingCollisionInspection: F1PendingCollisionInspection | null;
  lastResolvedCollisionInspection: F1PendingCollisionInspection | null;
  // Packet 6 (Car Telemetry Temperatures & Pressures)
  brakesTempC: F1TyresFour | null;
  tyresSurfaceTempC: F1TyresFour;
  tyresInnerTempC: F1TyresFour;
  tyresPressurePsi: F1TyresFour | null;
  engineTempC: number;
  // Controle de Alertas, Deduplicação e Cooldown Anti-Spam
  alertsEnabled: boolean;
  raceEngineerMode: boolean;
  lastAlertAtMs: number;
  lastDrsAlertAtMs: number;
  lastDrsDefenseAlertAtMs: number;
  lastErsAlertAtMs: number;
  warnedTyreWear50: boolean;
  warnedTyreWear70: boolean;
  warnedLowFuel: boolean;
  warnedLowErs: boolean;
  warnedFullErs: boolean;
  lastWarnedFrontWingDamage: number;
  lastWarnedRearWingDamage: number;
  lastWarnedDamageByComponent: Record<string, number>;
  lastWarnedDamageAtMsByComponent: Record<string, number>;
  lastOvertakeVariant: number;
  lastLossVariant: number;
  lastLapSummaryLap: number;
  lastRadioVariantByCategory: Record<string, number>;
  lastSpokenVariantTextByCategory: Record<string, string>;
  hasLoggedConnection: boolean;
  hasLoggedLapPacket: boolean;
  lockedHeaderSize: number;
  lockedCarStride: number;
  lockedPosOffset: number;
  lockedLapNumCars: number;
  lockedLapTrailBytes: number;
  lockedLapMinBytes: number;
  pendingVoiceAlerts: F1VoiceAlertItem[];
  lastEnqueuedAlertText: string;
  lastEnqueuedAlertAtMs: number;
  lastEnqueuedAlertCategory: F1VoiceAlertCategory | null;
}

// Estado inicializado sem valores predefinidos fictícios (zero temperaturas, combustível, ERS ou composto falsos)
export const f1TelemetryState: F1LiveTelemetryState = {
  lastPacketAtMs: 0,
  packetFormat: 2025,
  lockedPacketFormat: 0,
  gameYear: 25,
  sessionUID: '',
  sessionTime: 0,
  frameIdentifier: 0,
  overallFrameIdentifier: 0,
  playerCarIndex: -1,
  secondaryPlayerCarIndex: 255,
  sessionLifecycleState: 'INACTIVE',
  hasEventPacket: false,
  hasFinalClassificationPacket: false,
  lastEventPacketAtMs: 0,
  lastFinalClassificationPacketAtMs: 0,
  lastEventStringCode: '',
  chequeredFlagAtMs: 0,
  playerFinishedAtMs: 0,
  sessionEndedAtMs: 0,
  lastPlayerActiveAtMs: 0,
  raceWinnerVehicleIdx: -1,
  playerResultStatus: 0,
  gridPosition: 0,
  numPitStops: 0,
  radioQueueEpoch: 0,
  combatInvalidationEpoch: 0,
  drsInvalidationEpoch: 0,
  ersInvalidationEpoch: 0,
  terminalCalloutEmitted: false,
  finalClassification: null,
  lastCompletedRaceSummary: null,
  radioQueueStats: {
    purgedExpired: 0,
    purgedBySessionEnd: 0,
    purgedBySessionReset: 0,
    purgedLowPriority: 0,
    droppedInTerminalState: 0,
  },
  hasMotionPacket: false,
  hasSessionPacket: false,
  hasLapPacket: false,
  hasParticipantsPacket: false,
  hasCarTelemetryPacket: false,
  hasCarStatusPacket: false,
  hasCarDamagePacket: false,
  lastMotionPacketAtMs: 0,
  lastSessionPacketAtMs: 0,
  lastLapPacketAtMs: 0,
  lastParticipantsPacketAtMs: 0,
  lastCarTelemetryPacketAtMs: 0,
  lastCarStatusPacketAtMs: 0,
  lastCarDamagePacketAtMs: 0,
  packetReceivedAtMs: {},
  lastOverallFrameByPacketId: {},
  lastFrameByPacketId: {},
  snapshotGeneration: 0,
  trackLength: null,
  sessionType: null,
  trackId: null,
  numActiveCars: null,
  playerMotion: null,
  carMotionByIndex: {},
  carParticipantsByIndex: {},
  carLapDataByIndex: {},
  carStatusBriefByIndex: {},
  position: 0,
  lastQueuedPosition: 0,
  lastAnnouncedPosition: 0,
  positionReferenceAmbiguous: false,
  candidatePosition: 0,
  candidatePositionSinceMs: 0,
  hasAnnouncedSessionRadioLock: false,
  lastPositionLockContext: 'initial',
  currentLap: 0,
  totalLaps: 0,
  pitStatus: 0,
  speedKmh: 0,
  throttle: null,
  brake: null,
  steer: null,
  gear: 0,
  engineRpm: 0,
  drsActive: false,
  drsAllowed: false,
  gapToCarAheadSec: 0,
  gapToCarBehindSec: 0,
  gapToCarAheadExactSec: null,
  gapToCarBehindExactSec: null,
  gapToRaceLeaderExactSec: null,
  lastValidGapAheadAtMs: 0,
  lastValidGapBehindAtMs: 0,
  lastValidGapLeaderAtMs: 0,
  lastLapGapAheadSec: 0,
  lastLapGapBehindSec: 0,
  paceDeltaAheadSec: 0,
  paceDeltaBehindSec: 0,
  currentLapInvalid: 0,
  penaltiesSec: 0,
  totalWarnings: 0,
  cornerWarnings: 0,
  unservedDriveThroughPens: 0,
  unservedStopGoPens: 0,
  pitStopShouldServePen: 0,
  playerPenaltiesAvailable: false,
  playerPenaltiesComplete: false,
  playerPenaltiesSec: null,
  playerTotalWarnings: null,
  playerCornerWarnings: null,
  playerUnservedDriveThroughPens: null,
  playerUnservedStopGoPens: null,
  playerPitStopShouldServePen: null,
  lastServedStopGoTimeSec: 0,
  lastDriveThroughServedAtMs: 0,
  lastStopGoServedAtMs: 0,
  lastPenaltyRecord: null,
  penaltyHistory: [],
  safetyCarStatus: 0,
  numMarshalZones: 0,
  marshalZones: [],
  numRedFlags: null,
  redFlagCounterRecalibrationPending: false,
  rdflPendingCounterFloor: null,
  rdflEndedAtOverallFrame: null,
  redFlagActive: false,
  redFlagActivatedAtFrame: null,
  redFlagActivatedAtOverallFrame: null,
  scarSafetyCarType: null,
  scarEventType: null,
  scarLastOverallFrame: null,
  scarLastFrameIdentifier: null,
  scarLastAtMs: 0,
  scarContradictionActive: false,
  scarResumeSupersededByNewNeutralization: false,
  sessionPacketConfirmedNeutralization: false,
  lastActiveScOverallFrame: null,
  postScarResumeLagScType: null,
  postScarResumeLagFirstOverallFrame: null,
  postScarResumeLagFirstAtMs: 0,
  restartPending: false,
  restartPendingSinceLap: 0,
  restartPendingSinceLapDist: null,
  restartPendingSinceFrame: null,
  restartPendingSinceOverallFrame: null,
  restartPendingSinceMs: 0,
  restartConfirmedByReconciliation: false,
  restartConfirmedOrigin: null,
  restartConfirmedOverallFrame: null,
  restartConfirmedAtMs: 0,
  lastRestartCompletedOverallFrame: null,
  restartReconcilePendingOrigin: null,
  restartReconcileAnchorOverallFrame: null,
  restartReconcileSessionGreenCount: 0,
  restartReconcileLastSessionOverallFrame: null,
  restartReconcileMarshalGreenCount: 0,
  restartReconcileVehicleGreenCount: 0,
  restartReconcileLastCarStatusOverallFrame: null,
  restartReconcileDrsEnabledOverallFrame: null,
  restartReconcileObservedPitDuringPending: false,
  lastConfirmedRestartAtMs: 0,
  raceStateInvalidatedByFlashback: false,
  lapDataInvalidatedByFlashback: false,
  carStatusInvalidatedByFlashback: false,
  carDamageInvalidatedByFlashback: false,
  carDamageFullLayoutAvailable: false,
  lastFlashbackOverallFrame: null,
  vehicleFiaFlags: null,
  vehicleFiaFlagsLastFrame: null,
  vehicleFiaFlagsLastOverallFrame: null,
  vehicleFiaFlagsSessionUID: '',
  vehicleRedFlagObserved: false,
  vehicleRedFlagObservedAtFrame: null,
  vehicleRedFlagObservedAtOverallFrame: null,
  vehicleRedFlagContradictionPending: false,
  vehicleRedFlagGreenConfirmCount: 0,
  safetyCarDeltaSec: null,
  mechanicalUrgencyLevel: 'normal',
  weatherStatus: 0,
  trackTempC: 0,
  airTempC: 0,
  urgencyLevel: 'calm',
  carStatusFieldValidity: createInitialF1CarStatusFieldValidity(),
  fuelInTankKg: 0,
  fuelRemainingLaps: 0,
  fuelMix: 0,
  ersBatteryPct: 0,
  ersDeployMode: 0,
  visualTyreCompound: '',
  visualTyreLabelPt: '',
  tyresAgeLaps: 0,
  tyresWear: { rl: 0, rr: 0, fl: 0, fr: 0 },
  tyresDamage: { rl: 0, rr: 0, fl: 0, fr: 0 },
  brakesDamage: { rl: 0, rr: 0, fl: 0, fr: 0 },
  tyreBlisters: { rl: 0, rr: 0, fl: 0, fr: 0 },
  maxTyreWear: 0,
  mostWornTyreLabelPt: '',
  frontLeftWingDamage: 0,
  frontRightWingDamage: 0,
  rearWingDamage: 0,
  floorDamage: 0,
  diffuserDamage: 0,
  sidepodDamage: 0,
  drsFault: 0,
  ersFault: 0,
  gearBoxDamage: 0,
  engineDamage: 0,
  engineMGUHWear: 0,
  engineESWear: 0,
  engineCEWear: 0,
  engineICEWear: 0,
  engineMGUKWear: 0,
  engineTCWear: 0,
  engineBlown: 0,
  engineSeized: 0,
  lastDamageSnapshot: null,
  pendingCollisionInspection: null,
  lastResolvedCollisionInspection: null,
  brakesTempC: null,
  tyresSurfaceTempC: { rl: 0, rr: 0, fl: 0, fr: 0 },
  tyresInnerTempC: { rl: 0, rr: 0, fl: 0, fr: 0 },
  tyresPressurePsi: null,
  engineTempC: 0,
  alertsEnabled: true,
  raceEngineerMode: true,
  lastAlertAtMs: 0,
  lastDrsAlertAtMs: 0,
  lastDrsDefenseAlertAtMs: 0,
  lastErsAlertAtMs: 0,
  warnedTyreWear50: false,
  warnedTyreWear70: false,
  warnedLowFuel: false,
  warnedLowErs: false,
  warnedFullErs: false,
  lastWarnedFrontWingDamage: 0,
  lastWarnedRearWingDamage: 0,
  lastWarnedDamageByComponent: {},
  lastWarnedDamageAtMsByComponent: {},
  lastOvertakeVariant: -1,
  lastLossVariant: -1,
  lastLapSummaryLap: 0,
  lastRadioVariantByCategory: {},
  lastSpokenVariantTextByCategory: {},
  hasLoggedConnection: false,
  hasLoggedLapPacket: false,
  lockedHeaderSize: -1,
  lockedCarStride: -1,
  lockedPosOffset: -1,
  lockedLapNumCars: -1,
  lockedLapTrailBytes: -1,
  lockedLapMinBytes: -1,
  pendingVoiceAlerts: [],
  lastEnqueuedAlertText: '',
  lastEnqueuedAlertAtMs: 0,
  lastEnqueuedAlertCategory: null,
};

let activeSessionUidBigInt: bigint | null = null;
let maxLapSummarizedInSession = 0;
let sanitizeF1TextFn: (text: string) => string = (text: string) => text;
let terminalTtsPrewarmHook: ((text: string) => void) | null = null;

export function registerF1TerminalTtsPrewarmHook(
  hook: ((text: string) => void) | null
): void {
  terminalTtsPrewarmHook = hook;
}

interface F1CollisionDedupEntry {
  sessionUID: string;
  pairKey: string;
  incidentId: string;
  collisionAtMs: number;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  resolved: boolean;
}

interface F1PenaltyDedupEntry {
  key: string;
  sessionUID: string;
  vehicleIdx: number;
  otherVehicleIdx: number;
  penaltyType: number;
  infringementType: number;
  lapNum: number;
  timeSec: number;
  placesGained: number;
  recordedAtMs: number;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  sessionTime: number;
}

interface F1InvalidatedLapDedupEntry {
  sessionUID: string;
  lapNum: number;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  sessionTime: number;
  recordedAtMs: number;
  source: 'PENA' | 'LAP_DATA';
}

type F1RaceControlCorrelationKind =
  | 'warning'
  | 'time_penalty'
  | 'drive_through'
  | 'stop_go';

type F1WarningCorrelationSubkind = 'corner_cutting' | 'other_warning';

interface F1RaceControlCorrelationEntry {
  sessionUID: string;
  kind: F1RaceControlCorrelationKind;
  source: 'PENA' | 'LAP_DATA';
  lapNum: number;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  sessionTime: number;
  recordedAtMs: number;
  penaltySeconds?: number;
  warningSubkind?: F1WarningCorrelationSubkind;
  consumedByCounterpart: boolean;
}

interface F1RadioAlertHistoryEntry {
  text: string;
  createdAtMs: number;
  sessionUID: string;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  isTerminalSummary: boolean;
  category: F1VoiceAlertCategory;
}

export type F1RaceControlConfirmationOrigin =
  | 'scar_resume'
  | 'lgot_red_flag'
  | 'multi_source_vehicle_green'
  | 'multi_source_marshal_green'
  | 'multi_source_drse_green'
  | 'session_baseline';

export type F1RestartPendingOrigin =
  | 'packet1_sc_drop'
  | 'scar_returning'
  | 'scar_returned'
  | 'vehicle_red_flag';

export interface F1RaceControlTransitionRecord {
  previousState: F1RaceControlState;
  newState: F1RaceControlState;
  reason: string;
  confirmationOrigin: F1RaceControlConfirmationOrigin | null;
  overallFrameIdentifier: number | null;
  frameIdentifier: number | null;
  atMs: number;
}

export interface F1RaceControlRejectedEventRecord {
  packetId: number | null;
  eventCode: string | null;
  overallFrameIdentifier: number | null;
  frameIdentifier: number | null;
  reason: F1PacketRejectReason;
  detail?: string | null;
  atMs: number;
}

interface F1Packet3EventDedupEntry {
  key: string;
  sessionUID: string;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  eventCode: string;
  payloadHex: string;
  acceptedAtMs: number;
}

interface F1RaceStateFrameSnapshot {
  sessionUID: string;
  frameIdentifier: number;
  overallFrameIdentifier: number;
  recordedAtMs: number;
  safetyCarStatus: number;
  numRedFlags: number | null;
  rdflPendingCounterFloor: number | null;
  rdflEndedAtOverallFrame: number | null;
  redFlagActive: boolean;
  scarSafetyCarType: number | null;
  scarEventType: number | null;
  restartPending: boolean;
  restartConfirmedByReconciliation: boolean;
  restartConfirmedOrigin: F1RaceControlConfirmationOrigin | null;
  restartConfirmedOverallFrame: number | null;
  vehicleFiaFlags: number | null;
}

const F1_PACKET3_DEDUP_MAX_ENTRIES = 64;
const F1_RC_DIAGNOSTIC_HISTORY_MAX = 32;

let collisionDedupTable: F1CollisionDedupEntry[] = [];
let penaltyDedupTable: F1PenaltyDedupEntry[] = [];
let invalidatedLapDedupTable: F1InvalidatedLapDedupEntry[] = [];
let raceControlSourceCorrelationTable: F1RaceControlCorrelationEntry[] = [];
let packet3EventDedupTable: F1Packet3EventDedupEntry[] = [];
let packet3CausalLastOverallByFamily: Record<string, number> = {};
let packet3CausalLastFrameByFamily: Record<string, number> = {};
let raceControlTransitionHistory: F1RaceControlTransitionRecord[] = [];
let raceControlRejectedEventsHistory: F1RaceControlRejectedEventRecord[] = [];
let lastTrackedRaceControlState: F1RaceControlState = 'SESSION_INACTIVE';
let lastRaceControlTransitionReason: string | null = null;
let radioAlertHistory: F1RadioAlertHistoryEntry[] = [];
let raceStateFrameHistory: F1RaceStateFrameSnapshot[] = [];
let terminalEnteredFrameIdentifier: number | null = null;
let lastPenaTimePenaltyAtMs = 0;
let lastPenaDriveThroughAtMs = 0;
let lastPenaStopGoAtMs = 0;
let lastPenaWarningAtMs = 0;
let lastAppliedFlashbackSessionUID = '';
let lastAppliedFlashbackOverallFrame: number | null = null;
let lastAppliedFlashbackTargetFrame: number | null = null;

function extractF1Packet3RelevantPayloadHex(
  eventCode: string,
  msg: Buffer,
  packetFormat: number
): string {
  const safeSliceHex = (start: number, end: number): string => {
    const s = Math.min(msg.length, Math.max(0, start));
    const e = Math.min(msg.length, Math.max(s, end));
    return msg.subarray(s, e).toString('hex');
  };
  switch (eventCode) {
    case 'SCAR':
      return safeSliceHex(33, 35); // safetyCarType + eventType
    case 'FLBK':
      return safeSliceHex(33, 41); // flashbackFrameIdentifier + flashbackSessionTime
    case 'PENA':
      return safeSliceHex(33, 40); // penaltyType..placesGained
    case 'COLL':
      return packetFormat === 2026 ? safeSliceHex(33, 36) : safeSliceHex(33, 35);
    case 'RTMT':
      return safeSliceHex(33, 35); // vehicleIdx + reason
    case 'RCWN':
    case 'DTSV':
    case 'TMPT':
      return safeSliceHex(33, 34); // vehicleIdx
    case 'SGSV':
    case 'FTLP':
      return safeSliceHex(33, 38); // vehicleIdx + float32
    case 'OVTK':
      return safeSliceHex(33, 35); // overtakingVehicleIdx + beingOvertakenVehicleIdx
    case 'STLG':
      return safeSliceHex(33, 34); // numLights
    case 'BUTN':
      return safeSliceHex(33, 37); // buttonStatus uint32
    case 'SPTP':
      return safeSliceHex(33, 45);
    default:
      return safeSliceHex(33, 45);
  }
}

function resolveF1Packet3CausalFamily(eventCode: string): string {
  if (eventCode === 'SCAR') return 'SCAR';
  if (eventCode === 'RDFL' || eventCode === 'LGOT') return 'RED_FLAG_LIFECYCLE';
  if (
    eventCode === 'SSTA' ||
    eventCode === 'CHQF' ||
    eventCode === 'SEND' ||
    eventCode === 'RCWN'
  ) {
    return 'SESSION_LIFECYCLE';
  }
  if (eventCode === 'DRSE' || eventCode === 'DRSD') return 'DRS_CONTROL';
  if (eventCode === 'FLBK') return 'FLBK';
  return `EVENT:${eventCode}`;
}

function resetF1RestartReconciliationCounters(
  state: F1LiveTelemetryState = f1TelemetryState
): void {
  state.restartReconcileSessionGreenCount = 0;
  state.restartReconcileLastSessionOverallFrame = null;
  state.restartReconcileMarshalGreenCount = 0;
  state.restartReconcileVehicleGreenCount = 0;
  state.restartReconcileLastCarStatusOverallFrame = null;
  state.restartReconcileDrsEnabledOverallFrame = null;
  state.restartReconcileObservedPitDuringPending = false;
}

function isF1ScarPendingSupersededByReconciliation(
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  const supersedingFrame =
    state.restartConfirmedByReconciliation ||
    state.restartConfirmedOrigin === 'lgot_red_flag'
      ? state.restartConfirmedOverallFrame ??
        state.lastRestartCompletedOverallFrame
      : state.lastRestartCompletedOverallFrame;
  if (supersedingFrame === null) {
    return false;
  }
  if (state.scarLastOverallFrame === null) {
    return true;
  }
  return (
    compareUint32FrameOrder(supersedingFrame, state.scarLastOverallFrame) ===
    'newer'
  );
}

function hasPositiveGreenMarshalZones(
  marshalZones: F1MarshalZoneRecord[]
): boolean {
  const validZones = marshalZones.filter(
    (z) => typeof z.zoneFlag === 'number' && z.zoneFlag >= 0 && z.zoneFlag <= 4
  );
  if (validZones.length < 2) return false;
  let greenCount = 0;
  let yellowCount = 0;
  for (const z of validZones) {
    if (z.zoneFlag === 4) return false;
    if (z.zoneFlag === 1) greenCount += 1;
    if (z.zoneFlag === 3) yellowCount += 1;
  }
  if (yellowCount / validZones.length >= 0.5) return false;
  return greenCount >= Math.ceil(validZones.length * 0.5);
}

function recordF1RaceControlTransition(
  previousState: F1RaceControlState,
  newState: F1RaceControlState,
  reason: string,
  confirmationOrigin: F1RaceControlConfirmationOrigin | null,
  frameIdentifier: number | null,
  overallFrameIdentifier: number | null,
  nowMs: number
): void {
  lastTrackedRaceControlState = newState;
  lastRaceControlTransitionReason = reason;
  if (!f1TelemetryDiagnosticsEnabled) return;
  raceControlTransitionHistory.push({
    previousState,
    newState,
    reason,
    confirmationOrigin,
    overallFrameIdentifier,
    frameIdentifier,
    atMs: nowMs,
  });
  if (raceControlTransitionHistory.length > F1_RC_DIAGNOSTIC_HISTORY_MAX) {
    raceControlTransitionHistory.shift();
  }
}

function recordF1RaceControlRejectedEvent(
  entry: F1RaceControlRejectedEventRecord
): void {
  if (!f1TelemetryDiagnosticsEnabled) return;
  raceControlRejectedEventsHistory.push(entry);
  if (raceControlRejectedEventsHistory.length > F1_RC_DIAGNOSTIC_HISTORY_MAX) {
    raceControlRejectedEventsHistory.shift();
  }
}

function hasPendingScRestartPhase(
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  if (state.restartPending) return true;
  if (
    (state.scarEventType === 1 || state.scarEventType === 2) &&
    !isF1ScarPendingSupersededByReconciliation(state)
  ) {
    return true;
  }
  return false;
}

/**
 * HF-2026-RC (C): Reconciliação multi-fonte baseada exclusivamente em evidência UDP positiva,
 * fresca e coerente (Packet 1 + Packet 2 + Packet 7, ou Packet 3 DRSE corroborado) para sair
 * de `RESTART_PENDING` / `SAFETY_CAR_RETURNING` sem fabricar eventos `SCAR(3)` nem autorizar
 * combate por temporizadores, velocidade, voltas ou ausência de bandeiras (`0`).
 */
function tryReconcileF1RestartPendingFromEvidence(
  state: F1LiveTelemetryState,
  triggerSource: string,
  currentOverallFrame: number,
  currentFrameId: number,
  nowMs: number
): boolean {
  if (state.sessionLifecycleState !== 'ACTIVE') return false;
  if (!hasPendingScRestartPhase(state)) return false;
  // Nunca limpa Bandeira Vermelha (3 fontes) nem invalidação pós-Flashback
  if (
    state.redFlagActive ||
    state.vehicleRedFlagObserved ||
    isF1VehicleRedFlagActive(state, nowMs) ||
    state.raceStateInvalidatedByFlashback
  ) {
    return false;
  }
  // Nunca limpa contradição SCAR(0) Deployed quando Packet 1 nunca confirmou a neutralização
  if (
    state.scarContradictionActive &&
    state.scarEventType === 0 &&
    !state.sessionPacketConfirmedNeutralization
  ) {
    return false;
  }
  if (state.safetyCarStatus !== F1SafetyCarStatus.NONE) return false;
  if (state.postScarResumeLagScType !== null) return false;

  const sessionFresh = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
    state
  );
  const lapFresh = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_RACE_CONTROL_LAP_MAX_AGE_MS,
    state
  );
  const statusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
    state
  );
  if (!sessionFresh || !lapFresh || !statusFresh) return false;

  // Exige >= 2 pacotes Packet 1 (Session) distintos e consecutivos com safetyCarStatus === 0
  if (state.restartReconcileSessionGreenCount < 2) return false;

  // Verifica coerência de sessão e validade do Packet 7 (nunca vermelho, amarelo nem inválido -1)
  const fiaFlagSessionCoherent =
    !state.vehicleFiaFlagsSessionUID ||
    state.vehicleFiaFlagsSessionUID === state.sessionUID;
  if (
    !fiaFlagSessionCoherent ||
    state.vehicleFiaFlags === null ||
    state.vehicleFiaFlags < 0 ||
    state.vehicleFiaFlags === 4 ||
    state.vehicleFiaFlags === 3
  ) {
    return false;
  }

  // Verifica que nenhuma zona de comissários tem bandeira vermelha, amarela local no setor do jogador ou amarela generalizada
  if (state.marshalZones.some((z) => z.zoneFlag === 4)) return false;
  // HF-2026-RC.1 (RC-01): Nunca reconcilia para pista livre nem emite anúncio de bandeira verde
  // enquanto existir bandeira amarela local ativa para o carro do jogador.
  if (isF1PlayerInLocalYellowZone(state, nowMs)) return false;
  if (state.marshalZones.length >= 3) {
    const sectorCheck = analyzeF1MarshalZoneSectors({
      sessionFresh,
      lapFresh,
      carStatusFresh: statusFresh,
      marshalZones: state.marshalZones,
      trackLength: state.trackLength,
      playerLapDistance:
        state.playerCarIndex >= 0
          ? state.carLapDataByIndex[state.playerCarIndex]?.lapDistance ?? null
          : null,
      playerSectorZeroBased:
        state.playerCarIndex >= 0
          ? state.carLapDataByIndex[state.playerCarIndex]?.sector ?? null
          : null,
      vehicleFiaFlags: state.vehicleFiaFlags,
      vehicleFiaFlagSessionCoherent: fiaFlagSessionCoherent,
      playerInLocalYellowZone: false,
    });
    if (sectorCheck.widespreadYellow) return false;
  }

  // Exige ordem causal estrita pós-âncora (uint32-safe) para Packet 1, Packet 2 e Packet 7
  const anchorOverall =
    state.restartReconcileAnchorOverallFrame ??
    state.restartPendingSinceOverallFrame ??
    state.scarLastOverallFrame;
  const lapOverall = state.lastOverallFrameByPacketId[2];
  const statusOverall = state.lastOverallFrameByPacketId[7];
  const sessionOverall = state.lastOverallFrameByPacketId[1];
  if (
    typeof lapOverall !== 'number' ||
    typeof statusOverall !== 'number' ||
    typeof sessionOverall !== 'number'
  ) {
    return false;
  }
  const isPostOrAtAnchor = (frameVal: number): boolean => {
    if (anchorOverall === null) return true;
    const ord = compareUint32FrameOrder(frameVal, anchorOverall);
    return ord === 'newer' || ord === 'duplicate';
  };
  const isStrictlyPostAnchor = (frameVal: number): boolean => {
    if (anchorOverall === null) return true;
    return compareUint32FrameOrder(frameVal, anchorOverall) === 'newer';
  };
  if (
    !isStrictlyPostAnchor(sessionOverall) ||
    !isPostOrAtAnchor(lapOverall) ||
    !isPostOrAtAnchor(statusOverall)
  ) {
    return false;
  }

  // Verifica que o jogador está ativo (não na garagem inativo / retirado)
  const playerLap =
    state.playerCarIndex >= 0
      ? state.carLapDataByIndex[state.playerCarIndex]
      : undefined;
  if (
    playerLap &&
    playerLap.resultStatus !== null &&
    playerLap.resultStatus !== 0 &&
    playerLap.resultStatus !== F1PlayerResultStatus.ACTIVE
  ) {
    return false;
  }

  // Evidência POSITIVA de pista verde (NUNCA ausência de bandeiras / flags=0 / velocidade / voltas / tempo!):
  // Via C1: Packet 7 vehicleFiaFlags === 1 confirmado (>= 2 frames distintos pós-âncora,
  //         ou 1 frame vehicleFiaFlags === 1 corroborado por >= 1 Packet 1 com zonas verdes zoneFlag === 1)
  // Via C2: Zonas de comissários explicitamente verdes (zoneFlag === 1 em >= 50% das zonas) em >= 2 Packet 1 pós-âncora
  //         (cobre o jogador nas boxes quando o carro não recebe vehicleFiaFlags === 1 mas a pista emite zonas verdes)
  // Via C3: Evento oficial Packet 3 DRSE (DRS Enabled pela Direção de Corrida) estritamente posterior à âncora
  let confirmedOrigin: F1RaceControlConfirmationOrigin | null = null;
  if (
    state.restartReconcileVehicleGreenCount >= 2 ||
    (state.restartReconcileVehicleGreenCount >= 1 &&
      state.restartReconcileMarshalGreenCount >= 1)
  ) {
    confirmedOrigin = 'multi_source_vehicle_green';
  } else if (state.restartReconcileMarshalGreenCount >= 2) {
    confirmedOrigin = 'multi_source_marshal_green';
  } else if (
    state.restartReconcileDrsEnabledOverallFrame !== null &&
    isStrictlyPostAnchor(state.restartReconcileDrsEnabledOverallFrame) &&
    (state.lastActiveScOverallFrame === null ||
      compareUint32FrameOrder(
        state.restartReconcileDrsEnabledOverallFrame,
        state.lastActiveScOverallFrame
      ) === 'newer')
  ) {
    confirmedOrigin = 'multi_source_drse_green';
  }

  if (!confirmedOrigin) {
    return false;
  }

  const prevRcState = evaluateF1RaceControlState(state, nowMs);
  state.restartPending = false;
  state.restartPendingSinceLap = 0;
  state.restartPendingSinceLapDist = null;
  state.restartPendingSinceFrame = null;
  state.restartPendingSinceOverallFrame = null;
  state.restartPendingSinceMs = 0;
  state.scarContradictionActive = false;
  state.sessionPacketConfirmedNeutralization = false;
  state.restartConfirmedByReconciliation = true;
  state.restartConfirmedOrigin = confirmedOrigin;
  state.restartConfirmedOverallFrame = currentOverallFrame >>> 0;
  state.lastRestartCompletedOverallFrame = currentOverallFrame >>> 0;
  state.restartConfirmedAtMs = nowMs;
  state.lastConfirmedRestartAtMs = nowMs;
  state.restartReconcilePendingOrigin = null;
  state.restartReconcileAnchorOverallFrame = null;
  resetF1RestartReconciliationCounters(state);

  const nextRcState = evaluateF1RaceControlState(state, nowMs);
  recordF1RaceControlTransition(
    prevRcState,
    nextRcState,
    `reconciled_via_${triggerSource}`,
    confirmedOrigin,
    currentFrameId,
    currentOverallFrame,
    nowMs
  );

  if (
    nextRcState === 'GREEN' &&
    !state.raceStateInvalidatedByFlashback &&
    !isF1SessionInTerminalState(state) &&
    state.alertsEnabled
  ) {
    state.lastAlertAtMs = nowMs;
    const mechPostRestart = evaluateF1MechanicalSafetyForState(state, nowMs);
    enqueueF1VoiceAlert(
      mechPostRestart.status === 'CRITICAL'
        ? 'Bandeira verde confirmada, mas o carro tem danos críticos. Gere o ritmo com máxima prudência e evita forçar ataques.'
        : 'Bandeira verde, pista livre! Retoma o ritmo de corrida.',
      2,
      nowMs,
      {
        category: 'race_control',
        frameIdentifier: currentFrameId,
      }
    );
  }
  state.urgencyLevel = evaluateF1EngineerUrgency(state, nowMs);
  recordF1RaceStateFrameSnapshot(
    currentFrameId,
    currentOverallFrame,
    nowMs,
    state
  );
  return true;
}

function uint32FrameDistanceLocal(a: number, b: number): number {
  const diff = (a - b) >>> 0;
  return diff <= 0x7fffffff ? diff : (b - a) >>> 0;
}

/**
 * Avalia no domínio estrito de `frameIdentifier` (simulação, uint32 com wraparound)
 * se um acontecimento registado em `eventFrameId` ocorreu DEPOIS de `targetFrameId`
 * (ou seja, foi desfeito pelo Flashback).
 */
function isFrameUndoneByFlashback(
  eventFrameId: number | undefined,
  targetFrameId: number
): boolean {
  if (typeof eventFrameId !== 'number' || !Number.isFinite(eventFrameId)) {
    return true;
  }
  return (
    compareUint32FrameOrder(targetFrameId >>> 0, eventFrameId >>> 0) ===
    'out_of_order'
  );
}

function hasInvalidatedLapDedup(sessionUID: string, lapNum: number): boolean {
  if (lapNum <= 0) return false;
  return invalidatedLapDedupTable.some(
    (entry) => entry.sessionUID === sessionUID && entry.lapNum === lapNum
  );
}

function recordInvalidatedLapDedup(entry: F1InvalidatedLapDedupEntry): void {
  if (entry.lapNum <= 0) return;
  if (hasInvalidatedLapDedup(entry.sessionUID, entry.lapNum)) return;
  invalidatedLapDedupTable.push(entry);
  if (invalidatedLapDedupTable.length > F1_MAX_DEDUP_ENTRIES) {
    invalidatedLapDedupTable.shift();
  }
}

function isDuplicatePenaEvent(params: {
  sessionUID: string;
  vehicleIdx: number;
  otherVehicleIdx: number;
  penaltyType: number;
  infringementType: number;
  lapNum: number;
  timeSec: number;
  placesGained: number;
  overallFrameIdentifier: number;
  frameIdentifier: number;
  sessionTime: number;
  nowMs: number;
}): boolean {
  const {
    sessionUID,
    vehicleIdx,
    otherVehicleIdx,
    penaltyType,
    infringementType,
    lapNum,
    timeSec,
    placesGained,
    overallFrameIdentifier,
    frameIdentifier,
    sessionTime,
    nowMs,
  } = params;

  for (const entry of penaltyDedupTable) {
    if (
      entry.sessionUID !== sessionUID ||
      entry.vehicleIdx !== vehicleIdx ||
      entry.otherVehicleIdx !== otherVehicleIdx ||
      entry.penaltyType !== penaltyType ||
      entry.infringementType !== infringementType ||
      entry.lapNum !== lapNum ||
      entry.timeSec !== timeSec ||
      entry.placesGained !== placesGained
    ) {
      continue;
    }

    // Retransmissão exata pelo identificador global ou de simulação
    if (
      entry.overallFrameIdentifier === overallFrameIdentifier ||
      entry.frameIdentifier === frameIdentifier
    ) {
      return true;
    }

    // Retransmissão muito próxima no domínio temporal do mesmo acontecimento
    const frameDist = uint32FrameDistanceLocal(
      frameIdentifier,
      entry.frameIdentifier
    );
    const hasSessionTime =
      Number.isFinite(sessionTime) &&
      sessionTime > 0 &&
      Number.isFinite(entry.sessionTime) &&
      entry.sessionTime > 0;
    const withinTimeWindow = hasSessionTime
      ? Math.abs(sessionTime - entry.sessionTime) <= F1_PENA_RETRANSMIT_WINDOW_SEC
      : Math.abs(nowMs - entry.recordedAtMs) <= F1_PENA_RETRANSMIT_WINDOW_MS;

    if (frameDist <= F1_PENA_RETRANSMIT_MAX_FRAME_DELTA && withinTimeWindow) {
      return true;
    }
  }
  return false;
}

function tryConsumeRaceControlCounterpart(params: {
  sessionUID: string;
  kind: F1RaceControlCorrelationKind;
  counterpartSource: 'PENA' | 'LAP_DATA';
  lapNum: number;
  frameIdentifier: number;
  sessionTime: number;
  nowMs: number;
  penaltySeconds?: number;
  warningSubkind?: F1WarningCorrelationSubkind;
}): boolean {
  const {
    sessionUID,
    kind,
    counterpartSource,
    lapNum,
    frameIdentifier,
    sessionTime,
    nowMs,
    penaltySeconds,
    warningSubkind,
  } = params;

  for (let i = raceControlSourceCorrelationTable.length - 1; i >= 0; i--) {
    const entry = raceControlSourceCorrelationTable[i];
    if (
      entry.consumedByCounterpart ||
      entry.sessionUID !== sessionUID ||
      entry.kind !== kind ||
      entry.source !== counterpartSource
    ) {
      continue;
    }

    // Correção A (C1.3): Em penalizações de tempo, exige correspondência exata dos segundos quando ambos são > 0
    if (
      kind === 'time_penalty' &&
      typeof penaltySeconds === 'number' &&
      penaltySeconds > 0 &&
      typeof entry.penaltySeconds === 'number' &&
      entry.penaltySeconds > 0 &&
      entry.penaltySeconds !== penaltySeconds
    ) {
      continue;
    }

    // Correção A (C1.3): Em advertências, exige correspondência do subtipo (limites de pista vs colisão/outra)
    if (
      kind === 'warning' &&
      warningSubkind !== undefined &&
      entry.warningSubkind !== undefined &&
      entry.warningSubkind !== warningSubkind
    ) {
      continue;
    }

    const lapCompatible =
      lapNum === 0 ||
      entry.lapNum === 0 ||
      Math.abs(lapNum - entry.lapNum) <= 1;
    if (!lapCompatible) continue;

    const frameDist = uint32FrameDistanceLocal(
      frameIdentifier,
      entry.frameIdentifier
    );
    const wallDeltaMs = Math.abs(nowMs - entry.recordedAtMs);
    const hasSessionTime =
      Number.isFinite(sessionTime) &&
      sessionTime > 0 &&
      Number.isFinite(entry.sessionTime) &&
      entry.sessionTime > 0;
    const simDeltaOk = hasSessionTime
      ? Math.abs(sessionTime - entry.sessionTime) <= 3.5
      : true;

    if (
      (frameDist <= F1_CROSS_PACKET_CORRELATION_MAX_FRAME_DELTA && simDeltaOk) ||
      wallDeltaMs <= F1_CROSS_PACKET_CORRELATION_WINDOW_MS
    ) {
      entry.consumedByCounterpart = true;
      return true;
    }
  }
  return false;
}

function recordRaceControlSourceEvent(
  entry: Omit<F1RaceControlCorrelationEntry, 'consumedByCounterpart'>
): void {
  raceControlSourceCorrelationTable.push({
    ...entry,
    consumedByCounterpart: false,
  });
  if (raceControlSourceCorrelationTable.length > F1_MAX_DEDUP_ENTRIES) {
    raceControlSourceCorrelationTable.shift();
  }
}

function recordF1RaceStateFrameSnapshot(
  frameIdentifier: number,
  overallFrameIdentifier: number,
  nowMs: number,
  state: F1LiveTelemetryState = f1TelemetryState
): void {
  if (!state.sessionUID) return;
  const normFrame = frameIdentifier >>> 0;
  const normOverall = overallFrameIdentifier >>> 0;
  const lastSnap =
    raceStateFrameHistory.length > 0
      ? raceStateFrameHistory[raceStateFrameHistory.length - 1]
      : null;
  if (
    lastSnap &&
    lastSnap.sessionUID === state.sessionUID &&
    lastSnap.frameIdentifier === normFrame &&
    lastSnap.safetyCarStatus === state.safetyCarStatus &&
    lastSnap.numRedFlags === state.numRedFlags &&
    lastSnap.rdflPendingCounterFloor === state.rdflPendingCounterFloor &&
    lastSnap.rdflEndedAtOverallFrame === state.rdflEndedAtOverallFrame &&
    lastSnap.redFlagActive === state.redFlagActive &&
    lastSnap.scarSafetyCarType === state.scarSafetyCarType &&
    lastSnap.scarEventType === state.scarEventType &&
    lastSnap.restartPending === state.restartPending &&
    lastSnap.restartConfirmedByReconciliation ===
      state.restartConfirmedByReconciliation &&
    lastSnap.restartConfirmedOrigin === state.restartConfirmedOrigin &&
    lastSnap.restartConfirmedOverallFrame ===
      state.restartConfirmedOverallFrame &&
    lastSnap.vehicleFiaFlags === state.vehicleFiaFlags
  ) {
    lastSnap.overallFrameIdentifier = normOverall;
    lastSnap.recordedAtMs = nowMs;
    return;
  }
  raceStateFrameHistory.push({
    sessionUID: state.sessionUID,
    frameIdentifier: normFrame,
    overallFrameIdentifier: normOverall,
    recordedAtMs: nowMs,
    safetyCarStatus: state.safetyCarStatus,
    numRedFlags: state.numRedFlags,
    rdflPendingCounterFloor: state.rdflPendingCounterFloor,
    rdflEndedAtOverallFrame: state.rdflEndedAtOverallFrame,
    redFlagActive: state.redFlagActive,
    scarSafetyCarType: state.scarSafetyCarType,
    scarEventType: state.scarEventType,
    restartPending: state.restartPending,
    restartConfirmedByReconciliation: state.restartConfirmedByReconciliation,
    restartConfirmedOrigin: state.restartConfirmedOrigin,
    restartConfirmedOverallFrame: state.restartConfirmedOverallFrame,
    vehicleFiaFlags: state.vehicleFiaFlags,
  });
  if (raceStateFrameHistory.length > 240) {
    raceStateFrameHistory.shift();
  }
}

function clearF1EventDeduplicationTables(): void {
  collisionDedupTable = [];
  penaltyDedupTable = [];
  invalidatedLapDedupTable = [];
  raceControlSourceCorrelationTable = [];
  packet3EventDedupTable = [];
  packet3CausalLastOverallByFamily = {};
  packet3CausalLastFrameByFamily = {};
  radioAlertHistory = [];
  raceStateFrameHistory = [];
  terminalEnteredFrameIdentifier = null;
  lastPenaTimePenaltyAtMs = 0;
  lastPenaDriveThroughAtMs = 0;
  lastPenaStopGoAtMs = 0;
  lastPenaWarningAtMs = 0;
  lastAppliedFlashbackSessionUID = '';
  lastAppliedFlashbackOverallFrame = null;
  lastAppliedFlashbackTargetFrame = null;
}

function pruneF1DeduplicationOnFlashback(
  currentFrameId: number,
  overallFrameId?: number,
  nowMs = Date.now()
): boolean {
  const normalizedTargetFrame = currentFrameId >>> 0;
  const normalizedOverallFrame =
    typeof overallFrameId === 'number' &&
    Number.isFinite(overallFrameId) &&
    overallFrameId >= 0
      ? overallFrameId >>> 0
      : null;

  // Correção C (C1.3): Se um segundo Flashback consecutivo recuar ainda mais no frameIdentifier
  // (`compareUint32FrameOrder === 'out_of_order'`), NÃO é um evento duplicado do primeiro Flashback
  // e deve executar integralmente a poda para o novo delta de 1..5 frames.
  const isFurtherRewind =
    lastAppliedFlashbackTargetFrame !== null &&
    compareUint32FrameOrder(
      normalizedTargetFrame,
      lastAppliedFlashbackTargetFrame
    ) === 'out_of_order';

  const isDuplicateFlashbackEvent =
    !isFurtherRewind &&
    lastAppliedFlashbackSessionUID === f1TelemetryState.sessionUID &&
    normalizedOverallFrame !== null &&
    lastAppliedFlashbackOverallFrame !== null &&
    lastAppliedFlashbackTargetFrame !== null &&
    uint32FrameDistanceLocal(
      normalizedOverallFrame,
      lastAppliedFlashbackOverallFrame
    ) <= 5 &&
    uint32FrameDistanceLocal(
      normalizedTargetFrame,
      lastAppliedFlashbackTargetFrame
    ) <= 5;

  if (isDuplicateFlashbackEvent) {
    for (const pidStr of Object.keys(f1TelemetryState.lastFrameByPacketId)) {
      const pid = Number(pidStr);
      const prevF = f1TelemetryState.lastFrameByPacketId[pid];
      if (
        typeof prevF === 'number' &&
        compareUint32FrameOrder(normalizedTargetFrame, prevF) === 'out_of_order'
      ) {
        f1TelemetryState.lastFrameByPacketId[pid] = normalizedTargetFrame;
      }
    }
    return false;
  }

  lastAppliedFlashbackSessionUID = f1TelemetryState.sessionUID;
  lastAppliedFlashbackOverallFrame = normalizedOverallFrame;
  lastAppliedFlashbackTargetFrame = normalizedTargetFrame;
  f1TelemetryState.frameIdentifier = normalizedTargetFrame;
  f1TelemetryState.lastFlashbackOverallFrame = normalizedOverallFrame;

  // Preserva integralmente o comportamento do motor geométrico A2.2 durante Flashback
  handleF1TrackMapFlashback(normalizedOverallFrame, normalizedTargetFrame);
  clearF1ConversationContext('flashback');
  resetStintAdvisorForFlashback();
  resetRadioArbiterTopicCooldowns('flashback');

  // Correção D (C1.3) & DEF-04 (C1.4.1): Reconciliação fail-closed do estado de neutralização / Safety Car / Bandeira Vermelha após Flashback.
  // Qualquer Flashback invalida imediatamente a autorização de combate até chegar um Packet 1 pós-Flashback coerente.
  const currentUid = f1TelemetryState.sessionUID;
  const lastSessionFrameBeforePrune = f1TelemetryState.lastFrameByPacketId[1];
  const hadNeutralizationBeforePrune =
    f1TelemetryState.safetyCarStatus !== 0 ||
    f1TelemetryState.redFlagActive ||
    f1TelemetryState.scarEventType === 0 ||
    f1TelemetryState.scarEventType === 1 ||
    f1TelemetryState.scarEventType === 2 ||
    f1TelemetryState.restartPending ||
    f1TelemetryState.vehicleFiaFlags === 3 ||
    f1TelemetryState.vehicleFiaFlags === 4 ||
    f1TelemetryState.vehicleRedFlagObserved;

  const undoneRaceStateSnapshots = raceStateFrameHistory.filter(
    (snap) =>
      snap.sessionUID === currentUid &&
      isFrameUndoneByFlashback(snap.frameIdentifier, normalizedTargetFrame)
  );
  raceStateFrameHistory = raceStateFrameHistory.filter(
    (snap) =>
      snap.sessionUID === currentUid &&
      !isFrameUndoneByFlashback(snap.frameIdentifier, normalizedTargetFrame)
  );

  const undoneNeutralizationSnapshot = undoneRaceStateSnapshots.some(
    (snap) =>
      snap.safetyCarStatus !== 0 ||
      snap.redFlagActive ||
      snap.scarEventType !== null ||
      snap.restartPending ||
      snap.vehicleFiaFlags === 3 ||
      snap.vehicleFiaFlags === 4
  );
  const scarWasUndone =
    f1TelemetryState.scarLastFrameIdentifier !== null &&
    isFrameUndoneByFlashback(
      f1TelemetryState.scarLastFrameIdentifier,
      normalizedTargetFrame
    );
  const redFlagWasUndone =
    f1TelemetryState.redFlagActivatedAtFrame !== null &&
    isFrameUndoneByFlashback(
      f1TelemetryState.redFlagActivatedAtFrame,
      normalizedTargetFrame
    );
  const restartWasUndone =
    f1TelemetryState.restartPendingSinceFrame !== null &&
    isFrameUndoneByFlashback(
      f1TelemetryState.restartPendingSinceFrame,
      normalizedTargetFrame
    );
  const sessionPacketWasUndone =
    typeof lastSessionFrameBeforePrune === 'number' &&
    isFrameUndoneByFlashback(
      lastSessionFrameBeforePrune,
      normalizedTargetFrame
    );

  if (scarWasUndone) {
    const latestSurvivingSnap =
      raceStateFrameHistory.length > 0
        ? raceStateFrameHistory[raceStateFrameHistory.length - 1]
        : null;
    f1TelemetryState.scarSafetyCarType =
      latestSurvivingSnap?.scarSafetyCarType ?? null;
    f1TelemetryState.scarEventType = latestSurvivingSnap?.scarEventType ?? null;
    f1TelemetryState.scarLastFrameIdentifier =
      latestSurvivingSnap?.frameIdentifier ?? null;
    f1TelemetryState.scarLastOverallFrame =
      latestSurvivingSnap?.overallFrameIdentifier ?? null;
    f1TelemetryState.scarContradictionActive = false;
  }

  if (redFlagWasUndone) {
    f1TelemetryState.redFlagActive = false;
    f1TelemetryState.redFlagActivatedAtFrame = null;
    f1TelemetryState.redFlagActivatedAtOverallFrame = null;
  }

  if (restartWasUndone) {
    f1TelemetryState.restartPending = false;
    f1TelemetryState.restartPendingSinceLap = 0;
    f1TelemetryState.restartPendingSinceLapDist = null;
    f1TelemetryState.restartPendingSinceFrame = null;
    f1TelemetryState.restartPendingSinceOverallFrame = null;
    f1TelemetryState.restartPendingSinceMs = 0;
  }

  const vehicleRedFlagWasUndone =
    f1TelemetryState.vehicleRedFlagObservedAtFrame !== null &&
    isFrameUndoneByFlashback(
      f1TelemetryState.vehicleRedFlagObservedAtFrame,
      normalizedTargetFrame
    );
  if (vehicleRedFlagWasUndone) {
    f1TelemetryState.vehicleRedFlagObserved = false;
    f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
    f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
    f1TelemetryState.vehicleRedFlagContradictionPending = false;
    f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
  }

  if (
    f1TelemetryState.vehicleFiaFlagsLastFrame !== null &&
    isFrameUndoneByFlashback(
      f1TelemetryState.vehicleFiaFlagsLastFrame,
      normalizedTargetFrame
    )
  ) {
    f1TelemetryState.vehicleFiaFlags = null;
    f1TelemetryState.vehicleFiaFlagsLastFrame = null;
    f1TelemetryState.vehicleFiaFlagsLastOverallFrame = null;
  }

  if (
    undoneNeutralizationSnapshot ||
    scarWasUndone ||
    redFlagWasUndone ||
    vehicleRedFlagWasUndone ||
    restartWasUndone ||
    (sessionPacketWasUndone && hadNeutralizationBeforePrune)
  ) {
    const latestSurvivingSnap =
      raceStateFrameHistory.length > 0
        ? raceStateFrameHistory[raceStateFrameHistory.length - 1]
        : null;
    // Invalida o estado de Safety Car / neutralização obsoleto desfeito pelo Flashback
    // e marca o estado da corrida como desconhecido até confirmação por Packet 1 posterior ao Flashback
    f1TelemetryState.safetyCarStatus =
      latestSurvivingSnap && latestSurvivingSnap.safetyCarStatus !== 0
        ? latestSurvivingSnap.safetyCarStatus
        : 0;
    f1TelemetryState.redFlagActive =
      latestSurvivingSnap?.redFlagActive ?? false;
    if (!f1TelemetryState.redFlagActive) {
      f1TelemetryState.redFlagActivatedAtFrame = null;
      f1TelemetryState.redFlagActivatedAtOverallFrame = null;
    }
    f1TelemetryState.restartPending =
      latestSurvivingSnap?.restartPending ?? false;
    if (!f1TelemetryState.restartPending) {
      f1TelemetryState.restartPendingSinceLap = 0;
      f1TelemetryState.restartPendingSinceLapDist = null;
      f1TelemetryState.restartPendingSinceFrame = null;
      f1TelemetryState.restartPendingSinceOverallFrame = null;
      f1TelemetryState.restartPendingSinceMs = 0;
    }
    f1TelemetryState.vehicleFiaFlags =
      latestSurvivingSnap?.vehicleFiaFlags ?? null;
    if (f1TelemetryState.vehicleFiaFlags !== 4) {
      f1TelemetryState.vehicleRedFlagObserved = false;
      f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
      f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
      f1TelemetryState.vehicleRedFlagContradictionPending = false;
      f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
    }
    f1TelemetryState.scarContradictionActive = false;
  }

  // HF-2026-RC: Poda deduplicação composta de Packet 3, histórico causal por família e contadores de reconciliação pós-Flashback
  packet3EventDedupTable = packet3EventDedupTable.filter(
    (entry) =>
      entry.sessionUID === currentUid &&
      !isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
  );
  for (const family of Object.keys(packet3CausalLastFrameByFamily)) {
    const famFrame = packet3CausalLastFrameByFamily[family];
    if (isFrameUndoneByFlashback(famFrame, normalizedTargetFrame)) {
      delete packet3CausalLastFrameByFamily[family];
      delete packet3CausalLastOverallByFamily[family];
    }
  }
  const latestSurvivingForRc =
    raceStateFrameHistory.length > 0
      ? raceStateFrameHistory[raceStateFrameHistory.length - 1]
      : null;
  f1TelemetryState.scarResumeSupersededByNewNeutralization = false;
  f1TelemetryState.lastRestartCompletedOverallFrame = null;
  f1TelemetryState.sessionPacketConfirmedNeutralization =
    (latestSurvivingForRc?.safetyCarStatus ?? 0) ===
      F1SafetyCarStatus.FULL_SAFETY_CAR ||
    (latestSurvivingForRc?.safetyCarStatus ?? 0) ===
      F1SafetyCarStatus.VIRTUAL_SAFETY_CAR;
  f1TelemetryState.lastActiveScOverallFrame =
    f1TelemetryState.sessionPacketConfirmedNeutralization
      ? (latestSurvivingForRc?.overallFrameIdentifier ?? null)
      : null;
  f1TelemetryState.postScarResumeLagScType = null;
  f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
  f1TelemetryState.postScarResumeLagFirstAtMs = 0;
  f1TelemetryState.restartConfirmedByReconciliation =
    latestSurvivingForRc?.restartConfirmedByReconciliation ?? false;
  f1TelemetryState.restartConfirmedOrigin =
    latestSurvivingForRc?.restartConfirmedOrigin ?? null;
  f1TelemetryState.restartConfirmedOverallFrame =
    latestSurvivingForRc?.restartConfirmedOverallFrame ?? null;
  f1TelemetryState.restartConfirmedAtMs = 0;
  f1TelemetryState.restartReconcilePendingOrigin = null;
  f1TelemetryState.restartReconcileAnchorOverallFrame = null;
  resetF1RestartReconciliationCounters(f1TelemetryState);

  // HF-F1-B / HF-F1-B.1 / HF-F1-B.2: Mantém o contador histórico `numRedFlags` e o estado de reconciliação
  // das 3 fontes (Packet 1, RDFL e Packet 7) coerentes com o instante sobrevivente do Flashback.
  if (
    redFlagWasUndone ||
    vehicleRedFlagWasUndone ||
    sessionPacketWasUndone ||
    undoneNeutralizationSnapshot
  ) {
    const latestSurvivingSnapForRedFlags =
      raceStateFrameHistory.length > 0
        ? raceStateFrameHistory[raceStateFrameHistory.length - 1]
        : null;
    f1TelemetryState.numRedFlags =
      latestSurvivingSnapForRedFlags?.numRedFlags ?? null;
    f1TelemetryState.rdflPendingCounterFloor =
      latestSurvivingSnapForRedFlags?.rdflPendingCounterFloor ?? null;
    f1TelemetryState.rdflEndedAtOverallFrame =
      latestSurvivingSnapForRedFlags?.rdflEndedAtOverallFrame ?? null;
  }

  // DEF-04: Fail-closed obrigatório após qualquer Flashback — combate permanece bloqueado
  // até chegar um Packet 1 pós-Flashback válido e coerente (Packet 7 isolado nunca limpa esta flag).
  f1TelemetryState.lastConfirmedRestartAtMs = 0;
  f1TelemetryState.raceStateInvalidatedByFlashback = true;
  // INT-01 HOTFIX 01 (HF-05): Marca janela transitória pós-Flashback para LapData/penalizações
  // (limpa exclusivamente quando chegar um Packet 2 pós-Flashback; preserva carParticipantsByIndex).
  f1TelemetryState.lapDataInvalidatedByFlashback = true;
  // HF-2026-A (AUD-2026-02): Invalida também os campos de CarStatus (Packet 7) pós-Flashback
  // até chegar um Packet 7 novo com campos válidos, impedindo reutilização de combustível/ERS/DRS/pneus antigos.
  f1TelemetryState.carStatusInvalidatedByFlashback = true;
  f1TelemetryState.carStatusFieldValidity =
    createInitialF1CarStatusFieldValidity();
  f1TelemetryState.carStatusBriefByIndex = {};
  f1TelemetryState.drsAllowed = false;
  f1TelemetryState.visualTyreCompound = '';
  f1TelemetryState.visualTyreLabelPt = '';
  // INT-04: Invalida também o snapshot de danos pós-Flashback até chegar um Packet 10 novo,
  // impedindo que danos anteriores ao Flashback sejam reutilizados ou assumidos como limpos.
  f1TelemetryState.carDamageInvalidatedByFlashback = true;

  // Sincroniza lastFrameByPacketId para todos os Packet IDs (incluindo pacotes lentos de 2 Hz)
  // para impedir re-disparos duplicados de Flashback quando chegarem frames posteriores.
  for (const pidStr of Object.keys(f1TelemetryState.lastFrameByPacketId)) {
    const pid = Number(pidStr);
    const prevF = f1TelemetryState.lastFrameByPacketId[pid];
    if (
      typeof prevF === 'number' &&
      compareUint32FrameOrder(normalizedTargetFrame, prevF) === 'out_of_order'
    ) {
      f1TelemetryState.lastFrameByPacketId[pid] = normalizedTargetFrame;
    }
  }

  // Reconciliação temporal por frameIdentifier (uint32) das tabelas de deduplicação e correlação
  collisionDedupTable = collisionDedupTable.filter(
    (entry) =>
      !isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
  );
  penaltyDedupTable = penaltyDedupTable.filter(
    (entry) =>
      !isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
  );
  invalidatedLapDedupTable = invalidatedLapDedupTable.filter(
    (entry) =>
      !isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
  );
  raceControlSourceCorrelationTable = raceControlSourceCorrelationTable.filter(
    (entry) =>
      !isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
  );

  // Reconciliação temporal do histórico desportivo de penalizações (preserva eventos anteriores válidos)
  f1TelemetryState.penaltyHistory = f1TelemetryState.penaltyHistory.filter(
    (rec) =>
      rec.sessionUID === currentUid &&
      !isFrameUndoneByFlashback(rec.frameIdentifier, normalizedTargetFrame)
  );
  f1TelemetryState.lastPenaltyRecord =
    f1TelemetryState.penaltyHistory.length > 0
      ? f1TelemetryState.penaltyHistory[
          f1TelemetryState.penaltyHistory.length - 1
        ]
      : null;

  // INT-01 HOTFIX 02 (H2-P1-02): Qualquer Flashback invalida integralmente o LapData em memória
  // (mesmo quando targetFrame >= último lapFrame recebido), impedindo que qualquer consumidor
  // (snapshots, API, classificação, gaps, penalizações próprias/adversárias e secções 1/2/7B/7C/8/9)
  // leia dados anteriores ao Flashback. Preserva integralmente carParticipantsByIndex.
  f1TelemetryState.carLapDataByIndex = {};
  f1TelemetryState.hasFinalClassificationPacket = false;
  f1TelemetryState.finalClassification = null;
  f1TelemetryState.position = 0;
  clearF1TrackedPositionAlerts(true);
  f1TelemetryState.candidatePosition = 0;
  f1TelemetryState.candidatePositionSinceMs = 0;
  f1TelemetryState.lastPositionLockContext = 'flashback';
  f1TelemetryState.currentLap = 0;
  f1TelemetryState.pitStatus = 0;
  f1TelemetryState.currentLapInvalid = 0;
  f1TelemetryState.gapToCarAheadSec = 0;
  f1TelemetryState.gapToCarBehindSec = 0;
  f1TelemetryState.gapToCarAheadExactSec = null;
  f1TelemetryState.gapToCarBehindExactSec = null;
  f1TelemetryState.gapToRaceLeaderExactSec = null;
  f1TelemetryState.lastValidGapAheadAtMs = 0;
  f1TelemetryState.lastValidGapBehindAtMs = 0;
  f1TelemetryState.lastValidGapLeaderAtMs = 0;
  f1TelemetryState.lastLapGapAheadSec = 0;
  f1TelemetryState.lastLapGapBehindSec = 0;
  f1TelemetryState.paceDeltaAheadSec = 0;
  f1TelemetryState.paceDeltaBehindSec = 0;
  f1TelemetryState.safetyCarDeltaSec = null;
  f1TelemetryState.penaltiesSec = 0;
  f1TelemetryState.totalWarnings = 0;
  f1TelemetryState.cornerWarnings = 0;
  f1TelemetryState.unservedDriveThroughPens = 0;
  f1TelemetryState.unservedStopGoPens = 0;
  f1TelemetryState.pitStopShouldServePen = 0;
  f1TelemetryState.playerPenaltiesAvailable = false;
  f1TelemetryState.playerPenaltiesComplete = false;
  f1TelemetryState.playerPenaltiesSec = null;
  f1TelemetryState.playerTotalWarnings = null;
  f1TelemetryState.playerCornerWarnings = null;
  f1TelemetryState.playerUnservedDriveThroughPens = null;
  f1TelemetryState.playerUnservedStopGoPens = null;
  f1TelemetryState.playerPitStopShouldServePen = null;

  // Recuperação de estado terminal desfeito pelo Flashback (ex.: abandono por danos terminais)
  let recoveredFromTerminal = false;
  if (
    isF1SessionInTerminalState(f1TelemetryState) &&
    (terminalEnteredFrameIdentifier === null ||
      isFrameUndoneByFlashback(
        terminalEnteredFrameIdentifier,
        normalizedTargetFrame
      ))
  ) {
    recoveredFromTerminal = true;
    transitionF1SessionLifecycle('ACTIVE', {
      nowMs,
      reason: 'flashback_recovery',
    });
  }

  // Reconciliação da fila de alertas pendentes e da última mensagem de rádio
  // HF01 (P2-02): Todos os alertas removidos pelo Flashback transitam explicitamente para CANCELLED no radioArbiter
  // (e monitorizações desfeitas notificam o motor de eviction), impedindo registos órfãos em QUEUED.
  const prevPendingLen = f1TelemetryState.pendingVoiceAlerts.length;
  f1TelemetryState.pendingVoiceAlerts =
    f1TelemetryState.pendingVoiceAlerts.filter((a) => {
      let removeReason: string | null = null;
      if (
        a.category === 'collision_contact' ||
        a.category === 'collision_inspection' ||
        a.category === 'collision_damage' ||
        isF1CombatAlertCategory(a.category)
      ) {
        removeReason = 'flashback_rewind';
      } else if (recoveredFromTerminal && a.isTerminalSummary === true) {
        removeReason = 'flashback_terminal_recovered';
      } else if (
        isFrameUndoneByFlashback(a.frameIdentifier, normalizedTargetFrame)
      ) {
        removeReason = 'flashback_rewind';
      }
      if (removeReason) {
        transitionRadioAlertServerState(
          a.alertId || a.opponentWatchNotificationId,
          'CANCELLED',
          nowMs,
          removeReason
        );
        if (a.opponentWatchNotificationId) {
          notifyOpponentWatchAlertEvicted(
            a.opponentWatchNotificationId,
            'cancelled',
            nowMs
          );
        }
        return false;
      }
      return true;
    });
  const removedPending =
    prevPendingLen - f1TelemetryState.pendingVoiceAlerts.length;

  const prevRadioHistLen = radioAlertHistory.length;
  radioAlertHistory = radioAlertHistory.filter((entry) => {
    if (entry.sessionUID !== currentUid) return false;
    if (recoveredFromTerminal && entry.isTerminalSummary) return false;
    if (
      isFrameUndoneByFlashback(entry.frameIdentifier, normalizedTargetFrame)
    ) {
      return false;
    }
    return true;
  });
  const removedRadioHist = prevRadioHistLen - radioAlertHistory.length;

  if (recoveredFromTerminal || removedPending > 0 || removedRadioHist > 0) {
    f1TelemetryState.radioQueueEpoch += 1;
    for (const survivingAlert of f1TelemetryState.pendingVoiceAlerts) {
      survivingAlert.queueEpoch = f1TelemetryState.radioQueueEpoch;
    }
    // DEF-08: Não ressuscitar mensagens antigas de radioAlertHistory como instrução atual após recuo
    f1TelemetryState.lastEnqueuedAlertText = '';
    f1TelemetryState.lastEnqueuedAlertAtMs = 0;
    f1TelemetryState.lastEnqueuedAlertCategory = null;
  }
  // P2-06: Qualquer Flashback invalida taticamente recomendações ofensivas anteriores sem precisar de esperar por novo poll
  f1TelemetryState.combatInvalidationEpoch += 1;

  lastReconciledEffectiveCombatAuthorized = null;
  lastReconciledDrsOffensiveAuthorized = null;
  lastReconciledErsOffensiveAuthorized = null;
  purgeObsoleteF1CombatAlerts('flashback_rewind', nowMs);

  // Reconcilia estado local de volta invalidada se a invalidação foi desfeita pelo recuo
  if (
    f1TelemetryState.currentLapInvalid === 1 &&
    !hasInvalidatedLapDedup(currentUid, f1TelemetryState.currentLap)
  ) {
    f1TelemetryState.currentLapInvalid = 0;
  }

  lastPenaTimePenaltyAtMs = 0;
  lastPenaDriveThroughAtMs = 0;
  lastPenaStopGoAtMs = 0;
  lastPenaWarningAtMs = 0;

  // Cancela qualquer inspeção de colisão pendente e invalida snapshots/histerese de danos anteriores ao Flashback
  f1TelemetryState.pendingCollisionInspection = null;
  f1TelemetryState.lastDamageSnapshot = null;
  f1TelemetryState.lastWarnedDamageByComponent = {};
  f1TelemetryState.lastWarnedDamageAtMsByComponent = {};
  f1TelemetryState.lastWarnedFrontWingDamage = 0;
  f1TelemetryState.lastWarnedRearWingDamage = 0;
  f1TelemetryState.lastValidGapAheadAtMs = 0;
  f1TelemetryState.lastValidGapBehindAtMs = 0;
  f1TelemetryState.lastValidGapLeaderAtMs = 0;
  handleOpponentWatchesOnFlashback(currentUid, normalizedTargetFrame, nowMs);
  return true;
}

/**
 * Verifica se uma categoria específica de pacote UDP foi efetivamente recebida na sessão atual
 * e se o respetivo timestamp permanece atual (dentro de `maxAgeMs`).
 */
export function isF1PacketCategoryFresh(
  category: F1PacketCategory,
  nowMs = Date.now(),
  maxAgeMs = F1_CATEGORY_DEFAULT_MAX_AGE_MS,
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  switch (category) {
    case 'motion':
      return (
        state.hasMotionPacket &&
        state.lastMotionPacketAtMs > 0 &&
        nowMs - state.lastMotionPacketAtMs <= maxAgeMs
      );
    case 'session':
      return (
        state.hasSessionPacket &&
        state.lastSessionPacketAtMs > 0 &&
        nowMs - state.lastSessionPacketAtMs <= maxAgeMs
      );
    case 'lap':
      return (
        !state.lapDataInvalidatedByFlashback &&
        state.hasLapPacket &&
        state.lastLapPacketAtMs > 0 &&
        nowMs - state.lastLapPacketAtMs <= maxAgeMs
      );
    case 'participants':
      return (
        state.hasParticipantsPacket &&
        state.lastParticipantsPacketAtMs > 0 &&
        nowMs - state.lastParticipantsPacketAtMs <= maxAgeMs
      );
    case 'carTelemetry':
      return (
        state.hasCarTelemetryPacket &&
        state.lastCarTelemetryPacketAtMs > 0 &&
        nowMs - state.lastCarTelemetryPacketAtMs <= maxAgeMs
      );
    case 'carStatus':
      return (
        !state.carStatusInvalidatedByFlashback &&
        state.hasCarStatusPacket &&
        state.lastCarStatusPacketAtMs > 0 &&
        nowMs - state.lastCarStatusPacketAtMs <= maxAgeMs
      );
    case 'carDamage':
      return (
        !state.carDamageInvalidatedByFlashback &&
        state.hasCarDamagePacket &&
        state.lastCarDamagePacketAtMs > 0 &&
        nowMs - state.lastCarDamagePacketAtMs <= maxAgeMs
      );
    default:
      return false;
  }
}

/**
 * HF-2026-A (AUD-2026-02): Verifica a validade e frescura de um campo específico do Packet 7 (CarStatus).
 * Distingue rigorosamente ausência/invalidez de valores legítimos iguais a zero e impede que dados
 * antigos ou valores iniciais predefinidos sejam tratados como medições confirmadas e atuais.
 */
export function isF1CarStatusFieldFresh(
  field: F1CarStatusFieldKey,
  nowMs = Date.now(),
  maxAgeMs = F1_CATEGORY_DEFAULT_MAX_AGE_MS,
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  if (
    state.carStatusInvalidatedByFlashback ||
    !state.hasCarStatusPacket ||
    state.lastCarStatusPacketAtMs <= 0 ||
    nowMs - state.lastCarStatusPacketAtMs > maxAgeMs
  ) {
    return false;
  }
  const entry = state.carStatusFieldValidity?.[field];
  if (!entry || !entry.valid || entry.lastValidAtMs <= 0) {
    return false;
  }
  return nowMs - entry.lastValidAtMs <= maxAgeMs;
}

/**
 * Indica se pelo menos um campo de dados do Packet 7 (combustível, DRS, composto/idade ou ERS)
 * possui medição validada e fresca nesta janela temporal.
 */
export function isF1CarStatusAnyDataFieldFresh(
  nowMs = Date.now(),
  maxAgeMs = F1_CATEGORY_DEFAULT_MAX_AGE_MS,
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  return (
    isF1CarStatusFieldFresh('fuelMix', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('fuelInTank', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('fuelRemainingLaps', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('drsAllowed', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('visualTyreCompound', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('tyresAgeLaps', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('ersBatteryPct', nowMs, maxAgeMs, state) ||
    isF1CarStatusFieldFresh('ersDeployMode', nowMs, maxAgeMs, state)
  );
}

/**
 * Converte par oficial (minutesPart, msPart) do Packet 2 (LapData) para milissegundos inteiros.
 * Rejeita msPart fora do intervalo oficial [0, 59999] e elimina qualquer teto artificial de 45s.
 */
export function decodeF1LapDeltaMs(
  msPart: number,
  minutesPart: number
): number | null {
  if (
    !Number.isInteger(msPart) ||
    !Number.isInteger(minutesPart) ||
    msPart < 0 ||
    msPart >= 60000 ||
    minutesPart < 0 ||
    minutesPart > 255
  ) {
    return null;
  }
  return minutesPart * 60000 + msPart;
}

/**
 * Mapeia o código oficial m_visualTyreCompound (Packet 7) para código e rótulo PT-PT.
 */
export function mapF1VisualTyreCompound(visComp: number): {
  compound: string;
  labelPt: string;
} | null {
  if (visComp === 16 || visComp === 19 || visComp === 20) {
    return { compound: 'SOFT', labelPt: 'Macio' };
  }
  if (visComp === 17 || visComp === 21) {
    return { compound: 'MEDIUM', labelPt: 'Médio' };
  }
  if (visComp === 18 || visComp === 22) {
    return { compound: 'HARD', labelPt: 'Duro' };
  }
  if (visComp === 7) {
    return { compound: 'INTER', labelPt: 'Intermédio' };
  }
  if (visComp === 8 || visComp === 15) {
    return { compound: 'WET', labelPt: 'Chuva' };
  }
  return null;
}

/**
 * Descodifica e higieniza o nome UTF-8 (char[32] terminado em 0x00) do Packet 4 (Participants):
 * - Termina estritamente no primeiro byte 0x00;
 * - Preserva caracteres portugueses e latinos multibyte (ex.: ANTONÉLLI, JOÃO, SÉRGIO);
 * - Remove caracteres de controlo, bidi/zero-width e metacaracteres de comandos/scripts;
 * - Limita estritamente a 16 caracteres Unicode completos.
 */
export function decodeAndSanitizeF1ParticipantName(rawBuf: Buffer): string {
  const zeroIdx = rawBuf.indexOf(0);
  const slice = zeroIdx >= 0 ? rawBuf.subarray(0, zeroIdx) : rawBuf;
  const decoded = slice.toString('utf8').normalize('NFC');
  // Remove controlos ASCII/C1 e caracteres invisíveis/bidi
  const withoutControls = decoded
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    // Mantém apenas letras Unicode (incluindo acentos PT/latinos), dígitos, espaços, hífen, ponto e underscore
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!withoutControls) return '';
  return Array.from(withoutControls).slice(0, 16).join('').trim();
}

/**
 * Gera de forma determinística uma sigla de 3 caracteres ASCII maiúsculos [A-Z0-9]{3}
 * para identificação compacta de pilotos no Pit Wall.
 */
export function deriveF1ParticipantAbbreviation(
  sanitizedName: string,
  raceNumber: number,
  carIdx: number
): string {
  const asciiUpper = sanitizedName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  const tokens = asciiUpper
    .split(/[\s._-]+/)
    .map((t) => t.replace(/[^A-Z0-9]/g, ''))
    .filter((t) => t.length > 0);

  let letters = '';
  if (tokens.length >= 2) {
    const surname = [...tokens].reverse().find((t) => t.length >= 2) || tokens[tokens.length - 1];
    letters = surname;
    if (letters.length < 3) {
      letters = tokens.join('');
    }
  } else if (tokens.length === 1) {
    letters = tokens[0];
  }

  if (letters.length >= 3) {
    return letters.slice(0, 3);
  }
  const numFallback =
    Number.isInteger(raceNumber) && raceNumber > 0 && raceNumber <= 99
      ? String(raceNumber).padStart(2, '0')
      : String(Math.max(0, carIdx)).padStart(2, '0');
  return (letters + 'C' + numFallback).slice(0, 3);
}

function safeFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeTyresFourOrNull(val: F1TyresFour | null): F1TyresFour | null {
  if (!val) return null;
  if (
    !Number.isFinite(val.rl) ||
    !Number.isFinite(val.rr) ||
    !Number.isFinite(val.fl) ||
    !Number.isFinite(val.fr)
  ) {
    return null;
  }
  return { rl: val.rl, rr: val.rr, fl: val.fl, fr: val.fr };
}

function buildDomainFreshness(
  received: boolean,
  lastReceivedAtMs: number,
  packetId: number,
  nowMs: number,
  state: F1LiveTelemetryState
): F1DomainFreshness {
  const hasTs = received && lastReceivedAtMs > 0;
  const ageMs = hasTs ? Math.max(0, nowMs - lastReceivedAtMs) : null;
  const fresh =
    hasTs &&
    ageMs !== null &&
    ageMs <= F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
    !(packetId === 2 && state.lapDataInvalidatedByFlashback) &&
    !(packetId === 7 && state.carStatusInvalidatedByFlashback) &&
    !(packetId === 10 && state.carDamageInvalidatedByFlashback);
  const rawFrame = state.lastOverallFrameByPacketId[packetId];
  return {
    received,
    fresh,
    lastReceivedAtMs: hasTs ? lastReceivedAtMs : null,
    ageMs,
    overallFrameIdentifier:
      received && typeof rawFrame === 'number' && Number.isFinite(rawFrame)
        ? rawFrame
        : null,
  };
}

/**
 * Constrói a lista serializável opponents[] associando Motion, LapData, Participants e CarStatus
 * estritamente pelo mesmo carIdx e pela mesma sessionUID, sem combinar frames incompatíveis
 * silenciosamente nem transformar valores ausentes em zero.
 */
export function buildF1OpponentsSnapshot(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1OpponentTelemetryRecord[] {
  const sessionUID = state.sessionUID;
  if (!sessionUID) return [];

  const motionFresh = isF1PacketCategoryFresh(
    'motion',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const lapFresh = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  // Participants (Packet 4) é enviado a ~0.2 Hz (a cada 5 segundos), pelo que a janela válida na mesma sessão é de 30s
  const participantsFresh = isF1PacketCategoryFresh(
    'participants',
    nowMs,
    30000,
    state
  );
  const statusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const carIndices = new Set<number>();
  if (participantsFresh) {
    for (const k of Object.keys(state.carParticipantsByIndex)) {
      const rec = state.carParticipantsByIndex[Number(k)];
      if (rec && rec.sessionUID === sessionUID) carIndices.add(rec.carIdx);
    }
  }
  if (lapFresh) {
    for (const k of Object.keys(state.carLapDataByIndex)) {
      const rec = state.carLapDataByIndex[Number(k)];
      if (rec && rec.sessionUID === sessionUID) carIndices.add(rec.carIdx);
    }
  }
  if (motionFresh) {
    for (const k of Object.keys(state.carMotionByIndex)) {
      const rec = state.carMotionByIndex[Number(k)];
      if (rec && rec.sessionUID === sessionUID) carIndices.add(rec.carIdx);
    }
  }

  const opponents: F1OpponentTelemetryRecord[] = [];
  for (const carIdx of carIndices) {
    const rawMotion = motionFresh ? state.carMotionByIndex[carIdx] : undefined;
    const motion =
      rawMotion && rawMotion.sessionUID === sessionUID ? rawMotion : null;

    const rawLap = lapFresh ? state.carLapDataByIndex[carIdx] : undefined;
    const lap = rawLap && rawLap.sessionUID === sessionUID ? rawLap : null;

    const rawPart = state.carParticipantsByIndex[carIdx];
    const part =
      rawPart &&
      rawPart.sessionUID === sessionUID &&
      (participantsFresh || motion !== null || lap !== null)
        ? rawPart
        : null;

    const rawStatus = statusFresh
      ? state.carStatusBriefByIndex[carIdx]
      : undefined;
    const carStatus =
      rawStatus && rawStatus.sessionUID === sessionUID ? rawStatus : null;

    // Pula slots totalmente inativos sem posição, sem nome e com coordenadas exatamente (0,0,0) sem LapData ativo
    const hasMeaningfulLap = Boolean(
      lap && (lap.carPosition >= 1 || (lap.resultStatus !== null && lap.resultStatus >= 2))
    );
    const hasMeaningfulPart = Boolean(
      part && (part.name.length > 0 || part.raceNumber > 0 || part.driverId > 0)
    );
    const hasMeaningfulMotion = Boolean(
      motion &&
        (motion.worldPositionX !== 0 ||
          motion.worldPositionY !== 0 ||
          motion.worldPositionZ !== 0 ||
          carIdx === state.playerCarIndex)
    );
    if (!hasMeaningfulLap && !hasMeaningfulPart && !hasMeaningfulMotion) {
      continue;
    }

    const frameDelta =
      motion && lap
        ? Math.abs(motion.overallFrameIdentifier - lap.overallFrameIdentifier)
        : null;
    const timeDeltaSec =
      motion && lap
        ? Math.abs(motion.sessionTime - lap.sessionTime)
        : null;
    const motionLapCorrelated = Boolean(
      motion &&
        lap &&
        motion.sessionUID === lap.sessionUID &&
        frameDelta !== null &&
        frameDelta <= 2 &&
        timeDeltaSec !== null &&
        timeDeltaSec <= 0.1
    );

    opponents.push({
      carIdx,
      isPlayer: carIdx === state.playerCarIndex,
      name: part ? part.name : null,
      abbreviation: part ? part.abbreviation : null,
      raceNumber: part ? part.raceNumber : null,
      teamId: part ? part.teamId : null,
      liveryColours: part
        ? part.liveryColours.map((c) => ({ r: c.r, g: c.g, b: c.b }))
        : null,
      carPosition: lap && lap.carPosition >= 1 ? lap.carPosition : null,
      currentLapNum: lap ? lap.currentLapNum : null,
      lapDistance: lap ? safeFiniteNumberOrNull(lap.lapDistance) : null,
      totalDistance: lap ? safeFiniteNumberOrNull(lap.totalDistance) : null,
      pitStatus: lap ? lap.pitStatus : null,
      numPitStops: lap ? lap.numPitStops : null,
      sector: lap ? lap.sector : null,
      currentLapInvalid: lap ? lap.currentLapInvalid : null,
      driverStatus: lap ? lap.driverStatus : null,
      resultStatus: lap ? lap.resultStatus : null,
      worldPositionX: motion
        ? safeFiniteNumberOrNull(motion.worldPositionX)
        : null,
      worldPositionY: motion
        ? safeFiniteNumberOrNull(motion.worldPositionY)
        : null,
      worldPositionZ: motion
        ? safeFiniteNumberOrNull(motion.worldPositionZ)
        : null,
      worldVelocityX: motion
        ? safeFiniteNumberOrNull(motion.worldVelocityX)
        : null,
      worldVelocityY: motion
        ? safeFiniteNumberOrNull(motion.worldVelocityY)
        : null,
      worldVelocityZ: motion
        ? safeFiniteNumberOrNull(motion.worldVelocityZ)
        : null,
      yaw: motion ? safeFiniteNumberOrNull(motion.yaw) : null,
      deltaToCarAheadSec: lap
        ? safeFiniteNumberOrNull(lap.deltaToCarAheadSec)
        : null,
      deltaToRaceLeaderSec: lap
        ? safeFiniteNumberOrNull(lap.deltaToRaceLeaderSec)
        : null,
      tyreCompound:
        carStatus && carStatus.visualTyreCompound
          ? carStatus.visualTyreCompound
          : null,
      tyreLabelPt:
        carStatus && carStatus.visualTyreLabelPt
          ? carStatus.visualTyreLabelPt
          : null,
      tyresAgeLaps: carStatus ? carStatus.tyresAgeLaps : null,
      penaltiesAvailable: Boolean(
        lap &&
          lap.penaltiesAvailable &&
          lap.carPosition >= 1 &&
          lap.resultStatus !== 0 &&
          lap.resultStatus !== 1
      ),
      penaltiesComplete: Boolean(
        lap &&
          lap.carPosition >= 1 &&
          lap.resultStatus !== 0 &&
          lap.resultStatus !== 1 &&
          (lap.penaltiesComplete ??
            (lap.penaltiesAvailable &&
              lap.penaltiesSec !== null &&
              lap.totalWarnings !== null &&
              lap.cornerWarnings !== null &&
              lap.unservedDriveThroughPens !== null &&
              lap.unservedStopGoPens !== null))
      ),
      penaltiesSec:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.penaltiesSec
          : null,
      totalWarnings:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.totalWarnings
          : null,
      cornerWarnings:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.cornerWarnings
          : null,
      unservedDriveThroughPens:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.unservedDriveThroughPens
          : null,
      unservedStopGoPens:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.unservedStopGoPens
          : null,
      pitStopShouldServePen:
        lap &&
        lap.penaltiesAvailable &&
        lap.carPosition >= 1 &&
        lap.resultStatus !== 0 &&
        lap.resultStatus !== 1
          ? lap.pitStopShouldServePen
          : null,
      sessionUID,
      motionAvailable: Boolean(motion),
      lapAvailable: Boolean(lap),
      participantAvailable: Boolean(part),
      motionLapCorrelated,
      motionLapFrameDelta: frameDelta,
      motionFrameIdentifier: motion ? motion.overallFrameIdentifier : null,
      lapFrameIdentifier: lap ? lap.overallFrameIdentifier : null,
      motionSessionTime: motion
        ? safeFiniteNumberOrNull(motion.sessionTime)
        : null,
      lapSessionTime: lap ? safeFiniteNumberOrNull(lap.sessionTime) : null,
    });
  }

  opponents.sort((a, b) => {
    const posA = a.carPosition !== null ? a.carPosition : 999;
    const posB = b.carPosition !== null ? b.carPosition : 999;
    if (posA !== posB) return posA - posB;
    return a.carIdx - b.carIdx;
  });

  return opponents;
}

/**
 * Constrói o snapshot completo JSON-serializável para GET /api/jarvis/telemetry,
 * preservando retrocompatibilidade integral com os campos antigos e expondo
 * os novos domínios com distinção rigorosa entre null (ausente/desatualizado) e 0 real.
 */
export function buildF1TelemetryApiSnapshot(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
) {
  const sessionFresh = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const lapFresh = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const motionFresh = isF1PacketCategoryFresh(
    'motion',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const telemetryFresh = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const statusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const fuelMixFresh = isF1CarStatusFieldFresh(
    'fuelMix',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const fuelInTankFresh = isF1CarStatusFieldFresh(
    'fuelInTank',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const fuelRemainingLapsFresh = isF1CarStatusFieldFresh(
    'fuelRemainingLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const drsAllowedFresh = isF1CarStatusFieldFresh(
    'drsAllowed',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const visualTyreFresh = isF1CarStatusFieldFresh(
    'visualTyreCompound',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const tyresAgeFresh = isF1CarStatusFieldFresh(
    'tyresAgeLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const ersBatteryFresh = isF1CarStatusFieldFresh(
    'ersBatteryPct',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const ersDeployFresh = isF1CarStatusFieldFresh(
    'ersDeployMode',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const damageFresh = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const gapAheadFresh =
    lapFresh &&
    state.lastValidGapAheadAtMs > 0 &&
    nowMs - state.lastValidGapAheadAtMs <= F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
    state.gapToCarAheadExactSec !== null;
  const gapBehindFresh =
    lapFresh &&
    state.lastValidGapBehindAtMs > 0 &&
    nowMs - state.lastValidGapBehindAtMs <= F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
    state.gapToCarBehindExactSec !== null;
  const gapLeaderFresh =
    lapFresh &&
    state.lastValidGapLeaderAtMs > 0 &&
    nowMs - state.lastValidGapLeaderAtMs <= F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
    state.gapToRaceLeaderExactSec !== null;

  const brakesTempC = telemetryFresh
    ? safeTyresFourOrNull(state.brakesTempC)
    : null;
  const tyresPressurePsi = telemetryFresh
    ? safeTyresFourOrNull(state.tyresPressurePsi)
    : null;
  const playerMotion =
    motionFresh &&
    state.playerMotion &&
    state.playerMotion.sessionUID === state.sessionUID
      ? {
          ...state.playerMotion,
        }
      : null;

  const anyCoreReceived = Boolean(
    state.hasLapPacket ||
      state.hasCarTelemetryPacket ||
      state.hasCarStatusPacket ||
      state.hasSessionPacket
  );
  const anyCoreFresh = Boolean(
    lapFresh || telemetryFresh || statusFresh || sessionFresh
  );
  const anyReceivedCoreStale = Boolean(
    (state.hasLapPacket && !lapFresh) ||
      (state.hasCarTelemetryPacket && !telemetryFresh) ||
      (state.hasCarStatusPacket && !statusFresh) ||
      (state.hasSessionPacket && !sessionFresh) ||
      (state.hasMotionPacket && !motionFresh)
  );
  const telemetryPartiallyStale = Boolean(
    anyCoreReceived && anyCoreFresh && anyReceivedCoreStale
  );
  const dataStale = Boolean(anyCoreReceived && !anyCoreFresh);

  const damageFullFresh = Boolean(
    damageFresh && state.carDamageFullLayoutAvailable
  );
  const isLiveStream =
    state.lastPacketAtMs > 0 && nowMs - state.lastPacketAtMs < 12000;
  const finalClassValidAfterFlashback = Boolean(
    !state.lapDataInvalidatedByFlashback ||
      (state.lastFlashbackOverallFrame !== null &&
        typeof state.lastOverallFrameByPacketId[8] === 'number' &&
        compareUint32FrameOrder(
          state.lastOverallFrameByPacketId[8],
          state.lastFlashbackOverallFrame
        ) === 'newer')
  );
  const terminalClassificationValid = Boolean(
    isLiveStream &&
      state.hasFinalClassificationPacket &&
      finalClassValidAfterFlashback &&
      (state.sessionLifecycleState === 'PLAYER_FINISHED' ||
        state.sessionLifecycleState === 'SESSION_ENDED') &&
      state.finalClassification !== null &&
      state.finalClassification.sessionUID === state.sessionUID &&
      state.finalClassification.position > 0 &&
      state.position > 0
  );
  const positionAvailable = Boolean(lapFresh || terminalClassificationValid);
  const resolvedPosition = lapFresh
    ? state.position
    : terminalClassificationValid && state.finalClassification
    ? state.finalClassification.position
    : 0;

  return {
    // Campos existentes preservados sem remoção nem duplicação (HF02 / HF02-REV02: coerência estrita com frescura por categoria)
    active: true,
    sessionState: state.sessionLifecycleState,
    position: positionAvailable ? resolvedPosition : 0,
    currentLap: lapFresh ? state.currentLap : 0,
    speedKmh: telemetryFresh ? state.speedKmh : 0,
    gear: telemetryFresh ? state.gear : 0,
    engineRpm: telemetryFresh ? state.engineRpm : 0,
    drsActive: telemetryFresh ? state.drsActive : false,
    lapDataAvailable: lapFresh,
    carTelemetryAvailable: telemetryFresh,
    speedAvailable: telemetryFresh,
    gearAvailable: telemetryFresh,
    rpmAvailable: telemetryFresh,
    sessionDataAvailable: sessionFresh,
    carStatusAvailable: statusFresh,
    motionDataAvailable: motionFresh,
    telemetryPartiallyStale,
    dataStale,
    drsAllowed: drsAllowedFresh ? state.drsAllowed : false,
    drsAllowedAvailable: drsAllowedFresh,
    gapToCarAheadSec: gapAheadFresh
      ? safeFiniteNumberOrNull(state.gapToCarAheadExactSec)
      : null,
    visualTyreCompound: visualTyreFresh ? state.visualTyreCompound : '',
    visualTyreLabelPt: visualTyreFresh ? state.visualTyreLabelPt : '',
    tyresAgeLaps: tyresAgeFresh ? state.tyresAgeLaps : null,
    tyresWear: damageFresh ? safeTyresFourOrNull(state.tyresWear) : null,
    maxTyreWear: damageFresh ? safeFiniteNumberOrNull(state.maxTyreWear) : null,
    mostWornTyreLabelPt:
      damageFresh && state.mostWornTyreLabelPt ? state.mostWornTyreLabelPt : '',
    tyresDamage: damageFullFresh ? safeTyresFourOrNull(state.tyresDamage) : null,
    brakesDamage: damageFullFresh ? safeTyresFourOrNull(state.brakesDamage) : null,
    tyreBlisters: damageFullFresh ? safeTyresFourOrNull(state.tyreBlisters) : null,
    tyresSurfaceTempC: telemetryFresh
      ? safeTyresFourOrNull(state.tyresSurfaceTempC)
      : null,
    tyresInnerTempC: telemetryFresh
      ? safeTyresFourOrNull(state.tyresInnerTempC)
      : null,
    fuelInTankKg: fuelInTankFresh
      ? safeFiniteNumberOrNull(state.fuelInTankKg)
      : null,
    fuelRemainingLaps: fuelRemainingLapsFresh
      ? safeFiniteNumberOrNull(state.fuelRemainingLaps)
      : null,
    fuelMix: fuelMixFresh ? state.fuelMix : null,
    ersBatteryPct: ersBatteryFresh ? state.ersBatteryPct : null,
    ersDeployMode: ersDeployFresh ? state.ersDeployMode : null,
    frontLeftWingDamage: damageFresh ? state.frontLeftWingDamage : null,
    frontRightWingDamage: damageFresh ? state.frontRightWingDamage : null,
    rearWingDamage: damageFresh ? state.rearWingDamage : null,
    floorDamage: damageFresh ? state.floorDamage : null,
    diffuserDamage: damageFullFresh ? state.diffuserDamage : null,
    sidepodDamage: damageFullFresh ? state.sidepodDamage : null,
    drsFault: damageFullFresh ? state.drsFault : null,
    ersFault: damageFullFresh ? state.ersFault : null,
    gearBoxDamage: damageFullFresh ? state.gearBoxDamage : null,
    engineDamage: damageFullFresh ? state.engineDamage : null,
    engineBlown: damageFullFresh ? state.engineBlown : null,
    engineSeized: damageFullFresh ? state.engineSeized : null,
    penaltiesSec: lapFresh ? state.penaltiesSec : 0,
    cornerWarnings: lapFresh ? state.cornerWarnings : 0,
    totalWarnings: lapFresh ? state.totalWarnings : 0,
    currentLapInvalid: lapFresh ? state.currentLapInvalid : 0,
    unservedDriveThroughPens: lapFresh ? state.unservedDriveThroughPens : 0,
    unservedStopGoPens: lapFresh ? state.unservedStopGoPens : 0,
    pitStopShouldServePen: lapFresh ? state.pitStopShouldServePen : 0,
    lapDataInvalidatedByFlashback: state.lapDataInvalidatedByFlashback,
    playerPenalties: {
      available: lapFresh && state.playerPenaltiesAvailable,
      complete: lapFresh && state.playerPenaltiesComplete,
      penaltiesSec:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerPenaltiesSec
          : null,
      totalWarnings:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerTotalWarnings
          : null,
      cornerWarnings:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerCornerWarnings
          : null,
      unservedDriveThroughPens:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerUnservedDriveThroughPens
          : null,
      unservedStopGoPens:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerUnservedStopGoPens
          : null,
      pitStopShouldServePen:
        lapFresh && state.playerPenaltiesAvailable
          ? state.playerPitStopShouldServePen
          : null,
    },
    lastPenaltyRecord: state.lastPenaltyRecord,
    alertsEnabled: state.alertsEnabled,

    // Novos campos F1.4-A1 (distinção rigorosa entre null/ausente e zero real)
    packetFormat: state.packetFormat,
    sessionUID: state.sessionUID,
    playerCarIndex: state.playerCarIndex >= 0 ? state.playerCarIndex : null,
    trackId: sessionFresh ? state.trackId : null,
    trackLength: sessionFresh ? state.trackLength : null,
    sessionType: sessionFresh ? state.sessionType : null,
    totalLaps: sessionFresh && state.totalLaps > 0 ? state.totalLaps : null,
    pitStatus: lapFresh ? state.pitStatus : null,
    weatherStatus: sessionFresh ? state.weatherStatus : null,
    safetyCarStatus: sessionFresh ? state.safetyCarStatus : null,
    raceControlState: evaluateF1RaceControlState(state, nowMs),
    raceControlIntelligence: evaluateF1RaceControlIntelligenceForState(state, nowMs),
    ...(() => {
      const effAuth = evaluateF1EffectiveCombatAuthorization(state, nowMs);
      return {
        combatStrategyAuthorized: effAuth.effectiveCombatAuthorized,
        raceControlCombatAuthorized: effAuth.raceControlAuthorized,
        mechanicalCombatAuthorized: effAuth.mechanicalAuthorized,
        drsOffensiveAuthorized: effAuth.drsOffensiveAuthorized,
        ersOffensiveAuthorized: effAuth.ersOffensiveAuthorized,
        // P2-06 / HF02: Metadados aditivos de geração do servidor, invalidação seletiva e identidade estrutural
        radioInvalidation: {
          serverGenerationId: F1_SERVER_GENERATION_ID,
          timelineEpoch: state.radioQueueEpoch,
          combatEpoch: state.combatInvalidationEpoch,
          drsEpoch: state.drsInvalidationEpoch,
          ersEpoch: state.ersInvalidationEpoch,
          cancelledWatchIds: getCancelledOpponentWatchIds(state.sessionUID, nowMs),
          cancelledAlertIds: getCancelledOpponentWatchAlertIds(
            state.sessionUID,
            nowMs
          ),
          opponentWatchCancelEpoch: getCancelledOpponentWatchOverflowEpoch(
            state.sessionUID,
            nowMs
          ),
          // Compatibilidade aditiva legada (vazio — cancelamento autoritativo é estritamente estrutural)
          cancelledWatchAlertTexts: [],
          dispatchedAlertMeta:
            lastPoppedVoiceAlertMeta &&
            lastPoppedVoiceAlertMeta.poppedAtMs === nowMs
              ? {
                  alertId: lastPoppedVoiceAlertMeta.alertId,
                  ...(lastPoppedVoiceAlertMeta.watchId
                    ? { watchId: lastPoppedVoiceAlertMeta.watchId }
                    : {}),
                  ...(lastPoppedVoiceAlertMeta.conditionId
                    ? { conditionId: lastPoppedVoiceAlertMeta.conditionId }
                    : {}),
                  ...(lastPoppedVoiceAlertMeta.eventId
                    ? { eventId: lastPoppedVoiceAlertMeta.eventId }
                    : {}),
                  createdAtMs: lastPoppedVoiceAlertMeta.createdAtMs,
                  sessionUID: lastPoppedVoiceAlertMeta.sessionUID,
                  queueEpoch: lastPoppedVoiceAlertMeta.queueEpoch,
                  ...(lastPoppedVoiceAlertMeta.category
                    ? { category: lastPoppedVoiceAlertMeta.category }
                    : {}),
                  serverGenerationId: lastPoppedVoiceAlertMeta.serverGenerationId,
                  ...(typeof lastPoppedVoiceAlertMeta.opponentWatchCancelEpoch ===
                  'number'
                    ? {
                        opponentWatchCancelEpoch:
                          lastPoppedVoiceAlertMeta.opponentWatchCancelEpoch,
                      }
                    : {}),
                }
              : null,
        },
      };
    })(),
    vehicleFiaFlag: statusFresh ? state.vehicleFiaFlags : null,
    localYellowFlagActive: isF1PlayerInLocalYellowZone(state, nowMs),
    redFlagActive: isF1EffectiveRedFlagActive(state, nowMs),
    safetyCarDeltaSec: lapFresh
      ? safeFiniteNumberOrNull(state.safetyCarDeltaSec)
      : null,
    mechanicalUrgencyLevel: evaluateF1MechanicalUrgency(state, nowMs),
    gapToCarBehindSec: gapBehindFresh
      ? safeFiniteNumberOrNull(state.gapToCarBehindExactSec)
      : null,
    gapToRaceLeaderSec: gapLeaderFresh
      ? safeFiniteNumberOrNull(state.gapToRaceLeaderExactSec)
      : null,
    brakesTempC,
    engineTempC: telemetryFresh ? safeFiniteNumberOrNull(state.engineTempC) : null,
    trackTempC: sessionFresh ? safeFiniteNumberOrNull(state.trackTempC) : null,
    airTempC: sessionFresh ? safeFiniteNumberOrNull(state.airTempC) : null,
    tyresPressurePsi,
    throttle: telemetryFresh ? safeFiniteNumberOrNull(state.throttle) : null,
    brake: telemetryFresh ? safeFiniteNumberOrNull(state.brake) : null,
    steer: telemetryFresh ? safeFiniteNumberOrNull(state.steer) : null,

    fuel: {
      available: fuelInTankFresh || fuelRemainingLapsFresh || fuelMixFresh,
      inTankKg: fuelInTankFresh ? safeFiniteNumberOrNull(state.fuelInTankKg) : null,
      remainingLaps: fuelRemainingLapsFresh
        ? safeFiniteNumberOrNull(state.fuelRemainingLaps)
        : null,
      mix: fuelMixFresh ? state.fuelMix : null,
    },
    ers: {
      available: ersBatteryFresh || ersDeployFresh,
      batteryPct: ersBatteryFresh ? state.ersBatteryPct : null,
      deployMode: ersDeployFresh ? state.ersDeployMode : null,
    },
    temperatures: {
      available: telemetryFresh || sessionFresh,
      tyresAvailable: telemetryFresh,
      brakesC: brakesTempC,
      tyresSurfaceC: telemetryFresh
        ? safeTyresFourOrNull(state.tyresSurfaceTempC)
        : null,
      tyresInnerC: telemetryFresh
        ? safeTyresFourOrNull(state.tyresInnerTempC)
        : null,
      engineC: telemetryFresh ? safeFiniteNumberOrNull(state.engineTempC) : null,
      trackC: sessionFresh ? safeFiniteNumberOrNull(state.trackTempC) : null,
      airC: sessionFresh ? safeFiniteNumberOrNull(state.airTempC) : null,
    },
    tyres: {
      available: visualTyreFresh || tyresAgeFresh || telemetryFresh,
      visualCompound:
        visualTyreFresh && state.visualTyreCompound ? state.visualTyreCompound : null,
      visualLabelPt:
        visualTyreFresh && state.visualTyreLabelPt ? state.visualTyreLabelPt : null,
      ageLaps: tyresAgeFresh ? state.tyresAgeLaps : null,
      pressurePsi: tyresPressurePsi,
    },
    wear: {
      available: damageFresh,
      tyres: damageFresh ? safeTyresFourOrNull(state.tyresWear) : null,
      blisters: damageFullFresh ? safeTyresFourOrNull(state.tyreBlisters) : null,
      maxTyreWear: damageFresh ? safeFiniteNumberOrNull(state.maxTyreWear) : null,
      mostWornTyreLabelPt:
        damageFresh && state.mostWornTyreLabelPt
          ? state.mostWornTyreLabelPt
          : null,
    },
    puWear: {
      available: damageFullFresh,
      mguh: damageFullFresh ? state.engineMGUHWear : null,
      es: damageFullFresh ? state.engineESWear : null,
      ce: damageFullFresh ? state.engineCEWear : null,
      ice: damageFullFresh ? state.engineICEWear : null,
      mguk: damageFullFresh ? state.engineMGUKWear : null,
      tc: damageFullFresh ? state.engineTCWear : null,
    },
    damage: {
      available: damageFresh,
      tyres: damageFullFresh ? safeTyresFourOrNull(state.tyresDamage) : null,
      brakes: damageFullFresh ? safeTyresFourOrNull(state.brakesDamage) : null,
      frontLeftWing: damageFresh ? state.frontLeftWingDamage : null,
      frontRightWing: damageFresh ? state.frontRightWingDamage : null,
      rearWing: damageFresh ? state.rearWingDamage : null,
      floor: damageFresh ? state.floorDamage : null,
      diffuser: damageFullFresh ? state.diffuserDamage : null,
      sidepod: damageFullFresh ? state.sidepodDamage : null,
      gearBox: damageFullFresh ? state.gearBoxDamage : null,
      engine: damageFullFresh ? state.engineDamage : null,
    },
    faults: {
      available: damageFullFresh,
      drsFault: damageFullFresh ? state.drsFault : null,
      ersFault: damageFullFresh ? state.ersFault : null,
      engineBlown: damageFullFresh ? state.engineBlown : null,
      engineSeized: damageFullFresh ? state.engineSeized : null,
    },
    playerMotion,
    opponents: buildF1OpponentsSnapshot(nowMs, state),
    freshness: {
      nowMs,
      sessionUID: state.sessionUID,
      motion: buildDomainFreshness(
        state.hasMotionPacket,
        state.lastMotionPacketAtMs,
        0,
        nowMs,
        state
      ),
      session: buildDomainFreshness(
        state.hasSessionPacket,
        state.lastSessionPacketAtMs,
        1,
        nowMs,
        state
      ),
      lap: buildDomainFreshness(
        state.hasLapPacket,
        state.lastLapPacketAtMs,
        2,
        nowMs,
        state
      ),
      participants: {
        received: state.hasParticipantsPacket,
        fresh: isF1PacketCategoryFresh('participants', nowMs, 30000, state),
        lastReceivedAtMs:
          state.hasParticipantsPacket && state.lastParticipantsPacketAtMs > 0
            ? state.lastParticipantsPacketAtMs
            : null,
        ageMs:
          state.hasParticipantsPacket && state.lastParticipantsPacketAtMs > 0
            ? Math.max(0, nowMs - state.lastParticipantsPacketAtMs)
            : null,
        overallFrameIdentifier:
          state.hasParticipantsPacket &&
          typeof state.lastOverallFrameByPacketId[4] === 'number'
            ? state.lastOverallFrameByPacketId[4]
            : null,
      },
      carTelemetry: buildDomainFreshness(
        state.hasCarTelemetryPacket,
        state.lastCarTelemetryPacketAtMs,
        6,
        nowMs,
        state
      ),
      carStatus: buildDomainFreshness(
        state.hasCarStatusPacket,
        state.lastCarStatusPacketAtMs,
        7,
        nowMs,
        state
      ),
      carDamage: buildDomainFreshness(
        state.hasCarDamagePacket,
        state.lastCarDamagePacketAtMs,
        10,
        nowMs,
        state
      ),
    },
    snapshotGeneration: state.snapshotGeneration,
    telemetryDiagnostics: f1TelemetryDiagnosticsEnabled
      ? getF1TelemetryDiagnosticsSnapshot(nowMs, state)
      : null,
  };
}

/**
 * Extrai e valida o cabeçalho oficial de 29 bytes dos pacotes UDP F1.
 * Não converte `sessionUID` (uint64) para Number; preserva `bigint` e string decimal exata.
 */
export function parseAndValidateF1PacketHeader(msg: Buffer): {
  ok: boolean;
  reason: F1PacketRejectReason;
  header: F1PacketHeaderInfo | null;
  formatSpec: F1UdpFormatSpec | null;
} {
  if (!Buffer.isBuffer(msg) || msg.length < 29) {
    return {
      ok: false,
      reason: 'packet_too_short',
      header: null,
      formatSpec: null,
    };
  }

  const packetFormat = msg.readUInt16LE(0);
  const formatSpec = getSupportedF1FormatSpec(packetFormat);
  if (!formatSpec) {
    return {
      ok: false,
      reason: 'unsupported_format',
      header: null,
      formatSpec: null,
    };
  }

  const gameYear = msg.readUInt8(2);
  const gameMajorVersion = msg.readUInt8(3);
  const gameMinorVersion = msg.readUInt8(4);
  const packetVersion = msg.readUInt8(5);
  const packetId = msg.readUInt8(6);
  const sessionUidBigInt = msg.readBigUInt64LE(7);
  const sessionUID = sessionUidBigInt.toString(10);
  const sessionTime = msg.readFloatLE(15);
  const frameIdentifier = msg.readUInt32LE(19);
  const overallFrameIdentifier = msg.readUInt32LE(23);
  const playerCarIndex = msg.readUInt8(27);
  const secondaryPlayerCarIndex = msg.readUInt8(28);

  if (
    packetId > 15 ||
    !Number.isFinite(sessionTime) ||
    sessionTime < 0 ||
    playerCarIndex >= formatSpec.maxCars
  ) {
    return {
      ok: false,
      reason: 'invalid_header',
      header: null,
      formatSpec,
    };
  }

  return {
    ok: true,
    reason: 'none',
    header: {
      packetFormat,
      gameYear,
      gameMajorVersion,
      gameMinorVersion,
      packetVersion,
      packetId,
      sessionUidBigInt,
      sessionUID,
      sessionTime,
      frameIdentifier,
      overallFrameIdentifier,
      playerCarIndex,
      secondaryPlayerCarIndex,
    },
    formatSpec,
  };
}

/**
 * Compara identificadores uint32 com suporte a rollover em aritmética modular de 32 bits (RFC 1982).
 * - 'duplicate': incoming === previous
 * - 'newer': 1 <= ((incoming - previous) >>> 0) < 0x80000000
 * - 'out_of_order': ((incoming - previous) >>> 0) >= 0x80000000
 */
export function compareUint32FrameOrder(
  incomingFrame: number,
  previousFrame: number
): 'newer' | 'duplicate' | 'out_of_order' {
  const inc = incomingFrame >>> 0;
  const prev = previousFrame >>> 0;
  if (inc === prev) {
    return 'duplicate';
  }
  const diff = (inc - prev) >>> 0;
  if (diff > 0 && diff < 0x80000000) {
    return 'newer';
  }
  return 'out_of_order';
}

export function pickRadioVariant(
  category: string,
  variants: readonly string[]
): string {
  if (!variants.length) return '';
  if (variants.length === 1) {
    f1TelemetryState.lastRadioVariantByCategory[category] = 0;
    f1TelemetryState.lastSpokenVariantTextByCategory[category] = variants[0];
    return variants[0];
  }
  const prevIdx =
    typeof f1TelemetryState.lastRadioVariantByCategory[category] === 'number'
      ? f1TelemetryState.lastRadioVariantByCategory[category]
      : -1;
  let nextIdx = (prevIdx + 1) % variants.length;
  const prevText = f1TelemetryState.lastSpokenVariantTextByCategory[category];
  if (prevText && variants[nextIdx] === prevText) {
    nextIdx = (nextIdx + 1) % variants.length;
  }
  f1TelemetryState.lastRadioVariantByCategory[category] = nextIdx;
  f1TelemetryState.lastSpokenVariantTextByCategory[category] =
    variants[nextIdx];
  return variants[nextIdx];
}

function findMarshalZoneForTrackFraction(
  zones: readonly F1MarshalZoneRecord[],
  fraction: number
): F1MarshalZoneRecord | null {
  if (!zones.length || !Number.isFinite(fraction)) return null;
  const normFrac = ((fraction % 1.0) + 1.0) % 1.0;
  let chosen: F1MarshalZoneRecord | null = null;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (z.zoneStart <= normFrac) {
      chosen = z;
    } else {
      break;
    }
  }
  // Se normFrac < zones[0].zoneStart, pertence à última zona do circuito que atravessa a linha de meta (wrap-around)
  return chosen ?? zones[zones.length - 1];
}

/**
 * Determina se o jogador se encontra numa zona de bandeira amarela local ou em aproximação imediata (~120m),
 * combinando `vehicleFiaFlags === 3` (Packet 7) e `marshalZones` + `lapDistance` / `trackLength` (Packet 1 + Packet 2),
 * incluindo zonas que atravessam a linha de meta (wrap-around).
 */
function isF1PlayerMarshalZoneYellow(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): boolean {
  const hasFreshSession = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
    state
  );
  const hasFreshLap = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_RACE_CONTROL_LAP_MAX_AGE_MS,
    state
  );
  if (
    !hasFreshSession ||
    !hasFreshLap ||
    state.marshalZones.length === 0 ||
    state.trackLength === null ||
    state.trackLength <= 200 ||
    state.playerCarIndex < 0
  ) {
    return false;
  }

  const playerLap = state.carLapDataByIndex[state.playerCarIndex];
  const lapDist = playerLap?.lapDistance;
  if (
    lapDist === null ||
    lapDist === undefined ||
    !Number.isFinite(lapDist)
  ) {
    return false;
  }

  const trackLen = state.trackLength;
  const playerFrac =
    (((lapDist % trackLen) + trackLen) % trackLen) / trackLen;
  const lookaheadFrac =
    (playerFrac + Math.min(0.03, 120 / trackLen)) % 1.0;

  const currentZone = findMarshalZoneForTrackFraction(
    state.marshalZones,
    playerFrac
  );
  const aheadZone = findMarshalZoneForTrackFraction(
    state.marshalZones,
    lookaheadFrac
  );

  return (
    currentZone?.zoneFlag === 3 || aheadZone?.zoneFlag === 3
  );
}

export function isF1PlayerInLocalYellowZone(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): boolean {
  const hasFreshStatus = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
    state
  );
  const fiaFlagSessionCoherent =
    !state.vehicleFiaFlagsSessionUID ||
    state.vehicleFiaFlagsSessionUID === state.sessionUID;
  if (hasFreshStatus && fiaFlagSessionCoherent && state.vehicleFiaFlags === 3) {
    return true;
  }

  return isF1PlayerMarshalZoneYellow(state, nowMs);
}

/**
 * Avalia o estado central de direção de corrida e neutralização (F1.4-C1.4.1):
 * Separa rigorosamente estado global (RED_FLAG, FULL_SAFETY_CAR, VIRTUAL_SAFETY_CAR, FORMATION_LAP),
 * transição de relançamento (SAFETY_CAR_RETURNING, RESTART_PENDING), estado local (YELLOW_LOCAL)
 * e política específica de frescura por pacote (DEF-09).
 */
function isF1VehicleRedFlagActive(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): boolean {
  const statusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
    state
  );
  const fiaFlagSessionCoherent =
    !state.vehicleFiaFlagsSessionUID ||
    state.vehicleFiaFlagsSessionUID === state.sessionUID;
  return Boolean(
    statusFresh && fiaFlagSessionCoherent && state.vehicleFiaFlags === 4
  );
}

function isF1EffectiveRedFlagActive(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): boolean {
  return Boolean(state.redFlagActive || isF1VehicleRedFlagActive(state, nowMs));
}

export function evaluateF1RaceControlState(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1RaceControlState {
  if (isF1SessionInTerminalState(state)) {
    return 'SESSION_TERMINAL';
  }
  if (state.sessionLifecycleState === 'INACTIVE') {
    return 'SESSION_INACTIVE';
  }

  // Bandeira vermelha ativa tem precedência global absoluta (DEF-01 / DEF-02)
  if (state.redFlagActive) {
    return 'RED_FLAG';
  }

  // Se um Flashback invalidou o estado da corrida ou existe contradição entre Packet 1 e SCAR,
  // permanece UNKNOWN até confirmação oficial pós-Flashback via Packet 1 coerente (DEF-04)
  if (state.raceStateInvalidatedByFlashback || state.scarContradictionActive) {
    return 'UNKNOWN';
  }

  const sessionFresh = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
    state
  );
  const lapFresh = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_RACE_CONTROL_LAP_MAX_AGE_MS,
    state
  );
  const statusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
    state
  );

  // P1-01 (F1.6-B HF01): Bandeira vermelha válida e fresca no Packet 7 (vehicleFiaFlags === 4)
  // bloqueia combate imediatamente mesmo sem evento RDFL ou incremento de numRedFlags.
  // Se Packet 7 expirar, não permanece RED_FLAG indefinidamente: cai em UNKNOWN (fail-closed).
  if (isF1VehicleRedFlagActive(state, nowMs)) {
    return 'RED_FLAG';
  }

  if (!sessionFresh) {
    return 'UNKNOWN';
  }

  // Precedência global: estados de neutralização oficiais do Packet 1 prevalecem sobre bandeiras locais
  if (state.safetyCarStatus === F1SafetyCarStatus.FORMATION_LAP) {
    return 'FORMATION_LAP';
  }

  const scarPendingSuperseded =
    isF1ScarPendingSupersededByReconciliation(state);

  if (state.safetyCarStatus === F1SafetyCarStatus.FULL_SAFETY_CAR) {
    if (state.scarEventType === 1 && !scarPendingSuperseded) {
      return 'SAFETY_CAR_RETURNING';
    }
    return 'FULL_SAFETY_CAR';
  }

  if (state.safetyCarStatus === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR) {
    if (state.scarEventType === 1 && !scarPendingSuperseded) {
      return 'SAFETY_CAR_RETURNING';
    }
    return 'VIRTUAL_SAFETY_CAR';
  }

  // Quando safetyCarStatus === 0 mas SCAR indicou Returning (1) ou Returned (2) ou transição 1/2 -> 0 sem confirmação verde genuína
  if (state.scarEventType === 1 && !scarPendingSuperseded) {
    return 'SAFETY_CAR_RETURNING';
  }
  if (
    state.restartPending ||
    (state.scarEventType === 2 && !scarPendingSuperseded)
  ) {
    return 'RESTART_PENDING';
  }

  // Para autorizar GREEN, exige frescura específica de Packet 1 (Session), Packet 2 (LapData) e Packet 7 (CarStatus/vehicleFiaFlags válido >= 0) (DEF-09 / HF-2026-RC)
  if (
    !lapFresh ||
    !statusFresh ||
    state.vehicleFiaFlags === null ||
    state.vehicleFiaFlags < 0
  ) {
    return 'UNKNOWN';
  }

  // P1-01: Se houve vehicleFiaFlags === 4 recente e apenas um indicador contraditório verde chegou
  // sem reconciliação oficial/coerente, permanece em RESTART_PENDING (fail-closed, zero ataque).
  if (state.vehicleRedFlagObserved && state.vehicleRedFlagContradictionPending) {
    return 'RESTART_PENDING';
  }

  if (isF1PlayerInLocalYellowZone(state, nowMs)) {
    return 'YELLOW_LOCAL';
  }

  // INT-05: Bandeira amarela generalizada confirmada em todos os setores ou >= 75% das zonas válidas
  if (state.marshalZones.length >= 3) {
    const sectorCheck = analyzeF1MarshalZoneSectors({
      sessionFresh,
      lapFresh,
      carStatusFresh: statusFresh,
      marshalZones: state.marshalZones,
      trackLength: state.trackLength,
      playerLapDistance:
        state.playerCarIndex >= 0
          ? state.carLapDataByIndex[state.playerCarIndex]?.lapDistance ?? null
          : null,
      playerSectorZeroBased:
        state.playerCarIndex >= 0
          ? state.carLapDataByIndex[state.playerCarIndex]?.sector ?? null
          : null,
      vehicleFiaFlags: state.vehicleFiaFlags,
      vehicleFiaFlagSessionCoherent:
        !state.vehicleFiaFlagsSessionUID ||
        state.vehicleFiaFlagsSessionUID === state.sessionUID,
      playerInLocalYellowZone: false,
    });
    if (sectorCheck.widespreadYellow) {
      return 'YELLOW_LOCAL';
    }
  }

  return 'GREEN';
}

export type F1RaceControlUnknownReason =
  | 'flashback_invalidation'
  | 'scar_contradiction'
  | 'session_packet_stale'
  | 'lap_packet_stale'
  | 'car_status_packet_stale'
  | 'vehicle_fia_flag_invalid'
  | null;

export interface F1RaceControlDiagnosticsSnapshot {
  previousState: F1RaceControlState | null;
  currentState: F1RaceControlState;
  reason: string | null;
  confirmationOrigin: F1RaceControlConfirmationOrigin | null;
  combatStrategyAuthorized: boolean;
  combatBlockReason: string | null;
  packetAgesMs: {
    session: number | null;
    lap: number | null;
    carStatus: number | null;
    event: number | null;
  };
  frames: {
    sessionOverallFrame: number | null;
    lapOverallFrame: number | null;
    carStatusOverallFrame: number | null;
    eventOverallFrame: number | null;
    lastActiveScOverallFrame: number | null;
    restartAnchorOverallFrame: number | null;
    restartConfirmedOverallFrame: number | null;
  };
  scar: {
    safetyCarStatus: number;
    scarSafetyCarType: number | null;
    scarEventType: number | null;
    scarLastOverallFrame: number | null;
    scarLastFrameIdentifier: number | null;
    scarResumeSupersededByNewNeutralization: boolean;
    postScarResumeLagScType: number | null;
    restartPending: boolean;
    restartPendingOrigin: F1RestartPendingOrigin | null;
    restartConfirmedByReconciliation: boolean;
    sessionGreenCount: number;
    marshalGreenCount: number;
    vehicleGreenCount: number;
    drsEnabledOverallFrame: number | null;
    observedPitDuringPending: boolean;
  };
  contradictions: {
    scarContradictionActive: boolean;
    vehicleRedFlagObserved: boolean;
    vehicleRedFlagContradictionPending: boolean;
    raceStateInvalidatedByFlashback: boolean;
  };
  recentTransitions: F1RaceControlTransitionRecord[];
  rejectedEvents: F1RaceControlRejectedEventRecord[];
}

export interface F1TelemetryDiagnosticsSnapshot {
  enabled: boolean;
  sessionUID: string;
  snapshotGeneration: number;
  raceControlState: F1RaceControlState;
  raceControlUnknownReason: F1RaceControlUnknownReason;
  validParticipantsCount: number;
  validMotionCarsCount: number;
  opponentsMotionImmutable: boolean;
  motionImmutableConsecutiveFrames: number;
  lastPacketAgeMsByType: Record<string, number | null>;
  droppedByReason: Readonly<Record<string, number>>;
  droppedByPacketId: Readonly<Record<string, number>>;
  skippedCorruptMotionSlots: number;
  raceControlDiagnostics: F1RaceControlDiagnosticsSnapshot;
}

let f1TelemetryDiagnosticsEnabled = true;
let f1MotionImmutableConsecutiveFrames = 0;
let f1LastOpponentsMotionFingerprint = '';
let f1SkippedCorruptMotionSlots = 0;
const f1PacketDropByReason: Record<string, number> = {
  duplicate_frame: 0,
  out_of_order_frame: 0,
  layout_unverified: 0,
  payload_truncated: 0,
  unsupported_format: 0,
  packet_too_short: 0,
  invalid_player_index: 0,
};
const f1PacketDropByPacketId: Record<string, number> = {
  '0': 0,
  '1': 0,
  '2': 0,
  '3': 0,
  '4': 0,
  '6': 0,
  '7': 0,
  '8': 0,
  '10': 0,
  other: 0,
};

export function setF1TelemetryDiagnosticsEnabled(enabled: boolean): void {
  f1TelemetryDiagnosticsEnabled = Boolean(enabled);
}

export function isF1TelemetryDiagnosticsEnabled(): boolean {
  return f1TelemetryDiagnosticsEnabled;
}

function resetF1TelemetryDiagnosticsForSession(): void {
  f1MotionImmutableConsecutiveFrames = 0;
  f1LastOpponentsMotionFingerprint = '';
  f1SkippedCorruptMotionSlots = 0;
  raceControlTransitionHistory.length = 0;
  raceControlRejectedEventsHistory.length = 0;
  lastTrackedRaceControlState = 'SESSION_INACTIVE';
  lastRaceControlTransitionReason = null;
  for (const k of Object.keys(f1PacketDropByReason)) {
    f1PacketDropByReason[k] = 0;
  }
  for (const k of Object.keys(f1PacketDropByPacketId)) {
    f1PacketDropByPacketId[k] = 0;
  }
}

function recordF1PacketDrop(
  packetId: number | null,
  reason: F1PacketRejectReason
): void {
  if (!f1TelemetryDiagnosticsEnabled || !reason) return;
  if (Object.prototype.hasOwnProperty.call(f1PacketDropByReason, reason)) {
    f1PacketDropByReason[reason] += 1;
  }
  const pidKey =
    typeof packetId === 'number' &&
    Object.prototype.hasOwnProperty.call(f1PacketDropByPacketId, String(packetId))
      ? String(packetId)
      : 'other';
  f1PacketDropByPacketId[pidKey] += 1;
}

export function explainF1RaceControlUnknownReason(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1RaceControlUnknownReason {
  const rcState = evaluateF1RaceControlState(state, nowMs);
  if (rcState !== 'UNKNOWN') return null;
  if (state.raceStateInvalidatedByFlashback) return 'flashback_invalidation';
  if (state.scarContradictionActive) return 'scar_contradiction';
  if (
    !isF1PacketCategoryFresh(
      'session',
      nowMs,
      F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
      state
    )
  ) {
    return 'session_packet_stale';
  }
  if (
    !isF1PacketCategoryFresh(
      'lap',
      nowMs,
      F1_RACE_CONTROL_LAP_MAX_AGE_MS,
      state
    )
  ) {
    return 'lap_packet_stale';
  }
  if (
    !isF1PacketCategoryFresh(
      'carStatus',
      nowMs,
      F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
      state
    )
  ) {
    return 'car_status_packet_stale';
  }
  if (state.vehicleFiaFlags === null || state.vehicleFiaFlags < 0) {
    return 'vehicle_fia_flag_invalid';
  }
  return null;
}

export function getF1TelemetryDiagnosticsSnapshot(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1TelemetryDiagnosticsSnapshot {
  const trackedPids = [0, 1, 2, 3, 4, 6, 7, 8, 10];
  const lastPacketAgeMsByType: Record<string, number | null> = {};
  for (const pid of trackedPids) {
    const ts = state.packetReceivedAtMs[pid];
    lastPacketAgeMsByType[String(pid)] =
      typeof ts === 'number' && ts > 0 ? Math.max(0, nowMs - ts) : null;
  }

  let validParticipantsCount = 0;
  for (const k of Object.keys(state.carParticipantsByIndex)) {
    const p = state.carParticipantsByIndex[Number(k)];
    if (
      p &&
      p.sessionUID === state.sessionUID &&
      (p.name.length > 0 || p.raceNumber > 0)
    ) {
      validParticipantsCount += 1;
    }
  }

  let validMotionCarsCount = 0;
  const motionFresh = isF1PacketCategoryFresh(
    'motion',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  if (motionFresh) {
    for (const k of Object.keys(state.carMotionByIndex)) {
      const m = state.carMotionByIndex[Number(k)];
      if (
        m &&
        m.sessionUID === state.sessionUID &&
        (m.worldPositionX !== 0 ||
          m.worldPositionY !== 0 ||
          m.worldPositionZ !== 0 ||
          m.carIdx === state.playerCarIndex)
      ) {
        validMotionCarsCount += 1;
      }
    }
  }

  const effAuth = evaluateF1EffectiveCombatAuthorization(state, nowMs);
  const raceControlState = effAuth.raceControlState;
  const unknownReason =
    raceControlState === 'UNKNOWN'
      ? explainF1RaceControlUnknownReason(state, nowMs)
      : null;
  const lastTransition =
    raceControlTransitionHistory.length > 0
      ? raceControlTransitionHistory[raceControlTransitionHistory.length - 1]
      : null;

  return {
    enabled: f1TelemetryDiagnosticsEnabled,
    sessionUID: state.sessionUID,
    snapshotGeneration: state.snapshotGeneration,
    raceControlState,
    raceControlUnknownReason: unknownReason,
    validParticipantsCount,
    validMotionCarsCount,
    opponentsMotionImmutable:
      motionFresh && f1MotionImmutableConsecutiveFrames >= 5,
    motionImmutableConsecutiveFrames: f1MotionImmutableConsecutiveFrames,
    lastPacketAgeMsByType,
    droppedByReason: { ...f1PacketDropByReason },
    droppedByPacketId: { ...f1PacketDropByPacketId },
    skippedCorruptMotionSlots: f1SkippedCorruptMotionSlots,
    raceControlDiagnostics: {
      previousState: lastTransition?.previousState ?? null,
      currentState: raceControlState,
      reason:
        unknownReason ??
        lastRaceControlTransitionReason ??
        lastTransition?.reason ??
        null,
      confirmationOrigin: state.restartConfirmedOrigin,
      combatStrategyAuthorized: effAuth.effectiveCombatAuthorized,
      combatBlockReason:
        effAuth.blockSource === 'none' ? null : effAuth.blockSource,
      packetAgesMs: {
        session: lastPacketAgeMsByType['1'] ?? null,
        lap: lastPacketAgeMsByType['2'] ?? null,
        carStatus: lastPacketAgeMsByType['7'] ?? null,
        event: lastPacketAgeMsByType['3'] ?? null,
      },
      frames: {
        sessionOverallFrame:
          typeof state.lastOverallFrameByPacketId[1] === 'number'
            ? state.lastOverallFrameByPacketId[1]
            : null,
        lapOverallFrame:
          typeof state.lastOverallFrameByPacketId[2] === 'number'
            ? state.lastOverallFrameByPacketId[2]
            : null,
        carStatusOverallFrame:
          typeof state.lastOverallFrameByPacketId[7] === 'number'
            ? state.lastOverallFrameByPacketId[7]
            : null,
        eventOverallFrame:
          typeof state.lastOverallFrameByPacketId[3] === 'number'
            ? state.lastOverallFrameByPacketId[3]
            : null,
        lastActiveScOverallFrame: state.lastActiveScOverallFrame,
        restartAnchorOverallFrame: state.restartReconcileAnchorOverallFrame,
        restartConfirmedOverallFrame: state.restartConfirmedOverallFrame,
      },
      scar: {
        safetyCarStatus: state.safetyCarStatus,
        scarSafetyCarType: state.scarSafetyCarType,
        scarEventType: state.scarEventType,
        scarLastOverallFrame: state.scarLastOverallFrame,
        scarLastFrameIdentifier: state.scarLastFrameIdentifier,
        scarResumeSupersededByNewNeutralization:
          state.scarResumeSupersededByNewNeutralization,
        postScarResumeLagScType: state.postScarResumeLagScType,
        restartPending: state.restartPending,
        restartPendingOrigin: state.restartReconcilePendingOrigin,
        restartConfirmedByReconciliation:
          state.restartConfirmedByReconciliation,
        sessionGreenCount: state.restartReconcileSessionGreenCount,
        marshalGreenCount: state.restartReconcileMarshalGreenCount,
        vehicleGreenCount: state.restartReconcileVehicleGreenCount,
        drsEnabledOverallFrame: state.restartReconcileDrsEnabledOverallFrame,
        observedPitDuringPending: state.restartReconcileObservedPitDuringPending,
      },
      contradictions: {
        scarContradictionActive: state.scarContradictionActive,
        vehicleRedFlagObserved: state.vehicleRedFlagObserved,
        vehicleRedFlagContradictionPending:
          state.vehicleRedFlagContradictionPending,
        raceStateInvalidatedByFlashback: state.raceStateInvalidatedByFlashback,
      },
      recentTransitions: f1TelemetryDiagnosticsEnabled
        ? raceControlTransitionHistory.map((item) => ({ ...item }))
        : [],
      rejectedEvents: f1TelemetryDiagnosticsEnabled
        ? raceControlRejectedEventsHistory.map((item) => ({ ...item }))
        : [],
    },
  };
}

/**
 * INT-05: Avalia a camada completa de inteligência de Race Control reutilizando
 * integralmente `evaluateF1RaceControlState` e `evaluateF1EffectiveCombatAuthorization`.
 */
export function evaluateF1RaceControlIntelligenceForState(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1RaceControlIntelligenceReport {
  const sessionSem = buildF1SessionSemantics(nowMs, state);
  const effAuth = evaluateF1EffectiveCombatAuthorization(state, nowMs);
  const sessionFresh = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
    state
  );
  const lapFresh = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_RACE_CONTROL_LAP_MAX_AGE_MS,
    state
  );
  const carStatusFresh = isF1PacketCategoryFresh(
    'carStatus',
    nowMs,
    F1_RACE_CONTROL_STATUS_MAX_AGE_MS,
    state
  );
  const carDamageFresh = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const playerLap =
    state.playerCarIndex >= 0
      ? state.carLapDataByIndex[state.playerCarIndex]
      : undefined;
  const remainingLaps =
    sessionSem.isFixedDistanceRace &&
    sessionFresh &&
    lapFresh &&
    state.totalLaps > 0 &&
    state.currentLap >= 1
      ? Math.max(0, state.totalLaps - state.currentLap)
      : null;
  const isLastLap = Boolean(
    sessionSem.isFixedDistanceRace &&
      sessionFresh &&
      lapFresh &&
      state.totalLaps >= 1 &&
      state.currentLap >= state.totalLaps
  );

  const effectiveScarEventType = isF1ScarPendingSupersededByReconciliation(
    state
  )
    ? null
    : state.scarEventType;

  return evaluateF1RaceControlIntelligence({
    canonicalState: effAuth.raceControlState,
    sessionLifecycleState: state.sessionLifecycleState,
    playerResultStatus: state.playerResultStatus,
    safetyCarStatus: state.safetyCarStatus,
    scarSafetyCarType: state.scarSafetyCarType,
    scarEventType: effectiveScarEventType,
    restartPending: state.restartPending,
    redFlagActive: isF1EffectiveRedFlagActive(state, nowMs),
    raceStateInvalidatedByFlashback: state.raceStateInvalidatedByFlashback,
    scarContradictionActive: state.scarContradictionActive,
    sessionFresh,
    lapFresh,
    carStatusFresh,
    carDamageFresh,
    vehicleFiaFlags: state.vehicleFiaFlags,
    vehicleFiaFlagSessionCoherent:
      !state.vehicleFiaFlagsSessionUID ||
      state.vehicleFiaFlagsSessionUID === state.sessionUID,
    marshalZones: state.marshalZones,
    trackLength: state.trackLength,
    playerLapDistance: playerLap?.lapDistance ?? null,
    playerSectorZeroBased: playerLap?.sector ?? null,
    playerInLocalYellowZone: isF1PlayerInLocalYellowZone(state, nowMs),
    lastConfirmedRestartAtMs: state.lastConfirmedRestartAtMs,
    nowMs,
    pitStatus: lapFresh ? state.pitStatus : null,
    pitStatusFresh: lapFresh,
    driverStatus:
      lapFresh && playerLap && playerLap.sessionUID === state.sessionUID
        ? playerLap.driverStatus
        : null,
    isFixedDistanceRace: sessionSem.isFixedDistanceRace,
    isLastLap,
    maxTyreWear:
      carDamageFresh && state.hasCarDamagePacket ? state.maxTyreWear : null,
    tyresAgeLaps: isF1CarStatusFieldFresh(
      'tyresAgeLaps',
      nowMs,
      F1_CATEGORY_DEFAULT_MAX_AGE_MS,
      state
    )
      ? state.tyresAgeLaps
      : null,
    tyreCompoundLabelPt:
      isF1CarStatusFieldFresh(
        'visualTyreCompound',
        nowMs,
        F1_CATEGORY_DEFAULT_MAX_AGE_MS,
        state
      ) && state.visualTyreLabelPt
        ? state.visualTyreLabelPt
        : null,
    maxTyreStructuralDamage:
      carDamageFresh && state.hasCarDamagePacket
        ? effAuth.mechanicalEvaluation.maxTyreStructuralDamage
        : null,
    remainingLaps,
    fuelRemainingLaps: isF1CarStatusFieldFresh(
      'fuelRemainingLaps',
      nowMs,
      F1_CATEGORY_DEFAULT_MAX_AGE_MS,
      state
    )
      ? state.fuelRemainingLaps
      : null,
    unservedDriveThroughPens:
      lapFresh && state.playerPenaltiesAvailable
        ? state.playerUnservedDriveThroughPens
        : null,
    unservedStopGoPens:
      lapFresh && state.playerPenaltiesAvailable
        ? state.playerUnservedStopGoPens
        : null,
    pitStopShouldServePen:
      lapFresh && state.playerPenaltiesAvailable
        ? state.playerPitStopShouldServePen
        : null,
    penaltiesSec:
      lapFresh && state.playerPenaltiesAvailable
        ? state.playerPenaltiesSec
        : null,
    repairableMechanicalIssuesPt:
      effAuth.mechanicalEvaluation.repairableIssuesPt,
    nonRepairableMechanicalIssuesPt:
      effAuth.mechanicalEvaluation.nonRepairableIssuesPt,
    criticalMechanicalRisk:
      effAuth.mechanicalEvaluation.status === 'CRITICAL',
    pitUrgent: effAuth.mechanicalEvaluation.pitUrgent,
    hasRepairableCriticalIssue:
      effAuth.mechanicalEvaluation.hasRepairableCriticalIssue,
    hasTerminalEngineFailure:
      effAuth.mechanicalEvaluation.hasTerminalFault ||
      (carDamageFresh &&
        state.hasCarDamagePacket &&
        (state.engineBlown === 1 || state.engineSeized === 1)),
    terminalEngineFailureLabelPt:
      carDamageFresh && state.hasCarDamagePacket
        ? state.engineBlown === 1
          ? 'motor partido'
          : state.engineSeized === 1
          ? 'motor gripado'
          : null
        : null,
    combatStrategyAuthorized: effAuth.effectiveCombatAuthorized,
    raceControlCombatAuthorized: effAuth.raceControlAuthorized,
    mechanicalCombatAuthorized: effAuth.mechanicalAuthorized,
    drsOffensiveAuthorized: effAuth.drsOffensiveAuthorized,
    ersOffensiveAuthorized: effAuth.ersOffensiveAuthorized,
  });
}

function recordF1StintAdvisorSampleFromState(
  state: F1LiveTelemetryState,
  nowMs: number
): void {
  if (!state.sessionUID || isF1SessionInTerminalState(state)) return;
  if (state.lapDataInvalidatedByFlashback || state.carDamageInvalidatedByFlashback) {
    return;
  }
  const playerLap =
    state.playerCarIndex >= 0
      ? state.carLapDataByIndex[state.playerCarIndex]
      : undefined;
  const lapProgressFrac =
    playerLap &&
    typeof state.trackLength === 'number' &&
    state.trackLength > 100 &&
    typeof playerLap.lapDistance === 'number'
      ? Math.max(0, Math.min(0.999, playerLap.lapDistance / state.trackLength))
      : null;

  const hasFreshDamage = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshVisualTyre = isF1CarStatusFieldFresh(
    'visualTyreCompound',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshTyresAge = isF1CarStatusFieldFresh(
    'tyresAgeLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshFuelInTank = isF1CarStatusFieldFresh(
    'fuelInTank',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshFuelMargin = isF1CarStatusFieldFresh(
    'fuelRemainingLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsBattery = isF1CarStatusFieldFresh(
    'ersBatteryPct',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsDeploy = isF1CarStatusFieldFresh(
    'ersDeployMode',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshTelemetry = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  recordStintAdvisorSample({
    sessionUID: state.sessionUID,
    nowMs,
    currentLap: state.currentLap,
    lapProgressFrac,
    pitStatus: state.pitStatus,
    numPitStops: state.numPitStops,
    weatherStatus: state.weatherStatus,
    safetyCarStatus: state.safetyCarStatus,
    compound: hasFreshVisualTyre ? state.visualTyreCompound : '',
    compoundLabelPt: hasFreshVisualTyre ? state.visualTyreLabelPt : '',
    tyresAgeLaps: hasFreshTyresAge ? state.tyresAgeLaps : null,
    tyresWear: hasFreshDamage && state.hasCarDamagePacket ? state.tyresWear : null,
    tyresDamage: hasFreshDamage && state.hasCarDamagePacket ? state.tyresDamage : null,
    tyreBlisters: hasFreshDamage && state.hasCarDamagePacket ? state.tyreBlisters : null,
    tyresSurfaceTempC:
      hasFreshTelemetry && state.hasCarTelemetryPacket ? state.tyresSurfaceTempC : null,
    tyresInnerTempC:
      hasFreshTelemetry && state.hasCarTelemetryPacket ? state.tyresInnerTempC : null,
    fuelInTankKg: hasFreshFuelInTank ? state.fuelInTankKg : null,
    fuelRemainingLaps: hasFreshFuelMargin ? state.fuelRemainingLaps : null,
    ersBatteryPct: hasFreshErsBattery ? state.ersBatteryPct : null,
    ersDeployMode: hasFreshErsDeploy ? state.ersDeployMode : null,
  });
}

export function evaluateF1StintAdvisorForState(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): FullStintAdvisoryReport {
  const session = buildF1SessionSemantics(nowMs, state);
  const effAuth = evaluateF1EffectiveCombatAuthorization(state, nowMs);
  const rcIntel = evaluateF1RaceControlIntelligenceForState(state, nowMs);
  const hasFreshLap = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshAnyStatusData = isF1CarStatusAnyDataFieldFresh(
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshVisualTyre = isF1CarStatusFieldFresh(
    'visualTyreCompound',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshTyresAge = isF1CarStatusFieldFresh(
    'tyresAgeLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshFuelInTank = isF1CarStatusFieldFresh(
    'fuelInTank',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshFuelMargin = isF1CarStatusFieldFresh(
    'fuelRemainingLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsBattery = isF1CarStatusFieldFresh(
    'ersBatteryPct',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsDeploy = isF1CarStatusFieldFresh(
    'ersDeployMode',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshDamage = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshTelemetry = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const hasFreshLapOperational = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_RACE_CONTROL_LAP_MAX_AGE_MS,
    state
  );
  const playerLapRec =
    state.playerCarIndex >= 0
      ? state.carLapDataByIndex[state.playerCarIndex]
      : undefined;

  const ctx: StintAdvisorEvalContext = {
    nowMs,
    sessionUID: state.sessionUID,
    hasFreshSession: session.hasFreshSession,
    hasFreshLap,
    hasFreshCarStatus: hasFreshAnyStatusData,
    hasFreshCarDamage: hasFreshDamage && state.hasCarDamagePacket,
    hasFreshCarTelemetry: hasFreshTelemetry && state.hasCarTelemetryPacket,
    lapDataInvalidatedByFlashback: state.lapDataInvalidatedByFlashback,
    carDamageInvalidatedByFlashback: state.carDamageInvalidatedByFlashback,
    currentLap: state.currentLap,
    totalLaps: state.totalLaps,
    remainingLaps: session.remainingLaps,
    isFixedDistanceRace: session.isFixedDistanceRace,
    isLastLap: session.isLastLap,
    pitStatus: hasFreshLapOperational ? state.pitStatus : null,
    pitStatusFresh: hasFreshLapOperational,
    driverStatus:
      hasFreshLapOperational &&
      playerLapRec &&
      playerLapRec.sessionUID === state.sessionUID
        ? playerLapRec.driverStatus
        : null,
    numPitStops: hasFreshLap ? state.numPitStops : null,
    weatherStatus: session.hasFreshSession ? state.weatherStatus : null,
    trackTempC: session.hasFreshSession ? state.trackTempC : null,
    compound: hasFreshVisualTyre ? state.visualTyreCompound : '',
    compoundLabelPt: hasFreshVisualTyre ? state.visualTyreLabelPt : '',
    tyresAgeLaps: hasFreshTyresAge ? state.tyresAgeLaps : null,
    tyresWear: hasFreshDamage && state.hasCarDamagePacket ? state.tyresWear : null,
    maxTyreWear: hasFreshDamage && state.hasCarDamagePacket ? state.maxTyreWear : null,
    mostWornTyreLabelPt: state.mostWornTyreLabelPt || 'pneu mais exigido',
    tyresDamage: hasFreshDamage && state.hasCarDamagePacket ? state.tyresDamage : null,
    tyreBlisters: hasFreshDamage && state.hasCarDamagePacket ? state.tyreBlisters : null,
    tyresSurfaceTempC:
      hasFreshTelemetry && state.hasCarTelemetryPacket ? state.tyresSurfaceTempC : null,
    tyresInnerTempC:
      hasFreshTelemetry && state.hasCarTelemetryPacket ? state.tyresInnerTempC : null,
    fuelInTankKg: hasFreshFuelInTank ? state.fuelInTankKg : null,
    fuelRemainingLaps: hasFreshFuelMargin ? state.fuelRemainingLaps : null,
    ersBatteryPct: hasFreshErsBattery ? state.ersBatteryPct : null,
    ersDeployMode: hasFreshErsDeploy ? state.ersDeployMode : null,
    position: hasFreshLap && state.position > 0 ? state.position : null,
    virtualPosition: null,
    gapToCarAheadSec:
      hasFreshLap && state.gapToCarAheadSec > 0 ? state.gapToCarAheadSec : null,
    gapToCarBehindSec:
      hasFreshLap && state.gapToCarBehindSec > 0 ? state.gapToCarBehindSec : null,
    unservedDriveThroughPens:
      hasFreshLapOperational && state.playerPenaltiesAvailable
        ? state.playerUnservedDriveThroughPens
        : null,
    unservedStopGoPens:
      hasFreshLapOperational && state.playerPenaltiesAvailable
        ? state.playerUnservedStopGoPens
        : null,
    pitStopShouldServePen:
      hasFreshLapOperational && state.playerPenaltiesAvailable
        ? state.playerPitStopShouldServePen
        : null,
    penaltiesSec:
      hasFreshLapOperational && state.playerPenaltiesAvailable
        ? state.playerPenaltiesSec
        : null,
    hasTerminalEngineFailure:
      effAuth.mechanicalEvaluation.hasTerminalFault ||
      (hasFreshDamage &&
        state.hasCarDamagePacket &&
        (state.engineBlown === 1 || state.engineSeized === 1)),
    terminalEngineFailureLabelPt:
      hasFreshDamage && state.hasCarDamagePacket
        ? state.engineBlown === 1
          ? 'motor partido'
          : state.engineSeized === 1
          ? 'motor gripado'
          : null
        : null,
    mechanical: effAuth.mechanicalEvaluation,
    raceControl: rcIntel,
  };

  return evaluateFullStintAdvisory(ctx);
}

export { getStintAdvisorSampleCounts };

/**
 * Ponto único de decisão estratégica de combate em pista (F1.4-C1.4.1):
 * Devolve `true` APENAS quando:
 * 1. `sessionLifecycleState === 'ACTIVE'` (e não em estado terminal);
 * 2. `Packet 1` (`Session`) está fresco dentro de `F1_RACE_CONTROL_SESSION_MAX_AGE_MS` (4500 ms);
 * 3. `Packet 2` (`LapData`) está fresco dentro de `F1_RACE_CONTROL_LAP_MAX_AGE_MS` (2500 ms);
 * 4. `Packet 7` (`CarStatus`) está fresco dentro de `F1_RACE_CONTROL_STATUS_MAX_AGE_MS` (2500 ms);
 * 5. `safetyCarStatus === 0`;
 * 6. não existe evento `'SCAR'` ativo sem relançamento oficial (`SAFETY_CAR_RETURNING` / `RESTART_PENDING`) nem contradição;
 * 7. não existe bandeira vermelha ativa (`'RDFL'` / `redFlagActive`);
 * 8. não existe invalidação pendente pós-Flashback;
 * 9. o jogador não tem bandeira amarela local (`vehicleFiaFlags !== 3` nem zona de comissários amarela);
 * 10. o jogador não está em volta de formação (`safetyCarStatus !== 3`).
 */
export function isF1CombatStrategyAuthorized(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): boolean {
  if (state.sessionLifecycleState !== 'ACTIVE') {
    return false;
  }
  return evaluateF1RaceControlState(state, nowMs) === 'GREEN';
}

/**
 * INT-04: Avalia deterministicamente o estado de segurança mecânica do carro a partir do estado
 * ao vivo de telemetria e da frescura real dos pacotes UDP.
 */
export function evaluateF1MechanicalSafetyForState(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1MechanicalSafetyEvaluation {
  const carDamageFresh = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const carTelemetryFresh = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  return evaluateMechanicalSafety(
    buildMechanicalSafetyInputFromTelemetryState(state, {
      carDamageFresh,
      carTelemetryFresh,
    })
  );
}

/**
 * INT-04: Combina as duas dimensões independentes de autorização ofensiva:
 * Race Control (precedência absoluta) + Segurança Mecânica (integridade do carro + DRS/ERS).
 */
export function evaluateF1EffectiveCombatAuthorization(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1EffectiveCombatAuthorization {
  const raceControlState = evaluateF1RaceControlState(state, nowMs);
  const raceControlAuthorized = isF1CombatStrategyAuthorized(state, nowMs);
  const mechEval = evaluateF1MechanicalSafetyForState(state, nowMs);
  return evaluateEffectiveCombatAuthorization(
    raceControlState,
    raceControlAuthorized,
    mechEval
  );
}

function isF1CombatAlertCategoryBlockedByAuth(
  category: F1VoiceAlertCategory | undefined,
  effectiveAuth: F1EffectiveCombatAuthorization
): boolean {
  if (!isF1CombatAlertCategory(category)) {
    return false;
  }
  if (!effectiveAuth.effectiveCombatAuthorized) {
    return true;
  }
  if (category === 'combat_drs' && !effectiveAuth.drsOffensiveAuthorized) {
    return true;
  }
  if (category === 'combat_ers' && !effectiveAuth.ersOffensiveAuthorized) {
    return true;
  }
  return false;
}

/**
 * Purga seletivamente da fila do servidor os alertas pendentes das categorias de combate
 * (`combat_attack`, `combat_defend`, `combat_ers`, `combat_drs` — ou um subconjunto específico
 * como `combat_drs` / `combat_ers` em caso de avaria isolada) quando o combate deixa de estar
 * autorizado por Race Control ou Segurança Mecânica, preservando integralmente `radioAlertHistory`
 * e alertas legítimos (danos, pneus, combustível, penalizações, advertências, invalidações e Race Control).
 */
export function purgeObsoleteF1CombatAlerts(
  _reason: string,
  _nowMs = Date.now(),
  categoriesToPurge?: F1VoiceAlertCategory[]
): number {
  const categoryMatcher = (cat: F1VoiceAlertCategory | null | undefined): boolean =>
    Array.isArray(categoriesToPurge) && categoriesToPurge.length > 0
      ? Boolean(cat && categoriesToPurge.includes(cat))
      : isF1CombatAlertCategory(cat ?? undefined);

  const beforeLen = f1TelemetryState.pendingVoiceAlerts.length;
  const purgedTexts = new Set<string>();
  f1TelemetryState.pendingVoiceAlerts =
    f1TelemetryState.pendingVoiceAlerts.filter((item) => {
      if (categoryMatcher(item.category)) {
        purgedTexts.add(item.text);
        if (item.alertId) {
          transitionRadioAlertServerState(
            item.alertId,
            'CANCELLED',
            _nowMs,
            _reason || 'combat_or_mechanical_blocked'
          );
        }
        return false;
      }
      return true;
    });
  const removedCount = beforeLen - f1TelemetryState.pendingVoiceAlerts.length;

  const currentUid = f1TelemetryState.sessionUID;
  const lastTextWasCombat =
    Boolean(f1TelemetryState.lastEnqueuedAlertText) &&
    (categoryMatcher(f1TelemetryState.lastEnqueuedAlertCategory) ||
      purgedTexts.has(f1TelemetryState.lastEnqueuedAlertText) ||
      radioAlertHistory.some(
        (entry) =>
          entry.sessionUID === currentUid &&
          entry.text === f1TelemetryState.lastEnqueuedAlertText &&
          categoryMatcher(entry.category)
      ));

  // DEF-08: Preserva integralmente o histórico cronológico em `radioAlertHistory`
  // e limpa a instrução atual da overlay WPF sem ressuscitar mensagens antigas.
  if (lastTextWasCombat) {
    f1TelemetryState.lastEnqueuedAlertText = '';
    f1TelemetryState.lastEnqueuedAlertAtMs = 0;
    f1TelemetryState.lastEnqueuedAlertCategory = null;
  }

  return removedCount;
}

let lastReconciledEffectiveCombatAuthorized: boolean | null = null;
let lastReconciledDrsOffensiveAuthorized: boolean | null = null;
let lastReconciledErsOffensiveAuthorized: boolean | null = null;

/**
 * Reconcilia de forma não recursiva alertas de combate obsoletos na fila e na instrução atual da overlay WPF
 * sempre que a autorização de combate (Race Control ou Segurança Mecânica / DRS / ERS) expira ou deixa de ser verdadeira.
 *
 * P2-06:
 * - Distingue estritamente invalidação tática (`combatInvalidationEpoch`, `drsInvalidationEpoch`, `ersInvalidationEpoch`)
 *   de invalidação de sessão/linha temporal (`radioQueueEpoch`), NÃO incrementando `radioQueueEpoch` em avarias isoladas
 *   de DRS/ERS para nunca eliminar alertas legítimos não ofensivos (penalizações, combustível, pneus, danos, `opponent_watch`).
 * - Cada epoch tática incrementa exatamente UMA vez na transição `true -> false`, cobrindo transições rápidas
 *   `CRITICAL -> NORMAL` entre polls (E15/E20) sem gerar invalidações repetidas durante avaria persistente (E17).
 */
export function reconcileF1CombatAlertExpiration(
  nowMs = Date.now()
): number {
  if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
    lastReconciledEffectiveCombatAuthorized = null;
    lastReconciledDrsOffensiveAuthorized = null;
    lastReconciledErsOffensiveAuthorized = null;
    return 0;
  }
  const effectiveAuth = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  const prevCombatAuth = lastReconciledEffectiveCombatAuthorized;
  const prevDrsAuth = lastReconciledDrsOffensiveAuthorized;
  const prevErsAuth = lastReconciledErsOffensiveAuthorized;
  lastReconciledEffectiveCombatAuthorized =
    effectiveAuth.effectiveCombatAuthorized;
  lastReconciledDrsOffensiveAuthorized = effectiveAuth.drsOffensiveAuthorized;
  lastReconciledErsOffensiveAuthorized = effectiveAuth.ersOffensiveAuthorized;

  const combatLostTransition =
    prevCombatAuth === true && !effectiveAuth.effectiveCombatAuthorized;
  const isolatedDrsFaultTransition =
    prevDrsAuth === true && !effectiveAuth.drsOffensiveAuthorized;
  const isolatedErsFaultTransition =
    prevErsAuth === true && !effectiveAuth.ersOffensiveAuthorized;

  if (combatLostTransition) {
    f1TelemetryState.combatInvalidationEpoch += 1;
  }
  if (isolatedDrsFaultTransition) {
    f1TelemetryState.drsInvalidationEpoch += 1;
  }
  if (isolatedErsFaultTransition) {
    f1TelemetryState.ersInvalidationEpoch += 1;
  }

  if (!effectiveAuth.effectiveCombatAuthorized) {
    const hasCombatPending = f1TelemetryState.pendingVoiceAlerts.some((item) =>
      isF1CombatAlertCategory(item.category)
    );
    const hasLastText = Boolean(f1TelemetryState.lastEnqueuedAlertText);
    if (!hasCombatPending && !hasLastText) {
      return 0;
    }
    const reason = !effectiveAuth.raceControlAuthorized
      ? 'combat_unauthorized_race_control'
      : 'combat_unauthorized_mechanical_safety';
    return purgeObsoleteF1CombatAlerts(reason, nowMs);
  }

  const restrictedSubCategories: F1VoiceAlertCategory[] = [];
  if (!effectiveAuth.drsOffensiveAuthorized) {
    restrictedSubCategories.push('combat_drs');
  }
  if (!effectiveAuth.ersOffensiveAuthorized) {
    restrictedSubCategories.push('combat_ers');
  }
  if (restrictedSubCategories.length === 0) {
    return 0;
  }

  const hasRestrictedPending = f1TelemetryState.pendingVoiceAlerts.some(
    (item) =>
      Boolean(item.category && restrictedSubCategories.includes(item.category))
  );
  const lastIsRestricted = Boolean(
    f1TelemetryState.lastEnqueuedAlertCategory &&
      restrictedSubCategories.includes(f1TelemetryState.lastEnqueuedAlertCategory)
  );

  let removedCount = 0;
  if (hasRestrictedPending || lastIsRestricted) {
    removedCount = purgeObsoleteF1CombatAlerts(
      'combat_subsystem_fault_reconcile',
      nowMs,
      restrictedSubCategories
    );
  }

  return removedCount;
}

/**
 * Avalia exclusivamente a urgência mecânica, estrutural, térmica, de desgaste de pneus e de combustível,
 * separada do estado de direção de corrida (Safety Car / VSC / Bandeiras), impedindo que um Safety Car
 * faça o engenheiro classificar pneus com 5% de desgaste como estado crítico (Secção 9).
 */
export function evaluateF1MechanicalUrgency(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1MechanicalUrgencyLevel {
  const hasDamage = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshFuelMargin = isF1CarStatusFieldFresh(
    'fuelRemainingLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasTelemetry = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const maxAeroAndPowertrainDamage = hasDamage
    ? Math.max(
        state.frontLeftWingDamage,
        state.frontRightWingDamage,
        state.rearWingDamage,
        state.floorDamage,
        state.diffuserDamage,
        state.sidepodDamage,
        state.gearBoxDamage,
        state.engineDamage
      )
    : 0;
  const maxTyreStructuralDamage = hasDamage
    ? Math.max(
        state.tyresDamage.rl,
        state.tyresDamage.rr,
        state.tyresDamage.fl,
        state.tyresDamage.fr
      )
    : 0;
  const maxBrakeStructuralDamage = hasDamage
    ? Math.max(
        state.brakesDamage.rl,
        state.brakesDamage.rr,
        state.brakesDamage.fl,
        state.brakesDamage.fr
      )
    : 0;

  if (
    (hasDamage &&
      (maxAeroAndPowertrainDamage >= 25 ||
        state.maxTyreWear >= 65 ||
        maxTyreStructuralDamage >= 50 ||
        maxBrakeStructuralDamage >= 50 ||
        state.engineBlown === 1 ||
        state.engineSeized === 1)) ||
    (hasFreshFuelMargin && state.currentLap >= 1 && state.fuelRemainingLaps < 0.4) ||
    (hasTelemetry && state.engineTempC >= 125)
  ) {
    return 'critical';
  }

  if (
    (hasDamage &&
      (maxAeroAndPowertrainDamage >= 10 ||
        state.maxTyreWear >= 45 ||
        maxTyreStructuralDamage >= 20 ||
        maxBrakeStructuralDamage >= 20 ||
        state.drsFault === 1 ||
        state.ersFault === 1)) ||
    (hasFreshFuelMargin && state.currentLap >= 1 && state.fuelRemainingLaps < 1.0) ||
    (hasTelemetry && state.engineTempC >= 115)
  ) {
    return 'warning';
  }

  return 'normal';
}

export function evaluateF1EngineerUrgency(
  state: F1LiveTelemetryState = f1TelemetryState,
  nowMs = Date.now()
): F1EngineerUrgencyLevel {
  const mechUrgency = evaluateF1MechanicalUrgency(state, nowMs);
  state.mechanicalUrgencyLevel = mechUrgency;

  const hasSession = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasLap = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const effectiveAuth = evaluateF1EffectiveCombatAuthorization(state, nowMs);

  if (
    mechUrgency === 'critical' ||
    effectiveAuth.mechanicalStatus === 'CRITICAL' ||
    isF1EffectiveRedFlagActive(state, nowMs) ||
    (hasSession &&
      (state.safetyCarStatus === F1SafetyCarStatus.FULL_SAFETY_CAR ||
        state.safetyCarStatus === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR))
  ) {
    return 'critical';
  }

  // Só classifica como 'defend' ou 'push' quando Race Control E Segurança Mecânica autorizam combate em pista
  if (effectiveAuth.effectiveCombatAuthorized) {
    if (
      hasLap &&
      state.gapToCarBehindSec > 0.05 &&
      state.gapToCarBehindSec <= 1.0
    ) {
      return 'defend';
    }
    if (
      hasLap &&
      state.position > 1 &&
      state.gapToCarAheadSec > 0.05 &&
      state.gapToCarAheadSec <= 1.5
    ) {
      return 'push';
    }
  }
  return 'calm';
}

export function getF1ResultStatusLabelPt(status: number): string {
  switch (status) {
    case F1PlayerResultStatus.FINISHED:
      return 'Terminada';
    case F1PlayerResultStatus.DID_NOT_FINISH:
      return 'Não terminou (DNF)';
    case F1PlayerResultStatus.DISQUALIFIED:
      return 'Desqualificado';
    case F1PlayerResultStatus.NOT_CLASSIFIED:
      return 'Não classificado';
    case F1PlayerResultStatus.RETIRED:
      return 'Abandono';
    case F1PlayerResultStatus.ACTIVE:
      return 'Em pista';
    case F1PlayerResultStatus.INACTIVE:
      return 'Inativo';
    default:
      return 'Indisponível';
  }
}

export function getF1ResultReasonLabelPt(reason: number): string {
  switch (reason) {
    case 0:
      return 'Inválido';
    case 1:
      return 'Abandono';
    case 2:
      return 'Limite de voltas excedido';
    case 3:
      return 'Limite de tempo';
    case 4:
      return 'Pontos insuficientes';
    case 5:
      return 'Não arrancou';
    case 6:
      return 'Desqualificado';
    case 7:
      return 'Acidente';
    case 8:
      return 'Falha mecânica';
    case 9:
      return 'Motor avariado';
    case 10:
      return 'Luzes vermelhas ignoradas';
    case 11:
      return 'Estacionamento inseguro';
    case 12:
      return 'Colisão grave';
    case 13:
      return 'Fora de pista';
    case 14:
      return 'Punição não cumprida';
    case 15:
      return 'Terminada normalmente';
    default:
      return 'Não especificado';
  }
}

export function formatF1LapTimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const totalMs = Math.round(ms);
  const minutes = Math.floor(totalMs / 60000);
  const remMs = totalMs % 60000;
  const seconds = Math.floor(remMs / 1000);
  const millis = remMs % 1000;
  if (minutes > 0) {
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
  }
  return `${seconds}.${String(millis).padStart(3, '0')}`;
}

export function isF1SessionInTerminalState(
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  return (
    state.sessionLifecycleState === 'PLAYER_FINISHED' ||
    state.sessionLifecycleState === 'SESSION_ENDED'
  );
}

/**
 * Limpa os alertas pendentes da fila de rádio F1 no servidor e incrementa `radioQueueEpoch`
 * para que o cliente reconcilie e descarte alertas táticos da época anterior.
 */
export function clearF1PendingVoiceAlerts(
  reason: 'session_end' | 'session_reset' | 'manual' = 'manual',
  preserveTerminal = false
): number {
  const prevItems = f1TelemetryState.pendingVoiceAlerts;
  const prevLen = prevItems.length;
  f1TelemetryState.radioQueueEpoch += 1;

  if (preserveTerminal) {
    const kept = prevItems.filter((item) => item.isTerminalSummary === true);
    for (const item of kept) {
      item.queueEpoch = f1TelemetryState.radioQueueEpoch;
    }
    f1TelemetryState.pendingVoiceAlerts = kept;
  } else {
    f1TelemetryState.pendingVoiceAlerts = [];
  }

  const evictReason =
    reason === 'session_end'
      ? 'terminal_session'
      : reason === 'session_reset'
      ? 'session_changed'
      : 'cancelled';
  const nowMs = Date.now();
  for (const item of prevItems) {
    if (!(preserveTerminal && item.isTerminalSummary === true)) {
      transitionRadioAlertServerState(
        item.alertId,
        'CANCELLED',
        nowMs,
        evictReason
      );
    }
    if (
      item.opponentWatchNotificationId &&
      !(preserveTerminal && item.isTerminalSummary === true)
    ) {
      notifyOpponentWatchAlertEvicted(
        item.opponentWatchNotificationId,
        evictReason,
        nowMs
      );
    }
  }

  const removedCount = Math.max(
    0,
    prevLen - f1TelemetryState.pendingVoiceAlerts.length
  );
  if (reason === 'session_end') {
    f1TelemetryState.radioQueueStats.purgedBySessionEnd += removedCount;
  } else if (reason === 'session_reset') {
    f1TelemetryState.radioQueueStats.purgedBySessionReset += removedCount;
    radioAlertHistory = [];
  }

  f1TelemetryState.lastEnqueuedAlertText = '';
  f1TelemetryState.lastEnqueuedAlertAtMs = 0;
  return removedCount;
}

/**
 * Fallback seguro por timeout:
 * Transita exclusivamente `PLAYER_FINISHED -> SESSION_ENDED` quando já existem sinais prévios
 * de fim de corrida para o jogador (`playerFinishedAtMs > 0`) e não há atividade de corrida ativa
 * durante pelo menos 15 segundos (`F1_TERMINAL_FALLBACK_TIMEOUT_MS`).
 * NUNCA encerra uma corrida ativa (`ACTIVE` ou `CHEQUERED`) por falha temporária de pacotes UDP!
 */
export function evaluateF1TerminalSessionFallback(nowMs = Date.now()): boolean {
  if (
    f1TelemetryState.sessionLifecycleState === 'PLAYER_FINISHED' &&
    f1TelemetryState.playerFinishedAtMs > 0 &&
    f1TelemetryState.playerResultStatus !== F1PlayerResultStatus.ACTIVE
  ) {
    const referenceMs = Math.max(
      f1TelemetryState.playerFinishedAtMs,
      f1TelemetryState.lastPlayerActiveAtMs
    );
    if (nowMs - referenceMs >= F1_TERMINAL_FALLBACK_TIMEOUT_MS) {
      transitionF1SessionLifecycle('SESSION_ENDED', {
        nowMs,
        reason: 'terminal_timeout_fallback',
      });
      return true;
    }
  }
  return false;
}

/**
 * Avalia o estado de qualquer inspeção pós-colisão pendente (`pendingCollisionInspection`):
 * - Nunca resolve como "sem novos danos" sem um Packet 10 válido e posterior ao evento COLL.
 * - Se não chegar Packet 10 dentro de 350 ms (`F1_COLLISION_STAGE1_WAIT_MS`), emite:
 *   "Contacto confirmado. Ainda estou a aguardar dados atualizados para verificar os danos."
 *   e mantém a inspeção num estado pendente limitado (`STAGE1_ANNOUNCED_WAITING_PACKET_10`).
 * - Se a telemetria de danos não chegar dentro do timeout máximo (`F1_COLLISION_MAX_WAIT_TIMEOUT_MS`, 3000 ms),
 *   emite: "Não consegui confirmar os danos. A telemetria do carro ainda não foi atualizada."
 *   e encerra a inspeção pendente como `TIMED_OUT`.
 */
export function evaluateF1PendingCollisionInspection(
  nowMs = Date.now()
): void {
  const pendingColl = f1TelemetryState.pendingCollisionInspection;
  if (!pendingColl) return;

  if (
    isF1SessionInTerminalState(f1TelemetryState) ||
    pendingColl.sessionUID !== f1TelemetryState.sessionUID ||
    (f1TelemetryState.playerCarIndex >= 0 &&
      pendingColl.playerCarIndex !== f1TelemetryState.playerCarIndex)
  ) {
    f1TelemetryState.pendingCollisionInspection = null;
    return;
  }

  const elapsedMs = nowMs - pendingColl.collisionAtMs;

  if (elapsedMs >= F1_COLLISION_MAX_WAIT_TIMEOUT_MS) {
    for (const entry of collisionDedupTable) {
      if (entry.incidentId === pendingColl.incidentId) {
        entry.resolved = true;
      }
    }
    const timeoutMsg =
      'Não consegui confirmar os danos. A telemetria do carro ainda não foi atualizada.';
    pendingColl.inspectionState = 'TIMED_OUT';
    pendingColl.resolutionSummaryPt = timeoutMsg;
    f1TelemetryState.lastResolvedCollisionInspection = { ...pendingColl };
    f1TelemetryState.pendingCollisionInspection = null;

    if (
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.alertsEnabled
    ) {
      f1TelemetryState.lastAlertAtMs = nowMs;
      enqueueF1VoiceAlert(timeoutMsg, 2, nowMs, {
        category: 'collision_inspection',
      });
    }
    return;
  }

  if (
    elapsedMs >= F1_COLLISION_STAGE1_WAIT_MS &&
    !pendingColl.stage1AlertEmitted
  ) {
    pendingColl.stage1AlertEmitted = true;
    pendingColl.inspectionState = 'STAGE1_ANNOUNCED_WAITING_PACKET_10';
    const waitingMsg =
      'Contacto confirmado. Ainda estou a aguardar dados atualizados para verificar os danos.';
    pendingColl.resolutionSummaryPt = waitingMsg;

    if (
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.alertsEnabled
    ) {
      const stage1Priority: F1AlertPriority =
        pendingColl.collisionSeverity === 'HIGH' ? 2 : 1;
      f1TelemetryState.lastAlertAtMs = nowMs;
      enqueueF1VoiceAlert(waitingMsg, stage1Priority, nowMs, {
        category: 'collision_contact',
      });
    }
  }
}

/**
 * Purga itens expirados (TTL > 10000 ms para alertas táticos; o comunicado terminal não expira pelo TTL tático de 10s),
 * de outra sessão (`sessionUID`), de outra época (`queueEpoch`),
 * ou alertas táticos não terminais quando a sessão já está em estado terminal.
 */
export function purgeExpiredF1VoiceAlerts(
  nowMs = Date.now(),
  maxAgeMs = F1_VOICE_ALERT_MAX_AGE_MS
): number {
  evaluateF1TerminalSessionFallback(nowMs);
  evaluateF1PendingCollisionInspection(nowMs);
  reconcileStaleRadioDeliveryRecords(nowMs, {
    activeSessionUID: f1TelemetryState.sessionUID,
  });
  // DEF-05 & DEF-08: Revalida autorização de combate ANTES do retorno antecipado para purgar
  // alertas ofensivos pendentes e limpar instrução de combate obsoleta na overlay WPF mesmo com fila vazia.
  const purgedCombatCount = reconcileF1CombatAlertExpiration(nowMs);
  if (f1TelemetryState.pendingVoiceAlerts.length === 0) {
    return purgedCombatCount;
  }

  const isTerminalState = isF1SessionInTerminalState(f1TelemetryState);
  const effectiveAuthNow = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  const currentUid = f1TelemetryState.sessionUID;
  const currentEpoch = f1TelemetryState.radioQueueEpoch;

  const validItems: F1VoiceAlertItem[] = [];
  let purgedCount = purgedCombatCount;

  for (const item of f1TelemetryState.pendingVoiceAlerts) {
    const isTerminalItem = item.isTerminalSummary === true;
    const reval = revalidateRadioAlertCandidate(
      {
        alertId: item.alertId,
        text: item.text,
        priority: item.priority,
        category: item.category || (isTerminalItem ? 'terminal_summary' : 'tactical'),
        isTerminalSummary: isTerminalItem,
        createdAtMs: item.createdAtMs,
        sessionUID: item.sessionUID,
        queueEpoch: item.queueEpoch,
        arbiterTier: item.arbiterTier,
        snapshotPosition: item.snapshotPosition,
        opponentWatchWatchId: item.opponentWatchWatchId,
        opponentWatchNotificationId: item.opponentWatchNotificationId,
        opponentWatchCarIdx: item.opponentWatchCarIdx,
        opponentWatchExpectedName: item.opponentWatchExpectedName,
      },
      {
        nowMs,
        maxTacticalAgeMs: maxAgeMs,
        currentSessionUID: currentUid,
        currentQueueEpoch: currentEpoch,
        isTerminalSession: isTerminalState,
        currentPosition: f1TelemetryState.position,
        currentPitStatus: f1TelemetryState.pitStatus,
        isCombatBlockedForCategory: (cat) =>
          isF1CombatAlertCategoryBlockedByAuth(
            cat as F1VoiceAlertCategory,
            effectiveAuthNow
          ),
        isWatchCancelled: (uid, watchId, notifId) =>
          isOpponentWatchAlertCancelled(uid, watchId, notifId, nowMs),
        resolveParticipantNameByCarIdx: (idx) =>
          f1TelemetryState.carParticipantsByIndex[idx]?.name ?? null,
      }
    );

    if (!reval.valid) {
      purgedCount += 1;
      const isTacticalInTerminal = reval.reason === 'terminal_session';
      const isWrongSession = reval.reason === 'session_changed';
      const isExpired = reval.reason === 'expired';
      transitionRadioAlertServerState(
        item.alertId,
        isExpired ? 'EXPIRED' : 'CANCELLED',
        nowMs,
        reval.reason
      );
      if (item.opponentWatchNotificationId) {
        notifyOpponentWatchAlertEvicted(
          item.opponentWatchNotificationId,
          isTacticalInTerminal
            ? 'terminal_session'
            : isWrongSession
            ? 'session_changed'
            : isExpired
            ? 'expired'
            : 'cancelled',
          nowMs
        );
      }
      if (isTacticalInTerminal) {
        f1TelemetryState.radioQueueStats.purgedBySessionEnd += 1;
      } else if (isWrongSession) {
        f1TelemetryState.radioQueueStats.purgedBySessionReset += 1;
      } else {
        f1TelemetryState.radioQueueStats.purgedExpired += 1;
      }
    } else {
      validItems.push(item);
    }
  }

  f1TelemetryState.pendingVoiceAlerts = validItems;
  return purgedCount;
}

/**
 * Extrai o próximo alerta válido da fila de rádio F1 após purgar itens expirados ou inválidos,
 * revalidando a autorização de combate (Race Control + Segurança Mecânica) e cancelamentos estruturais
 * imediatamente antes da entrega HTTP.
 */
export function popNextValidF1VoiceAlert(
  nowMs = Date.now(),
  ownerClientSessionId?: string
): F1VoiceAlertItem | null {
  lastPoppedVoiceAlertMeta = null;
  purgeExpiredF1VoiceAlerts(nowMs, F1_VOICE_ALERT_MAX_AGE_MS);
  if (
    f1TelemetryState.pendingVoiceAlerts.length <
      F1_VOICE_ALERT_QUEUE_MAX_CAPACITY &&
    hasPendingOpponentWatchNotifications()
  ) {
    flushPendingOpponentWatchNotifications(
      f1TelemetryState,
      nowMs,
      dispatchOpponentWatchRadioAlert,
      { canEnqueue: true }
    );
  }
  const effectiveAuthNow = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  while (f1TelemetryState.pendingVoiceAlerts.length > 0) {
    const candidate = f1TelemetryState.pendingVoiceAlerts.shift() || null;
    if (!candidate) return null;
    const revalPop = revalidateRadioAlertCandidate(
      {
        alertId: candidate.alertId,
        text: candidate.text,
        priority: candidate.priority,
        category:
          candidate.category ||
          (candidate.isTerminalSummary ? 'terminal_summary' : 'tactical'),
        isTerminalSummary: candidate.isTerminalSummary === true,
        createdAtMs: candidate.createdAtMs,
        sessionUID: candidate.sessionUID,
        queueEpoch: candidate.queueEpoch,
        arbiterTier: candidate.arbiterTier,
        snapshotPosition: candidate.snapshotPosition,
        opponentWatchWatchId: candidate.opponentWatchWatchId,
        opponentWatchNotificationId: candidate.opponentWatchNotificationId,
        opponentWatchCarIdx: candidate.opponentWatchCarIdx,
        opponentWatchExpectedName: candidate.opponentWatchExpectedName,
      },
      {
        nowMs,
        maxTacticalAgeMs: F1_VOICE_ALERT_MAX_AGE_MS,
        currentSessionUID: f1TelemetryState.sessionUID,
        currentQueueEpoch: f1TelemetryState.radioQueueEpoch,
        isTerminalSession: isF1SessionInTerminalState(f1TelemetryState),
        currentPosition: f1TelemetryState.position,
        currentPitStatus: f1TelemetryState.pitStatus,
        isCombatBlockedForCategory: (cat) =>
          isF1CombatAlertCategoryBlockedByAuth(
            cat as F1VoiceAlertCategory,
            effectiveAuthNow
          ),
        isWatchCancelled: (uid, watchId, notifId) =>
          isOpponentWatchAlertCancelled(uid, watchId, notifId, nowMs),
        resolveParticipantNameByCarIdx: (idx) =>
          f1TelemetryState.carParticipantsByIndex[idx]?.name ?? null,
      }
    );
    if (!revalPop.valid) {
      transitionRadioAlertServerState(
        candidate.alertId,
        revalPop.reason === 'expired' ? 'EXPIRED' : 'CANCELLED',
        nowMs,
        revalPop.reason
      );
      f1TelemetryState.radioQueueStats.purgedExpired += 1;
      continue;
    }
    if (candidate.opponentWatchNotificationId) {
      notifyOpponentWatchAlertExtracted(
        candidate.opponentWatchNotificationId,
        nowMs
      );
    }
    const resolvedAlertId =
      candidate.alertId ||
      candidate.opponentWatchNotificationId ||
      `f1_alert_${++f1VoiceAlertIdSeq}`;
    candidate.alertId = resolvedAlertId;
    if (!candidate.serverGenerationId) {
      candidate.serverGenerationId = F1_SERVER_GENERATION_ID;
    }
    transitionRadioAlertServerState(
      resolvedAlertId,
      'EXTRACTED',
      nowMs,
      undefined,
      ownerClientSessionId
    );
    lastPoppedVoiceAlertMeta = {
      alertId: resolvedAlertId,
      ...(candidate.opponentWatchWatchId
        ? { watchId: candidate.opponentWatchWatchId }
        : {}),
      ...(candidate.opponentWatchConditionId
        ? { conditionId: candidate.opponentWatchConditionId }
        : {}),
      ...(candidate.opponentWatchEventId
        ? { eventId: candidate.opponentWatchEventId }
        : {}),
      createdAtMs: candidate.createdAtMs,
      sessionUID: candidate.sessionUID,
      queueEpoch: candidate.queueEpoch,
      ...(candidate.category ? { category: candidate.category } : {}),
      ...(candidate.arbiterTier ? { arbiterTier: candidate.arbiterTier } : {}),
      ...(candidate.interruptLowerPriority
        ? { interruptLowerPriority: true }
        : {}),
      serverGenerationId: candidate.serverGenerationId,
      ...(candidate.category === 'opponent_watch'
        ? {
            opponentWatchCancelEpoch: getCancelledOpponentWatchOverflowEpoch(
              candidate.sessionUID || f1TelemetryState.sessionUID,
              nowMs
            ),
          }
        : {}),
      poppedAtMs: nowMs,
    };
    if (
      f1TelemetryState.pendingVoiceAlerts.length <
        F1_VOICE_ALERT_QUEUE_MAX_CAPACITY &&
      hasPendingOpponentWatchNotifications()
    ) {
      flushPendingOpponentWatchNotifications(
        f1TelemetryState,
        nowMs,
        dispatchOpponentWatchRadioAlert,
        { canEnqueue: true }
      );
    }
    return candidate;
  }
  return null;
}

// Fila Inteligente de Prioridade de Rádio F1 25:
// 3 = CRÍTICA (Safety Car, VSC, Desqualificação, Bandeira Preta, Dano Crítico, Fim de Corrida),
// 2 = ALTA (Drive Through, Stop Go, Penalização de Tempo, Dano Significativo/Ligeiro pós-colisão, Ultrapassagem),
// 1 = NORMAL (Contacto a verificar, Advertência, Volta Invalidada, Volta, DRS)
export function enqueueF1VoiceAlert(
  rawText: string,
  priority: F1AlertPriority,
  nowMs = Date.now(),
  options?: {
    isTerminalSummary?: boolean;
    category?: F1VoiceAlertCategory;
    frameIdentifier?: number;
    allowVerifiedRepeat?: boolean;
    opponentWatchNotificationId?: string;
    opponentWatchWatchId?: string;
    opponentWatchConditionId?: string;
    opponentWatchEventId?: string;
    announcedPositionTarget?: number;
    positionAlertKind?: F1TrackedPositionAlert['kind'];
  }
): boolean {
  const cleanText = sanitizeF1TextFn(rawText.trim());
  if (!cleanText) return false;

  purgeExpiredF1VoiceAlerts(nowMs, F1_VOICE_ALERT_MAX_AGE_MS);

  const isTerminal = Boolean(options?.isTerminalSummary);
  if (isF1SessionInTerminalState(f1TelemetryState)) {
    if (!isTerminal || f1TelemetryState.terminalCalloutEmitted) {
      f1TelemetryState.radioQueueStats.droppedInTerminalState += 1;
      return false;
    }
  }

  const hasStructuralAlertId = Boolean(options?.opponentWatchNotificationId);
  if (
    hasStructuralAlertId &&
    f1TelemetryState.pendingVoiceAlerts.some(
      (a) =>
        a.opponentWatchNotificationId === options?.opponentWatchNotificationId
    )
  ) {
    return false;
  }

  const allowVerifiedRepeat =
    Boolean(options?.allowVerifiedRepeat) || hasStructuralAlertId;

  // Evita enfileirar o mesmo alerta repetido em menos de 6 segundos (para alertas genéricos sem alertId estrutural próprio)
  if (
    !isTerminal &&
    !allowVerifiedRepeat &&
    f1TelemetryState.lastEnqueuedAlertText === cleanText &&
    nowMs - f1TelemetryState.lastEnqueuedAlertAtMs < 6000
  ) {
    return false;
  }
  if (
    !allowVerifiedRepeat &&
    f1TelemetryState.pendingVoiceAlerts.some((a) => a.text === cleanText)
  ) {
    return false;
  }

  const effectiveFrameId =
    typeof options?.frameIdentifier === 'number' &&
    Number.isFinite(options.frameIdentifier)
      ? options.frameIdentifier >>> 0
      : f1TelemetryState.frameIdentifier >>> 0;
  const resolvedCategory: F1VoiceAlertCategory =
    options?.category || (isTerminal ? 'terminal_summary' : 'tactical');

  // Nunca enfileirar alertas de combate quando Race Control ou Segurança Mecânica bloqueiam o ataque/subsistema
  const effectiveAuthEnqueue = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  if (
    isF1CombatAlertCategoryBlockedByAuth(resolvedCategory, effectiveAuthEnqueue)
  ) {
    return false;
  }

  // INT-07: Arbitragem central de prioridades, gestão inteligente do silêncio e proteção contra ruído
  let existingQueueMaxTier: F1RadioArbiterTier | 0 = 0;
  for (const qItem of f1TelemetryState.pendingVoiceAlerts) {
    const t = qItem.arbiterTier ?? (qItem.priority === 3 ? 4 : qItem.priority === 2 ? 3 : 2);
    if (t > existingQueueMaxTier) existingQueueMaxTier = t;
  }
  const arbiterDecision = evaluateRadioArbiterAdmission({
    text: cleanText,
    priority,
    category: resolvedCategory,
    isTerminalSummary: isTerminal,
    hasStructuralAlertId,
    allowVerifiedRepeat,
    nowMs,
    currentLap: f1TelemetryState.currentLap,
    existingQueueMaxTier,
  });
  if (!arbiterDecision.admitted) {
    f1TelemetryState.radioQueueStats.purgedLowPriority += 1;
    return false;
  }

  f1TelemetryState.lastEnqueuedAlertText = cleanText;
  f1TelemetryState.lastEnqueuedAlertAtMs = nowMs;
  f1TelemetryState.lastEnqueuedAlertCategory = resolvedCategory;
  radioAlertHistory.push({
    text: cleanText,
    createdAtMs: nowMs,
    sessionUID: f1TelemetryState.sessionUID,
    frameIdentifier: effectiveFrameId,
    overallFrameIdentifier: f1TelemetryState.overallFrameIdentifier >>> 0,
    isTerminalSummary: isTerminal,
    category: resolvedCategory,
  });
  if (radioAlertHistory.length > F1_MAX_RADIO_ALERT_HISTORY) {
    radioAlertHistory.shift();
  }

  if (isTerminal) {
    f1TelemetryState.terminalCalloutEmitted = true;
    // Garante no máximo um comunicado terminal por sessão na fila
    f1TelemetryState.pendingVoiceAlerts =
      f1TelemetryState.pendingVoiceAlerts.filter((a) => {
        if (a.isTerminalSummary === true) {
          transitionRadioAlertServerState(
            a.alertId,
            'CANCELLED',
            nowMs,
            'superseded_by_terminal_summary'
          );
          return false;
        }
        return true;
      });
    // Pré-aquece o comunicado terminal em background sem bloquear o caminho síncrono do UDP (Section 3.6)
    if (terminalTtsPrewarmHook) {
      const hookFn = terminalTtsPrewarmHook;
      setImmediate(() => {
        try {
          hookFn(cleanText);
        } catch {
          // ignore
        }
      });
    }
  }

  const resolvedAlertId =
    options?.opponentWatchNotificationId || `f1_alert_${++f1VoiceAlertIdSeq}`;

  registerRadioAlertQueued({
    alertId: resolvedAlertId,
    sessionUID: f1TelemetryState.sessionUID,
    serverGenerationId: F1_SERVER_GENERATION_ID,
    queueEpoch: f1TelemetryState.radioQueueEpoch,
    category: resolvedCategory,
    tier: arbiterDecision.tier,
    topic: arbiterDecision.topic,
    nowMs,
  });

  f1TelemetryState.pendingVoiceAlerts.push({
    alertId: resolvedAlertId,
    serverGenerationId: F1_SERVER_GENERATION_ID,
    text: cleanText,
    priority,
    arbiterTier: arbiterDecision.tier,
    arbiterTopic: arbiterDecision.topic,
    interruptLowerPriority: arbiterDecision.interruptLowerPriority,
    snapshotPosition:
      f1TelemetryState.position > 0 ? f1TelemetryState.position : undefined,
    createdAtMs: nowMs,
    sessionUID: f1TelemetryState.sessionUID,
    lap: f1TelemetryState.currentLap,
    queueEpoch: f1TelemetryState.radioQueueEpoch,
    frameIdentifier: effectiveFrameId,
    isTerminalSummary: isTerminal ? true : undefined,
    source: isTerminal ? 'f1_terminal' : 'f1_tactical',
    category: resolvedCategory,
    ...(options?.opponentWatchNotificationId
      ? { opponentWatchNotificationId: options.opponentWatchNotificationId }
      : {}),
    ...(options?.opponentWatchWatchId
      ? { opponentWatchWatchId: options.opponentWatchWatchId }
      : {}),
    ...(options?.opponentWatchConditionId
      ? { opponentWatchConditionId: options.opponentWatchConditionId }
      : {}),
    ...(options?.opponentWatchEventId
      ? { opponentWatchEventId: options.opponentWatchEventId }
      : {}),
  });

  // Correção B (C1.3) + INT-07: Ordena por comunicado terminal primeiro, depois maior prioridade (3 > 2 > 1),
  // depois nível de arbitragem (5..1) e mais antigo dentro do mesmo nível, SEM eliminar automaticamente
  // alertas desportivos legítimos de prioridade 1 quando chegam alertas de prioridade 2 ou 3.
  f1TelemetryState.pendingVoiceAlerts.sort((a, b) => {
    const aTerm = a.isTerminalSummary === true ? 1 : 0;
    const bTerm = b.isTerminalSummary === true ? 1 : 0;
    if (bTerm !== aTerm) return bTerm - aTerm;
    if (b.priority !== a.priority) return b.priority - a.priority;
    const aTier = a.arbiterTier ?? 2;
    const bTier = b.arbiterTier ?? 2;
    if (bTier !== aTier) return bTier - aTier;
    return a.createdAtMs - b.createdAtMs;
  });
  while (
    f1TelemetryState.pendingVoiceAlerts.length >
    F1_VOICE_ALERT_QUEUE_MAX_CAPACITY
  ) {
    // Se houver excedente, prefere remover alertas táticos genéricos/combate de prioridade 1 antes de alertas desportivos
    let dropIdx = -1;
    for (
      let i = f1TelemetryState.pendingVoiceAlerts.length - 1;
      i >= 0;
      i--
    ) {
      const item = f1TelemetryState.pendingVoiceAlerts[i];
      if (
        item.priority === 1 &&
        (item.category === 'tactical' ||
          item.category === 'opponent_watch' ||
          isF1CombatAlertCategory(item.category))
      ) {
        dropIdx = i;
        break;
      }
    }
    let dropped: F1VoiceAlertItem | undefined;
    if (dropIdx >= 0) {
      dropped = f1TelemetryState.pendingVoiceAlerts.splice(dropIdx, 1)[0];
    } else {
      dropped = f1TelemetryState.pendingVoiceAlerts.pop();
    }
    if (dropped?.alertId) {
      transitionRadioAlertServerState(
        dropped.alertId,
        'CANCELLED',
        nowMs,
        'queue_overflow'
      );
    }
    if (
      dropped?.opponentWatchNotificationId &&
      dropped.opponentWatchNotificationId !==
        options?.opponentWatchNotificationId
    ) {
      notifyOpponentWatchAlertEvicted(
        dropped.opponentWatchNotificationId,
        'queue_overflow',
        nowMs
      );
    }
    f1TelemetryState.radioQueueStats.purgedLowPriority += 1;
  }
  const admitted = f1TelemetryState.pendingVoiceAlerts.some(
    (a) => a.alertId === resolvedAlertId
  );
  if (
    admitted &&
    typeof options?.announcedPositionTarget === 'number' &&
    options.announcedPositionTarget > 0
  ) {
    recordF1TrackedPositionAlert(
      resolvedAlertId,
      options.announcedPositionTarget,
      nowMs,
      options.positionAlertKind || 'position_change'
    );
  }
  return admitted;
}

function dispatchOpponentWatchRadioAlert(
  text: string,
  nowMs: number,
  frameIdentifier: number,
  meta?: OpponentWatchDispatchMeta
): OpponentWatchEnqueueOutcome {
  const cleanText = sanitizeF1TextFn(text.trim());
  if (!cleanText) return { enqueued: false, reason: 'empty' };
  if (isF1SessionInTerminalState(f1TelemetryState)) {
    return { enqueued: false, reason: 'terminal_blocked' };
  }
  if (
    meta?.notificationId &&
    f1TelemetryState.pendingVoiceAlerts.some(
      (a) => a.opponentWatchNotificationId === meta.notificationId
    )
  ) {
    return { enqueued: false, reason: 'deduplicated' };
  }
  // Quando existe `notificationId` estrutural próprio, a deduplicação é estritamente por identidade estrutural
  // (nunca por texto falado) para não colidir entre monitorizações, utilizadores ou recriações equivalentes (HF02-03/04/05).
  const allowRepeat = Boolean(
    meta?.notificationId || meta?.isRecovery || meta?.allowVerifiedRepeat
  );
  if (
    !allowRepeat &&
    (f1TelemetryState.pendingVoiceAlerts.some((a) => a.text === cleanText) ||
      (f1TelemetryState.lastEnqueuedAlertText === cleanText &&
        nowMs - f1TelemetryState.lastEnqueuedAlertAtMs < 6000))
  ) {
    return { enqueued: false, reason: 'deduplicated' };
  }

  enqueueF1VoiceAlert(cleanText, 1, nowMs, {
    category: 'opponent_watch',
    frameIdentifier,
    allowVerifiedRepeat: allowRepeat,
    opponentWatchNotificationId: meta?.notificationId,
    opponentWatchWatchId: meta?.watchId,
    opponentWatchConditionId: meta?.conditionId,
    opponentWatchEventId: meta?.eventId,
  });

  const survivedInQueue = meta?.notificationId
    ? f1TelemetryState.pendingVoiceAlerts.some(
        (a) => a.opponentWatchNotificationId === meta.notificationId
      )
    : f1TelemetryState.pendingVoiceAlerts.some(
        (a) =>
          a.text === cleanText &&
          a.category === 'opponent_watch' &&
          a.createdAtMs === nowMs
      );
  if (survivedInQueue) {
    f1TelemetryState.lastAlertAtMs = nowMs;
    return { enqueued: true, reason: 'enqueued' };
  }
  return { enqueued: false, reason: 'dropped_queue_full' };
}

function buildProvisionalF1RaceSummary(
  nowMs: number,
  resultStatusOverride?: number
): F1FinalClassificationSummary {
  const status =
    typeof resultStatusOverride === 'number' && resultStatusOverride >= 1
      ? resultStatusOverride
      : f1TelemetryState.playerResultStatus >= 3
      ? f1TelemetryState.playerResultStatus
      : F1PlayerResultStatus.FINISHED;
  const pos = f1TelemetryState.position > 0 ? f1TelemetryState.position : 0;
  const gridPos =
    f1TelemetryState.gridPosition > 0 ? f1TelemetryState.gridPosition : 0;
  const laps =
    f1TelemetryState.currentLap > 0
      ? f1TelemetryState.currentLap
      : f1TelemetryState.totalLaps;
  const defaultReason =
    status === F1PlayerResultStatus.FINISHED
      ? 15
      : status === F1PlayerResultStatus.DISQUALIFIED
      ? 6
      : status === F1PlayerResultStatus.RETIRED ||
        status === F1PlayerResultStatus.DID_NOT_FINISH
      ? 1
      : 0;

  return {
    sessionUID: f1TelemetryState.sessionUID,
    packetFormat: f1TelemetryState.packetFormat,
    recordedAtMs: nowMs,
    isOfficial: false,
    position: pos,
    gridPosition: gridPos,
    numLaps: laps,
    points: 0,
    numPitStops: f1TelemetryState.numPitStops,
    resultStatus: status,
    resultStatusLabelPt: getF1ResultStatusLabelPt(status),
    resultReason: defaultReason,
    resultReasonLabelPt: getF1ResultReasonLabelPt(defaultReason),
    bestLapTimeMs: 0,
    bestLapTimeFormatted: '',
    totalRaceTimeSec: Number((f1TelemetryState.sessionTime || 0).toFixed(3)),
    penaltiesTimeSec: f1TelemetryState.penaltiesSec,
    numPenalties: f1TelemetryState.penaltiesSec > 0 ? 1 : 0,
    numTyreStints: f1TelemetryState.numPitStops + 1,
    tyreStintsVisual: [],
    tyreStintsActual: [],
    tyreStintsEndLaps: [],
  };
}

function buildTerminalRaceCalloutText(
  resultStatus: number,
  position: number,
  gridPosition: number,
  isRaceWinner: boolean
): string {
  if (resultStatus === F1PlayerResultStatus.DID_NOT_FINISH) {
    return 'Fim de corrida para nós, não conseguimos terminar.';
  }
  if (resultStatus === F1PlayerResultStatus.DISQUALIFIED) {
    return 'Confirmada a desqualificação. Sessão terminada.';
  }
  if (resultStatus === F1PlayerResultStatus.NOT_CLASSIFIED) {
    return 'Sessão terminada sem classificação final.';
  }
  if (resultStatus === F1PlayerResultStatus.RETIRED) {
    return 'Abandono confirmado. Desliga o carro em segurança.';
  }

  // Resultado válido: FINISHED (3) ou vitória confirmada
  if (isRaceWinner || position === 1) {
    return pickRadioVariant('terminal_finish_p1', [
      'Bandeira de xadrez, P1! Grande vitória, corrida impecável.',
      'Vitória confirmada, P1! Excelente trabalho do início ao fim.',
    ]);
  }
  if (position >= 2 && position <= 3) {
    return pickRadioVariant('terminal_finish_podium', [
      `Bandeira de xadrez, P${position}! Estamos no pódio, excelente corrida.`,
      `Fim de corrida, P${position}! Lugar no pódio confirmado, grande condução.`,
    ]);
  }
  if (position > 3) {
    if (gridPosition > position && gridPosition - position >= 2) {
      return `Bandeira de xadrez, terminámos em P${position}. Boa recuperação desde P${gridPosition} na grelha.`;
    }
    return `Bandeira de xadrez, terminámos em P${position}. Traz o carro devagar para as boxes.`;
  }
  return 'Bandeira de xadrez, corrida terminada. Traz o carro devagar para as boxes.';
}

export interface F1LifecycleTransitionOptions {
  nowMs?: number;
  reason?: string;
  resultStatus?: number;
  isRaceWinner?: boolean;
  emitTerminalCallout?: boolean;
  provisionalSummary?: F1FinalClassificationSummary;
}

/**
 * Máquina de estados centralizada do ciclo de vida da sessão F1 (`INACTIVE`, `ACTIVE`, `CHEQUERED`, `PLAYER_FINISHED`, `SESSION_ENDED`).
 */
export function transitionF1SessionLifecycle(
  targetState: F1SessionLifecycleState,
  options?: F1LifecycleTransitionOptions
): F1SessionLifecycleState {
  const nowMs = options?.nowMs ?? Date.now();
  const prevState = f1TelemetryState.sessionLifecycleState;

  if (targetState === 'INACTIVE') {
    f1TelemetryState.sessionLifecycleState = 'INACTIVE';
    return 'INACTIVE';
  }

  if (targetState === 'ACTIVE') {
    if (options?.reason === 'flashback_recovery') {
      f1TelemetryState.sessionLifecycleState = 'ACTIVE';
      f1TelemetryState.playerResultStatus = F1PlayerResultStatus.ACTIVE;
      f1TelemetryState.playerFinishedAtMs = 0;
      f1TelemetryState.sessionEndedAtMs = 0;
      f1TelemetryState.terminalCalloutEmitted = false;
      f1TelemetryState.finalClassification = null;
      if (
        f1TelemetryState.lastCompletedRaceSummary &&
        f1TelemetryState.lastCompletedRaceSummary.sessionUID ===
          f1TelemetryState.sessionUID
      ) {
        f1TelemetryState.lastCompletedRaceSummary = null;
      }
      terminalEnteredFrameIdentifier = null;
      f1TelemetryState.lastPlayerActiveAtMs = nowMs;
      return f1TelemetryState.sessionLifecycleState;
    }
    if (
      prevState === 'INACTIVE' ||
      options?.reason === 'event_SSTA'
    ) {
      f1TelemetryState.sessionLifecycleState = 'ACTIVE';
      f1TelemetryState.lastPlayerActiveAtMs = nowMs;
    }
    return f1TelemetryState.sessionLifecycleState;
  }

  if (targetState === 'CHEQUERED') {
    if (prevState === 'INACTIVE' || prevState === 'ACTIVE') {
      f1TelemetryState.sessionLifecycleState = 'CHEQUERED';
      if (f1TelemetryState.chequeredFlagAtMs <= 0) {
        f1TelemetryState.chequeredFlagAtMs = nowMs;
      }
    }
    return f1TelemetryState.sessionLifecycleState;
  }

  if (targetState === 'PLAYER_FINISHED') {
    if (
      typeof options?.resultStatus === 'number' &&
      options.resultStatus >= 3
    ) {
      f1TelemetryState.playerResultStatus = options.resultStatus;
    } else if (f1TelemetryState.playerResultStatus < 3) {
      f1TelemetryState.playerResultStatus = F1PlayerResultStatus.FINISHED;
    }

    if (prevState === 'PLAYER_FINISHED' || prevState === 'SESSION_ENDED') {
      if (options?.provisionalSummary) {
        f1TelemetryState.lastCompletedRaceSummary = options.provisionalSummary;
      }
      return f1TelemetryState.sessionLifecycleState;
    }

    f1TelemetryState.sessionLifecycleState = 'PLAYER_FINISHED';
    f1TelemetryState.playerFinishedAtMs = nowMs;
    if (terminalEnteredFrameIdentifier === null) {
      terminalEnteredFrameIdentifier = f1TelemetryState.frameIdentifier >>> 0;
    }
    // Descarta qualquer inspeção tática de colisão pendente na transição terminal (ACC20)
    f1TelemetryState.pendingCollisionInspection = null;

    // 1. Limpa imediatamente todos os alertas táticos pendentes e incrementa radioQueueEpoch
    clearF1PendingVoiceAlerts('session_end', false);
    handlePlayerTerminalSessionForOpponentWatches(
      nowMs,
      f1TelemetryState.frameIdentifier
    );

    // 2. Preserva o resumo provisório (ou oficial se já veio de Packet 8)
    if (options?.provisionalSummary) {
      f1TelemetryState.lastCompletedRaceSummary = options.provisionalSummary;
    } else if (
      !f1TelemetryState.lastCompletedRaceSummary ||
      f1TelemetryState.lastCompletedRaceSummary.sessionUID !==
        f1TelemetryState.sessionUID ||
      !f1TelemetryState.lastCompletedRaceSummary.isOfficial
    ) {
      f1TelemetryState.lastCompletedRaceSummary =
        buildProvisionalF1RaceSummary(
          nowMs,
          f1TelemetryState.playerResultStatus
        );
    }

    // 3. Emite no máximo UMA comunicação final de encerramento
    if (
      !f1TelemetryState.terminalCalloutEmitted &&
      f1TelemetryState.alertsEnabled &&
      options?.emitTerminalCallout !== false
    ) {
      const summary = f1TelemetryState.lastCompletedRaceSummary;
      const effectiveStatus =
        summary?.resultStatus || f1TelemetryState.playerResultStatus;
      const effectivePos =
        summary && summary.position > 0
          ? summary.position
          : f1TelemetryState.position;
      const effectiveGrid =
        summary && summary.gridPosition > 0
          ? summary.gridPosition
          : f1TelemetryState.gridPosition;
      const isWinner =
        Boolean(options?.isRaceWinner) ||
        (effectiveStatus === F1PlayerResultStatus.FINISHED &&
          effectivePos === 1);

      const terminalText = buildTerminalRaceCalloutText(
        effectiveStatus,
        effectivePos,
        effectiveGrid,
        isWinner
      );
      f1TelemetryState.lastAlertAtMs = nowMs;
      enqueueF1VoiceAlert(terminalText, 3, nowMs, {
        isTerminalSummary: true,
        category: 'terminal_summary',
        frameIdentifier: f1TelemetryState.frameIdentifier,
      });
    }

    return f1TelemetryState.sessionLifecycleState;
  }

  if (targetState === 'SESSION_ENDED') {
    if (prevState === 'SESSION_ENDED') {
      return 'SESSION_ENDED';
    }
    f1TelemetryState.sessionLifecycleState = 'SESSION_ENDED';
    f1TelemetryState.sessionEndedAtMs = nowMs;
    if (f1TelemetryState.playerFinishedAtMs <= 0) {
      f1TelemetryState.playerFinishedAtMs = nowMs;
    }
    if (terminalEnteredFrameIdentifier === null) {
      terminalEnteredFrameIdentifier = f1TelemetryState.frameIdentifier >>> 0;
    }
    f1TelemetryState.pendingCollisionInspection = null;

    // Purga qualquer alerta tático, mas preserva o alerta terminal único se ainda estiver por consumir na fila
    clearF1PendingVoiceAlerts('session_end', true);
    handlePlayerTerminalSessionForOpponentWatches(
      nowMs,
      f1TelemetryState.frameIdentifier
    );

    if (
      !f1TelemetryState.lastCompletedRaceSummary &&
      (f1TelemetryState.position > 0 || f1TelemetryState.currentLap > 0)
    ) {
      f1TelemetryState.lastCompletedRaceSummary =
        buildProvisionalF1RaceSummary(
          nowMs,
          f1TelemetryState.playerResultStatus >= 3
            ? f1TelemetryState.playerResultStatus
            : F1PlayerResultStatus.FINISHED
        );
    }

    return 'SESSION_ENDED';
  }

  return f1TelemetryState.sessionLifecycleState;
}

export type F1DrsContextState = 'active' | 'available' | 'none';

/**
 * Determina o estado contextual do DRS reutilizando a frescura por categoria:
 * - 'active': Packet 6 (carTelemetry) fresco e drsActive === true (tem precedência se ambos forem verdadeiros)
 * - 'available': Packet 7 (carStatus) fresco e drsAllowed === true, sem drsActive confirmado
 * - 'none': nenhum estado fresco e verdadeiro confirmado
 */
export function resolveF1DrsContextState(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1DrsContextState {
  // INT-04: Avaria confirmada no DRS impede reportar DRS ativo ou disponível
  const hasFreshDamage = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  if (
    hasFreshDamage &&
    state.carDamageFullLayoutAvailable &&
    state.drsFault === 1
  ) {
    return 'none';
  }
  const hasFreshTelemetry = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  if (hasFreshTelemetry && state.drsActive) {
    return 'active';
  }
  const hasFreshDrsAllowed = isF1CarStatusFieldFresh(
    'drsAllowed',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  if (hasFreshDrsAllowed && state.drsAllowed) {
    return 'available';
  }
  return 'none';
}

function pickF1OvertakeCallout(
  prevPos: number,
  newPos: number,
  lapNum: number,
  gapAheadSec = 0,
  nowMs = Date.now()
): string {
  // RE-23: Guarda matemática inviolável — posição numericamente superior (ex.: P11 -> P12) é SEMPRE perda, nunca ganho.
  if (prevPos > 0 && newPos > prevPos) {
    return pickF1PositionLossCallout(prevPos, newPos, lapNum, nowMs);
  }
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const effectiveAuth = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  if (!effectiveAuth.raceControlAuthorized) {
    return sanitizeF1TextFn(
      `Subimos para P${newPos}${lapSuffix} durante a neutralização. Mantém a posição na fila e respeita o delta.`
    );
  }
  if (!effectiveAuth.mechanicalAuthorized) {
    return sanitizeF1TextFn(
      `Subimos para P${newPos}${lapSuffix}. Atenção ao estado mecânico do carro; gere o ritmo com prudência e sem forçar.`
    );
  }
  const hasFreshLap = isF1PacketCategoryFresh('lap', nowMs);
  const hasFreshErsBattery = isF1CarStatusFieldFresh('ersBatteryPct', nowMs);
  const drsState = effectiveAuth.drsOffensiveAuthorized
    ? resolveF1DrsContextState(nowMs)
    : 'none';

  const gapHint =
    hasFreshLap && newPos > 1 && gapAheadSec > 0.1 && gapAheadSec < 15
      ? ` O P${newPos - 1} está a ${gapAheadSec.toFixed(1).replace('.', ',')} segundos.`
      : '';

  if (newPos === 1) {
    const p1Lines = [
      `Assumimos a liderança, P1${lapSuffix}. Pista livre, controla o ritmo.`,
      `Subimos para P1${lapSuffix}. Abre margem na frente e mantém a consistência.`,
      hasFreshErsBattery
        ? `P1 confirmado${lapSuffix}. Pista limpa, gere os pneus e a bateria.`
        : `Liderança confirmada, P1${lapSuffix}. Ar limpo pela frente, mantém a consistência.`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % p1Lines.length;
    return sanitizeF1TextFn(p1Lines[f1TelemetryState.lastOvertakeVariant]);
  }

  if (newPos <= 3 && prevPos > 3) {
    const podiumLines = [
      `Subimos de P${prevPos} para P${newPos}${lapSuffix}, lugar de pódio.${gapHint || ' Mantém este ritmo.'}`,
      `Estamos no pódio, P${newPos}${lapSuffix}.${gapHint || ' Mantém a concentração e o ritmo.'}`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % podiumLines.length;
    return sanitizeF1TextFn(
      podiumLines[f1TelemetryState.lastOvertakeVariant]
    );
  }

  const nextObjTxt = ` O próximo objetivo é o P${newPos - 1}.`;
  const lines = [
    `Subimos para P${newPos}${lapSuffix}.${gapHint || nextObjTxt}`,
    `Estamos em P${newPos}${lapSuffix}. Mantém o ritmo e aproxima-te do próximo carro.`,
    `Subimos de P${prevPos} para P${newPos}${lapSuffix}.${gapHint || ' Foca na próxima referência.'}`,
    `Ganhámos posição, estamos em P${newPos}${lapSuffix}.${gapHint || ' Mantém a consistência.'}`,
  ];
  if (drsState === 'active') {
    lines.push(
      `Subimos para P${newPos}${lapSuffix}. DRS aberto, aproveita a reta.`
    );
  } else if (drsState === 'available') {
    lines.push(
      `Subimos para P${newPos}${lapSuffix}. DRS disponível nesta zona.`
    );
  }

  f1TelemetryState.lastOvertakeVariant =
    (f1TelemetryState.lastOvertakeVariant + 1) % lines.length;
  return sanitizeF1TextFn(lines[f1TelemetryState.lastOvertakeVariant]);
}

function pickF1PositionLossCallout(
  prevPos: number,
  newPos: number,
  lapNum: number,
  nowMs = Date.now()
): string {
  // RE-23: Guarda matemática inviolável — posição numericamente inferior (ex.: P12 -> P11) é SEMPRE ganho, nunca perda.
  if (prevPos > 0 && newPos > 0 && newPos < prevPos) {
    return pickF1OvertakeCallout(
      prevPos,
      newPos,
      lapNum,
      f1TelemetryState.gapToCarAheadSec,
      nowMs
    );
  }
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const effectiveAuth = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  if (!effectiveAuth.raceControlAuthorized) {
    return sanitizeF1TextFn(
      `Estamos em P${newPos}${lapSuffix} durante a neutralização. Mantém a posição e aguarda instruções da direção de corrida.`
    );
  }
  if (!effectiveAuth.mechanicalAuthorized) {
    return sanitizeF1TextFn(
      `Descemos para P${newPos}${lapSuffix}. Prioridade é gerir o carro em segurança e não forçar o ritmo.`
    );
  }
  const hasFreshErsBattery = isF1CarStatusFieldFresh('ersBatteryPct', nowMs);
  const drsState = effectiveAuth.drsOffensiveAuthorized
    ? resolveF1DrsContextState(nowMs)
    : 'none';

  const lines = [
    `Caímos para P${newPos}${lapSuffix}. Vamos recuperar terreno.`,
    `Estamos em P${newPos}${lapSuffix}. Mantém a concentração e protege a posição.`,
    `Descemos de P${prevPos} para P${newPos}${lapSuffix}. Mantém o ritmo constante.`,
  ];
  if (
    effectiveAuth.ersOffensiveAuthorized &&
    hasFreshErsBattery &&
    f1TelemetryState.ersBatteryPct < 50
  ) {
    lines.push(
      `Descemos para P${newPos}${lapSuffix}. Poupa bateria agora para preparar o ataque.`
    );
  }
  if (drsState === 'active') {
    lines.push(
      `Caímos para P${newPos}${lapSuffix}. DRS ativo, aproveita a reta para recuperar terreno.`
    );
  } else if (drsState === 'available') {
    lines.push(
      `Caímos para P${newPos}${lapSuffix}. DRS disponível nesta zona, prepara o ataque.`
    );
  }

  f1TelemetryState.lastLossVariant =
    (f1TelemetryState.lastLossVariant + 1) % lines.length;
  return sanitizeF1TextFn(lines[f1TelemetryState.lastLossVariant]);
}

function pickF1NeutralPositionCallout(
  newPos: number,
  lapNum: number,
  nowMs = Date.now()
): string {
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const effectiveAuth = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  if (!effectiveAuth.raceControlAuthorized) {
    return sanitizeF1TextFn(
      `Estamos em P${newPos}${lapSuffix} durante a neutralização. Mantém a posição e respeita o delta.`
    );
  }
  if (!effectiveAuth.mechanicalAuthorized) {
    return sanitizeF1TextFn(
      `Estamos em P${newPos}${lapSuffix}. Prioridade é gerir o carro em segurança e sem forçar o ritmo.`
    );
  }
  return sanitizeF1TextFn(
    `Estamos em P${newPos}${lapSuffix}. Mantém a consistência.`
  );
}

interface LapDataGridValidationResult {
  valid: boolean;
  reason?: 'payload_truncated' | 'layout_unverified';
  playerPos: number;
  playerLap: number;
  playerPit: number;
  playerStops: number;
  playerSector: number;
  playerInvalid: number;
  otherPositionedCars: number;
  hasZeroPosStructuralCorroboration: boolean;
}

function validateLapDataGridStructure(
  msg: Buffer,
  formatSpec: F1UdpFormatSpec,
  headerSize: number,
  carStride: number,
  posOffset: number,
  playerCarIdx: number,
  expectedNumCars?: number,
  expectedMinPacketBytes?: number
): LapDataGridValidationResult {
  const resolvedNumCars =
    typeof expectedNumCars === 'number' && expectedNumCars > 0
      ? Math.min(formatSpec.maxCars, expectedNumCars)
      : formatSpec.maxCars;

  if (playerCarIdx < 0 || playerCarIdx >= resolvedNumCars) {
    return {
      valid: false,
      reason: 'layout_unverified',
      playerPos: 0,
      playerLap: 0,
      playerPit: 0,
      playerStops: 0,
      playerSector: 0,
      playerInvalid: 0,
      otherPositionedCars: 0,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  const officialExpectedLen =
    formatSpec.headerSize +
    formatSpec.maxCars * formatSpec.lapDataPacket.officialStride +
    2;
  const resolvedMinPacketBytes =
    typeof expectedMinPacketBytes === 'number' && expectedMinPacketBytes > 0
      ? expectedMinPacketBytes
      : headerSize + resolvedNumCars * carStride;

  if (msg.length < resolvedMinPacketBytes) {
    return {
      valid: false,
      reason: 'payload_truncated',
      playerPos: 0,
      playerLap: 0,
      playerPit: 0,
      playerStops: 0,
      playerSector: 0,
      playerInvalid: 0,
      otherPositionedCars: 0,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  const playerBase = headerSize + playerCarIdx * carStride;
  if (
    playerBase + carStride > msg.length ||
    playerBase + posOffset + 5 >= msg.length
  ) {
    return {
      valid: false,
      reason: 'payload_truncated',
      playerPos: 0,
      playerLap: 0,
      playerPit: 0,
      playerStops: 0,
      playerSector: 0,
      playerInvalid: 0,
      otherPositionedCars: 0,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  const playerPos = msg.readUInt8(playerBase + posOffset);
  const playerLap = msg.readUInt8(playerBase + posOffset + 1);
  const playerPit = msg.readUInt8(playerBase + posOffset + 2);
  const playerStops = msg.readUInt8(playerBase + posOffset + 3);
  const playerSector = msg.readUInt8(playerBase + posOffset + 4);
  const playerInvalid = msg.readUInt8(playerBase + posOffset + 5);
  const playerGridPos =
    playerBase + posOffset + 11 < msg.length
      ? msg.readUInt8(playerBase + posOffset + 11)
      : 0;
  const playerDriverStatus =
    playerBase + posOffset + 12 < msg.length
      ? msg.readUInt8(playerBase + posOffset + 12)
      : 255;
  const playerResultStatus =
    playerBase + posOffset + 13 < msg.length
      ? msg.readUInt8(playerBase + posOffset + 13)
      : 255;

  if (
    playerPos < 0 ||
    playerPos > resolvedNumCars ||
    playerLap > 200 ||
    playerPit > 3 ||
    playerStops > 25 ||
    playerSector > 3 ||
    playerInvalid > 1
  ) {
    return {
      valid: false,
      reason: 'layout_unverified',
      playerPos,
      playerLap,
      playerPit,
      playerStops,
      playerSector,
      playerInvalid,
      otherPositionedCars: 0,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  const isOfficialExactLen = msg.length === officialExpectedLen;
  const expectedCarsToValidate = resolvedNumCars;

  if (expectedCarsToValidate <= playerCarIdx) {
    return {
      valid: false,
      reason: 'layout_unverified',
      playerPos,
      playerLap,
      playerPit,
      playerStops,
      playerSector,
      playerInvalid,
      otherPositionedCars: 0,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  let otherPositionedCars = 0;
  for (let c = 0; c < expectedCarsToValidate; c++) {
    const base = headerSize + c * carStride;
    if (base + carStride > msg.length || base + posOffset + 5 >= msg.length) {
      return {
        valid: false,
        reason: 'payload_truncated',
        playerPos,
        playerLap,
        playerPit,
        playerStops,
        playerSector,
        playerInvalid,
        otherPositionedCars,
        hasZeroPosStructuralCorroboration: false,
      };
    }
    const p = msg.readUInt8(base + posOffset);
    const l = msg.readUInt8(base + posOffset + 1);
    const pit = msg.readUInt8(base + posOffset + 2);
    const stops = msg.readUInt8(base + posOffset + 3);
    const sec = msg.readUInt8(base + posOffset + 4);
    const inv = msg.readUInt8(base + posOffset + 5);
    if (
      p > resolvedNumCars ||
      l > 200 ||
      pit > 3 ||
      stops > 25 ||
      sec > 3 ||
      inv > 1
    ) {
      return {
        valid: false,
        reason: 'layout_unverified',
        playerPos,
        playerLap,
        playerPit,
        playerStops,
        playerSector,
        playerInvalid,
        otherPositionedCars,
        hasZeroPosStructuralCorroboration: false,
      };
    }
    if (c !== playerCarIdx && p >= 1) {
      otherPositionedCars += 1;
    }
  }

  // P1-02 + P1-02.1: Se playerPos === 0, exigir corroboração estrutural multi-campo ou multi-carro
  // tanto antes como depois do layout lock (rejeita payloads zerados mesmo com tamanho oficial).
  const hasOfficialZeroPosCorroboration =
    playerPos >= 1 ||
    otherPositionedCars >= 1 ||
    ((playerBase + posOffset + 12 >= msg.length || playerDriverStatus <= 4) &&
      playerResultStatus >= 1 &&
      playerResultStatus <= 7 &&
      (playerLap >= 1 ||
        playerPit >= 1 ||
        (playerGridPos >= 1 && playerGridPos <= formatSpec.maxCars)));
  const hasZeroPosStructuralCorroboration = isOfficialExactLen
    ? hasOfficialZeroPosCorroboration
    : playerPos >= 1
    ? true
    : otherPositionedCars >= 2;

  if (!hasZeroPosStructuralCorroboration) {
    return {
      valid: false,
      reason: 'layout_unverified',
      playerPos,
      playerLap,
      playerPit,
      playerStops,
      playerSector,
      playerInvalid,
      otherPositionedCars,
      hasZeroPosStructuralCorroboration: false,
    };
  }

  return {
    valid: true,
    playerPos,
    playerLap,
    playerPit,
    playerStops,
    playerSector,
    playerInvalid,
    otherPositionedCars,
    hasZeroPosStructuralCorroboration: true,
  };
}

function detectLapDataLayout(
  msg: Buffer,
  formatSpec: F1UdpFormatSpec
): {
  headerSize: number;
  carStride: number;
  posOffset: number;
  playerCarIdx: number;
  numCars: number;
  trailBytes: number;
  minPacketBytes: number;
} | null {
  const candidateCarCounts = formatSpec.candidateCarCounts;
  const candidateHeaders = [formatSpec.headerSize, 28, 30, 24, 31, 32];
  const candidateTrails = [2, 0, 1, 3, 4, 6, 8];
  const priorityOffsets = [...formatSpec.lapDataPacket.priorityPosOffsets];

  // Caminho determinístico oficial: quando o comprimento coincide exatamente com o formato validado
  // (ex.: 2025 = 29 + 22*57 + 2 = 1285B; 2026 = 29 + 24*57 + 2 = 1399B), o tamanho e o formato
  // identificam deterministicamente a estrutura oficial de 57B/carro com carPosition no offset +32.
  const officialExpectedLen =
    formatSpec.headerSize +
    formatSpec.maxCars * formatSpec.lapDataPacket.officialStride +
    2;
  if (msg.length === officialExpectedLen) {
    const h = formatSpec.headerSize;
    const stride = formatSpec.lapDataPacket.officialStride;
    const off = formatSpec.lapDataPacket.officialPosOffset;
    const numCars = formatSpec.maxCars;
    const trailBytes = 2;
    const minPacketBytes = h + numCars * stride + trailBytes;
    const pIdx = msg.readUInt8(27);
    const gridValidation = validateLapDataGridStructure(
      msg,
      formatSpec,
      h,
      stride,
      off,
      pIdx,
      numCars,
      minPacketBytes
    );
    if (gridValidation.valid) {
      return {
        headerSize: h,
        carStride: stride,
        posOffset: off,
        playerCarIdx: pIdx,
        numCars,
        trailBytes,
        minPacketBytes,
      };
    }
    // Nos pacotes oficiais completos de 2023 (50B/carro, posOffset=30) e 2024/2025/2026
    // (57B/carro, posOffset=32), o tamanho e o formato identificam deterministicamente a estrutura
    // oficial — nunca permitir que uma heurística ambígua substitua o layout oficial!
    if (
      formatSpec.packetFormat === 2023 ||
      formatSpec.packetFormat === 2024 ||
      formatSpec.packetFormat === 2025 ||
      formatSpec.packetFormat === 2026
    ) {
      return null;
    }
  }

  let bestMatch: {
    headerSize: number;
    carStride: number;
    posOffset: number;
    playerCarIdx: number;
    numCars: number;
    trailBytes: number;
    minPacketBytes: number;
    score: number;
  } | null = null;

  for (const numCars of candidateCarCounts) {
    for (const h of candidateHeaders) {
      for (const trail of candidateTrails) {
        const rem = msg.length - h - trail;
        if (
          rem < numCars * formatSpec.lapDataPacket.minStride ||
          rem > numCars * formatSpec.lapDataPacket.maxStride ||
          rem % numCars !== 0
        ) {
          continue;
        }
        const stride = rem / numCars;

        let pIdx = 0;
        if (h >= 2 && msg.readUInt8(h - 2) < numCars) {
          pIdx = msg.readUInt8(h - 2);
        } else if (msg.length > 27 && msg.readUInt8(27) < numCars) {
          pIdx = msg.readUInt8(27);
        }

        const offsetsToTest: number[] = [...priorityOffsets];
        for (let off = 24; off <= stride - 6; off++) {
          if (!offsetsToTest.includes(off)) offsetsToTest.push(off);
        }

        for (const off of offsetsToTest) {
          if (off < 0 || off + 5 >= stride) continue;
          const playerBase = h + pIdx * stride;
          if (playerBase + off + 5 >= msg.length) continue;

          const playerPos = msg.readUInt8(playerBase + off);
          const playerLap = msg.readUInt8(playerBase + off + 1);
          const playerPit = msg.readUInt8(playerBase + off + 2);
          const playerStops = msg.readUInt8(playerBase + off + 3);
          const playerSector = msg.readUInt8(playerBase + off + 4);
          const playerInvalid = msg.readUInt8(playerBase + off + 5);

          // Em heurísticas de tamanho não oficial, só tolera playerPos === 0 quando alinhado
          // exatamente com os metadados oficiais de header/stride/offset/trail e corroborado por >=2 carros ativos.
          const allowHeuristicZeroPos =
            h === formatSpec.headerSize &&
            stride === formatSpec.lapDataPacket.officialStride &&
            off === formatSpec.lapDataPacket.officialPosOffset &&
            trail === 2;

          // Valida os 6 bytes consecutivos reais da estrutura LapData da EA Sports:
          // [0]=carPosition(0..numCars), [1]=currentLapNum(0..200), [2]=pitStatus(0..3),
          // [3]=numPitStops(0..25), [4]=sector(0..2), [5]=currentLapInvalid(0..1)
          if (
            (playerPos < 1 && !(allowHeuristicZeroPos && playerPos === 0)) ||
            playerPos > numCars ||
            playerLap > 200 ||
            playerPit > 3 ||
            playerStops > 25 ||
            playerSector > 2 ||
            playerInvalid > 1
          ) {
            continue;
          }

          const seenPositions = new Set<number>();
          const laps: number[] = [];
          let validGrid = true;
          let activeCars = 0;
          let maxPosSeen = 0;

          for (let c = 0; c < numCars; c++) {
            const base = h + c * stride;
            if (base + off + 5 >= msg.length) break;
            const p = msg.readUInt8(base + off);
            const l = msg.readUInt8(base + off + 1);
            const pit = msg.readUInt8(base + off + 2);
            const sec = msg.readUInt8(base + off + 4);
            const inv = msg.readUInt8(base + off + 5);

            if (p === 0) continue;
            if (
              p > numCars ||
              pit > 3 ||
              sec > 3 ||
              inv > 1 ||
              seenPositions.has(p)
            ) {
              validGrid = false;
              break;
            }
            seenPositions.add(p);
            if (p > maxPosSeen) maxPosSeen = p;
            if (l <= 200) laps.push(l);
            activeCars++;
          }

          if (!validGrid || activeCars < (playerPos === 0 ? 2 : 1)) continue;

          let score = activeCars * 15;
          if (seenPositions.has(1)) score += 25;
          if (activeCars >= 10 && maxPosSeen === activeCars) score += 30;
          if (h === formatSpec.headerSize) score += 25;
          if (trail === 2) score += 25;
          if (off === formatSpec.lapDataPacket.officialPosOffset) score += 60;
          else if (off >= 30 && off <= 35) score += 15;
          if (numCars === formatSpec.maxCars) score += 30;
          if (stride === formatSpec.lapDataPacket.officialStride) score += 25;

          if (laps.length >= 2) {
            const minLap = Math.min(...laps);
            const maxLap = Math.max(...laps);
            if (maxLap - minLap <= 2) score += 30;
          }

          if (!bestMatch || score > bestMatch.score) {
            bestMatch = {
              headerSize: h,
              carStride: stride,
              posOffset: off,
              playerCarIdx: pIdx,
              numCars,
              trailBytes: trail,
              minPacketBytes: h + numCars * stride + trail,
              score,
            };
          }
        }
      }
    }
  }

  // Fallback direto para a geometria oficial do PacketLapData (ID=2) do formato validado
  if (
    !bestMatch &&
    msg.length >=
      formatSpec.headerSize + 20 * formatSpec.lapDataPacket.minStride
  ) {
    const h = formatSpec.headerSize;
    let numCars = formatSpec.maxCars;
    let trailBytes = 0;
    for (const candidateCars of formatSpec.candidateCarCounts) {
      if ((msg.length - h - 2) % candidateCars === 0) {
        numCars = candidateCars;
        trailBytes = 2;
        break;
      }
    }
    const stride = Math.floor((msg.length - h) / numCars);
    if (
      stride >= formatSpec.lapDataPacket.minStride &&
      stride <= formatSpec.lapDataPacket.maxStride
    ) {
      const pIdx = msg.readUInt8(27) < numCars ? msg.readUInt8(27) : 0;
      const playerBase = h + pIdx * stride;
      const minPacketBytes = h + numCars * stride + trailBytes;

      for (const off of formatSpec.lapDataPacket.priorityPosOffsets) {
        if (playerBase + off + 5 < msg.length) {
          const pos = msg.readUInt8(playerBase + off);
          const pit = msg.readUInt8(playerBase + off + 2);
          const sec = msg.readUInt8(playerBase + off + 4);
          const inv = msg.readUInt8(playerBase + off + 5);
          if (pos >= 1 && pos <= numCars && pit <= 2 && sec <= 2 && inv <= 1) {
            return {
              headerSize: h,
              carStride: stride,
              posOffset: off,
              playerCarIdx: pIdx,
              numCars,
              trailBytes,
              minPacketBytes,
            };
          }
        }
      }
    }
  }

  return bestMatch;
}

/**
 * Invalida exclusivamente os dados voláteis associados ao carro anterior quando
 * `playerCarIndex` muda dentro da mesma sessão, preservando o estado de sessão
 * (Packet 1: meteorologia, totalLaps, safetyCarStatus, sessionUID) e preferências.
 */
export function invalidateF1PlayerCarTelemetryState(
  nextPlayerCarIndex = -1
): void {
  resetF1TrackMapState('player_car_changed');
  clearF1EventDeduplicationTables();
  f1TelemetryState.playerCarIndex = nextPlayerCarIndex;
  f1TelemetryState.hasLapPacket = false;
  f1TelemetryState.hasCarTelemetryPacket = false;
  f1TelemetryState.hasCarStatusPacket = false;
  f1TelemetryState.hasCarDamagePacket = false;
  f1TelemetryState.carStatusInvalidatedByFlashback = false;
  f1TelemetryState.carStatusFieldValidity =
    createInitialF1CarStatusFieldValidity();
  f1TelemetryState.carDamageInvalidatedByFlashback = false;
  f1TelemetryState.carDamageFullLayoutAvailable = false;
  f1TelemetryState.lastLapPacketAtMs = 0;
  f1TelemetryState.lastCarTelemetryPacketAtMs = 0;
  f1TelemetryState.lastCarStatusPacketAtMs = 0;
  f1TelemetryState.lastCarDamagePacketAtMs = 0;
  delete f1TelemetryState.packetReceivedAtMs[2];
  delete f1TelemetryState.packetReceivedAtMs[6];
  delete f1TelemetryState.packetReceivedAtMs[7];
  delete f1TelemetryState.packetReceivedAtMs[10];

  f1TelemetryState.playerMotion = null;
  f1TelemetryState.position = 0;
  clearF1TrackedPositionAlerts(true);
  f1TelemetryState.candidatePosition = 0;
  f1TelemetryState.candidatePositionSinceMs = 0;
  f1TelemetryState.lastPositionLockContext = 'player_change';
  f1TelemetryState.currentLap = 0;
  f1TelemetryState.pitStatus = 0;
  f1TelemetryState.gridPosition = 0;
  f1TelemetryState.numPitStops = 0;
  f1TelemetryState.playerResultStatus = 0;
  f1TelemetryState.speedKmh = 0;
  f1TelemetryState.throttle = null;
  f1TelemetryState.brake = null;
  f1TelemetryState.steer = null;
  f1TelemetryState.gear = 0;
  f1TelemetryState.engineRpm = 0;
  f1TelemetryState.drsActive = false;
  f1TelemetryState.drsAllowed = false;
  f1TelemetryState.gapToCarAheadSec = 0;
  f1TelemetryState.gapToCarBehindSec = 0;
  f1TelemetryState.gapToCarAheadExactSec = null;
  f1TelemetryState.gapToCarBehindExactSec = null;
  f1TelemetryState.gapToRaceLeaderExactSec = null;
  f1TelemetryState.lastValidGapAheadAtMs = 0;
  f1TelemetryState.lastValidGapBehindAtMs = 0;
  f1TelemetryState.lastValidGapLeaderAtMs = 0;
  f1TelemetryState.lastLapGapAheadSec = 0;
  f1TelemetryState.lastLapGapBehindSec = 0;
  f1TelemetryState.paceDeltaAheadSec = 0;
  f1TelemetryState.paceDeltaBehindSec = 0;
  f1TelemetryState.penaltiesSec = 0;
  f1TelemetryState.cornerWarnings = 0;
  f1TelemetryState.currentLapInvalid = 0;
  f1TelemetryState.totalWarnings = 0;
  f1TelemetryState.unservedDriveThroughPens = 0;
  f1TelemetryState.unservedStopGoPens = 0;
  f1TelemetryState.pitStopShouldServePen = 0;
  f1TelemetryState.playerPenaltiesAvailable = false;
  f1TelemetryState.playerPenaltiesComplete = false;
  f1TelemetryState.playerPenaltiesSec = null;
  f1TelemetryState.playerTotalWarnings = null;
  f1TelemetryState.playerCornerWarnings = null;
  f1TelemetryState.playerUnservedDriveThroughPens = null;
  f1TelemetryState.playerUnservedStopGoPens = null;
  f1TelemetryState.playerPitStopShouldServePen = null;
  f1TelemetryState.lastServedStopGoTimeSec = 0;
  f1TelemetryState.lastDriveThroughServedAtMs = 0;
  f1TelemetryState.lastStopGoServedAtMs = 0;
  f1TelemetryState.lastPenaltyRecord = null;
  f1TelemetryState.penaltyHistory = [];
  f1TelemetryState.vehicleFiaFlags = null;
  f1TelemetryState.vehicleRedFlagObserved = false;
  f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
  f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
  f1TelemetryState.vehicleRedFlagContradictionPending = false;
  f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
  f1TelemetryState.restartReconcileVehicleGreenCount = 0;
  f1TelemetryState.restartReconcileLastCarStatusOverallFrame = null;
  f1TelemetryState.restartReconcileObservedPitDuringPending = false;
  f1TelemetryState.safetyCarDeltaSec = null;
  f1TelemetryState.mechanicalUrgencyLevel = 'normal';

  f1TelemetryState.fuelInTankKg = 0;
  f1TelemetryState.fuelRemainingLaps = 0;
  f1TelemetryState.fuelMix = 0;
  f1TelemetryState.ersBatteryPct = 0;
  f1TelemetryState.ersDeployMode = 0;
  f1TelemetryState.visualTyreCompound = '';
  f1TelemetryState.visualTyreLabelPt = '';
  f1TelemetryState.tyresAgeLaps = 0;

  f1TelemetryState.tyresWear = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.maxTyreWear = 0;
  f1TelemetryState.mostWornTyreLabelPt = '';
  f1TelemetryState.tyresDamage = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.brakesDamage = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyreBlisters = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.frontLeftWingDamage = 0;
  f1TelemetryState.frontRightWingDamage = 0;
  f1TelemetryState.rearWingDamage = 0;
  f1TelemetryState.floorDamage = 0;
  f1TelemetryState.diffuserDamage = 0;
  f1TelemetryState.sidepodDamage = 0;
  f1TelemetryState.drsFault = 0;
  f1TelemetryState.ersFault = 0;
  f1TelemetryState.gearBoxDamage = 0;
  f1TelemetryState.engineDamage = 0;
  f1TelemetryState.engineMGUHWear = 0;
  f1TelemetryState.engineESWear = 0;
  f1TelemetryState.engineCEWear = 0;
  f1TelemetryState.engineICEWear = 0;
  f1TelemetryState.engineMGUKWear = 0;
  f1TelemetryState.engineTCWear = 0;
  f1TelemetryState.engineBlown = 0;
  f1TelemetryState.engineSeized = 0;
  f1TelemetryState.lastDamageSnapshot = null;
  f1TelemetryState.pendingCollisionInspection = null;
  f1TelemetryState.lastResolvedCollisionInspection = null;
  f1TelemetryState.lastWarnedDamageByComponent = {};
  f1TelemetryState.lastWarnedDamageAtMsByComponent = {};

  f1TelemetryState.brakesTempC = null;
  f1TelemetryState.tyresSurfaceTempC = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyresInnerTempC = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyresPressurePsi = null;
  f1TelemetryState.engineTempC = 0;

  f1TelemetryState.warnedTyreWear50 = false;
  f1TelemetryState.warnedTyreWear70 = false;
  f1TelemetryState.warnedLowFuel = false;
  f1TelemetryState.warnedLowErs = false;
  f1TelemetryState.warnedFullErs = false;
  f1TelemetryState.lastWarnedFrontWingDamage = 0;
  f1TelemetryState.lastWarnedRearWingDamage = 0;
  f1TelemetryState.lastLapSummaryLap = 0;
  maxLapSummarizedInSession = 0;
  f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(f1TelemetryState);
}

/**
 * Invalida o estado dependente do layout quando o `packetFormat` muda,
 * reconstruindo a validação do layout para o novo formato.
 */
export function invalidateF1FormatDependentState(nextFormat = 0): void {
  resetF1TrackMapState('format_changed');
  f1TelemetryState.lockedPacketFormat = nextFormat;
  f1TelemetryState.lockedHeaderSize = -1;
  f1TelemetryState.lockedCarStride = -1;
  f1TelemetryState.lockedPosOffset = -1;
  f1TelemetryState.lockedLapNumCars = -1;
  f1TelemetryState.lockedLapTrailBytes = -1;
  f1TelemetryState.lockedLapMinBytes = -1;
  f1TelemetryState.hasLoggedLapPacket = false;
  f1TelemetryState.hasMotionPacket = false;
  f1TelemetryState.hasParticipantsPacket = false;
  f1TelemetryState.lastMotionPacketAtMs = 0;
  f1TelemetryState.lastParticipantsPacketAtMs = 0;
  f1TelemetryState.carMotionByIndex = {};
  f1TelemetryState.carParticipantsByIndex = {};
  f1TelemetryState.carLapDataByIndex = {};
  f1TelemetryState.carStatusBriefByIndex = {};
  f1TelemetryState.numActiveCars = null;
  f1TelemetryState.numRedFlags = null;
  f1TelemetryState.redFlagCounterRecalibrationPending = false;
  f1TelemetryState.rdflPendingCounterFloor = null;
  f1TelemetryState.rdflEndedAtOverallFrame = null;
  f1TelemetryState.lastOverallFrameByPacketId = {};
  f1TelemetryState.lastFrameByPacketId = {};
  invalidateF1PlayerCarTelemetryState(f1TelemetryState.playerCarIndex);
}

/**
 * Limpa integralmente os dados voláteis da sessão anterior, caches de comparação
 * de posição/ritmo, histórico de pacotes por tipo, alertas pendentes, cooldowns
 * e dados de carro/pneus, preservando as preferências do utilizador (`alertsEnabled`, `raceEngineerMode`),
 * o resumo da última corrida concluída (`lastCompletedRaceSummary`) e o contador monotónico `radioQueueEpoch`.
 */
export function resetF1SessionTelemetryState(): void {
  resetF1TrackMapState('session_reset');
  clearF1PendingVoiceAlerts('session_reset', false);
  clearF1EventDeduplicationTables();
  clearF1ConversationContext('session_reset');
  resetOpponentWatchesForSessionChange('session_reset');
  resetStintAdvisorForSessionChange('session_reset');
  resetRadioArbiterState('session_reset');
  lastPoppedVoiceAlertMeta = null;
  activeSessionUidBigInt = null;
  f1TelemetryState.lastPacketAtMs = 0;
  f1TelemetryState.lockedPacketFormat = 0;
  f1TelemetryState.sessionUID = '';
  f1TelemetryState.sessionTime = 0;
  f1TelemetryState.frameIdentifier = 0;
  f1TelemetryState.overallFrameIdentifier = 0;
  f1TelemetryState.playerCarIndex = -1;
  f1TelemetryState.secondaryPlayerCarIndex = 255;

  f1TelemetryState.sessionLifecycleState = 'INACTIVE';
  f1TelemetryState.hasEventPacket = false;
  f1TelemetryState.hasFinalClassificationPacket = false;
  f1TelemetryState.lastEventPacketAtMs = 0;
  f1TelemetryState.lastFinalClassificationPacketAtMs = 0;
  f1TelemetryState.lastEventStringCode = '';
  f1TelemetryState.chequeredFlagAtMs = 0;
  f1TelemetryState.playerFinishedAtMs = 0;
  f1TelemetryState.sessionEndedAtMs = 0;
  f1TelemetryState.lastPlayerActiveAtMs = 0;
  f1TelemetryState.raceWinnerVehicleIdx = -1;
  f1TelemetryState.playerResultStatus = 0;
  f1TelemetryState.gridPosition = 0;
  f1TelemetryState.numPitStops = 0;
  f1TelemetryState.terminalCalloutEmitted = false;
  f1TelemetryState.finalClassification = null;
  lastReconciledEffectiveCombatAuthorized = null;
  lastReconciledDrsOffensiveAuthorized = null;
  lastReconciledErsOffensiveAuthorized = null;

  f1TelemetryState.hasMotionPacket = false;
  f1TelemetryState.hasSessionPacket = false;
  f1TelemetryState.hasLapPacket = false;
  f1TelemetryState.hasParticipantsPacket = false;
  f1TelemetryState.hasCarTelemetryPacket = false;
  f1TelemetryState.hasCarStatusPacket = false;
  f1TelemetryState.hasCarDamagePacket = false;

  f1TelemetryState.lastMotionPacketAtMs = 0;
  f1TelemetryState.lastSessionPacketAtMs = 0;
  f1TelemetryState.lastLapPacketAtMs = 0;
  f1TelemetryState.lastParticipantsPacketAtMs = 0;
  f1TelemetryState.lastCarTelemetryPacketAtMs = 0;
  f1TelemetryState.lastCarStatusPacketAtMs = 0;
  f1TelemetryState.lastCarDamagePacketAtMs = 0;
  f1TelemetryState.packetReceivedAtMs = {};

  f1TelemetryState.lastOverallFrameByPacketId = {};
  f1TelemetryState.lastFrameByPacketId = {};
  f1TelemetryState.snapshotGeneration += 1;
  resetF1TelemetryDiagnosticsForSession();

  f1TelemetryState.trackLength = null;
  f1TelemetryState.sessionType = null;
  f1TelemetryState.trackId = null;
  f1TelemetryState.numActiveCars = null;
  f1TelemetryState.playerMotion = null;
  f1TelemetryState.carMotionByIndex = {};
  f1TelemetryState.carParticipantsByIndex = {};
  f1TelemetryState.carLapDataByIndex = {};
  f1TelemetryState.carStatusBriefByIndex = {};

  f1TelemetryState.position = 0;
  clearF1TrackedPositionAlerts(true);
  f1TelemetryState.candidatePosition = 0;
  f1TelemetryState.candidatePositionSinceMs = 0;
  f1TelemetryState.hasAnnouncedSessionRadioLock = false;
  f1TelemetryState.lastPositionLockContext = 'initial';
  f1TelemetryState.currentLap = 0;
  f1TelemetryState.totalLaps = 0;
  f1TelemetryState.pitStatus = 0;
  f1TelemetryState.speedKmh = 0;
  f1TelemetryState.throttle = null;
  f1TelemetryState.brake = null;
  f1TelemetryState.steer = null;
  f1TelemetryState.gear = 0;
  f1TelemetryState.engineRpm = 0;
  f1TelemetryState.drsActive = false;
  f1TelemetryState.drsAllowed = false;
  f1TelemetryState.gapToCarAheadSec = 0;
  f1TelemetryState.gapToCarBehindSec = 0;
  f1TelemetryState.gapToCarAheadExactSec = null;
  f1TelemetryState.gapToCarBehindExactSec = null;
  f1TelemetryState.gapToRaceLeaderExactSec = null;
  f1TelemetryState.lastValidGapAheadAtMs = 0;
  f1TelemetryState.lastValidGapBehindAtMs = 0;
  f1TelemetryState.lastValidGapLeaderAtMs = 0;
  f1TelemetryState.lastLapGapAheadSec = 0;
  f1TelemetryState.lastLapGapBehindSec = 0;
  f1TelemetryState.paceDeltaAheadSec = 0;
  f1TelemetryState.paceDeltaBehindSec = 0;
  f1TelemetryState.penaltiesSec = 0;
  f1TelemetryState.cornerWarnings = 0;
  f1TelemetryState.currentLapInvalid = 0;
  f1TelemetryState.totalWarnings = 0;
  f1TelemetryState.unservedDriveThroughPens = 0;
  f1TelemetryState.unservedStopGoPens = 0;
  f1TelemetryState.pitStopShouldServePen = 0;
  f1TelemetryState.playerPenaltiesAvailable = false;
  f1TelemetryState.playerPenaltiesComplete = false;
  f1TelemetryState.playerPenaltiesSec = null;
  f1TelemetryState.playerTotalWarnings = null;
  f1TelemetryState.playerCornerWarnings = null;
  f1TelemetryState.playerUnservedDriveThroughPens = null;
  f1TelemetryState.playerUnservedStopGoPens = null;
  f1TelemetryState.playerPitStopShouldServePen = null;
  f1TelemetryState.lastServedStopGoTimeSec = 0;
  f1TelemetryState.lastDriveThroughServedAtMs = 0;
  f1TelemetryState.lastStopGoServedAtMs = 0;
  f1TelemetryState.lastPenaltyRecord = null;
  f1TelemetryState.penaltyHistory = [];
  f1TelemetryState.safetyCarStatus = 0;
  f1TelemetryState.numMarshalZones = 0;
  f1TelemetryState.marshalZones = [];
  f1TelemetryState.numRedFlags = null;
  f1TelemetryState.redFlagCounterRecalibrationPending = false;
  f1TelemetryState.rdflPendingCounterFloor = null;
  f1TelemetryState.rdflEndedAtOverallFrame = null;
  f1TelemetryState.redFlagActive = false;
  f1TelemetryState.redFlagActivatedAtFrame = null;
  f1TelemetryState.redFlagActivatedAtOverallFrame = null;
  f1TelemetryState.scarSafetyCarType = null;
  f1TelemetryState.scarEventType = null;
  f1TelemetryState.scarLastOverallFrame = null;
  f1TelemetryState.scarLastFrameIdentifier = null;
  f1TelemetryState.scarLastAtMs = 0;
  f1TelemetryState.scarContradictionActive = false;
  f1TelemetryState.scarResumeSupersededByNewNeutralization = false;
  f1TelemetryState.sessionPacketConfirmedNeutralization = false;
  f1TelemetryState.lastActiveScOverallFrame = null;
  f1TelemetryState.postScarResumeLagScType = null;
  f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
  f1TelemetryState.postScarResumeLagFirstAtMs = 0;
  f1TelemetryState.restartPending = false;
  f1TelemetryState.restartPendingSinceLap = 0;
  f1TelemetryState.restartPendingSinceLapDist = null;
  f1TelemetryState.restartPendingSinceFrame = null;
  f1TelemetryState.restartPendingSinceOverallFrame = null;
  f1TelemetryState.restartPendingSinceMs = 0;
  f1TelemetryState.lastConfirmedRestartAtMs = 0;
  f1TelemetryState.restartConfirmedByReconciliation = false;
  f1TelemetryState.restartConfirmedOrigin = null;
  f1TelemetryState.restartConfirmedOverallFrame = null;
  f1TelemetryState.lastRestartCompletedOverallFrame = null;
  f1TelemetryState.restartConfirmedAtMs = 0;
  f1TelemetryState.restartReconcilePendingOrigin = null;
  f1TelemetryState.restartReconcileAnchorOverallFrame = null;
  resetF1RestartReconciliationCounters(f1TelemetryState);
  f1TelemetryState.raceStateInvalidatedByFlashback = false;
  f1TelemetryState.lapDataInvalidatedByFlashback = false;
  f1TelemetryState.carStatusInvalidatedByFlashback = false;
  f1TelemetryState.carDamageInvalidatedByFlashback = false;
  f1TelemetryState.carDamageFullLayoutAvailable = false;
  f1TelemetryState.lastFlashbackOverallFrame = null;
  f1TelemetryState.vehicleFiaFlags = null;
  f1TelemetryState.vehicleFiaFlagsLastFrame = null;
  f1TelemetryState.vehicleFiaFlagsLastOverallFrame = null;
  f1TelemetryState.vehicleFiaFlagsSessionUID = '';
  f1TelemetryState.vehicleRedFlagObserved = false;
  f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
  f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
  f1TelemetryState.vehicleRedFlagContradictionPending = false;
  f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
  f1TelemetryState.safetyCarDeltaSec = null;
  f1TelemetryState.mechanicalUrgencyLevel = 'normal';
  f1TelemetryState.weatherStatus = 0;
  f1TelemetryState.trackTempC = 0;
  f1TelemetryState.airTempC = 0;
  f1TelemetryState.urgencyLevel = 'calm';

  f1TelemetryState.carStatusFieldValidity =
    createInitialF1CarStatusFieldValidity();
  f1TelemetryState.fuelInTankKg = 0;
  f1TelemetryState.fuelRemainingLaps = 0;
  f1TelemetryState.fuelMix = 0;
  f1TelemetryState.ersBatteryPct = 0;
  f1TelemetryState.ersDeployMode = 0;
  f1TelemetryState.visualTyreCompound = '';
  f1TelemetryState.visualTyreLabelPt = '';
  f1TelemetryState.tyresAgeLaps = 0;

  f1TelemetryState.tyresWear = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.maxTyreWear = 0;
  f1TelemetryState.mostWornTyreLabelPt = '';
  f1TelemetryState.tyresDamage = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.brakesDamage = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyreBlisters = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.frontLeftWingDamage = 0;
  f1TelemetryState.frontRightWingDamage = 0;
  f1TelemetryState.rearWingDamage = 0;
  f1TelemetryState.floorDamage = 0;
  f1TelemetryState.diffuserDamage = 0;
  f1TelemetryState.sidepodDamage = 0;
  f1TelemetryState.drsFault = 0;
  f1TelemetryState.ersFault = 0;
  f1TelemetryState.gearBoxDamage = 0;
  f1TelemetryState.engineDamage = 0;
  f1TelemetryState.engineMGUHWear = 0;
  f1TelemetryState.engineESWear = 0;
  f1TelemetryState.engineCEWear = 0;
  f1TelemetryState.engineICEWear = 0;
  f1TelemetryState.engineMGUKWear = 0;
  f1TelemetryState.engineTCWear = 0;
  f1TelemetryState.engineBlown = 0;
  f1TelemetryState.engineSeized = 0;
  f1TelemetryState.lastDamageSnapshot = null;
  f1TelemetryState.pendingCollisionInspection = null;
  f1TelemetryState.lastResolvedCollisionInspection = null;
  f1TelemetryState.lastWarnedDamageByComponent = {};
  f1TelemetryState.lastWarnedDamageAtMsByComponent = {};

  f1TelemetryState.brakesTempC = null;
  f1TelemetryState.tyresSurfaceTempC = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyresInnerTempC = { rl: 0, rr: 0, fl: 0, fr: 0 };
  f1TelemetryState.tyresPressurePsi = null;
  f1TelemetryState.engineTempC = 0;

  f1TelemetryState.lastAlertAtMs = 0;
  f1TelemetryState.lastDrsAlertAtMs = 0;
  f1TelemetryState.lastDrsDefenseAlertAtMs = 0;
  f1TelemetryState.lastErsAlertAtMs = 0;
  f1TelemetryState.warnedTyreWear50 = false;
  f1TelemetryState.warnedTyreWear70 = false;
  f1TelemetryState.warnedLowFuel = false;
  f1TelemetryState.warnedLowErs = false;
  f1TelemetryState.warnedFullErs = false;
  f1TelemetryState.lastWarnedFrontWingDamage = 0;
  f1TelemetryState.lastWarnedRearWingDamage = 0;
  f1TelemetryState.lastLapSummaryLap = 0;
  maxLapSummarizedInSession = 0;
  f1TelemetryState.lastRadioVariantByCategory = {};
  f1TelemetryState.lastSpokenVariantTextByCategory = {};
  f1TelemetryState.lockedHeaderSize = -1;
  f1TelemetryState.lockedCarStride = -1;
  f1TelemetryState.lockedPosOffset = -1;
  f1TelemetryState.lockedLapNumCars = -1;
  f1TelemetryState.lockedLapTrailBytes = -1;
  f1TelemetryState.lockedLapMinBytes = -1;
  f1TelemetryState.hasLoggedLapPacket = false;

  f1TelemetryState.pendingVoiceAlerts = [];
  f1TelemetryState.lastEnqueuedAlertText = '';
  f1TelemetryState.lastEnqueuedAlertAtMs = 0;
  f1TelemetryState.lastEnqueuedAlertCategory = null;
}

function tryIngestF1TrackMapFromLiveState(nowMs: number): void {
  if (f1TelemetryState.packetFormat !== 2026) return;
  const pIdx = f1TelemetryState.playerCarIndex;
  if (pIdx < 0 || pIdx >= 24) return;
  const motion = f1TelemetryState.carMotionByIndex[pIdx];
  const lap = f1TelemetryState.carLapDataByIndex[pIdx];
  if (!motion || !lap) return;
  ingestF1TrackMapSample({
    packetFormat: f1TelemetryState.packetFormat,
    sessionUID: f1TelemetryState.sessionUID,
    trackId: f1TelemetryState.trackId,
    trackLength: f1TelemetryState.trackLength,
    sessionType: f1TelemetryState.sessionType,
    playerCarIndex: pIdx,
    motion,
    lap,
    nowMs,
  });
}

/**
 * Processador determinístico e auditável de pacotes binários UDP F1 (2023, 2024, 2025 e 2026).
 * Chamado diretamente pelo socket UDP 20777 e pela bateria de testes simulados.
 */
export function processF1UdpPacketBuffer(
  msg: Buffer,
  nowMs = Date.now()
): F1PacketProcessOutcome {
  const prevRcState = evaluateF1RaceControlState(f1TelemetryState, nowMs);
  const outcome = processF1UdpPacketBufferInternal(msg, nowMs);
  if (outcome.accepted) {
    f1TelemetryState.snapshotGeneration += 1;
    const nextRcState = evaluateF1RaceControlState(f1TelemetryState, nowMs);
    if (
      nextRcState !== prevRcState &&
      lastTrackedRaceControlState !== nextRcState
    ) {
      const reasonSuffix =
        outcome.packetId === 3 && f1TelemetryState.lastEventStringCode
          ? `event_${f1TelemetryState.lastEventStringCode}`
          : `packet_${outcome.packetId ?? 'unknown'}`;
      recordF1RaceControlTransition(
        prevRcState,
        nextRcState,
        reasonSuffix,
        f1TelemetryState.restartConfirmedOrigin,
        f1TelemetryState.frameIdentifier,
        f1TelemetryState.overallFrameIdentifier,
        nowMs
      );
    }
  } else {
    recordF1PacketDrop(outcome.packetId, outcome.reason);
  }
  return outcome;
}

function processF1UdpPacketBufferInternal(
  msg: Buffer,
  nowMs = Date.now()
): F1PacketProcessOutcome {
  evaluateF1TerminalSessionFallback(nowMs);
  evaluateF1PendingCollisionInspection(nowMs);
  reconcileF1CombatAlertExpiration(nowMs);

  const headerValidation = parseAndValidateF1PacketHeader(msg);
  if (
    !headerValidation.ok ||
    !headerValidation.header ||
    !headerValidation.formatSpec
  ) {
    return {
      accepted: false,
      reason: headerValidation.reason,
      packetId:
        Buffer.isBuffer(msg) && msg.length >= 7 ? msg.readUInt8(6) : null,
      packetFormat:
        Buffer.isBuffer(msg) && msg.length >= 2 ? msg.readUInt16LE(0) : null,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered: false,
      playerCarChanged: false,
      formatChanged: false,
      flashbackDetected: false,
    };
  }

  const { header, formatSpec } = headerValidation;
  const { packetFormat, packetId } = header;

  // Validação estrutural de comprimento por tipo de pacote ANTES de mutar histórico de frames ou sessão
  if (packetId === 0) {
    const expectedMotionSize = formatSpec.motionPacket.officialPacketSize;
    if (msg.length < expectedMotionSize) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== expectedMotionSize) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 1) {
    if (msg.length < formatSpec.sessionPacket.minLength) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 4) {
    if (formatSpec.participantsPacket.supported) {
      const expectedParticipantsSize =
        formatSpec.participantsPacket.officialPacketSize;
      if (msg.length < expectedParticipantsSize) {
        return {
          accepted: false,
          reason: 'payload_truncated',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered: false,
          playerCarChanged: false,
          formatChanged: false,
          flashbackDetected: false,
        };
      }
      if (msg.length !== expectedParticipantsSize) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered: false,
          playerCarChanged: false,
          formatChanged: false,
          flashbackDetected: false,
        };
      }
      const numActiveCars = msg.readUInt8(
        formatSpec.participantsPacket.numActiveCarsOffset
      );
      if (numActiveCars > formatSpec.maxCars) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered: false,
          playerCarChanged: false,
          formatChanged: false,
          flashbackDetected: false,
        };
      }
    }
  } else if (packetId === 2) {
    if (
      msg.length <
      formatSpec.headerSize + 20 * formatSpec.lapDataPacket.minStride
    ) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 3) {
    if (msg.length < F1_EVENT_PACKET_SIZE_BYTES) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== F1_EVENT_PACKET_SIZE_BYTES) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 6) {
    const expectedCarTelemetrySize =
      formatSpec.carTelemetryPacket.officialPacketSize;
    if (msg.length < expectedCarTelemetrySize) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== expectedCarTelemetrySize) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 7) {
    const expectedCarStatusSize = formatSpec.carStatusPacket.officialPacketSize;
    if (msg.length < expectedCarStatusSize) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== expectedCarStatusSize) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 8) {
    const expectedFinalClassSize =
      formatSpec.headerSize +
      1 +
      formatSpec.maxCars * F1_FINAL_CLASSIFICATION_STRIDE_BYTES;
    if (msg.length < expectedFinalClassSize) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== expectedFinalClassSize) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    const numCarsInClass = msg.readUInt8(29);
    if (numCarsInClass < 1 || numCarsInClass > formatSpec.maxCars) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  } else if (packetId === 10) {
    const expectedOfficialDamageSize =
      formatSpec.headerSize +
      formatSpec.maxCars * formatSpec.carDamagePacket.officialStride;
    if (msg.length < expectedOfficialDamageSize) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
    if (msg.length !== expectedOfficialDamageSize) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered: false,
        playerCarChanged: false,
        formatChanged: false,
        flashbackDetected: false,
      };
    }
  }

  let sessionResetTriggered = false;
  let playerCarChanged = false;
  let formatChanged = false;
  let flashbackDetected = false;
  const prevLockedFormat = f1TelemetryState.lockedPacketFormat;

  // 1. Deteção de mudança de sessão por sessionUID (uint64 lossless) ou inatividade > 20s
  const incomingUid = header.sessionUidBigInt;
  if (incomingUid !== 0n) {
    if (
      activeSessionUidBigInt !== null &&
      activeSessionUidBigInt !== 0n &&
      incomingUid !== activeSessionUidBigInt
    ) {
      resetF1SessionTelemetryState();
      sessionResetTriggered = true;
    } else if (
      f1TelemetryState.lastPacketAtMs > 0 &&
      nowMs - f1TelemetryState.lastPacketAtMs > 20000 &&
      activeSessionUidBigInt === null
    ) {
      resetF1SessionTelemetryState();
      sessionResetTriggered = true;
    }
    activeSessionUidBigInt = incomingUid;
    f1TelemetryState.sessionUID = header.sessionUID;
  } else {
    // sessionUID ausente ou zero (0n): NUNCA provoca resets repetidos!
    if (
      f1TelemetryState.lastPacketAtMs > 0 &&
      nowMs - f1TelemetryState.lastPacketAtMs > 20000
    ) {
      resetF1SessionTelemetryState();
      sessionResetTriggered = true;
    }
    if (activeSessionUidBigInt === null) {
      activeSessionUidBigInt = 0n;
    }
    if (!f1TelemetryState.sessionUID) {
      f1TelemetryState.sessionUID = '0';
    }
  }

  // 2. Deteção de mudança de packetFormat -> invalida estado dependente do formato e reconstrói layout
  if (prevLockedFormat !== 0 && packetFormat !== prevLockedFormat) {
    invalidateF1FormatDependentState(packetFormat);
    formatChanged = true;
  } else if (f1TelemetryState.lockedPacketFormat === 0) {
    f1TelemetryState.lockedPacketFormat = packetFormat;
  }

  // Rejeição antecipada de Packet 2 truncado após bloqueio de layout da sessão/formato atual,
  // antes de mutar playerCarIndex, ordenação de frames ou deduplicação de Flashback.
  if (
    packetId === 2 &&
    f1TelemetryState.lockedLapMinBytes > 0 &&
    msg.length < f1TelemetryState.lockedLapMinBytes
  ) {
    return {
      accepted: false,
      reason: 'payload_truncated',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged: false,
      formatChanged,
      flashbackDetected: false,
    };
  }

  // 3. Deteção de mudança de playerCarIndex -> invalida dados associados ao carro anterior
  if (
    f1TelemetryState.playerCarIndex >= 0 &&
    header.playerCarIndex !== f1TelemetryState.playerCarIndex
  ) {
    invalidateF1PlayerCarTelemetryState(header.playerCarIndex);
    playerCarChanged = true;
  }

  // 4. Ordenação e frescura por packetId usando overallFrameIdentifier (com suporte a Flashbacks e rollover uint32)
  // HF-2026-RC (A): Packet 3 (Event) utiliza deduplicação composta por (sessionUID, overallFrameIdentifier,
  // eventCode, payload relevante) e ordenação causal por família de eventos, permitindo múltiplos eventos
  // distintos no mesmo frame (ex.: SCAR(2)+SCAR(3), RTMT+SCAR(3), DRSE+SCAR(3), PENA+SCAR(3)) enquanto
  // rejeita duplicados idênticos (`duplicate_frame`) e eventos atrasados/regressivos (`out_of_order_frame`).
  let packet3EventCodePreparsed: string | null = null;
  let packet3PayloadHexPreparsed = '';
  let packet3CausalFamilyPreparsed = '';

  if (packetId === 3) {
    for (let i = 29; i < 33; i++) {
      const ch = msg.readUInt8(i);
      if (ch < 0x20 || ch > 0x7e) {
        recordF1RaceControlRejectedEvent({
          packetId: 3,
          eventCode: null,
          reason: 'layout_unverified',
          overallFrameIdentifier: header.overallFrameIdentifier,
          frameIdentifier: header.frameIdentifier,
          atMs: nowMs,
        });
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected: false,
        };
      }
    }

    const eventCode = msg.toString('ascii', 29, 33);
    const payloadHex = extractF1Packet3RelevantPayloadHex(
      eventCode,
      msg,
      packetFormat
    );
    const causalFamily = resolveF1Packet3CausalFamily(eventCode);
    packet3EventCodePreparsed = eventCode;
    packet3PayloadHexPreparsed = payloadHex;
    packet3CausalFamilyPreparsed = causalFamily;

    const isExactPacket3Duplicate = packet3EventDedupTable.some(
      (entry) =>
        entry.sessionUID === f1TelemetryState.sessionUID &&
        entry.overallFrameIdentifier === header.overallFrameIdentifier &&
        entry.eventCode === eventCode &&
        entry.payloadHex === payloadHex
    );
    if (isExactPacket3Duplicate) {
      recordF1RaceControlRejectedEvent({
        packetId: 3,
        eventCode,
        reason: 'duplicate_frame',
        overallFrameIdentifier: header.overallFrameIdentifier,
        frameIdentifier: header.frameIdentifier,
        atMs: nowMs,
      });
      return {
        accepted: false,
        reason: 'duplicate_frame',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected: false,
      };
    }

    const familyPrevOverall = packet3CausalLastOverallByFamily[causalFamily];
    if (typeof familyPrevOverall === 'number') {
      const familyOrder = compareUint32FrameOrder(
        header.overallFrameIdentifier,
        familyPrevOverall
      );
      if (familyOrder === 'out_of_order') {
        recordF1RaceControlRejectedEvent({
          packetId: 3,
          eventCode,
          reason: 'out_of_order_frame',
          overallFrameIdentifier: header.overallFrameIdentifier,
          frameIdentifier: header.frameIdentifier,
          atMs: nowMs,
        });
        return {
          accepted: false,
          reason: 'out_of_order_frame',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected: false,
        };
      }
      if (familyOrder === 'duplicate' && eventCode === 'SCAR' && msg.length >= 35) {
        const incomingScarEvType = msg.readUInt8(34);
        if (
          f1TelemetryState.scarLastOverallFrame ===
            header.overallFrameIdentifier &&
          f1TelemetryState.scarEventType !== null &&
          incomingScarEvType <= f1TelemetryState.scarEventType
        ) {
          recordF1RaceControlRejectedEvent({
            packetId: 3,
            eventCode,
            reason: 'out_of_order_frame',
            overallFrameIdentifier: header.overallFrameIdentifier,
            frameIdentifier: header.frameIdentifier,
            atMs: nowMs,
          });
          return {
            accepted: false,
            reason: 'out_of_order_frame',
            packetId,
            packetFormat,
            sessionUID: f1TelemetryState.sessionUID,
            sessionResetTriggered,
            playerCarChanged,
            formatChanged,
            flashbackDetected: false,
          };
        }
      }
    }

    // HF-2026-RC.1 (RC-02): Reconciliação causal entre fontes (uint32-safe) para eventos permissivos SCAR(3) Resume.
    // Um SCAR(3) pertencente a um overallFrameIdentifier estritamente anterior à evidência restritiva mais recente
    // de Packet 1 (Safety Car / VSC ativo) ou Bandeira Vermelha ativa é obsoleto e nunca pode autorizar retoma.
    // Preserva integralmente eventos simultâneos genuínos no mesmo overallFrameIdentifier ('duplicate').
    if (eventCode === 'SCAR' && msg.length >= 35 && msg.readUInt8(34) === 3) {
      const olderThanActiveSessionSc =
        f1TelemetryState.lastActiveScOverallFrame !== null &&
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          f1TelemetryState.lastActiveScOverallFrame
        ) === 'out_of_order';
      const activeRedFlagOverallFrame =
        f1TelemetryState.redFlagActive
          ? f1TelemetryState.redFlagActivatedAtOverallFrame
          : f1TelemetryState.vehicleRedFlagObserved
            ? f1TelemetryState.vehicleRedFlagObservedAtOverallFrame
            : null;
      const olderThanActiveRedFlag =
        activeRedFlagOverallFrame !== null &&
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          activeRedFlagOverallFrame
        ) === 'out_of_order';

      if (olderThanActiveSessionSc || olderThanActiveRedFlag) {
        recordF1RaceControlRejectedEvent({
          packetId: 3,
          eventCode,
          reason: 'out_of_order_frame',
          detail: olderThanActiveSessionSc
            ? 'scar_resume_older_than_active_session_sc'
            : 'scar_resume_older_than_red_flag',
          overallFrameIdentifier: header.overallFrameIdentifier,
          frameIdentifier: header.frameIdentifier,
          atMs: nowMs,
        });
        return {
          accepted: false,
          reason: 'out_of_order_frame',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected: false,
        };
      }
    }
  } else {
    const prevOverallFrame =
      f1TelemetryState.lastOverallFrameByPacketId[packetId];
    const prevFrame = f1TelemetryState.lastFrameByPacketId[packetId];

    if (typeof prevOverallFrame === 'number') {
      const order = compareUint32FrameOrder(
        header.overallFrameIdentifier,
        prevOverallFrame
      );
      if (order === 'duplicate') {
        return {
          accepted: false,
          reason: 'duplicate_frame',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected: false,
        };
      }
      if (order === 'out_of_order') {
        return {
          accepted: false,
          reason: 'out_of_order_frame',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected: false,
        };
      }

      // Se overallFrameIdentifier avançou mas frameIdentifier recuou num pacote contínuo de simulação
      // (Motion=0, Session=1, LapData=2, CarTelemetry=6, CarStatus=7, CarDamage=10) com frame válido (>0),
      // ocorreu um Flashback legítimo. Pacotes assíncronos/auxiliares (Event=3 exceto FLBK explícito,
      // Participants=4, CarSetups=5, Lobby=9, SessionHistory=11, TyreSets=12, MotionEx=13, TimeTrial=14,
      // LapPositions=15) podem transportar frameIdentifier=0 ou desfasado e NÃO devem disparar falsos Flashbacks.
      const isContinuousTimelinePacket =
        packetId === 0 ||
        packetId === 1 ||
        packetId === 2 ||
        packetId === 6 ||
        packetId === 7 ||
        packetId === 10;
      if (
        isContinuousTimelinePacket &&
        typeof prevFrame === 'number' &&
        prevFrame > 0 &&
        prevFrame !== 0xffffffff &&
        header.frameIdentifier > 0 &&
        header.frameIdentifier !== 0xffffffff
      ) {
        const frameOrder = compareUint32FrameOrder(
          header.frameIdentifier,
          prevFrame
        );
        if (frameOrder === 'out_of_order') {
          flashbackDetected = pruneF1DeduplicationOnFlashback(
            header.frameIdentifier,
            header.overallFrameIdentifier,
            nowMs
          );
        }
      }
    }
  }

  // HF-F1-B.1 / HF-F1-B.2 / HF-2026-RC: Deteção central de corte global de telemetria (>20s sem qualquer pacote UDP na mesma sessão).
  // Preserva a necessidade de recalibrar m_numRedFlagPeriods até chegar a primeira amostra válida do contador
  // em Packet 1, limpa observação obsoleta de Packet 7 (vehicleRedFlagObserved) anterior ao corte,
  // e invalida contadores de reconciliação / guarda de atraso anteriores ao corte.
  if (
    !sessionResetTriggered &&
    !formatChanged &&
    f1TelemetryState.lastPacketAtMs > 0 &&
    nowMs - f1TelemetryState.lastPacketAtMs > 20000
  ) {
    if (f1TelemetryState.numRedFlags !== null) {
      f1TelemetryState.redFlagCounterRecalibrationPending = true;
    }
    if (f1TelemetryState.vehicleRedFlagObserved) {
      f1TelemetryState.vehicleRedFlagObserved = false;
      f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
      f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
      f1TelemetryState.vehicleRedFlagContradictionPending = false;
      f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
    }
    f1TelemetryState.postScarResumeLagScType = null;
    f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
    f1TelemetryState.postScarResumeLagFirstAtMs = 0;
    resetF1RestartReconciliationCounters(f1TelemetryState);
  }

  // HF-F1-E (AUD-F1-04): Resolução estritamente determinística do offset base por carro.
  // Sem strides alternativos, sem grelhas reduzidas, sem divisão inteira heurística e
  // NUNCA substitui um playerCarIndex inválido pelo índice 0.
  const resolveStrictCarPacketBase = (
    officialStride: number,
    officialTrailingBytes: number
  ): { base: number; stride: number; numCars: number } | null => {
    const headerLen = formatSpec.headerSize;
    const numCars = formatSpec.maxCars;
    const expectedSize =
      headerLen + numCars * officialStride + officialTrailingBytes;
    if (msg.length !== expectedSize) return null;
    if (
      !Number.isInteger(header.playerCarIndex) ||
      header.playerCarIndex < 0 ||
      header.playerCarIndex >= numCars
    ) {
      return null;
    }
    const base = headerLen + header.playerCarIndex * officialStride;
    if (base + officialStride > msg.length - officialTrailingBytes) {
      return null;
    }
    return { base, stride: officialStride, numCars };
  };

  // ==========================================================================
  // PACKET ID 0 = Motion Packet (2025: 22x60B=1349B, Yaw +48; 2026: 24x54B=1325B, G int16/1000, Yaw +42)
  // ==========================================================================
  if (packetId === 0) {
    const mSpec = formatSpec.motionPacket;
    const hSize = formatSpec.headerSize;
    const maxCars = formatSpec.maxCars;

    if (msg.length !== mSpec.officialPacketSize) {
      return {
        accepted: false,
        reason:
          msg.length < mSpec.officialPacketSize
            ? 'payload_truncated'
            : 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const parsedMotionByIndex: Record<number, F1CarMotionRecord> = {};
    for (let carIdx = 0; carIdx < maxCars; carIdx++) {
      const base = hSize + carIdx * mSpec.officialStride;
      if (base + mSpec.officialStride > msg.length) {
        return {
          accepted: false,
          reason: 'payload_truncated',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }

      const worldPositionX = msg.readFloatLE(base + 0);
      const worldPositionY = msg.readFloatLE(base + 4);
      const worldPositionZ = msg.readFloatLE(base + 8);
      const worldVelocityX = msg.readFloatLE(base + 12);
      const worldVelocityY = msg.readFloatLE(base + 16);
      const worldVelocityZ = msg.readFloatLE(base + 20);

      const worldForwardDirX = msg.readInt16LE(base + 24) / 32767.0;
      const worldForwardDirY = msg.readInt16LE(base + 26) / 32767.0;
      const worldForwardDirZ = msg.readInt16LE(base + 28) / 32767.0;
      const worldRightDirX = msg.readInt16LE(base + 30) / 32767.0;
      const worldRightDirY = msg.readInt16LE(base + 32) / 32767.0;
      const worldRightDirZ = msg.readInt16LE(base + 34) / 32767.0;

      const gForceLateral =
        mSpec.gForceType === 'int16_scaled_1000'
          ? msg.readInt16LE(base + mSpec.gForceLateralOffset) / 1000.0
          : msg.readFloatLE(base + mSpec.gForceLateralOffset);
      const gForceLongitudinal =
        mSpec.gForceType === 'int16_scaled_1000'
          ? msg.readInt16LE(base + mSpec.gForceLongitudinalOffset) / 1000.0
          : msg.readFloatLE(base + mSpec.gForceLongitudinalOffset);
      const gForceVertical =
        mSpec.gForceType === 'int16_scaled_1000'
          ? msg.readInt16LE(base + mSpec.gForceVerticalOffset) / 1000.0
          : msg.readFloatLE(base + mSpec.gForceVerticalOffset);

      const yaw = msg.readFloatLE(base + mSpec.yawOffset);
      const pitch = msg.readFloatLE(base + mSpec.pitchOffset);
      const roll = msg.readFloatLE(base + mSpec.rollOffset);

      const slotCorrupt =
        !Number.isFinite(worldPositionX) ||
        !Number.isFinite(worldPositionY) ||
        !Number.isFinite(worldPositionZ) ||
        !Number.isFinite(worldVelocityX) ||
        !Number.isFinite(worldVelocityY) ||
        !Number.isFinite(worldVelocityZ) ||
        !Number.isFinite(gForceLateral) ||
        !Number.isFinite(gForceLongitudinal) ||
        !Number.isFinite(gForceVertical) ||
        !Number.isFinite(yaw) ||
        !Number.isFinite(pitch) ||
        !Number.isFinite(roll) ||
        Math.abs(worldPositionX) > 25000 ||
        Math.abs(worldPositionY) > 10000 ||
        Math.abs(worldPositionZ) > 25000 ||
        Math.abs(worldVelocityX) > 300 ||
        Math.abs(worldVelocityY) > 300 ||
        Math.abs(worldVelocityZ) > 300 ||
        Math.abs(gForceLateral) > 100 ||
        Math.abs(gForceLongitudinal) > 100 ||
        Math.abs(gForceVertical) > 100 ||
        Math.abs(yaw) > Math.PI * 2 + 0.5 ||
        Math.abs(pitch) > Math.PI * 2 + 0.5 ||
        Math.abs(roll) > Math.PI * 2 + 0.5;

      if (slotCorrupt) {
        // INT-08: Se o slot corrompido for do próprio jogador, rejeita o pacote como layout_unverified.
        // Se for apenas um slot de adversário/inativo/acidentado, ignora apenas esse slot sem descartar
        // a telemetria de movimento válida de todos os outros carros em pista!
        if (carIdx === header.playerCarIndex) {
          return {
            accepted: false,
            reason: 'layout_unverified',
            packetId,
            packetFormat,
            sessionUID: f1TelemetryState.sessionUID,
            sessionResetTriggered,
            playerCarChanged,
            formatChanged,
            flashbackDetected,
          };
        }
        f1SkippedCorruptMotionSlots += 1;
        continue;
      }

      parsedMotionByIndex[carIdx] = {
        carIdx,
        worldPositionX,
        worldPositionY,
        worldPositionZ,
        worldVelocityX,
        worldVelocityY,
        worldVelocityZ,
        worldForwardDirX,
        worldForwardDirY,
        worldForwardDirZ,
        worldRightDirX,
        worldRightDirY,
        worldRightDirZ,
        gForceLateral,
        gForceLongitudinal,
        gForceVertical,
        yaw,
        pitch,
        roll,
        sessionUID: f1TelemetryState.sessionUID,
        overallFrameIdentifier: header.overallFrameIdentifier,
        frameIdentifier: header.frameIdentifier,
        sessionTime: header.sessionTime,
        receivedAtMs: nowMs,
      };
    }

    // INT-08: Deteção leve e honesta de coordenadas imutáveis recebidas do jogo (sem inventar movimento)
    let oppFpParts = '';
    let oppActiveMotionCount = 0;
    for (let ci = 0; ci < maxCars; ci++) {
      if (ci === header.playerCarIndex) continue;
      const m = parsedMotionByIndex[ci];
      if (!m) continue;
      if (m.worldPositionX === 0 && m.worldPositionY === 0 && m.worldPositionZ === 0) continue;
      oppActiveMotionCount += 1;
      oppFpParts += `${ci}:${Math.round(m.worldPositionX * 10)},${Math.round(m.worldPositionZ * 10)};`;
    }
    if (oppActiveMotionCount > 0) {
      if (oppFpParts === f1LastOpponentsMotionFingerprint) {
        f1MotionImmutableConsecutiveFrames = Math.min(
          10000,
          f1MotionImmutableConsecutiveFrames + 1
        );
      } else {
        f1LastOpponentsMotionFingerprint = oppFpParts;
        f1MotionImmutableConsecutiveFrames = 0;
      }
    } else {
      f1LastOpponentsMotionFingerprint = '';
      f1MotionImmutableConsecutiveFrames = 0;
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[0] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[0] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[0] = nowMs;
    f1TelemetryState.hasMotionPacket = true;
    f1TelemetryState.lastMotionPacketAtMs = nowMs;
    f1TelemetryState.carMotionByIndex = parsedMotionByIndex;
    f1TelemetryState.playerMotion =
      parsedMotionByIndex[header.playerCarIndex] ?? null;
    tryIngestF1TrackMapFromLiveState(nowMs);

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 1 = Session Packet (Weather, Track/Air Temp, Total Laps, TrackId/Length/SessionType, Safety Car status)
  // ==========================================================================
  if (packetId === 1) {
    const sSpec = formatSpec.sessionPacket;
    const sHeader = formatSpec.headerSize; // 29 bytes
    if (
      msg.length < sSpec.minLength ||
      sSpec.safetyCarStatusOffset >= msg.length ||
      sSpec.numMarshalZonesOffset >= msg.length
    ) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // Valida numMarshalZones (offset 47, 0..21), mantendo o offset fixo (153) da matriz MarshalZone[21]
    const numMarshalZones = msg.readUInt8(sSpec.numMarshalZonesOffset);
    if (numMarshalZones > sSpec.marshalZoneCount) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const parsedMarshalZones: F1MarshalZoneRecord[] = [];
    for (let i = 0; i < numMarshalZones; i++) {
      const zOff = 48 + i * 5;
      const zStart = msg.readFloatLE(zOff);
      const zFlag = msg.readInt8(zOff + 4);
      if (
        !Number.isFinite(zStart) ||
        zStart < -0.005 ||
        zStart > 1.005 ||
        zFlag < -1 ||
        zFlag > 4
      ) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
      const clampedStart = Math.max(0, Math.min(1, zStart));
      parsedMarshalZones.push({
        zoneStart: Number(clampedStart.toFixed(4)),
        zoneFlag: zFlag,
      });
    }
    parsedMarshalZones.sort((a, b) => a.zoneStart - b.zoneStart);

    const scStatus = msg.readUInt8(sSpec.safetyCarStatusOffset);
    if (scStatus > 3) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // Regista receção confirmada do Packet 1
    const hadPreviousSessionPacket = f1TelemetryState.hasSessionPacket;
    const prevScStatus = f1TelemetryState.safetyCarStatus;

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[1] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[1] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[1] = nowMs;
    f1TelemetryState.hasSessionPacket = true;
    f1TelemetryState.lastSessionPacketAtMs = nowMs;
    f1TelemetryState.numMarshalZones = numMarshalZones;
    f1TelemetryState.marshalZones = parsedMarshalZones;

    // DEF-04: Apenas Packet 1 pós-Flashback (com overallFrameIdentifier >= lastFlashbackOverallFrame)
    // pode confirmar o estado global da sessão e limpar `raceStateInvalidatedByFlashback`.
    const wasRaceStateInvalidatedByFlashback =
      f1TelemetryState.raceStateInvalidatedByFlashback;
    if (
      f1TelemetryState.raceStateInvalidatedByFlashback &&
      (f1TelemetryState.lastFlashbackOverallFrame === null ||
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          f1TelemetryState.lastFlashbackOverallFrame
        ) !== 'out_of_order')
    ) {
      f1TelemetryState.raceStateInvalidatedByFlashback = false;
    }

    // HF-F1-B / HF-F1-B.1 / HF-F1-B.2 (AUD-F1-02): Leitura format-aware do contador histórico m_numRedFlagPeriods (uint8)
    // e reconciliação unificada das três fontes de Bandeira Vermelha (Packet 1, RDFL e Packet 7 vehicleFiaFlags === 4):
    // - UDP 2023 (644B): offset 643 (após m_weatherForecastSamples[56] em 156..603)
    // - UDP 2024/2025 (753B) e UDP 2026 (926B): offset 707 (m_weatherForecastSamples[64] ocupa 156..667;
    //   offset 667 é m_weatherForecastSamples[63].m_rainPercentage; offset 729 é a definição m_redFlags).
    // Nunca lê fora de limites nem interpreta bytes de previsão meteorológica como Direção de Corrida.
    // Regras de segurança e reconciliação:
    // 1) Primeira leitura ou recalibração pendente após corte global (>20s sem qualquer pacote UDP):
    //    calibra a linha de base sem ativar suspensão nem emitir alerta falso (preserva suspensão genuína ativa).
    // 2) Reconciliação unificada (RDFL ou Packet 7 flag=4) -> Packet 1 (durante suspensão ou pós-LGOT):
    //    absorve apenas até rdflPendingCounterFloor; durante suspensão ativa via Packet 7 promove redFlagActive=true
    //    sem duplicar anúncio; pós-LGOT não reativa redFlagActive; valores acima do floor ou incrementos subsequentes
    //    disparam normalmente.
    // 3) Robustez a descidas anómalas na mesma sessão/formato sem Flashback/recalibração:
    //    não reduz a referência monotónica do contador (preserva recuo legítimo em Flashback/reset/recalibração).
    const redFlagCounterOffset = sSpec.numRedFlagPeriodsOffset;
    if (msg.length >= redFlagCounterOffset + 1) {
      const rawNumRedFlags = msg.readUInt8(redFlagCounterOffset);
      const pendingFloor = f1TelemetryState.rdflPendingCounterFloor;
      const isPostLgotSample =
        !f1TelemetryState.redFlagActive &&
        !f1TelemetryState.vehicleRedFlagObserved &&
        f1TelemetryState.rdflEndedAtOverallFrame !== null &&
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          f1TelemetryState.rdflEndedAtOverallFrame
        ) === 'newer';

      if (
        f1TelemetryState.numRedFlags === null ||
        f1TelemetryState.redFlagCounterRecalibrationPending
      ) {
        const hadActiveSuspensionWithoutCounter =
          !f1TelemetryState.redFlagCounterRecalibrationPending &&
          (f1TelemetryState.redFlagActive ||
            f1TelemetryState.vehicleRedFlagObserved);
        f1TelemetryState.numRedFlags = rawNumRedFlags;
        f1TelemetryState.redFlagCounterRecalibrationPending = false;
        f1TelemetryState.rdflPendingCounterFloor =
          hadActiveSuspensionWithoutCounter && rawNumRedFlags === 0 ? 1 : null;
        f1TelemetryState.rdflEndedAtOverallFrame = null;
      } else if (rawNumRedFlags > f1TelemetryState.numRedFlags) {
        const reconciledByPendingRedFlag =
          pendingFloor !== null && rawNumRedFlags <= pendingFloor;
        f1TelemetryState.numRedFlags = rawNumRedFlags;
        if (pendingFloor !== null && rawNumRedFlags >= pendingFloor) {
          f1TelemetryState.rdflPendingCounterFloor = null;
          f1TelemetryState.rdflEndedAtOverallFrame = null;
        }
        if (reconciledByPendingRedFlag) {
          if (
            f1TelemetryState.vehicleRedFlagObserved &&
            !f1TelemetryState.redFlagActive
          ) {
            f1TelemetryState.redFlagActive = true;
            f1TelemetryState.redFlagActivatedAtFrame = header.frameIdentifier;
            f1TelemetryState.redFlagActivatedAtOverallFrame =
              header.overallFrameIdentifier;
            f1TelemetryState.restartPending = false;
            f1TelemetryState.restartPendingSinceOverallFrame = null;
            f1TelemetryState.scarContradictionActive = false;
            purgeObsoleteF1CombatAlerts('red_flag_packet1', nowMs);
          }
        } else if (!f1TelemetryState.redFlagActive) {
          f1TelemetryState.redFlagActive = true;
          f1TelemetryState.redFlagActivatedAtFrame = header.frameIdentifier;
          f1TelemetryState.redFlagActivatedAtOverallFrame =
            header.overallFrameIdentifier;
          f1TelemetryState.restartPending = false;
          f1TelemetryState.restartPendingSinceOverallFrame = null;
          f1TelemetryState.scarContradictionActive = false;
          purgeObsoleteF1CombatAlerts('red_flag_packet1', nowMs);
          if (
            !isF1SessionInTerminalState(f1TelemetryState) &&
            f1TelemetryState.alertsEnabled
          ) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              'Bandeira vermelha! Corrida suspensa pela direção de corrida. Reduz a velocidade e segue as instruções oficiais em pista.',
              3,
              nowMs,
              {
                category: 'race_control',
                frameIdentifier: header.frameIdentifier,
              }
            );
          }
        }
      } else if (rawNumRedFlags < f1TelemetryState.numRedFlags) {
        if (flashbackDetected || wasRaceStateInvalidatedByFlashback) {
          f1TelemetryState.numRedFlags = rawNumRedFlags;
          f1TelemetryState.rdflPendingCounterFloor = null;
          f1TelemetryState.rdflEndedAtOverallFrame = null;
        }
      }

      if (
        isPostLgotSample &&
        f1TelemetryState.rdflPendingCounterFloor !== null
      ) {
        f1TelemetryState.rdflPendingCounterFloor = null;
        f1TelemetryState.rdflEndedAtOverallFrame = null;
      }
    }

    if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'packet_1_session',
      });
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    const weather = msg.readUInt8(sHeader);
    const trackTemp = msg.readInt8(sHeader + 1);
    const airTemp = msg.readInt8(sHeader + 2);
    const totLaps = msg.readUInt8(sHeader + 3);
    const rawTrackLength = msg.readUInt16LE(33);
    const rawSessionType = msg.readUInt8(35);
    const rawTrackId = msg.readInt8(36);

    if (weather <= 5) f1TelemetryState.weatherStatus = weather;
    if (trackTemp >= -10 && trackTemp <= 85) {
      f1TelemetryState.trackTempC = trackTemp;
    }
    if (airTemp >= -10 && airTemp <= 65) {
      f1TelemetryState.airTempC = airTemp;
    }
    if (totLaps >= 1 && totLaps <= 200) {
      f1TelemetryState.totalLaps = totLaps;
    }

    const nextTrackLength =
      rawTrackLength >= 200 && rawTrackLength <= 30000 ? rawTrackLength : null;
    const nextSessionType = rawSessionType <= 25 ? rawSessionType : null;
    const nextTrackId =
      rawTrackId >= 0 && rawTrackId <= 100 ? rawTrackId : null;

    // Se o circuito mudou dentro da mesma sessão, reinicia metadados dependentes de pista
    if (
      f1TelemetryState.trackId !== null &&
      nextTrackId !== null &&
      f1TelemetryState.trackId !== nextTrackId
    ) {
      resetF1TrackMapState('track_changed');
      f1TelemetryState.hasMotionPacket = false;
      f1TelemetryState.lastMotionPacketAtMs = 0;
      f1TelemetryState.playerMotion = null;
      f1TelemetryState.carMotionByIndex = {};
      f1TelemetryState.carLapDataByIndex = {};
      f1TelemetryState.carParticipantsByIndex = {};
      f1TelemetryState.carStatusBriefByIndex = {};
      f1TelemetryState.hasParticipantsPacket = false;
      f1TelemetryState.lastParticipantsPacketAtMs = 0;
    } else if (
      f1TelemetryState.trackLength !== null &&
      nextTrackLength !== null &&
      f1TelemetryState.trackLength !== nextTrackLength
    ) {
      resetF1TrackMapState('track_length_changed');
    }

    f1TelemetryState.trackLength = nextTrackLength;
    f1TelemetryState.sessionType = nextSessionType;
    f1TelemetryState.trackId = nextTrackId;

    // HF-2026-RC (B & C): Reconciliação de Race Control entre Packet 1 (2 Hz) e eventos SCAR autênticos.
    // 1) Nunca fabrica `scarEventType = 0` a partir de Packet 1 nem destrói `scarEventType = 3` (SCAR Resume).
    // 2) Se chegar um Packet 1 atrasado (scStatus=1/2) imediatamente após SCAR(3):
    //    - Se overallFrame <= scarLastOverallFrame: é pacote anterior ao Resume -> ignorado (mantém NONE).
    //    - Se for o 1.º tick estritamente posterior na janela de propagação (<=1500ms e <=45 frames, mesmo tipo):
    //      bloqueia ataque imediatamente (fail-closed contra novo SC rápido!) sem corromper `scarEventType = 3`
    //      nem emitir falso alarme; o Packet 1 seguinte com scStatus=0 recupera imediatamente para GREEN.
    //    - Se houver 2.º tick com scStatus=1/2, mudança de tipo (ex.: SC -> VSC) ou fora da janela de atraso:
    //      confirma nova neutralização genuína (marca `scarResumeSupersededByNewNeutralization = true`).
    const scarPendingSuperseded =
      isF1ScarPendingSupersededByReconciliation(f1TelemetryState);
    let effectiveScStatusForState = scStatus;
    let suppressScAlertForSingleLagTick = false;
    let justPromotedNewNeutralization = false;

    const hasActiveScarResume =
      f1TelemetryState.scarEventType === 3 &&
      !f1TelemetryState.scarResumeSupersededByNewNeutralization &&
      f1TelemetryState.scarLastOverallFrame !== null &&
      f1TelemetryState.scarLastAtMs > 0;

    if (
      (scStatus === F1SafetyCarStatus.FULL_SAFETY_CAR ||
        scStatus === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR) &&
      hasActiveScarResume &&
      f1TelemetryState.scarLastOverallFrame !== null
    ) {
      const orderVsScarResume = compareUint32FrameOrder(
        header.overallFrameIdentifier,
        f1TelemetryState.scarLastOverallFrame
      );
      if (orderVsScarResume !== 'newer') {
        effectiveScStatusForState = F1SafetyCarStatus.NONE;
      } else {
        const scarAgeMs = nowMs - f1TelemetryState.scarLastAtMs;
        const scarFrameDist = uint32FrameDistanceLocal(
          header.overallFrameIdentifier,
          f1TelemetryState.scarLastOverallFrame
        );
        const withinPostResumeLagWindow =
          scarAgeMs <= 1500 &&
          scarFrameDist <= 45 &&
          f1TelemetryState.scarSafetyCarType === scStatus &&
          f1TelemetryState.postScarResumeLagScType === null;

        if (withinPostResumeLagWindow) {
          // Guarda conservadora de 1 tick: bloqueia ataque imediatamente sem destruir SCAR(3) nem fabricar SCAR(0)
          effectiveScStatusForState = scStatus;
          f1TelemetryState.postScarResumeLagScType = scStatus;
          f1TelemetryState.postScarResumeLagFirstOverallFrame =
            header.overallFrameIdentifier;
          f1TelemetryState.postScarResumeLagFirstAtMs = nowMs;
          suppressScAlertForSingleLagTick = true;
          purgeObsoleteF1CombatAlerts('post_scar_resume_sc_guard', nowMs);
        } else {
          // 2.º tick consecutivo de SC/VSC, mudança de tipo ou fora da janela de atraso -> nova neutralização confirmada!
          f1TelemetryState.scarResumeSupersededByNewNeutralization = true;
          f1TelemetryState.postScarResumeLagScType = null;
          f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
          f1TelemetryState.postScarResumeLagFirstAtMs = 0;
          effectiveScStatusForState = scStatus;
          justPromotedNewNeutralization = true;
        }
      }
    }

    // Deteção de contradição entre Packet 1 (safetyCarStatus=0) e evento SCAR recente (Deployed/Returning)
    // HF02 (RE-19): Packet 1 (Session) é emitido a ~1-2 Hz e pode chegar com safetyCarStatus=0 logo após
    // o evento assíncrono SCAR Deployed/Ending (mesmo frame ou atraso <= 1500 ms e <= 45 frames).
    // Nessa janela curta de propagação, preserva-se o estado restritivo (fail-closed, zero ataque)
    // sem degradar prematuramente para UNKNOWN; se a contradição persistir após a janela sem que o Packet 1
    // tenha alguma vez confirmado a neutralização deste ciclo, ativa UNKNOWN.
    // HF-2026-RC: Se o Packet 1 JÁ confirmou este ciclo de SC/VSC e está agora a terminar (1/2 -> 0) sem SCAR(3),
    // NÃO existe contradição — segue o fluxo fail-closed de RESTART_PENDING + reconciliação positiva.
    const scarAlreadyConfirmedOrEndedBySession =
      scarPendingSuperseded ||
      f1TelemetryState.restartPending ||
      (f1TelemetryState.sessionPacketConfirmedNeutralization &&
        (f1TelemetryState.scarEventType === 1 ||
          (f1TelemetryState.lastActiveScOverallFrame !== null &&
            f1TelemetryState.scarLastOverallFrame !== null &&
            compareUint32FrameOrder(
              f1TelemetryState.lastActiveScOverallFrame,
              f1TelemetryState.scarLastOverallFrame
            ) !== 'out_of_order')));

    if (
      scStatus === 0 &&
      !scarAlreadyConfirmedOrEndedBySession &&
      (f1TelemetryState.scarEventType === 0 ||
        (f1TelemetryState.scarEventType === 1 && !scarPendingSuperseded)) &&
      f1TelemetryState.scarLastFrameIdentifier !== null &&
      f1TelemetryState.scarLastAtMs > 0 &&
      nowMs - f1TelemetryState.scarLastAtMs <=
        F1_RACE_CONTROL_SCAR_CORRELATION_MAX_AGE_MS &&
      compareUint32FrameOrder(
        header.frameIdentifier,
        f1TelemetryState.scarLastFrameIdentifier
      ) !== 'out_of_order' &&
      uint32FrameDistanceLocal(
        header.frameIdentifier,
        f1TelemetryState.scarLastFrameIdentifier
      ) <= 180
    ) {
      const scarAgeMs = nowMs - f1TelemetryState.scarLastAtMs;
      const scarFrameDist = uint32FrameDistanceLocal(
        header.frameIdentifier,
        f1TelemetryState.scarLastFrameIdentifier
      );
      const isInitialScarPropagationLag =
        scarAgeMs <= 1500 && scarFrameDist <= 45;
      if (isInitialScarPropagationLag) {
        f1TelemetryState.scarContradictionActive = false;
        if (
          f1TelemetryState.scarEventType === 0 &&
          (f1TelemetryState.scarSafetyCarType ===
            F1SafetyCarStatus.FULL_SAFETY_CAR ||
            f1TelemetryState.scarSafetyCarType ===
              F1SafetyCarStatus.VIRTUAL_SAFETY_CAR)
        ) {
          effectiveScStatusForState = f1TelemetryState.scarSafetyCarType;
        }
        purgeObsoleteF1CombatAlerts('scar_propagation_lag', nowMs);
      } else {
        f1TelemetryState.scarContradictionActive = true;
        f1TelemetryState.restartReconcileMarshalGreenCount = 0;
        f1TelemetryState.restartReconcileVehicleGreenCount = 0;
        f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
        purgeObsoleteF1CombatAlerts('scar_contradiction', nowMs);
      }
    } else {
      f1TelemetryState.scarContradictionActive = false;
    }

    const alreadyResumedByScar =
      f1TelemetryState.scarEventType === 3 &&
      !f1TelemetryState.scarResumeSupersededByNewNeutralization &&
      f1TelemetryState.scarLastFrameIdentifier !== null &&
      f1TelemetryState.scarLastAtMs > 0 &&
      nowMs - f1TelemetryState.scarLastAtMs <=
        F1_RACE_CONTROL_SCAR_CORRELATION_MAX_AGE_MS &&
      compareUint32FrameOrder(
        header.frameIdentifier,
        f1TelemetryState.scarLastFrameIdentifier
      ) !== 'out_of_order' &&
      uint32FrameDistanceLocal(
        header.frameIdentifier,
        f1TelemetryState.scarLastFrameIdentifier
      ) <= 180;

    if (effectiveScStatusForState >= 1) {
      f1TelemetryState.restartPending = false;
      f1TelemetryState.restartPendingSinceOverallFrame = null;
      if (
        (effectiveScStatusForState === F1SafetyCarStatus.FULL_SAFETY_CAR ||
          effectiveScStatusForState === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR) &&
        f1TelemetryState.postScarResumeLagScType === null
      ) {
        f1TelemetryState.sessionPacketConfirmedNeutralization = true;
        f1TelemetryState.lastActiveScOverallFrame =
          header.overallFrameIdentifier;
        f1TelemetryState.restartConfirmedByReconciliation = false;
        f1TelemetryState.restartConfirmedOrigin = null;
        f1TelemetryState.restartConfirmedOverallFrame = null;
        f1TelemetryState.restartConfirmedAtMs = 0;
        f1TelemetryState.restartReconcilePendingOrigin = null;
        f1TelemetryState.restartReconcileAnchorOverallFrame = null;
        resetF1RestartReconciliationCounters(f1TelemetryState);
      }
      purgeObsoleteF1CombatAlerts('safety_car_active', nowMs);
    } else if (
      f1TelemetryState.postScarResumeLagScType !== null &&
      alreadyResumedByScar
    ) {
      // O único tick atrasado pós-SCAR(3) resolveu-se no Packet 1 seguinte com scStatus=0 -> regressa a GREEN sem RESTART_PENDING!
      f1TelemetryState.postScarResumeLagScType = null;
      f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
      f1TelemetryState.postScarResumeLagFirstAtMs = 0;
    } else if (
      hadPreviousSessionPacket &&
      (prevScStatus === F1SafetyCarStatus.FULL_SAFETY_CAR ||
        prevScStatus === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR) &&
      scStatus === 0
    ) {
      f1TelemetryState.postScarResumeLagScType = null;
      f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
      f1TelemetryState.postScarResumeLagFirstAtMs = 0;
      if (!alreadyResumedByScar) {
        f1TelemetryState.restartPending = true;
        f1TelemetryState.restartPendingSinceLap = f1TelemetryState.currentLap;
        f1TelemetryState.restartPendingSinceLapDist =
          f1TelemetryState.carLapDataByIndex[header.playerCarIndex]
            ?.lapDistance ?? null;
        f1TelemetryState.restartPendingSinceFrame = header.frameIdentifier;
        f1TelemetryState.restartPendingSinceOverallFrame =
          header.overallFrameIdentifier;
        f1TelemetryState.restartPendingSinceMs = nowMs;
        f1TelemetryState.restartConfirmedByReconciliation = false;
        f1TelemetryState.restartConfirmedOrigin = null;
        f1TelemetryState.restartConfirmedOverallFrame = null;
        f1TelemetryState.restartConfirmedAtMs = 0;
        f1TelemetryState.restartReconcilePendingOrigin = 'packet1_sc_drop';
        f1TelemetryState.restartReconcileAnchorOverallFrame =
          f1TelemetryState.lastActiveScOverallFrame ??
          header.overallFrameIdentifier;
        f1TelemetryState.restartReconcileSessionGreenCount = 1;
        f1TelemetryState.restartReconcileLastSessionOverallFrame =
          header.overallFrameIdentifier;
        const sessionLocalYellowOrContradiction =
          f1TelemetryState.scarContradictionActive ||
          isF1PlayerMarshalZoneYellow(f1TelemetryState, nowMs);
        f1TelemetryState.restartReconcileMarshalGreenCount =
          !sessionLocalYellowOrContradiction &&
          hasPositiveGreenMarshalZones(parsedMarshalZones)
            ? 1
            : 0;
        f1TelemetryState.restartReconcileVehicleGreenCount = 0;
        f1TelemetryState.restartReconcileLastCarStatusOverallFrame = null;
        f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
        f1TelemetryState.restartReconcileObservedPitDuringPending =
          f1TelemetryState.pitStatus === 1 || f1TelemetryState.pitStatus === 2;
        purgeObsoleteF1CombatAlerts('restart_pending', nowMs);
      }
    } else if (
      scStatus === 0 &&
      hasPendingScRestartPhase(f1TelemetryState)
    ) {
      if (f1TelemetryState.restartReconcileAnchorOverallFrame === null) {
        f1TelemetryState.restartReconcileAnchorOverallFrame =
          f1TelemetryState.restartPendingSinceOverallFrame ??
          f1TelemetryState.scarLastOverallFrame ??
          f1TelemetryState.lastActiveScOverallFrame ??
          header.overallFrameIdentifier;
      }
      const isDistinctSessionFrame =
        f1TelemetryState.restartReconcileLastSessionOverallFrame === null ||
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          f1TelemetryState.restartReconcileLastSessionOverallFrame
        ) === 'newer';
      if (isDistinctSessionFrame) {
        f1TelemetryState.restartReconcileSessionGreenCount += 1;
        f1TelemetryState.restartReconcileLastSessionOverallFrame =
          header.overallFrameIdentifier;
        const sessionLocalYellowOrContradiction =
          f1TelemetryState.scarContradictionActive ||
          isF1PlayerMarshalZoneYellow(f1TelemetryState, nowMs);
        if (
          !sessionLocalYellowOrContradiction &&
          hasPositiveGreenMarshalZones(parsedMarshalZones)
        ) {
          f1TelemetryState.restartReconcileMarshalGreenCount += 1;
        } else if (
          sessionLocalYellowOrContradiction ||
          parsedMarshalZones.some((z) => z.zoneFlag === 4)
        ) {
          f1TelemetryState.restartReconcileMarshalGreenCount = 0;
          f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
        }
      }
    }

    // Enumeração oficial m_safetyCarStatus:
    // 0 = NONE, 1 = FULL_SAFETY_CAR, 2 = VIRTUAL_SAFETY_CAR, 3 = FORMATION_LAP
    // NUNCA classificar scStatus === 3 como Bandeira Vermelha!
    if (
      !suppressScAlertForSingleLagTick &&
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.alertsEnabled &&
      effectiveScStatusForState >= 1 &&
      (!hadPreviousSessionPacket ||
        effectiveScStatusForState !== prevScStatus ||
        justPromotedNewNeutralization)
    ) {
      const alreadyAnnouncedByRecentScar =
        f1TelemetryState.scarEventType === 0 &&
        f1TelemetryState.scarSafetyCarType === effectiveScStatusForState &&
        f1TelemetryState.scarLastAtMs > 0 &&
        nowMs - f1TelemetryState.scarLastAtMs <= 4000;

      const alreadyAnnouncedCurrentNeutralization =
        hadPreviousSessionPacket &&
        effectiveScStatusForState === prevScStatus &&
        !justPromotedNewNeutralization;

      if (
        !alreadyAnnouncedByRecentScar &&
        !alreadyAnnouncedCurrentNeutralization
      ) {
        if (effectiveScStatusForState === F1SafetyCarStatus.FULL_SAFETY_CAR) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Safety Car na pista! Respeita o delta, mantém a posição e avaliamos a janela de box se necessário.',
            3,
            nowMs,
            {
              category: 'race_control',
              frameIdentifier: header.frameIdentifier,
            }
          );
        } else if (
          effectiveScStatusForState === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Safety Car Virtual ativado! Respeita o delta positivo, mantém a posição e poupa pneus.',
            3,
            nowMs,
            {
              category: 'race_control',
              frameIdentifier: header.frameIdentifier,
            }
          );
        } else if (
          effectiveScStatusForState === F1SafetyCarStatus.FORMATION_LAP
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Volta de formação em curso. Aquece bem os pneus e os travões antes de alinhar na grelha.',
            1,
            nowMs,
            {
              category: 'race_control',
              frameIdentifier: header.frameIdentifier,
            }
          );
        }
      }
    }

    f1TelemetryState.safetyCarStatus = effectiveScStatusForState;
    if (
      effectiveScStatusForState === F1SafetyCarStatus.NONE &&
      hasPendingScRestartPhase(f1TelemetryState)
    ) {
      tryReconcileF1RestartPendingFromEvidence(
        f1TelemetryState,
        'packet1_session',
        header.overallFrameIdentifier,
        header.frameIdentifier,
        nowMs
      );
    }
    if (isF1PlayerInLocalYellowZone(f1TelemetryState, nowMs)) {
      purgeObsoleteF1CombatAlerts('marshal_zone_yellow', nowMs);
    }
    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );
    recordF1RaceStateFrameSnapshot(
      header.frameIdentifier,
      header.overallFrameIdentifier,
      nowMs,
      f1TelemetryState
    );

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 4 = Participants Packet (2025: 22x57B=1284B, IDs uint8; 2026: 24x60B=1470B, IDs uint16)
  // ==========================================================================
  if (packetId === 4 && formatSpec.participantsPacket.supported) {
    const pSpec = formatSpec.participantsPacket;
    if (msg.length !== pSpec.officialPacketSize) {
      return {
        accepted: false,
        reason:
          msg.length < pSpec.officialPacketSize
            ? 'payload_truncated'
            : 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const numActiveCars = msg.readUInt8(pSpec.numActiveCarsOffset);
    if (numActiveCars > formatSpec.maxCars) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const parsedParticipants: Record<number, F1ParticipantRecord> = {};
    for (let carIdx = 0; carIdx < formatSpec.maxCars; carIdx++) {
      const base = pSpec.arrayStartOffset + carIdx * pSpec.officialStride;
      if (base + pSpec.officialStride > msg.length) {
        return {
          accepted: false,
          reason: 'payload_truncated',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }

      const aiControlled = msg.readUInt8(base + 0);
      const driverId =
        pSpec.idFieldType === 'uint16'
          ? msg.readUInt16LE(base + pSpec.driverIdOffset)
          : msg.readUInt8(base + pSpec.driverIdOffset);
      const networkId =
        pSpec.idFieldType === 'uint16'
          ? msg.readUInt16LE(base + pSpec.networkIdOffset)
          : msg.readUInt8(base + pSpec.networkIdOffset);
      const teamId =
        pSpec.idFieldType === 'uint16'
          ? msg.readUInt16LE(base + pSpec.teamIdOffset)
          : msg.readUInt8(base + pSpec.teamIdOffset);
      const myTeam = msg.readUInt8(base + pSpec.myTeamOffset);
      const raceNumber = msg.readUInt8(base + pSpec.raceNumberOffset);
      const nationality = msg.readUInt8(base + pSpec.nationalityOffset);

      const rawNameSlice = msg.subarray(
        base + pSpec.nameOffset,
        base + pSpec.nameOffset + pSpec.nameLength
      );
      const name = decodeAndSanitizeF1ParticipantName(rawNameSlice);
      const abbreviation = deriveF1ParticipantAbbreviation(
        name,
        raceNumber,
        carIdx
      );

      const yourTelemetry = msg.readUInt8(base + pSpec.yourTelemetryOffset);
      const showOnlineNames = msg.readUInt8(base + pSpec.showOnlineNamesOffset);
      const techLevel = msg.readUInt16LE(base + pSpec.techLevelOffset);
      const platform = msg.readUInt8(base + pSpec.platformOffset);
      const rawNumColours = msg.readUInt8(base + pSpec.numColoursOffset);
      const numColours = Math.min(4, rawNumColours);

      const liveryColours: F1LiveryColourRgb[] = [];
      for (let c = 0; c < numColours; c++) {
        const cOff = base + pSpec.liveryColoursOffset + c * 3;
        liveryColours.push({
          r: msg.readUInt8(cOff),
          g: msg.readUInt8(cOff + 1),
          b: msg.readUInt8(cOff + 2),
        });
      }

      const prevPartSameSession =
        f1TelemetryState.carParticipantsByIndex[carIdx];
      const canPreservePrevIdentity = Boolean(
        !name &&
          prevPartSameSession &&
          prevPartSameSession.sessionUID === f1TelemetryState.sessionUID &&
          prevPartSameSession.name &&
          prevPartSameSession.name.trim().length > 0
      );
      const effectiveName = canPreservePrevIdentity
        ? prevPartSameSession.name
        : name;
      const effectiveAbbreviation = canPreservePrevIdentity
        ? prevPartSameSession.abbreviation
        : abbreviation;
      const effectiveDriverId = canPreservePrevIdentity
        ? prevPartSameSession.driverId
        : driverId;
      const effectiveTeamId = canPreservePrevIdentity
        ? prevPartSameSession.teamId
        : teamId;
      const effectiveRaceNumber = canPreservePrevIdentity
        ? prevPartSameSession.raceNumber
        : raceNumber;
      const effectiveNationality = canPreservePrevIdentity
        ? prevPartSameSession.nationality
        : nationality;
      const effectiveLiveryColours =
        canPreservePrevIdentity && liveryColours.length === 0
          ? prevPartSameSession.liveryColours
          : liveryColours;

      parsedParticipants[carIdx] = {
        carIdx,
        aiControlled,
        driverId: effectiveDriverId,
        networkId,
        teamId: effectiveTeamId,
        myTeam,
        raceNumber: effectiveRaceNumber,
        nationality: effectiveNationality,
        name: effectiveName,
        abbreviation: effectiveAbbreviation,
        yourTelemetry,
        showOnlineNames,
        techLevel,
        platform,
        numColours: effectiveLiveryColours.length,
        liveryColours: effectiveLiveryColours,
        sessionUID: f1TelemetryState.sessionUID,
        overallFrameIdentifier: header.overallFrameIdentifier,
        frameIdentifier: header.frameIdentifier,
        sessionTime: header.sessionTime,
        receivedAtMs: nowMs,
      };
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[4] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[4] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[4] = nowMs;
    f1TelemetryState.hasParticipantsPacket = true;
    f1TelemetryState.lastParticipantsPacketAtMs = nowMs;
    f1TelemetryState.numActiveCars = numActiveCars;
    f1TelemetryState.carParticipantsByIndex = parsedParticipants;
    if (getActiveOpponentWatchCount() > 0) {
      evaluateOpponentWatchesOnParticipants(f1TelemetryState, nowMs);
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 3 = Event Packet (45 bytes: SSTA, CHQF, RCWN, SEND, COLL, PENA, DTSV, SGSV, etc.)
  // ==========================================================================
  if (packetId === 3) {
    // Valida que os 4 bytes em 29..32 correspondem a caracteres ASCII imprimíveis
    for (let i = 29; i < 33; i++) {
      const ch = msg.readUInt8(i);
      if (ch < 0x20 || ch > 0x7e) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    }

    const eventCode = msg.toString('ascii', 29, 33);
    if (eventCode === 'RCWN') {
      const winnerIdxCheck = msg.readUInt8(33);
      if (winnerIdxCheck >= formatSpec.maxCars) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    } else if (eventCode === 'COLL') {
      const v1Check = msg.readUInt8(33);
      const v2Check = msg.readUInt8(34);
      if (
        v1Check >= formatSpec.maxCars ||
        v2Check >= formatSpec.maxCars ||
        v1Check === v2Check
      ) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
      if (packetFormat === 2026) {
        const sevCheck = msg.readUInt8(35);
        if (sevCheck > 2) {
          return {
            accepted: false,
            reason: 'layout_unverified',
            packetId,
            packetFormat,
            sessionUID: f1TelemetryState.sessionUID,
            sessionResetTriggered,
            playerCarChanged,
            formatChanged,
            flashbackDetected,
          };
        }
      }
    } else if (eventCode === 'PENA') {
      const penVehIdxCheck = msg.readUInt8(35);
      const penOtherIdxCheck = msg.readUInt8(36);
      if (
        penVehIdxCheck >= formatSpec.maxCars ||
        (penOtherIdxCheck >= formatSpec.maxCars && penOtherIdxCheck !== 255)
      ) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    } else if (eventCode === 'DTSV') {
      const dtVehIdxCheck = msg.readUInt8(33);
      if (dtVehIdxCheck >= formatSpec.maxCars) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    } else if (eventCode === 'SGSV') {
      const sgVehIdxCheck = msg.readUInt8(33);
      const sgStopTimeCheck = msg.readFloatLE(34);
      if (
        sgVehIdxCheck >= formatSpec.maxCars ||
        !Number.isFinite(sgStopTimeCheck) ||
        sgStopTimeCheck < 0 ||
        sgStopTimeCheck > 120
      ) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    } else if (eventCode === 'SCAR') {
      if (msg.length < 35) {
        return {
          accepted: false,
          reason: 'payload_truncated',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
      const scTypeCheck = msg.readUInt8(33);
      const scEventCheck = msg.readUInt8(34);
      if (scTypeCheck > 3 || scEventCheck > 3) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    const prevPacket3Overall = f1TelemetryState.lastOverallFrameByPacketId[3];
    if (
      typeof prevPacket3Overall !== 'number' ||
      compareUint32FrameOrder(
        header.overallFrameIdentifier,
        prevPacket3Overall
      ) === 'newer'
    ) {
      f1TelemetryState.lastOverallFrameByPacketId[3] =
        header.overallFrameIdentifier;
      f1TelemetryState.lastFrameByPacketId[3] = header.frameIdentifier;
    }
    f1TelemetryState.packetReceivedAtMs[3] = nowMs;
    f1TelemetryState.hasEventPacket = true;
    f1TelemetryState.lastEventPacketAtMs = nowMs;
    f1TelemetryState.lastEventStringCode = eventCode;

    // HF-2026-RC (A): Regista identidade composta do Packet 3 aceite e avança o marcador causal da família
    const dedupEventCode = packet3EventCodePreparsed ?? eventCode;
    const dedupPayloadHex =
      packet3PayloadHexPreparsed ||
      extractF1Packet3RelevantPayloadHex(dedupEventCode, msg, packetFormat);
    const dedupCausalFamily =
      packet3CausalFamilyPreparsed ||
      resolveF1Packet3CausalFamily(dedupEventCode);
    packet3EventDedupTable.push({
      key: `${f1TelemetryState.sessionUID}|${header.overallFrameIdentifier}|${dedupEventCode}|${dedupPayloadHex}`,
      sessionUID: f1TelemetryState.sessionUID,
      overallFrameIdentifier: header.overallFrameIdentifier,
      frameIdentifier: header.frameIdentifier,
      eventCode: dedupEventCode,
      payloadHex: dedupPayloadHex,
      acceptedAtMs: nowMs,
    });
    if (packet3EventDedupTable.length > F1_MAX_DEDUP_ENTRIES) {
      packet3EventDedupTable.shift();
    }
    const prevFamilyOverall =
      packet3CausalLastOverallByFamily[dedupCausalFamily];
    if (
      typeof prevFamilyOverall !== 'number' ||
      compareUint32FrameOrder(
        header.overallFrameIdentifier,
        prevFamilyOverall
      ) !== 'out_of_order'
    ) {
      packet3CausalLastOverallByFamily[dedupCausalFamily] =
        header.overallFrameIdentifier;
      packet3CausalLastFrameByFamily[dedupCausalFamily] =
        header.frameIdentifier;
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    if (eventCode === 'SSTA') {
      f1TelemetryState.chequeredFlagAtMs = 0;
      f1TelemetryState.playerFinishedAtMs = 0;
      f1TelemetryState.sessionEndedAtMs = 0;
      f1TelemetryState.raceWinnerVehicleIdx = -1;
      f1TelemetryState.playerResultStatus = F1PlayerResultStatus.ACTIVE;
      f1TelemetryState.terminalCalloutEmitted = false;
      f1TelemetryState.finalClassification = null;
      f1TelemetryState.redFlagActive = false;
      f1TelemetryState.redFlagActivatedAtFrame = null;
      f1TelemetryState.redFlagActivatedAtOverallFrame = null;
      f1TelemetryState.rdflPendingCounterFloor = null;
      f1TelemetryState.rdflEndedAtOverallFrame = null;
      f1TelemetryState.vehicleRedFlagObserved = false;
      f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
      f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
      f1TelemetryState.vehicleRedFlagContradictionPending = false;
      f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
      f1TelemetryState.restartPending = false;
      f1TelemetryState.restartPendingSinceOverallFrame = null;
      f1TelemetryState.scarContradictionActive = false;
      f1TelemetryState.scarResumeSupersededByNewNeutralization = false;
      f1TelemetryState.sessionPacketConfirmedNeutralization = false;
      f1TelemetryState.lastActiveScOverallFrame = null;
      f1TelemetryState.postScarResumeLagScType = null;
      f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
      f1TelemetryState.postScarResumeLagFirstAtMs = 0;
      f1TelemetryState.restartConfirmedByReconciliation = false;
      f1TelemetryState.restartConfirmedOrigin = null;
      f1TelemetryState.restartConfirmedOverallFrame = null;
      f1TelemetryState.restartConfirmedAtMs = 0;
      f1TelemetryState.restartReconcilePendingOrigin = null;
      f1TelemetryState.restartReconcileAnchorOverallFrame = null;
      resetF1RestartReconciliationCounters(f1TelemetryState);
      f1TelemetryState.raceStateInvalidatedByFlashback = false;
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'event_SSTA',
      });
    } else if (eventCode === 'LGOT') {
      // Evento oficial 'LGOT' (Lights Out): confirmação global de largada/relançamento após suspensão (ex.: pós-Bandeira Vermelha).
      // Exige ordem temporal coerente face ao momento em que RED_FLAG foi ativada e não anula Safety Car ativo nem invalidação pós-Flashback.
      const effectiveRedFlagOverallFrame =
        f1TelemetryState.redFlagActivatedAtOverallFrame ??
        f1TelemetryState.vehicleRedFlagObservedAtOverallFrame;
      const isNewerThanRedFlag =
        effectiveRedFlagOverallFrame === null ||
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          effectiveRedFlagOverallFrame
        ) === 'newer';
      const hasAnyRedFlagLatch =
        f1TelemetryState.redFlagActive || f1TelemetryState.vehicleRedFlagObserved;
      if (
        hasAnyRedFlagLatch &&
        isNewerThanRedFlag &&
        !f1TelemetryState.raceStateInvalidatedByFlashback &&
        f1TelemetryState.safetyCarStatus === F1SafetyCarStatus.NONE
      ) {
        f1TelemetryState.redFlagActive = false;
        f1TelemetryState.redFlagActivatedAtFrame = null;
        f1TelemetryState.redFlagActivatedAtOverallFrame = null;
        if (f1TelemetryState.rdflPendingCounterFloor !== null) {
          f1TelemetryState.rdflEndedAtOverallFrame =
            header.overallFrameIdentifier;
        }
        f1TelemetryState.vehicleRedFlagObserved = false;
        f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
        f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
        f1TelemetryState.vehicleRedFlagContradictionPending = false;
        f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
        if (f1TelemetryState.vehicleFiaFlags === 4) {
          // LGOT oficial posterior limpa o valor 4 anterior (aguarda Packet 7 pós-relançamento)
          f1TelemetryState.vehicleFiaFlags = 1;
        }
        f1TelemetryState.restartPending = false;
        f1TelemetryState.restartPendingSinceLap = 0;
        f1TelemetryState.restartPendingSinceLapDist = null;
        f1TelemetryState.restartPendingSinceFrame = null;
        f1TelemetryState.restartPendingSinceOverallFrame = null;
        f1TelemetryState.restartPendingSinceMs = 0;
        f1TelemetryState.scarContradictionActive = false;
        f1TelemetryState.sessionPacketConfirmedNeutralization = false;
        f1TelemetryState.postScarResumeLagScType = null;
        f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
        f1TelemetryState.postScarResumeLagFirstAtMs = 0;
        f1TelemetryState.restartConfirmedByReconciliation = false;
        f1TelemetryState.restartConfirmedOrigin = 'lgot_red_flag';
        f1TelemetryState.restartConfirmedOverallFrame =
          header.overallFrameIdentifier >>> 0;
        f1TelemetryState.lastRestartCompletedOverallFrame =
          header.overallFrameIdentifier >>> 0;
        f1TelemetryState.restartConfirmedAtMs = nowMs;
        f1TelemetryState.restartReconcilePendingOrigin = null;
        f1TelemetryState.restartReconcileAnchorOverallFrame = null;
        resetF1RestartReconciliationCounters(f1TelemetryState);
        f1TelemetryState.lastConfirmedRestartAtMs = nowMs;
        if (
          !isF1SessionInTerminalState(f1TelemetryState) &&
          f1TelemetryState.alertsEnabled
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Luzes apagadas, corrida retomada! Pista livre para retomar o ritmo de corrida.',
            2,
            nowMs,
            {
              category: 'race_control',
              frameIdentifier: header.frameIdentifier,
            }
          );
        }
        f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
          f1TelemetryState,
          nowMs
        );
        recordF1RaceStateFrameSnapshot(
          header.frameIdentifier,
          header.overallFrameIdentifier,
          nowMs,
          f1TelemetryState
        );
      }
    } else if (eventCode === 'SCAR') {
      const scType = msg.readUInt8(33);
      const evType = msg.readUInt8(34);
      const isOutOfOrderScar =
        !flashbackDetected &&
        ((f1TelemetryState.scarLastOverallFrame !== null &&
          compareUint32FrameOrder(
            header.overallFrameIdentifier,
            f1TelemetryState.scarLastOverallFrame
          ) === 'out_of_order') ||
          (f1TelemetryState.scarLastFrameIdentifier !== null &&
            compareUint32FrameOrder(
              header.frameIdentifier,
              f1TelemetryState.scarLastFrameIdentifier
            ) === 'out_of_order'));

      if (!isOutOfOrderScar) {
        const prevScStatusBeforeScar = f1TelemetryState.safetyCarStatus;
        const alreadyAnnouncedByMultiSourceReconciliation =
          evType === 3 &&
          f1TelemetryState.restartConfirmedByReconciliation &&
          f1TelemetryState.restartConfirmedOrigin !== null &&
          f1TelemetryState.restartConfirmedOrigin !== 'scar_resume' &&
          f1TelemetryState.restartConfirmedAtMs > 0 &&
          nowMs - f1TelemetryState.restartConfirmedAtMs <=
            F1_RACE_CONTROL_SCAR_CORRELATION_MAX_AGE_MS;

        f1TelemetryState.scarSafetyCarType = scType;
        f1TelemetryState.scarEventType = evType;
        f1TelemetryState.scarLastOverallFrame = header.overallFrameIdentifier;
        f1TelemetryState.scarLastFrameIdentifier = header.frameIdentifier;
        f1TelemetryState.scarLastAtMs = nowMs;
        f1TelemetryState.scarContradictionActive = false;
        f1TelemetryState.scarResumeSupersededByNewNeutralization = false;
        f1TelemetryState.postScarResumeLagScType = null;
        f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
        f1TelemetryState.postScarResumeLagFirstAtMs = 0;
        // DEF-04: Evento SCAR isolado NÃO limpa `raceStateInvalidatedByFlashback`; aguarda Packet 1 pós-Flashback.

        if (evType === 0) {
          if (prevScStatusBeforeScar === F1SafetyCarStatus.NONE) {
            f1TelemetryState.sessionPacketConfirmedNeutralization = false;
          }
          f1TelemetryState.restartPending = false;
          f1TelemetryState.restartPendingSinceOverallFrame = null;
          f1TelemetryState.restartConfirmedByReconciliation = false;
          f1TelemetryState.restartConfirmedOrigin = null;
          f1TelemetryState.restartConfirmedOverallFrame = null;
          f1TelemetryState.restartConfirmedAtMs = 0;
          f1TelemetryState.restartReconcilePendingOrigin = null;
          f1TelemetryState.restartReconcileAnchorOverallFrame = null;
          resetF1RestartReconciliationCounters(f1TelemetryState);
          f1TelemetryState.lastActiveScOverallFrame =
            header.overallFrameIdentifier;
          if (scType >= 1 && scType <= 3) {
            f1TelemetryState.safetyCarStatus = scType;
          }
          purgeObsoleteF1CombatAlerts('event_SCAR_deployed', nowMs);

          const alreadyAnnouncedBySessionPacket =
            prevScStatusBeforeScar === scType &&
            f1TelemetryState.lastSessionPacketAtMs > 0 &&
            nowMs - f1TelemetryState.lastSessionPacketAtMs <= 4000;

          if (
            !alreadyAnnouncedBySessionPacket &&
            !isF1SessionInTerminalState(f1TelemetryState) &&
            f1TelemetryState.alertsEnabled
          ) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            if (scType === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR) {
              enqueueF1VoiceAlert(
                'Safety Car Virtual ativado! Respeita o delta positivo, mantém a posição e poupa pneus.',
                3,
                nowMs,
                {
                  category: 'race_control',
                  frameIdentifier: header.frameIdentifier,
                }
              );
            } else if (scType === F1SafetyCarStatus.FORMATION_LAP) {
              enqueueF1VoiceAlert(
                'Volta de formação em curso. Aquece bem os pneus e os travões antes de alinhar na grelha.',
                1,
                nowMs,
                {
                  category: 'race_control',
                  frameIdentifier: header.frameIdentifier,
                }
              );
            } else {
              enqueueF1VoiceAlert(
                'Safety Car na pista! Respeita o delta, mantém a posição e avaliamos a janela de box se necessário.',
                3,
                nowMs,
                {
                  category: 'race_control',
                  frameIdentifier: header.frameIdentifier,
                }
              );
            }
          }
        } else if (evType === 1) {
          f1TelemetryState.restartPending = false;
          f1TelemetryState.restartPendingSinceOverallFrame = null;
          f1TelemetryState.restartConfirmedByReconciliation = false;
          f1TelemetryState.restartConfirmedOrigin = null;
          f1TelemetryState.restartConfirmedOverallFrame = null;
          f1TelemetryState.restartConfirmedAtMs = 0;
          f1TelemetryState.restartReconcilePendingOrigin = 'scar_returning';
          f1TelemetryState.restartReconcileAnchorOverallFrame =
            header.overallFrameIdentifier;
          resetF1RestartReconciliationCounters(f1TelemetryState);
          f1TelemetryState.restartReconcileObservedPitDuringPending =
            f1TelemetryState.pitStatus === 1 ||
            f1TelemetryState.pitStatus === 2;
          purgeObsoleteF1CombatAlerts(
            scType === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
              ? 'event_SCAR_vsc_ending'
              : 'event_SCAR_returning',
            nowMs
          );
          if (
            !isF1SessionInTerminalState(f1TelemetryState) &&
            f1TelemetryState.alertsEnabled
          ) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              scType === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
                ? 'Safety Car Virtual a terminar. Mantém o delta positivo e aguarda a bandeira verde oficial antes de atacar.'
                : 'Safety Car regressa às boxes. Prepara os pneus para o relançamento; ultrapassagens continuam proibidas.',
              2,
              nowMs,
              {
                category: 'race_control',
                frameIdentifier: header.frameIdentifier,
              }
            );
          }
        } else if (evType === 2) {
          f1TelemetryState.restartPending = true;
          f1TelemetryState.restartPendingSinceLap =
            f1TelemetryState.currentLap;
          f1TelemetryState.restartPendingSinceLapDist =
            f1TelemetryState.carLapDataByIndex[header.playerCarIndex]
              ?.lapDistance ?? null;
          f1TelemetryState.restartPendingSinceFrame = header.frameIdentifier;
          f1TelemetryState.restartPendingSinceOverallFrame =
            header.overallFrameIdentifier;
          f1TelemetryState.restartPendingSinceMs = nowMs;
          f1TelemetryState.restartConfirmedByReconciliation = false;
          f1TelemetryState.restartConfirmedOrigin = null;
          f1TelemetryState.restartConfirmedOverallFrame = null;
          f1TelemetryState.restartConfirmedAtMs = 0;
          f1TelemetryState.restartReconcilePendingOrigin = 'scar_returned';
          f1TelemetryState.restartReconcileAnchorOverallFrame =
            header.overallFrameIdentifier;
          resetF1RestartReconciliationCounters(f1TelemetryState);
          f1TelemetryState.restartReconcileObservedPitDuringPending =
            f1TelemetryState.pitStatus === 1 ||
            f1TelemetryState.pitStatus === 2;
          purgeObsoleteF1CombatAlerts('event_SCAR_returned', nowMs);
          if (
            !isF1SessionInTerminalState(f1TelemetryState) &&
            f1TelemetryState.alertsEnabled
          ) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              scType === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
                ? 'Safety Car Virtual em encerramento iminente. Mantém o delta e aguarda a confirmação oficial de bandeira verde.'
                : 'Safety Car recolheu às boxes. Recomeço iminente, aguarda a bandeira verde antes de atacar.',
              2,
              nowMs,
              {
                category: 'race_control',
                frameIdentifier: header.frameIdentifier,
              }
            );
          }
        } else if (evType === 3) {
          // SCAR Resume Race genuíno: nunca anula RED_FLAG nem invalidação pendente de Flashback
          const isCoherentWithRestartPending =
            f1TelemetryState.restartPendingSinceOverallFrame === null ||
            compareUint32FrameOrder(
              header.overallFrameIdentifier,
              f1TelemetryState.restartPendingSinceOverallFrame
            ) !== 'out_of_order';

          const isCoherentWithVehicleRedFlag =
            f1TelemetryState.vehicleRedFlagObservedAtOverallFrame === null ||
            compareUint32FrameOrder(
              header.overallFrameIdentifier,
              f1TelemetryState.vehicleRedFlagObservedAtOverallFrame
            ) === 'newer';
          if (
            !f1TelemetryState.redFlagActive &&
            !isF1VehicleRedFlagActive(f1TelemetryState, nowMs) &&
            isCoherentWithRestartPending &&
            isCoherentWithVehicleRedFlag
          ) {
            f1TelemetryState.safetyCarStatus = F1SafetyCarStatus.NONE;
            f1TelemetryState.sessionPacketConfirmedNeutralization = false;
            if (
              f1TelemetryState.vehicleRedFlagObserved &&
              f1TelemetryState.rdflPendingCounterFloor !== null
            ) {
              f1TelemetryState.rdflEndedAtOverallFrame =
                header.overallFrameIdentifier;
            }
            f1TelemetryState.vehicleRedFlagObserved = false;
            f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
            f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
            f1TelemetryState.vehicleRedFlagContradictionPending = false;
            f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
            f1TelemetryState.restartPending = false;
            f1TelemetryState.restartPendingSinceLap = 0;
            f1TelemetryState.restartPendingSinceLapDist = null;
            f1TelemetryState.restartPendingSinceFrame = null;
            f1TelemetryState.restartPendingSinceOverallFrame = null;
            f1TelemetryState.restartPendingSinceMs = 0;
            f1TelemetryState.restartConfirmedByReconciliation = false;
            f1TelemetryState.restartConfirmedOrigin = 'scar_resume';
            f1TelemetryState.restartConfirmedOverallFrame =
              header.overallFrameIdentifier >>> 0;
            f1TelemetryState.lastRestartCompletedOverallFrame =
              header.overallFrameIdentifier >>> 0;
            f1TelemetryState.restartConfirmedAtMs = nowMs;
            f1TelemetryState.restartReconcilePendingOrigin = null;
            f1TelemetryState.restartReconcileAnchorOverallFrame = null;
            resetF1RestartReconciliationCounters(f1TelemetryState);
            f1TelemetryState.lastConfirmedRestartAtMs = nowMs;
            const postScarRcState = evaluateF1RaceControlState(
              f1TelemetryState,
              nowMs
            );
            if (
              !alreadyAnnouncedByMultiSourceReconciliation &&
              !f1TelemetryState.raceStateInvalidatedByFlashback &&
              !isF1SessionInTerminalState(f1TelemetryState) &&
              f1TelemetryState.alertsEnabled
            ) {
              if (postScarRcState === 'GREEN') {
                f1TelemetryState.lastAlertAtMs = nowMs;
                const mechPostRestart = evaluateF1MechanicalSafetyForState(
                  f1TelemetryState,
                  nowMs
                );
                enqueueF1VoiceAlert(
                  mechPostRestart.status === 'CRITICAL'
                    ? 'Bandeira verde confirmada, mas o carro tem danos críticos. Gere o ritmo com máxima prudência e evita forçar ataques.'
                    : 'Bandeira verde, pista livre! Retoma o ritmo de corrida.',
                  2,
                  nowMs,
                  {
                    category: 'race_control',
                    frameIdentifier: header.frameIdentifier,
                  }
                );
              } else if (postScarRcState === 'YELLOW_LOCAL') {
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  'Safety Car encerrado, mas há bandeira amarela no teu setor. Mantém prudência e não ultrapasses até pista livre.',
                  2,
                  nowMs,
                  {
                    category: 'race_control',
                    frameIdentifier: header.frameIdentifier,
                  }
                );
              }
            }
          }
        }

        f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
          f1TelemetryState,
          nowMs
        );
        recordF1RaceStateFrameSnapshot(
          header.frameIdentifier,
          header.overallFrameIdentifier,
          nowMs,
          f1TelemetryState
        );
      }
    } else if (eventCode === 'DRSE') {
      // HF-2026-RC (C3) & HF-2026-RC.1: Evento oficial DRSE (DRS Enabled pela Direção de Corrida)
      // só é retido como evidência positiva quando estritamente posterior ao último SC ativo e à âncora,
      // sem neutralização ativa, sem bandeira amarela/vermelha e sem contradição/Flashback pendente.
      if (hasPendingScRestartPhase(f1TelemetryState)) {
        const anchorOverall =
          f1TelemetryState.restartReconcileAnchorOverallFrame ??
          f1TelemetryState.restartPendingSinceOverallFrame ??
          f1TelemetryState.scarLastOverallFrame;
        const drsePostAnchor =
          anchorOverall === null ||
          compareUint32FrameOrder(
            header.overallFrameIdentifier,
            anchorOverall
          ) === 'newer';
        const drsePostActiveSc =
          f1TelemetryState.lastActiveScOverallFrame === null ||
          compareUint32FrameOrder(
            header.overallFrameIdentifier,
            f1TelemetryState.lastActiveScOverallFrame
          ) === 'newer';
        const drseAllowedContext =
          f1TelemetryState.safetyCarStatus === F1SafetyCarStatus.NONE &&
          f1TelemetryState.postScarResumeLagScType === null &&
          !f1TelemetryState.redFlagActive &&
          !f1TelemetryState.vehicleRedFlagObserved &&
          !isF1VehicleRedFlagActive(f1TelemetryState, nowMs) &&
          !f1TelemetryState.raceStateInvalidatedByFlashback &&
          !f1TelemetryState.scarContradictionActive &&
          !isF1PlayerInLocalYellowZone(f1TelemetryState, nowMs) &&
          f1TelemetryState.vehicleFiaFlags !== 3 &&
          f1TelemetryState.vehicleFiaFlags !== 4 &&
          (f1TelemetryState.vehicleFiaFlags === null ||
            f1TelemetryState.vehicleFiaFlags >= 0);

        if (drsePostAnchor && drsePostActiveSc && drseAllowedContext) {
          f1TelemetryState.restartReconcileDrsEnabledOverallFrame =
            header.overallFrameIdentifier >>> 0;
          tryReconcileF1RestartPendingFromEvidence(
            f1TelemetryState,
            'event_DRSE',
            header.overallFrameIdentifier,
            header.frameIdentifier,
            nowMs
          );
        } else if (!drsePostAnchor || !drsePostActiveSc) {
          recordF1RaceControlRejectedEvent({
            packetId: 3,
            eventCode: 'DRSE',
            reason: 'out_of_order_frame',
            detail: 'drse_older_than_active_sc_or_anchor',
            overallFrameIdentifier: header.overallFrameIdentifier,
            frameIdentifier: header.frameIdentifier,
            atMs: nowMs,
          });
        }
      }
    } else if (eventCode === 'DRSD') {
      f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
    } else if (eventCode === 'RDFL') {
      const wasAlreadyRedFlagActive = f1TelemetryState.redFlagActive;
      const wasAlreadyInRedFlagSuspension =
        f1TelemetryState.redFlagActive ||
        f1TelemetryState.vehicleRedFlagObserved;
      f1TelemetryState.redFlagActive = true;
      if (
        !wasAlreadyRedFlagActive ||
        f1TelemetryState.redFlagActivatedAtFrame === null
      ) {
        f1TelemetryState.redFlagActivatedAtFrame = header.frameIdentifier;
        f1TelemetryState.redFlagActivatedAtOverallFrame =
          header.overallFrameIdentifier;
      }
      if (
        !wasAlreadyInRedFlagSuspension &&
        f1TelemetryState.numRedFlags !== null &&
        !f1TelemetryState.redFlagCounterRecalibrationPending
      ) {
        const expectedMinCounter = f1TelemetryState.numRedFlags + 1;
        f1TelemetryState.rdflPendingCounterFloor =
          f1TelemetryState.rdflPendingCounterFloor === null
            ? expectedMinCounter
            : Math.max(
                f1TelemetryState.rdflPendingCounterFloor,
                expectedMinCounter
              );
        f1TelemetryState.rdflEndedAtOverallFrame = null;
      }
      f1TelemetryState.restartPending = false;
      f1TelemetryState.restartPendingSinceOverallFrame = null;
      f1TelemetryState.scarContradictionActive = false;
      f1TelemetryState.postScarResumeLagScType = null;
      f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
      f1TelemetryState.postScarResumeLagFirstAtMs = 0;
      f1TelemetryState.restartConfirmedByReconciliation = false;
      f1TelemetryState.restartReconcilePendingOrigin = null;
      f1TelemetryState.restartReconcileAnchorOverallFrame = null;
      resetF1RestartReconciliationCounters(f1TelemetryState);
      purgeObsoleteF1CombatAlerts('event_RDFL', nowMs);
      if (
        !wasAlreadyInRedFlagSuspension &&
        !isF1SessionInTerminalState(f1TelemetryState) &&
        f1TelemetryState.alertsEnabled
      ) {
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Bandeira vermelha! Corrida suspensa pela direção de corrida. Reduz a velocidade e segue as instruções oficiais em pista.',
          3,
          nowMs,
          {
            category: 'race_control',
            frameIdentifier: header.frameIdentifier,
          }
        );
      }
      f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
        f1TelemetryState,
        nowMs
      );
      recordF1RaceStateFrameSnapshot(
        header.frameIdentifier,
        header.overallFrameIdentifier,
        nowMs,
        f1TelemetryState
      );
    } else if (eventCode === 'CHQF') {
      f1TelemetryState.chequeredFlagAtMs = nowMs;
      transitionF1SessionLifecycle('CHEQUERED', {
        nowMs,
        reason: 'event_CHQF',
      });
    } else if (eventCode === 'RCWN') {
      const winnerIdx = msg.readUInt8(33);
      f1TelemetryState.raceWinnerVehicleIdx = winnerIdx;
      if (winnerIdx === header.playerCarIndex) {
        f1TelemetryState.position = 1;
        f1TelemetryState.lastAnnouncedPosition = 1;
        f1TelemetryState.candidatePosition = 1;
        f1TelemetryState.playerResultStatus = F1PlayerResultStatus.FINISHED;
        transitionF1SessionLifecycle('PLAYER_FINISHED', {
          nowMs,
          reason: 'event_RCWN_player',
          resultStatus: F1PlayerResultStatus.FINISHED,
          isRaceWinner: true,
          emitTerminalCallout: true,
        });
      } else if (
        f1TelemetryState.sessionLifecycleState === 'INACTIVE' ||
        f1TelemetryState.sessionLifecycleState === 'ACTIVE'
      ) {
        // Outro piloto venceu a corrida; o jogador pode ainda estar a concluir a última volta!
        transitionF1SessionLifecycle('CHEQUERED', {
          nowMs,
          reason: 'event_RCWN_other',
        });
      }
    } else if (eventCode === 'SEND') {
      transitionF1SessionLifecycle('SESSION_ENDED', {
        nowMs,
        reason: 'event_SEND',
      });
    } else if (eventCode === 'FLBK') {
      // INT-01 HOTFIX 02 (H2-P3-02): F1_EVENT_PACKET_SIZE_BYTES (45B) já garante msg.length >= 41
      // para leitura segura de flashbackFrameIdentifier (33..36) e flashbackSessionTime (37..40).
      // Frame 0 é aceite como alvo legítimo; 0xFFFFFFFF ou sessionTime inválido recorrem ao frame do cabeçalho.
      // O valor de retorno de pruneF1DeduplicationOnFlashback evita marcar eventos duplicados como novo Flashback.
      const rawFlbkTargetFrame = msg.readUInt32LE(33);
      const rawFlbkSessionTime = msg.readFloatLE(37);
      const flbkSessionTimeValid =
        Number.isFinite(rawFlbkSessionTime) && rawFlbkSessionTime >= 0;
      const resolvedFlbkTargetFrame =
        rawFlbkTargetFrame !== 0xffffffff && flbkSessionTimeValid
          ? rawFlbkTargetFrame
          : header.frameIdentifier;
      flashbackDetected = pruneF1DeduplicationOnFlashback(
        resolvedFlbkTargetFrame,
        header.overallFrameIdentifier,
        nowMs
      );
    } else if (eventCode === 'COLL') {
      const v1 = msg.readUInt8(33);
      const v2 = msg.readUInt8(34);
      const collisionSeverity: F1CollisionSeverity =
        packetFormat === 2026
          ? msg.readUInt8(35) === 0
            ? 'LOW'
            : msg.readUInt8(35) === 1
            ? 'MEDIUM'
            : 'HIGH'
          : null;

      const involvesPlayer =
        v1 === header.playerCarIndex || v2 === header.playerCarIndex;

      if (involvesPlayer && !isF1SessionInTerminalState(f1TelemetryState)) {
        if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
          transitionF1SessionLifecycle('ACTIVE', {
            nowMs,
            reason: 'event_COLL_player',
          });
        }

        const minV = Math.min(v1, v2);
        const maxV = Math.max(v1, v2);
        const pairKey = `${minV}:${maxV}`;

        // Deduplicação por (sessionUID, min(v1,v2), max(v1,v2)) na janela de 4s enquanto o incidente não foi resolvido,
        // ou na janela curta de 1500ms para pacotes COLL duplicados do mesmo embate
        const isDuplicateCollision = collisionDedupTable.some(
          (entry) =>
            entry.sessionUID === f1TelemetryState.sessionUID &&
            entry.pairKey === pairKey &&
            ((!entry.resolved &&
              nowMs - entry.collisionAtMs <= F1_COLLISION_DEDUP_WINDOW_MS) ||
              nowMs - entry.collisionAtMs <= 1500)
        );

        if (!isDuplicateCollision) {
          const lastSnap = f1TelemetryState.lastDamageSnapshot;
          const hasValidBaseline =
            lastSnap !== null &&
            lastSnap.sessionUID === f1TelemetryState.sessionUID &&
            lastSnap.playerCarIndex === header.playerCarIndex &&
            isF1PacketCategoryFresh('carDamage', nowMs) &&
            compareUint32FrameOrder(
              header.overallFrameIdentifier,
              lastSnap.overallFrameIdentifier
            ) === 'newer';

          const baselineSnapshot: F1CarDamageSnapshot | null = hasValidBaseline
            ? {
                ...lastSnap,
                tyresWear: { ...lastSnap.tyresWear },
                tyresDamage: { ...lastSnap.tyresDamage },
                brakesDamage: { ...lastSnap.brakesDamage },
                tyreBlisters: { ...lastSnap.tyreBlisters },
              }
            : null;

          const incidentId = `coll_${f1TelemetryState.sessionUID}_${header.overallFrameIdentifier}_${nowMs}`;
          const otherVehicleIdx = v1 === header.playerCarIndex ? v2 : v1;

          collisionDedupTable.push({
            sessionUID: f1TelemetryState.sessionUID,
            pairKey,
            incidentId,
            collisionAtMs: nowMs,
            overallFrameIdentifier: header.overallFrameIdentifier,
            frameIdentifier: header.frameIdentifier,
            resolved: false,
          });
          if (collisionDedupTable.length > F1_MAX_DEDUP_ENTRIES) {
            collisionDedupTable.shift();
          }

          f1TelemetryState.pendingCollisionInspection = {
            incidentId,
            sessionUID: f1TelemetryState.sessionUID,
            playerCarIndex: header.playerCarIndex,
            collisionAtMs: nowMs,
            collisionFrameIdentifier: header.overallFrameIdentifier,
            vehicle1Idx: v1,
            vehicle2Idx: v2,
            otherVehicleIdx,
            collisionSeverity,
            inspectionState: 'WAITING_POST_DAMAGE',
            stage1AlertEmitted: false,
            baselineDamageSnapshot: baselineSnapshot,
            resolutionSummaryPt:
              'Contacto confirmado. Ainda estou a aguardar dados atualizados para verificar os danos.',
          };
        }
      }
    } else if (eventCode === 'PENA') {
      const penaltyType = msg.readUInt8(33);
      const infringementType = msg.readUInt8(34);
      const vehicleIdx = msg.readUInt8(35);
      const otherVehicleIdx = msg.readUInt8(36);
      const timeSec = msg.readUInt8(37);
      const lapNum = msg.readUInt8(38);
      const placesGained = msg.readUInt8(39);

      // Só processar penalizações e avisos dirigidos ao carro do jogador (vehicleIdx === playerCarIndex)
      if (vehicleIdx === header.playerCarIndex) {
        if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
          transitionF1SessionLifecycle('ACTIVE', {
            nowMs,
            reason: 'event_PENA_player',
          });
        }

        const currentUid = f1TelemetryState.sessionUID;
        const isDuplicatePenalty = isDuplicatePenaEvent({
          sessionUID: currentUid,
          vehicleIdx,
          otherVehicleIdx,
          penaltyType,
          infringementType,
          lapNum,
          timeSec,
          placesGained,
          overallFrameIdentifier: header.overallFrameIdentifier,
          frameIdentifier: header.frameIdentifier,
          sessionTime: header.sessionTime,
          nowMs,
        });

        if (!isDuplicatePenalty) {
          const penKey = `${currentUid}:${vehicleIdx}:${otherVehicleIdx}:${penaltyType}:${infringementType}:${lapNum}:${timeSec}:${placesGained}:${header.frameIdentifier}`;
          penaltyDedupTable.push({
            key: penKey,
            sessionUID: currentUid,
            vehicleIdx,
            otherVehicleIdx,
            penaltyType,
            infringementType,
            lapNum,
            timeSec,
            placesGained,
            recordedAtMs: nowMs,
            overallFrameIdentifier: header.overallFrameIdentifier,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
          });
          if (penaltyDedupTable.length > F1_MAX_DEDUP_ENTRIES) {
            penaltyDedupTable.shift();
          }

          const classified = classifyF1PenaltyEvent({
            penaltyType,
            infringementType,
            otherVehicleIdx,
            timeSec,
            lapNum,
            currentLap: f1TelemetryState.currentLap,
          });

          const record: F1PenaltyEventRecord = {
            sessionUID: currentUid,
            recordedAtMs: nowMs,
            overallFrameIdentifier: header.overallFrameIdentifier,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            penaltyType,
            penaltyTypeLabelPt: classified.penaltyTypeLabelPt,
            infringementType,
            infringementTypeLabelPt: classified.infringementCausePt,
            vehicleIdx,
            otherVehicleIdx,
            timeSec,
            lapNum,
            placesGained,
          };

          f1TelemetryState.lastPenaltyRecord = record;
          f1TelemetryState.penaltyHistory.push(record);
          if (f1TelemetryState.penaltyHistory.length > 50) {
            f1TelemetryState.penaltyHistory.shift();
          }

          if (penaltyType === 0) {
            lastPenaDriveThroughAtMs = nowMs;
          } else if (penaltyType === 1) {
            lastPenaStopGoAtMs = nowMs;
          } else if (penaltyType === 4) {
            lastPenaTimePenaltyAtMs = nowMs;
          } else if (penaltyType === 5) {
            lastPenaWarningAtMs = nowMs;
          }

          const targetLap =
            lapNum > 0 ? lapNum : f1TelemetryState.currentLap;
          let shouldEmitAlert = true;
          let alertMsg = classified.radioMessagePt;

          if (penaltyType >= 10 && penaltyType <= 15) {
            const unrecordedLaps = classified.affectedLaps.filter(
              (affectedLap) => !hasInvalidatedLapDedup(currentUid, affectedLap)
            );
            for (const affectedLap of classified.affectedLaps) {
              recordInvalidatedLapDedup({
                sessionUID: currentUid,
                lapNum: affectedLap,
                frameIdentifier: header.frameIdentifier,
                overallFrameIdentifier: header.overallFrameIdentifier,
                sessionTime: header.sessionTime,
                recordedAtMs: nowMs,
                source: 'PENA',
              });
            }
            if (classified.affectedLaps.length > 0 && unrecordedLaps.length === 0) {
              // Todas as voltas afetadas já tinham sido anunciadas (ex.: via Packet 2 LapData anterior)
              shouldEmitAlert = false;
            } else if (
              (penaltyType === 11 || penaltyType === 13) &&
              unrecordedLaps.length === 1 &&
              targetLap > 0 &&
              unrecordedLaps[0] === targetLap + 1 &&
              (f1TelemetryState.currentLap === 0 ||
                targetLap === f1TelemetryState.currentLap)
            ) {
              const hasPendingBasicLapInvalid =
                f1TelemetryState.pendingVoiceAlerts.some(
                  (a) => a.category === 'lap_invalid'
                );
              if (hasPendingBasicLapInvalid) {
                // Atualiza o alerta ainda não falado para a frase completa (atual + próxima)
                f1TelemetryState.pendingVoiceAlerts =
                  f1TelemetryState.pendingVoiceAlerts.filter((a) => {
                    if (a.category === 'lap_invalid') {
                      transitionRadioAlertServerState(
                        a.alertId,
                        'CANCELLED',
                        nowMs,
                        'superseded_by_detailed_lap_invalid'
                      );
                      return false;
                    }
                    return true;
                  });
                alertMsg = classified.radioMessagePt;
              } else {
                const isWithoutReason =
                  penaltyType === 13 || infringementType === 54;
                alertMsg = isWithoutReason
                  ? 'A próxima volta também foi invalidada.'
                  : `A próxima volta também foi invalidada por ${classified.infringementCausePt}.`;
              }
            } else if (
              (penaltyType === 14 || penaltyType === 15) &&
              unrecordedLaps.length === 1 &&
              targetLap > 1 &&
              unrecordedLaps[0] === targetLap - 1 &&
              (f1TelemetryState.currentLap === 0 ||
                targetLap === f1TelemetryState.currentLap)
            ) {
              const hasPendingBasicLapInvalid =
                f1TelemetryState.pendingVoiceAlerts.some(
                  (a) => a.category === 'lap_invalid'
                );
              if (hasPendingBasicLapInvalid) {
                f1TelemetryState.pendingVoiceAlerts =
                  f1TelemetryState.pendingVoiceAlerts.filter((a) => {
                    if (a.category === 'lap_invalid') {
                      transitionRadioAlertServerState(
                        a.alertId,
                        'CANCELLED',
                        nowMs,
                        'superseded_by_detailed_lap_invalid'
                      );
                      return false;
                    }
                    return true;
                  });
                alertMsg = classified.radioMessagePt;
              } else {
                const isWithoutReason =
                  penaltyType === 15 || infringementType === 54;
                alertMsg = isWithoutReason
                  ? 'A volta anterior também foi invalidada.'
                  : `A volta anterior também foi invalidada por ${classified.infringementCausePt}.`;
              }
            }
          } else if (classified.correlationKind !== null) {
            const penSecondsForCorrelation =
              penaltyType === 4 && timeSec > 0 && timeSec < 255
                ? timeSec
                : undefined;
            const warnSubkindForCorrelation:
              | 'corner_cutting'
              | 'other_warning'
              | undefined =
              penaltyType === 5
                ? infringementType === 7 ||
                  infringementType === 8 ||
                  infringementType === 9
                  ? 'corner_cutting'
                  : 'other_warning'
                : undefined;
            const alreadyAnnouncedByLapData = tryConsumeRaceControlCounterpart({
              sessionUID: currentUid,
              kind: classified.correlationKind,
              counterpartSource: 'LAP_DATA',
              lapNum: targetLap,
              frameIdentifier: header.frameIdentifier,
              sessionTime: header.sessionTime,
              nowMs,
              penaltySeconds: penSecondsForCorrelation,
              warningSubkind: warnSubkindForCorrelation,
            });
            if (alreadyAnnouncedByLapData) {
              shouldEmitAlert = false;
            } else {
              recordRaceControlSourceEvent({
                sessionUID: currentUid,
                kind: classified.correlationKind,
                source: 'PENA',
                lapNum: targetLap,
                frameIdentifier: header.frameIdentifier,
                overallFrameIdentifier: header.overallFrameIdentifier,
                sessionTime: header.sessionTime,
                recordedAtMs: nowMs,
                penaltySeconds: penSecondsForCorrelation,
                warningSubkind: warnSubkindForCorrelation,
              });
            }
          }

          if (
            shouldEmitAlert &&
            !isF1SessionInTerminalState(f1TelemetryState) &&
            f1TelemetryState.alertsEnabled
          ) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(alertMsg, classified.priority, nowMs, {
              category: classified.category,
              frameIdentifier: header.frameIdentifier,
              allowVerifiedRepeat: penaltyType === 4 || penaltyType === 5,
            });
          }
        }
      } else if (
        getActiveOpponentWatchCount() > 0 &&
        !isF1SessionInTerminalState(f1TelemetryState)
      ) {
        evaluateOpponentWatchesOnPenaltyEvent({
          state: f1TelemetryState,
          eventCode: 'PENA',
          vehicleIdx,
          penaltyType,
          infringementType,
          otherVehicleIdx,
          timeSec,
          lapNum,
          placesGained,
          frameIdentifier: header.frameIdentifier,
          nowMs,
          dispatcher: dispatchOpponentWatchRadioAlert,
        });
      }
    } else if (eventCode === 'DTSV') {
      const dtVehIdx = msg.readUInt8(33);
      if (dtVehIdx === header.playerCarIndex) {
        f1TelemetryState.lastDriveThroughServedAtMs = nowMs;
        if (
          !isF1SessionInTerminalState(f1TelemetryState) &&
          f1TelemetryState.alertsEnabled
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Passagem pela via das boxes cumprida. Podes retomar o ritmo normal.',
            2,
            nowMs,
            { category: 'penalty_served' }
          );
        }
      } else if (
        getActiveOpponentWatchCount() > 0 &&
        !isF1SessionInTerminalState(f1TelemetryState)
      ) {
        evaluateOpponentWatchesOnPenaltyEvent({
          state: f1TelemetryState,
          eventCode: 'DTSV',
          vehicleIdx: dtVehIdx,
          frameIdentifier: header.frameIdentifier,
          nowMs,
          dispatcher: dispatchOpponentWatchRadioAlert,
        });
      }
    } else if (eventCode === 'SGSV') {
      const sgVehIdx = msg.readUInt8(33);
      const sgStopTime = msg.readFloatLE(34);
      if (sgVehIdx === header.playerCarIndex) {
        f1TelemetryState.lastStopGoServedAtMs = nowMs;
        f1TelemetryState.lastServedStopGoTimeSec = Number(
          sgStopTime.toFixed(1)
        );
        if (
          !isF1SessionInTerminalState(f1TelemetryState) &&
          f1TelemetryState.alertsEnabled
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(
            'Penalização de Stop and Go cumprida. Saída limpa, foca no aquecimento dos pneus.',
            2,
            nowMs,
            { category: 'penalty_served' }
          );
        }
      } else if (
        getActiveOpponentWatchCount() > 0 &&
        !isF1SessionInTerminalState(f1TelemetryState)
      ) {
        evaluateOpponentWatchesOnPenaltyEvent({
          state: f1TelemetryState,
          eventCode: 'SGSV',
          vehicleIdx: sgVehIdx,
          timeSec: Math.round(sgStopTime),
          frameIdentifier: header.frameIdentifier,
          nowMs,
          dispatcher: dispatchOpponentWatchRadioAlert,
        });
      }
    }

    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 6 = Car Telemetry Packet (Velocidade, Marcha, RPM, DRS Ativo, Temperaturas de Pneus e Motor)
  // ==========================================================================
  if (packetId === 6) {
    const tSpec = formatSpec.carTelemetryPacket;
    const layout6 = resolveStrictCarPacketBase(
      tSpec.officialStride,
      tSpec.officialTrailingBytes
    );
    if (!layout6) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }
    const { base } = layout6;
    const engTempByteLen = tSpec.engineTempType === 'uint8' ? 1 : 2;
    if (base + tSpec.engineTempOffset + engTempByteLen > msg.length) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[6] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[6] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[6] = nowMs;
    f1TelemetryState.hasCarTelemetryPacket = true;
    f1TelemetryState.lastCarTelemetryPacketAtMs = nowMs;

    if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'packet_6_telemetry',
      });
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    // Offset 0: m_speed (uint16), +2: m_throttle (float), +6: m_steer (float), +10: m_brake (float)
    const spd = msg.readUInt16LE(base);
    if (spd >= 0 && spd <= 420) {
      f1TelemetryState.speedKmh = spd;
    }
    const throttleVal = msg.readFloatLE(base + 2);
    const steerVal = msg.readFloatLE(base + 6);
    const brakeVal = msg.readFloatLE(base + 10);
    if (Number.isFinite(throttleVal) && throttleVal >= 0 && throttleVal <= 1.05) {
      f1TelemetryState.throttle = Math.min(1, Math.max(0, throttleVal));
    }
    if (Number.isFinite(steerVal) && steerVal >= -1.05 && steerVal <= 1.05) {
      f1TelemetryState.steer = Math.min(1, Math.max(-1, steerVal));
    }
    if (Number.isFinite(brakeVal) && brakeVal >= 0 && brakeVal <= 1.05) {
      f1TelemetryState.brake = Math.min(1, Math.max(0, brakeVal));
    }

    // Offset 15: m_gear (int8), Offset 16: m_engineRPM (uint16), Offset 18: m_drs (uint8)
    const gear = msg.readInt8(base + 15);
    const rpm = msg.readUInt16LE(base + 16);
    const drs = msg.readUInt8(base + 18);
    if (gear >= -1 && gear <= 8) f1TelemetryState.gear = gear;
    if (rpm >= 0 && rpm <= 18000) f1TelemetryState.engineRpm = rpm;
    if (drs === 0 || drs === 1) f1TelemetryState.drsActive = drs === 1;

    // Offset 22..29: m_brakesTemperature[4] (uint16LE[4]: RL, RR, FL, FR)
    if (base + 30 <= msg.length) {
      const bRL = msg.readUInt16LE(base + 22);
      const bRR = msg.readUInt16LE(base + 24);
      const bFL = msg.readUInt16LE(base + 26);
      const bFR = msg.readUInt16LE(base + 28);
      if (
        bRL <= 2000 &&
        bRR <= 2000 &&
        bFL <= 2000 &&
        bFR <= 2000
      ) {
        f1TelemetryState.brakesTempC = {
          rl: bRL,
          rr: bRR,
          fl: bFL,
          fr: bFR,
        };
      }
    }

    // Offset 30..33: m_tyresSurfaceTemperature[4] (uint8[4]: RL, RR, FL, FR)
    // Offset 34..37: m_tyresInnerTemperature[4] (uint8[4]: RL, RR, FL, FR)
    // Offset 38: m_engineTemperature (2023/2024/2025 = uint16 [offsets 38..39]; 2026 = uint8 [offset 38, tyresPressure começa no 39])
    const sRL = msg.readUInt8(base + 30);
    const sRR = msg.readUInt8(base + 31);
    const sFL = msg.readUInt8(base + 32);
    const sFR = msg.readUInt8(base + 33);
    if (sRL >= 0 && sRL <= 220 && sFL >= 0 && sFL <= 220) {
      f1TelemetryState.tyresSurfaceTempC = {
        rl: sRL,
        rr: sRR,
        fl: sFL,
        fr: sFR,
      };
    }
    const iRL = msg.readUInt8(base + 34);
    const iRR = msg.readUInt8(base + 35);
    const iFL = msg.readUInt8(base + 36);
    const iFR = msg.readUInt8(base + 37);
    if (iRL >= 0 && iRL <= 230 && iFL >= 0 && iFL <= 230) {
      f1TelemetryState.tyresInnerTempC = {
        rl: iRL,
        rr: iRR,
        fl: iFL,
        fr: iFR,
      };
    }
    const engTemp =
      tSpec.engineTempType === 'uint8'
        ? msg.readUInt8(base + tSpec.engineTempOffset)
        : msg.readUInt16LE(base + tSpec.engineTempOffset);
    if (engTemp >= 0 && engTemp <= 190) {
      f1TelemetryState.engineTempC = engTemp;
    }

    // Offset +40 (2025) / +39 (2026): m_tyresPressure[4] (float32LE[4]: RL, RR, FL, FR)
    if (base + tSpec.tyresPressureOffset + 16 <= msg.length) {
      const pRL = msg.readFloatLE(base + tSpec.tyresPressureOffset);
      const pRR = msg.readFloatLE(base + tSpec.tyresPressureOffset + 4);
      const pFL = msg.readFloatLE(base + tSpec.tyresPressureOffset + 8);
      const pFR = msg.readFloatLE(base + tSpec.tyresPressureOffset + 12);
      if (
        Number.isFinite(pRL) &&
        Number.isFinite(pRR) &&
        Number.isFinite(pFL) &&
        Number.isFinite(pFR) &&
        pRL >= 0 &&
        pRL <= 50 &&
        pRR >= 0 &&
        pRR <= 50 &&
        pFL >= 0 &&
        pFL <= 50 &&
        pFR >= 0 &&
        pFR <= 50
      ) {
        f1TelemetryState.tyresPressurePsi = {
          rl: pRL,
          rr: pRR,
          fl: pFL,
          fr: pFR,
        };
      }
    }

    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );
    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 7 = Car Status Packet (Combustível, Bateria ERS %, Modo ERS, Composto de Pneu, Idade, DRS Permitido)
  // ==========================================================================
  if (packetId === 7) {
    const stSpec = formatSpec.carStatusPacket;
    const layout7 = resolveStrictCarPacketBase(
      stSpec.officialStride,
      stSpec.officialTrailingBytes
    );
    if (!layout7) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }
    const { base, stride } = layout7;
    const ersOffset =
      stride >= 55 ? formatSpec.carStatusPacket.ersOffset : 29;
    if (base + ersOffset + 5 > msg.length) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    let rawFiaFlag = 0;
    if (stride >= 55 && base + 29 <= msg.length) {
      rawFiaFlag = msg.readInt8(base + 28);
      if (rawFiaFlag < -1 || rawFiaFlag > 4) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[7] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[7] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[7] = nowMs;
    f1TelemetryState.hasCarStatusPacket = true;
    f1TelemetryState.lastCarStatusPacketAtMs = nowMs;
    f1TelemetryState.carStatusInvalidatedByFlashback = false;
    const wasAlreadyInRedFlagSuspension =
      f1TelemetryState.redFlagActive ||
      f1TelemetryState.vehicleRedFlagObserved ||
      isF1EffectiveRedFlagActive(f1TelemetryState, nowMs);
    f1TelemetryState.vehicleFiaFlags = rawFiaFlag;
    f1TelemetryState.vehicleFiaFlagsLastFrame = header.frameIdentifier;
    f1TelemetryState.vehicleFiaFlagsLastOverallFrame =
      header.overallFrameIdentifier;
    f1TelemetryState.vehicleFiaFlagsSessionUID = f1TelemetryState.sessionUID;
    // DEF-02 & DEF-04: Packet 7 (CarStatus) NUNCA limpa `raceStateInvalidatedByFlashback`, `redFlagActive` (RDFL/Packet 1),
    // `restartPending`, `scarContradictionActive`, nem sintetiza `scarEventType = 3` a partir de `vehicleFiaFlags === 1`.
    // P1-01 (F1.6-B HF01) & HF-F1-B.2: `vehicleFiaFlags === 4` (Bandeira Vermelha) participa na reconciliação unificada
    // das 3 fontes (Packet 1, RDFL e Packet 7), purga imediatamente alertas ofensivos, regista o teto de contador
    // pendente da mesma suspensão e exige reconciliação coerente antes de regressar a GREEN.
    if (rawFiaFlag === 4) {
      f1TelemetryState.vehicleRedFlagObserved = true;
      f1TelemetryState.vehicleRedFlagObservedAtFrame = header.frameIdentifier;
      f1TelemetryState.vehicleRedFlagObservedAtOverallFrame =
        header.overallFrameIdentifier;
      f1TelemetryState.vehicleRedFlagContradictionPending = false;
      f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
      f1TelemetryState.restartReconcileVehicleGreenCount = 0;
      f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
      f1TelemetryState.postScarResumeLagScType = null;
      f1TelemetryState.postScarResumeLagFirstOverallFrame = null;
      f1TelemetryState.postScarResumeLagFirstAtMs = 0;
      if (
        !wasAlreadyInRedFlagSuspension &&
        f1TelemetryState.numRedFlags !== null &&
        !f1TelemetryState.redFlagCounterRecalibrationPending
      ) {
        const expectedMinCounter = f1TelemetryState.numRedFlags + 1;
        f1TelemetryState.rdflPendingCounterFloor =
          f1TelemetryState.rdflPendingCounterFloor === null
            ? expectedMinCounter
            : Math.max(
                f1TelemetryState.rdflPendingCounterFloor,
                expectedMinCounter
              );
        f1TelemetryState.rdflEndedAtOverallFrame = null;
      }
      purgeObsoleteF1CombatAlerts('vehicle_fia_red', nowMs);
      if (
        !wasAlreadyInRedFlagSuspension &&
        !isF1SessionInTerminalState(f1TelemetryState) &&
        f1TelemetryState.alertsEnabled
      ) {
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Bandeira vermelha! Corrida suspensa pela direção de corrida. Reduz a velocidade e segue as instruções oficiais em pista.',
          3,
          nowMs,
          {
            category: 'race_control',
            frameIdentifier: header.frameIdentifier,
          }
        );
      }
      recordF1RaceStateFrameSnapshot(
        header.frameIdentifier,
        header.overallFrameIdentifier,
        nowMs,
        f1TelemetryState
      );
    } else if (rawFiaFlag === 3 || rawFiaFlag < 0) {
      if (f1TelemetryState.vehicleRedFlagObserved) {
        f1TelemetryState.vehicleRedFlagContradictionPending = true;
        f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
      }
      f1TelemetryState.restartReconcileVehicleGreenCount = 0;
      f1TelemetryState.restartReconcileMarshalGreenCount = 0;
      f1TelemetryState.restartReconcileDrsEnabledOverallFrame = null;
      purgeObsoleteF1CombatAlerts(
        rawFiaFlag === 3 ? 'vehicle_fia_yellow' : 'vehicle_fia_invalid',
        nowMs
      );
    } else if (f1TelemetryState.vehicleRedFlagObserved) {
      // Um único pacote verde/neutro contraditório após vehicleFiaFlags === 4 NUNCA limpa a restrição isoladamente.
      // Só limpa quando NÃO há redFlagActive global (RDFL/Packet 1), chegou Packet 1 pós-bandeira-vermelha
      // em regime livre (safetyCarStatus === 0, sem zonas amarelas locais) e existem >= 2 frames verdes coerentes.
      const sessionOverall = f1TelemetryState.lastOverallFrameByPacketId[1];
      const hasNewerCoherentGreenSession =
        !f1TelemetryState.redFlagActive &&
        !f1TelemetryState.raceStateInvalidatedByFlashback &&
        isF1PacketCategoryFresh(
          'session',
          nowMs,
          F1_RACE_CONTROL_SESSION_MAX_AGE_MS,
          f1TelemetryState
        ) &&
        f1TelemetryState.safetyCarStatus === F1SafetyCarStatus.NONE &&
        typeof sessionOverall === 'number' &&
        (f1TelemetryState.vehicleRedFlagObservedAtOverallFrame === null ||
          compareUint32FrameOrder(
            sessionOverall,
            f1TelemetryState.vehicleRedFlagObservedAtOverallFrame
          ) === 'newer');

      if (rawFiaFlag === 1 && hasNewerCoherentGreenSession) {
        f1TelemetryState.vehicleRedFlagGreenConfirmCount += 1;
        if (f1TelemetryState.vehicleRedFlagGreenConfirmCount >= 2) {
          if (f1TelemetryState.rdflPendingCounterFloor !== null) {
            f1TelemetryState.rdflEndedAtOverallFrame =
              header.overallFrameIdentifier;
          }
          f1TelemetryState.vehicleRedFlagObserved = false;
          f1TelemetryState.vehicleRedFlagObservedAtFrame = null;
          f1TelemetryState.vehicleRedFlagObservedAtOverallFrame = null;
          f1TelemetryState.vehicleRedFlagContradictionPending = false;
          f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
          f1TelemetryState.lastConfirmedRestartAtMs = nowMs;
        } else {
          f1TelemetryState.vehicleRedFlagContradictionPending = true;
        }
      } else {
        f1TelemetryState.vehicleRedFlagContradictionPending = true;
        f1TelemetryState.vehicleRedFlagGreenConfirmCount = 0;
      }
    } else if (hasPendingScRestartPhase(f1TelemetryState)) {
      // HF-2026-RC (C): Packet 7 NUNCA limpa sozinho `restartPending` nem sintetiza `SCAR(3)`,
      // mas fornece evidência positiva (`vehicleFiaFlags === 1`) pós-âncora para a reconciliação
      // multi-fonte com Packet 1 (`>= 2` pacotes `scStatus=0`) e Packet 2 fresco.
      if (rawFiaFlag === 1) {
        const anchorOverall =
          f1TelemetryState.restartReconcileAnchorOverallFrame ??
          f1TelemetryState.restartPendingSinceOverallFrame ??
          f1TelemetryState.scarLastOverallFrame;
        const isPostOrAtAnchor =
          anchorOverall === null ||
          compareUint32FrameOrder(
            header.overallFrameIdentifier,
            anchorOverall
          ) !== 'out_of_order';
        const isDistinctCarStatusFrame =
          f1TelemetryState.restartReconcileLastCarStatusOverallFrame === null ||
          compareUint32FrameOrder(
            header.overallFrameIdentifier,
            f1TelemetryState.restartReconcileLastCarStatusOverallFrame
          ) === 'newer';
        if (isPostOrAtAnchor && isDistinctCarStatusFrame) {
          f1TelemetryState.restartReconcileVehicleGreenCount += 1;
          f1TelemetryState.restartReconcileLastCarStatusOverallFrame =
            header.overallFrameIdentifier;
        }
      }
      tryReconcileF1RestartPendingFromEvidence(
        f1TelemetryState,
        'packet7_car_status',
        header.overallFrameIdentifier,
        header.frameIdentifier,
        nowMs
      );
    }
    reconcileF1CombatAlertExpiration(nowMs);

    if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'packet_7_status',
      });
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    const markCarStatusFieldValidity = (
      field: F1CarStatusFieldKey,
      isValid: boolean
    ): void => {
      f1TelemetryState.carStatusFieldValidity[field] = isValid
        ? { valid: true, lastValidAtMs: nowMs }
        : { valid: false, lastValidAtMs: 0 };
    };

    // Offset 2: m_fuelMix (uint8), Offset 5: m_fuelInTank (float), Offset 13: m_fuelRemainingLaps (float)
    const mix = msg.readUInt8(base + 2);
    const fuelKg = msg.readFloatLE(base + 5);
    const fuelLaps = msg.readFloatLE(base + 13);
    if (mix <= 3) {
      f1TelemetryState.fuelMix = mix;
      markCarStatusFieldValidity('fuelMix', true);
    } else {
      markCarStatusFieldValidity('fuelMix', false);
    }
    if (Number.isFinite(fuelKg) && fuelKg >= 0 && fuelKg <= 160) {
      f1TelemetryState.fuelInTankKg = Number(fuelKg.toFixed(1));
      markCarStatusFieldValidity('fuelInTank', true);
    } else {
      markCarStatusFieldValidity('fuelInTank', false);
    }
    if (Number.isFinite(fuelLaps) && fuelLaps >= -30 && fuelLaps <= 150) {
      f1TelemetryState.fuelRemainingLaps = Number(fuelLaps.toFixed(2));
      markCarStatusFieldValidity('fuelRemainingLaps', true);

      // Alerta CRÍTICO (3): Combustível abaixo de 0.4 voltas (com trava anti-spam)
      if (fuelLaps > 0.85) {
        f1TelemetryState.warnedLowFuel = false;
      } else if (
        !isF1SessionInTerminalState(f1TelemetryState) &&
        fuelLaps < 0.4 &&
        fuelLaps > -10 &&
        !f1TelemetryState.warnedLowFuel &&
        f1TelemetryState.currentLap >= 1 &&
        f1TelemetryState.pitStatus === 0 &&
        f1TelemetryState.alertsEnabled
      ) {
        f1TelemetryState.warnedLowFuel = true;
        f1TelemetryState.lastAlertAtMs = nowMs;
        const fuelStr = fuelLaps.toFixed(1).replace('.', ',');
        enqueueF1VoiceAlert(
          pickRadioVariant('proactive_fuel_low', [
            `Combustível no limite, margem de ${fuelStr} voltas! Faz Lift and Coast nas travagens agora.`,
            `Alerta de combustível, ${fuelStr} voltas de margem! Levanta o pé antes da travagem para poupar.`,
          ]),
          3,
          nowMs,
          {
            category: 'fuel',
            frameIdentifier: header.frameIdentifier,
          }
        );
      }
    } else {
      markCarStatusFieldValidity('fuelRemainingLaps', false);
    }

    // Offset 22: m_drsAllowed (uint8), Offset 26: m_visualTyreCompound (uint8), Offset 27: m_tyresAgeLaps (uint8)
    const drsAll = msg.readUInt8(base + 22);
    const visComp = msg.readUInt8(base + 26);
    const ageLaps = msg.readUInt8(base + 27);
    if (drsAll === 0 || drsAll === 1) {
      f1TelemetryState.drsAllowed = drsAll === 1;
      markCarStatusFieldValidity('drsAllowed', true);
    } else {
      f1TelemetryState.drsAllowed = false;
      markCarStatusFieldValidity('drsAllowed', false);
    }
    if (ageLaps <= 200) {
      f1TelemetryState.tyresAgeLaps = ageLaps;
      markCarStatusFieldValidity('tyresAgeLaps', true);
    } else {
      markCarStatusFieldValidity('tyresAgeLaps', false);
    }
    const mappedPlayerTyre = mapF1VisualTyreCompound(visComp);
    if (mappedPlayerTyre) {
      f1TelemetryState.visualTyreCompound = mappedPlayerTyre.compound;
      f1TelemetryState.visualTyreLabelPt = mappedPlayerTyre.labelPt;
      markCarStatusFieldValidity('visualTyreCompound', true);
    } else {
      f1TelemetryState.visualTyreCompound = '';
      f1TelemetryState.visualTyreLabelPt = '';
      markCarStatusFieldValidity('visualTyreCompound', false);
    }

    // Regista composto e idade de pneus de todos os carros da grelha (para opponents[])
    const statusByIndex: Record<number, F1CarStatusBrief> = {};
    const statusCarCount = Math.min(formatSpec.maxCars, layout7.numCars);
    for (let c = 0; c < statusCarCount; c++) {
      const cBase = formatSpec.headerSize + c * stride;
      if (cBase + 28 > msg.length) break;
      const cVisComp = msg.readUInt8(cBase + 26);
      const cAgeLaps = msg.readUInt8(cBase + 27);
      const mappedTyre = mapF1VisualTyreCompound(cVisComp);
      if (mappedTyre) {
        statusByIndex[c] = {
          carIdx: c,
          visualTyreCompound: mappedTyre.compound,
          visualTyreLabelPt: mappedTyre.labelPt,
          tyresAgeLaps: cAgeLaps <= 200 ? cAgeLaps : null,
          sessionUID: f1TelemetryState.sessionUID,
          overallFrameIdentifier: header.overallFrameIdentifier,
          receivedAtMs: nowMs,
        };
      }
    }
    f1TelemetryState.carStatusBriefByIndex = statusByIndex;

    const ersJoules = msg.readFloatLE(base + ersOffset);
    const deployMode = msg.readUInt8(base + ersOffset + 4);
    const deployModeValid = deployMode <= 3;
    if (deployModeValid) {
      f1TelemetryState.ersDeployMode = deployMode;
      markCarStatusFieldValidity('ersDeployMode', true);
    } else {
      markCarStatusFieldValidity('ersDeployMode', false);
    }
    if (
      Number.isFinite(ersJoules) &&
      ersJoules >= 0 &&
      ersJoules <= 4500000
    ) {
      const pct = Math.round(
        Math.max(0, Math.min(100, (ersJoules / 4000000.0) * 100))
      );
      f1TelemetryState.ersBatteryPct = pct;
      markCarStatusFieldValidity('ersBatteryPct', true);

      // Reset de travas ERS quando a bateria normaliza
      if (pct >= 35) f1TelemetryState.warnedLowErs = false;
      if (pct <= 82) f1TelemetryState.warnedFullErs = false;

      if (
        !isF1SessionInTerminalState(f1TelemetryState) &&
        f1TelemetryState.alertsEnabled &&
        f1TelemetryState.currentLap >= 1 &&
        f1TelemetryState.pitStatus === 0 &&
        nowMs - f1TelemetryState.lastErsAlertAtMs > 45000 &&
        nowMs - f1TelemetryState.lastAlertAtMs > 6000
      ) {
        // Alerta Proativo ERS 1: Bateria crítica (< 18% em modo alto Hotlap/Ultrapassagem válido ou <= 14% geral, incluindo 0% legítimo)
        if (
          pct >= 0 &&
          ((pct < 18 && deployModeValid && deployMode >= 2) || pct <= 14) &&
          !f1TelemetryState.warnedLowErs
        ) {
          f1TelemetryState.warnedLowErs = true;
          f1TelemetryState.lastErsAlertAtMs = nowMs;
          f1TelemetryState.lastAlertAtMs = nowMs;
          // DEF-10 + P3-02: Separa informação factual da bateria de recomendações defensivas/ofensivas
          // respeitando Race Control, estado mecânico (CRITICAL/UNKNOWN) e avaria de ERS.
          const effectiveErsAuth = evaluateF1EffectiveCombatAuthorization(
            f1TelemetryState,
            nowMs
          );
          const lowErsCall = !effectiveErsAuth.raceControlAuthorized
            ? pickRadioVariant('proactive_ers_low_neutralized', [
                `Bateria com carga reduzida em ${pct}%. Conserva energia para o relançamento.`,
                `Atenção à bateria, carga baixa em ${pct}%. Poupa energia durante a neutralização para o recomeço.`,
                `ERS com carga reduzida, ${pct}%. Conserva a bateria enquanto a pista está neutralizada.`,
              ])
            : effectiveErsAuth.mechanicalEvaluation.ersUnavailable
            ? `Bateria baixa em ${pct}% com avaria ou indisponibilidade do sistema ERS. Gere o ritmo do carro sem contar com potência elétrica.`
            : !effectiveErsAuth.mechanicalAuthorized
            ? pickRadioVariant('proactive_ers_low_mech_caution', [
                `Bateria baixa em ${pct}%. Baixa o modo de energia e gere o carro com prudência.`,
                `Carga reduzida de ERS em ${pct}%. Conserva a bateria e evita forçar o carro.`,
              ])
            : pickRadioVariant('proactive_ers_low', [
                `Bateria em ${pct}%, passa para modo Médio para teres defesa na reta.`,
                `Atenção à energia, ERS em ${pct}%. Desliga o modo alto e recupera nas travagens.`,
                `Carga baixa, ${pct}% de bateria. Baixa para Médio agora para recuperar carga.`,
              ]);
          enqueueF1VoiceAlert(
            lowErsCall,
            deployModeValid && deployMode >= 2 ? 2 : 1,
            nowMs,
            {
              category: 'fuel',
              frameIdentifier: header.frameIdentifier,
            }
          );
        } else if (
          evaluateF1EffectiveCombatAuthorization(f1TelemetryState, nowMs)
            .ersOffensiveAuthorized
        ) {
          const hasFreshLapForErs = isF1PacketCategoryFresh('lap', nowMs);
          const hasFreshTelemetryForErs = isF1PacketCategoryFresh(
            'carTelemetry',
            nowMs
          );
          const chasingAhead =
            hasFreshLapForErs &&
            f1TelemetryState.position > 1 &&
            f1TelemetryState.gapToCarAheadSec > 0.15 &&
            f1TelemetryState.gapToCarAheadSec < 1.8;
          if (
            // Alerta Proativo ERS 2: Bateria cheia (> 92% em perseguição confirmada a < 1.8s ou >= 98% em velocidade de reta confirmada)
            !f1TelemetryState.warnedFullErs &&
            deployModeValid &&
            deployMode <= 1 &&
            ((pct > 92 && chasingAhead) ||
              (pct >= 98 &&
                hasFreshTelemetryForErs &&
                f1TelemetryState.speedKmh > 170))
          ) {
            f1TelemetryState.warnedFullErs = true;
            f1TelemetryState.lastErsAlertAtMs = nowMs;
            f1TelemetryState.lastAlertAtMs = nowMs;
            const gapTxt = chasingAhead
              ? ` Carro da frente a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')} segundos.`
              : '';
            const fullErsCall = pickRadioVariant('proactive_ers_full', [
              `Bateria a ${pct}%.${gapTxt} Usa o modo Ultrapassagem para fechar o espaço.`,
              `ERS com ${pct}% de carga.${gapTxt} Ativa Ultrapassagem na reta para atacar.`,
              `Temos ${pct}% de bateria disponível.${gapTxt} Abre o modo Ultrapassagem na saída de curva.`,
            ]);
            enqueueF1VoiceAlert(fullErsCall, 1, nowMs, {
              category: 'combat_ers',
              frameIdentifier: header.frameIdentifier,
            });
          }
        }
      }
    } else {
      markCarStatusFieldValidity('ersBatteryPct', false);
    }

    // HF-2026-A (AUD-2026-02): Avalia urgência mecânica e do engenheiro estritamente APÓS ler e validar todos os campos do Packet 7
    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );
    recordF1RaceStateFrameSnapshot(
      header.frameIdentifier,
      header.overallFrameIdentifier,
      nowMs,
      f1TelemetryState
    );
    recordF1StintAdvisorSampleFromState(f1TelemetryState, nowMs);
    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 8 = Final Classification Packet (Stride obrigatório 46B: 2025=1042B, 2026=1134B)
  // ==========================================================================
  if (packetId === 8) {
    const recordBase =
      30 + header.playerCarIndex * F1_FINAL_CLASSIFICATION_STRIDE_BYTES;
    if (recordBase + F1_FINAL_CLASSIFICATION_STRIDE_BYTES > msg.length) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const position = msg.readUInt8(recordBase + 0);
    const numLaps = msg.readUInt8(recordBase + 1);
    const gridPosition = msg.readUInt8(recordBase + 2);
    const points = msg.readUInt8(recordBase + 3);
    const numPitStops = msg.readUInt8(recordBase + 4);
    const resultStatus = msg.readUInt8(recordBase + 5);
    const resultReason = msg.readUInt8(recordBase + 6);
    const bestLapTimeMs = msg.readUInt32LE(recordBase + 7);
    const totalRaceTimeSec = msg.readDoubleLE(recordBase + 11);
    const penaltiesTimeSec = msg.readUInt8(recordBase + 19);
    const numPenalties = msg.readUInt8(recordBase + 20);
    const numTyreStints = msg.readUInt8(recordBase + 21);

    if (
      position > formatSpec.maxCars ||
      gridPosition > formatSpec.maxCars ||
      resultStatus > 7 ||
      resultReason > 15 ||
      numTyreStints > 8 ||
      !Number.isFinite(totalRaceTimeSec) ||
      totalRaceTimeSec < 0
    ) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const stintCount = Math.min(8, numTyreStints);
    const tyreStintsActual: number[] = [];
    const tyreStintsVisual: number[] = [];
    const tyreStintsEndLaps: number[] = [];

    for (let s = 0; s < stintCount; s++) {
      tyreStintsActual.push(msg.readUInt8(recordBase + 22 + s));
      tyreStintsVisual.push(msg.readUInt8(recordBase + 30 + s));
      tyreStintsEndLaps.push(msg.readUInt8(recordBase + 38 + s));
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[8] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[8] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[8] = nowMs;
    f1TelemetryState.hasFinalClassificationPacket = true;
    f1TelemetryState.lastFinalClassificationPacketAtMs = nowMs;

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    const effectiveStatus =
      resultStatus >= 3 ? resultStatus : F1PlayerResultStatus.FINISHED;

    if (position > 0) {
      f1TelemetryState.position = position;
      f1TelemetryState.lastAnnouncedPosition = position;
      f1TelemetryState.candidatePosition = position;
    }
    if (gridPosition > 0) {
      f1TelemetryState.gridPosition = gridPosition;
    }
    if (numLaps > 0) {
      f1TelemetryState.currentLap = numLaps;
    }
    f1TelemetryState.numPitStops = numPitStops;
    f1TelemetryState.penaltiesSec = penaltiesTimeSec;
    f1TelemetryState.playerResultStatus = effectiveStatus;

    const officialSummary: F1FinalClassificationSummary = {
      sessionUID: f1TelemetryState.sessionUID,
      packetFormat,
      recordedAtMs: nowMs,
      isOfficial: true,
      position,
      gridPosition,
      numLaps,
      points,
      numPitStops,
      resultStatus: effectiveStatus,
      resultStatusLabelPt: getF1ResultStatusLabelPt(effectiveStatus),
      resultReason,
      resultReasonLabelPt: getF1ResultReasonLabelPt(resultReason),
      bestLapTimeMs,
      bestLapTimeFormatted: formatF1LapTimeMs(bestLapTimeMs),
      totalRaceTimeSec: Number(totalRaceTimeSec.toFixed(3)),
      penaltiesTimeSec,
      numPenalties,
      numTyreStints: stintCount,
      tyreStintsVisual,
      tyreStintsActual,
      tyreStintsEndLaps,
    };

    f1TelemetryState.finalClassification = officialSummary;
    f1TelemetryState.lastCompletedRaceSummary = officialSummary;

    transitionF1SessionLifecycle('PLAYER_FINISHED', {
      nowMs,
      reason: 'packet_8_final_classification',
      resultStatus: effectiveStatus,
      isRaceWinner:
        position === 1 && effectiveStatus === F1PlayerResultStatus.FINISHED,
      emitTerminalCallout: true,
      provisionalSummary: officialSummary,
    });

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 10 = Car Damage Packet (46 bytes por carro: Desgaste/Dano/Blisters nos 4 Pneus, Travões, Asas, Fundo, Difusor, Sidepods, DRS/ERS Fault, Caixa e Motor)
  // ==========================================================================
  if (packetId === 10) {
    const layout10 = resolveStrictCarPacketBase(
      formatSpec.carDamagePacket.officialStride,
      0
    );
    if (!layout10) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }
    const { base, stride } = layout10;
    const isFull46Stride = stride >= F1_CAR_DAMAGE_OFFICIAL_STRIDE_BYTES;
    const wingOffset = isFull46Stride
      ? 28
      : formatSpec.carDamagePacket.wingDamageOffset;

    if (
      (isFull46Stride &&
        base + F1_CAR_DAMAGE_OFFICIAL_STRIDE_BYTES > msg.length) ||
      (!isFull46Stride && base + wingOffset + 4 > msg.length)
    ) {
      return {
        accepted: false,
        reason: 'payload_truncated',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // Offset 0..15: m_tyresWear[4] (float[4]: RL=0, RR=4, FL=8, FR=12)
    const wRL = msg.readFloatLE(base + 0);
    const wRR = msg.readFloatLE(base + 4);
    const wFL = msg.readFloatLE(base + 8);
    const wFR = msg.readFloatLE(base + 12);

    if (
      !Number.isFinite(wRL) ||
      !Number.isFinite(wRR) ||
      !Number.isFinite(wFL) ||
      !Number.isFinite(wFR) ||
      wRL < 0 ||
      wRL > 100 ||
      wRR < 0 ||
      wRR > 100 ||
      wFL < 0 ||
      wFL > 100 ||
      wFR < 0 ||
      wFR > 100
    ) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const flWing = msg.readUInt8(base + wingOffset);
    const frWing = msg.readUInt8(base + wingOffset + 1);
    const rWing = msg.readUInt8(base + wingOffset + 2);
    const floorDmg = msg.readUInt8(base + wingOffset + 3);

    if (flWing > 100 || frWing > 100 || rWing > 100 || floorDmg > 100) {
      return {
        accepted: false,
        reason: 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    let tdRL = 0;
    let tdRR = 0;
    let tdFL = 0;
    let tdFR = 0;
    let bdRL = 0;
    let bdRR = 0;
    let bdFL = 0;
    let bdFR = 0;
    let tbRL = 0;
    let tbRR = 0;
    let tbFL = 0;
    let tbFR = 0;
    let diffuserDmg = 0;
    let sidepodDmg = 0;
    let drsFlt = 0;
    let ersFlt = 0;
    let gearBoxDmg = 0;
    let engineDmg = 0;
    let mguhWear = 0;
    let esWear = 0;
    let ceWear = 0;
    let iceWear = 0;
    let mgukWear = 0;
    let tcWear = 0;
    let engBlown = 0;
    let engSeized = 0;

    if (isFull46Stride) {
      tdRL = msg.readUInt8(base + 16);
      tdRR = msg.readUInt8(base + 17);
      tdFL = msg.readUInt8(base + 18);
      tdFR = msg.readUInt8(base + 19);
      bdRL = msg.readUInt8(base + 20);
      bdRR = msg.readUInt8(base + 21);
      bdFL = msg.readUInt8(base + 22);
      bdFR = msg.readUInt8(base + 23);
      tbRL = msg.readUInt8(base + 24);
      tbRR = msg.readUInt8(base + 25);
      tbFL = msg.readUInt8(base + 26);
      tbFR = msg.readUInt8(base + 27);
      diffuserDmg = msg.readUInt8(base + 32);
      sidepodDmg = msg.readUInt8(base + 33);
      drsFlt = msg.readUInt8(base + 34);
      ersFlt = msg.readUInt8(base + 35);
      gearBoxDmg = msg.readUInt8(base + 36);
      engineDmg = msg.readUInt8(base + 37);
      mguhWear = msg.readUInt8(base + 38);
      esWear = msg.readUInt8(base + 39);
      ceWear = msg.readUInt8(base + 40);
      iceWear = msg.readUInt8(base + 41);
      mgukWear = msg.readUInt8(base + 42);
      tcWear = msg.readUInt8(base + 43);
      engBlown = msg.readUInt8(base + 44);
      engSeized = msg.readUInt8(base + 45);

      if (
        tdRL > 100 ||
        tdRR > 100 ||
        tdFL > 100 ||
        tdFR > 100 ||
        bdRL > 100 ||
        bdRR > 100 ||
        bdFL > 100 ||
        bdFR > 100 ||
        tbRL > 100 ||
        tbRR > 100 ||
        tbFL > 100 ||
        tbFR > 100 ||
        diffuserDmg > 100 ||
        sidepodDmg > 100 ||
        drsFlt > 1 ||
        ersFlt > 1 ||
        gearBoxDmg > 100 ||
        engineDmg > 100 ||
        mguhWear > 100 ||
        esWear > 100 ||
        ceWear > 100 ||
        iceWear > 100 ||
        mgukWear > 100 ||
        tcWear > 100 ||
        engBlown > 1 ||
        engSeized > 1
      ) {
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[10] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[10] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[10] = nowMs;
    f1TelemetryState.hasCarDamagePacket = true;
    f1TelemetryState.lastCarDamagePacketAtMs = nowMs;
    f1TelemetryState.carDamageInvalidatedByFlashback = false;
    f1TelemetryState.carDamageFullLayoutAvailable = isFull46Stride;

    if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'packet_10_damage',
      });
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    const rl = Math.round(wRL);
    const rr = Math.round(wRR);
    const fl = Math.round(wFL);
    const fr = Math.round(wFR);
    f1TelemetryState.tyresWear = { rl, rr, fl, fr };

    const entries: Array<{ wear: number; label: string }> = [
      { wear: fl, label: 'dianteiro esquerdo' },
      { wear: fr, label: 'dianteiro direito' },
      { wear: rl, label: 'traseiro esquerdo' },
      { wear: rr, label: 'traseiro direito' },
    ];
    entries.sort((a, b) => b.wear - a.wear);
    const maxWear = entries[0].wear;
    const maxLabel = entries[0].label;
    f1TelemetryState.maxTyreWear = maxWear;
    f1TelemetryState.mostWornTyreLabelPt = maxLabel;

    // Se trocou pneus na box (desgaste voltou abaixo de 15%), repõe avisos de 50% e 70%
    if (maxWear < 15) {
      f1TelemetryState.warnedTyreWear50 = false;
      f1TelemetryState.warnedTyreWear70 = false;
    } else if (
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.alertsEnabled &&
      f1TelemetryState.currentLap >= 1 &&
      f1TelemetryState.pitStatus === 0
    ) {
      if (maxWear >= 70 && !f1TelemetryState.warnedTyreWear70) {
        f1TelemetryState.warnedTyreWear70 = true;
        f1TelemetryState.warnedTyreWear50 = true;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          `Pneus no limite, ${maxWear}% no ${maxLabel}! Janela de box urgente nesta volta.`,
          3,
          nowMs,
          {
            category: 'tyre',
            frameIdentifier: header.frameIdentifier,
          }
        );
      } else if (
        maxWear >= 50 &&
        maxWear < 70 &&
        !f1TelemetryState.warnedTyreWear50
      ) {
        f1TelemetryState.warnedTyreWear50 = true;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          `Desgaste em ${maxWear}% no ${maxLabel}. Suaviza a tração na saída de curva.`,
          2,
          nowMs,
          {
            category: 'tyre',
            frameIdentifier: header.frameIdentifier,
          }
        );
      }
    }

    f1TelemetryState.tyresDamage = {
      rl: tdRL,
      rr: tdRR,
      fl: tdFL,
      fr: tdFR,
    };
    f1TelemetryState.brakesDamage = {
      rl: bdRL,
      rr: bdRR,
      fl: bdFL,
      fr: bdFR,
    };
    f1TelemetryState.tyreBlisters = {
      rl: tbRL,
      rr: tbRR,
      fl: tbFL,
      fr: tbFR,
    };
    f1TelemetryState.frontLeftWingDamage = flWing;
    f1TelemetryState.frontRightWingDamage = frWing;
    f1TelemetryState.rearWingDamage = rWing;
    f1TelemetryState.floorDamage = floorDmg;
    f1TelemetryState.diffuserDamage = diffuserDmg;
    f1TelemetryState.sidepodDamage = sidepodDmg;
    f1TelemetryState.drsFault = drsFlt;
    f1TelemetryState.ersFault = ersFlt;
    f1TelemetryState.gearBoxDamage = gearBoxDmg;
    f1TelemetryState.engineDamage = engineDmg;
    f1TelemetryState.engineMGUHWear = mguhWear;
    f1TelemetryState.engineESWear = esWear;
    f1TelemetryState.engineCEWear = ceWear;
    f1TelemetryState.engineICEWear = iceWear;
    f1TelemetryState.engineMGUKWear = mgukWear;
    f1TelemetryState.engineTCWear = tcWear;
    f1TelemetryState.engineBlown = engBlown;
    f1TelemetryState.engineSeized = engSeized;

    const currentSnapshot: F1CarDamageSnapshot = {
      sessionUID: f1TelemetryState.sessionUID,
      playerCarIndex: header.playerCarIndex,
      overallFrameIdentifier: header.overallFrameIdentifier,
      frameIdentifier: header.frameIdentifier,
      recordedAtMs: nowMs,
      tyresWear: { rl, rr, fl, fr },
      tyresDamage: { rl: tdRL, rr: tdRR, fl: tdFL, fr: tdFR },
      brakesDamage: { rl: bdRL, rr: bdRR, fl: bdFL, fr: bdFR },
      tyreBlisters: { rl: tbRL, rr: tbRR, fl: tbFL, fr: tbFR },
      frontLeftWingDamage: flWing,
      frontRightWingDamage: frWing,
      rearWingDamage: rWing,
      floorDamage: floorDmg,
      diffuserDamage: diffuserDmg,
      sidepodDamage: sidepodDmg,
      drsFault: drsFlt,
      ersFault: ersFlt,
      gearBoxDamage: gearBoxDmg,
      engineDamage: engineDmg,
      engineMGUHWear: mguhWear,
      engineESWear: esWear,
      engineCEWear: ceWear,
      engineICEWear: iceWear,
      engineMGUKWear: mgukWear,
      engineTCWear: tcWear,
      engineBlown: engBlown,
      engineSeized: engSeized,
    };
    const previousDamageSnapshot = f1TelemetryState.lastDamageSnapshot;
    const isInitialDamageBaselinePacket = previousDamageSnapshot === null;
    f1TelemetryState.lastDamageSnapshot = currentSnapshot;

    const maxTyreDmg = Math.max(tdRL, tdRR, tdFL, tdFR);
    const maxBrakeDmg = Math.max(bdRL, bdRR, bdFL, bdFR);
    const baseSnap =
      f1TelemetryState.pendingCollisionInspection?.baselineDamageSnapshot ??
      null;

    const monitoredComponents: Array<{
      key: string;
      curr: number;
      prev: number;
      labelPt: string;
    }> = [
      {
        key: 'frontLeftWing',
        curr: flWing,
        prev: baseSnap ? baseSnap.frontLeftWingDamage : 0,
        labelPt: 'na asa dianteira esquerda',
      },
      {
        key: 'frontRightWing',
        curr: frWing,
        prev: baseSnap ? baseSnap.frontRightWingDamage : 0,
        labelPt: 'na asa dianteira direita',
      },
      {
        key: 'rearWing',
        curr: rWing,
        prev: baseSnap ? baseSnap.rearWingDamage : 0,
        labelPt: 'na asa traseira',
      },
      {
        key: 'floor',
        curr: floorDmg,
        prev: baseSnap ? baseSnap.floorDamage : 0,
        labelPt: 'no fundo plano',
      },
      {
        key: 'diffuser',
        curr: diffuserDmg,
        prev: baseSnap ? baseSnap.diffuserDamage : 0,
        labelPt: 'no difusor',
      },
      {
        key: 'sidepod',
        curr: sidepodDmg,
        prev: baseSnap ? baseSnap.sidepodDamage : 0,
        labelPt: 'no flanco lateral',
      },
      {
        key: 'gearBox',
        curr: gearBoxDmg,
        prev: baseSnap ? baseSnap.gearBoxDamage : 0,
        labelPt: 'na caixa de velocidades',
      },
      {
        key: 'engine',
        curr: engineDmg,
        prev: baseSnap ? baseSnap.engineDamage : 0,
        labelPt: 'no motor',
      },
      {
        key: 'tyresDamage',
        curr: maxTyreDmg,
        prev: baseSnap
          ? Math.max(
              baseSnap.tyresDamage.rl,
              baseSnap.tyresDamage.rr,
              baseSnap.tyresDamage.fl,
              baseSnap.tyresDamage.fr
            )
          : 0,
        labelPt: 'estrutural nos pneus',
      },
      {
        key: 'brakesDamage',
        curr: maxBrakeDmg,
        prev: baseSnap
          ? Math.max(
              baseSnap.brakesDamage.rl,
              baseSnap.brakesDamage.rr,
              baseSnap.brakesDamage.fl,
              baseSnap.brakesDamage.fr
            )
          : 0,
        labelPt: (() => {
          const brakeEntries = [
            { dmg: bdFL, label: 'no travão dianteiro esquerdo' },
            { dmg: bdFR, label: 'no travão dianteiro direito' },
            { dmg: bdRL, label: 'no travão traseiro esquerdo' },
            { dmg: bdRR, label: 'no travão traseiro direito' },
          ]
            .filter((b) => b.dmg > 0)
            .sort((a, b) => b.dmg - a.dmg);
          if (
            brakeEntries.length === 1 ||
            (brakeEntries.length > 1 &&
              (brakeEntries[1].dmg < 10 ||
                brakeEntries[0].dmg - brakeEntries[1].dmg >= 20))
          ) {
            return brakeEntries[0].label;
          }
          return 'nos travões';
        })(),
      },
    ];

    // Reposição ou ajuste de histerese quando um componente é reparado na box (< 10%) ou reduzido
    for (const comp of monitoredComponents) {
      const prevW = f1TelemetryState.lastWarnedDamageByComponent[comp.key] || 0;
      if (comp.curr < 10) {
        f1TelemetryState.lastWarnedDamageByComponent[comp.key] = 0;
        f1TelemetryState.lastWarnedDamageAtMsByComponent[comp.key] = 0;
      } else if (comp.curr < prevW) {
        f1TelemetryState.lastWarnedDamageByComponent[comp.key] = comp.curr;
        f1TelemetryState.lastWarnedDamageAtMsByComponent[comp.key] = 0;
      }
    }

    const formatF1ComponentDamageCalloutPt = (
      compKey: string,
      currPct: number,
      labelPt: string,
      context: 'continuous' | 'collision' = 'continuous'
    ): { text: string; priority: F1AlertPriority } => {
      if (compKey === 'engine') {
        const hasHighEngineTemp =
          isF1PacketCategoryFresh('carTelemetry', nowMs) &&
          f1TelemetryState.engineTempC >= 115;
        if (currPct >= 55) {
          if (context === 'collision') {
            return {
              text: `Confirmado dano crítico de ${currPct}% no motor após o contacto. Reduz o regime e gere cuidadosamente a unidade de potência.`,
              priority: 3,
            };
          }
          return {
            text: hasHighEngineTemp
              ? `O estado do motor apresenta uma degradação crítica de ${currPct}% com temperatura em ${f1TelemetryState.engineTempC} graus. Reduz o regime e gere a temperatura para proteger a unidade de potência.`
              : `O estado do motor apresenta uma degradação crítica de ${currPct}%. Reduz o regime e gere cuidadosamente a unidade de potência.`,
            priority: 3,
          };
        }
        if (currPct >= 25) {
          if (context === 'collision') {
            return {
              text: `Confirmados ${currPct}% de dano no motor após o contacto. Vamos gerir cuidadosamente a unidade de potência.`,
              priority: 2,
            };
          }
          return {
            text: hasHighEngineTemp
              ? `O estado do motor apresenta uma degradação de ${currPct}% e temperatura em ${f1TelemetryState.engineTempC} graus. Vamos gerir cuidadosamente a unidade de potência.`
              : `O estado do motor apresenta uma degradação de ${currPct}%. Vamos gerir cuidadosamente a unidade de potência.`,
            priority: 2,
          };
        }
        return {
          text:
            context === 'collision'
              ? `Confirmados ${currPct}% de dano no motor. Mantém o controlo do regime.`
              : `O estado do motor regista ${currPct}%. Mantém o controlo do regime.`,
          priority: 2,
        };
      }

      if (compKey === 'gearBox') {
        if (currPct >= 55) {
          if (context === 'collision') {
            return {
              text: `Confirmado dano crítico de ${currPct}% na caixa de velocidades após o contacto. Suaviza as passagens de caixa para proteger a transmissão.`,
              priority: 3,
            };
          }
          return {
            text: `A caixa de velocidades apresenta uma degradação crítica de ${currPct}%. Suaviza as passagens de caixa para proteger a transmissão.`,
            priority: 3,
          };
        }
        if (currPct >= 25) {
          if (context === 'collision') {
            return {
              text: `Confirmados ${currPct}% de dano na caixa de velocidades após o contacto. Suaviza as passagens de caixa.`,
              priority: 2,
            };
          }
          return {
            text: `A caixa de velocidades apresenta uma degradação de ${currPct}%. Suaviza as passagens de caixa.`,
            priority: 2,
          };
        }
        return {
          text:
            context === 'collision'
              ? `Confirmados ${currPct}% de dano na caixa de velocidades. Suaviza as passagens de caixa.`
              : `A caixa de velocidades regista ${currPct}%. Suaviza as passagens de caixa.`,
          priority: 2,
        };
      }

      if (
        compKey === 'rearWing' ||
        compKey === 'floor' ||
        compKey === 'diffuser' ||
        compKey === 'sidepod'
      ) {
        if (currPct >= 55) {
          return {
            text: `Dano estrutural crítico de ${currPct}% ${labelPt}. Atenção à forte perda de apoio aerodinâmico em curva.`,
            priority: 3,
          };
        }
        if (currPct >= 25) {
          return {
            text: `Temos ${currPct}% de dano estrutural ${labelPt}. Atenção à perda de apoio aerodinâmico, este componente não tem reparação na box.`,
            priority: 2,
          };
        }
        return {
          text: `Temos ${currPct}% de dano estrutural ${labelPt}. Mantém o controlo.`,
          priority: 2,
        };
      }

      if (compKey === 'brakesDamage') {
        if (currPct >= 55) {
          return {
            text: `Dano crítico de ${currPct}% ${labelPt}. Tem muita atenção às zonas de travagem.`,
            priority: 3,
          };
        }
        if (currPct >= 25) {
          return {
            text: `Temos ${currPct}% de dano ${labelPt}. Tem atenção às zonas de travagem.`,
            priority: 2,
          };
        }
        return {
          text: `Temos ${currPct}% de dano ${labelPt}. Tem atenção às zonas de travagem.`,
          priority: 2,
        };
      }

      // Componentes substituíveis/reparáveis numa paragem nas boxes (asa dianteira esquerda/direita e pneus)
      if (currPct >= 55) {
        return {
          text: `Dano crítico de ${currPct}% ${labelPt}. Recomendo parar na box nesta volta.`,
          priority: 3,
        };
      }
      if (currPct >= 25) {
        return {
          text: `Temos ${currPct}% de dano ${labelPt}. Vamos avaliar a entrada na box.`,
          priority: 2,
        };
      }
      return {
        text: `Temos ${currPct}% de dano ${labelPt}. Mantém o controlo.`,
        priority: 2,
      };
    };
    const maxFrontWing = Math.max(flWing, frWing);
    if (maxFrontWing < 10) {
      f1TelemetryState.lastWarnedFrontWingDamage = 0;
    }
    if (rWing < 10) {
      f1TelemetryState.lastWarnedRearWingDamage = 0;
    }
    if (engBlown === 0) {
      f1TelemetryState.lastWarnedDamageByComponent['engineBlown'] = 0;
    }
    if (engSeized === 0) {
      f1TelemetryState.lastWarnedDamageByComponent['engineSeized'] = 0;
    }
    if (drsFlt === 0) {
      f1TelemetryState.lastWarnedDamageByComponent['drsFault'] = 0;
    }
    if (ersFlt === 0) {
      f1TelemetryState.lastWarnedDamageByComponent['ersFault'] = 0;
    }

    // ========================================================================
    // FASE 2 — Resolução de inspeção pós-colisão (COLL + Packet 10 válido e posterior)
    // ========================================================================
    let resolvedCollisionOnThisPacket = false;
    const pendingColl = f1TelemetryState.pendingCollisionInspection;

    if (
      pendingColl &&
      (pendingColl.inspectionState === 'WAITING_POST_DAMAGE' ||
        pendingColl.inspectionState === 'STAGE1_ANNOUNCED_WAITING_PACKET_10' ||
        pendingColl.inspectionState === 'PENDING_PACKET_10')
    ) {
      const isSameSession =
        pendingColl.sessionUID === f1TelemetryState.sessionUID;
      const isSameCar =
        pendingColl.playerCarIndex === header.playerCarIndex;
      const isFreshDamage = isF1PacketCategoryFresh('carDamage', nowMs);
      const isNewerFrame =
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          pendingColl.collisionFrameIdentifier
        ) === 'newer';

      if (!isSameSession || !isSameCar) {
        f1TelemetryState.pendingCollisionInspection = null;
      } else if (isFreshDamage && isNewerFrame) {
        resolvedCollisionOnThisPacket = true;
        for (const entry of collisionDedupTable) {
          if (entry.incidentId === pendingColl.incidentId) {
            entry.resolved = true;
          }
        }

        // Remove qualquer aviso intermédio de espera ainda presente na fila antes de emitir o diagnóstico real
        f1TelemetryState.pendingVoiceAlerts =
          f1TelemetryState.pendingVoiceAlerts.filter((a) => {
            if (a.category === 'collision_contact') {
              transitionRadioAlertServerState(
                a.alertId,
                'CANCELLED',
                nowMs,
                'superseded_by_damage_diagnosis'
              );
              return false;
            }
            return true;
          });

        // Sincroniza histerese para todos os componentes com dano atual
        for (const comp of monitoredComponents) {
          if (comp.curr > 0) {
            f1TelemetryState.lastWarnedDamageByComponent[comp.key] = comp.curr;
            f1TelemetryState.lastWarnedDamageAtMsByComponent[comp.key] = nowMs;
          }
        }
        if (maxFrontWing > 0) {
          f1TelemetryState.lastWarnedFrontWingDamage = maxFrontWing;
        }
        if (rWing > 0) {
          f1TelemetryState.lastWarnedRearWingDamage = rWing;
        }
        if (engBlown === 1) {
          f1TelemetryState.lastWarnedDamageByComponent['engineBlown'] = 1;
        }
        if (engSeized === 1) {
          f1TelemetryState.lastWarnedDamageByComponent['engineSeized'] = 1;
        }
        if (drsFlt === 1) {
          f1TelemetryState.lastWarnedDamageByComponent['drsFault'] = 1;
        }
        if (ersFlt === 1) {
          f1TelemetryState.lastWarnedDamageByComponent['ersFault'] = 1;
        }

        let resolutionText = '';
        let resolutionPriority: F1AlertPriority = 2;

        if (engBlown === 1) {
          resolutionText =
            'Falha terminal no motor confirmada! Encosta o carro em segurança.';
          resolutionPriority = 3;
        } else if (engSeized === 1) {
          resolutionText =
            'Motor gripado confirmado! Encosta o carro em segurança.';
          resolutionPriority = 3;
        } else if (pendingColl.baselineDamageSnapshot !== null) {
          const increased = monitoredComponents
            .filter((c) => c.curr > c.prev)
            .sort((a, b) => {
              if (b.curr !== a.curr) return b.curr - a.curr;
              return b.curr - b.prev - (a.curr - a.prev);
            });

          const newDrsFault =
            drsFlt === 1 && pendingColl.baselineDamageSnapshot.drsFault === 0;
          const newErsFault =
            ersFlt === 1 && pendingColl.baselineDamageSnapshot.ersFault === 0;

          if (increased.length === 0 && !newDrsFault && !newErsFault) {
            resolutionText =
              'Contacto confirmado. Não deteto aumento de danos no carro, podes manter o ritmo.';
            resolutionPriority = 1;
          } else if (increased.length > 0) {
            const top = increased[0];
            const callout = formatF1ComponentDamageCalloutPt(
              top.key,
              top.curr,
              top.labelPt,
              'collision'
            );
            resolutionText = callout.text;
            resolutionPriority = callout.priority;
          } else if (newDrsFault) {
            resolutionText =
              'Avaria no DRS confirmada após o contacto! O sistema ficou indisponível.';
            resolutionPriority = 2;
          } else if (newErsFault) {
            resolutionText =
              'Avaria no sistema ERS confirmada após o contacto! Atenção à perda de potência elétrica.';
            resolutionPriority = 2;
          }
        } else {
          // Sem baseline válida anterior à colisão: apresentar apenas valores absolutos confirmados, sem inventar deltas
          const sortedCurrent = [...monitoredComponents].sort(
            (a, b) => b.curr - a.curr
          );
          const topCurrent = sortedCurrent[0];
          if (topCurrent && topCurrent.curr > 0) {
            resolutionPriority = topCurrent.curr >= 55 ? 3 : 2;
            resolutionText = `Depois do contacto, a telemetria confirma ${topCurrent.curr}% de dano ${topCurrent.labelPt}.`;
          } else if (drsFlt === 1) {
            resolutionPriority = 2;
            resolutionText =
              'Depois do contacto, a telemetria confirma avaria no sistema DRS.';
          } else if (ersFlt === 1) {
            resolutionPriority = 2;
            resolutionText =
              'Depois do contacto, a telemetria confirma avaria no sistema ERS.';
          } else {
            resolutionPriority = 1;
            resolutionText =
              'Depois do contacto, a telemetria confirma 0% de danos estruturais ou mecânicos.';
          }
        }

        pendingColl.inspectionState = 'RESOLVED';
        pendingColl.resolutionSummaryPt = resolutionText;
        f1TelemetryState.lastResolvedCollisionInspection = { ...pendingColl };
        f1TelemetryState.pendingCollisionInspection = null;

        if (
          !isF1SessionInTerminalState(f1TelemetryState) &&
          f1TelemetryState.alertsEnabled &&
          resolutionText
        ) {
          f1TelemetryState.lastAlertAtMs = nowMs;
          enqueueF1VoiceAlert(resolutionText, resolutionPriority, nowMs, {
            category: 'collision_damage',
          });
        }
      }
    }

    // Inicializa a referência de condição inicial (desgaste acumulado não crítico < 55%)
    // para motor e caixa de velocidades no primeiro Packet 10 da sessão, entrada tardia,
    // reinício do servidor, mudança de carro ou após Flashback, quando não há colisão pendente.
    if (
      isInitialDamageBaselinePacket &&
      !resolvedCollisionOnThisPacket &&
      f1TelemetryState.pendingCollisionInspection === null
    ) {
      if (engineDmg > 0 && engineDmg < 55) {
        f1TelemetryState.lastWarnedDamageByComponent['engine'] = engineDmg;
      }
      if (gearBoxDmg > 0 && gearBoxDmg < 55) {
        f1TelemetryState.lastWarnedDamageByComponent['gearBox'] = gearBoxDmg;
      }
    }

    // ========================================================================
    // Monitorização contínua de danos e falhas sem colisão (com histerese +15% e cooldown 10s por componente)
    // ========================================================================
    if (
      !resolvedCollisionOnThisPacket &&
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.alertsEnabled
    ) {
      if (
        engBlown === 1 &&
        !f1TelemetryState.lastWarnedDamageByComponent['engineBlown']
      ) {
        f1TelemetryState.lastWarnedDamageByComponent['engineBlown'] = 1;
        f1TelemetryState.lastWarnedDamageAtMsByComponent['engineBlown'] = nowMs;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Falha terminal no motor confirmada! Encosta o carro em segurança.',
          3,
          nowMs,
          { category: 'damage', frameIdentifier: header.frameIdentifier }
        );
      } else if (
        engSeized === 1 &&
        !f1TelemetryState.lastWarnedDamageByComponent['engineSeized']
      ) {
        f1TelemetryState.lastWarnedDamageByComponent['engineSeized'] = 1;
        f1TelemetryState.lastWarnedDamageAtMsByComponent['engineSeized'] =
          nowMs;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Motor gripado confirmado! Encosta o carro em segurança.',
          3,
          nowMs,
          { category: 'damage', frameIdentifier: header.frameIdentifier }
        );
      } else if (
        drsFlt === 1 &&
        !f1TelemetryState.lastWarnedDamageByComponent['drsFault']
      ) {
        f1TelemetryState.lastWarnedDamageByComponent['drsFault'] = 1;
        f1TelemetryState.lastWarnedDamageAtMsByComponent['drsFault'] = nowMs;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Avaria no DRS! O sistema ficou indisponível.',
          2,
          nowMs,
          { category: 'damage' }
        );
      } else if (
        ersFlt === 1 &&
        !f1TelemetryState.lastWarnedDamageByComponent['ersFault']
      ) {
        f1TelemetryState.lastWarnedDamageByComponent['ersFault'] = 1;
        f1TelemetryState.lastWarnedDamageAtMsByComponent['ersFault'] = nowMs;
        f1TelemetryState.lastAlertAtMs = nowMs;
        enqueueF1VoiceAlert(
          'Avaria no sistema ERS! Atenção à perda de potência elétrica.',
          2,
          nowMs,
          { category: 'damage' }
        );
      } else if (f1TelemetryState.pitStatus === 0) {
        const sortedBySeverity = [...monitoredComponents].sort(
          (a, b) => b.curr - a.curr
        );
        for (const comp of sortedBySeverity) {
          if (comp.curr < 25) continue;
          const prevWarned =
            f1TelemetryState.lastWarnedDamageByComponent[comp.key] || 0;
          const prevWarnedAt =
            f1TelemetryState.lastWarnedDamageAtMsByComponent[comp.key] || 0;
          const crossedCritical = comp.curr >= 55 && prevWarned < 55;
          const minProgressionStep =
            comp.key === 'engine' || comp.key === 'gearBox' ? 10 : 15;
          const crossedHysteresis =
            comp.curr - prevWarned >= minProgressionStep || crossedCritical;
          const cooldownElapsed =
            crossedCritical ||
            prevWarnedAt === 0 ||
            nowMs - prevWarnedAt >= 10000;

          if (crossedHysteresis && cooldownElapsed) {
            f1TelemetryState.lastWarnedDamageByComponent[comp.key] = comp.curr;
            f1TelemetryState.lastWarnedDamageAtMsByComponent[comp.key] = nowMs;
            if (
              comp.key === 'frontLeftWing' ||
              comp.key === 'frontRightWing'
            ) {
              f1TelemetryState.lastWarnedFrontWingDamage = maxFrontWing;
            } else if (comp.key === 'rearWing') {
              f1TelemetryState.lastWarnedRearWingDamage = rWing;
            }
            f1TelemetryState.lastAlertAtMs = nowMs;
            const callout = formatF1ComponentDamageCalloutPt(
              comp.key,
              comp.curr,
              comp.labelPt
            );
            enqueueF1VoiceAlert(callout.text, callout.priority, nowMs, {
              category: 'damage',
            });
            break;
          }
        }
      }
    }

    // INT-04 (M25): Reconcilia imediatamente alertas ofensivos pendentes na fila quando chega novo
    // pacote de danos (ex.: dano crítico ou avaria DRS/ERS purga alertas de combate antes da entrega).
    reconcileF1CombatAlertExpiration(nowMs);

    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );
    recordF1StintAdvisorSampleFromState(f1TelemetryState, nowMs);
    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // ==========================================================================
  // PACKET ID 2 = Lap Data Packet (suporta formatos validados 2023, 2024, 2025 e 2026)
  // ==========================================================================
  if (packetId === 2) {
    // INT-01 HOTFIX 01 (HF-05): Rejeitar Packet 2 atrasado cujo overallFrameIdentifier seja
    // anterior ao último Flashback (previne reentrada de penalizações/posições pré-Flashback).
    if (
      f1TelemetryState.lastFlashbackOverallFrame !== null &&
      compareUint32FrameOrder(
        header.overallFrameIdentifier,
        f1TelemetryState.lastFlashbackOverallFrame
      ) === 'out_of_order'
    ) {
      return {
        accepted: false,
        reason: 'out_of_order_frame',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    let headerSize = f1TelemetryState.lockedHeaderSize;
    let carStride = f1TelemetryState.lockedCarStride;
    let posOffset = f1TelemetryState.lockedPosOffset;
    let expectedNumCars = f1TelemetryState.lockedLapNumCars;
    let expectedMinBytes = f1TelemetryState.lockedLapMinBytes;
    let playerCarIdx = header.playerCarIndex;

    if (
      headerSize < 0 ||
      carStride < 0 ||
      posOffset < 0 ||
      expectedNumCars <= 0 ||
      expectedMinBytes <= 0
    ) {
      const layout = detectLapDataLayout(msg, formatSpec);
      if (!layout) {
        if (!f1TelemetryState.hasLoggedLapPacket) {
          f1TelemetryState.hasLoggedLapPacket = true;
          console.log(
            `[STARK F1 UDP] Pacote LapData (ID=2) recebido (Tam=${msg.length}B, Formato=${packetFormat}). Aguardando saída dos carros para travar grelha...`
          );
        }
        return {
          accepted: false,
          reason: 'layout_unverified',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
      headerSize = layout.headerSize;
      carStride = layout.carStride;
      posOffset = layout.posOffset;
      expectedNumCars = layout.numCars;
      expectedMinBytes = layout.minPacketBytes;
      playerCarIdx = header.playerCarIndex;

      f1TelemetryState.lockedHeaderSize = headerSize;
      f1TelemetryState.lockedCarStride = carStride;
      f1TelemetryState.lockedPosOffset = posOffset;
      f1TelemetryState.lockedLapNumCars = expectedNumCars;
      f1TelemetryState.lockedLapTrailBytes = layout.trailBytes;
      f1TelemetryState.lockedLapMinBytes = expectedMinBytes;
      console.log(
        `[STARK F1 UDP] Grelha LapData (ID=2) TRAVADA com sucesso! (Tam=${msg.length}B, Carros=${layout.numCars}, Header=${headerSize}, Stride=${carStride}, Trail=${layout.trailBytes}, MinBytes=${expectedMinBytes}, Offset=${posOffset}, PlayerIdx=${playerCarIdx})`
      );
    }

    const carBaseOffset = headerSize + playerCarIdx * carStride;
    const lockedGridCheck = validateLapDataGridStructure(
      msg,
      formatSpec,
      headerSize,
      carStride,
      posOffset,
      playerCarIdx,
      expectedNumCars,
      expectedMinBytes
    );
    if (!lockedGridCheck.valid) {
      return {
        accepted: false,
        reason: lockedGridCheck.reason || 'layout_unverified',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    const carPos = lockedGridCheck.playerPos;
    const lapNum = lockedGridCheck.playerLap;
    const pitStat = lockedGridCheck.playerPit;

    // INT-01 HOTFIX 02 (H2-P1-02): Rejeita qualquer Packet 2 atrasado com overallFrameIdentifier
    // anterior ao último Flashback aplicado, garantindo que pacotes pré-Flashback nunca contaminem o estado.
    if (
      f1TelemetryState.lapDataInvalidatedByFlashback &&
      f1TelemetryState.lastFlashbackOverallFrame !== null &&
      compareUint32FrameOrder(
        header.overallFrameIdentifier,
        f1TelemetryState.lastFlashbackOverallFrame
      ) === 'out_of_order'
    ) {
      return {
        accepted: false,
        reason: 'out_of_order_frame',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected: false,
      };
    }

    f1TelemetryState.lastPacketAtMs = nowMs;
    f1TelemetryState.packetFormat = packetFormat;
    f1TelemetryState.gameYear = header.gameYear || 25;
    f1TelemetryState.sessionTime = header.sessionTime;
    f1TelemetryState.frameIdentifier = header.frameIdentifier;
    f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
    f1TelemetryState.playerCarIndex = header.playerCarIndex;
    f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
    f1TelemetryState.lastOverallFrameByPacketId[2] =
      header.overallFrameIdentifier;
    f1TelemetryState.lastFrameByPacketId[2] = header.frameIdentifier;
    f1TelemetryState.packetReceivedAtMs[2] = nowMs;
    f1TelemetryState.hasLapPacket = true;
    f1TelemetryState.lastLapPacketAtMs = nowMs;
    // INT-01 HOTFIX 01 (HF-05): Apenas um Packet 2 pós-Flashback (com overallFrameIdentifier
    // igual ou superior ao frame global do Flashback) encerra a janela transitória de LapData.
    if (
      f1TelemetryState.lapDataInvalidatedByFlashback &&
      (f1TelemetryState.lastFlashbackOverallFrame === null ||
        compareUint32FrameOrder(
          header.overallFrameIdentifier,
          f1TelemetryState.lastFlashbackOverallFrame
        ) !== 'out_of_order')
    ) {
      f1TelemetryState.lapDataInvalidatedByFlashback = false;
    }

    if (!f1TelemetryState.hasLoggedConnection) {
      f1TelemetryState.hasLoggedConnection = true;
      console.log(
        `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
      );
    }

    // Extrai m_numPitStops (posOffset + 3), m_gridPosition (posOffset + 11)
    // e m_resultStatus (posOffset + 13) segundo o layout oficial LapData
    if (carBaseOffset + posOffset + 3 < msg.length) {
      const stops = msg.readUInt8(carBaseOffset + posOffset + 3);
      if (stops <= 25) {
        f1TelemetryState.numPitStops = stops;
      }
    }

    const parsedGridPos =
      carBaseOffset + posOffset + 11 < msg.length
        ? msg.readUInt8(carBaseOffset + posOffset + 11)
        : 0;
    if (parsedGridPos >= 1 && parsedGridPos <= formatSpec.maxCars) {
      f1TelemetryState.gridPosition = parsedGridPos;
    }

    const rawResultStatus =
      carBaseOffset + posOffset + 13 < msg.length
        ? msg.readUInt8(carBaseOffset + posOffset + 13)
        : 0;
    const parsedResultStatus =
      rawResultStatus >= 1 && rawResultStatus <= 7 ? rawResultStatus : 0;

    // Extrai dados individuais completos de LapData para todos os carros confirmados do layout da sessão
    const maxCarsInLapPacket =
      expectedNumCars > 0
        ? Math.min(formatSpec.maxCars, expectedNumCars)
        : Math.min(
            formatSpec.maxCars,
            Math.floor((msg.length - headerSize) / carStride)
          );
    const parsedLapByIndex: Record<number, F1CarLapDataRecord> = {};
    for (let c = 0; c < maxCarsInLapPacket; c++) {
      const cBase = headerSize + c * carStride;
      if (cBase + posOffset + 5 >= msg.length) break;

      const cPos = msg.readUInt8(cBase + posOffset);
      const cLapNum = msg.readUInt8(cBase + posOffset + 1);
      const cPit = msg.readUInt8(cBase + posOffset + 2);
      const cStops = msg.readUInt8(cBase + posOffset + 3);
      const cSector = msg.readUInt8(cBase + posOffset + 4);
      const cLapInvalid = msg.readUInt8(cBase + posOffset + 5);
      const rawDriverStatus =
        cBase + posOffset + 12 < msg.length
          ? msg.readUInt8(cBase + posOffset + 12)
          : 255;
      const cDriverStatus = rawDriverStatus <= 4 ? rawDriverStatus : null;
      const rawCarRes =
        cBase + posOffset + 13 < msg.length
          ? msg.readUInt8(cBase + posOffset + 13)
          : 255;
      const cResultStatus = rawCarRes <= 7 ? rawCarRes : null;

      let cLapDistance: number | null = null;
      let cTotalDistance: number | null = null;
      if (posOffset >= 12 && cBase + posOffset - 4 <= msg.length) {
        const rawLapDist = msg.readFloatLE(cBase + posOffset - 12);
        const rawTotDist = msg.readFloatLE(cBase + posOffset - 8);
        if (Number.isFinite(rawLapDist) && Math.abs(rawLapDist) <= 50000) {
          cLapDistance = rawLapDist;
        }
        if (Number.isFinite(rawTotDist) && Math.abs(rawTotDist) <= 1000000) {
          cTotalDistance = rawTotDist;
        }
      }

      let cDeltaAheadMs: number | null = null;
      let cDeltaLeaderMs: number | null = null;
      if (packetFormat === 2023 && carStride === 50 && posOffset === 30) {
        // F1 23 (50B/carro, posOffset=30): deltas são uint16 em +14 e +16 (sem byte MinutesPart)
        if (cBase + posOffset - 12 <= msg.length) {
          const rawAhead23 = msg.readUInt16LE(cBase + posOffset - 16);
          const rawLeader23 = msg.readUInt16LE(cBase + posOffset - 14);
          if (rawAhead23 !== 0xffff) cDeltaAheadMs = rawAhead23;
          if (rawLeader23 !== 0xffff) cDeltaLeaderMs = rawLeader23;
        }
      } else if (posOffset >= 18 && cBase + posOffset - 12 <= msg.length) {
        const aheadMsPart = msg.readUInt16LE(cBase + posOffset - 18);
        const aheadMinPart = msg.readUInt8(cBase + posOffset - 16);
        cDeltaAheadMs = decodeF1LapDeltaMs(aheadMsPart, aheadMinPart);

        const leaderMsPart = msg.readUInt16LE(cBase + posOffset - 15);
        const leaderMinPart = msg.readUInt8(cBase + posOffset - 13);
        cDeltaLeaderMs = decodeF1LapDeltaMs(leaderMsPart, leaderMinPart);
      }

      const isCarGridOrInactive =
        (cResultStatus !== null &&
          cResultStatus !== 0 &&
          cResultStatus !== F1PlayerResultStatus.ACTIVE) ||
        (cLapNum <= 1 && cLapDistance !== null && cLapDistance < 0) ||
        cDriverStatus === 0;

      let cDeltaAheadSec: number | null = null;
      if (cPos === 1 && !isCarGridOrInactive) {
        cDeltaAheadSec = 0;
      } else if (
        cPos > 1 &&
        !isCarGridOrInactive &&
        cDeltaAheadMs !== null &&
        cDeltaAheadMs > 0
      ) {
        cDeltaAheadSec = cDeltaAheadMs / 1000;
      }

      let cDeltaLeaderSec: number | null = null;
      if (cPos === 1 && !isCarGridOrInactive) {
        cDeltaLeaderSec = 0;
      } else if (
        cPos > 1 &&
        !isCarGridOrInactive &&
        cDeltaLeaderMs !== null &&
        cDeltaLeaderMs > 0
      ) {
        cDeltaLeaderSec = cDeltaLeaderMs / 1000;
      }

      // INT-01 HOTFIX 02 (H2-P2-01): Extração per-car unificada e simétrica (jogador e adversários)
      // de penalizações e avisos no Packet 2 (LapData), validando cada campo de forma independente.
      // Offsets oficiais validados face a posOffset (2023: 50B/+30, 2024/2025/2026: 57B/+32):
      // +6: m_penalties (uint8, seg), +7: m_totalWarnings (uint8), +8: m_cornerCuttingWarnings (uint8),
      // +9: m_numUnservedDriveThroughPens (uint8), +10: m_numUnservedStopGoPens (uint8), +19: m_pitStopShouldServePen (uint8, 0|1)
      // Sem limites arbitrários inventados abaixo do intervalo uint8: aceita 0..254 e trata 0xFF (255)
      // defensivamente como indisponível/não confirmado (null), e 0|1 para m_pitStopShouldServePen (contrato EA).
      let cPenaltiesSec: number | null = null;
      let cTotalWarnings: number | null = null;
      let cCornerWarnings: number | null = null;
      let cUnservedDT: number | null = null;
      let cUnservedSG: number | null = null;
      let cPitStopShouldServePen: number | null = null;
      if (posOffset + 6 < carStride && cBase + posOffset + 6 < msg.length) {
        const rawPenSec = msg.readUInt8(cBase + posOffset + 6);
        if (rawPenSec < 255) cPenaltiesSec = rawPenSec;
      }
      if (posOffset + 7 < carStride && cBase + posOffset + 7 < msg.length) {
        const rawTotWarn = msg.readUInt8(cBase + posOffset + 7);
        if (rawTotWarn < 255) cTotalWarnings = rawTotWarn;
      }
      if (posOffset + 8 < carStride && cBase + posOffset + 8 < msg.length) {
        const rawCornerWarn = msg.readUInt8(cBase + posOffset + 8);
        if (rawCornerWarn < 255) cCornerWarnings = rawCornerWarn;
      }
      if (posOffset + 9 < carStride && cBase + posOffset + 9 < msg.length) {
        const rawDT = msg.readUInt8(cBase + posOffset + 9);
        if (rawDT < 255) cUnservedDT = rawDT;
      }
      if (posOffset + 10 < carStride && cBase + posOffset + 10 < msg.length) {
        const rawSG = msg.readUInt8(cBase + posOffset + 10);
        if (rawSG < 255) cUnservedSG = rawSG;
      }
      if (posOffset + 19 < carStride && cBase + posOffset + 19 < msg.length) {
        const rawShouldServe = msg.readUInt8(cBase + posOffset + 19);
        if (rawShouldServe === 0 || rawShouldServe === 1) {
          cPitStopShouldServePen = rawShouldServe;
        }
      }
      const cCarSlotValidForPenalties =
        cPos >= 1 &&
        cPos <= formatSpec.maxCars &&
        cResultStatus !== 0 &&
        cResultStatus !== 1;
      const cPenaltiesComplete = Boolean(
        cCarSlotValidForPenalties &&
          cPenaltiesSec !== null &&
          cTotalWarnings !== null &&
          cCornerWarnings !== null &&
          cUnservedDT !== null &&
          cUnservedSG !== null
      );
      const cPenaltiesAvailable = Boolean(
        cCarSlotValidForPenalties &&
          (cPenaltiesSec !== null ||
            cTotalWarnings !== null ||
            cCornerWarnings !== null ||
            cUnservedDT !== null ||
            cUnservedSG !== null ||
            cPitStopShouldServePen !== null)
      );

      const cGridPosRaw =
        posOffset + 11 < carStride && cBase + posOffset + 11 < msg.length
          ? msg.readUInt8(cBase + posOffset + 11)
          : 0;
      const cGridPos =
        cGridPosRaw >= 1 && cGridPosRaw <= formatSpec.maxCars
          ? cGridPosRaw
          : null;

      parsedLapByIndex[c] = {
        carIdx: c,
        lapDistance: cLapDistance,
        totalDistance: cTotalDistance,
        carPosition: cPos <= formatSpec.maxCars ? cPos : 0,
        gridPosition: cGridPos,
        currentLapNum: cLapNum <= 200 ? cLapNum : 0,
        pitStatus: cPit <= 3 ? cPit : 0,
        numPitStops: cStops <= 25 ? cStops : 0,
        sector: cSector <= 2 ? cSector : 0,
        currentLapInvalid: cLapInvalid <= 1 ? cLapInvalid : 0,
        driverStatus: cDriverStatus,
        resultStatus: cResultStatus,
        deltaToCarInFrontMs: cDeltaAheadMs,
        deltaToCarAheadSec: cDeltaAheadSec,
        deltaToRaceLeaderMs: cDeltaLeaderMs,
        deltaToRaceLeaderSec: cDeltaLeaderSec,
        penaltiesAvailable: cPenaltiesAvailable,
        penaltiesComplete: cPenaltiesComplete,
        penaltiesSec: cCarSlotValidForPenalties ? cPenaltiesSec : null,
        totalWarnings: cCarSlotValidForPenalties ? cTotalWarnings : null,
        cornerWarnings: cCarSlotValidForPenalties ? cCornerWarnings : null,
        unservedDriveThroughPens: cCarSlotValidForPenalties ? cUnservedDT : null,
        unservedStopGoPens: cCarSlotValidForPenalties ? cUnservedSG : null,
        pitStopShouldServePen: cCarSlotValidForPenalties
          ? cPitStopShouldServePen
          : null,
        sessionUID: f1TelemetryState.sessionUID,
        overallFrameIdentifier: header.overallFrameIdentifier,
        frameIdentifier: header.frameIdentifier,
        sessionTime: header.sessionTime,
        receivedAtMs: nowMs,
      };
    }
    f1TelemetryState.carLapDataByIndex = parsedLapByIndex;
    tryIngestF1TrackMapFromLiveState(nowMs);

    // Se o jogador terminou a corrida (3=Finished, 4=DNF, 5=DSQ, 6=NotClassified, 7=Retired),
    // atualiza posição/volta finais, transita imediatamente para PLAYER_FINISHED, limpa a fila tática
    // e interrompe antes de gerar qualquer alerta tático!
    if (
      parsedResultStatus >= F1PlayerResultStatus.FINISHED &&
      parsedResultStatus <= F1PlayerResultStatus.RETIRED
    ) {
      f1TelemetryState.position = carPos;
      f1TelemetryState.lastAnnouncedPosition = carPos > 0 ? carPos : 0;
      f1TelemetryState.candidatePosition = carPos;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      f1TelemetryState.currentLap = lapNum;
      f1TelemetryState.pitStatus = pitStat;
      transitionF1SessionLifecycle('PLAYER_FINISHED', {
        nowMs,
        reason: `packet_2_result_status_${parsedResultStatus}`,
        resultStatus: parsedResultStatus,
        isRaceWinner:
          parsedResultStatus === F1PlayerResultStatus.FINISHED && carPos === 1,
        emitTerminalCallout: true,
      });
      return {
        accepted: true,
        reason: 'none',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // Se a sessão já está em PLAYER_FINISHED ou SESSION_ENDED (ex: via Packet 3 RCWN/SEND ou Packet 8),
    // ignora qualquer lógica tática subsequente
    if (isF1SessionInTerminalState(f1TelemetryState)) {
      return {
        accepted: true,
        reason: 'none',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    if (parsedResultStatus > 0) {
      f1TelemetryState.playerResultStatus = parsedResultStatus;
    }
    if (
      parsedResultStatus === F1PlayerResultStatus.ACTIVE ||
      parsedResultStatus === 0
    ) {
      f1TelemetryState.lastPlayerActiveAtMs = nowMs;
      if (f1TelemetryState.sessionLifecycleState === 'INACTIVE') {
        transitionF1SessionLifecycle('ACTIVE', {
          nowMs,
          reason: 'packet_2_active',
        });
      }
    }

    // INT-03: Avaliação determinística das monitorizações de adversários com custo O(1) quando vazias
    if (
      getActiveOpponentWatchCount() > 0 ||
      hasPendingOpponentWatchNotifications()
    ) {
      evaluateOpponentWatchesOnLapData(
        f1TelemetryState,
        nowMs,
        header.frameIdentifier,
        dispatchOpponentWatchRadioAlert
      );
      if (hasPendingOpponentWatchNotifications()) {
        flushPendingOpponentWatchNotifications(
          f1TelemetryState,
          nowMs,
          dispatchOpponentWatchRadioAlert,
          {
            canEnqueue:
              f1TelemetryState.pendingVoiceAlerts.length <
              F1_VOICE_ALERT_QUEUE_MAX_CAPACITY,
          }
        );
      }
    }

    const playerLapRec = parsedLapByIndex[playerCarIdx];
    const isPlayerGridOrInactive =
      (parsedResultStatus !== 0 &&
        parsedResultStatus !== F1PlayerResultStatus.ACTIVE) ||
      (lapNum <= 1 &&
        playerLapRec?.lapDistance !== null &&
        playerLapRec?.lapDistance !== undefined &&
        playerLapRec.lapDistance < 0) ||
      playerLapRec?.driverStatus === 0;

    // 1. Lê Delta oficial para o carro da frente e para o líder (minutes * 60000 + ms, sem teto de 45s)
    if (playerLapRec) {
      if (carPos === 1 && !isPlayerGridOrInactive) {
        f1TelemetryState.gapToCarAheadExactSec = 0;
        f1TelemetryState.gapToCarAheadSec = 0;
        f1TelemetryState.lastValidGapAheadAtMs = nowMs;
        f1TelemetryState.gapToRaceLeaderExactSec = 0;
        f1TelemetryState.lastValidGapLeaderAtMs = nowMs;
      } else if (
        carPos > 1 &&
        !isPlayerGridOrInactive &&
        playerLapRec.deltaToCarAheadSec !== null
      ) {
        f1TelemetryState.gapToCarAheadExactSec = playerLapRec.deltaToCarAheadSec;
        f1TelemetryState.gapToCarAheadSec = playerLapRec.deltaToCarAheadSec;
        f1TelemetryState.lastValidGapAheadAtMs = nowMs;
      } else {
        const prevAheadStillFresh =
          !isPlayerGridOrInactive &&
          carPos > 1 &&
          f1TelemetryState.lastValidGapAheadAtMs > 0 &&
          nowMs - f1TelemetryState.lastValidGapAheadAtMs <=
            F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
          f1TelemetryState.gapToCarAheadExactSec !== null &&
          f1TelemetryState.gapToCarAheadExactSec > 0;
        if (!prevAheadStillFresh) {
          f1TelemetryState.gapToCarAheadExactSec = null;
          f1TelemetryState.gapToCarAheadSec = 0;
          f1TelemetryState.lastValidGapAheadAtMs = 0;
        }
      }

      if (
        carPos > 1 &&
        !isPlayerGridOrInactive &&
        playerLapRec.deltaToRaceLeaderSec !== null
      ) {
        f1TelemetryState.gapToRaceLeaderExactSec =
          playerLapRec.deltaToRaceLeaderSec;
        f1TelemetryState.lastValidGapLeaderAtMs = nowMs;
      } else if (carPos !== 1 || isPlayerGridOrInactive) {
        const prevLeaderStillFresh =
          !isPlayerGridOrInactive &&
          carPos > 1 &&
          f1TelemetryState.lastValidGapLeaderAtMs > 0 &&
          nowMs - f1TelemetryState.lastValidGapLeaderAtMs <=
            F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
          f1TelemetryState.gapToRaceLeaderExactSec !== null &&
          f1TelemetryState.gapToRaceLeaderExactSec > 0;
        if (!prevLeaderStillFresh) {
          f1TelemetryState.gapToRaceLeaderExactSec = null;
          f1TelemetryState.lastValidGapLeaderAtMs = 0;
        }
      }
    }

    // 2. Lê Delta real do carro imediatamente atrás (carPos + 1) usando o intervalo comunicado pelo adversário
    if (
      posOffset >= 18 &&
      carPos >= 1 &&
      carPos < formatSpec.maxCars &&
      carStride >= 40
    ) {
      // INT-01 HOTFIX 02 (H2-P2-02): Só resolve gap do carro imediatamente atrás quando a posição
      // carPos + 1 não for ambígua (único carro nessa posição).
      const behindCandidates: F1CarLapDataRecord[] = [];
      for (let c = 0; c < maxCarsInLapPacket; c++) {
        const oppLap = parsedLapByIndex[c];
        if (!oppLap) continue;
        if (oppLap.carPosition === carPos + 1) {
          behindCandidates.push(oppLap);
        }
      }
      const behindOpponentFound = behindCandidates.length === 1;
      let behindGapSec: number | null = null;
      if (behindOpponentFound && !isPlayerGridOrInactive) {
        const oppLap = behindCandidates[0];
        if (oppLap.deltaToCarAheadSec !== null && oppLap.deltaToCarAheadSec > 0) {
          behindGapSec = oppLap.deltaToCarAheadSec;
        } else if (
          carPos === 1 &&
          oppLap.deltaToRaceLeaderSec !== null &&
          oppLap.deltaToRaceLeaderSec > 0
        ) {
          behindGapSec = oppLap.deltaToRaceLeaderSec;
        }
      }

      if (behindGapSec !== null) {
        f1TelemetryState.gapToCarBehindExactSec = behindGapSec;
        f1TelemetryState.gapToCarBehindSec = behindGapSec;
        f1TelemetryState.lastValidGapBehindAtMs = nowMs;
      } else {
        const prevBehindStillFresh =
          !isPlayerGridOrInactive &&
          behindOpponentFound &&
          f1TelemetryState.lastValidGapBehindAtMs > 0 &&
          nowMs - f1TelemetryState.lastValidGapBehindAtMs <=
            F1_CATEGORY_DEFAULT_MAX_AGE_MS &&
          f1TelemetryState.gapToCarBehindExactSec !== null &&
          f1TelemetryState.gapToCarBehindExactSec > 0;
        if (!prevBehindStillFresh) {
          f1TelemetryState.gapToCarBehindExactSec = null;
          f1TelemetryState.gapToCarBehindSec = 0;
          f1TelemetryState.lastValidGapBehindAtMs = 0;
        }
      }
    } else {
      f1TelemetryState.gapToCarBehindExactSec = null;
      f1TelemetryState.gapToCarBehindSec = 0;
      f1TelemetryState.lastValidGapBehindAtMs = 0;
    }

    // Inicializa baseline de ritmo se ainda estiver zerada na volta atual
    if (
      f1TelemetryState.lastLapGapAheadSec === 0 &&
      f1TelemetryState.gapToCarAheadSec > 0
    ) {
      f1TelemetryState.lastLapGapAheadSec = f1TelemetryState.gapToCarAheadSec;
    }
    if (
      f1TelemetryState.lastLapGapBehindSec === 0 &&
      f1TelemetryState.gapToCarBehindSec > 0
    ) {
      f1TelemetryState.lastLapGapBehindSec = f1TelemetryState.gapToCarBehindSec;
    }

    const prevLap = f1TelemetryState.currentLap;
    const prevPit = f1TelemetryState.pitStatus;

    if (posOffset >= 4 && carBaseOffset + posOffset <= msg.length) {
      const rawScDelta = msg.readFloatLE(carBaseOffset + posOffset - 4);
      if (Number.isFinite(rawScDelta) && Math.abs(rawScDelta) <= 1000) {
        f1TelemetryState.safetyCarDeltaSec = Number(rawScDelta.toFixed(3));
      }
    }

    // DEF-01 & DEF-03: Packet 2 (LapData) NUNCA anula `redFlagActive` nem `restartPending`
    // com base em velocidade (> 60 km/h), distância percorrida (250 m), volta nova, DRS disponível ou bandeira verde local,
    // e NUNCA sintetiza `scarEventType = 3`.
    // HF-2026-RC (C): Apenas regista passagem pelas boxes durante pendência e dispara verificação
    // multi-fonte caso todas as evidências positivas de Packet 1/7/DRSE já estejam satisfeitas.
    if (hasPendingScRestartPhase(f1TelemetryState)) {
      if (pitStat === 1 || pitStat === 2) {
        f1TelemetryState.restartReconcileObservedPitDuringPending = true;
      }
      tryReconcileF1RestartPendingFromEvidence(
        f1TelemetryState,
        'packet2_lap_data',
        header.overallFrameIdentifier,
        header.frameIdentifier,
        nowMs
      );
    }
    if (isF1PlayerInLocalYellowZone(f1TelemetryState, nowMs)) {
      purgeObsoleteF1CombatAlerts('lap_local_yellow', nowMs);
    }
    reconcileF1CombatAlertExpiration(nowMs);

    recordF1RaceStateFrameSnapshot(
      header.frameIdentifier,
      header.overallFrameIdentifier,
      nowMs,
      f1TelemetryState
    );

    // Se mudou de volta (avançou), repõe o estado de volta inválida para detetar transição 0 -> 1 na nova volta
    if (lapNum !== prevLap) {
      f1TelemetryState.currentLapInvalid = 0;
    }

    // Extração completa e simétrica de campos de penalização do jogador a partir de playerLapRec
    // (mesmas regras de validação por campo dos adversários — H2-P2-01):
    // +5: m_currentLapInvalid, +6: m_penalties, +7: m_totalWarnings, +8: m_cornerCuttingWarnings,
    // +9: m_numUnservedDriveThroughPens, +10: m_numUnservedStopGoPens, +19: m_pitStopShouldServePen
    if (carBaseOffset + posOffset + 10 < msg.length) {
      const lapInv = msg.readUInt8(carBaseOffset + posOffset + 5);
      const nextPenSec = playerLapRec ? playerLapRec.penaltiesSec : null;
      const nextTotWarn = playerLapRec ? playerLapRec.totalWarnings : null;
      const nextCornerWarn = playerLapRec ? playerLapRec.cornerWarnings : null;
      const nextUnservedDT = playerLapRec
        ? playerLapRec.unservedDriveThroughPens
        : null;
      const nextUnservedSG = playerLapRec
        ? playerLapRec.unservedStopGoPens
        : null;
      const nextShouldServePen = playerLapRec
        ? playerLapRec.pitStopShouldServePen
        : null;

      const prevLapInv = f1TelemetryState.currentLapInvalid;
      const prevPenSecNullable = f1TelemetryState.playerPenaltiesSec;
      const prevTotWarnNullable = f1TelemetryState.playerTotalWarnings;
      const prevCornerWarnNullable = f1TelemetryState.playerCornerWarnings;
      const prevUnservedDTNullable =
        f1TelemetryState.playerUnservedDriveThroughPens;
      const prevUnservedSGNullable = f1TelemetryState.playerUnservedStopGoPens;

      if (lapInv === 0 || lapInv === 1) {
        f1TelemetryState.currentLapInvalid = lapInv;
      }

      // Indicadores explícitos de disponibilidade/anulabilidade do jogador (paridade 1:1 com carLapDataByIndex)
      f1TelemetryState.playerPenaltiesAvailable = Boolean(
        playerLapRec?.penaltiesAvailable
      );
      f1TelemetryState.playerPenaltiesComplete = Boolean(
        playerLapRec?.penaltiesComplete
      );
      f1TelemetryState.playerPenaltiesSec = nextPenSec;
      f1TelemetryState.playerTotalWarnings = nextTotWarn;
      f1TelemetryState.playerCornerWarnings = nextCornerWarn;
      f1TelemetryState.playerUnservedDriveThroughPens = nextUnservedDT;
      f1TelemetryState.playerUnservedStopGoPens = nextUnservedSG;
      f1TelemetryState.playerPitStopShouldServePen = nextShouldServePen;

      // Contratos escalares legados (mantêm tipo number para overlay/consumidores antigos, nunca retendo valor antigo quando null)
      f1TelemetryState.penaltiesSec = nextPenSec ?? 0;
      f1TelemetryState.totalWarnings = nextTotWarn ?? 0;
      f1TelemetryState.cornerWarnings = nextCornerWarn ?? 0;
      f1TelemetryState.unservedDriveThroughPens = nextUnservedDT ?? 0;
      f1TelemetryState.unservedStopGoPens = nextUnservedSG ?? 0;
      f1TelemetryState.pitStopShouldServePen = nextShouldServePen ?? 0;

      if (f1TelemetryState.position > 0) {
        const currentUid = f1TelemetryState.sessionUID;
        const prevUnservedDT = prevUnservedDTNullable ?? 0;
        const prevUnservedSG = prevUnservedSGNullable ?? 0;
        const prevPenSec = prevPenSecNullable ?? 0;
        const prevCornerWarn = prevCornerWarnNullable ?? 0;
        const prevTotWarn = prevTotWarnNullable ?? 0;

        // 1. Transição de Drive Through pendente (aumento ou cumprimento confirmado na box)
        if (nextUnservedDT !== null && nextUnservedDT > prevUnservedDT) {
          const matchedFromPena = tryConsumeRaceControlCounterpart({
            sessionUID: currentUid,
            kind: 'drive_through',
            counterpartSource: 'PENA',
            lapNum,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            nowMs,
          });
          if (!matchedFromPena && f1TelemetryState.alertsEnabled) {
            recordRaceControlSourceEvent({
              sessionUID: currentUid,
              kind: 'drive_through',
              source: 'LAP_DATA',
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
            });
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              'Recebemos uma penalização de passagem pela via das boxes. Temos de a cumprir.',
              3,
              nowMs,
              { category: 'penalty', frameIdentifier: header.frameIdentifier }
            );
          }
        } else if (
          !flashbackDetected &&
          nextUnservedDT !== null &&
          prevUnservedDTNullable !== null &&
          nextUnservedDT < prevUnservedDTNullable &&
          (pitStat !== 0 || prevPit !== 0) &&
          nowMs - f1TelemetryState.lastDriveThroughServedAtMs > 4000
        ) {
          f1TelemetryState.lastDriveThroughServedAtMs = nowMs;
          if (f1TelemetryState.alertsEnabled) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              'Passagem pela via das boxes cumprida. Podes retomar o ritmo normal.',
              2,
              nowMs,
              {
                category: 'penalty_served',
                frameIdentifier: header.frameIdentifier,
              }
            );
          }
        }

        // 2. Transição de Stop & Go pendente (aumento ou cumprimento confirmado na box)
        if (nextUnservedSG !== null && nextUnservedSG > prevUnservedSG) {
          const matchedFromPena = tryConsumeRaceControlCounterpart({
            sessionUID: currentUid,
            kind: 'stop_go',
            counterpartSource: 'PENA',
            lapNum,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            nowMs,
          });
          if (!matchedFromPena && f1TelemetryState.alertsEnabled) {
            recordRaceControlSourceEvent({
              sessionUID: currentUid,
              kind: 'stop_go',
              source: 'LAP_DATA',
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
            });
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              'Recebemos uma penalização de Stop and Go. Prepara a paragem para cumprir.',
              3,
              nowMs,
              { category: 'penalty', frameIdentifier: header.frameIdentifier }
            );
          }
        } else if (
          !flashbackDetected &&
          nextUnservedSG !== null &&
          prevUnservedSGNullable !== null &&
          nextUnservedSG < prevUnservedSGNullable &&
          (pitStat !== 0 || prevPit !== 0) &&
          nowMs - f1TelemetryState.lastStopGoServedAtMs > 4000
        ) {
          f1TelemetryState.lastStopGoServedAtMs = nowMs;
          if (f1TelemetryState.alertsEnabled) {
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              'Penalização de Stop and Go cumprida. Saída limpa, foca no aquecimento dos pneus.',
              2,
              nowMs,
              {
                category: 'penalty_served',
                frameIdentifier: header.frameIdentifier,
              }
            );
          }
        }

        // 3. Aumento de penalização acumulada em segundos (m_penalties)
        if (nextPenSec !== null && nextPenSec > prevPenSec) {
          const deltaPen = nextPenSec - prevPenSec;
          const matchedFromPena = tryConsumeRaceControlCounterpart({
            sessionUID: currentUid,
            kind: 'time_penalty',
            counterpartSource: 'PENA',
            lapNum,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            nowMs,
            penaltySeconds: deltaPen,
          });
          if (!matchedFromPena && f1TelemetryState.alertsEnabled) {
            recordRaceControlSourceEvent({
              sessionUID: currentUid,
              kind: 'time_penalty',
              source: 'LAP_DATA',
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
              penaltySeconds: deltaPen,
            });
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              `Recebemos uma penalização de ${deltaPen} segundos. Total acumulado: ${nextPenSec} segundos.`,
              3,
              nowMs,
              {
                category: 'penalty',
                frameIdentifier: header.frameIdentifier,
                allowVerifiedRepeat: true,
              }
            );
          }
        }

        // 4. Transição 0 -> 1 de volta atual invalidada (m_currentLapInvalid) deduplicada por (sessionUID, lapNum) com suporte temporal de Flashback.
        // AUD-F1-06: Elegibilidade estrita do anúncio automático por LapData usando os valores do pacote atual
        // (sem referências obsoletas de pacotes anteriores), mantendo intacto o valor real de `currentLapInvalid`
        // na telemetria/HUD/overlay e não criando registo de deduplicação quando suprimido por contexto.
        const currentDriverStatus = playerLapRec ? playerLapRec.driverStatus : null;
        const isLapInvalidationContextEligible =
          (currentDriverStatus === 1 || currentDriverStatus === 4) &&
          pitStat === 0 &&
          carPos >= 1 &&
          (parsedResultStatus === F1PlayerResultStatus.ACTIVE ||
            parsedResultStatus === 0) &&
          f1TelemetryState.safetyCarStatus !== F1SafetyCarStatus.FORMATION_LAP &&
          !f1TelemetryState.redFlagActive &&
          !isF1VehicleRedFlagActive(f1TelemetryState, nowMs);

        if (
          lapInv === 1 &&
          prevLapInv === 0 &&
          lapNum >= 1 &&
          isLapInvalidationContextEligible
        ) {
          if (!hasInvalidatedLapDedup(currentUid, lapNum)) {
            recordInvalidatedLapDedup({
              sessionUID: currentUid,
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
              source: 'LAP_DATA',
            });
            if (f1TelemetryState.alertsEnabled) {
              f1TelemetryState.lastAlertAtMs = nowMs;
              enqueueF1VoiceAlert('A nossa volta foi invalidada.', 1, nowMs, {
                category: 'lap_invalid',
                frameIdentifier: header.frameIdentifier,
              });
            }
          }
        }

        // 5. Aumento de avisos de limites de pista (m_cornerCuttingWarnings) ou avisos totais (m_totalWarnings)
        // Prioridade 1 (igual a lap_invalid) para preservar ambos quando advertência e invalidação ocorrem em simultâneo.
        const cornerWarn = nextCornerWarn ?? prevCornerWarn;
        const totWarn = nextTotWarn ?? prevTotWarn;
        const cornerWarnDelta =
          nextCornerWarn !== null ? Math.max(0, nextCornerWarn - prevCornerWarn) : 0;
        const totWarnDelta =
          nextTotWarn !== null ? Math.max(0, nextTotWarn - prevTotWarn) : 0;
        const hasOtherWarnIncrease = totWarnDelta > cornerWarnDelta;

        if (cornerWarnDelta > 0) {
          const matchedFromPena = tryConsumeRaceControlCounterpart({
            sessionUID: currentUid,
            kind: 'warning',
            counterpartSource: 'PENA',
            lapNum,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            nowMs,
            warningSubkind: 'corner_cutting',
          });
          if (!matchedFromPena && f1TelemetryState.alertsEnabled) {
            recordRaceControlSourceEvent({
              sessionUID: currentUid,
              kind: 'warning',
              source: 'LAP_DATA',
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
              warningSubkind: 'corner_cutting',
            });
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              `Recebemos uma advertência de limites de pista, ${cornerWarn} no total. Mantém o carro dentro das linhas brancas.`,
              1,
              nowMs,
              {
                category: 'warning',
                frameIdentifier: header.frameIdentifier,
                allowVerifiedRepeat: true,
              }
            );
          }
        }

        if (hasOtherWarnIncrease) {
          const matchedFromPena = tryConsumeRaceControlCounterpart({
            sessionUID: currentUid,
            kind: 'warning',
            counterpartSource: 'PENA',
            lapNum,
            frameIdentifier: header.frameIdentifier,
            sessionTime: header.sessionTime,
            nowMs,
            warningSubkind: 'other_warning',
          });
          if (!matchedFromPena && f1TelemetryState.alertsEnabled) {
            recordRaceControlSourceEvent({
              sessionUID: currentUid,
              kind: 'warning',
              source: 'LAP_DATA',
              lapNum,
              frameIdentifier: header.frameIdentifier,
              overallFrameIdentifier: header.overallFrameIdentifier,
              sessionTime: header.sessionTime,
              recordedAtMs: nowMs,
              warningSubkind: 'other_warning',
            });
            f1TelemetryState.lastAlertAtMs = nowMs;
            enqueueF1VoiceAlert(
              `Recebemos uma advertência oficial, ${totWarn} no total.`,
              1,
              nowMs,
              {
                category: 'warning',
                frameIdentifier: header.frameIdentifier,
                allowVerifiedRepeat: true,
              }
            );
          }
        }
      }
    }

    // Se a volta recuou sem Flashback e com sessionUID == 0n, reinicia a sessão;
    // quando ocorre um Flashback (com ou sem recuo de volta), reconcilia posição, baseline de ritmo e lastLapSummaryLap
    if (
      prevLap >= 1 &&
      lapNum < prevLap &&
      !flashbackDetected &&
      activeSessionUidBigInt === 0n
    ) {
      resetF1SessionTelemetryState();
      sessionResetTriggered = true;
      f1TelemetryState.lastPacketAtMs = nowMs;
      f1TelemetryState.packetFormat = packetFormat;
      f1TelemetryState.lockedPacketFormat = packetFormat;
      f1TelemetryState.playerCarIndex = header.playerCarIndex;
      f1TelemetryState.lastOverallFrameByPacketId[2] =
        header.overallFrameIdentifier;
      f1TelemetryState.lastFrameByPacketId[2] = header.frameIdentifier;
      f1TelemetryState.packetReceivedAtMs[2] = nowMs;
      f1TelemetryState.hasLapPacket = true;
      f1TelemetryState.lastLapPacketAtMs = nowMs;
      transitionF1SessionLifecycle('ACTIVE', {
        nowMs,
        reason: 'packet_2_lap_reset',
      });
    } else if (flashbackDetected) {
      f1TelemetryState.candidatePosition = carPos;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      f1TelemetryState.position = carPos;
      clearF1TrackedPositionAlerts(true);
      if (f1TelemetryState.lastLapSummaryLap > lapNum) {
        f1TelemetryState.lastLapSummaryLap = lapNum > 0 ? lapNum : 1;
      }
      f1TelemetryState.lastLapGapAheadSec = f1TelemetryState.gapToCarAheadSec;
      f1TelemetryState.lastLapGapBehindSec = f1TelemetryState.gapToCarBehindSec;
      f1TelemetryState.paceDeltaAheadSec = 0;
      f1TelemetryState.paceDeltaBehindSec = 0;
    }

    // Atualiza tendência de ritmo (paceDeltaAheadSec / paceDeltaBehindSec) a cada virada de volta
    if (!flashbackDetected && prevLap >= 1 && lapNum === prevLap + 1) {
      if (
        f1TelemetryState.lastLapGapAheadSec > 0 &&
        f1TelemetryState.gapToCarAheadSec > 0
      ) {
        f1TelemetryState.paceDeltaAheadSec = Number(
          (
            f1TelemetryState.lastLapGapAheadSec -
            f1TelemetryState.gapToCarAheadSec
          ).toFixed(2)
        );
      } else {
        f1TelemetryState.paceDeltaAheadSec = 0;
      }
      f1TelemetryState.lastLapGapAheadSec = f1TelemetryState.gapToCarAheadSec;

      if (
        f1TelemetryState.lastLapGapBehindSec > 0 &&
        f1TelemetryState.gapToCarBehindSec > 0
      ) {
        f1TelemetryState.paceDeltaBehindSec = Number(
          (
            f1TelemetryState.gapToCarBehindSec -
            f1TelemetryState.lastLapGapBehindSec
          ).toFixed(2)
        );
      } else {
        f1TelemetryState.paceDeltaBehindSec = 0;
      }
      f1TelemetryState.lastLapGapBehindSec = f1TelemetryState.gapToCarBehindSec;
    }

    f1TelemetryState.currentLap = lapNum;
    f1TelemetryState.pitStatus = pitStat;
    f1TelemetryState.urgencyLevel = evaluateF1EngineerUrgency(
      f1TelemetryState,
      nowMs
    );

    // Define a posição inicial imediatamente ao entrar na pista e inicializa lastLapSummaryLap de forma coerente
    // INT-09 RE-15 + HF03 P2-04 + P1-02: Distinguir início real (grelha/volta 1), reconexão a meio da corrida,
    // troca de carro, pós-Flashback e recuperação de indisponibilidade temporária (carPosition === 0),
    // nunca anunciando P0 nem disparando falsas mensagens de arranque/reconexão a meio da corrida.
    if (f1TelemetryState.position === 0 && carPos >= 1) {
      const lockCtx = f1TelemetryState.lastPositionLockContext;
      const alreadyAnnouncedInSession = f1TelemetryState.hasAnnouncedSessionRadioLock;
      const recoveringFromTemporaryZero =
        alreadyAnnouncedInSession &&
        lockCtx !== 'player_change' &&
        lockCtx !== 'reconnect' &&
        lockCtx !== 'flashback';

      f1TelemetryState.position = carPos;
      f1TelemetryState.candidatePosition = carPos;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      f1TelemetryState.lastPositionLockContext = 'initial';

      if (recoveringFromTemporaryZero) {
        invalidateStalePositionBaselineOnSilentSync(carPos, nowMs, {
          preserveMatchingCurrentTickAlerts: false,
        });
      }

      if (!recoveringFromTemporaryZero) {
        f1TelemetryState.lastLapSummaryLap = lapNum > 0 ? lapNum : 1;
        maxLapSummarizedInSession = lapNum > 0 ? lapNum : 1;
        console.log(
          `[STARK F1 PISTA] Posicao Inicial: P${carPos} | Volta: ${lapNum} | Contexto: ${lockCtx}`
        );
        if (f1TelemetryState.alertsEnabled) {
          if (lockCtx === 'flashback') {
            // Pós-Flashback na mesma sessão: restaura posição silenciosamente sem repetir mensagem de arranque
            f1TelemetryState.hasAnnouncedSessionRadioLock = true;
          } else if (!alreadyAnnouncedInSession && lapNum <= 1) {
            // Início real da corrida (grelha ou volta 1)
            f1TelemetryState.hasAnnouncedSessionRadioLock = true;
            f1TelemetryState.lastAlertAtMs = nowMs;
            const lapInitTxt =
              lapNum >= 1 ? ` na volta ${lapNum}` : ' na grelha de partida';
            enqueueF1VoiceAlert(
              `Rádio ligado, P${carPos}${lapInitTxt}. Tudo pronto, foco no arranque.`,
              3,
              nowMs,
              {
                announcedPositionTarget: carPos,
                positionAlertKind: 'lock',
              }
            );
          } else if (
            !alreadyAnnouncedInSession ||
            lockCtx === 'player_change' ||
            lockCtx === 'reconnect'
          ) {
            // Ligação ou reconexão a meio da corrida (volta > 1) — NUNCA anunciar arranque da corrida!
            f1TelemetryState.hasAnnouncedSessionRadioLock = true;
            f1TelemetryState.lastAlertAtMs = nowMs;
            const lapMidTxt = lapNum >= 1 ? ` na volta ${lapNum}` : '';
            enqueueF1VoiceAlert(
              `Rádio reconectado em P${carPos}${lapMidTxt}. Telemetria operacional.`,
              3,
              nowMs,
              {
                announcedPositionTarget: carPos,
                positionAlertKind: 'lock',
              }
            );
          }
        }
        return {
          accepted: true,
          reason: 'none',
          packetId,
          packetFormat,
          sessionUID: f1TelemetryState.sessionUID,
          sessionResetTriggered,
          playerCarChanged,
          formatChanged,
          flashbackDetected,
        };
      }
    }

    // Se a sessão começou na grelha (lapNum === 0) e passou para a volta 1, garante baseline de resumo na volta 1
    if (f1TelemetryState.lastLapSummaryLap <= 0 && lapNum >= 1) {
      f1TelemetryState.lastLapSummaryLap = lapNum;
    }

    // Aviso de Entrada/Saída da Box (Pit Stop) com verificação de penalizações pendentes — Prioridade CRÍTICA (3)
    if (f1TelemetryState.alertsEnabled && pitStat !== prevPit) {
      if ((pitStat === 1 || pitStat === 2) && prevPit === 0) {
        f1TelemetryState.lastAlertAtMs = nowMs;
        const hasPendingPenaltyForPit =
          f1TelemetryState.pitStopShouldServePen === 1 ||
          f1TelemetryState.unservedDriveThroughPens > 0 ||
          f1TelemetryState.unservedStopGoPens > 0;
        if (hasPendingPenaltyForPit) {
          enqueueF1VoiceAlert(
            'Box nesta volta. Temos penalização pendente para cumprir na paragem.',
            3,
            nowMs,
            { category: 'pit' }
          );
        } else {
          enqueueF1VoiceAlert(
            'Box, box. Atenção ao limitador na entrada do pit lane.',
            3,
            nowMs,
            { category: 'pit' }
          );
        }
      } else if (pitStat === 0 && (prevPit === 1 || prevPit === 2)) {
        f1TelemetryState.lastAlertAtMs = nowMs;
        const stillHasUnservedPenalty =
          f1TelemetryState.unservedDriveThroughPens > 0 ||
          f1TelemetryState.unservedStopGoPens > 0;
        const hasFreshPitExitDamage = isF1PacketCategoryFresh(
          'carDamage',
          nowMs,
          F1_CATEGORY_DEFAULT_MAX_AGE_MS,
          f1TelemetryState
        );
        const flExitDmg = hasFreshPitExitDamage
          ? Math.round(f1TelemetryState.frontLeftWingDamage)
          : 0;
        const frExitDmg = hasFreshPitExitDamage
          ? Math.round(f1TelemetryState.frontRightWingDamage)
          : 0;
        const maxFwExitDmg = Math.max(flExitDmg, frExitDmg);
        const fwSideExitTxt =
          flExitDmg > 0 && frExitDmg > 0
            ? `asa dianteira (esquerda ${flExitDmg}%, direita ${frExitDmg}%)`
            : flExitDmg > 0
            ? `asa dianteira esquerda (${flExitDmg}%)`
            : frExitDmg > 0
            ? `asa dianteira direita (${frExitDmg}%)`
            : `asa dianteira (${maxFwExitDmg}%)`;
        const maxOtherExitDmg = hasFreshPitExitDamage
          ? Math.max(
              f1TelemetryState.rearWingDamage,
              f1TelemetryState.floorDamage,
              f1TelemetryState.diffuserDamage,
              f1TelemetryState.sidepodDamage,
              f1TelemetryState.gearBoxDamage,
              f1TelemetryState.engineDamage,
              f1TelemetryState.tyresDamage.fl,
              f1TelemetryState.tyresDamage.fr,
              f1TelemetryState.tyresDamage.rl,
              f1TelemetryState.tyresDamage.rr,
              f1TelemetryState.brakesDamage.fl,
              f1TelemetryState.brakesDamage.fr,
              f1TelemetryState.brakesDamage.rl,
              f1TelemetryState.brakesDamage.rr
            )
          : 0;
        const pitExitMeta =
          carPos >= 1
            ? {
                category: 'pit' as const,
                announcedPositionTarget: carPos,
                positionAlertKind: 'pit_exit' as const,
              }
            : { category: 'pit' as const };
        if (stillHasUnservedPenalty) {
          const fwPenSuffix =
            hasFreshPitExitDamage && maxFwExitDmg > 0
              ? ` A ${fwSideExitTxt} mantém dano residual.`
              : hasFreshPitExitDamage && maxOtherExitDmg >= 10
              ? ' O carro mantém danos residuais confirmados.'
              : !hasFreshPitExitDamage
              ? ' Sem confirmação atualizada de danos do carro.'
              : '';
          const pitExitPenMsg =
            carPos >= 1
              ? `Saída da box em P${carPos}. Atenção: a penalização continua por cumprir.${fwPenSuffix}`
              : `Saída da box. Atenção: a penalização continua por cumprir.${fwPenSuffix}`;
          enqueueF1VoiceAlert(pitExitPenMsg, 3, nowMs, pitExitMeta);
        } else if (hasFreshPitExitDamage && maxFwExitDmg > 0) {
          const pitExitFwMsg =
            carPos >= 1
              ? `Saída da box em P${carPos}. Atenção: a ${fwSideExitTxt} mantém dano residual. Aquece os pneus com cautela.`
              : `Saída da box. Atenção: a ${fwSideExitTxt} mantém dano residual. Aquece os pneus com cautela.`;
          enqueueF1VoiceAlert(pitExitFwMsg, 3, nowMs, pitExitMeta);
        } else if (hasFreshPitExitDamage && maxOtherExitDmg >= 10) {
          const pitExitStructMsg =
            carPos >= 1
              ? `Saída da box em P${carPos}. Atenção: o carro mantém danos residuais confirmados na telemetria. Aquece os pneus com cautela.`
              : 'Saída da box. Atenção: o carro mantém danos residuais confirmados na telemetria. Aquece os pneus com cautela.';
          enqueueF1VoiceAlert(pitExitStructMsg, 3, nowMs, pitExitMeta);
        } else if (!hasFreshPitExitDamage) {
          const pitExitUnconfirmedMsg =
            carPos >= 1
              ? `Saída da box em P${carPos}. Sem confirmação atualizada de danos do carro; aquece os pneus nas primeiras travagens.`
              : 'Saída da box. Sem confirmação atualizada de danos do carro; aquece os pneus nas primeiras travagens.';
          enqueueF1VoiceAlert(pitExitUnconfirmedMsg, 3, nowMs, pitExitMeta);
        } else {
          const pitExitCleanMsg =
            carPos >= 1
              ? `Saída da box concluída, P${carPos} na pista. Aquece os pneus nas primeiras travagens.`
              : 'Saída da box concluída, de volta à pista. Aquece os pneus nas primeiras travagens.';
          enqueueF1VoiceAlert(pitExitCleanMsg, 3, nowMs, pitExitMeta);
        }
      }
    }

    // Aviso Proativo 1: Ataque na janela de 1.0s (< 1.0s do carro da frente, Cooldown de 45s) — Prioridade NORMAL (1)
    const effectiveAuthLap = evaluateF1EffectiveCombatAuthorization(
      f1TelemetryState,
      nowMs
    );
    if (
      f1TelemetryState.alertsEnabled &&
      effectiveAuthLap.effectiveCombatAuthorized &&
      carPos > 1 &&
      lapNum >= 2 &&
      pitStat === 0 &&
      f1TelemetryState.gapToCarAheadSec >= 0.15 &&
      f1TelemetryState.gapToCarAheadSec < 1.0 &&
      nowMs - f1TelemetryState.lastDrsAlertAtMs > 45000 &&
      nowMs - f1TelemetryState.lastAlertAtMs > 6000
    ) {
      f1TelemetryState.lastDrsAlertAtMs = nowMs;
      f1TelemetryState.lastAlertAtMs = nowMs;
      const gapStr = f1TelemetryState.gapToCarAheadSec
        .toFixed(1)
        .replace('.', ',');
      const drsState = effectiveAuthLap.drsOffensiveAuthorized
        ? resolveF1DrsContextState(nowMs)
        : 'none';
      const attackCall =
        drsState === 'active'
          ? pickRadioVariant('proactive_drs_attack_active', [
              `Estás a ${gapStr} segundos do P${carPos - 1}. DRS ativo, aproveita a reta.`,
              `Menos de um segundo para o P${carPos - 1}, ${gapStr}s. DRS aberto, aproveita a reta.`,
            ])
          : drsState === 'available'
          ? pickRadioVariant('proactive_drs_attack_available', [
              `Estás a ${gapStr} segundos do P${carPos - 1}. DRS disponível nesta zona, prepara o ataque.`,
              `Menos de um segundo para o P${carPos - 1}, ${gapStr}s. Prepara o ataque com DRS.`,
            ])
          : pickRadioVariant('proactive_drs_attack_none', [
              `Estás a ${gapStr} segundos do P${carPos - 1}. Prepara o ataque na reta.`,
              `Menos de um segundo para o P${carPos - 1}, ${gapStr}s. Sai colado da curva para atacar.`,
              `Zona de ataque ao P${carPos - 1}, a ${gapStr} segundos. Aproveita o cone de aspiração.`,
            ]);
      enqueueF1VoiceAlert(attackCall, 1, nowMs, {
        category: drsState !== 'none' ? 'combat_drs' : 'combat_attack',
        frameIdentifier: header.frameIdentifier,
      });
    }

    // Aviso Proativo 2: Defesa contra perseguidor (< 1.0s do carro de trás, Cooldown de 45s) — Prioridade ALTA (2)
    if (
      f1TelemetryState.alertsEnabled &&
      effectiveAuthLap.effectiveCombatAuthorized &&
      carPos >= 1 &&
      lapNum >= 2 &&
      pitStat === 0 &&
      f1TelemetryState.gapToCarBehindSec >= 0.15 &&
      f1TelemetryState.gapToCarBehindSec < 1.0 &&
      nowMs - f1TelemetryState.lastDrsDefenseAlertAtMs > 45000 &&
      nowMs - f1TelemetryState.lastAlertAtMs > 6000
    ) {
      f1TelemetryState.lastDrsDefenseAlertAtMs = nowMs;
      f1TelemetryState.lastAlertAtMs = nowMs;
      const behindStr = f1TelemetryState.gapToCarBehindSec
        .toFixed(1)
        .replace('.', ',');
      const hasFreshErsForDef = isF1CarStatusFieldFresh('ersBatteryPct', nowMs);
      const defendVariants = [
        `Atenção aos espelhos, o P${carPos + 1} está a ${behindStr} segundos. Defende a linha interna.`,
        hasFreshErsForDef && effectiveAuthLap.ersOffensiveAuthorized
          ? `Pressão atrás a ${behindStr} segundos. Guarda bateria para defender na reta.`
          : `Pressão atrás a ${behindStr} segundos. Prepara a defesa na saída de curva.`,
        `Perseguidor a ${behindStr} segundos. Fecha a trajetória interna na travagem.`,
      ];
      const defendCall = pickRadioVariant(
        'proactive_drs_defend',
        defendVariants
      );
      enqueueF1VoiceAlert(defendCall, 2, nowMs, {
        category: 'combat_defend',
        frameIdentifier: header.frameIdentifier,
      });
    }

    // Aviso de abertura de nova volta filtrado (apenas com variação relevante, janela de ataque/defesa, marco de corrida ou intervalo >= 3 voltas)
    if (
      f1TelemetryState.alertsEnabled &&
      !flashbackDetected &&
      prevLap >= 1 &&
      lapNum === prevLap + 1 &&
      pitStat === 0 &&
      nowMs - f1TelemetryState.lastAlertAtMs > 7000
    ) {
      if (f1TelemetryState.lastLapSummaryLap <= 0) {
        f1TelemetryState.lastLapSummaryLap = prevLap;
      }
      const hasSignificantGapDelta =
        Math.abs(f1TelemetryState.paceDeltaAheadSec) >= 0.3 ||
        Math.abs(f1TelemetryState.paceDeltaBehindSec) >= 0.3;
      const inAttackOrDefenseWindow =
        (carPos > 1 &&
          f1TelemetryState.gapToCarAheadSec >= 0.15 &&
          f1TelemetryState.gapToCarAheadSec <= 1.2) ||
        (carPos >= 1 &&
          f1TelemetryState.gapToCarBehindSec >= 0.15 &&
          f1TelemetryState.gapToCarBehindSec <= 1.2);
      const hasFreshSessionForLaps =
        isF1PacketCategoryFresh('session', nowMs) &&
        f1TelemetryState.totalLaps > 0;
      const remainingLaps = hasFreshSessionForLaps
        ? f1TelemetryState.totalLaps - lapNum
        : -1;
      const alreadySummarizedBeforeFlashback =
        lapNum <= maxLapSummarizedInSession;
      const isRaceMilestone =
        !alreadySummarizedBeforeFlashback &&
        hasFreshSessionForLaps &&
        (remainingLaps === 5 ||
          remainingLaps === 3 ||
          lapNum === f1TelemetryState.totalLaps);
      const isPeriodicSummaryDue =
        !alreadySummarizedBeforeFlashback &&
        lapNum - f1TelemetryState.lastLapSummaryLap >= 3;

      if (
        hasSignificantGapDelta ||
        inAttackOrDefenseWindow ||
        isRaceMilestone ||
        isPeriodicSummaryDue
      ) {
        f1TelemetryState.lastAlertAtMs = nowMs;
        f1TelemetryState.lastLapSummaryLap = lapNum;
        if (lapNum > maxLapSummarizedInSession) {
          maxLapSummarizedInSession = lapNum;
        }
        const posLapSuffix = carPos >= 1 ? `, P${carPos}` : '';
        const lapSummaryMeta =
          carPos >= 1
            ? {
                announcedPositionTarget: carPos,
                positionAlertKind: 'lap_summary' as const,
              }
            : undefined;
        const gapLapTxt =
          carPos > 1 &&
          f1TelemetryState.gapToCarAheadSec > 0.1 &&
          f1TelemetryState.gapToCarAheadSec < 20
            ? ` Frente a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')}s.`
            : '';
        const trendTxt =
          carPos > 1 && Math.abs(f1TelemetryState.paceDeltaAheadSec) >= 0.15
            ? f1TelemetryState.paceDeltaAheadSec > 0
              ? ` Ganhámos ${f1TelemetryState.paceDeltaAheadSec.toFixed(1).replace('.', ',')}s na última volta.`
              : ` Perdemos ${Math.abs(f1TelemetryState.paceDeltaAheadSec).toFixed(1).replace('.', ',')}s na última volta.`
            : ' Ritmo constante.';

        if (isRaceMilestone && lapNum === f1TelemetryState.totalLaps) {
          enqueueF1VoiceAlert(
            `Última volta${posLapSuffix}.${gapLapTxt} Mantém o foco até à bandeira.`,
            1,
            nowMs,
            lapSummaryMeta
          );
        } else if (
          isRaceMilestone &&
          (remainingLaps === 5 || remainingLaps === 3)
        ) {
          enqueueF1VoiceAlert(
            `Volta ${lapNum}, faltam ${remainingLaps} voltas${posLapSuffix}.${gapLapTxt}${trendTxt}`,
            1,
            nowMs,
            lapSummaryMeta
          );
        } else {
          enqueueF1VoiceAlert(
            `Volta ${lapNum}${posLapSuffix}.${gapLapTxt}${trendTxt}`,
            1,
            nowMs,
            lapSummaryMeta
          );
        }
      }
    }

    // Sincronização de posição em contexto de box e pit lane:
    // Em permanência (pitStat === 1 ou 2) ou em transições de entrada/saída (pitStat !== prevPit),
    // atualiza silenciosamente position e candidatePosition para que alterações ocorridas no pit lane
    // não sobrevivam como candidatos pendentes para depois da saída da box.
    // HF03 P2-04 + P1-02: Nunca promover lastAnnouncedPosition sem confirmação PLAYED; e nunca invalidar
    // a referência anterior apenas por indisponibilidade transitória (carPos === 0).
    if (pitStat !== 0 || prevPit !== 0) {
      f1TelemetryState.position = carPos;
      if (carPos >= 1) {
        invalidateStalePositionBaselineOnSilentSync(carPos, nowMs, {
          preserveMatchingCurrentTickAlerts: pitStat === 0,
        });
      }
      f1TelemetryState.candidatePosition = carPos;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      return {
        accepted: true,
        reason: 'none',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // P1-02: Se carPos === 0 ocorre em pista/grelha (pitStat === 0), marca a posição atual como
    // temporariamente indisponível sem reter posição antiga obsoleta, sem anunciar P0 e sem
    // acionar o estabilizador de ultrapassagem/perda sobre zero.
    if (carPos === 0) {
      if (f1TelemetryState.position !== 0) {
        console.log(
          `[STARK F1 PISTA] Posicao temporariamente indisponivel (anterior P${f1TelemetryState.position}) | Volta: ${lapNum}`
        );
      }
      f1TelemetryState.position = 0;
      f1TelemetryState.candidatePosition = 0;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      recordF1StintAdvisorSampleFromState(f1TelemetryState, nowMs);
      return {
        accepted: true,
        reason: 'none',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    // Estabilizador rápido (1.0s): Confirma a mudança real de posição em pista
    if (carPos !== f1TelemetryState.candidatePosition) {
      f1TelemetryState.candidatePosition = carPos;
      f1TelemetryState.candidatePositionSinceMs = nowMs;
      return {
        accepted: true,
        reason: 'none',
        packetId,
        packetFormat,
        sessionUID: f1TelemetryState.sessionUID,
        sessionResetTriggered,
        playerCarChanged,
        formatChanged,
        flashbackDetected,
      };
    }

    if (
      carPos !== f1TelemetryState.position &&
      nowMs - f1TelemetryState.candidatePositionSinceMs >= 1000
    ) {
      const prevPos = f1TelemetryState.position;
      f1TelemetryState.position = carPos;

      // HF03 P2-04 (RE-23) + P1-02.1: Cancela alertas de mudança de posição ainda em fila (não extraídos)
      // tornados obsoletos e reconcilia a última posição efetivamente CONFIRMADA como PLAYED com coerência direcional.
      cancelSupersededQueuedPositionAlerts(carPos, nowMs);
      purgeExpiredF1VoiceAlerts(nowMs, F1_VOICE_ALERT_MAX_AGE_MS);
      const posRef = reconcileF1PositionAnnouncementReference(nowMs);
      const hasRawBaseline = posRef.confirmedPos > 0 && !posRef.ambiguous;
      const telemetryDeltaSign = prevPos > 0 ? Math.sign(carPos - prevPos) : 0;
      const confirmedDeltaSign = hasRawBaseline
        ? Math.sign(carPos - posRef.confirmedPos)
        : 0;
      const hasDirectionalConflict =
        hasRawBaseline &&
        prevPos > 0 &&
        telemetryDeltaSign !== 0 &&
        confirmedDeltaSign !== 0 &&
        telemetryDeltaSign !== confirmedDeltaSign;
      const hasUnambiguousBaseline = hasRawBaseline && !hasDirectionalConflict;

      console.log(
        `[STARK F1 PISTA] Posicao Confirmada: P${prevPos} -> P${carPos} (ref. PLAYED: ${
          posRef.confirmedPos > 0 ? `P${posRef.confirmedPos}` : 'N/D'
        }${
          posRef.ambiguous || hasDirectionalConflict ? ' [AMBIGUA]' : ''
        }) | Volta: ${lapNum}`
      );

      const shouldEmitPositionAlert = hasUnambiguousBaseline
        ? carPos !== posRef.confirmedPos
        : prevPos > 0
        ? carPos !== prevPos
        : true;

      if (
        shouldEmitPositionAlert &&
        f1TelemetryState.alertsEnabled &&
        nowMs - f1TelemetryState.lastAlertAtMs > 2500
      ) {
        const posEffectiveAuth = evaluateF1EffectiveCombatAuthorization(
          f1TelemetryState,
          nowMs
        );
        const nonCombatCat: F1VoiceAlertCategory =
          !posEffectiveAuth.raceControlAuthorized ? 'race_control' : 'damage';
        let announced = false;
        if (!hasUnambiguousBaseline) {
          // Referência falada inexistente, invalidada após transição silenciosa, conflituosa com o delta físico
          // ou ambígua (EXTRACTED/ACCEPTED/PLAYING sem ACK, INTERRUPTED, EXPIRED pós-extração):
          // NUNCA inventar ganho ou perda — emitir comunicado factual neutro.
          announced = enqueueF1VoiceAlert(
            pickF1NeutralPositionCallout(carPos, lapNum, nowMs),
            2,
            nowMs,
            {
              category: posEffectiveAuth.effectiveCombatAuthorized
                ? 'tactical'
                : nonCombatCat,
              frameIdentifier: header.frameIdentifier,
              announcedPositionTarget: carPos,
              positionAlertKind: 'position_change',
            }
          );
        } else if (
          carPos > posRef.confirmedPos &&
          (prevPos === 0 || carPos > prevPos)
        ) {
          announced = enqueueF1VoiceAlert(
            pickF1PositionLossCallout(
              posRef.confirmedPos,
              carPos,
              lapNum,
              nowMs
            ),
            2,
            nowMs,
            {
              category: posEffectiveAuth.effectiveCombatAuthorized
                ? 'combat_defend'
                : nonCombatCat,
              frameIdentifier: header.frameIdentifier,
              announcedPositionTarget: carPos,
              positionAlertKind: 'position_change',
            }
          );
        } else if (
          carPos < posRef.confirmedPos &&
          (prevPos === 0 || carPos < prevPos)
        ) {
          announced = enqueueF1VoiceAlert(
            pickF1OvertakeCallout(
              posRef.confirmedPos,
              carPos,
              lapNum,
              f1TelemetryState.gapToCarAheadSec,
              nowMs
            ),
            2,
            nowMs,
            {
              category: posEffectiveAuth.effectiveCombatAuthorized
                ? 'combat_attack'
                : nonCombatCat,
              frameIdentifier: header.frameIdentifier,
              announcedPositionTarget: carPos,
              positionAlertKind: 'position_change',
            }
          );
        }
        if (announced) {
          f1TelemetryState.lastAlertAtMs = nowMs;
        }
      }
    }

    recordF1StintAdvisorSampleFromState(f1TelemetryState, nowMs);

    return {
      accepted: true,
      reason: 'none',
      packetId,
      packetFormat,
      sessionUID: f1TelemetryState.sessionUID,
      sessionResetTriggered,
      playerCarChanged,
      formatChanged,
      flashbackDetected,
    };
  }

  // Outros Packet IDs válidos (0, 4, 5, 9, 11, 12, 13, 14, 15): regista frame e cabeçalho sem falha
  f1TelemetryState.lastPacketAtMs = nowMs;
  f1TelemetryState.packetFormat = packetFormat;
  f1TelemetryState.gameYear = header.gameYear || 25;
  f1TelemetryState.sessionTime = header.sessionTime;
  f1TelemetryState.frameIdentifier = header.frameIdentifier;
  f1TelemetryState.overallFrameIdentifier = header.overallFrameIdentifier;
  f1TelemetryState.playerCarIndex = header.playerCarIndex;
  f1TelemetryState.secondaryPlayerCarIndex = header.secondaryPlayerCarIndex;
  f1TelemetryState.lastOverallFrameByPacketId[packetId] =
    header.overallFrameIdentifier;
  f1TelemetryState.lastFrameByPacketId[packetId] = header.frameIdentifier;
  f1TelemetryState.packetReceivedAtMs[packetId] = nowMs;

  return {
    accepted: true,
    reason: 'none',
    packetId,
    packetFormat,
    sessionUID: f1TelemetryState.sessionUID,
    sessionResetTriggered,
    playerCarChanged,
    formatChanged,
    flashbackDetected,
  };
}

let activeF1UdpSocket: dgram.Socket | null = null;
let activeF1MaintenanceInterval: ReturnType<typeof setInterval> | null = null;

export function stopF1UdpTelemetryListener(): void {
  if (activeF1MaintenanceInterval) {
    clearInterval(activeF1MaintenanceInterval);
    activeF1MaintenanceInterval = null;
  }
  if (activeF1UdpSocket) {
    try {
      activeF1UdpSocket.close();
    } catch {
      // ignore
    }
    activeF1UdpSocket = null;
  }
}

export function startF1UdpTelemetryListener(
  sanitizeTextFn?: (text: string) => string
): void {
  if (sanitizeTextFn) {
    sanitizeF1TextFn = sanitizeTextFn;
  }
  try {
    stopF1UdpTelemetryListener();
    const udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    activeF1UdpSocket = udpSocket;

    // DEF-08 & DEF-09: Manutenção periódica leve (1 Hz) para invalidar alertas ofensivos
    // e a instrução atual da overlay WPF mesmo quando todos os pacotes UDP param de chegar.
    activeF1MaintenanceInterval = setInterval(() => {
      try {
        reconcileF1CombatAlertExpiration(Date.now());
      } catch {
        // ignore
      }
    }, 1000);
    if (
      activeF1MaintenanceInterval &&
      typeof activeF1MaintenanceInterval.unref === 'function'
    ) {
      activeF1MaintenanceInterval.unref();
    }

    udpSocket.on('message', (msg: Buffer) => {
      processF1UdpPacketBuffer(msg, Date.now());
    });

    udpSocket.on('error', (err) => {
      console.warn(
        `[STARK F1 UDP] Aviso na porta 20777: ${err.message} (Verifique se outro app como Fanatec/D-BOX não está ocupando a porta 20777)`
      );
    });

    const bindHost = String(process.env.F1_UDP_BIND_HOST || '127.0.0.1').trim();
    udpSocket.bind(20777, bindHost, () => {
      if (bindHost === '0.0.0.0') {
        try {
          udpSocket.setBroadcast(true);
        } catch {
          // ignore
        }
      }
      console.log(
        `[STARK F1 UDP] Engenheiro de Pista escutando Telemetria F1 em ${bindHost}:20777 (Formatos 2023 a 2026)...`
      );
    });
  } catch {
    // ignore
  }
}

export interface F1RadioLocalInterceptResult {
  reply: string;
  functionCalls: Array<{ name: string; args: Record<string, unknown> }>;
  searchSources: never[];
}

function formatSecPt(sec: number): string {
  return (Math.round(sec * 10) / 10).toFixed(1).replace('.', ',');
}

function buildPaceTrendPhraseAhead(
  paceDeltaSec: number,
  gapAheadSec: number
): string {
  if (gapAheadSec <= 0.05 || Math.abs(paceDeltaSec) < 0.12) {
    return 'Ritmo equivalente ao dele.';
  }
  if (paceDeltaSec > 0) {
    const lapsToCatch =
      gapAheadSec > 0.4 && paceDeltaSec >= 0.2
        ? `, apanhá-lo em cerca de ${Math.max(1, Math.min(12, Math.ceil(gapAheadSec / paceDeltaSec)))} voltas`
        : '';
    return `Estás a tirar ${formatSecPt(paceDeltaSec)} segundos por volta${lapsToCatch}.`;
  }
  return `Ele abriu ${formatSecPt(Math.abs(paceDeltaSec))} segundos na última volta.`;
}

function buildPostRaceFullSummaryReply(
  summary: F1FinalClassificationSummary
): string {
  if (
    (summary.resultStatus === F1PlayerResultStatus.FINISHED ||
      summary.resultStatus <= 3) &&
    summary.position > 0
  ) {
    const gridClause =
      summary.gridPosition > 0
        ? ` (arrancámos de P${summary.gridPosition})`
        : '';
    const lapsClause = `Completámos ${summary.numLaps} ${summary.numLaps === 1 ? 'volta' : 'voltas'} com ${summary.numPitStops} ${summary.numPitStops === 1 ? 'paragem' : 'paragens'} na box.`;
    const bestLapClause = summary.bestLapTimeFormatted
      ? ` Melhor volta em ${summary.bestLapTimeFormatted}.`
      : '';
    const pointsClause = summary.isOfficial
      ? ` Somámos ${summary.points} ${summary.points === 1 ? 'ponto' : 'pontos'}.`
      : '';
    const penaltiesClause =
      summary.penaltiesTimeSec > 0
        ? ` Penalizações totais: ${summary.penaltiesTimeSec}s.`
        : '';
    return `A corrida terminou. Fechámos em P${summary.position}${gridClause}. ${lapsClause}${bestLapClause}${pointsClause}${penaltiesClause}`;
  }

  if (summary.resultStatus === F1PlayerResultStatus.FINISHED) {
    const gridClause =
      summary.gridPosition > 0
        ? ` (arrancámos de P${summary.gridPosition})`
        : '';
    const lapsClause = `Completámos ${summary.numLaps} ${summary.numLaps === 1 ? 'volta' : 'voltas'} com ${summary.numPitStops} ${summary.numPitStops === 1 ? 'paragem' : 'paragens'} na box.`;
    const bestLapClause = summary.bestLapTimeFormatted
      ? ` Melhor volta em ${summary.bestLapTimeFormatted}.`
      : '';
    const pointsClause = summary.isOfficial
      ? ` Somámos ${summary.points} ${summary.points === 1 ? 'ponto' : 'pontos'}.`
      : '';
    const penaltiesClause =
      summary.penaltiesTimeSec > 0
        ? ` Penalizações totais: ${summary.penaltiesTimeSec}s.`
        : '';
    return `A corrida terminou (${summary.resultStatusLabelPt}), sem posição final confirmada${gridClause}. ${lapsClause}${bestLapClause}${pointsClause}${penaltiesClause}`;
  }

  const reasonClause =
    summary.isOfficial && summary.resultReason > 0
      ? ` (${summary.resultReasonLabelPt})`
      : '';
  const gridPart =
    summary.gridPosition > 0
      ? `, tendo partido de P${summary.gridPosition}`
      : '';
  return `A corrida terminou com estado: ${summary.resultStatusLabelPt}${reasonClause}, após ${summary.numLaps} ${summary.numLaps === 1 ? 'volta concluída' : 'voltas concluídas'}${gridPart}.`;
}

// ============================================================================
// F1.4-C1.5 — CAMADA SEMÂNTICA, FACTOS ESTRATÉGICOS E CONTEXTO CONVERSACIONAL
// ============================================================================

export type F1SessionKind =
  | 'RACE'
  | 'SPRINT'
  | 'QUALIFYING'
  | 'PRACTICE'
  | 'TIME_TRIAL'
  | 'UNKNOWN';

export interface F1SessionSemantics {
  sessionTypeRaw: number | null;
  sessionKind: F1SessionKind;
  sessionKindLabelPt: string;
  isFixedDistanceRace: boolean;
  isTimedSession: boolean;
  isFormationLap: boolean;
  isTerminal: boolean;
  currentLap: number;
  totalLapsRaw: number;
  hasFixedTotalLaps: boolean;
  remainingLaps: number | null;
  isLastLap: boolean;
  driverStatusRaw: number | null;
  driverStatusLabelPt: string;
  hasFreshSession: boolean;
  hasFreshLap: boolean;
}

export interface F1FuelSemantics {
  available: boolean;
  fresh: boolean;
  hasPacket: boolean;
  fuelInTankKg: number | null;
  fuelMarginLaps: number | null;
  marginKind: 'surplus' | 'zero' | 'deficit' | 'unknown';
  marginSemanticsKind: 'race_finish_margin' | 'run_estimate' | 'unknown';
  isPhysicallyCritical: boolean;
  isMarginSmallPositive: boolean;
  refuellingAllowed: boolean | null;
  sessionKind: F1SessionKind;
}

export interface F1ResolvedOpponentEntry {
  carIdx: number;
  isPlayer: boolean;
  carPosition: number;
  name: string | null;
  abbreviation: string | null;
  nameAvailable: boolean;
  currentLapNum: number | null;
  lapDistance: number | null;
  deltaToCarAheadSec: number | null;
  deltaToRaceLeaderSec: number | null;
  pitStatus: number | null;
  resultStatus: number | null;
  isActiveInRace?: boolean;
  isFinished?: boolean;
  isRetiredOrInactive: boolean;
  driverRaceStatusLabelPt?: string;
  isLappedRelativeToPlayer: boolean;
  lapsBehindPlayer: number;
  penaltiesAvailable: boolean;
  penaltiesComplete?: boolean;
  penaltiesSec: number | null;
  totalWarnings: number | null;
  cornerWarnings: number | null;
  unservedDriveThroughPens: number | null;
  unservedStopGoPens: number | null;
  pitStopShouldServePen: number | null;
}

export type F1ParticipantStatusCategory =
  | 'ACTIVE'
  | 'FINISHED'
  | 'DNF'
  | 'DSQ'
  | 'NOT_CLASSIFIED'
  | 'RETIRED'
  | 'INACTIVE'
  | 'UNKNOWN';

export interface F1ParticipantLifecycleEntry {
  carIdx: number;
  isPlayer: boolean;
  name: string | null;
  abbreviation: string | null;
  nameAvailable: boolean;
  carPosition: number | null;
  gridPosition: number | null;
  resultStatus: number | null;
  category: F1ParticipantStatusCategory;
  statusLabelPt: string;
  currentLapNum: number | null;
  hasLapData: boolean;
  hasParticipantRecord: boolean;
  participationConfirmed: boolean;
}

export interface F1ParticipantsStatusSummary {
  maxGridSlots: number;
  reportedNumActiveCars: number | null;
  identifiedParticipantsCount: number;
  gridAssignedCount: number;
  confirmedParticipationCount: number;
  unconfirmedStartCount: number;
  startersConfirmedCount: number | null;
  activeCount: number;
  finishedCount: number;
  dnfCount: number;
  dsqCount: number;
  notClassifiedCount: number;
  retiredCount: number;
  inactiveCount: number;
  unknownStatusCount: number;
  nonActiveParticipants: F1ParticipantLifecycleEntry[];
  allIdentifiedParticipants: F1ParticipantLifecycleEntry[];
}

export interface F1StandingsAndGapsFacts {
  hasLapPacket: boolean;
  hasFreshLap: boolean;
  hasParticipantsPacket: boolean;
  hasFreshParticipants: boolean;
  playerCarIdx: number;
  playerPosition: number | null;
  playerLap: number | null;
  activeCarsCount: number;
  finishedCarsCount?: number;
  retiredCarsCount?: number;
  participantsSummary?: F1ParticipantsStatusSummary;
  hasAmbiguousPositions?: boolean;
  ambiguousPositions?: number[];
  isLeader: boolean;
  isLastPlace: boolean;
  gapToLeaderSec: number | null;
  gapToCarAheadSec: number | null;
  gapToCarBehindSec: number | null;
  advantageOverP2Sec: number | null;
  leader: F1ResolvedOpponentEntry | null;
  p2: F1ResolvedOpponentEntry | null;
  p3: F1ResolvedOpponentEntry | null;
  carAheadByPosition: F1ResolvedOpponentEntry | null;
  carBehindByPosition: F1ResolvedOpponentEntry | null;
  nearbyLappedCarAhead: F1ResolvedOpponentEntry | null;
  standings: F1ResolvedOpponentEntry[];
}

export interface F1StrategicFactsSnapshot {
  nowMs: number;
  sessionUID: string;
  session: F1SessionSemantics;
  raceControl: {
    state: F1RaceControlState;
    combatAuthorized: boolean;
    localYellowActive: boolean;
    safetyCarStatus: number;
    redFlagActive: boolean;
    restartPending: boolean;
    intelligence: F1RaceControlIntelligenceReport;
  };
  fuel: F1FuelSemantics;
  standings: F1StandingsAndGapsFacts;
  penalties: {
    penaltiesSec: number;
    totalWarnings: number;
    cornerWarnings: number;
    unservedDriveThroughPens: number;
    unservedStopGoPens: number;
    pitStopShouldServePen: number;
    playerPenaltiesAvailable?: boolean;
    playerPenaltiesComplete?: boolean;
    playerPenaltiesSec?: number | null;
    playerTotalWarnings?: number | null;
    playerCornerWarnings?: number | null;
    playerUnservedDriveThroughPens?: number | null;
    playerUnservedStopGoPens?: number | null;
    playerPitStopShouldServePen?: number | null;
    opponentPenaltiesKnown: boolean;
    knownOpponentsCount: number;
    unknownOpponentsCount: number;
    partialOpponentsCount?: number;
    lapDataPendingPostFlashback?: boolean;
  };
  ers: {
    fresh: boolean;
    batteryPct: number | null;
    deployMode: number | null;
    deployLabelPt: string;
  };
  mechanical: {
    fresh: boolean;
    maxTyreWear: number;
    mostWornTyreLabelPt: string;
    tyresAgeLaps: number | null;
    visualTyreLabelPt: string;
    maxTyreDamage: number;
    mostDamagedTyreLabelPt: string;
    maxFrontWingDamage: number;
    rearWingDamage: number;
    floorDamage: number;
    diffuserDamage: number;
    sidepodDamage: number;
    maxBrakeDamage: number;
    mostDamagedBrakeLabelPt: string;
    gearBoxDamage: number;
    engineDamage: number;
    engineBlown: boolean;
    engineSeized: boolean;
    drsFault: boolean;
    ersFault: boolean;
    repairableIssuesPt: string[];
    nonRepairableIssuesPt: string[];
  };
  freshness: {
    session: boolean;
    lap: boolean;
    carTelemetry: boolean;
    carStatus: boolean;
    carDamage: boolean;
    participants: boolean;
  };
  stintAdvisor?: FullStintAdvisoryReport;
}

export type F1ConversationTopic =
  | 'fuel'
  | 'engine'
  | 'tyres'
  | 'brakes'
  | 'damage'
  | 'gap'
  | 'opponent'
  | 'ers'
  | 'strategy'
  | 'penalties';

export interface F1ConversationContextState {
  sessionUID: string;
  userKey: string;
  topic: F1ConversationTopic | null;
  referencedCarIdx: number | null;
  referencedDriverName: string | null;
  referencedPosition: number | null;
  updatedAtMs: number;
  overallFrameIdentifier: number | null;
}

const F1_CONVERSATION_CONTEXT_TTL_MS = 60_000;
const F1_CONVERSATION_CONTEXT_MAX_USERS = 8;
const f1ConversationContextByUser = new Map<string, F1ConversationContextState>();

export function clearF1ConversationContext(_reason = 'manual'): void {
  f1ConversationContextByUser.clear();
}

export function clearF1ConversationContextForUser(
  userKey = 'default',
  _reason = 'manual'
): void {
  const key = (userKey || 'default').trim() || 'default';
  f1ConversationContextByUser.delete(key);
}

/**
 * INT-01 HOTFIX 02 (H2-P1-03): Identifica pedidos explícitos de lembretes, temporizadores,
 * alarmes, despertadores ou tarefas pessoais (ex.: "Avisa-me daqui a 10 minutos para trocar
 * pneus do carro", "Lembra-me às 18h...", "Cria um temporizador de 5 minutos..."), para que
 * o motor F1 NUNCA sequestre comandos pessoais de agendamento/tempo durante sessões F1 ativas.
 */
export function isExplicitPersonalReminderTimerAlarmOrTaskRequest(
  userMessage: string
): boolean {
  const normMsg = String(userMessage || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Duração relativa explícita de lembrete/temporizador ("daqui a 10 minutos", "em 5 minutos", "dentro de 2 horas")
  const hasRelativeDurationReminder =
    /\b(?:daqui\s+a|para\s+daqui\s+a|dentro\s+de)\s+(?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta|meia)\s*(?:segundos?|seg|minutos?|min|horas?|h)\b/.test(
      normMsg
    ) ||
    /\b(?:avisa(?:-?me)?|lembra(?:-?me)?|notifica(?:-?me)?|desperta(?:-?me)?|acorda(?:-?me)?|poe|por|coloca|cria|define|marca|agenda)\b.*\b(?:em|daqui\s+a)\s+(?:\d+|um|uma|dois|duas|tres|quatro|cinco|dez|quinze|vinte|trinta|meia)\s*(?:segundos?|seg|minutos?|min|horas?|h)\b/.test(
      normMsg
    );
  if (hasRelativeDurationReminder) {
    return true;
  }

  // Horário explícito de alarme/lembrete ("avisa-me às 18h", "lembra-me às 14:30", "desperta-me às 7 horas")
  const hasClockAlarmOrReminder =
    /\b(?:avisa(?:-?me)?|lembra(?:-?me)?|notifica(?:-?me)?|desperta(?:-?me)?|acorda(?:-?me)?|marca(?:-?me)?|agenda(?:-?me)?|poe|por|coloca|cria|define)\b.*\b(?:as|para\s+as)\s+\d{1,2}(?::\d{2}|\s*h(?:oras?)?(?:\s*e\s*(?:\d{1,2}|meia))?)?\b/.test(
      normMsg
    );
  if (hasClockAlarmOrReminder) {
    return true;
  }

  // Comandos explícitos de lembrete / alarme / despertador / temporizador / tarefa
  const hasExplicitTimerAlarmTaskNoun =
    /\b(?:cria(?:r)?|define|definir|poe|por|coloca(?:r)?|marca(?:r)?|agenda(?:r)?|adiciona(?:r)?|cancela(?:r)?|apaga(?:r)?|elimina(?:r)?|remove(?:r)?|conclui(?:r)?|lista(?:r)?|mostra(?:r)?)\s+(?:um\s+|uma\s+|o\s+|a\s+|os\s+|as\s+|meus?\s+|minhas?\s+)?(?:lembretes?|alarmes?|despertador(?:es)?|temporizador(?:es)?|timers?|cronometros?|tarefas?)\b/.test(
      normMsg
    ) ||
    /^(?:por\s+favor\s*,?\s*)?(?:lembra(?:-?me)?|lembre(?:-?me)?)\s+(?:de|para|que|daqui|as)\b/.test(
      normMsg.trim()
    ) ||
    /^(?:por\s+favor\s*,?\s*)?(?:alarme|despertador|temporizador|timer|lembrete|tarefa)\b/.test(
      normMsg.trim()
    );

  return hasExplicitTimerAlarmTaskNoun;
}

/**
 * INT-01 HOTFIX 02 (H2-P1-03): Identifica pedidos sobre alertas automáticos de Race Control
 * JÁ suportados nativamente pelo motor (Safety Car, VSC, recolha do Safety Car, bandeira verde/vermelha
 * e relançamento da corrida), para não contradizer capacidades reais já existentes.
 */
export function isSupportedF1RaceControlAlertRequest(
  userMessage: string
): boolean {
  if (isExplicitPersonalReminderTimerAlarmOrTaskRequest(userMessage)) {
    return false;
  }
  const normMsg = String(userMessage || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const hasAlertVerb =
    /\b(avisa(?:-?me)?|notifica(?:-?me)?|alerta(?:-?me)?|diz(?:-?me)?|informa(?:-?me)?|chama(?:-?me)?)\b/.test(
      normMsg
    );
  const hasFutureTrigger =
    /\b(quando|assim\s+que|logo\s+que|sempre\s+que|se|caso)\b/.test(normMsg);
  if (!hasAlertVerb || !hasFutureTrigger) {
    return false;
  }

  return /\b(safety\s+car|vsc|bandeira\s+(?:verde|vermelha)|relancamento|corrida\s+(?:for\s+|seja\s+)?retomada|retomar\s+a\s+corrida)\b/.test(
    normMsg
  );
}

/**
 * INT-01 HOTFIX 02 (H2-P2-05): Determina se um turno pertence ao domínio F1 ou faz referência
 * a um piloto ativo da sessão; caso contrário, o contexto conversacional curto de F1 deve ser
 * invalidado para evitar fugas de entidade após tópicos não relacionados (ex.: "Que horas são em Lisboa?").
 */
export function isF1RelatedTurnForContextRetention(
  userMessage: string,
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  const normMsg = String(userMessage || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    /\b(f1|formula\s*1|corrida|volta|voltas|pista|pneus?|box(?:es)?|pit[\s-]*(?:stop|lane)?|combustivel|gasolina|deposito|ers|drs|bateria|motor|danos?|asa|asas|travoes|penaliza(?:cao|coes)|penalidade(?:s)?|avisos?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|safety\s+car|vsc|bandeira|gap|gaps|intervalo|vantagem|posicao|lider|piloto|adversario|perseguidor|classificacao|grelha|telemetria|engenheiro|podio|virtualmente|p\d{1,2})\b/.test(
      normMsg
    )
  ) {
    return true;
  }
  const padded = ` ${normalizeDriverLookupToken(normMsg)} `;
  for (const key of Object.keys(state.carParticipantsByIndex)) {
    const part = state.carParticipantsByIndex[Number(key)];
    if (!part || !isParticipantNameUsable(part.name, part)) continue;
    const normFull = normalizeDriverLookupToken(part.name);
    const tokens = normFull.split(' ').filter((t) => t.length >= 3);
    if (
      (normFull.length >= 3 && padded.includes(` ${normFull} `)) ||
      tokens.some((tok) => padded.includes(` ${tok} `))
    ) {
      return true;
    }
  }
  return false;
}

export function recordF1ConversationContext(params: {
  userKey?: string;
  topic: F1ConversationTopic;
  referencedCarIdx?: number | null;
  referencedDriverName?: string | null;
  referencedPosition?: number | null;
  nowMs?: number;
  state?: F1LiveTelemetryState;
}): void {
  const st = params.state ?? f1TelemetryState;
  const userKey = (params.userKey || 'default').trim() || 'default';
  const nowMs = params.nowMs ?? Date.now();
  if (
    !f1ConversationContextByUser.has(userKey) &&
    f1ConversationContextByUser.size >= F1_CONVERSATION_CONTEXT_MAX_USERS
  ) {
    const oldestKey = f1ConversationContextByUser.keys().next().value;
    if (oldestKey) f1ConversationContextByUser.delete(oldestKey);
  }
  f1ConversationContextByUser.set(userKey, {
    sessionUID: st.sessionUID || '',
    userKey,
    topic: params.topic,
    referencedCarIdx:
      typeof params.referencedCarIdx === 'number'
        ? params.referencedCarIdx
        : null,
    referencedDriverName: params.referencedDriverName ?? null,
    referencedPosition:
      typeof params.referencedPosition === 'number'
        ? params.referencedPosition
        : null,
    updatedAtMs: nowMs,
    overallFrameIdentifier:
      st.overallFrameIdentifier > 0 ? st.overallFrameIdentifier : null,
  });
}

export function getValidF1ConversationContext(
  userKey = 'default',
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1ConversationContextState | null {
  const key = (userKey || 'default').trim() || 'default';
  const entry = f1ConversationContextByUser.get(key);
  if (!entry) return null;
  if (nowMs - entry.updatedAtMs > F1_CONVERSATION_CONTEXT_TTL_MS) {
    f1ConversationContextByUser.delete(key);
    return null;
  }
  if (state.sessionUID && entry.sessionUID !== state.sessionUID) {
    f1ConversationContextByUser.delete(key);
    return null;
  }
  if (state.raceStateInvalidatedByFlashback) {
    f1ConversationContextByUser.delete(key);
    return null;
  }
  if (
    state.lastFlashbackOverallFrame !== null &&
    entry.overallFrameIdentifier !== null &&
    compareUint32FrameOrder(
      state.lastFlashbackOverallFrame,
      entry.overallFrameIdentifier
    ) !== 'out_of_order'
  ) {
    f1ConversationContextByUser.delete(key);
    return null;
  }
  return entry;
}

export function formatGapPrecisePt(val: number): string {
  if (!Number.isFinite(val)) return '0,0';
  const absVal = Math.abs(val);
  const rounded3 = Math.round(absVal * 1000) / 1000;
  const fixed3 = rounded3.toFixed(3);
  if (fixed3.endsWith('00')) {
    return rounded3.toFixed(1).replace('.', ',');
  }
  if (fixed3.endsWith('0')) {
    return rounded3.toFixed(2).replace('.', ',');
  }
  return fixed3.replace('.', ',');
}

function formatFuelNumPt(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  const factor = Math.pow(10, maxDecimals);
  const rounded = Math.round(val * factor) / factor;
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
    return String(Math.round(rounded));
  }
  return rounded
    .toFixed(maxDecimals)
    .replace(/0+$/, '')
    .replace(/\.$/, '')
    .replace('.', ',');
}

export function classifyF1SessionKind(sessionType: number | null): F1SessionKind {
  if (sessionType === null || !Number.isFinite(sessionType) || sessionType <= 0) {
    return 'UNKNOWN';
  }
  if (sessionType >= 1 && sessionType <= 4) return 'PRACTICE';
  if (sessionType >= 5 && sessionType <= 14) return 'QUALIFYING';
  if (sessionType === 16) return 'SPRINT';
  if (sessionType === 15 || sessionType === 17) return 'RACE';
  if (sessionType === 18) return 'TIME_TRIAL';
  return 'UNKNOWN';
}

export function getF1SessionKindLabelPt(kind: F1SessionKind): string {
  switch (kind) {
    case 'RACE':
      return 'Corrida';
    case 'SPRINT':
      return 'Corrida Sprint';
    case 'QUALIFYING':
      return 'Qualificação';
    case 'PRACTICE':
      return 'Treinos Livres';
    case 'TIME_TRIAL':
      return 'Contra-relógio';
    default:
      return 'Sessão desconhecida';
  }
}

export function describeF1DriverStatusPt(driverStatus: number | null): string {
  switch (driverStatus) {
    case 0:
      return 'na garagem';
    case 1:
      return 'em volta lançada';
    case 2:
      return 'em volta de regresso às boxes';
    case 3:
      return 'em volta de saída';
    case 4:
      return 'em pista';
    default:
      return 'em pista';
  }
}

export function buildF1SessionSemantics(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1SessionSemantics {
  const hasFreshSession = isF1PacketCategoryFresh(
    'session',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshLap = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const sessionTypeRaw = hasFreshSession ? state.sessionType : state.sessionType;
  const sessionKind = classifyF1SessionKind(sessionTypeRaw);
  const isFixedDistanceRace =
    sessionKind === 'RACE' || sessionKind === 'SPRINT';
  const isTimedSession =
    sessionKind === 'QUALIFYING' ||
    sessionKind === 'PRACTICE' ||
    sessionKind === 'TIME_TRIAL';
  const isFormationLap =
    hasFreshSession && state.safetyCarStatus === F1SafetyCarStatus.FORMATION_LAP;
  const isTerminal = isF1SessionInTerminalState(state);
  const currentLap = state.currentLap;
  const totalLapsRaw = state.totalLaps;
  const hasFixedTotalLaps =
    isFixedDistanceRace && hasFreshSession && totalLapsRaw >= 1;
  const remainingLaps =
    hasFixedTotalLaps && currentLap >= 1
      ? Math.max(0, totalLapsRaw - currentLap)
      : null;
  const isLastLap =
    hasFixedTotalLaps && currentLap >= 1 && currentLap >= totalLapsRaw;
  const playerLapRec =
    state.playerCarIndex >= 0
      ? state.carLapDataByIndex[state.playerCarIndex]
      : undefined;
  const driverStatusRaw =
    playerLapRec && playerLapRec.sessionUID === state.sessionUID
      ? playerLapRec.driverStatus
      : null;

  return {
    sessionTypeRaw,
    sessionKind,
    sessionKindLabelPt: getF1SessionKindLabelPt(sessionKind),
    isFixedDistanceRace,
    isTimedSession,
    isFormationLap,
    isTerminal,
    currentLap,
    totalLapsRaw,
    hasFixedTotalLaps,
    remainingLaps,
    isLastLap,
    driverStatusRaw,
    driverStatusLabelPt: describeF1DriverStatusPt(driverStatusRaw),
    hasFreshSession,
    hasFreshLap,
  };
}

export function buildF1FuelSemantics(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState,
  session?: F1SessionSemantics
): F1FuelSemantics {
  const sess = session ?? buildF1SessionSemantics(nowMs, state);
  const hasPacket = state.hasCarStatusPacket;
  const hasFuelInTank = isF1CarStatusFieldFresh(
    'fuelInTank',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFuelMargin = isF1CarStatusFieldFresh(
    'fuelRemainingLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const fresh = hasFuelInTank && hasFuelMargin;
  const available = hasPacket && fresh;
  const fuelInTankKg = hasFuelInTank
    ? safeFiniteNumberOrNull(state.fuelInTankKg)
    : null;
  const fuelMarginLaps = hasFuelMargin
    ? safeFiniteNumberOrNull(state.fuelRemainingLaps)
    : null;

  const marginKind: F1FuelSemantics['marginKind'] =
    fuelMarginLaps === null
      ? 'unknown'
      : Math.abs(fuelMarginLaps) < 0.005
      ? 'zero'
      : fuelMarginLaps > 0
      ? 'surplus'
      : 'deficit';

  const marginSemanticsKind: F1FuelSemantics['marginSemanticsKind'] =
    sess.isFixedDistanceRace
      ? 'race_finish_margin'
      : sess.isTimedSession
      ? 'run_estimate'
      : 'unknown';

  const isPhysicallyCritical =
    fuelInTankKg !== null && fuelInTankKg <= 1.2;
  const isMarginSmallPositive =
    fuelMarginLaps !== null && fuelMarginLaps >= 0.005 && fuelMarginLaps < 1.0;

  const refuellingAllowed: boolean | null = sess.isFixedDistanceRace
    ? false
    : sess.sessionKind === 'QUALIFYING' || sess.sessionKind === 'PRACTICE'
    ? true
    : null;

  return {
    available,
    fresh,
    hasPacket,
    fuelInTankKg,
    fuelMarginLaps,
    marginKind,
    marginSemanticsKind,
    isPhysicallyCritical,
    isMarginSmallPositive,
    refuellingAllowed,
    sessionKind: sess.sessionKind,
  };
}

export function buildF1FuelReplyPt(
  fuel: F1FuelSemantics,
  session: F1SessionSemantics,
  options?: {
    askSufficiency?: boolean;
    includeErs?: boolean;
    ersBatteryPct?: number | null;
    ersDeployLabelPt?: string;
    combatAuthorized?: boolean;
  }
): string {
  if (!fuel.hasPacket) {
    return 'Ainda não recebi o pacote de estado do carro com os dados de combustível.';
  }
  if (!fuel.fresh || fuel.fuelInTankKg === null || fuel.fuelMarginLaps === null) {
    return 'Os dados de combustível estão desatualizados. A aguardar telemetria atual do carro.';
  }

  const kgStr = formatFuelNumPt(fuel.fuelInTankKg, 1);
  const marginAbsStr = formatFuelNumPt(Math.abs(fuel.fuelMarginLaps), 2);
  const ersTail =
    options?.includeErs && options.ersBatteryPct !== null && options.ersBatteryPct !== undefined
      ? ` Bateria ERS a ${options.ersBatteryPct}%${options.ersDeployLabelPt && options.ersDeployLabelPt !== 'N/D' ? ` no modo ${options.ersDeployLabelPt}` : ''}.`
      : '';

  if (session.isTerminal) {
    return `A sessão já terminou, já não precisamos de gerir combustível (registo final no depósito: ${kgStr} kg).`;
  }

  // Qualificação ou Treinos Livres: m_fuelRemainingLaps representa autonomia estimada para a saída atual (evidência real Hungaroring Q1)
  if (fuel.sessionKind === 'QUALIFYING' || fuel.sessionKind === 'PRACTICE') {
    const sessName =
      fuel.sessionKind === 'QUALIFYING' ? 'qualificação' : 'treinos livres';
    const estLaps = Math.max(0, fuel.fuelMarginLaps);
    const estLapsStr = formatFuelNumPt(estLaps, 2);
    const estUnit = Math.abs(estLaps - 1) < 0.005 ? 'volta' : 'voltas';
    const isLowForRun =
      fuel.isPhysicallyCritical ||
      fuel.fuelInTankKg <= 1.5 ||
      fuel.fuelMarginLaps <= 1.0;
    if (isLowForRun) {
      return `Em ${sessName}, temos ${kgStr} kg de combustível no depósito, o que dá para cerca de ${estLapsStr} ${estUnit} nesta saída. Está baixo — podes regressar às boxes para preparar nova saída e abastecer.${ersTail}`;
    }
    return `Em ${sessName}, temos ${kgStr} kg de combustível no depósito, o que dá para cerca de ${estLapsStr} ${estUnit} na saída atual. Quando precisares de mais voltas, podes regressar às boxes para abastecer.${ersTail}`;
  }

  // Tipo de sessão desconhecido: nunca inventar permissão de reabastecimento
  if (fuel.sessionKind === 'UNKNOWN' || fuel.sessionKind === 'TIME_TRIAL') {
    const signTxt =
      fuel.marginKind === 'surplus'
        ? `margem estimada positiva de +${marginAbsStr} voltas`
        : fuel.marginKind === 'deficit'
        ? `défice estimado de -${marginAbsStr} voltas`
        : 'margem zero (sem reserva adicional)';
    const critNote = fuel.isPhysicallyCritical
      ? ' O depósito físico está muito baixo; convém reduzir o consumo.'
      : '';
    return `Temos ${kgStr} kg de combustível no depósito e ${signTxt}. Como o tipo de sessão não está confirmado na telemetria, não assumo regras de reabastecimento nem autonomia fechada.${critNote}${ersTail}`;
  }

  // Corrida ou Sprint (NUNCA recomendar reabastecimento nas boxes!)
  const lapInfo =
    session.hasFixedTotalLaps && session.remainingLaps !== null
      ? session.isLastLap
        ? ' na última volta'
        : ` com ${session.remainingLaps} ${session.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`
      : '';

  if (fuel.isPhysicallyCritical) {
    const marginNote =
      fuel.marginKind === 'deficit'
        ? `e um défice estimado de ${marginAbsStr} voltas`
        : fuel.marginKind === 'zero'
        ? 'e margem zero'
        : `com margem indicada de +${marginAbsStr} voltas`;
    return `Atenção: o combustível físico no depósito está quase esgotado (${kgStr} kg${lapInfo}, ${marginNote}). Não é permitido reabastecer em corrida — faz Lift and Coast imediato e gere rigorosamente o consumo, sem garantia de chegar à meta se mantiveres ritmo máximo.${ersTail}`;
  }

  if (fuel.marginKind === 'deficit') {
    return `Temos ${kgStr} kg de combustível${lapInfo}, com um défice estimado de ${marginAbsStr} voltas em relação ao final da corrida. Não é suficiente ao ritmo atual e não há reabastecimento em corrida — faz Lift and Coast nas travagens e poupa combustível de imediato.${ersTail}`;
  }

  if (fuel.marginKind === 'zero') {
    return `Temos ${kgStr} kg de combustível${lapInfo}, com margem zero em relação ao final da corrida — sem reserva adicional. Não há garantia sem gestão; faz Lift and Coast para proteger a chegada até à meta.${ersTail}`;
  }

  if (fuel.isMarginSmallPositive) {
    return `Temos ${kgStr} kg de combustível${lapInfo}, com uma margem positiva reduzida de ${marginAbsStr} voltas em relação ao final da corrida. ${options?.askSufficiency ? 'Pode chegar mantendo consumo controlado, mas a reserva é curta — ' : ''}evita desperdícios e aplica Lift and Coast se o consumo subir, pois não há garantia perante mudanças de ritmo ou incidentes.${ersTail}`;
  }

  const sufficiencyClause = options?.askSufficiency
    ? ' Mantendo este ritmo e consumo, deverá ser suficiente até ao fim, mas sem garantia absoluta caso o consumo aumente ou ocorram incidentes.'
    : options?.combatAuthorized === false
    ? ' Aproveita a neutralização para conservar combustível.'
    : ' Mantendo este ritmo, estamos numa situação confortável, continuando a monitorizar o consumo.';

  return `Temos ${kgStr} kg de combustível${lapInfo}, com uma margem positiva de ${marginAbsStr} voltas em relação ao final da corrida.${sufficiencyClause}${ersTail}`;
}

function isParticipantNameUsable(
  name: string | null | undefined,
  part?: F1ParticipantRecord | null
): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (trimmed.length < 2) return false;
  if (
    /^(?:player|jogador|driver|piloto|car|carro|unknown|desconhecido|anonym(?:ous|ized)?|ai\s*driver|racer|hidden|restrito|\?+|-+|\*+|#\d+|\d+)$/i.test(
      trimmed
    )
  ) {
    return false;
  }
  if (part && part.aiControlled === 0 && part.showOnlineNames === 0) {
    if (/^(?:player|user|driver|piloto|car)\b/i.test(trimmed)) return false;
  }
  return true;
}

export function buildF1StandingsAndGapsFacts(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1StandingsAndGapsFacts {
  const hasLapPacket = state.hasLapPacket;
  const hasFreshLap = isF1PacketCategoryFresh(
    'lap',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasParticipantsPacket = state.hasParticipantsPacket;
  const hasFreshParticipants = isF1PacketCategoryFresh(
    'participants',
    nowMs,
    30000,
    state
  );

  const rawOpponents = buildF1OpponentsSnapshot(nowMs, state);
  const playerCarIdx = state.playerCarIndex;

  // Filtra apenas carros efetivamente ativos/classificados na sessão atual (suportando até 24 carros)
  const resolved: F1ResolvedOpponentEntry[] = [];
  let playerEntry: F1ResolvedOpponentEntry | null = null;

  for (const opp of rawOpponents) {
    // Slot inativo: resultStatus 0 (invalid) ou 1 (inactive), ou sem carPosition válida
    if (!opp.lapAvailable || opp.carPosition === null || opp.carPosition < 1) {
      continue;
    }
    if (opp.resultStatus === 0 || opp.resultStatus === 1) {
      continue;
    }
    const partRec = state.carParticipantsByIndex[opp.carIdx] ?? null;
    const usableName = isParticipantNameUsable(opp.name, partRec);
    const isFinished = opp.resultStatus === 3;
    const isRetiredOrInactive =
      opp.resultStatus === 4 ||
      opp.resultStatus === 5 ||
      opp.resultStatus === 6 ||
      opp.resultStatus === 7;
    const isActiveInRace = !isFinished && !isRetiredOrInactive;
    const driverRaceStatusLabelPt =
      opp.resultStatus === 2
        ? 'Em pista'
        : opp.resultStatus === 3
        ? 'Terminado'
        : opp.resultStatus === 4
        ? 'Abandono (DNF)'
        : opp.resultStatus === 5
        ? 'Desclassificado (DSQ)'
        : opp.resultStatus === 6
        ? 'Não classificado'
        : opp.resultStatus === 7
        ? 'Retirado'
        : 'Desconhecido';

    const entry: F1ResolvedOpponentEntry = {
      carIdx: opp.carIdx,
      isPlayer: opp.isPlayer,
      carPosition: opp.carPosition,
      name: usableName ? (opp.name || '').trim() : null,
      abbreviation: usableName ? opp.abbreviation : null,
      nameAvailable: usableName,
      currentLapNum: opp.currentLapNum,
      lapDistance: opp.lapDistance,
      deltaToCarAheadSec:
        opp.carPosition === 1
          ? null
          : opp.deltaToCarAheadSec !== null && opp.deltaToCarAheadSec > 0
          ? opp.deltaToCarAheadSec
          : null,
      deltaToRaceLeaderSec:
        opp.carPosition === 1
          ? 0
          : opp.deltaToRaceLeaderSec !== null && opp.deltaToRaceLeaderSec > 0
          ? opp.deltaToRaceLeaderSec
          : null,
      pitStatus: opp.pitStatus,
      resultStatus: opp.resultStatus,
      isActiveInRace,
      isFinished,
      isRetiredOrInactive,
      driverRaceStatusLabelPt,
      isLappedRelativeToPlayer: false,
      lapsBehindPlayer: 0,
      penaltiesAvailable: opp.penaltiesAvailable,
      penaltiesComplete: opp.penaltiesComplete,
      penaltiesSec: opp.penaltiesAvailable ? opp.penaltiesSec : null,
      totalWarnings: opp.penaltiesAvailable ? opp.totalWarnings : null,
      cornerWarnings: opp.penaltiesAvailable ? opp.cornerWarnings : null,
      unservedDriveThroughPens: opp.penaltiesAvailable
        ? opp.unservedDriveThroughPens
        : null,
      unservedStopGoPens: opp.penaltiesAvailable
        ? opp.unservedStopGoPens
        : null,
      pitStopShouldServePen: opp.penaltiesAvailable
        ? opp.pitStopShouldServePen
        : null,
    };
    if (entry.isPlayer) playerEntry = entry;
    resolved.push(entry);
  }

  resolved.sort((a, b) => {
    if (a.carPosition !== b.carPosition) return a.carPosition - b.carPosition;
    return a.carIdx - b.carIdx;
  });

  // INT-01 HOTFIX 02 (H2-P2-02): Deteção explícita de posições duplicadas na classificação.
  // Quando uma posição é ambígua (2+ carros), NÃO inventar um único ocupante para essa posição!
  const posCounts = new Map<number, number>();
  for (const e of resolved) {
    posCounts.set(e.carPosition, (posCounts.get(e.carPosition) ?? 0) + 1);
  }
  const ambiguousPositions = Array.from(posCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([posNum]) => posNum)
    .sort((a, b) => a - b);
  const hasAmbiguousPositions = ambiguousPositions.length > 0;
  const findUniqueByPosition = (
    posNum: number
  ): F1ResolvedOpponentEntry | null => {
    if ((posCounts.get(posNum) ?? 0) !== 1) return null;
    return resolved.find((e) => e.carPosition === posNum) ?? null;
  };

  const playerPosition =
    hasFreshLap && state.position >= 1
      ? state.position
      : playerEntry?.carPosition ?? null;
  const playerLap =
    hasFreshLap && state.currentLap >= 1
      ? state.currentLap
      : playerEntry?.currentLapNum ?? null;
  const playerLapDist = playerEntry?.lapDistance ?? null;

  // Marca carros retardatários em relação ao jogador
  let nearbyLappedCarAhead: F1ResolvedOpponentEntry | null = null;
  let bestLappedDist = Infinity;
  const trackLen = state.trackLength && state.trackLength > 200 ? state.trackLength : 5000;

  if (playerLap !== null && playerLap >= 2) {
    for (const entry of resolved) {
      if (entry.isPlayer || entry.isRetiredOrInactive || entry.isFinished) continue;
      if (entry.currentLapNum !== null && entry.currentLapNum < playerLap) {
        entry.isLappedRelativeToPlayer = true;
        entry.lapsBehindPlayer = playerLap - entry.currentLapNum;

        if (
          playerLapDist !== null &&
          entry.lapDistance !== null &&
          entry.pitStatus === 0
        ) {
          let aheadDist = entry.lapDistance - playerLapDist;
          if (aheadDist < -trackLen * 0.5) aheadDist += trackLen;
          if (aheadDist > 0 && aheadDist <= 350 && aheadDist < bestLappedDist) {
            bestLappedDist = aheadDist;
            nearbyLappedCarAhead = entry;
          }
        }
      }
    }
  }

  // INT-01 HOTFIX 02 (H2-P2-03): Distinção explícita entre carros ativos em corrida (ACTIVE),
  // carros que já terminaram (FINISHED = 3) e abandonos/desclassificados (DNF/DSQ/NC/RETIRED).
  // `resolved` preserva integralmente a classificação histórica; `runningCars` / `activeCarsCount`
  // / `isLastPlace` refletem estritamente carros ainda em corrida ativa.
  const runningCars = resolved.filter(
    (e) => !e.isRetiredOrInactive && !e.isFinished
  );
  const finishedCarsCount = resolved.filter((e) => e.isFinished).length;
  const retiredCarsCount = resolved.filter((e) => e.isRetiredOrInactive).length;
  const activeCarsCount = runningCars.length;
  const maxActivePosition =
    runningCars.length > 0
      ? runningCars[runningCars.length - 1].carPosition
      : 0;

  const leader = findUniqueByPosition(1);
  const p2 = findUniqueByPosition(2);
  const p3 = findUniqueByPosition(3);

  const isLeader = playerPosition === 1 && (posCounts.get(1) ?? 0) <= 1;
  const isLastPlace =
    playerPosition !== null &&
    maxActivePosition > 0 &&
    playerPosition >= maxActivePosition &&
    !resolved.some(
      (e) =>
        e.carPosition === playerPosition + 1 &&
        !e.isRetiredOrInactive &&
        !e.isFinished
    );

  const carAheadByPosition =
    playerPosition !== null && playerPosition > 1
      ? findUniqueByPosition(playerPosition - 1)
      : null;
  const carBehindByPosition =
    playerPosition !== null && !isLastPlace
      ? findUniqueByPosition(playerPosition + 1)
      : null;

  // Gaps rigorosamente separados — NUNCA converter valor ausente (null) em zero!
  const gapToLeaderSec: number | null = !hasFreshLap || playerPosition === null
    ? null
    : isLeader
    ? 0
    : playerEntry?.deltaToRaceLeaderSec ??
      (state.gapToRaceLeaderExactSec !== null && state.gapToRaceLeaderExactSec > 0
        ? state.gapToRaceLeaderExactSec
        : null);

  const gapToCarAheadSec: number | null =
    !hasFreshLap || playerPosition === null || isLeader
      ? null
      : playerEntry?.deltaToCarAheadSec ??
        (state.gapToCarAheadExactSec !== null && state.gapToCarAheadExactSec > 0
          ? state.gapToCarAheadExactSec
          : null);

  let gapToCarBehindSec: number | null = null;
  if (hasFreshLap && playerPosition !== null && !isLastPlace) {
    if (
      carBehindByPosition !== null &&
      carBehindByPosition.deltaToCarAheadSec !== null
    ) {
      gapToCarBehindSec = carBehindByPosition.deltaToCarAheadSec;
    } else if (
      isLeader &&
      carBehindByPosition !== null &&
      carBehindByPosition.deltaToRaceLeaderSec !== null
    ) {
      gapToCarBehindSec = carBehindByPosition.deltaToRaceLeaderSec;
    } else if (
      (posCounts.get(playerPosition + 1) ?? 0) <= 1 &&
      state.gapToCarBehindExactSec !== null &&
      state.gapToCarBehindExactSec > 0
    ) {
      gapToCarBehindSec = state.gapToCarBehindExactSec;
    }
  }

  const advantageOverP2Sec: number | null = !hasFreshLap
    ? null
    : (posCounts.get(2) ?? 0) > 1
    ? null
    : isLeader
    ? gapToCarBehindSec ??
      p2?.deltaToRaceLeaderSec ??
      p2?.deltaToCarAheadSec ??
      null
    : p2?.deltaToRaceLeaderSec ?? p2?.deltaToCarAheadSec ?? null;

  // RE-24 (F1.6-B HF02): Inventário completo de participantes identificados e estados terminais (22/24, 21 ativos, NC, DSQ, DNF, Retirado, Inativo, Desconhecido).
  // Preserva integralmente `resolved` (`standings`) e exclusões da classificação virtual, mas nunca apaga nem confunde pilotos não ativos/NC.
  const maxGridSlots = (
    SUPPORTED_F1_UDP_FORMAT_SPECS[state.packetFormat || 2025] ||
    SUPPORTED_F1_UDP_FORMAT_SPECS[2025]
  ).maxCars;
  const sessionUidRef = state.sessionUID;
  const allSlotIndices = new Set<number>();
  for (const k of Object.keys(state.carParticipantsByIndex)) {
    const p = state.carParticipantsByIndex[Number(k)];
    if (p && (!sessionUidRef || !p.sessionUID || p.sessionUID === sessionUidRef)) {
      allSlotIndices.add(p.carIdx);
    }
  }
  for (const k of Object.keys(state.carLapDataByIndex)) {
    const l = state.carLapDataByIndex[Number(k)];
    if (l && (!sessionUidRef || !l.sessionUID || l.sessionUID === sessionUidRef)) {
      allSlotIndices.add(l.carIdx);
    }
  }

  const isMeaningfulParticipantRecord = (
    part: F1ParticipantRecord | null | undefined
  ): boolean => {
    if (!part) return false;
    if (part.name && part.name.trim().length > 0) return true;
    if (part.raceNumber > 0 && part.raceNumber < 255) return true;
    if (part.driverId > 0 && part.driverId !== 255 && part.driverId !== 65535) {
      return true;
    }
    return false;
  };

  const classifyParticipantStatus = (
    resultStatus: number | null
  ): { category: F1ParticipantStatusCategory; labelPt: string } => {
    switch (resultStatus) {
      case F1PlayerResultStatus.ACTIVE:
        return { category: 'ACTIVE', labelPt: 'Ativo em pista' };
      case F1PlayerResultStatus.FINISHED:
        return { category: 'FINISHED', labelPt: 'Terminado' };
      case F1PlayerResultStatus.DID_NOT_FINISH:
        return { category: 'DNF', labelPt: 'Abandono (DNF)' };
      case F1PlayerResultStatus.DISQUALIFIED:
        return { category: 'DSQ', labelPt: 'Desclassificado (DSQ)' };
      case F1PlayerResultStatus.NOT_CLASSIFIED:
        return { category: 'NOT_CLASSIFIED', labelPt: 'Não classificado (NC)' };
      case F1PlayerResultStatus.RETIRED:
        return { category: 'RETIRED', labelPt: 'Retirado' };
      case F1PlayerResultStatus.INACTIVE:
        return { category: 'INACTIVE', labelPt: 'Inativo' };
      default:
        return { category: 'UNKNOWN', labelPt: 'Estado desconhecido' };
    }
  };

  const allIdentifiedParticipants: F1ParticipantLifecycleEntry[] = [];
  for (const idx of Array.from(allSlotIndices).sort((a, b) => a - b)) {
    const rawPart = state.carParticipantsByIndex[idx];
    const part =
      rawPart &&
      (!sessionUidRef || !rawPart.sessionUID || rawPart.sessionUID === sessionUidRef)
        ? rawPart
        : null;
    const rawLap = hasFreshLap ? state.carLapDataByIndex[idx] : undefined;
    const lap =
      rawLap &&
      (!sessionUidRef || !rawLap.sessionUID || rawLap.sessionUID === sessionUidRef)
        ? rawLap
        : null;
    const meaningfulPart = isMeaningfulParticipantRecord(part);
    const meaningfulLap = Boolean(
      lap &&
        ((lap.carPosition >= 1 && lap.carPosition <= maxGridSlots) ||
          (lap.resultStatus !== null && lap.resultStatus >= 2))
    );
    if (!meaningfulPart && !meaningfulLap) {
      continue;
    }
    const usableName = part ? isParticipantNameUsable(part.name, part) : false;
    const resStatus = lap ? lap.resultStatus : null;
    const classified = classifyParticipantStatus(resStatus);
    const hasObservedTrackProgress = Boolean(
      lap &&
        ((typeof lap.totalDistance === 'number' &&
          Number.isFinite(lap.totalDistance) &&
          lap.totalDistance > 0) ||
          lap.currentLapNum >= 2)
    );
    const participationConfirmed =
      classified.category === 'FINISHED' ||
      classified.category === 'DNF' ||
      classified.category === 'DSQ' ||
      classified.category === 'RETIRED' ||
      (classified.category === 'ACTIVE' &&
        (hasObservedTrackProgress || Boolean(lap && lap.currentLapNum >= 1))) ||
      hasObservedTrackProgress;
    allIdentifiedParticipants.push({
      carIdx: idx,
      isPlayer: idx === playerCarIdx,
      name: usableName && part ? part.name.trim() : null,
      abbreviation: usableName && part ? part.abbreviation : null,
      nameAvailable: usableName,
      carPosition:
        lap && lap.carPosition >= 1 && lap.carPosition <= maxGridSlots
          ? lap.carPosition
          : null,
      gridPosition:
        lap && typeof lap.gridPosition === 'number' && lap.gridPosition >= 1
          ? lap.gridPosition
          : null,
      resultStatus: resStatus,
      category: classified.category,
      statusLabelPt: classified.labelPt,
      currentLapNum: lap && lap.currentLapNum > 0 ? lap.currentLapNum : null,
      hasLapData: Boolean(lap),
      hasParticipantRecord: meaningfulPart,
      participationConfirmed,
    });
  }

  allIdentifiedParticipants.sort((a, b) => {
    const pA = a.carPosition ?? 999;
    const pB = b.carPosition ?? 999;
    if (pA !== pB) return pA - pB;
    return a.carIdx - b.carIdx;
  });

  const nonActiveParticipants = allIdentifiedParticipants.filter(
    (p) => p.category !== 'ACTIVE'
  );
  const gridAssignedCount = allIdentifiedParticipants.filter(
    (p) => p.gridPosition !== null && p.gridPosition >= 1
  ).length;
  const confirmedParticipationCount = allIdentifiedParticipants.filter(
    (p) => p.participationConfirmed
  ).length;
  const unconfirmedStartCount =
    allIdentifiedParticipants.length - confirmedParticipationCount;
  // HF03 P2-02: Apenas confirma startersConfirmedCount quando TODOS os participantes identificados
  // têm posição de grelha atribuída E participação efetiva confirmada em pista/corrida.
  // NUNCA deduzir largada confirmada apenas por activeCount ou por gridPosition isolada!
  const startersConfirmedCount =
    allIdentifiedParticipants.length > 0 &&
    gridAssignedCount === allIdentifiedParticipants.length &&
    unconfirmedStartCount === 0
      ? confirmedParticipationCount
      : null;

  const participantsSummary: F1ParticipantsStatusSummary = {
    maxGridSlots,
    reportedNumActiveCars:
      hasParticipantsPacket && typeof state.numActiveCars === 'number'
        ? state.numActiveCars
        : null,
    identifiedParticipantsCount: allIdentifiedParticipants.length,
    gridAssignedCount,
    confirmedParticipationCount,
    unconfirmedStartCount,
    startersConfirmedCount,
    activeCount: allIdentifiedParticipants.filter((p) => p.category === 'ACTIVE')
      .length,
    finishedCount: allIdentifiedParticipants.filter(
      (p) => p.category === 'FINISHED'
    ).length,
    dnfCount: allIdentifiedParticipants.filter((p) => p.category === 'DNF')
      .length,
    dsqCount: allIdentifiedParticipants.filter((p) => p.category === 'DSQ')
      .length,
    notClassifiedCount: allIdentifiedParticipants.filter(
      (p) => p.category === 'NOT_CLASSIFIED'
    ).length,
    retiredCount: allIdentifiedParticipants.filter(
      (p) => p.category === 'RETIRED'
    ).length,
    inactiveCount: allIdentifiedParticipants.filter(
      (p) => p.category === 'INACTIVE'
    ).length,
    unknownStatusCount: allIdentifiedParticipants.filter(
      (p) => p.category === 'UNKNOWN'
    ).length,
    nonActiveParticipants,
    allIdentifiedParticipants,
  };

  return {
    hasLapPacket,
    hasFreshLap,
    hasParticipantsPacket,
    hasFreshParticipants,
    playerCarIdx,
    playerPosition,
    playerLap,
    activeCarsCount,
    finishedCarsCount,
    retiredCarsCount,
    participantsSummary,
    hasAmbiguousPositions,
    ambiguousPositions,
    isLeader,
    isLastPlace,
    gapToLeaderSec,
    gapToCarAheadSec,
    gapToCarBehindSec,
    advantageOverP2Sec,
    leader,
    p2,
    p3,
    carAheadByPosition,
    carBehindByPosition,
    nearbyLappedCarAhead,
    standings: resolved,
  };
}

export type F1RequestedStandingsTarget =
  | { kind: 'position'; position: number }
  | { kind: 'relative_to_position'; position: number; direction: 'ahead' | 'behind' }
  | {
      kind: 'relative_to_last';
      basis: 'last_active' | 'last_classified';
      direction: 'ahead' | 'behind';
    }
  | { kind: 'gap_to_position'; position: number }
  | { kind: 'gap_to_last'; basis: 'last_active' | 'last_classified' }
  | { kind: 'ahead' }
  | { kind: 'behind' }
  | { kind: 'direct_rival' }
  | { kind: 'last_active' }
  | { kind: 'last_classified' };

const F1_PT_ORDINAL_POSITIONS: ReadonlyArray<readonly [RegExp, number]> = [
  [/\bvigesim[oa]\s+quart[oa]\b/, 24],
  [/\bvigesim[oa]\s+terceir[oa]\b/, 23],
  [/\bvigesim[oa]\s+segund[oa]\b/, 22],
  [/\bvigesim[oa]\s+primeir[oa]\b/, 21],
  [/\bvigesim[oa]\b/, 20],
  [/\bdecim[oa]\s+non[oa]\b/, 19],
  [/\bdecim[oa]\s+oitav[oa]\b/, 18],
  [/\bdecim[oa]\s+setim[oa]\b/, 17],
  [/\bdecim[oa]\s+sext[oa]\b/, 16],
  [/\bdecim[oa]\s+quint[oa]\b/, 15],
  [/\bdecim[oa]\s+quart[oa]\b/, 14],
  [/\bdecim[oa]\s+terceir[oa]\b/, 13],
  [/\bdecim[oa]\s+segund[oa]\b/, 12],
  [/\bdecim[oa]\s+primeir[oa]\b/, 11],
  [/\bdecim[oa]\b/, 10],
  [/\bnon[oa]\b/, 9],
  [/\boitav[oa]\b/, 8],
  [/\bsetim[oa]\b/, 7],
  [/\bsext[oa]\b/, 6],
  [/\bquint[oa]\b/, 5],
  [/\bquart[oa]\b/, 4],
  [/\bterceir[oa]\b/, 3],
  [/\bsegund[oa]\b/, 2],
  [/\b(?:lider|primeir[oa])\b/, 1],
];

/**
 * HF02 + HF02-REV01 (D3): Extrator determinístico partilhado para consultas de classificação P1..P24,
 * relações de posição ("Quem está à frente do P22?", "Quem está atrás do P22?", "Quem é o piloto à frente do último?"),
 * ordinais masculinos/femininos PT-PT/STT ("Quem está na 22ª posição?", "Qual é a 22ª posição?", "Quem é o P 22?"),
 * e diferenças temporais ("Qual é a diferença para o P22?", "Qual é o gap para o último?").
 * Requer enquadramento inequívoco para evitar falsos positivos com combustível, voltas, setores, stints ou tarefas do Windows.
 */
export function parseF1RequestedStandingsTarget(
  rawOrNormMsg: string
): F1RequestedStandingsTarget | null {
  const normMsg = String(rawOrNormMsg || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!normMsg) return null;

  // 0. Consultas explícitas de diferença/distância/gap para uma posição P1..P24 ou para o último
  // (exclui comparações pairwise "diferença entre X e Y" e "diferença do segundo para o líder", que têm ramos dedicados)
  const hasPairwiseGapCue = /\b(?:diferenca|distancia|gap|intervalo)\s+entre\b/.test(normMsg);
  const hasGapBetweenOtherAndLeader =
    /\b(?:diferenca|distancia|gap|intervalo)\s+d[eo]\s+(?:segundo|p\s*2)\b.*\bpara\s+o\s+lider\b/.test(
      normMsg
    );
  if (!hasPairwiseGapCue && !hasGapBetweenOtherAndLeader) {
    const gapFrameMatch = normMsg.match(
      /\b(?:diferenca|distancia|gap|intervalo|vantagem|quanto\s+tempo\s+(?:temos|falta|estamos)|a\s+que\s+distancia(?:\s+(?:estou|estamos))?)\s+(?:(?:para|sobre|ate)\s+(?:o\s+|a\s+)?|(?:do|da)\s+)(.+)$/
    );
    if (gapFrameMatch) {
      const targetText = gapFrameMatch[1].trim();
      if (/^(?:ultimo\s+classificado|ultima\s+classificada)(?=$|[\s?!.,])/.test(targetText)) {
        return { kind: 'gap_to_last', basis: 'last_classified' };
      }
      if (
        /^(?:ultimo(?:\s+(?:piloto|carro|lugar|em\s+pista|ativo|da\s+grelha|da\s+corrida))?|ultima\s+(?:posicao|colocacao))(?!\s+(?:stint|setor|volta|minuto))(?=$|[\s?!.,])/.test(
          targetText
        )
      ) {
        return { kind: 'gap_to_last', basis: 'last_active' };
      }
      const gapP = targetText.match(/^(?:p|pe)\s*(\d{1,2})(?=$|[\s?!.,])/);
      if (gapP) {
        const posNum = Number(gapP[1]);
        if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
          return { kind: 'gap_to_position', position: posNum };
        }
      }
      const gapNum = targetText.match(
        /^(\d{1,2})(?:º|ª|°|o|a)?(?:\s+(?:lugar|posicao|colocacao|classificad[oa]|piloto|carro))?(?!\s+(?:voltas?|minutos?|segundos?|metros?|stints?|setor))(?=$|[\s?!.,])/
      );
      if (gapNum) {
        const posNum = Number(gapNum[1]);
        if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
          return { kind: 'gap_to_position', position: posNum };
        }
      }
      for (const [re, posNum] of F1_PT_ORDINAL_POSITIONS) {
        const m = targetText.match(re);
        if (
          m &&
          m.index === 0 &&
          !/^(?:primeir[oa]|segund[oa]|terceir[oa])\s+(?:setor|stint|volta)\b/.test(targetText)
        ) {
          return { kind: 'gap_to_position', position: posNum };
        }
      }
    }
  }

  const hasWhoOrStandingsFrame =
    /\b(quem\s+(?:e|esta|vai|vem|segue|ocupa|lidera)|qual\s+(?:e\s+)?(?:o\s+|a\s+)?(?:ultimo|ultima|lider|piloto|carro|p\s*\d{1,2}|\d{1,2}(?:o|a|º|ª|°)?\s+(?:classificad[oa]|piloto|lugar|posicao|colocacao))|adversario\s+direto)\b/.test(
      normMsg
    );

  // Evita falsos positivos em perguntas não classificativas (ex.: "combustível para 22 voltas", "tarefa 22", "segundo setor")
  if (!hasWhoOrStandingsFrame) {
    return null;
  }

  // 1. Relações de posição ancoradas a P1..P24 ou ao último ("Quem está à frente do P22?", "Quem está atrás do P22?", "Quem é o piloto à frente do último?")
  // Avaliado ANTES de P1..P24 e last_active diretos para nunca devolver a própria âncora!
  const relMatch = normMsg.match(
    /\b(?:(?:logo\s+|imediatamente\s+)?(a\s+frente|acima|atras|abaixo))\s+(?:do|da|de)\s+(?:o\s+|a\s+)?(.+)$/
  );
  if (relMatch) {
    const dir: 'ahead' | 'behind' =
      relMatch[1] === 'a frente' || relMatch[1] === 'acima' ? 'ahead' : 'behind';
    const anchorText = relMatch[2].trim();
    if (/^(?:ultimo\s+classificado|ultima\s+classificada)(?=$|[\s?!.,])/.test(anchorText)) {
      return { kind: 'relative_to_last', basis: 'last_classified', direction: dir };
    }
    if (
      /^(?:ultimo(?:\s+(?:piloto|carro|lugar|em\s+pista|ativo|da\s+grelha|da\s+corrida))?|ultima\s+(?:posicao|colocacao))(?!\s+(?:stint|setor|volta|minuto))(?=$|[\s?!.,])/.test(
        anchorText
      )
    ) {
      return { kind: 'relative_to_last', basis: 'last_active', direction: dir };
    }
    const relP = anchorText.match(/^(?:p|pe)\s*(\d{1,2})(?=$|[\s?!.,])/);
    if (relP) {
      const posNum = Number(relP[1]);
      if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
        return { kind: 'relative_to_position', position: posNum, direction: dir };
      }
    }
    const relNum = anchorText.match(
      /^(\d{1,2})(?:º|ª|°|o|a)?(?:\s+(?:lugar|posicao|colocacao|classificad[oa]|piloto|carro))?(?!\s+(?:voltas?|minutos?|segundos?|metros?|stints?|setor))(?=$|[\s?!.,])/
    );
    if (relNum) {
      const posNum = Number(relNum[1]);
      if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
        return { kind: 'relative_to_position', position: posNum, direction: dir };
      }
    }
    for (const [re, posNum] of F1_PT_ORDINAL_POSITIONS) {
      const m = anchorText.match(re);
      if (
        m &&
        m.index === 0 &&
        !/^(?:primeir[oa]|segund[oa]|terceir[oa])\s+(?:setor|stint|volta)\b/.test(anchorText)
      ) {
        return { kind: 'relative_to_position', position: posNum, direction: dir };
      }
    }
  }

  // 2. Último classificado / último piloto / última posição
  if (/\b(?:ultimo\s+classificado|ultima\s+classificada)\b/.test(normMsg)) {
    return { kind: 'last_classified' };
  }
  if (
    /\b(?:ultimo(?:\s+(?:piloto|carro|lugar|em\s+pista|ativo|da\s+grelha|da\s+corrida))?|ultima\s+(?:posicao|colocacao))(?!\s+(?:stint|setor|volta|minuto))\b/.test(
      normMsg
    )
  ) {
    return { kind: 'last_active' };
  }

  // 3. Posição explícita P1..P24 (aceita "p22", "p 22", "pe 22")
  const explicitPMatch = normMsg.match(/\b(?:p|pe)\s*(\d{1,2})\b/);
  if (explicitPMatch) {
    const posNum = Number(explicitPMatch[1]);
    if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
      return { kind: 'position', position: posNum };
    }
  }

  // 4. Posição numérica natural masculina e feminina ("quem é o 22?", "quem está na 22ª posição?", "qual é a 22ª posição?")
  const numericWhoMatch = normMsg.match(
    /\b(?:quem\s+(?:e|esta|vai|segue|ocupa)\s+(?:o\s+|a\s+|em\s+|no\s+|na\s+)?|qual\s+(?:e\s+)?(?:o\s+|a\s+)?)(\d{1,2})(?:º|ª|°|o|a)?(?:\s+(?:lugar|posicao|colocacao|classificad[oa]|piloto|carro))?(?!\s+(?:voltas?|minutos?|segundos?|metros?|stints?|setor))(?=$|[\s?!.,])/
  );
  if (numericWhoMatch) {
    const posNum = Number(numericWhoMatch[1]);
    if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 24) {
      return { kind: 'position', position: posNum };
    }
  }

  // 5. Ordinais em português (ordem composta primeiro: "vigésimo segundo" -> 22, nunca 2)
  for (const [re, posNum] of F1_PT_ORDINAL_POSITIONS) {
    if (re.test(normMsg)) {
      return { kind: 'position', position: posNum };
    }
  }

  // 6. Posições relativas ao jogador
  if (/\badversario\s+direto\b/.test(normMsg)) {
    return { kind: 'direct_rival' };
  }
  if (/\b(?:atras(?:\s+de\s+(?:mim|nos))?|vem\s+atras|de\s+tras)\b/.test(normMsg)) {
    return { kind: 'behind' };
  }
  if (/\b(?:a\s+(?:minha\s+|nossa\s+)?frente|na\s+frente|da\s+frente)\b/.test(normMsg)) {
    return { kind: 'ahead' };
  }

  return null;
}

export function buildF1RaceControlNeutralSuffixPt(
  raceControlState: F1RaceControlState,
  state: F1LiveTelemetryState = f1TelemetryState
): string {
  switch (raceControlState) {
    case 'FULL_SAFETY_CAR':
      return 'Estamos sob Safety Car. Mantém a posição e respeita as instruções da direção de corrida.';
    case 'SAFETY_CAR_RETURNING':
      return state.safetyCarStatus === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR ||
        state.scarSafetyCarType === F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
        ? 'O Safety Car Virtual está a terminar. Mantém o delta positivo e aguarda a bandeira verde.'
        : 'O Safety Car está a regressar às boxes. Mantém a posição até à linha de relançamento.';
    case 'VIRTUAL_SAFETY_CAR':
      return 'Estamos sob Safety Car Virtual. Respeita o delta e mantém a posição.';
    case 'YELLOW_LOCAL':
      return 'Bandeira amarela ativa nesta zona: é proibido ultrapassar.';
    case 'RED_FLAG':
      return 'Bandeira vermelha ativa: corrida suspensa, segue as instruções da direção de corrida.';
    case 'FORMATION_LAP':
      return 'Estamos em volta de formação: mantém a posição e aquece pneus e travões.';
    case 'RESTART_PENDING':
      return 'A aguardar bandeira verde no relançamento: mantém a posição.';
    default:
      return 'A direção de corrida não confirmou bandeira verde: mantém a posição e segue as instruções oficiais.';
  }
}

function normalizeDriverLookupToken(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findF1OpponentsMentionedInQuery(
  normMsg: string,
  standings: F1ResolvedOpponentEntry[]
): F1ResolvedOpponentEntry[] {
  const candidates = standings
    .filter((opp) => opp.nameAvailable && Boolean(opp.name))
    .map((opp) => ({
      id: opp.carIdx,
      name: opp.name as string,
      abbreviation: opp.abbreviation,
      isPlayer: opp.isPlayer,
      ref: opp,
    }));

  return resolveF1DriverCandidatesConservatively(normMsg, candidates).matches;
}

export function buildF1PairwiseGapReplyPt(
  oppA: F1ResolvedOpponentEntry,
  oppB: F1ResolvedOpponentEntry,
  combatAuthorized: boolean,
  raceControlState: F1RaceControlState
): string {
  const nameA = oppA.nameAvailable && oppA.name ? `${oppA.name} (P${oppA.carPosition})` : `P${oppA.carPosition}`;
  const nameB = oppB.nameAvailable && oppB.name ? `${oppB.name} (P${oppB.carPosition})` : `P${oppB.carPosition}`;

  if (oppA.isRetiredOrInactive || oppB.isRetiredOrInactive) {
    return `Não é possível comparar o intervalo em pista entre ${nameA} e ${nameB} porque pelo menos um deles já não está ativo em corrida.`;
  }

  if (
    oppA.currentLapNum !== null &&
    oppB.currentLapNum !== null &&
    oppA.currentLapNum !== oppB.currentLapNum
  ) {
    const lapDiff = Math.abs(oppA.currentLapNum - oppB.currentLapNum);
    const ahead = oppA.currentLapNum > oppB.currentLapNum ? nameA : nameB;
    const behind = oppA.currentLapNum > oppB.currentLapNum ? nameB : nameA;
    return `${ahead} está ${lapDiff} ${lapDiff === 1 ? 'volta' : 'voltas'} à frente de ${behind}; os intervalos em segundos não são diretamente comparáveis entre voltas diferentes.`;
  }

  const dA = oppA.carPosition === 1 ? 0 : oppA.deltaToRaceLeaderSec;
  const dB = oppB.carPosition === 1 ? 0 : oppB.deltaToRaceLeaderSec;
  if (dA === null || dB === null) {
    return `Não existem dados temporais suficientes e comparáveis na telemetria para calcular a diferença exata entre ${nameA} e ${nameB}.`;
  }

  const diffSec = Math.abs(dA - dB);
  const ahead = dA <= dB ? nameA : nameB;
  const behind = dA <= dB ? nameB : nameA;
  const rcNote = !combatAuthorized
    ? ` ${buildF1RaceControlNeutralSuffixPt(raceControlState)}`
    : '';
  return `A diferença entre ${ahead} e ${behind} é de ${formatGapPrecisePt(diffSec)} segundos (${ahead} à frente).${rcNote}`;
}

export function buildF1StrategicFacts(
  nowMs = Date.now(),
  state: F1LiveTelemetryState = f1TelemetryState
): F1StrategicFactsSnapshot {
  const session = buildF1SessionSemantics(nowMs, state);
  const raceControlState = evaluateF1RaceControlState(state, nowMs);
  const combatAuthorized = isF1CombatStrategyAuthorized(state, nowMs);
  const localYellowActive = isF1PlayerInLocalYellowZone(state, nowMs);
  const fuel = buildF1FuelSemantics(nowMs, state, session);
  const standings = buildF1StandingsAndGapsFacts(nowMs, state);

  const hasFreshTelemetry = isF1PacketCategoryFresh(
    'carTelemetry',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshAnyStatusData = isF1CarStatusAnyDataFieldFresh(
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsBattery = isF1CarStatusFieldFresh(
    'ersBatteryPct',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshErsDeploy = isF1CarStatusFieldFresh(
    'ersDeployMode',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshVisualTyre = isF1CarStatusFieldFresh(
    'visualTyreCompound',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshTyresAge = isF1CarStatusFieldFresh(
    'tyresAgeLaps',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );
  const hasFreshDamage = isF1PacketCategoryFresh(
    'carDamage',
    nowMs,
    F1_CATEGORY_DEFAULT_MAX_AGE_MS,
    state
  );

  const deployNames = ['Desativado', 'Médio', 'Hotlap', 'Ultrapassagem'];

  const resolveWheelMax = (four: F1TyresFour) => {
    const arr = [
      { pct: four.fl, labelPt: 'dianteiro esquerdo' },
      { pct: four.fr, labelPt: 'dianteiro direito' },
      { pct: four.rl, labelPt: 'traseiro esquerdo' },
      { pct: four.rr, labelPt: 'traseiro direito' },
    ];
    arr.sort((a, b) => b.pct - a.pct);
    return arr[0];
  };

  const tyreDmgMax = resolveWheelMax(state.tyresDamage);
  const brakeDmgMax = resolveWheelMax(state.brakesDamage);
  const maxFrontWingDamage = Math.max(
    state.frontLeftWingDamage,
    state.frontRightWingDamage
  );

  const repairableIssuesPt: string[] = [];
  const nonRepairableIssuesPt: string[] = [];
  if (hasFreshDamage) {
    if (maxFrontWingDamage >= 15) {
      repairableIssuesPt.push(`asa dianteira (${maxFrontWingDamage}%)`);
    }
    if (tyreDmgMax.pct >= 20) {
      repairableIssuesPt.push(
        `dano estrutural no pneu ${tyreDmgMax.labelPt} (${tyreDmgMax.pct}%)`
      );
    }
    if (state.maxTyreWear >= 60) {
      repairableIssuesPt.push(
        `desgaste elevado nos pneus (${state.maxTyreWear}%)`
      );
    }
    if (state.engineDamage >= 25 || state.engineBlown === 1 || state.engineSeized === 1) {
      nonRepairableIssuesPt.push(
        state.engineBlown === 1
          ? 'motor partido'
          : state.engineSeized === 1
          ? 'motor gripado'
          : `degradação no motor (${state.engineDamage}%)`
      );
    }
    if (state.gearBoxDamage >= 25) {
      nonRepairableIssuesPt.push(`caixa de velocidades (${state.gearBoxDamage}%)`);
    }
    if (brakeDmgMax.pct >= 20) {
      nonRepairableIssuesPt.push(
        `travão ${brakeDmgMax.labelPt} (${brakeDmgMax.pct}%)`
      );
    }
    if (state.rearWingDamage >= 15) {
      nonRepairableIssuesPt.push(`asa traseira (${state.rearWingDamage}%)`);
    }
    if (state.floorDamage >= 15) {
      nonRepairableIssuesPt.push(`fundo plano (${state.floorDamage}%)`);
    }
    if (state.diffuserDamage >= 15) {
      nonRepairableIssuesPt.push(`difusor (${state.diffuserDamage}%)`);
    }
    if (state.sidepodDamage >= 15) {
      nonRepairableIssuesPt.push(`flanco lateral (${state.sidepodDamage}%)`);
    }
  }

  return {
    nowMs,
    sessionUID: state.sessionUID,
    session,
    raceControl: {
      state: raceControlState,
      combatAuthorized,
      localYellowActive,
      safetyCarStatus: state.safetyCarStatus,
      redFlagActive: isF1EffectiveRedFlagActive(state, nowMs),
      restartPending: state.restartPending,
      intelligence: evaluateF1RaceControlIntelligenceForState(state, nowMs),
    },
    fuel,
    standings,
    penalties: (() => {
      const lapDataPendingPostFlashback = Boolean(
        state.lapDataInvalidatedByFlashback
      );
      const nonPlayerOpponents = standings.standings.filter((o) => !o.isPlayer);
      let knownOpponentsCount = 0;
      let partialOpponentsCount = 0;
      let unknownOpponentsCount = 0;
      if (!lapDataPendingPostFlashback) {
        for (const opp of nonPlayerOpponents) {
          const isComplete = Boolean(
            opp.penaltiesComplete ??
              (opp.penaltiesAvailable &&
                opp.penaltiesSec !== null &&
                opp.totalWarnings !== null &&
                opp.cornerWarnings !== null &&
                opp.unservedDriveThroughPens !== null &&
                opp.unservedStopGoPens !== null)
          );
          if (isComplete) {
            knownOpponentsCount += 1;
          } else if (opp.penaltiesAvailable) {
            partialOpponentsCount += 1;
            unknownOpponentsCount += 1;
          } else {
            unknownOpponentsCount += 1;
          }
        }
      } else {
        unknownOpponentsCount = nonPlayerOpponents.length;
      }
      const opponentPenaltiesKnown = Boolean(
        !lapDataPendingPostFlashback &&
          standings.hasFreshLap &&
          nonPlayerOpponents.length > 0 &&
          knownOpponentsCount > 0 &&
          unknownOpponentsCount === 0
      );
      const playerLapValid = Boolean(
        !lapDataPendingPostFlashback && standings.hasFreshLap
      );
      return {
        penaltiesSec: playerLapValid ? state.penaltiesSec : 0,
        totalWarnings: playerLapValid ? state.totalWarnings : 0,
        cornerWarnings: playerLapValid ? state.cornerWarnings : 0,
        unservedDriveThroughPens: playerLapValid
          ? state.unservedDriveThroughPens
          : 0,
        unservedStopGoPens: playerLapValid ? state.unservedStopGoPens : 0,
        pitStopShouldServePen: playerLapValid
          ? state.pitStopShouldServePen
          : 0,
        playerPenaltiesAvailable: Boolean(
          playerLapValid && state.playerPenaltiesAvailable
        ),
        playerPenaltiesComplete: Boolean(
          playerLapValid && state.playerPenaltiesComplete
        ),
        playerPenaltiesSec:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerPenaltiesSec
            : null,
        playerTotalWarnings:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerTotalWarnings
            : null,
        playerCornerWarnings:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerCornerWarnings
            : null,
        playerUnservedDriveThroughPens:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerUnservedDriveThroughPens
            : null,
        playerUnservedStopGoPens:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerUnservedStopGoPens
            : null,
        playerPitStopShouldServePen:
          playerLapValid && state.playerPenaltiesAvailable
            ? state.playerPitStopShouldServePen
            : null,
        opponentPenaltiesKnown,
        knownOpponentsCount,
        unknownOpponentsCount,
        partialOpponentsCount,
        lapDataPendingPostFlashback,
      };
    })(),
    ers: {
      fresh: hasFreshErsBattery,
      batteryPct: hasFreshErsBattery ? state.ersBatteryPct : null,
      deployMode: hasFreshErsDeploy ? state.ersDeployMode : null,
      deployLabelPt:
        hasFreshErsDeploy &&
        state.ersDeployMode >= 0 &&
        state.ersDeployMode < deployNames.length
          ? deployNames[state.ersDeployMode]
          : 'N/D',
    },
    mechanical: {
      fresh: hasFreshDamage,
      maxTyreWear: state.maxTyreWear,
      mostWornTyreLabelPt: state.mostWornTyreLabelPt || 'pneu mais exigido',
      tyresAgeLaps: hasFreshTyresAge ? state.tyresAgeLaps : null,
      visualTyreLabelPt:
        hasFreshVisualTyre && state.visualTyreLabelPt
          ? state.visualTyreLabelPt
          : 'N/D',
      maxTyreDamage: tyreDmgMax.pct,
      mostDamagedTyreLabelPt: tyreDmgMax.labelPt,
      maxFrontWingDamage,
      rearWingDamage: state.rearWingDamage,
      floorDamage: state.floorDamage,
      diffuserDamage: state.diffuserDamage,
      sidepodDamage: state.sidepodDamage,
      maxBrakeDamage: brakeDmgMax.pct,
      mostDamagedBrakeLabelPt: brakeDmgMax.labelPt,
      gearBoxDamage: state.gearBoxDamage,
      engineDamage: state.engineDamage,
      engineBlown: state.engineBlown === 1,
      engineSeized: state.engineSeized === 1,
      drsFault: state.drsFault === 1,
      ersFault: state.ersFault === 1,
      repairableIssuesPt,
      nonRepairableIssuesPt,
    },
    freshness: {
      session: session.hasFreshSession,
      lap: standings.hasFreshLap,
      carTelemetry: hasFreshTelemetry,
      carStatus: hasFreshAnyStatusData,
      carDamage: hasFreshDamage,
      participants: standings.hasFreshParticipants,
    },
    stintAdvisor: evaluateF1StintAdvisorForState(state, nowMs),
  };
}

export const F1_UNSUPPORTED_FUTURE_WATCH_REPLY_PT =
  'Ainda não consigo monitorizar automaticamente esse acontecimento nem criar alertas futuros para pilotos ou eventos em pista, mas posso consultar o estado atual agora mesmo se quiseres.';

/**
 * INT-01 HOTFIX 01 (HF-10): Deteta pedidos de monitorização automática ou alertas futuros
 * específicos de F1 (ex.: "avisa-me quando o Hadjar entrar nas boxes", "se o Norris receber
 * um Drive-Through, diz-me", "avisa-me quando o piloto da frente estiver a menos de um segundo").
 * Nunca cria watchers nem polling; nunca intercetará lembretes, tarefas, alarmes ou temporizadores genéricos.
 */
export function isUnsupportedF1FutureWatchRequest(
  userMessage: string,
  state: F1LiveTelemetryState = f1TelemetryState
): boolean {
  // INT-01 HOTFIX 02 (H2-P1-03): Nunca intercetar lembretes, temporizadores, alarmes ou tarefas pessoais,
  // nem contradizer alertas automáticos de Race Control (Safety Car / VSC / relançamento) já suportados.
  if (isExplicitPersonalReminderTimerAlarmOrTaskRequest(userMessage)) {
    return false;
  }
  if (isSupportedF1RaceControlAlertRequest(userMessage)) {
    return false;
  }

  const normMsg = String(userMessage || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const hasFutureNotifyVerb =
    /\b(avisa(?:-?me)?|notifica(?:-?me)?|alerta(?:-?me)?|diz(?:-?me)?|informa(?:-?me)?|chama(?:-?me)?)\b/.test(
      normMsg
    );
  // Triggers temporais inequívocos ("quando...", "assim que...", "logo que...", "sempre que...")
  const hasExplicitFutureTemporalTrigger =
    /\b(quando|assim\s+que|logo\s+que|sempre\s+que)\b/.test(normMsg);
  // Triggers condicionais ("se...", "caso...") apenas constituem monitorização futura quando
  // acompanhados de verbo de evento/transição futura (ex.: "se o Norris receber...", "caso entre nas boxes"),
  // NUNCA em consultas factuais imediatas no presente ("Avisa-me se o Leclerc tem alguma penalização").
  const hasConditionalTrigger = /\b(se|caso)\b/.test(normMsg);
  const hasFutureTransitionEventVerb =
    /\b(entrar|sair|parar|receber|levar|sofrer|estiver|ficar|baixar|passar|ultrapassar|cair|subir|descer|mudar|trocar|houver|tiver|for|vier|aparecer|acontecer|abandonar|desistir|recolher|comecar|chover|aumentar|diminuir|perder|ganhar|aproximar|afastar)\b/.test(
      normMsg
    );
  const hasContinuousWatchPhrase =
    /\b(fica\s+a\s+(?:vigiar|monitorizar|acompanhar)|monitoriza(?:\s+automaticamente)?|vigia(?:\s+automaticamente)?|cria\s+(?:um\s+)?alerta(?:\s+automatico)?|ativa\s+(?:um\s+)?alerta(?:\s+automatico)?)\b/.test(
      normMsg
    );

  const hasFutureWatchStructure =
    (hasFutureNotifyVerb &&
      (hasExplicitFutureTemporalTrigger ||
        (hasConditionalTrigger && hasFutureTransitionEventVerb))) ||
    hasContinuousWatchPhrase;
  if (!hasFutureWatchStructure) {
    return false;
  }

  // Requer indício explícito de evento/entidade de Fórmula 1 (para nunca bloquear lembretes/alarmes/timers gerais)
  const hasExplicitF1EventCue =
    /\b(box(?:es)?|pit[\s-]*(?:stop|lane)?|penaliza(?:cao|coes)|penalidade(?:s)?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|safety\s+car|vsc|bandeira\s+(?:amarela|vermelha)|drs|ers|pneus?|volta|corrida|pista|gap|intervalo|distancia|menos\s+de\s+(?:um|uma|1|\d+(?:[.,]\d+)?)\s+segundos?|piloto(?:\s+da\s+frente|\s+de\s+tras|\s+atras(?:\s+de\s+(?:mim|nos))?)?|carro\s+(?:da\s+frente|de\s+tras)|adversario|lider|segundo\s+classificado|p\d{1,2})\b/.test(
      normMsg
    );
  if (hasExplicitF1EventCue) {
    return true;
  }

  // Ou referência a um piloto conhecido na sessão ativa acompanhado de verbo de evento em pista
  if (hasFutureTransitionEventVerb) {
    const padded = ` ${normalizeDriverLookupToken(normMsg)} `;
    for (const key of Object.keys(state.carParticipantsByIndex)) {
      const part = state.carParticipantsByIndex[Number(key)];
      if (!part || !isParticipantNameUsable(part.name, part)) continue;
      const normFull = normalizeDriverLookupToken(part.name);
      const tokens = normFull.split(' ').filter((t) => t.length >= 3);
      if (
        (normFull.length >= 3 && padded.includes(` ${normFull} `)) ||
        tokens.some((tok) => padded.includes(` ${tok} `))
      ) {
        return true;
      }
    }
  }

  return false;
}

export function matchF1RadioLocalQuery(
  userMessage: string,
  sanitizeFn: (text: string) => string = (t) => t,
  nowMs = Date.now(),
  options?: { userKey?: string }
): F1RadioLocalInterceptResult | null {
  evaluateF1TerminalSessionFallback(nowMs);
  evaluateF1PendingCollisionInspection(nowMs);

  const hasAnyPacketEver =
    f1TelemetryState.lastPacketAtMs > 0 ||
    f1TelemetryState.hasSessionPacket ||
    f1TelemetryState.hasLapPacket ||
    f1TelemetryState.hasEventPacket ||
    f1TelemetryState.hasFinalClassificationPacket ||
    f1TelemetryState.hasCarTelemetryPacket ||
    f1TelemetryState.hasCarStatusPacket ||
    f1TelemetryState.hasCarDamagePacket ||
    f1TelemetryState.lastCompletedRaceSummary !== null;

  // Se o F1 25 nunca enviou pacotes ou o modo engenheiro está desativado, nunca intercepta comandos gerais do utilizador;
  // exceção estrita W56: pedido inequívoco de monitorização de adversário F1 quando modo engenheiro está ativo responde honestamente sem criar watcher!
  if (!hasAnyPacketEver || !f1TelemetryState.raceEngineerMode) {
    if (
      f1TelemetryState.raceEngineerMode &&
      !isExplicitPersonalReminderTimerAlarmOrTaskRequest(userMessage) &&
      (isOpponentWatchCapabilitiesRequest(userMessage) ||
        isOpponentWatchListRequest(userMessage) ||
        isOpponentWatchCancelRequest(userMessage).isCancel ||
        isOpponentWatchCreationIntent(userMessage))
    ) {
      const inactiveWatchRes = tryHandleF1OpponentWatchCommand({
        userMessage,
        userKey: (options?.userKey || 'default').trim() || 'default',
        state: f1TelemetryState,
        nowMs,
        hasActiveSession: false,
        hasFreshParticipants: false,
        hasFreshLap: false,
      });
      if (inactiveWatchRes.handled) {
        return {
          reply: sanitizeFn(inactiveWatchRes.reply),
          functionCalls: [],
          searchSources: [],
        };
      }
    }
    return null;
  }

  const normMsg = String(userMessage || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const cleanTrimmed = normMsg
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Perguntas específicas de pós-corrida / resultado final
  const isAskingPostRaceResult =
    /\b(como\s+correu\s+a\s+corrida|em\s+que\s+lugar\s+ficamos|em\s+que\s+posicao\s+ficamos|qual\s+foi\s+o\s+resultado|resultado\s+final|resultado\s+da\s+corrida|classificacao\s+final|resumo\s+final)\b/.test(
      normMsg
    );
  const isAskingPostRaceLapsDone =
    /\b(quantas\s+voltas\s+(?:fiz|fizemos|completei|completamos))\b/.test(
      normMsg
    );
  const isAskingPostRacePoints =
    /\b(quantos\s+pontos\s+(?:ganhei|ganhamos|fiz|fizemos|marcamos|marquei|tivemos)|pontos\s+na\s+corrida|pontuamos)\b/.test(
      normMsg
    );
  const isAskingPostRaceBestLap =
    /\b(qual\s+foi\s+(?:a\s+)?(?:minha\s+|nossa\s+)?melhor\s+volta|melhor\s+volta\s+da\s+corrida|tempo\s+da\s+melhor\s+volta|volta\s+mais\s+rapida)\b/.test(
      normMsg
    );
  const isAskingPostRacePitStops =
    /\b(quantas\s+paragens\s+(?:fiz|fizemos|na\s+box)|quantos\s+pit\s*stops\s+(?:fiz|fizemos)|paragens\s+na\s+box\s+fiz)\b/.test(
      normMsg
    );
  const isExplicitPostRaceQuery =
    isAskingPostRaceResult ||
    isAskingPostRaceLapsDone ||
    isAskingPostRacePoints ||
    isAskingPostRaceBestLap ||
    isAskingPostRacePitStops;

  // Se já passaram mais de 30s sem nenhum pacote UDP (e não é uma consulta explícita recente ao resumo pós-corrida),
  // considera o jogo fechado para não colidir com perguntas gerais (ex: meteorologia da cidade)
  const postRaceSummaryRef =
    f1TelemetryState.finalClassification ||
    f1TelemetryState.lastCompletedRaceSummary;
  const hasRecentPostRaceSummary =
    postRaceSummaryRef !== null &&
    nowMs - postRaceSummaryRef.recordedAtMs < 300000;

  if (
    f1TelemetryState.lastPacketAtMs > 0 &&
    nowMs - f1TelemetryState.lastPacketAtMs >= 30000 &&
    !(isExplicitPostRaceQuery && hasRecentPostRaceSummary)
  ) {
    if (
      !isExplicitPersonalReminderTimerAlarmOrTaskRequest(userMessage) &&
      (isOpponentWatchCapabilitiesRequest(userMessage) ||
        isOpponentWatchListRequest(userMessage) ||
        isOpponentWatchCancelRequest(userMessage).isCancel ||
        isOpponentWatchCreationIntent(userMessage))
    ) {
      const staleWatchRes = tryHandleF1OpponentWatchCommand({
        userMessage,
        userKey: (options?.userKey || 'default').trim() || 'default',
        state: f1TelemetryState,
        nowMs,
        hasActiveSession: false,
        hasFreshParticipants: false,
        hasFreshLap: false,
      });
      if (staleWatchRes.handled) {
        return {
          reply: sanitizeFn(staleWatchRes.reply),
          functionCalls: [],
          searchSources: [],
        };
      }
    }
    return null;
  }

  const userKey = (options?.userKey || 'default').trim() || 'default';

  // Prioridade de fontes (E04): se o utilizador pedir explicitamente análise visual da tela/ecrã,
  // nunca intercetar localmente — preservar analisarTelaWindows().
  const isExplicitVisualScreenQuery =
    /\b(?:analis[ae]r?|olha(?:r)?|v[eê](?:r)?|observ[ae]r?|descrev[ae]r?|l[eê](?:r)?)\s+(?:a\s+)?(?:minha\s+|sua\s+|essa\s+|esta\s+|o\s+|meu\s+)?(?:tela|ecra|monitor)\b/.test(
      normMsg
    ) ||
    /\bo\s+que\s+(?:esta|tem|aparece|ta)\s+(?:a\s+aparecer\s+|a\s+dar\s+)?(?:na|no)\s+(?:minha\s+|meu\s+)?(?:tela|ecra|monitor)\b/.test(
      normMsg
    );
  if (isExplicitVisualScreenQuery) {
    return null;
  }

  // INT-01 HOTFIX 02 (H2-P1-03): Nunca sequestrar lembretes, temporizadores, alarmes ou tarefas pessoais
  // mesmo durante uma sessão ativa de F1 (ex.: "Avisa-me daqui a 10 minutos para trocar pneus do carro").
  if (isExplicitPersonalReminderTimerAlarmOrTaskRequest(userMessage)) {
    clearF1ConversationContextForUser(userKey, 'personal_reminder_or_timer');
    return null;
  }

  // INT-03: Motor determinístico de monitorização de adversários (criação, listagem e cancelamento F1)
  // Executado antes de `isExplicitNegationOrCancel` para suportar "Cancela o aviso sobre o Leclerc" /
  // "Cancela todas as monitorizações da corrida" sem sequestrar negações genéricas nem tarefas pessoais.
  const queuedWatchAlertsBefore = f1TelemetryState.pendingVoiceAlerts
    .filter((item) => Boolean(item.opponentWatchWatchId))
    .map((item) => ({
      alertId: item.alertId || item.opponentWatchNotificationId,
      watchId: item.opponentWatchWatchId!,
    }));
  const opponentWatchRes = tryHandleF1OpponentWatchCommand({
    userMessage,
    userKey,
    state: f1TelemetryState,
    nowMs,
    hasActiveSession:
      !isF1SessionInTerminalState(f1TelemetryState) &&
      f1TelemetryState.sessionLifecycleState !== 'INACTIVE',
    hasFreshParticipants: isF1PacketCategoryFresh(
      'participants',
      nowMs,
      30000,
      f1TelemetryState
    ),
    hasFreshLap: isF1PacketCategoryFresh(
      'lap',
      nowMs,
      F1_CATEGORY_DEFAULT_MAX_AGE_MS,
      f1TelemetryState
    ),
  });
  if (opponentWatchRes.handled) {
    if (
      opponentWatchRes.cancelledWatchIds &&
      opponentWatchRes.cancelledWatchIds.length > 0
    ) {
      const cancelledSet = new Set(opponentWatchRes.cancelledWatchIds);
      for (const prev of queuedWatchAlertsBefore) {
        if (cancelledSet.has(prev.watchId) && prev.alertId) {
          transitionRadioAlertServerState(
            prev.alertId,
            'CANCELLED',
            nowMs,
            'watch_cancelled'
          );
        }
      }
      f1TelemetryState.pendingVoiceAlerts =
        f1TelemetryState.pendingVoiceAlerts.filter((item) => {
          const isCancelledItem = Boolean(
            item.opponentWatchWatchId &&
              cancelledSet.has(item.opponentWatchWatchId)
          );
          if (isCancelledItem) {
            transitionRadioAlertServerState(
              item.alertId || item.opponentWatchNotificationId,
              'CANCELLED',
              nowMs,
              'watch_cancelled'
            );
          }
          return !isCancelledItem;
        });
    }
    return {
      reply: sanitizeFn(opponentWatchRes.reply),
      functionCalls: [],
      searchSources: [],
    };
  }

  // INT-01 HOTFIX 02 (H2-P2-05): Negação ou cancelamento explícito limpa o contexto F1 e nunca vaza
  // penalizações/dados de adversários nem sequestra cancelamentos genéricos fora de F1.
  const isExplicitNegationOrCancel =
    /\b(?:nao\s+(?:me\s+)?(?:avises?|digas?|fales?|quero\s+saber|preciso\s+saber|interessa|verifiques?|consultes?)|esquece(?:\s+isso|\s+la|\s+o\s+|\s+a\s+)?|deixa\s+(?:para\s+)?la|cancela(?:\s+isso)?|nada\s+disso)\b/.test(
      normMsg
    );
  if (isExplicitNegationOrCancel) {
    clearF1ConversationContextForUser(userKey, 'user_negation_or_cancel');
    if (isF1RelatedTurnForContextRetention(userMessage)) {
      return {
        reply: sanitizeFn('Entendido, deixo isso de lado. Foco na pista.'),
        functionCalls: [],
        searchSources: [],
      };
    }
    return null;
  }

  // INT-01 HOTFIX 02 (H2-P1-03): Alertas automáticos de Race Control (Safety Car, VSC, bandeira verde/vermelha
  // e relançamento) já existem nativamente — responder de forma transparente sem contradizer a capacidade real.
  if (isSupportedF1RaceControlAlertRequest(userMessage)) {
    const rcIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      nowMs
    );
    const rcStatusNote =
      rcIntel.detailedState === 'FULL_SAFETY_CAR'
        ? 'Neste momento estamos sob Safety Car.'
        : rcIntel.detailedState === 'VIRTUAL_SAFETY_CAR'
        ? 'Neste momento estamos sob Safety Car Virtual.'
        : rcIntel.detailedState === 'VSC_ENDING'
        ? 'O Safety Car Virtual já está em fase de encerramento, mas a bandeira verde ainda não foi confirmada.'
        : rcIntel.detailedState === 'SC_RETURNING'
        ? 'O Safety Car já está a regressar às boxes.'
        : rcIntel.detailedState === 'RED_FLAG'
        ? 'Neste momento a corrida está sob bandeira vermelha.'
        : rcIntel.detailedState === 'RESTART_PENDING'
        ? 'A direção de corrida ainda não confirmou a bandeira verde do relançamento.'
        : 'Neste momento não há Safety Car nem bandeira vermelha ativos.';
    const autoAlertNote = f1TelemetryState.alertsEnabled
      ? 'Os alertas automáticos de rádio para Safety Car, VSC e relançamento da corrida já estão ativos — aviso-te automaticamente assim que a direção de corrida confirmar a alteração oficial.'
      : 'Os alertas automáticos de rádio para Safety Car e relançamento existem, mas estão atualmente desativados; podes reativá-los ou perguntar-me o estado da pista quando quiseres.';
    return {
      reply: sanitizeFn(`${rcStatusNote} ${autoAlertNote}`),
      functionCalls: [],
      searchSources: [],
    };
  }

  // INT-05: Consultas determinísticas diretas sobre estado de Race Control, bandeiras por setor e paragem sob SC/VSC
  const isAskingRaceControlStatus =
    /\b((?:qual\s+(?:e\s+)?o\s+)?estado\s+(?:das?\s+bandeiras?|da\s+direcao\s+de\s+corrida|do\s+race\s+control)|ha\s+(?:alguma\s+)?bandeira(?:\s+(?:amarela|azul|vermelha|verde))?|temos\s+bandeira\s+(?:amarela|azul|vermelha|verde)|em\s+que\s+setor\s+(?:ha|esta)\s+(?:a\s+)?bandeira\s+amarela|o\s+(?:safety\s+car|vsc)\s+(?:ja\s+)?(?:esta\s+a\s+(?:recolher|terminar|sair)|saiu|acabou)|ha\s+(?:safety\s+car|vsc)|estamos\s+(?:em|sob)\s+(?:bandeira\s+(?:verde|amarela|vermelha)|safety\s+car|vsc))\b/.test(
      normMsg
    );
  if (isAskingRaceControlStatus) {
    const rcIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      nowMs
    );
    return {
      reply: sanitizeFn(buildRaceControlStatusQueryReplyPt(rcIntel)),
      functionCalls: [],
      searchSources: [],
    };
  }

  // STARK RACE CONTROL HF01: Perguntas explícitas de paragem sob SC/VSC são unificadas
  // no mesmo caminho canónico de `isAskingPitStrategy` (após verificação terminal, Flashback e integridade mecânica).
  const isAskingNeutralizationPit =
    /\b(?:vale\s+a\s+pena|compensa|devo|devemos|conviene|convem|posso|podemos)\s+(?:aproveitar\s+(?:o\s+)?(?:safety\s+car(?:\s+virtual)?|vsc)(?:\s+para\s+(?:parar|entrar\s+n[ao]s?\s+box(?:es)?|ir\s+(?:a|as|ao|aos|para\s+a|para\s+as|para\s+o|para\s+os)\s+box(?:es)?))?|(?:parar|entrar\s+n[ao]s?\s+box(?:es)?|ir\s+(?:a|as|ao|aos|para\s+a|para\s+as|para\s+o|para\s+os)\s+box(?:es)?)\s+(?:durante\s+(?:o\s+)?|sob\s+(?:o\s+)?|com\s+(?:o\s+)?|n[oa]\s+)(?:safety\s+car(?:\s+virtual)?|vsc))\b|\b(?:parar|box(?:es)?)\s+(?:durante\s+(?:o\s+)?|sob\s+(?:o\s+)?|com\s+(?:o\s+)?|n[oa]\s+)(?:safety\s+car(?:\s+virtual)?|vsc)\b/.test(
      normMsg
    );

  // INT-01 HOTFIX 01 (HF-10) + HOTFIX 02 (H2-P1-03): Bloqueio determinístico honesto de pedidos
  // de monitorização futura F1 não suportados (sem criar watchers, sem polling e sem falsas promessas).
  if (isUnsupportedF1FutureWatchRequest(userMessage)) {
    return {
      reply: sanitizeFn(F1_UNSUPPORTED_FUTURE_WATCH_REPLY_PT),
      functionCalls: [],
      searchSources: [],
    };
  }

  const urgency = evaluateF1EngineerUrgency(f1TelemetryState, nowMs);
  f1TelemetryState.urgencyLevel = urgency;

  // INT-01 HOTFIX 02 (H2-P2-05): Suporte a perguntas elípticas de seguimento sem verbo
  // (ex.: "E o piloto atrás de mim?", "E o piloto à minha frente?")
  const isEllipticalBehindDriver =
    /^(?:e\s+)?(?:o\s+)?(?:piloto|carro|adversario)\s+(?:atras\s+de\s+(?:mim|nos)|de\s+tras)$/.test(
      cleanTrimmed
    );
  const isEllipticalAheadDriver =
    /^(?:e\s+)?(?:o\s+)?(?:piloto|carro|adversario)\s+(?:a\s+(?:minha|nossa)\s+frente|da\s+frente)$/.test(
      cleanTrimmed
    );
  const preEllipticalCtx =
    isEllipticalBehindDriver || isEllipticalAheadDriver
      ? getValidF1ConversationContext(userKey, nowMs)
      : null;
  const isEllipticalPenaltyFollowUp =
    (isEllipticalBehindDriver || isEllipticalAheadDriver) &&
    preEllipticalCtx?.topic === 'penalties';

  const isAskingGapAhead =
    /\b(diferenca\s+para\s+o\s+(?:carro\s+)?da\s+frente|gap\s+(?:para\s+o\s+)?(?:da\s+)?frente|distancia\s+para\s+o\s+(?:carro\s+)?da\s+frente|quanto\s+falta\s+para\s+o\s+da\s+frente|carro\s+da\s+frente|estou\s+a\s+(?:ganhar|tirar|fechar)\s+tempo|fechar\s+o\s+gap|e\s+a\s+frente)\b/.test(
      normMsg
    ) || /^(?:o\s+)?gap(?:\s+da\s+frente|\s+frente)?$/.test(cleanTrimmed);
  const isAskingGapBehind =
    /\b(diferenca\s+para\s+o\s+(?:carro\s+)?de\s+tras|gap\s+(?:para\s+o\s+)?(?:de\s+)?tras|gap\s+atras|distancia\s+para\s+o\s+(?:carro\s+)?de\s+tras|carro\s+de\s+tras|como\s+esta\s+o\s+de\s+tras|ataca\s+atras|perseguidor)\b/.test(
      normMsg
    ) || /^(?:e\s+)?atras$/.test(cleanTrimmed);
  const isAskingBothGaps =
    /\b(quais\s+sao\s+os\s+gaps|diferenca\s+frente\s+e\s+tras|gaps\s+da\s+corrida|intervalos\s+na\s+pista|distancias\s+na\s+pista)\b/.test(
      normMsg
    ) || /^gaps$/.test(cleanTrimmed);
  const parsedStandingsTarget = parseF1RequestedStandingsTarget(normMsg);
  const isAskingOpponentOrStandings =
    ((isEllipticalBehindDriver || isEllipticalAheadDriver) &&
      !isEllipticalPenaltyFollowUp) ||
    parsedStandingsTarget !== null ||
    /\b(quem\s+(?:e|esta|vai)\s+(?:o\s+|em\s+|no\s+)?(?:lider|primeiro|1|p1|segundo|2|p2|terceiro|3|p3|quarto|4|p4|quinto|5|p5|ultimo|p\s*\d+|a\s+(?:minha\s+|nossa\s+)?frente|atras(?:\s+de\s+(?:mim|nos))?|o\s+nosso\s+adversario(?:\s+direto)?)|quem\s+vem\s+atras(?:\s+de\s+(?:mim|nos))?|adversario\s+direto|distancia\s+do\s+segundo(?:\s+lugar|\s+classificado)?\s+para\s+o\s+lider|diferenca\s+do\s+segundo(?:\s+lugar|\s+classificado)?\s+para\s+o\s+lider|gap\s+do\s+segundo(?:\s+lugar|\s+classificado)?\s+para\s+o\s+lider|quanto\s+tempo\s+temos\s+para\s+o\s+(?:segundo|p2|de\s+tras|lider)|vantagem\s+(?:para|sobre)\s+o\s+(?:segundo|p2|de\s+tras)|quanto\s+falta\s+para\s+(?:apanhar\s+)?o\s+lider|distancia\s+para\s+o\s+(?:lider|segundo|p2)|diferenca\s+para\s+o\s+(?:lider|segundo|p2)|gap\s+para\s+o\s+(?:lider|segundo|p2)|qual\s+(?:e\s+)?a\s+posicao\s+d[eo]\s+|em\s+que\s+(?:posicao|lugar)\s+esta\s+o\s+|onde\s+esta\s+o\s+|a\s+que\s+distancia\s+esta\s+o\s+|(?:diferenca|distancia|gap)\s+entre\s+)\b/.test(
      normMsg
    );
  // RV08 (MICRO-HOTFIX 02): Isolamento rigoroso da telemetria de adversários reutilizando resolveF1DriverCandidatesConservatively.
  // Distingue explicitamente: jogador, adversário identificado, adversário relativo, identidade desconhecida, ambígua e comparativa,
  // preservando multi-intenção legítima do jogador (ex.: "Tenho danos e o Leclerc tem alguma penalização?").
  const hasPlayerFirstPersonCue =
    /\b(tenho|temos|tive|tivemos|estou|estamos|consigo|conseguimos|posso|podemos|preciso|precisamos|meu\s+carro|nosso\s+carro|minha\s+bateria|nossa\s+bateria|meu\s+ers|nosso\s+ers|meu\s+combustivel|nosso\s+combustivel|meus\s+pneus|nossos\s+pneus)\b/.test(
      normMsg
    );
  const hasPlayerOwnershipCue =
    /\b(tenho|temos|tive|tivemos|estou|estamos|meu|minha|meus|minhas|nosso|nossa|nossos|nossas)\b/.test(
      normMsg
    );
  const isComparativeCarTelemetryCue =
    /\b(compara(?:r)?|comparad[oa]|em\s+comparacao|comparacao|versus|\bvs\b|face\s+a[o]?\b|contra\s+(?:o|a)\b|com\s+(?:o|a|os|as)\s+d[eo]\b|(?:mais|menos)\s+(?:bateria|ers|combustivel|gasolina|danos?|desgaste|pneus?)\s+(?:do\s+)?que\b|(?:quem|qual)\s+(?:tem|esta\s+com)\s+(?:mais|menos|melhor|pior)\s+(?:bateria|ers|combustivel|gasolina|danos?|pneus?|desgaste)|(?:eu|nos)\s+ou\s+(?:o|a)\b|(?:o|a)\s+[a-z]{3,20}\s+ou\s+(?:eu|nos)\b)\b/.test(
      normMsg
    );
  const asksUnavailableOpponentMetric = {
    ers: /\b(bateria|ers|energia)\b/.test(normMsg),
    fuel: /\b(combustivel|gasolina|deposito)\b/.test(normMsg),
    tyres: /\b(pneu|pneus|borracha|desgaste\s+(?:dos\s+)?pneus|temperatura\s+(?:dos\s+)?pneus)\b/.test(
      normMsg
    ),
    damage: /\b(dano|danos|furo|furado|asa\s+(?:dianteira|traseira|da\s+frente)|fundo(?:\s+plano)?|difusor|flancos?|sidepods?|motor|unidade\s+de\s+potencia|caixa\s+de\s+velocidades|travoes|travao|avaria(?:\s+no\s+(?:drs|ers))?|estado\s+do\s+(?:carro|drs|ers)|integridade\s+do\s+carro)\b/.test(
      normMsg
    ),
  };
  const asksAnyUnavailableOpponentMetric =
    asksUnavailableOpponentMetric.ers ||
    asksUnavailableOpponentMetric.fuel ||
    asksUnavailableOpponentMetric.tyres ||
    asksUnavailableOpponentMetric.damage;

  type OpponentCarTelemetryResolution = {
    kind:
      | 'player'
      | 'identified_opponent'
      | 'relative_opponent'
      | 'ambiguous_opponent'
      | 'unknown_opponent'
      | 'comparative';
    opponentLabelPt: string | null;
    ambiguousNamesPt: string[];
    unknownCandidatePt: string | null;
    relativeKind: 'ahead' | 'behind' | 'leader' | 'pos' | 'generic' | null;
    relativePos: number | null;
    isPureOpponentCarQuery: boolean;
  };

  // RE-21 (F1.6-B HF02): Consultas explícitas de autorização ofensiva/defensiva do jogador
  // (ex.: "Posso atacar o carro da frente?", "Tenho autorização para atacar?", "Posso ultrapassá-lo?",
  // "Posso usar o ERS para atacar?", "Posso defender a posição?", "Sim, mas posso atacá-lo?")
  // têm precedência sobre referências relativas a adversários ("carro da frente"/"carro de trás")
  // para nunca serem sequestradas por consultas de distância/gap ou telemetria indisponível de adversário.
  const isExplicitPlayerCombatAuthCue =
    !isComparativeCarTelemetryCue &&
    /\b((?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para)\s+(?:continuar\s+a\s+)?(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|forcar|puxar(?:\s+pelo\s+carro)?|acelerar|defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?)|(?:tenho|temos)\s+(?:autorizacao|permissao|luz\s+verde|condicoes)\s+para\s+(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?)|(?:estou|estamos)\s+autorizad[oa]s?\s+a\s+(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?)|(?:o\s+carro\s+(?:aguenta|da)\s+para\s+(?:atacar|ultrapassar))|vamos\s+(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?)|(?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para|vale\s+a\s+pena)\s+(?:usar|utilizar|ativar|aplicar|gastar|queimar|descarregar)\s+(?:o\s+|a\s+)?(?:modo\s+)?(?:bateria(?:\s+ers)?|ers|ultrapassagem|overtake|hotlap)(?:\s+para\s+(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|defender|ganhar\s+(?:tempo|posicao|posicoes)))?|(?:ainda\s+)?(?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para)\s+(?:abrir|usar|utilizar|ativar)\s+(?:o\s+)?drs)\b/.test(
      normMsg
    );

  const opponentCarTelemetryQuery: OpponentCarTelemetryResolution = (() => {
    if (isExplicitPlayerCombatAuthCue) {
      return {
        kind: 'player',
        opponentLabelPt: null,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind: null,
        relativePos: null,
        isPureOpponentCarQuery: false,
      };
    }
    const participantCandidates: Array<{
      id: number;
      name: string;
      abbreviation?: string;
      isPlayer: boolean;
      ref: F1ParticipantRecord;
    }> = [];
    for (const key of Object.keys(f1TelemetryState.carParticipantsByIndex)) {
      const idx = Number(key);
      const part = f1TelemetryState.carParticipantsByIndex[idx];
      if (
        !part ||
        !part.name ||
        (f1TelemetryState.sessionUID &&
          part.sessionUID &&
          part.sessionUID !== f1TelemetryState.sessionUID)
      ) {
        continue;
      }
      participantCandidates.push({
        id: idx,
        name: part.name,
        abbreviation: part.abbreviation,
        isPlayer: idx === f1TelemetryState.playerCarIndex,
        ref: part,
      });
    }

    const formatPartNamePt = (rawName: string): string => {
      const clean = String(rawName || '').replace(/\s+/g, ' ').trim();
      if (!clean) return clean;
      return clean
        .split(' ')
        .map((w) =>
          w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w
        )
        .join(' ');
    };

    const resolvedDrivers = resolveF1DriverCandidatesConservatively(
      normMsg,
      participantCandidates
    );

    const hasRelativeAheadCue =
      /\b(?:(?:o\s+)?carro\s+d[eo]\s+frente|(?:o\s+)?(?:adversario|piloto|carro)\s+(?:imediatamente\s+)?(?:a\s+(?:minha\s+|nossa\s+)?frente|da\s+frente)|d[eo]\s+(?:carro|piloto|adversario)\s+(?:da\s+frente|a\s+(?:minha\s+|nossa\s+)?frente))\b/.test(
        normMsg
      );
    const hasRelativeBehindCue =
      /\b(?:(?:o\s+)?carro\s+d[eo]\s+tras|(?:o\s+)?(?:adversario|piloto|carro)\s+(?:imediatamente\s+)?(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?)|d[eo]\s+(?:carro|piloto|adversario)\s+(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?))\b/.test(
        normMsg
      );
    // INT-09 RE-13: Abranger construções naturais sobre o líder da corrida / primeiro classificado sem depender da palavra "carro"
    const hasLeaderCue =
      /\b(?:carro\s+do\s+(?:lider(?:\s+da\s+corrida)?|primeiro\s+classificado)|(?:bateria(?:\s+ers)?|ers|combustivel|gasolina|deposito|pneus?|desgaste(?:\s+dos?\s+pneus?)?|danos?|furo|motor|asa|caixa|travoes|drs)\s+do\s+(?:lider(?:\s+da\s+corrida)?|primeiro\s+classificado)|(?:o\s+)?(?:lider(?:\s+da\s+corrida)?|primeiro\s+classificado)\s+(?:tem|leva|esta\s+com|sofreu|teve)\s+(?:algum\s+|alguma\s+|muito\s+|pouco\s+|quanto\s+|quanta\s+)?(?:dano|danos|furo|combustivel|gasolina|bateria|ers|pneus?|desgaste)|(?:quanto|quanta|como|qual(?:\s+e)?|que)\s+(?:e\s+que\s+)?(?:esta|estao|tem|leva|vai)\s+(?:a\s+bateria|o\s+ers|o\s+combustivel|a\s+gasolina|o\s+deposito|os\s+pneus|o\s+carro)\s+do\s+(?:lider(?:\s+da\s+corrida)?|primeiro\s+classificado)|(?:quanto|quanta|que)\s+(?:de\s+)?(?:combustivel|gasolina|bateria(?:\s+ers)?|ers|energia|danos?|desgaste(?:\s+de\s+pneus?)?)\s+(?:e\s+que\s+)?(?:ainda\s+)?(?:tem|leva|resta\s+ao|sofreu|esta\s+com)\s+(?:o\s+)?(?:lider(?:\s+da\s+corrida)?|primeiro\s+classificado))\b/.test(
        normMsg
      );
    const explicitPosOppMatch = normMsg.match(
      /\b(?:carro\s+d[eo]\s+|(?:bateria|ers|combustivel|gasolina|pneus?|danos?|furo|motor|asa|caixa|travoes|drs)\s+d[eo]\s+|(?:o\s+)?piloto\s+em\s+|(?:o\s+)?adversario\s+em\s+)p(\d{1,2})\b/
    );
    const hasGenericOpponentCue =
      /\b(?:carro\s+d[eo]\s+(?:adversario|piloto|segundo|terceiro)|(?:bateria|ers|combustivel|gasolina|pneus?|danos?|furo|motor|asa|caixa|travoes|drs)\s+d[eo]\s+(?:adversario|piloto|segundo|terceiro)|(?:o\s+)?adversario\s+(?:direto\s+)?(?:tem|esta\s+com))\b/.test(
        normMsg
      );
    const hasRelativeOpponentCue =
      hasRelativeAheadCue ||
      hasRelativeBehindCue ||
      hasLeaderCue ||
      Boolean(explicitPosOppMatch) ||
      hasGenericOpponentCue;

    // Deteta menção a piloto ausente/desconhecido em consultas de telemetria do carro
    let unknownCandidatePt: string | null = null;
    if (
      resolvedDrivers.matches.length === 0 &&
      resolvedDrivers.ambiguousMatches.length === 0 &&
      !resolvedDrivers.matchedPlayer &&
      !hasRelativeOpponentCue &&
      asksAnyUnavailableOpponentMetric
    ) {
      const unknownStopWords = new Set([
        'meu',
        'minha',
        'meus',
        'minhas',
        'nosso',
        'nossa',
        'nossos',
        'nossas',
        'carro',
        'frente',
        'tras',
        'corrida',
        'pista',
        'equipa',
        'box',
        'boxes',
        'f1',
        'motor',
        'pneu',
        'pneus',
        'bateria',
        'ers',
        'drs',
        'combustivel',
        'gasolina',
        'asa',
        'dano',
        'danos',
        'furo',
        'tempo',
        'deposito',
        'piloto',
        'adversario',
        'lider',
        'segundo',
        'terceiro',
        'quarto',
        'quinto',
        'eu',
        'tu',
        'nos',
        'ele',
        'ela',
        'isso',
        'isto',
        'algum',
        'alguma',
        'alguns',
        'algumas',
        'quanto',
        'quanta',
        'como',
        'esta',
        'estao',
        'tem',
        'temos',
        'tenho',
        'mais',
        'menos',
        'muito',
        'pouco',
        'dianteira',
        'traseira',
        'velocidades',
        'potencia',
        'toque',
        'colisao',
        'impacto',
        'jogo',
        'sistema',
        'estado',
        'nivel',
        'carga',
        'modo',
        'ultrapassagem',
        'overtake',
        'hotlap',
        'medio',
        'limite',
        'limites',
        'para',
        'com',
        'sem',
        'agora',
      ]);
      const unknownPatterns = [
        /\b(?:carro|bateria(?:\s+ers)?|ers|combustivel|gasolina|pneus?|danos?|furo|asa(?:\s+(?:dianteira|traseira))?|motor|caixa(?:\s+de\s+velocidades)?|travoes|drs)\s+d[oa]\s+([a-z]{3,20})(?:\s+([a-z]{3,20}))?/,
        /\b(?:quanto\s+(?:combustivel|gasolina|ers|bateria)|que\s+danos?)\s+tem\s+(?:o|a)\s+([a-z]{3,20})(?:\s+([a-z]{3,20}))?/,
        /\b(?:o|a)\s+([a-z]{3,20})(?:\s+([a-z]{3,20}))?\s+(?:tem|esta\s+com|sofreu|teve)\s+(?:algum\s+|alguma\s+|muito\s+|pouco\s+)?(?:dano|danos|furo|combustivel|gasolina|bateria|ers|desgaste|avaria)/,
      ];
      for (const rx of unknownPatterns) {
        const m = normMsg.match(rx);
        if (!m) continue;
        const w1 = m[1];
        const w2 = m[2];
        if (w1 && !unknownStopWords.has(w1) && !/^p\d{1,2}$/.test(w1)) {
          const combined =
            w2 &&
            !unknownStopWords.has(w2) &&
            !/^(?:tem|esta|estao|teve|sofreu|com|sem|nas|nos|na|no|em|para|agora|ou|e|que)$/.test(
              w2
            )
              ? `${w1} ${w2}`
              : w1;
          unknownCandidatePt = formatPartNamePt(combined);
          break;
        }
      }
    }

    const hasAmbiguous =
      resolvedDrivers.ambiguousMatches.length > 1 ||
      (resolvedDrivers.matches.length > 1 && asksAnyUnavailableOpponentMetric);
    const hasIdentified =
      !hasAmbiguous && resolvedDrivers.matches.length === 1;
    const hasAnyOpponentRef =
      hasAmbiguous ||
      hasIdentified ||
      hasRelativeOpponentCue ||
      Boolean(unknownCandidatePt);

    if (!hasAnyOpponentRef) {
      return {
        kind: 'player',
        opponentLabelPt: null,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind: null,
        relativePos: null,
        isPureOpponentCarQuery: false,
      };
    }

    const ambList =
      resolvedDrivers.ambiguousMatches.length > 1
        ? resolvedDrivers.ambiguousMatches
        : resolvedDrivers.matches;
    const ambiguousNamesPt = hasAmbiguous
      ? ambList.map((p) => formatPartNamePt(p.name))
      : [];
    const opponentLabelPt = hasIdentified
      ? formatPartNamePt(resolvedDrivers.matches[0].name)
      : hasRelativeAheadCue
      ? 'o carro à frente'
      : hasRelativeBehindCue
      ? 'o carro atrás de nós'
      : hasLeaderCue
      ? 'o líder'
      : explicitPosOppMatch
      ? `o carro em P${Number(explicitPosOppMatch[1])}`
      : hasGenericOpponentCue
      ? 'esse adversário'
      : unknownCandidatePt;
    const relativeKind: OpponentCarTelemetryResolution['relativeKind'] =
      hasRelativeAheadCue
        ? 'ahead'
        : hasRelativeBehindCue
        ? 'behind'
        : hasLeaderCue
        ? 'leader'
        : explicitPosOppMatch
        ? 'pos'
        : hasGenericOpponentCue
        ? 'generic'
        : null;
    const relativePos = explicitPosOppMatch
      ? Number(explicitPosOppMatch[1])
      : null;

    // Consulta comparativa explícita entre o nosso carro e um adversário numa métrica indisponível
    if (
      asksAnyUnavailableOpponentMetric &&
      (isComparativeCarTelemetryCue ||
        (hasPlayerOwnershipCue &&
          /\b(?:do|da)\s+[a-z]{3,20}\b/.test(normMsg) &&
          !/\b(penaliza(?:cao|coes)|penalidade(?:s)?|aviso|avisos|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|posicao|distancia|gap|diferenca)\b/.test(
            normMsg
          )))
    ) {
      return {
        kind: 'comparative',
        opponentLabelPt,
        ambiguousNamesPt,
        unknownCandidatePt,
        relativeKind,
        relativePos,
        isPureOpponentCarQuery: true,
      };
    }

    // Preserva multi-intenção legítima do jogador (ex.: "Tenho danos e o Leclerc tem alguma penalização?")
    const mentionsAvailableOpponentMetricOnly =
      hasPlayerFirstPersonCue &&
      /\b(penaliza(?:cao|coes)|penalidade(?:s)?|aviso|avisos|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|posicao|distancia|gap|diferenca|boxes|pit)\b/.test(
        normMsg
      ) &&
      !isComparativeCarTelemetryCue;
    if (mentionsAvailableOpponentMetricOnly) {
      return {
        kind: 'player',
        opponentLabelPt: null,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind: null,
        relativePos: null,
        isPureOpponentCarQuery: false,
      };
    }

    // Se há posse direta do jogador (sem comparativo) e a frase não vincula a métrica ao adversário, preserva jogador
    const politeWrapperOnly =
      !hasPlayerOwnershipCue &&
      /\b(?:posso|podemos|consigo|conseguimos)\s+(?:saber|ver|confirmar|perguntar)\b/.test(
        normMsg
      );
    if (hasPlayerFirstPersonCue && !politeWrapperOnly && !hasRelativeOpponentCue) {
      return {
        kind: 'player',
        opponentLabelPt: null,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind: null,
        relativePos: null,
        isPureOpponentCarQuery: false,
      };
    }

    if (hasAmbiguous) {
      return {
        kind: 'ambiguous_opponent',
        opponentLabelPt: null,
        ambiguousNamesPt,
        unknownCandidatePt: null,
        relativeKind,
        relativePos,
        isPureOpponentCarQuery: true,
      };
    }
    if (hasIdentified) {
      return {
        kind: 'identified_opponent',
        opponentLabelPt,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind: null,
        relativePos: null,
        isPureOpponentCarQuery: true,
      };
    }
    if (hasRelativeOpponentCue) {
      return {
        kind: 'relative_opponent',
        opponentLabelPt,
        ambiguousNamesPt: [],
        unknownCandidatePt: null,
        relativeKind,
        relativePos,
        isPureOpponentCarQuery: true,
      };
    }
    return {
      kind: 'unknown_opponent',
      opponentLabelPt: unknownCandidatePt,
      ambiguousNamesPt: [],
      unknownCandidatePt,
      relativeKind: null,
      relativePos: null,
      isPureOpponentCarQuery: true,
    };
  })();

  const isQueryAboutOpponentCar = opponentCarTelemetryQuery.isPureOpponentCarQuery;

  // P2-01: Consultas naturais PT-PT de reparabilidade nas boxes, furo estrutural, estado DRS/ERS e segurança do carro
  const isAskingRepairability =
    !isQueryAboutOpponentCar &&
    /\b((?:da\s+para|posso|podemos|consegue(?:m|s)?|conseguimos|e\s+possivel)\s+(?:reparar|arranjar|trocar|substituir|corrigir)\s+(?:a\s+|o\s+|os\s+|as\s+)?(?:asa\s+(?:traseira|dianteira|da\s+frente)|fundo(?:\s+plano)?|difusor|flancos?(?:\s+laterais?)?|sidepods?|motor|caixa(?:\s+de\s+velocidades)?|travoes|travao|drs|ers|isto|est[ae]s?\s+danos?|o\s+dano|os\s+danos)|(?:a\s+|o\s+|os\s+)?(?:asa\s+(?:traseira|dianteira|da\s+frente)|fundo(?:\s+plano)?|difusor|flancos?(?:\s+laterais?)?|sidepods?|motor|caixa(?:\s+de\s+velocidades)?|travoes|travao|drs|ers)\s+(?:da|dao)\s+para\s+(?:reparar|arranjar|trocar|substituir|corrigir)(?:\s+n[ao]s?\s+box(?:es)?)?|(?:a\s+equipa\s+)?consegue\s+(?:reparar|arranjar|trocar|substituir|corrigir)\s+(?:isto|est[ae]s?\s+danos?|o\s+dano|os\s+danos|a\s+asa(?:\s+traseira|\s+dianteira|\s+da\s+frente)?|o\s+fundo(?:\s+plano)?|o\s+difusor|a\s+caixa|o\s+motor|os\s+travoes|o\s+drs|o\s+ers)|(?:isto|esse\s+dano|a\s+asa\s+traseira|o\s+fundo(?:\s+plano)?|o\s+difusor|a\s+caixa|o\s+motor)\s+(?:e|tem)\s+(?:reparavel|reparacao)(?:\s+n[ao]s?\s+box(?:es)?)?)\b/.test(
      normMsg
    );
  const isAskingTyrePuncture =
    !isQueryAboutOpponentCar &&
    /\b((?:tenho|temos|ha|sofri|tivemos|tive|estou\s+com)\s+(?:algum\s+|um\s+)?(?:furo|pneu\s+furado)|(?:algum\s+)?pneu\s+(?:esta\s+)?furado|furei\s+(?:um\s+|o\s+)?pneu|estou\s+furado)\b/.test(
      normMsg
    );
  const isAskingDrsComponentStatus =
    !isQueryAboutOpponentCar &&
    /\b((?:o\s+)?drs\s+esta\s+(?:a\s+funcionar|bom|ok|operacional|avariado|estragado|disponivel|ativo)|como\s+(?:e\s+que\s+)?esta\s+o\s+drs|estado\s+do\s+drs|tenho\s+avaria\s+no\s+drs)\b/.test(
      normMsg
    );
  const isAskingErsComponentStatus =
    !isQueryAboutOpponentCar &&
    /\b((?:o\s+)?ers\s+esta\s+(?:bom|ok|a\s+funcionar|operacional|avariado|estragado)|estado\s+do\s+ers|tenho\s+avaria\s+no\s+ers)\b/.test(
      normMsg
    );
  const isAskingCarSafetyStatus =
    !isQueryAboutOpponentCar &&
    /\b((?:o\s+)?carro\s+esta\s+seguro|e\s+seguro\s+(?:continuar\s+com\s+o\s+carro|continuar\s+em\s+pista|forcar\s+o\s+carro))\b/.test(
      normMsg
    );

  // HF02 + HF02-REV01 (D7): Verificação pós-box da asa dianteira e danos residuais após paragem (tratamento uniforme foi/ficou/está)
  const isAskingFrontWingPostPitCheck =
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    /\b((?:a\s+)?asa(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?)?\s+(?:ja\s+)?(?:foi|ficou|esta)\s+(?:reparada|trocada|substituida|arranjada|mudada|limpa)|(?:repararam|trocaram|substituiram|arranjaram|mudaram)\s+(?:a\s+)?(?:minha\s+|nossa\s+)?asa(?:\s+(?:dianteira|da\s+frente)(?:\s+(?:esquerda|direita))?)?|(?:a\s+equipa\s+|os\s+mecanicos\s+)?(?:ja\s+)?(?:reparou|repararam|trocou|trocaram|substituiu|substituiram|mudou|mudaram)\s+(?:a\s+)?asa(?:\s+(?:dianteira|da\s+frente))?)\b/.test(
      normMsg
    );
  const isAskingPostPitDamageCheck =
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    /\b((?:como\s+(?:e\s+que\s+)?(?:esta|ficou)\s+o\s+carro|(?:ainda\s+)?(?:tenho|temos|ha|ficou|ficaram|restam?)\s+(?:algum\s+|alguns\s+)?danos?)\s+(?:depois|apos)\s+(?:d[ao]s?\s+box(?:es)?|da\s+paragem|do\s+pit(?:\s*stop)?|de\s+parar))\b/.test(
      normMsg
    );

  const isAskingPitStrategy =
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    !isAskingFrontWingPostPitCheck &&
    !isAskingPostPitDamageCheck &&
    (isAskingNeutralizationPit ||
      /\b(devo\s+parar(?:\s+na\s+box|\s+no\s+box|\s+nas\s+boxes)?|devo\s+ir\s+(?:a|as|ao|aos|para\s+a|para\s+as|para\s+o|para\s+os)\s+box(?:es)?|vou\s+(?:a|as|ao|aos)\s+box(?:es)?|vale\s+a\s+pena\s+(?:parar|entrar\s+n[ao]s?\s+box(?:es)?|ir\s+(?:a|as|ao|aos)\s+box(?:es)?)|devo\s+entrar\s+n[ao]s?\s+box(?:es)?|(?:preciso|precisamos|tenho|temos)\s+de\s+(?:parar|entrar)\s+n[ao]s?\s+box(?:es)?|compensa\s+parar|janela\s+de\s+box|quando\s+paramos|hora\s+de\s+box|entro\s+n[ao]s?\s+box(?:es)?|estrategia\s+de\s+box|parar\s+n[ao]s?\s+box(?:es)?|paragem\s+n[ao]s?\s+box(?:es)?|box\s+agora|trocar\s+pneus|paramos\s+agora)\b/.test(
        normMsg
      ) ||
      /^(?:na\s+)?box$/.test(cleanTrimmed));
  const isAskingTrackOrWeather =
    /\b(como\s+esta\s+a\s+pista|como\s+esta\s+o\s+tempo|vai\s+chover|temos\s+chuva|vem\s+chuva|ha\s+chuva|temperatura\s+da\s+pista|condicoes\s+da\s+pista|meteorologia|clima\s+na\s+pista|estado\s+da\s+pista)\b/.test(
      normMsg
    ) || /^(?:chuva|meteorologia|pista)$/.test(cleanTrimmed);
  // RV09 (MICRO-HOTFIX 02) + RE-21 (F1.6-B HF02): Cobertura semântica coerente de pedidos ofensivos de ERS (incluindo enclíticos PT-PT)
  const isAskingErsRecommendation =
    !isQueryAboutOpponentCar &&
    /\b(que\s+modo\s+de\s+(?:bateria|ers|energia)|qual\s+modo\s+de\s+(?:bateria|ers|energia)|(?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para|vale\s+a\s+pena)\s+(?:usar|utilizar|ativar|aplicar|gastar|queimar|descarregar)\s+(?:o\s+|a\s+)?(?:modo\s+)?(?:ultrapassagem|overtake|hotlap)|(?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para|vale\s+a\s+pena)\s+(?:gastar|queimar|usar|utilizar|ativar|aplicar|descarregar)\s+(?:o\s+|a\s+)?(?:bateria(?:\s+ers)?|ers)\s+(?:para\s+(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|defender|ganhar\s+(?:tempo|posicao|posicoes))|agora|ja|na\s+reta|nas\s+retas)|(?:uso|utilizo|ativo|gasto|queimo|aplico|descarrego)\s+(?:o\s+|a\s+)?(?:modo\s+)?(?:ultrapassagem|overtake|hotlap)|(?:uso|utilizo|ativo|gasto|queimo|aplico|descarrego)\s+(?:o\s+|a\s+)?(?:bateria(?:\s+ers)?|ers)\s+(?:para\s+(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|defender|ganhar\s+(?:tempo|posicao|posicoes))|agora|ja|na\s+reta)|como\s+gerir\s+a\s+bateria|modo\s+de\s+ers|recomendacao\s+de\s+ers)\b/.test(
      normMsg
    );
  const isAskingTyres =
    !isQueryAboutOpponentCar &&
    (/\b(estado\s+dos\s+pneus|como\s+(?:e\s+que\s+)?estao\s+os\s+pneus|como\s+(?:e\s+que\s+)?estamos\s+de\s+pneus|desgaste\s+dos\s+pneus|temperatura\s+dos\s+pneus|vida\s+dos\s+pneus|meus\s+pneus|relatorio\s+de\s+pneus|os\s+pneus)\b/.test(
      normMsg
    ) ||
      /^pneus?$/.test(cleanTrimmed));
  const isAskingFuelExplicit =
    !isQueryAboutOpponentCar &&
    ((/\b(combustivel|gasolina|deposito|reabastec(?:er|imento)|abastecer\s+n[ao]s?\s+box(?:es)?)\b/.test(
      normMsg
    ) &&
      /\b(como\s+(?:e\s+que\s+)?(?:esta|estamos)|quanto|temos|chega|suficiente|da\s+ate|voltas?|nivel|margem|poupar|gerir|reabastec|abastec|estado|deposito)\b/.test(
        normMsg
      )) ||
      /^combustivel$/.test(cleanTrimmed));
  // INT-09 RE-12: Reconhecimento fonético estritamente contextual de "RS" como "ERS" apenas em sessão F1 ativa
  // com pistas explícitas de energia/bateria/modo/carga (nunca substituição global fora do domínio F1).
  const hasContextualRsAsErsCue =
    /\brs\b/.test(normMsg) &&
    /\b(bateria|energia|carga|modo|disponivel|nivel|como\s+(?:e\s+que\s+)?esta\s+o\s+rs|estamos\s+de\s+rs|estado\s+do\s+rs|quanto\s+(?:temos\s+de\s+|de\s+)?rs|quanto\s+rs\s+(?:temos|tenho|ha|resta|disponivel)|qual\s+(?:e\s+)?(?:a\s+carga|o\s+nivel|o\s+estado|o\s+modo)\s+do\s+rs)\b/.test(
      normMsg
    );
  const isAskingFuelOrErs =
    !isQueryAboutOpponentCar &&
    (isAskingFuelExplicit ||
      hasContextualRsAsErsCue ||
      /\b(quanto\s+combustivel|como\s+(?:e\s+que\s+)?esta\s+o\s+(?:combustivel|ers)|como\s+(?:e\s+que\s+)?estamos\s+de\s+combustivel|combustivel\s+e\s+bateria|como\s+(?:e\s+que\s+)?esta\s+a\s+bateria|como\s+(?:e\s+que\s+)?estamos\s+de\s+(?:bateria|ers)|carga\s+da\s+bateria|bateria\s+ers|quanto\s+temos\s+de\s+(?:combustivel|bateria|ers)|quant[oa]\s+(?:de\s+)?(?:bateria(?:\s+ers)?|ers|energia)\s+(?:temos|tenho|ha|resta|disponivel)|qual\s+(?:e\s+)?a\s+(?:(?:nossa|minha)\s+)?carga\s+(?:da\s+bateria|de\s+(?:bateria|ers|energia)|do\s+ers)|voltas?\s+de\s+combustivel|nivel\s+de\s+(?:combustivel|bateria|ers))\b/.test(
        normMsg
      ) ||
      /^(?:combustivel|bateria|ers|energia)$/.test(cleanTrimmed));
  const isAskingEngineSpecific =
    !isQueryAboutOpponentCar &&
    (/\b(como\s+(?:e\s+que\s+)?esta\s+o\s+motor|estado\s+do\s+motor|degradacao\s+do\s+motor|dano\s+no\s+motor|unidade\s+de\s+potencia|motor\s+aguenta)\b/.test(
      normMsg
    ) ||
      /^motor$/.test(cleanTrimmed));
  const isAskingSeriousDamage =
    !isQueryAboutOpponentCar &&
    /\b(tenho\s+danos?\s+graves?|temos\s+danos?\s+graves?|ha\s+danos?\s+graves?|os\s+danos\s+sao\s+graves|o\s+dano\s+e\s+grave)\b/.test(
      normMsg
    );
  const isAskingFrontWingSpecific =
    !isQueryAboutOpponentCar &&
    /\b(como\s+(?:e\s+que\s+)?esta\s+a\s+asa\s+(?:dianteira|da\s+frente)|estado\s+da\s+asa\s+(?:dianteira|da\s+frente)|dano\s+na\s+asa\s+(?:dianteira|da\s+frente)|asa\s+(?:dianteira|da\s+frente)\s+esta\s+(?:muito\s+)?(?:boa|danificada|partida|ok|estragada))\b/.test(
      normMsg
    );
  const isAskingMechanicalCanAttack =
    !isQueryAboutOpponentCar &&
    /\b((?:posso|podemos)\s+(?:continuar\s+a\s+)?(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|forcar|puxar(?:\s+pelo\s+carro)?|acelerar)|(?:devo|devemos)\s+(?:continuar\s+a\s+)?(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?|forcar|puxar(?:\s+pelo\s+carro)?)|da\s+para\s+(?:continuar\s+a\s+)?(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|forcar|puxar(?:\s+pelo\s+carro)?|acelerar)|(?:consigo|conseguimos)\s+(?:continuar\s+a\s+)?(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|acelerar|puxar(?:\s+pelo\s+carro)?|forcar(?:\s+o\s+ritmo|\s+o\s+carro)?)(?:\s+com\s+est[ae]s?\s+danos?)?|o\s+carro\s+(?:aguenta|da)\s+para\s+(?:atacar|ultrapassar)|(?:tenho|temos)\s+(?:condicoes|autorizacao|permissao|luz\s+verde)\s+para\s+(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?)|(?:estou|estamos)\s+autorizad[oa]s?\s+a\s+(?:tentar\s+)?(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?|passar|passa[\s-]+l[oa]s?)|vamos\s+(?:atacar|ataca[\s-]+l[oa]s?|ultrapassar|ultrapassa[\s-]+l[oa]s?))\b/.test(
      normMsg
    );
  const isAskingMechanicalCanDefend =
    !isQueryAboutOpponentCar &&
    /\b((?:posso|podemos)\s+(?:continuar\s+a\s+)?defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?|(?:devo|devemos)\s+(?:continuar\s+a\s+)?defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao|\s+agressivamente)?|da\s+para\s+defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?|(?:tenho|temos)\s+(?:condicoes|autorizacao|permissao)\s+para\s+defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?|(?:estou|estamos)\s+autorizad[oa]s?\s+a\s+defender(?:[\s-]+me|[\s-]+nos)?(?:\s+a\s+posicao)?)\b/.test(
      normMsg
    );
  const isAskingCanUseDrs =
    !isQueryAboutOpponentCar &&
    /\b((?:ainda\s+)?(?:posso|podemos|devo|devemos|consigo|conseguimos|da\s+para)\s+(?:abrir|usar|utilizar|ativar)\s+(?:o\s+)?drs|atacar\s+com\s+(?:o\s+)?drs|tenho\s+drs)\b/.test(
      normMsg
    );
  const isAskingCarLastUntilEnd =
    !isQueryAboutOpponentCar &&
    !(/\bpneus?\b/.test(normMsg) && !/\b(carro|motor|caixa|asa|fundo|danos?)\b/.test(normMsg)) &&
    /\b((?:o\s+)?carro\s+(?:aguenta|chega|da)\s+(?:ate\s+(?:ao\s+fim|a\s+meta)|(?:mais\s+)?(?:\d+|uma|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\s+voltas?)|aguenta\s+ate\s+(?:ao\s+fim|a\s+meta)|(?:consigo|conseguimos|posso|podemos|da\s+para)\s+(?:ir|chegar|aguentar|continuar)\s+ate\s+(?:ao\s+fim|a\s+meta)(?:\s+com\s+est[ae]s?\s+danos?)?|da\s+para\s+continuar\s+assim|chega\s+ate\s+(?:ao\s+fim|a\s+meta)\s+com\s+est[ae]s?\s+danos?)\b/.test(
      normMsg
    );
  // INT-01 HOTFIX 02 (H2-P2-04) + HF03 (P3-01): Inclui "tenho danos?", "como estão os nossos/meus danos?", "que danos temos?", "quais são os danos do nosso carro?"
  const isAskingCarDamageReport =
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    (isAskingEngineSpecific ||
      isAskingSeriousDamage ||
      isAskingFrontWingSpecific ||
      isAskingFrontWingPostPitCheck ||
      isAskingPostPitDamageCheck ||
      /\b(relatorio\s+do\s+carro|estado\s+do\s+carro|algum\s+dano|temos\s+danos?|tivemos\s+danos?|tenho\s+danos?|tive\s+danos?|ha\s+danos?|como\s+(?:e\s+que\s+)?estao?\s+os\s+(?:(?:nossos|meus)\s+)?danos|que\s+danos?\s+(?:temos|tenho|ha|existem)|quais\s+(?:sao\s+)?os\s+(?:(?:nossos|meus)\s+)?danos(?:\s+d[eo]\s+(?:nosso\s+|meu\s+)?carro)?|estado\s+dos\s+danos|danos?\s+d[eo]\s+carro|danos?\s+no\s+carro|danos?\s+na\s+asa|danos?\s+n[ao]\s+(?:toque|colisao|impacto)|como\s+esta\s+o\s+carro|como\s+ficou\s+o\s+carro|integridade\s+do\s+carro|como\s+estao?\s+(?:a\s+asa|as\s+asas|o\s+fundo|o\s+difusor|os\s+flancos|os\s+sidepods|a\s+caixa\s+de\s+velocidades|o\s+motor|os\s+travoes|as\s+bolhas)|dano\s+n[ao]s?\s+(?:asa|asas|fundo|difusor|flancos|sidepods|caixa|motor|travoes)|bolhas\s+nos\s+pneus)\b/.test(
        normMsg
      ) ||
      /^(?:danos?|asas?|fundo|difusor|flancos|sidepods|caixa|motor|travoes|bolhas)$/.test(
        cleanTrimmed
      ));
  // INT-02: Consultas determinísticas de classificação virtual e estratégia de corrida
  const isAskingVirtualPosition =
    /\b(posicao\s+virtual|classificacao\s+virtual|em\s+que\s+(?:posicao|lugar)\s+(?:virtual\s+)?(?:estou|estamos|fico|ficamos|ficava|ficavamos)|se\s+a\s+corrida\s+(?:terminar|acabar|terminasse|acabasse)\s+agora.*(?:posicao|lugar)|em\s+que\s+(?:posicao|lugar)\s+(?:fico|ficamos)\s+se\s+(?:a\s+corrida\s+)?(?:terminar|acabar))\b/.test(
      normMsg
    ) &&
    /\b(virtual|virtualmente|terminar\s+agora|acabar\s+agora|terminasse\s+agora|acabasse\s+agora|com\s+as\s+penaliza(?:coes|cao))\b/.test(
      normMsg
    );
  const isAskingVirtualLeader =
    /\b(quem\s+(?:e|esta|vai|fica|ganha)\s+(?:o\s+)?lider\s+virtual|quem\s+(?:esta|vai|fica|ganha)\s+virtualmente\s+(?:na\s+lideranca|em\s+primeiro|em\s+p1|a\s+frente|na\s+frente)|lider\s+virtual)\b/.test(
      normMsg
    );
  const isAskingBiggestThreat =
    /\b(quem\s+(?:e|esta)\s+(?:a\s+)?(?:minha|nossa)\s+(?:maior|principal)\s+ameaca|quem\s+(?:me|nos)\s+ameaca(?:\s+virtualmente)?|(?:maior|principal)\s+ameaca(?:\s+virtual|\s+na\s+corrida|\s+para\s+a\s+vitoria)?)\b/.test(
      normMsg
    );
  const isAskingRequiredMargin =
    /\b(quanto\s+(?:tempo\s+)?(?:preciso|precisamos|falta)\s+(?:de\s+)?(?:ganhar|abrir|recuperar|tirar|manter)\s+para\s+(?:vencer|ganhar|proteger|segurar|manter)|qual\s+(?:e\s+)?a\s+vantagem\s+que\s+(?:preciso|precisamos)\s+(?:de\s+)?(?:manter|abrir|ter)|que\s+vantagem\s+(?:preciso|precisamos)\s+(?:de\s+)?(?:manter|abrir))\b/.test(
      normMsg
    );
  const isAskingPodiumChance =
    /\b((?:ainda\s+)?(?:consigo|conseguimos|podemos|posso|da\s+para)\s+(?:terminar|acabar|ficar|ir|chegar|fazer)\s+(?:no\s+|ao\s+)?podio|(?:estou|estamos)\s+virtualmente\s+no\s+podio|hipoteses?\s+de\s+podio|possibilidade\s+de\s+podio)\b/.test(
      normMsg
    );
  const isAskingHeadToHeadVirtual =
    /\b((?:estou|estamos|fico|ficamos)\s+virtualmente\s+(?:a\s+frente|atras)\s+d[eo]\s+|virtualmente\s+(?:a\s+frente|atras)\s+d[eo]\s+|(?:estou|estamos|fico|ficamos)\s+(?:a\s+frente|atras)\s+d[eo]\s+[a-z0-9\s]{2,24}\s+com\s+(?:as\s+)?penaliza(?:cao|coes))\b/.test(
      normMsg
    );
  const isAskingVirtualStrategy =
    isAskingVirtualPosition ||
    isAskingVirtualLeader ||
    isAskingBiggestThreat ||
    isAskingRequiredMargin ||
    isAskingPodiumChance ||
    isAskingHeadToHeadVirtual;

  const isAskingPenalties =
    !isAskingHeadToHeadVirtual &&
    !isAskingVirtualPosition &&
    (isEllipticalPenaltyFollowUp ||
      /\b(temos\s+(?:algum\s+|alguns\s+|alguma\s+|algumas\s+)?(?:penaliza(?:cao|coes)|penalidade(?:s)?|avisos?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go)|(?:algum|alguns)\s+(?:aviso|avisos|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go)|alguma(?:s)?\s+(?:penaliza(?:cao|coes)|penalidade(?:s)?|sanc(?:ao|oes))|tenho\s+(?:algum\s+|alguns\s+|alguma\s+|algumas\s+)?(?:penaliza(?:cao|coes)|penalidade(?:s)?|avisos?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go)|quantas\s+penaliza(?:coes|cao)|estado\s+das\s+penaliza(?:coes|cao)|quantos\s+avisos|avisos\s+de\s+(?:limites|pista)|(?:tem|tenho|temos|leva|levou|levei|recebeu|recebi|recebemos|sofreu|sofri|sofremos)\s+(?:algum\s+|alguns\s+|alguma\s+|algumas\s+|um\s+|uma\s+)?(?:penaliza(?:cao|coes)|penalidade(?:s)?|sanc(?:ao|oes)|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go|avisos?)|quantos\s+segundos\s+de\s+(?:penaliza(?:cao|coes)|penalidade(?:s)?)|(?:penaliza(?:cao|coes)|penalidade(?:s)?)\s+(?:do|da|de|por\s+cumprir|acumulada(?:s)?))\b/.test(
        normMsg
      ) ||
      (isAskingCarDamageReport &&
        /\b(?:e\s+)?(?:algum\s+|alguns\s+|alguma\s+|algumas\s+)?(?:penaliza(?:cao|coes)|penalidade(?:s)?|avisos?)\b/.test(
          normMsg
        )) ||
      /^(?:penaliza(?:cao|coes)|avisos?)$/.test(cleanTrimmed));
  const isAskingWinChanceOrStrategy =
    isAskingVirtualStrategy ||
    /\b(achas\s+que\s+(?:vamos|podemos|conseguimos)\s+(?:ganhar|vencer)|vamos\s+ganhar\s+a\s+corrida|(?:ainda\s+)?(?:posso|consigo|podemos|conseguimos)\s+(?:ganhar|vencer)(?:\s+a\s+corrida)?|hipoteses?\s+de\s+(?:ganhar|vitoria|vencer)|possibilidade\s+de\s+(?:ganhar|vitoria|vencer)|da\s+para\s+(?:ganhar|vencer)(?:\s+a\s+corrida)?|analise\s+estrategica)\b/.test(
      normMsg
    );
  const isAskingLapsRemaining =
    /\b(quantas\s+voltas\s+faltam|faltam\s+quantas\s+voltas|em\s+que\s+volta\s+(?:estamos|estou|vamos)|qual\s+(?:e\s+)?a\s+volta(?:\s+atual)?|volta\s+atual|voltas\s+para\s+o\s+fim|voltas\s+restantes|quantas\s+voltas\s+para\s+acabar)\b/.test(
      normMsg
    ) || /^voltas?$/.test(cleanTrimmed);
  const isAskingRaceSituation =
    !isAskingVirtualStrategy &&
    (/\b(como\s+esta\s+a\s+corrida|situacao\s+da\s+corrida|resumo\s+da\s+corrida|minha\s+posicao|em\s+que\s+posicao|que\s+posicao\s+(?:eu\s+)?(?:estou|to|vou)|qual\s+(?:e\s+)?(?:a\s+)?minha\s+posicao|em\s+que\s+lugar\s+(?:eu\s+)?(?:estou|to|vou)|qual\s+(?:e\s+)?(?:o\s+)?meu\s+lugar|posicao\s+na\s+corrida)\b/.test(
      normMsg
    ) ||
      /^(?:posicao|corrida)$/.test(cleanTrimmed));

  const stintQueryKind = !isQueryAboutOpponentCar
    ? classifyStintAdvisorQueryPt(normMsg)
    : null;

  const hasExplicitNewTopic =
    isAskingGapAhead ||
    isAskingGapBehind ||
    isAskingBothGaps ||
    isAskingOpponentOrStandings ||
    isAskingPitStrategy ||
    isAskingTrackOrWeather ||
    isAskingErsRecommendation ||
    isAskingTyres ||
    isAskingFuelOrErs ||
    isAskingRepairability ||
    isAskingTyrePuncture ||
    isAskingDrsComponentStatus ||
    isAskingErsComponentStatus ||
    isAskingCarSafetyStatus ||
    isAskingCarDamageReport ||
    isAskingMechanicalCanAttack ||
    isAskingMechanicalCanDefend ||
    isAskingCanUseDrs ||
    isAskingCarLastUntilEnd ||
    isAskingPenalties ||
    isAskingWinChanceOrStrategy ||
    isAskingLapsRemaining ||
    isAskingRaceSituation ||
    stintQueryKind !== null;

  const isFollowUpSufficiency =
    !hasExplicitNewTopic &&
    /\b(isso\s+chega|chega\s+ate\s+ao\s+fim|da\s+ate\s+ao\s+fim|isso\s+da|vai\s+chegar|sera\s+suficiente|e\s+suficiente|chega\s+para\s+(?:acabar|terminar)|chega\s+para\s+o\s+fim)\b/.test(
      cleanTrimmed
    );
  const isFollowUpConsequences =
    !hasExplicitNewTopic &&
    /\b(quais\s+(?:sao\s+)?as\s+consequencias|e\s+(?:quais\s+(?:sao\s+)?)?as\s+consequencias|que\s+consequencias|o\s+que\s+(?:acontece|pode\s+acontecer)|qual\s+o\s+risco|quais\s+os\s+riscos)\b/.test(
      cleanTrimmed
    );
  const isFollowUpDistance =
    !hasExplicitNewTopic &&
    /\b(e\s+a\s+que\s+distancia|a\s+que\s+distancia(?:\s+(?:esta|vem|fica))?|a\s+quanto\s+tempo(?:\s+(?:esta|vem))?|quanto\s+tempo\s+(?:esta|temos|falta)\s+(?:para\s+ele|dele)|qual\s+(?:e\s+)?(?:o\s+gap|a\s+diferenca|a\s+distancia)\s+para\s+ele)\b/.test(
      cleanTrimmed
    );

  const isTerminalState = isF1SessionInTerminalState(f1TelemetryState);

  // ==========================================================================
  // 0. RESPOSTAS PÓS-CORRIDA E PROTEÇÃO DE FIM DE SESSÃO (FASE F1.3-A.2)
  // ==========================================================================
  if (isExplicitPostRaceQuery || isTerminalState) {
    const summary =
      f1TelemetryState.finalClassification ||
      f1TelemetryState.lastCompletedRaceSummary ||
      (isTerminalState ? buildProvisionalF1RaceSummary(nowMs) : null);

    if (isAskingPostRacePoints && summary) {
      if (summary.isOfficial) {
        const finishPosPhrase =
          summary.position > 0 ? ` em P${summary.position}` : '';
        const ptsReply =
          summary.points > 0
            ? `Terminámos${finishPosPhrase} e somámos ${summary.points} ${summary.points === 1 ? 'ponto' : 'pontos'} na classificação oficial.`
            : `Terminámos ${summary.resultStatus >= 4 ? `com ${summary.resultStatusLabelPt}` : summary.position > 0 ? `em P${summary.position}` : 'a corrida'}, fora da zona de pontuação, com zero pontos.`;
        return {
          reply: sanitizeFn(ptsReply),
          functionCalls: [],
          searchSources: [],
        };
      }
      const provisionalFinishLabel =
        summary.resultStatus >= 4
          ? summary.resultStatusLabelPt
          : summary.position > 0
          ? `P${summary.position}`
          : summary.resultStatusLabelPt;
      return {
        reply: sanitizeFn(
          `A corrida terminou (${provisionalFinishLabel}). Ainda a aguardar a tabela oficial de classificação para confirmar os pontos.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingPostRaceBestLap && summary) {
      if (summary.bestLapTimeMs > 0 && summary.bestLapTimeFormatted) {
        return {
          reply: sanitizeFn(
            `A tua melhor volta na corrida foi ${summary.bestLapTimeFormatted}, ao longo de ${summary.numLaps} ${summary.numLaps === 1 ? 'volta concluída' : 'voltas concluídas'}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          'A corrida já terminou, mas ainda não recebi o tempo oficial da melhor volta no pacote de classificação final.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingPostRacePitStops && summary) {
      return {
        reply: sanitizeFn(
          `Fizemos ${summary.numPitStops} ${summary.numPitStops === 1 ? 'paragem' : 'paragens'} na box ao longo de ${summary.numLaps} ${summary.numLaps === 1 ? 'volta' : 'voltas'}.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingPostRaceLapsDone && summary) {
      const finishClause =
        summary.resultStatus === F1PlayerResultStatus.FINISHED &&
        summary.position > 0
          ? `, terminando em P${summary.position}`
          : ` (${summary.resultStatusLabelPt})`;
      return {
        reply: sanitizeFn(
          `Completámos ${summary.numLaps} ${summary.numLaps === 1 ? 'volta' : 'voltas'} na corrida${finishClause}.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingPostRaceResult && summary) {
      return {
        reply: sanitizeFn(buildPostRaceFullSummaryReply(summary)),
        functionCalls: [],
        searchSources: [],
      };
    }

    // Quando a corrida já terminou (PLAYER_FINISHED ou SESSION_ENDED), NUNCA responder a perguntas
    // de corrida ativa como se o carro ainda estivesse em competição!
    if (isTerminalState && summary) {
      const finishRef =
        summary.resultStatus === F1PlayerResultStatus.FINISHED &&
        summary.position > 0
          ? `Fechámos em P${summary.position}`
          : `Estado final: ${summary.resultStatusLabelPt}`;

      if (isAskingLapsRemaining) {
        return {
          reply: sanitizeFn(
            `A corrida já terminou, não faltam voltas. Completámos ${summary.numLaps} ${summary.numLaps === 1 ? 'volta' : 'voltas'}. ${finishRef}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (isAskingPitStrategy) {
        return {
          reply: sanitizeFn(
            `A corrida já terminou, a janela de box está encerrada. Fizemos ${summary.numPitStops} ${summary.numPitStops === 1 ? 'paragem' : 'paragens'} na box. ${finishRef}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (isAskingTyres) {
        const stintsTxt =
          summary.numTyreStints > 0
            ? ` Utilizámos ${summary.numTyreStints} ${summary.numTyreStints === 1 ? 'stint de pneus' : 'stints de pneus'} ao longo de ${summary.numLaps} voltas.`
            : '';
        return {
          reply: sanitizeFn(
            `A corrida já terminou, o carro já não está em regime de corrida.${stintsTxt} ${finishRef}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (isAskingFuelOrErs || isAskingErsRecommendation) {
        return {
          reply: sanitizeFn(
            `A corrida já terminou, já não precisamos de gerir combustível nem bateria ERS. ${finishRef}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (
        isAskingGapAhead ||
        isAskingGapBehind ||
        isAskingBothGaps ||
        isAskingOpponentOrStandings
      ) {
        return {
          reply: sanitizeFn(
            `A corrida já terminou, os intervalos em pista estão encerrados. ${finishRef}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (
        isAskingRaceSituation ||
        isAskingCarDamageReport ||
        isAskingRepairability ||
        isAskingTyrePuncture ||
        isAskingDrsComponentStatus ||
        isAskingErsComponentStatus ||
        isAskingCarSafetyStatus ||
        isAskingMechanicalCanAttack ||
        isAskingMechanicalCanDefend ||
        isAskingCanUseDrs ||
        isAskingCarLastUntilEnd ||
        isAskingPenalties ||
        isAskingWinChanceOrStrategy ||
        stintQueryKind !== null
      ) {
        return {
          reply: sanitizeFn(buildPostRaceFullSummaryReply(summary)),
          functionCalls: [],
          searchSources: [],
        };
      }
    }
  }

  const hasFreshLap = isF1PacketCategoryFresh('lap', nowMs);
  const hasFreshSession = isF1PacketCategoryFresh('session', nowMs);
  const hasFreshTelemetry = isF1PacketCategoryFresh('carTelemetry', nowMs);
  const hasFreshErsBattery = isF1CarStatusFieldFresh('ersBatteryPct', nowMs);
  const hasFreshDamage = isF1PacketCategoryFresh('carDamage', nowMs);
  const drsState = resolveF1DrsContextState(nowMs);
  const mechUrgency = evaluateF1MechanicalUrgency(f1TelemetryState, nowMs);
  const raceControlState = evaluateF1RaceControlState(f1TelemetryState, nowMs);
  const combatAuthorized = isF1CombatStrategyAuthorized(
    f1TelemetryState,
    nowMs
  );
  const effectiveCombatAuth = evaluateF1EffectiveCombatAuthorization(
    f1TelemetryState,
    nowMs
  );
  const mechSafety = effectiveCombatAuth.mechanicalEvaluation;
  const facts = buildF1StrategicFacts(nowMs);
  const rcNeutralSuffix = buildF1RaceControlNeutralSuffixPt(raceControlState);

  // ==========================================================================
  // 0B. RESOLUÇÃO CONTEXTUAL DE PERGUNTAS DE SEGUIMENTO F1 (C01–C10 + INT-02)
  // Consulta sempre a telemetria FRESCA atual — nunca repete valores antigos!
  // ==========================================================================
  const isEllipticalNamedDriverFollowUp =
    !hasExplicitNewTopic &&
    !isFollowUpSufficiency &&
    !isFollowUpConsequences &&
    !isFollowUpDistance &&
    /^e\s+(?:quanto\s+a(?:o)?\s+|sobre\s+(?:o|a)\s+)?(?:o\s+|a\s+)?[a-z0-9\s]{2,28}$/.test(
      cleanTrimmed
    );
  if (isEllipticalNamedDriverFollowUp) {
    const activeEllipCtx = getValidF1ConversationContext(userKey, nowMs);
    if (activeEllipCtx && activeEllipCtx.topic === 'strategy') {
      if (f1TelemetryState.lapDataInvalidatedByFlashback) {
        return {
          reply: sanitizeFn(
            'Estou a aguardar dados de voltas e penalizações atualizados após o Flashback para avaliar a estratégia da corrida.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const ellipMentioned = findF1OpponentsMentionedInQuery(
        normMsg,
        facts.standings.standings
      );
      if (ellipMentioned.length === 1) {
        const opp = ellipMentioned[0];
        const evaluation = evaluateVirtualRaceStrategy(facts);
        const resStrat = buildVirtualStrategyReplyPt({
          facts,
          evaluation,
          queryKind: 'head_to_head',
          targetCarIdx: opp.carIdx,
          rcNeutralSuffix,
        });
        recordF1ConversationContext({
          userKey,
          topic: 'strategy',
          referencedCarIdx: opp.carIdx,
          referencedDriverName: opp.name,
          referencedPosition: opp.carPosition,
          nowMs,
        });
        return {
          reply: sanitizeFn(resStrat.reply),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (ellipMentioned.length > 1) {
        const candidates = ellipMentioned
          .map((o) => (o.name ? `${o.name} (P${o.carPosition})` : `P${o.carPosition}`))
          .join(', ');
        return {
          reply: sanitizeFn(
            `A referência ao piloto é ambígua (${candidates}). Indica o nome completo ou a posição em pista.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }
  }

  if (isFollowUpSufficiency || isFollowUpConsequences || isFollowUpDistance) {
    const activeCtx = getValidF1ConversationContext(userKey, nowMs);
    if (!activeCtx || !activeCtx.topic) {
      return {
        reply: sanitizeFn(
          'A que te referes exatamente: combustível, pneus, motor, bateria ERS ou distância para um adversário?'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isFollowUpSufficiency) {
      if (activeCtx.topic === 'fuel') {
        recordF1ConversationContext({ userKey, topic: 'fuel', nowMs });
        return {
          reply: sanitizeFn(
            buildF1FuelReplyPt(facts.fuel, facts.session, {
              askSufficiency: true,
              combatAuthorized,
            })
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'tyres') {
        if (!hasFreshDamage) {
          return {
            reply: sanitizeFn(
              'Os dados de desgaste e danos dos pneus estão desatualizados. A aguardar telemetria atual.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: 'tyres', nowMs });
        const remTxt =
          facts.session.remainingLaps !== null
            ? ` com ${facts.session.remainingLaps} ${facts.session.remainingLaps === 1 ? 'volta restante' : 'voltas restantes'}`
            : '';
        if (facts.mechanical.maxTyreDamage >= 20) {
          return {
            reply: sanitizeFn(
              `Com ${facts.mechanical.maxTyreDamage}% de dano estrutural no pneu ${facts.mechanical.mostDamagedTyreLabelPt}${remTxt}, não podemos confiar que aguente até ao fim. Avalia a paragem nas boxes.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (facts.mechanical.maxTyreWear >= 65) {
          return {
            reply: sanitizeFn(
              `O desgaste já está em ${facts.mechanical.maxTyreWear}% no ${facts.mechanical.mostWornTyreLabelPt}${remTxt}. É arriscado levar estes pneus até ao fim sem perda forte de aderência.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        return {
          reply: sanitizeFn(
            `Os pneus estão com ${facts.mechanical.maxTyreWear}% de desgaste no ${facts.mechanical.mostWornTyreLabelPt}${remTxt}. Mantendo a gestão atual, o cenário é controlado, mas continuamos a monitorizar a evolução.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'ers') {
        if (!hasFreshErsBattery || facts.ers.batteryPct === null) {
          return {
            reply: sanitizeFn(
              'Os dados da bateria ERS estão desatualizados neste momento.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: 'ers', nowMs });
        const ersHint = !combatAuthorized
          ? ` ${rcNeutralSuffix}`
          : facts.ers.batteryPct >= 40
          ? ' Tens carga utilizável, gere conforme o ataque ou defesa.'
          : ' Carga reduzida; convém recuperar energia em modo Médio.';
        return {
          reply: sanitizeFn(
            `A bateria ERS está em ${facts.ers.batteryPct}% no modo ${facts.ers.deployLabelPt}.${ersHint}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'engine') {
        if (!hasFreshDamage) {
          return {
            reply: sanitizeFn(
              'Os dados do motor estão desatualizados neste momento.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: 'engine', nowMs });
        const remTxt = facts.session.isLastLap
          ? ' Estamos na última volta.'
          : facts.session.remainingLaps !== null
          ? ` Faltam ${facts.session.remainingLaps} voltas.`
          : '';
        return {
          reply: sanitizeFn(
            `O motor apresenta ${facts.mechanical.engineDamage}% de degradação e não é reparável nas boxes.${remTxt} Reduz o regime e gere cuidadosamente a unidade de potência, mas não posso garantir que aguente até à meta.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }

    if (isFollowUpConsequences) {
      if (activeCtx.topic === 'engine') {
        if (!hasFreshDamage) {
          return {
            reply: sanitizeFn(
              'Os dados do motor estão desatualizados. A aguardar telemetria atual.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: 'engine', nowMs });
        const engPct = facts.mechanical.engineDamage;
        const tempTxt = hasFreshTelemetry
          ? ` (temperatura atual em ${f1TelemetryState.engineTempC} graus)`
          : '';
        if (facts.mechanical.engineBlown || facts.mechanical.engineSeized) {
          return {
            reply: sanitizeFn(
              'A falha do motor é terminal e impede continuar em ritmo competitivo. Encosta o carro em segurança.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (engPct >= 25) {
          return {
            reply: sanitizeFn(
              `Com ${engPct}% de degradação no motor${tempTxt}, as consequências são perda progressiva de potência em reta, maior sensibilidade térmica e risco acrescido de falha mecânica. O motor não é reparável nas boxes — reduz o regime e evita rotações desnecessárias, sem garantia de fiabilidade se forçares.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        return {
          reply: sanitizeFn(
            `O motor está atualmente em ${engPct}% de desgaste${tempTxt}, sem degradação crítica registada neste momento. Mantém o ritmo normal e continuamos a monitorizar.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'tyres') {
        if (!hasFreshDamage) {
          return {
            reply: sanitizeFn(
              'Os dados dos pneus estão desatualizados neste momento.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: 'tyres', nowMs });
        return {
          reply: sanitizeFn(
            facts.mechanical.maxTyreDamage >= 20
              ? `O dano estrutural de ${facts.mechanical.maxTyreDamage}% no pneu ${facts.mechanical.mostDamagedTyreLabelPt} reduz a aderência e aumenta o risco de perda súbita de pressão ou furo.`
              : `Com ${facts.mechanical.maxTyreWear}% de desgaste no ${facts.mechanical.mostWornTyreLabelPt}, a consequência principal é perda progressiva de aderência em tração e travagem à medida que o composto degrada.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'fuel') {
        recordF1ConversationContext({ userKey, topic: 'fuel', nowMs });
        return {
          reply: sanitizeFn(
            facts.fuel.marginKind === 'deficit' || facts.fuel.isPhysicallyCritical
              ? 'Se não reduzires o consumo com Lift and Coast, arriscas ficar sem combustível antes da meta, já que não há reabastecimento em corrida.'
              : buildF1FuelReplyPt(facts.fuel, facts.session, {
                  askSufficiency: true,
                  combatAuthorized,
                })
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (activeCtx.topic === 'damage' || activeCtx.topic === 'brakes') {
        if (!hasFreshDamage) {
          return {
            reply: sanitizeFn(
              'Os dados de danos estão desatualizados neste momento.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        recordF1ConversationContext({ userKey, topic: activeCtx.topic, nowMs });
        const repairableTxt =
          facts.mechanical.repairableIssuesPt.length > 0
            ? `Componentes reparáveis nas boxes: ${facts.mechanical.repairableIssuesPt.join(', ')} (perda de apoio aerodinâmico ou aderência).`
            : '';
        const nonRepTxt =
          facts.mechanical.nonRepairableIssuesPt.length > 0
            ? `Componentes não reparáveis nas boxes: ${facts.mechanical.nonRepairableIssuesPt.join(', ')} (exigem gestão em pista).`
            : '';
        return {
          reply: sanitizeFn(
            repairableTxt || nonRepTxt
              ? `${repairableTxt}${repairableTxt && nonRepTxt ? ' ' : ''}${nonRepTxt}`
              : 'Neste momento o carro não regista danos com impacto relevante na condução.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }

    if (isFollowUpDistance) {
      if (
        activeCtx.topic === 'opponent' ||
        activeCtx.topic === 'gap' ||
        activeCtx.topic === 'penalties' ||
        (activeCtx.topic === 'strategy' && activeCtx.referencedCarIdx !== null)
      ) {
        if (f1TelemetryState.lapDataInvalidatedByFlashback) {
          return {
            reply: sanitizeFn(
              'Estou a aguardar dados de voltas atualizados após o Flashback para confirmar a distância do adversário.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (!facts.standings.hasLapPacket) {
          return {
            reply: sanitizeFn(
              'Ainda não recebi o pacote de voltas para confirmar a distância do adversário.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (!facts.standings.hasFreshLap) {
          return {
            reply: sanitizeFn(
              'A telemetria de intervalos dos adversários está desatualizada. A aguardar novos pacotes UDP.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        const liveOpp =
          activeCtx.referencedCarIdx !== null
            ? facts.standings.standings.find(
                (o) => o.carIdx === activeCtx.referencedCarIdx
              ) ?? null
            : activeCtx.referencedPosition !== null
            ? facts.standings.standings.find(
                (o) => o.carPosition === activeCtx.referencedPosition
              ) ?? null
            : null;

        if (!liveOpp) {
          return {
            reply: sanitizeFn(
              'Esse adversário já não surge ativo na telemetria atual da sessão.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        const oppLabel =
          liveOpp.nameAvailable && liveOpp.name
            ? liveOpp.name
            : activeCtx.referencedDriverName || `o P${liveOpp.carPosition}`;
        const posChanged =
          activeCtx.referencedPosition !== null &&
          liveOpp.carPosition !== activeCtx.referencedPosition;
        const posChangePrefix = posChanged
          ? `${oppLabel} mudou de posição: está agora em P${liveOpp.carPosition} (estava em P${activeCtx.referencedPosition}). `
          : '';
        const statusExtra = liveOpp.isRetiredOrInactive
          ? ' Encontra-se fora de corrida.'
          : liveOpp.pitStatus === 1 || liveOpp.pitStatus === 2
          ? ' Encontra-se nas boxes.'
          : '';

        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: liveOpp.carIdx,
          referencedDriverName: liveOpp.name,
          referencedPosition: liveOpp.carPosition,
          nowMs,
        });

        if (liveOpp.isRetiredOrInactive) {
          return {
            reply: sanitizeFn(`${posChangePrefix}${oppLabel} já abandonou a corrida.`),
            functionCalls: [],
            searchSources: [],
          };
        }

        const playerPos = facts.standings.playerPosition;
        const playerGapLeader = facts.standings.gapToLeaderSec;
        let relGapSec: number | null = null;
        if (
          playerPos !== null &&
          liveOpp.carPosition === playerPos + 1 &&
          facts.standings.gapToCarBehindSec !== null
        ) {
          relGapSec = facts.standings.gapToCarBehindSec;
        } else if (
          playerPos !== null &&
          liveOpp.carPosition === playerPos - 1 &&
          facts.standings.gapToCarAheadSec !== null
        ) {
          relGapSec = facts.standings.gapToCarAheadSec;
        } else if (
          playerGapLeader !== null &&
          liveOpp.deltaToRaceLeaderSec !== null &&
          facts.standings.playerLap !== null &&
          liveOpp.currentLapNum === facts.standings.playerLap
        ) {
          relGapSec = Math.abs(liveOpp.deltaToRaceLeaderSec - playerGapLeader);
        }

        const rcTail = !combatAuthorized ? ` ${rcNeutralSuffix}` : '';
        if (relGapSec === null) {
          if (liveOpp.isLappedRelativeToPlayer) {
            return {
              reply: sanitizeFn(
                `${posChangePrefix}${oppLabel} (P${liveOpp.carPosition}) está ${liveOpp.lapsBehindPlayer} ${liveOpp.lapsBehindPlayer === 1 ? 'volta' : 'voltas'} atrás de nós.${statusExtra}${rcTail}`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          return {
            reply: sanitizeFn(
              `${posChangePrefix}O intervalo temporal atual para ${oppLabel} (P${liveOpp.carPosition}) não está disponível na telemetria.${statusExtra}${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        const relation =
          playerPos !== null && liveOpp.carPosition < playerPos
            ? 'à nossa frente'
            : 'atrás de nós';
        return {
          reply: sanitizeFn(
            `${posChangePrefix}${oppLabel} (P${liveOpp.carPosition}) está a ${formatGapPrecisePt(relGapSec)} segundos ${relation}.${statusExtra}${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          'A que adversário ou posição te referes exatamente?'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    return {
      reply: sanitizeFn(
        'A que te referes exatamente: combustível, pneus, motor, bateria ERS ou distância para um adversário?'
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // ==========================================================================
  // 0B-2. RV08 (MICRO-HOTFIX 02) — ISOLAMENTO DETERMINÍSTICO DE TELEMETRIA INDISPONÍVEL DE ADVERSÁRIOS
  // Nunca substitui dados de adversários pelos do jogador nem encaminha para o LLM arriscar alucinação!
  // ==========================================================================
  if (
    opponentCarTelemetryQuery.isPureOpponentCarQuery &&
    asksAnyUnavailableOpponentMetric
  ) {
    // INT-09 RE-13: Quando a pergunta refere o líder da corrida, distinguir explicitamente:
    // (a) o próprio jogador é o líder confirmado em P1 -> identificar explicitamente e devolver dados próprios confirmados;
    // (b) identidade do líder não confirmada na telemetria -> declarar limitação sem fuga de dados próprios;
    // (c) adversário é o líder confirmado -> recusar telemetria indisponível de adversário sem fuga de dados próprios.
    if (
      opponentCarTelemetryQuery.relativeKind === 'leader' &&
      opponentCarTelemetryQuery.kind !== 'comparative'
    ) {
      const confirmedLeader = facts.standings.hasFreshLap
        ? facts.standings.leader
        : null;
      if (confirmedLeader?.isPlayer) {
        const ownParts: string[] = [];
        if (asksUnavailableOpponentMetric.fuel) {
          ownParts.push(
            buildF1FuelReplyPt(facts.fuel, facts.session, {
              askSufficiency: true,
              includeErs: asksUnavailableOpponentMetric.ers,
              ersBatteryPct: facts.ers.batteryPct,
              ersDeployLabelPt: facts.ers.deployLabelPt,
              combatAuthorized,
            })
          );
        } else if (asksUnavailableOpponentMetric.ers) {
          const stintErs =
            facts.stintAdvisor?.ers ??
            evaluateF1StintAdvisorForState(f1TelemetryState, nowMs).ers;
          ownParts.push(stintErs.factualReplyPt);
        }
        if (asksUnavailableOpponentMetric.tyres) {
          if (f1TelemetryState.hasCarDamagePacket && hasFreshDamage) {
            ownParts.push(
              `Nos nossos pneus o desgaste máximo está em ${f1TelemetryState.maxTyreWear}% (${f1TelemetryState.mostWornTyreLabelPt}).`
            );
          } else {
            ownParts.push(
              'Os dados de desgaste de pneus do nosso carro não estão disponíveis ou estão desatualizados.'
            );
          }
        }
        if (asksUnavailableOpponentMetric.damage) {
          if (f1TelemetryState.hasCarDamagePacket && hasFreshDamage) {
            const allIssues = [
              ...facts.mechanical.repairableIssuesPt,
              ...facts.mechanical.nonRepairableIssuesPt,
            ];
            ownParts.push(
              allIssues.length > 0
                ? `No nosso carro temos danos registados: ${allIssues.join(', ')}.`
                : 'O nosso carro não apresenta danos relevantes registados.'
            );
          } else {
            ownParts.push(
              'Os dados de danos do nosso carro não estão disponíveis ou estão desatualizados.'
            );
          }
        }
        return {
          reply: sanitizeFn(
            `Tu és o líder da corrida em P1. ${ownParts.join(' ')}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!confirmedLeader) {
        const metricPartsUnconfirmed: string[] = [];
        if (asksUnavailableOpponentMetric.ers) metricPartsUnconfirmed.push('a bateria ERS');
        if (asksUnavailableOpponentMetric.fuel) metricPartsUnconfirmed.push('o combustível');
        if (asksUnavailableOpponentMetric.tyres) metricPartsUnconfirmed.push('os pneus');
        if (asksUnavailableOpponentMetric.damage) metricPartsUnconfirmed.push('os danos');
        const desc =
          metricPartsUnconfirmed.length > 0
            ? metricPartsUnconfirmed.join(' e ')
            : 'esses dados do carro';
        return {
          reply: sanitizeFn(
            `A identidade do líder da corrida não está confirmada neste momento na telemetria ao vivo, e a telemetria UDP do F1 25 não disponibiliza ${desc} de carros adversários — apenas do nosso próprio carro.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }

    const metricPartsPt: string[] = [];
    if (asksUnavailableOpponentMetric.ers) metricPartsPt.push('a bateria ERS');
    if (asksUnavailableOpponentMetric.fuel) metricPartsPt.push('o combustível');
    if (asksUnavailableOpponentMetric.tyres) {
      metricPartsPt.push('o desgaste e a temperatura dos pneus');
    }
    if (asksUnavailableOpponentMetric.damage) {
      metricPartsPt.push('os danos ou o estado mecânico');
    }
    const metricDescPt =
      metricPartsPt.length > 1
        ? `${metricPartsPt.slice(0, -1).join(', ')} e ${metricPartsPt[metricPartsPt.length - 1]}`
        : metricPartsPt[0] || 'esses dados do carro';

    const resolveRelativeOccupantLabel = (): string => {
      if (opponentCarTelemetryQuery.relativeKind === 'ahead') {
        const opp = facts.standings.carAheadByPosition;
        return opp?.nameAvailable && opp.name
          ? `o carro à frente (${opp.name})`
          : 'o carro à frente';
      }
      if (opponentCarTelemetryQuery.relativeKind === 'behind') {
        const opp = facts.standings.carBehindByPosition;
        return opp?.nameAvailable && opp.name
          ? `o carro atrás de nós (${opp.name})`
          : 'o carro atrás de nós';
      }
      if (opponentCarTelemetryQuery.relativeKind === 'leader') {
        const opp = facts.standings.leader;
        return opp?.nameAvailable && opp.name && !opp.isPlayer
          ? `o líder (${opp.name})`
          : 'o líder';
      }
      if (
        opponentCarTelemetryQuery.relativeKind === 'pos' &&
        opponentCarTelemetryQuery.relativePos !== null
      ) {
        const opp = facts.standings.standings.find(
          (o) => o.carPosition === opponentCarTelemetryQuery.relativePos
        );
        return opp?.nameAvailable && opp.name && !opp.isPlayer
          ? `o carro em P${opponentCarTelemetryQuery.relativePos} (${opp.name})`
          : `o carro em P${opponentCarTelemetryQuery.relativePos}`;
      }
      return opponentCarTelemetryQuery.opponentLabelPt || 'esse adversário';
    };

    const oppRefLabel =
      opponentCarTelemetryQuery.relativeKind !== null
        ? resolveRelativeOccupantLabel()
        : opponentCarTelemetryQuery.opponentLabelPt || 'esse adversário';
    const oppRefOfPt = oppRefLabel.startsWith('o ')
      ? `do ${oppRefLabel.slice(2)}`
      : oppRefLabel.startsWith('a ')
      ? `da ${oppRefLabel.slice(2)}`
      : oppRefLabel.startsWith('esse ')
      ? `desse ${oppRefLabel.slice(5)}`
      : `de ${oppRefLabel}`;

    if (opponentCarTelemetryQuery.kind === 'comparative') {
      const playerFactsParts: string[] = [];
      if (asksUnavailableOpponentMetric.ers) {
        if (isF1CarStatusFieldFresh('ersBatteryPct', nowMs)) {
          const modeSuffix =
            facts.ers.deployLabelPt && facts.ers.deployLabelPt !== 'N/D'
              ? ` no modo ${facts.ers.deployLabelPt}`
              : '';
          playerFactsParts.push(
            `bateria ERS em ${f1TelemetryState.ersBatteryPct}%${modeSuffix}`
          );
        } else {
          playerFactsParts.push('dados de bateria ERS indisponíveis ou desatualizados');
        }
      }
      if (asksUnavailableOpponentMetric.fuel) {
        if (facts.fuel.available && facts.fuel.fuelInTankKg !== null) {
          playerFactsParts.push(
            `${formatFuelNumPt(facts.fuel.fuelInTankKg, 1)} kg de combustível`
          );
        } else {
          playerFactsParts.push('dados de combustível indisponíveis ou desatualizados');
        }
      }
      if (asksUnavailableOpponentMetric.tyres) {
        if (f1TelemetryState.hasCarDamagePacket && hasFreshDamage) {
          playerFactsParts.push(
            `desgaste máximo de pneus em ${f1TelemetryState.maxTyreWear}%`
          );
        } else {
          playerFactsParts.push('desgaste de pneus indisponível ou desatualizado');
        }
      }
      if (asksUnavailableOpponentMetric.damage) {
        if (f1TelemetryState.hasCarDamagePacket && hasFreshDamage) {
          const allIssues = [
            ...facts.mechanical.repairableIssuesPt,
            ...facts.mechanical.nonRepairableIssuesPt,
          ];
          playerFactsParts.push(
            allIssues.length > 0
              ? `danos registados (${allIssues.join(', ')})`
              : 'sem danos relevantes registados'
          );
        } else {
          playerFactsParts.push('dados de danos indisponíveis ou desatualizados');
        }
      }
      const playerSummary = `No nosso carro temos ${playerFactsParts.join('; ')}.`;
      const oppTail =
        opponentCarTelemetryQuery.ambiguousNamesPt.length > 1
          ? ` Quanto ao adversário, a referência é ambígua (${opponentCarTelemetryQuery.ambiguousNamesPt.join(', ')}) e, de qualquer forma, não tenho dados confirmados sobre ${metricDescPt} de carros adversários para comparar.`
          : opponentCarTelemetryQuery.unknownCandidatePt
          ? ` Quanto a ${opponentCarTelemetryQuery.unknownCandidatePt}, não o encontrei na sessão atual e não tenho dados confirmados sobre ${metricDescPt} de carros adversários para comparar.`
          : ` Contudo, não tenho dados confirmados sobre ${metricDescPt} ${oppRefOfPt} na telemetria UDP, pelo que não é possível fazer essa comparação com valores do adversário.`;
      return {
        reply: sanitizeFn(`${playerSummary}${oppTail}`),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (opponentCarTelemetryQuery.kind === 'ambiguous_opponent') {
      return {
        reply: sanitizeFn(
          `A referência ao piloto é ambígua (${opponentCarTelemetryQuery.ambiguousNamesPt.join(', ')}). De qualquer forma, não tenho dados confirmados sobre ${metricDescPt} de carros adversários porque a telemetria UDP só disponibiliza esses valores para o nosso próprio carro.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (opponentCarTelemetryQuery.kind === 'unknown_opponent') {
      const missingName =
        opponentCarTelemetryQuery.unknownCandidatePt || 'esse piloto';
      return {
        reply: sanitizeFn(
          `Não encontrei ${missingName} na lista de pilotos desta sessão e não tenho dados confirmados sobre ${metricDescPt} de carros adversários na telemetria UDP.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    return {
      reply: sanitizeFn(
        `Não tenho dados confirmados sobre ${metricDescPt} ${oppRefOfPt}, porque a telemetria UDP só disponibiliza esses valores para o nosso próprio carro.`
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // ==========================================================================
  // 0C. CONSULTAS DIRETAS DE SEGURANÇA MECÂNICA, REPARABILIDADE, FURO, DRS/ERS E COMBATE (INT-04 + HOTFIX 01)
  // Combina Race Control (precedência absoluta) + Segurança Mecânica determinística.
  // ==========================================================================
  const pitStatusForMech = hasFreshLap ? f1TelemetryState.pitStatus : null;

  if (isAskingRepairability) {
    recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
    let repTarget: F1RepairabilityTarget = 'general';
    let liveDamagePct: number | null = null;
    if (/\basa\s+(?:dianteira|da\s+frente)\b/.test(normMsg)) {
      repTarget = 'frontWing';
      liveDamagePct = mechSafety.maxFrontWingDamage;
    } else if (/\basa\s+traseira\b/.test(normMsg)) {
      repTarget = 'rearWing';
      liveDamagePct = hasFreshDamage ? f1TelemetryState.rearWingDamage : null;
    } else if (/\bfundo(?:\s+plano)?\b/.test(normMsg)) {
      repTarget = 'floor';
      liveDamagePct = hasFreshDamage ? f1TelemetryState.floorDamage : null;
    } else if (/\bdifusor\b/.test(normMsg)) {
      repTarget = 'diffuser';
      liveDamagePct =
        hasFreshDamage && f1TelemetryState.carDamageFullLayoutAvailable
          ? f1TelemetryState.diffuserDamage
          : null;
    } else if (/\b(?:flancos?(?:\s+laterais?)?|sidepods?)\b/.test(normMsg)) {
      repTarget = 'sidepod';
      liveDamagePct =
        hasFreshDamage && f1TelemetryState.carDamageFullLayoutAvailable
          ? f1TelemetryState.sidepodDamage
          : null;
    } else if (/\b(?:travoes|travao)\b/.test(normMsg)) {
      repTarget = 'brakes';
      liveDamagePct = mechSafety.maxBrakeDamage;
    } else if (/\b(?:motor|unidade\s+de\s+potencia)\b/.test(normMsg)) {
      repTarget = 'engine';
      liveDamagePct =
        hasFreshDamage && f1TelemetryState.carDamageFullLayoutAvailable
          ? f1TelemetryState.engineDamage
          : null;
    } else if (/\bcaixa(?:\s+de\s+velocidades)?\b/.test(normMsg)) {
      repTarget = 'gearbox';
      liveDamagePct =
        hasFreshDamage && f1TelemetryState.carDamageFullLayoutAvailable
          ? f1TelemetryState.gearBoxDamage
          : null;
    } else if (/\bdrs\b/.test(normMsg)) {
      repTarget = 'drs';
    } else if (/\bers\b/.test(normMsg)) {
      repTarget = 'ers';
    } else if (/\bpneus?\b/.test(normMsg)) {
      repTarget = 'tyres';
    }
    return {
      reply: sanitizeFn(
        buildMechanicalRepairabilityQueryReplyPt(
          mechSafety,
          repTarget,
          liveDamagePct
        )
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingTyrePuncture) {
    recordF1ConversationContext({ userKey, topic: 'tyres', nowMs });
    return {
      reply: sanitizeFn(
        buildMechanicalPunctureQueryReplyPt(mechSafety, effectiveCombatAuth, {
          pitStatus: pitStatusForMech,
          isTerminalSession: isTerminalState,
        })
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingDrsComponentStatus && !isAskingCanUseDrs) {
    recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
    if (
      mechSafety.dataState === 'POST_FLASHBACK_PENDING' ||
      mechSafety.dataState === 'POST_COLLISION_PENDING' ||
      mechSafety.dataState === 'UNAVAILABLE' ||
      mechSafety.dataState === 'STALE'
    ) {
      return {
        reply: sanitizeFn(
          `Não tenho confirmação atual do estado do sistema DRS na telemetria do carro. ${mechSafety.primaryReasonPt}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (mechSafety.drsUnavailable) {
      return {
        reply: sanitizeFn(
          mechSafety.mechanicalDataPartial
            ? 'Sem confirmação do estado do sistema DRS devido a telemetria parcial. Não contes com DRS.'
            : 'O sistema DRS está com avaria confirmada (não reparável nas boxes) e não está funcional.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!effectiveCombatAuth.raceControlAuthorized) {
      return {
        reply: sanitizeFn(
          `O sistema DRS não apresenta avaria mecânica, mas o uso de DRS está bloqueado pela direção de corrida. ${rcNeutralSuffix}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!effectiveCombatAuth.mechanicalAuthorized) {
      return {
        reply: sanitizeFn(
          `O sistema DRS não apresenta avaria própria, mas o carro está em estado mecânico crítico (${mechSafety.primaryReasonPt}); não recomendo abrir DRS para atacar.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    const drsStatusReply =
      drsState === 'active'
        ? 'O sistema DRS está funcional e atualmente aberto nesta zona.'
        : drsState === 'available'
        ? 'O sistema DRS está funcional e disponível para abrir nesta zona da pista.'
        : 'O sistema DRS não apresenta avaria, mas não está disponível para abrir neste ponto da pista.';
    return {
      reply: sanitizeFn(drsStatusReply),
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingErsComponentStatus && !isAskingErsRecommendation) {
    recordF1ConversationContext({ userKey, topic: 'ers', nowMs });
    const batteryNote = isF1CarStatusFieldFresh('ersBatteryPct', nowMs)
      ? ` Carga atual da bateria em ${f1TelemetryState.ersBatteryPct}%.`
      : ' Carga atual da bateria indisponível na telemetria.';
    if (
      mechSafety.dataState === 'POST_FLASHBACK_PENDING' ||
      mechSafety.dataState === 'POST_COLLISION_PENDING' ||
      mechSafety.dataState === 'UNAVAILABLE' ||
      mechSafety.dataState === 'STALE'
    ) {
      return {
        reply: sanitizeFn(
          `Não tenho confirmação atual sobre eventuais avarias do sistema ERS na telemetria de danos.${batteryNote}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (mechSafety.ersUnavailable) {
      return {
        reply: sanitizeFn(
          mechSafety.mechanicalDataPartial
            ? `Sem confirmação do estado de avaria do sistema ERS devido a telemetria parcial.${batteryNote} Evita contar com modo Ultrapassagem agora.`
            : `O sistema ERS apresenta avaria confirmada (não reparável nas boxes).${batteryNote} Não contes com potência elétrica extra nem modo Ultrapassagem.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    const ersRestrictionNote = !effectiveCombatAuth.raceControlAuthorized
      ? ` Atenção: sob condição neutralizada de direção de corrida, conserva a bateria sem usar modo Ultrapassagem.`
      : !effectiveCombatAuth.mechanicalAuthorized
      ? ` Atenção: com o carro em estado mecânico crítico, evita usar modo Ultrapassagem para atacar.`
      : '';
    return {
      reply: sanitizeFn(
        `O sistema ERS não apresenta avaria na telemetria.${batteryNote}${ersRestrictionNote}`
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // Bloco F (Stop-and-Go + reparação na mesma paragem): orientação prudente e factual para F1 25,
  // sem assumir regra fixa do mundo real nem alterar deteção/cumprimento de Stop-and-Go.
  const isAskingStopGoWithPitWork =
    !isQueryAboutOpponentCar &&
    /\bstop[\s-]*(?:and[\s-]*)?go\b/.test(normMsg) &&
    /\b(asa|pneu|pneus|reparar|trocar|substituir|mesma\s+paragem|ao\s+mesmo\s+tempo|junto|simultaneo)\b/.test(
      normMsg
    );
  if (isAskingStopGoWithPitWork) {
    const hasPendingSg =
      typeof facts.penalties.playerUnservedStopGoPens === 'number' &&
      facts.penalties.playerUnservedStopGoPens > 0;
    const wingNote =
      mechSafety.maxFrontWingDamage !== null && mechSafety.maxFrontWingDamage > 0
        ? ` A asa dianteira regista ${mechSafety.maxFrontWingDamage}% de dano.`
        : '';
    const sgLead = hasPendingSg
      ? `Tens ${facts.penalties.playerUnservedStopGoPens} Stop and Go por cumprir na telemetria.`
      : 'Na telemetria atual não surge Stop and Go pendente, mas se tiveres a penalização ativa no jogo:';
    return {
      reply: sanitizeFn(
        `${sgLead}${wingNote} Não consigo garantir previamente se o jogo aplica o tempo de Stop and Go antes ou em conjunto com a troca de asa ou pneus na mesma paragem. Segue as instruções das boxes no jogo e, após a saída, confirmo na telemetria se a penalização ficou cumprida e o estado da asa.`
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  if (
    isAskingMechanicalCanAttack ||
    isAskingMechanicalCanDefend ||
    isAskingCanUseDrs ||
    isAskingCarLastUntilEnd ||
    isAskingCarSafetyStatus
  ) {
    recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
    if (isAskingCanUseDrs) {
      if (!effectiveCombatAuth.raceControlAuthorized) {
        return {
          reply: sanitizeFn(
            `Negativo para DRS agora. ${rcNeutralSuffix}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!effectiveCombatAuth.drsOffensiveAuthorized) {
        return {
          reply: sanitizeFn(
            buildMechanicalSafeFallbackReplyPt(mechSafety, { intent: 'drs' })
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const drsReply =
        drsState === 'active'
          ? 'DRS aberto e operacional; o carro está apto, aproveita a reta.'
          : drsState === 'available'
          ? 'DRS disponível nesta zona e o carro está apto; podes usar na reta.'
          : 'O sistema DRS não apresenta avaria e o carro está apto, mas o DRS não está atualmente disponível nesta zona da pista.';
      return {
        reply: sanitizeFn(drsReply),
        functionCalls: [],
        searchSources: [],
      };
    }

    const queryKind = isAskingCarSafetyStatus
      ? 'general_car_status'
      : isAskingCarLastUntilEnd
      ? 'will_car_last'
      : isAskingMechanicalCanDefend
      ? 'can_defend'
      : 'can_attack';
    let baseAuthReply = buildMechanicalStatusQueryReplyPt(
      mechSafety,
      effectiveCombatAuth,
      {
        queryKind,
        raceControlNeutralReplyPt: rcNeutralSuffix,
        remainingLaps: facts.session.remainingLaps,
        pitStatus: pitStatusForMech,
        isTerminalSession: isTerminalState,
      }
    );
    // RE-21: Se o piloto pediu autorização explícita para atacar o carro da frente e o combate está autorizado,
    // responde primeiro com a autorização direta e acrescenta apenas contexto factual curto da distância à frente.
    if (
      queryKind === 'can_attack' &&
      effectiveCombatAuth.effectiveCombatAuthorized &&
      isAskingGapAhead &&
      hasFreshLap &&
      !f1TelemetryState.lapDataInvalidatedByFlashback &&
      !facts.standings.isLeader &&
      facts.standings.gapToCarAheadSec !== null
    ) {
      const aheadOppRef = facts.standings.carAheadByPosition;
      const aheadName =
        aheadOppRef && aheadOppRef.nameAvailable && aheadOppRef.name
          ? `${aheadOppRef.name} (P${aheadOppRef.carPosition})`
          : aheadOppRef
          ? `P${aheadOppRef.carPosition}`
          : 'o carro da frente';
      baseAuthReply = `${baseAuthReply} ${aheadName} está a ${formatGapPrecisePt(
        facts.standings.gapToCarAheadSec
      )} segundos à frente.`;
    }
    return {
      reply: sanitizeFn(baseAuthReply),
      functionCalls: [],
      searchSources: [],
    };
  }

  // P3-01 (F1.6-B HF03): Orientação determinística para poupança/proteção da caixa de velocidades
  // alinhada com as faixas mecânicas (25–49% elevada, >=50% crítica) e terminologia PT-PT ("carro").
  const isAskingGearboxConservation =
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    /\b((?:como\s+(?:posso|podemos|devo|devemos)?\s*)?(?:poupar|proteger|preservar|gerir|cuidar\s+d[ae])\s+(?:a\s+|da\s+)?caixa(?:\s+de\s+velocidades)?|dicas\s+para\s+(?:poupar|proteger|preservar)\s+(?:a\s+)?caixa(?:\s+de\s+velocidades)?)\b/.test(
      normMsg
    );
  if (isAskingGearboxConservation) {
    recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
    if (f1TelemetryState.carDamageInvalidatedByFlashback) {
      return {
        reply: sanitizeFn(
          'Estou a aguardar telemetria de danos atualizada após o Flashback para confirmar o estado da caixa de velocidades. Entretanto, evita reduções bruscas e faz passagens de caixa mais cedo.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    const gbAvailable =
      f1TelemetryState.hasCarDamagePacket &&
      hasFreshDamage &&
      f1TelemetryState.carDamageFullLayoutAvailable;
    const gbPct = gbAvailable ? Math.round(f1TelemetryState.gearBoxDamage) : null;
    const gbStatusLead =
      gbPct === null
        ? 'Sem telemetria atualizada de desgaste da caixa de velocidades neste momento.'
        : gbPct >= 50
        ? `A caixa de velocidades está em estado crítico com ${gbPct}% de desgaste.`
        : gbPct >= 25
        ? `A caixa de velocidades regista degradação elevada com ${gbPct}% de desgaste.`
        : `A caixa de velocidades está controlada com ${gbPct}% de desgaste.`;
    const gbAdvice =
      gbPct !== null && gbPct >= 50
        ? ' Faz passagens de caixa mais cedo, evita reduções agressivas nas travagens e não forces o carro em ataque para reduzir o risco de falha.'
        : ' Faz passagens de caixa ligeiramente mais cedo antes do limite de rotações, evita reduções bruscas nas travagens e reduz saltos desnecessários nos corretores para proteger o carro.';
    return {
      reply: sanitizeFn(`${gbStatusLead}${gbAdvice}`),
      functionCalls: [],
      searchSources: [],
    };
  }

  // ==========================================================================
  // 0D. STINT ADVISOR INTELLIGENCE (INT-06): PNEUS, COMBUSTÍVEL, ERS E BOXES
  // ==========================================================================
  if (
    stintQueryKind !== null &&
    !isQueryAboutOpponentCar &&
    !isAskingRepairability &&
    !isAskingTyrePuncture &&
    !isAskingOpponentOrStandings &&
    !isAskingVirtualStrategy &&
    !isAskingPenalties
  ) {
    const stintReport =
      facts.stintAdvisor ?? evaluateF1StintAdvisorForState(f1TelemetryState, nowMs);
    if (stintQueryKind === 'tyre_life') {
      recordF1ConversationContext({ userKey, topic: 'tyres', nowMs });
      return {
        reply: sanitizeFn(stintReport.tyres.summaryPt),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (stintQueryKind === 'fuel_saving_or_finish') {
      recordF1ConversationContext({ userKey, topic: 'fuel', nowMs });
      return {
        reply: sanitizeFn(stintReport.fuel.summaryPt),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (stintQueryKind === 'ers_conserve') {
      recordF1ConversationContext({ userKey, topic: 'ers', nowMs });
      return {
        reply: sanitizeFn(stintReport.ers.managementReplyPt),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (stintQueryKind === 'pit_timing') {
      recordF1ConversationContext({ userKey, topic: 'strategy', nowMs });
      return {
        reply: sanitizeFn(stintReport.pit.summaryPt),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (stintQueryKind === 'best_strategy_now') {
      recordF1ConversationContext({ userKey, topic: 'strategy', nowMs });
      return {
        reply: sanitizeFn(stintReport.overallStrategyReplyPt),
        functionCalls: [],
        searchSources: [],
      };
    }
  }

  // ==========================================================================
  // 0E. RE-24 (F1.6-B HF02): PARTICIPANTES, CARROS ATIVOS E ESTADOS TERMINAIS
  // (DNF, DSQ, NC, Retirado, Inativo, Desconhecido) — Fonte determinística
  // ==========================================================================
  const isAskingFieldCarsCount =
    !asksAnyUnavailableOpponentMetric &&
    !isAskingPenalties &&
    !isAskingVirtualStrategy &&
    !isAskingPitStrategy &&
    /\b(quantos\s+(?:carros|pilotos|participantes)\s+(?:ainda\s+)?(?:estao\s+(?:em\s+corrida|em\s+pista|ativos|na\s+corrida|na\s+pista|na\s+grelha|a\s+correr)|comecaram|partiram|iniciaram|largaram|arrancaram|ha\s+na\s+(?:corrida|pista|grelha|sessao)|temos\s+(?:em\s+pista|na\s+corrida|na\s+grelha))|numero\s+de\s+(?:carros|pilotos|participantes)\s+(?:em\s+pista|ativos|na\s+corrida|na\s+grelha)|quantos\s+participantes\s+(?:ha|existem|estao))\b/.test(
      normMsg
    );

  const isAskingRetirementsOrTerminalField =
    !asksAnyUnavailableOpponentMetric &&
    !isAskingPenalties &&
    !isAskingVirtualStrategy &&
    !isAskingPitStrategy &&
    /\b((?:alguem|algum\s+(?:carro|piloto|participante))\s+(?:ja\s+)?(?:abandonou|desistiu|saiu\s+da\s+corrida|foi\s+desclassificado|ficou\s+de\s+fora|esta\s+(?:fora|nao\s+classificado|em\s+nc|inativo|retirado))|(?:ha|temos|existe|existem)\s+(?:algum\s+|alguns\s+|alguma\s+|algumas\s+)?(?:(?:piloto|pilotos|carro|carros|participante|participantes)\s+)?(?:(?:que\s+)?(?:ja\s+)?(?:abandonou|abandonaram|desistiu|desistiram|foi\s+desclassificado|foram\s+desclassificados|esta\s+|estao\s+|em\s+))?(?:abandono|abandonos|desistencia|desistencias|desclassificacao|desclassificacoes|desclassificado|desclassificados|dnf|dsq|nao\s+classificado|nao\s+classificados|nc|retirado|retirados|inativo|inativos|fora\s+da\s+corrida)|quantos\s+(?:pilotos|carros|participantes)\s+(?:ja\s+)?(?:abandonaram|desistiram|sairam\s+da\s+corrida|foram\s+desclassificados|estao\s+(?:fora|nao\s+classificados|em\s+nc|retirados|inativos))|quem\s+(?:ja\s+)?(?:abandonou|desistiu|saiu\s+da\s+corrida|foi\s+desclassificado|esta\s+(?:fora\s+da\s+corrida|nao\s+classificado|em\s+nc|retirado|inativo))|quais\s+(?:os\s+)?(?:carros|pilotos|participantes)\s+(?:que\s+)?(?:abandonaram|desistiram|sairam|estao\s+fora|foram\s+desclassificados|nao\s+estao\s+classificados|estao\s+nao\s+classificados))\b/.test(
      normMsg
    );

  const isAskingSpecificDriverLifecycle =
    !asksAnyUnavailableOpponentMetric &&
    !isAskingPenalties &&
    !isAskingVirtualStrategy &&
    !isAskingPitStrategy &&
    /\b(o\s+que\s+(?:e\s+que\s+)?aconteceu\s+(?:ao|com\s+o|a)\s+|como\s+(?:e\s+que\s+)?esta\s+o\s+|ainda\s+esta\s+(?:em\s+corrida|em\s+pista|ativo|a\s+correr)|(?:abandonou|desistiu|foi\s+desclassificado|saiu\s+da\s+corrida|esta\s+fora|esta\s+nao\s+classificado|esta\s+em\s+nc|esta\s+retirado|consta\s+na\s+(?:grelha|corrida)))\b/.test(
      normMsg
    );

  if (
    isAskingFieldCarsCount ||
    isAskingRetirementsOrTerminalField ||
    isAskingSpecificDriverLifecycle
  ) {
    const pSummary = facts.standings.participantsSummary;
    const formatParticipantLifecyclePt = (
      entry: F1ParticipantLifecycleEntry
    ): string => {
      const label =
        entry.nameAvailable && entry.name
          ? entry.name
          : entry.carPosition !== null
          ? `P${entry.carPosition} (nome indisponível)`
          : `Carro #${entry.carIdx}`;
      const posPart = entry.carPosition !== null ? ` em P${entry.carPosition}` : '';
      return `${label}${posPart} (${entry.statusLabelPt})`;
    };

    if (isAskingSpecificDriverLifecycle && !isAskingFieldCarsCount && !isAskingRetirementsOrTerminalField) {
      if (pSummary && pSummary.allIdentifiedParticipants.length > 0) {
        const candidates = pSummary.allIdentifiedParticipants.map((p) => ({
          id: p.carIdx,
          name: p.name || '',
          abbreviation: p.abbreviation || undefined,
          isPlayer: p.isPlayer,
          ref: p,
        }));
        const resolvedSpec = resolveF1DriverCandidatesConservatively(
          normMsg,
          candidates
        );
        if (resolvedSpec.ambiguousMatches.length > 1) {
          return {
            reply: sanitizeFn(
              `A referência ao piloto é ambígua entre ${resolvedSpec.ambiguousMatches
                .map((m) => m.name)
                .join(', ')}. Especifica o piloto para confirmar o estado na sessão.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (resolvedSpec.matches.length === 1) {
          const target = resolvedSpec.matches[0];
          const driverLabel = target.name || `Carro #${target.carIdx}`;
          const posClause =
            target.carPosition !== null ? ` em P${target.carPosition}` : '';
          recordF1ConversationContext({
            userKey,
            topic: 'opponent',
            referencedCarIdx: target.carIdx,
            referencedDriverName: target.name,
            referencedPosition: target.carPosition ?? undefined,
            nowMs,
          });
          if (target.category === 'ACTIVE') {
            const standingRec = facts.standings.standings.find(
              (s) => s.carIdx === target.carIdx
            );
            const gapClause =
              standingRec && standingRec.carPosition === 1
                ? ', na liderança da corrida'
                : standingRec && standingRec.deltaToRaceLeaderSec !== null
                ? `, a ${formatGapPrecisePt(standingRec.deltaToRaceLeaderSec)} segundos do líder`
                : '';
            const pitClause =
              standingRec && (standingRec.pitStatus === 1 || standingRec.pitStatus === 2)
                ? ' (atualmente nas boxes)'
                : '';
            return {
              reply: sanitizeFn(
                `${driverLabel} continua ativo em corrida${posClause}${gapClause}${pitClause}.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'NOT_CLASSIFIED') {
            return {
              reply: sanitizeFn(
                `${driverLabel} consta nos participantes da sessão${posClause} com estado Não classificado (NC). Não está ativo em pista; a telemetria UDP não indica a causa específica e não confirma acidente nem desclassificação.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'DSQ') {
            return {
              reply: sanitizeFn(
                `${driverLabel} surge${posClause} como Desclassificado (DSQ) na telemetria e já não está ativo em corrida.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'DNF') {
            return {
              reply: sanitizeFn(
                `${driverLabel} surge${posClause} como Abandono (DNF) na telemetria. Não está ativo em pista; a telemetria não especifica a causa exata do abandono.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'RETIRED') {
            return {
              reply: sanitizeFn(
                `${driverLabel} surge${posClause} como Retirado na telemetria e já não está em corrida.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'FINISHED') {
            return {
              reply: sanitizeFn(
                `${driverLabel} já terminou a corrida${posClause} na telemetria.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (target.category === 'INACTIVE') {
            return {
              reply: sanitizeFn(
                `${driverLabel} consta nos participantes da sessão, mas surge atualmente como Inativo na telemetria (sem confirmação de causa).`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          return {
            reply: sanitizeFn(
              `${driverLabel} consta nos participantes da sessão, mas o estado atual de corrida surge como desconhecido na telemetria.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
      }
    }

    if (isAskingFieldCarsCount) {
      if (f1TelemetryState.lapDataInvalidatedByFlashback) {
        return {
          reply: sanitizeFn(
            'Estou a aguardar dados de voltas atualizados após o Flashback para confirmar a contagem de carros em corrida.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!pSummary || pSummary.identifiedParticipantsCount === 0) {
        return {
          reply: sanitizeFn(
            'Ainda não tenho pacotes completos de participantes e voltas para confirmar o número de carros na sessão.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const asksAboutStarters =
        /\b(comecaram|partiram|iniciaram|largaram|arrancaram)\b/.test(normMsg);
      const nonActiveSummary =
        pSummary.nonActiveParticipants.length > 0
          ? ` Fora dos ativos: ${pSummary.nonActiveParticipants
              .map(formatParticipantLifecyclePt)
              .join('; ')}.`
          : '';
      if (asksAboutStarters) {
        if (pSummary.startersConfirmedCount !== null) {
          return {
            reply: sanitizeFn(
              `A telemetria confirma ${pSummary.startersConfirmedCount} carros com posição de grelha e participação efetiva na corrida (de ${pSummary.identifiedParticipantsCount} participantes identificados), estando ${pSummary.activeCount} ativos em pista neste momento.${nonActiveSummary}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        const gridPart =
          pSummary.gridAssignedCount > 0
            ? `, ${pSummary.gridAssignedCount} com posição de grelha atribuída`
            : '';
        const unconfirmedPart =
          pSummary.unconfirmedStartCount > 0
            ? ` ${
                pSummary.unconfirmedStartCount === 1
                  ? 'Existe 1 participante'
                  : `Existem ${pSummary.unconfirmedStartCount} participantes`
              } sem confirmação de largada efetiva em pista.`
            : ' A posição de grelha inicial não está confirmada para todos os participantes.';
        return {
          reply: sanitizeFn(
            `A telemetria identifica ${pSummary.identifiedParticipantsCount} participantes na sessão${gridPart}, ${pSummary.confirmedParticipationCount} com participação confirmada em corrida e ${pSummary.activeCount} carros ativos em pista neste momento.${nonActiveSummary}${unconfirmedPart} Não deduzo quantos largaram apenas pelos ativos nem apenas pela posição de grelha.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (pSummary.nonActiveParticipants.length === 0) {
        return {
          reply: sanitizeFn(
            `Estão ${pSummary.activeCount} carros ativos em pista, correspondendo à totalidade dos ${pSummary.identifiedParticipantsCount} participantes identificados na sessão.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          `Estão ${pSummary.activeCount} carros ativos em pista, de um total de ${pSummary.identifiedParticipantsCount} participantes identificados na sessão.${nonActiveSummary}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingRetirementsOrTerminalField) {
      if (f1TelemetryState.lapDataInvalidatedByFlashback) {
        return {
          reply: sanitizeFn(
            'Estou a aguardar dados de voltas atualizados após o Flashback para confirmar abandonos ou estados terminais.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!pSummary || pSummary.identifiedParticipantsCount === 0) {
        return {
          reply: sanitizeFn(
            'Ainda não tenho telemetria suficiente de participantes e voltas para confirmar abandonos ou desclassificações.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const asksSpecificallyDsq = /\b(desclassificad[oa]s?|desclassificacao|desclassificacoes|dsq)\b/.test(
        normMsg
      );
      const asksSpecificallyDnf = /\b(abandonou|abandonaram|abandono|abandonos|desistiu|desistiram|desistencia|dnf)\b/.test(
        normMsg
      );
      const asksSpecificallyNotClassified =
        /\b(nao\s+classificad[oa]s?|nao\s+estao\s+classificad[oa]s?|nc)\b/.test(
          normMsg
        );
      const nonRunning = pSummary.nonActiveParticipants.filter(
        (p) => p.category !== 'FINISHED'
      );
      if (nonRunning.length === 0) {
        return {
          reply: sanitizeFn(
            `Não há abandonos, desclassificações nem pilotos não classificados na telemetria; os ${pSummary.activeCount} carros ativos correspondem a todos os ${pSummary.identifiedParticipantsCount} participantes em corrida.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const listTxt = nonRunning.map(formatParticipantLifecyclePt).join('; ');
      if (asksSpecificallyNotClassified) {
        const ncList = nonRunning.filter(
          (p) => p.category === 'NOT_CLASSIFIED'
        );
        if (ncList.length > 0) {
          const ncTxt = ncList.map(formatParticipantLifecyclePt).join('; ');
          return {
            reply: sanitizeFn(
              `Sim, existe ${ncList.length === 1 ? '1 piloto' : `${ncList.length} pilotos`} em estado Não classificado (NC) na telemetria: ${ncTxt} (${pSummary.activeCount} carros ativos de ${pSummary.identifiedParticipantsCount} participantes). A telemetria UDP não indica a causa específica e não confirma acidente nem desclassificação.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        return {
          reply: sanitizeFn(
            `Não há nenhum piloto registado como Não classificado (NC) na telemetria. Contudo, fora dos ${pSummary.activeCount} carros ativos (de ${pSummary.identifiedParticipantsCount} participantes) surge: ${listTxt}.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (asksSpecificallyDsq && pSummary.dsqCount === 0) {
        return {
          reply: sanitizeFn(
            `Não há nenhum piloto registado como Desclassificado (DSQ) na telemetria. Contudo, fora dos ${pSummary.activeCount} carros ativos (de ${pSummary.identifiedParticipantsCount} participantes) surge: ${listTxt} — a telemetria não confirma desclassificação nem a causa.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (
        asksSpecificallyDnf &&
        pSummary.dnfCount === 0 &&
        pSummary.retiredCount === 0
      ) {
        return {
          reply: sanitizeFn(
            `Não há nenhum piloto registado como Abandono (DNF) ou Retirado na telemetria. Contudo, fora dos ${pSummary.activeCount} carros ativos (de ${pSummary.identifiedParticipantsCount} participantes) surge: ${listTxt} — a telemetria não indica causa específica nem confirma acidente ou desclassificação.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          `De ${pSummary.identifiedParticipantsCount} participantes identificados, estão ${pSummary.activeCount} ativos em pista e ${nonRunning.length} fora dos ativos: ${listTxt}.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
  }

  // 1. ADVERSÁRIOS, CLASSIFICAÇÃO E GAPS SEMÂNTICOS (B01–B16, E01–E03, F01)
  // ==========================================================================
  if (
    !isAskingPenalties &&
    !isAskingVirtualStrategy &&
    !isAskingErsRecommendation &&
    (isAskingOpponentOrStandings ||
      isAskingGapAhead ||
      isAskingGapBehind ||
      isAskingBothGaps)
  ) {
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      return {
        reply: sanitizeFn(
          'Estou a aguardar dados de voltas e intervalos atualizados após o Flashback.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!facts.standings.hasLapPacket) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi o pacote de voltas e intervalos da telemetria UDP.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!facts.standings.hasFreshLap) {
      return {
        reply: sanitizeFn(
          'Os dados de posição e intervalos estão desatualizados. A aguardar telemetria atual da pista.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const stGaps = facts.standings;
    const pos =
      stGaps.playerPosition ??
      (stGaps.hasFreshLap && f1TelemetryState.position > 0
        ? f1TelemetryState.position
        : 0);
    const gapAhead = stGaps.gapToCarAheadSec;
    const gapBehind = stGaps.gapToCarBehindSec;
    const gapLeader = stGaps.gapToLeaderSec;
    const advP2 = stGaps.advantageOverP2Sec;
    const rcTail = !combatAuthorized ? ` ${rcNeutralSuffix}` : '';

    const formatOppName = (opp: F1ResolvedOpponentEntry | null, fallbackPos?: number): string => {
      if (!opp) return fallbackPos ? `P${fallbackPos}` : 'o adversário';
      if (opp.nameAvailable && opp.name) return `${opp.name} (P${opp.carPosition})`;
      return `P${opp.carPosition} (nome indisponível na telemetria)`;
    };

    // 1A. Comparação entre dois adversários (B15): ex. "diferença entre Hamilton e Leclerc" ou "entre P2 e P3"
    if (/\b(?:diferenca|distancia|gap)\s+entre\b/.test(normMsg)) {
      const mentionedDrivers = findF1OpponentsMentionedInQuery(
        normMsg,
        stGaps.standings
      );
      let pairA: F1ResolvedOpponentEntry | null = mentionedDrivers[0] ?? null;
      let pairB: F1ResolvedOpponentEntry | null = mentionedDrivers[1] ?? null;

      if (!pairA || !pairB) {
        const posMatches = Array.from(normMsg.matchAll(/\bp(\d{1,2})\b/g)).map(
          (m) => Number(m[1])
        );
        if (posMatches.length >= 2) {
          const matchesA = stGaps.standings.filter(
            (o) => o.carPosition === posMatches[0]
          );
          const matchesB = stGaps.standings.filter(
            (o) => o.carPosition === posMatches[1]
          );
          if (matchesA.length > 1 || matchesB.length > 1) {
            const ambPos = matchesA.length > 1 ? posMatches[0] : posMatches[1];
            return {
              reply: sanitizeFn(
                `A posição P${ambPos} surge temporariamente ambígua na telemetria. Indica os nomes dos pilotos para comparar a diferença.${rcTail}`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          pairA = matchesA[0] ?? null;
          pairB = matchesB[0] ?? null;
        }
      }

      if (pairA && pairB) {
        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: pairA.carIdx,
          referencedDriverName: pairA.name,
          referencedPosition: pairA.carPosition,
          nowMs,
        });
        return {
          reply: sanitizeFn(
            buildF1PairwiseGapReplyPt(
              pairA,
              pairB,
              combatAuthorized,
              raceControlState
            )
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          'Não encontrei ambos os pilotos com dados comparáveis na telemetria atual para calcular a diferença entre eles.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 1B. Pergunta específica: distância/diferença do segundo lugar para o líder (B01, B02, B03, B07)
    const isAskingP2ToLeaderGap =
      /\b((?:distancia|diferenca|gap)\s+do\s+segundo(?:\s+lugar|\s+classificado)?\s+para\s+o\s+lider|quanto\s+tempo\s+temos\s+para\s+o\s+(?:segundo|p2)|vantagem\s+(?:para|sobre)\s+o\s+(?:segundo|p2)|(?:distancia|diferenca|gap)\s+para\s+o\s+(?:segundo|p2))\b/.test(
        normMsg
      );
    if (isAskingP2ToLeaderGap) {
      const p2 = stGaps.p2;
      if (p2) {
        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: p2.carIdx,
          referencedDriverName: p2.name,
          referencedPosition: 2,
          nowMs,
        });
      }
      if (stGaps.isLeader) {
        if (advP2 === null) {
          return {
            reply: sanitizeFn(
              `Tu és o líder (P1). ${p2 ? `O segundo classificado é ${formatOppName(p2)}, mas` : 'Contudo,'} o intervalo temporal para o P2 não está disponível neste momento na telemetria.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        const p2NameClause =
          p2 && p2.nameAvailable && p2.name
            ? `${p2.name} (P2)`
            : 'O segundo classificado (P2)';
        const comfortNote =
          !combatAuthorized
            ? rcTail
            : advP2 >= 5
            ? ' Temos margem confortável.'
            : advP2 <= 1.2
            ? ' Atenção à pressão atrás.'
            : '';
        return {
          reply: sanitizeFn(
            `Tu és o líder em P1. ${p2NameClause} está a ${formatGapPrecisePt(advP2)} segundos atrás de ti.${comfortNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!p2 || advP2 === null) {
        return {
          reply: sanitizeFn(
            `Não tenho o intervalo temporal confirmado entre o segundo classificado e o líder neste momento.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const p1Label = formatOppName(stGaps.leader, 1);
      const p2Label = formatOppName(p2, 2);
      return {
        reply: sanitizeFn(
          `${p2Label} está a ${formatGapPrecisePt(advP2)} segundos do líder ${p1Label}.${rcTail}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 1C. Pergunta sobre distância para o líder (quando o utilizador quer saber quanto falta para o líder)
    const isAskingGapToLeader =
      /\b(quanto\s+falta\s+para\s+(?:apanhar\s+)?o\s+lider|(?:distancia|diferenca|gap)\s+para\s+o\s+lider)\b/.test(
        normMsg
      );
    if (isAskingGapToLeader) {
      if (stGaps.isLeader) {
        const p2Txt =
          advP2 !== null
            ? ` ${stGaps.p2?.nameAvailable && stGaps.p2.name ? stGaps.p2.name : 'O P2'} está a ${formatGapPrecisePt(advP2)} segundos atrás.`
            : '';
        return {
          reply: sanitizeFn(`Tu já és o líder da corrida (P1).${p2Txt}${rcTail}`),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (gapLeader === null) {
        const posLeadPrefix =
          pos > 0
            ? `Estás em P${pos}, mas`
            : 'A tua posição atual está temporariamente indisponível e';
        return {
          reply: sanitizeFn(
            `${posLeadPrefix} o intervalo temporal para o líder não está disponível na telemetria atual.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const leaderName =
        stGaps.leader?.nameAvailable && stGaps.leader.name
          ? ` (${stGaps.leader.name})`
          : '';
      const posLeadActivePrefix =
        pos > 0 ? `Estás em P${pos}, a` : 'Estás a';
      return {
        reply: sanitizeFn(
          `${posLeadActivePrefix} ${formatGapPrecisePt(gapLeader)} segundos do líder${leaderName}.${rcTail}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 1D. Perguntas de identificação ("Quem é o segundo classificado?", "Quem vem atrás?", "Quem é o líder?", "Quem está à frente?", "Qual a posição do Hamilton?")
    if (isAskingOpponentOrStandings) {
      const asksWho =
        /\bquem\b/.test(normMsg) ||
        parsedStandingsTarget !== null;
      const mentionedDrivers = findF1OpponentsMentionedInQuery(
        normMsg,
        stGaps.standings
      );

      // Pergunta por nome de piloto específico (ex.: "Qual é a posição do Hamilton?")
      if (mentionedDrivers.length === 1 && !asksWho) {
        const target = mentionedDrivers[0];
        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: target.carIdx,
          referencedDriverName: target.name,
          referencedPosition: target.carPosition,
          nowMs,
        });
        const gapTxt =
          target.carPosition === 1
            ? 'é o líder da corrida'
            : target.deltaToRaceLeaderSec !== null
            ? `a ${formatGapPrecisePt(target.deltaToRaceLeaderSec)} segundos do líder`
            : 'sem intervalo temporal disponível na telemetria';
        const statusTxt = target.isRetiredOrInactive
          ? ` (${target.driverRaceStatusLabelPt || 'fora de corrida'})`
          : target.isFinished
          ? ' (já terminou a corrida)'
          : target.pitStatus === 1 || target.pitStatus === 2
          ? ' (nas boxes)'
          : target.isLappedRelativeToPlayer
          ? ` (retardatário, ${target.lapsBehindPlayer} ${target.lapsBehindPlayer === 1 ? 'volta' : 'voltas'} atrás)`
          : '';
        return {
          reply: sanitizeFn(
            `${target.name} está em P${target.carPosition}, ${gapTxt}${statusTxt}.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      // RE-24: Se não estava em standings ativos (ex.: piloto inativo ou NC sem carPosition válida),
      // verifica allIdentifiedParticipants para preservar identidade e estado real.
      if (
        mentionedDrivers.length === 0 &&
        !asksWho &&
        stGaps.participantsSummary &&
        stGaps.participantsSummary.allIdentifiedParticipants.length > 0
      ) {
        const partCandidates =
          stGaps.participantsSummary.allIdentifiedParticipants.map((p) => ({
            id: p.carIdx,
            name: p.name || '',
            abbreviation: p.abbreviation || undefined,
            isPlayer: p.isPlayer,
            ref: p,
          }));
        const resolvedNonStanding = resolveF1DriverCandidatesConservatively(
          normMsg,
          partCandidates
        );
        if (resolvedNonStanding.matches.length === 1) {
          const target = resolvedNonStanding.matches[0];
          const posTxt =
            target.carPosition !== null ? ` em P${target.carPosition}` : '';
          return {
            reply: sanitizeFn(
              `${target.name || `Carro #${target.carIdx}`} consta nos participantes da sessão${posTxt} com estado ${target.statusLabelPt}.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
      }

      // Resolver qual posição/adversário foi pedido (HF02: parser unificado P1..P24 + ordinais + distinção ativo/classificado/retirado)
      let targetOpp: F1ResolvedOpponentEntry | null = null;
      let targetRoleLabel = '';
      let requestedPosNum: number | null = null;
      let lastStandingsExtraNote = '';

      const targetSpec =
        parsedStandingsTarget ??
        (isEllipticalBehindDriver
          ? ({ kind: 'behind' } as const)
          : isEllipticalAheadDriver
          ? ({ kind: 'ahead' } as const)
          : null);

      const resolveLastAnchor = (basis: 'last_active' | 'last_classified') => {
        const runningForLast = stGaps.standings.filter(
          (o) => !o.isRetiredOrInactive && !o.isFinished
        );
        const classifiedForLast = stGaps.standings.filter(
          (o) => !o.isRetiredOrInactive
        );
        const retiredStandings = stGaps.standings.filter(
          (o) => o.isRetiredOrInactive
        );
        const lastActive =
          runningForLast.length > 0
            ? runningForLast[runningForLast.length - 1]
            : null;
        const lastClassified =
          classifiedForLast.length > 0
            ? classifiedForLast[classifiedForLast.length - 1]
            : null;
        const chosenLast =
          basis === 'last_classified'
            ? lastClassified ?? lastActive
            : lastActive ?? lastClassified;
        const retiredCount =
          retiredStandings.length > 0
            ? retiredStandings.length
            : stGaps.retiredCarsCount ?? 0;
        return { chosenLast, retiredCount };
      };

      // D3 (HF02-REV01): Consulta explícita de diferença/gap para P1..P24 ou para o último (sem fabricar valores)
      if (
        targetSpec?.kind === 'gap_to_position' ||
        targetSpec?.kind === 'gap_to_last'
      ) {
        let gapTargetOpp: F1ResolvedOpponentEntry | null = null;
        let gapTargetPos: number | null = null;
        if (targetSpec.kind === 'gap_to_position') {
          gapTargetPos = targetSpec.position;
          const matches = stGaps.standings.filter(
            (o) => o.carPosition === targetSpec.position
          );
          if (matches.length > 1) {
            const dupLabels = matches
              .map((o) => (o.nameAvailable && o.name ? o.name : `carro #${o.carIdx}`))
              .join(' e ');
            return {
              reply: sanitizeFn(
                `A posição P${targetSpec.position} surge temporariamente ambígua na telemetria (${dupLabels}). A aguardar estabilização da classificação.${rcTail}`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          gapTargetOpp = matches[0] ?? null;
        } else {
          const { chosenLast } = resolveLastAnchor(targetSpec.basis);
          gapTargetOpp = chosenLast;
          gapTargetPos = chosenLast?.carPosition ?? null;
        }

        if (!gapTargetOpp) {
          return {
            reply: sanitizeFn(
              gapTargetPos !== null
                ? `Não existe nenhum carro ativo registado em P${gapTargetPos} na telemetria atual.${rcTail}`
                : `Não existem dados de classificação suficientes na telemetria atual para calcular essa diferença.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        if (gapTargetOpp.isPlayer) {
          return {
            reply: sanitizeFn(
              `És tu em P${gapTargetOpp.carPosition}.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: gapTargetOpp.carIdx,
          referencedDriverName: gapTargetOpp.name,
          referencedPosition: gapTargetOpp.carPosition,
          nowMs,
        });

        const targetLabel =
          gapTargetOpp.nameAvailable && gapTargetOpp.name
            ? `${gapTargetOpp.name} (P${gapTargetOpp.carPosition})`
            : `P${gapTargetOpp.carPosition}`;

        if (gapTargetOpp.isRetiredOrInactive) {
          return {
            reply: sanitizeFn(
              `${targetLabel} está fora de corrida na telemetria atual, pelo que não existe intervalo temporal em pista.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        if (pos > 0 && gapTargetOpp.carPosition === pos - 1 && gapAhead !== null) {
          return {
            reply: sanitizeFn(
              `${targetLabel} está a ${formatGapPrecisePt(gapAhead)} segundos à tua frente.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        if (pos > 0 && gapTargetOpp.carPosition === pos + 1 && gapBehind !== null) {
          return {
            reply: sanitizeFn(
              `${targetLabel} está a ${formatGapPrecisePt(gapBehind)} segundos atrás de ti.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        if (gapTargetOpp.carPosition === 1 && gapLeader !== null) {
          return {
            reply: sanitizeFn(
              `Estás a ${formatGapPrecisePt(gapLeader)} segundos do líder ${targetLabel}.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        const playerEntry = stGaps.standings.find((o) => o.isPlayer) ?? null;
        if (
          playerEntry &&
          playerEntry.currentLapNum !== null &&
          gapTargetOpp.currentLapNum !== null &&
          playerEntry.currentLapNum !== gapTargetOpp.currentLapNum
        ) {
          const lapDiff = Math.abs(
            playerEntry.currentLapNum - gapTargetOpp.currentLapNum
          );
          const dirTxt =
            gapTargetOpp.currentLapNum > playerEntry.currentLapNum
              ? 'à tua frente'
              : 'atrás de ti';
          return {
            reply: sanitizeFn(
              `${targetLabel} está ${lapDiff} ${lapDiff === 1 ? 'volta' : 'voltas'} ${dirTxt}; os intervalos em segundos não são diretamente comparáveis entre voltas diferentes.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        const playerDelta =
          pos === 1
            ? 0
            : playerEntry?.deltaToRaceLeaderSec ?? gapLeader ?? null;
        const targetDelta =
          gapTargetOpp.carPosition === 1
            ? 0
            : gapTargetOpp.deltaToRaceLeaderSec;
        if (
          playerDelta !== null &&
          targetDelta !== null &&
          Number.isFinite(playerDelta) &&
          Number.isFinite(targetDelta)
        ) {
          const diffSec = Math.abs(targetDelta - playerDelta);
          const dirTxt =
            pos > 0
              ? gapTargetOpp.carPosition < pos
                ? 'à tua frente'
                : 'atrás de ti'
              : targetDelta < playerDelta
              ? 'à tua frente'
              : 'atrás de ti';
          return {
            reply: sanitizeFn(
              `A diferença para ${targetLabel} é de ${formatGapPrecisePt(diffSec)} segundos (${targetLabel} está ${dirTxt}).${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        return {
          reply: sanitizeFn(
            `${targetLabel} está em P${gapTargetOpp.carPosition}, mas o intervalo temporal para essa posição não está disponível na telemetria atual.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }

      if (targetSpec?.kind === 'position') {
        requestedPosNum = targetSpec.position;
        if (requestedPosNum === 1) {
          targetOpp = stGaps.leader;
          targetRoleLabel = 'o líder (P1)';
        } else if (requestedPosNum === 2) {
          targetOpp = stGaps.p2;
          targetRoleLabel = 'o segundo classificado (P2)';
        } else if (requestedPosNum === 3) {
          targetOpp = stGaps.p3;
          targetRoleLabel = 'o terceiro classificado (P3)';
        } else {
          const explicitMatches = stGaps.standings.filter(
            (o) => o.carPosition === requestedPosNum
          );
          targetOpp = explicitMatches.length === 1 ? explicitMatches[0] : null;
          targetRoleLabel = `o P${requestedPosNum}`;
        }
      } else if (targetSpec?.kind === 'relative_to_position') {
        const anchorPos = targetSpec.position;
        const anchorMatches = stGaps.standings.filter(
          (o) => o.carPosition === anchorPos
        );
        if (anchorMatches.length > 1) {
          const dupLabels = anchorMatches
            .map((o) => (o.nameAvailable && o.name ? o.name : `carro #${o.carIdx}`))
            .join(' e ');
          return {
            reply: sanitizeFn(
              `A posição de referência P${anchorPos} surge temporariamente ambígua na telemetria (${dupLabels}). A aguardar estabilização da classificação.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (targetSpec.direction === 'ahead' && anchorPos <= 1) {
          return {
            reply: sanitizeFn(
              `O P1 já é o líder da corrida; não existe nenhum carro à frente de P1 na classificação.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        const resolvedPos =
          targetSpec.direction === 'ahead' ? anchorPos - 1 : anchorPos + 1;
        if (resolvedPos < 1 || resolvedPos > 24) {
          return {
            reply: sanitizeFn(
              `Não existe nenhuma posição ${targetSpec.direction === 'ahead' ? 'à frente' : 'atrás'} de P${anchorPos} na grelha.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        requestedPosNum = resolvedPos;
        const relMatches = stGaps.standings.filter(
          (o) => o.carPosition === resolvedPos
        );
        if (relMatches.length === 0) {
          return {
            reply: sanitizeFn(
              targetSpec.direction === 'behind'
                ? `Não existe nenhum carro registado atrás de P${anchorPos} (P${resolvedPos}) na classificação atual.${rcTail}`
                : `Não existe nenhum carro registado à frente de P${anchorPos} (P${resolvedPos}) na telemetria atual.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        targetOpp = relMatches.length === 1 ? relMatches[0] : null;
        targetRoleLabel =
          targetSpec.direction === 'ahead'
            ? `o piloto à frente de P${anchorPos} (P${resolvedPos})`
            : `o piloto atrás de P${anchorPos} (P${resolvedPos})`;
      } else if (targetSpec?.kind === 'relative_to_last') {
        const { chosenLast } = resolveLastAnchor(targetSpec.basis);
        if (!chosenLast) {
          return {
            reply: sanitizeFn(
              `Não existem dados de classificação suficientes na telemetria atual para identificar o último piloto.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (targetSpec.direction === 'ahead' && chosenLast.carPosition <= 1) {
          return {
            reply: sanitizeFn(
              `Só existe um carro classificado (P1); não há nenhum piloto à frente do último.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        const resolvedPos =
          targetSpec.direction === 'ahead'
            ? chosenLast.carPosition - 1
            : chosenLast.carPosition + 1;
        requestedPosNum = resolvedPos;
        const relMatches = stGaps.standings.filter(
          (o) => o.carPosition === resolvedPos
        );
        if (relMatches.length === 0) {
          return {
            reply: sanitizeFn(
              `Não existe nenhum piloto ${targetSpec.direction === 'ahead' ? 'à frente' : 'atrás'} do último (P${chosenLast.carPosition}) na classificação atual.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        targetOpp = relMatches.length === 1 ? relMatches[0] : null;
        targetRoleLabel =
          targetSpec.direction === 'ahead'
            ? `o piloto à frente do último (P${resolvedPos})`
            : `o piloto atrás do último (P${resolvedPos})`;
      } else if (targetSpec?.kind === 'behind') {
        if (pos <= 0) {
          return {
            reply: sanitizeFn(
              `A nossa posição na classificação está temporariamente indisponível na telemetria, pelo que não é possível identificar o carro atrás neste momento.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (stGaps.isLastPlace) {
          return {
            reply: sanitizeFn(
              `Estás na última posição ativa (P${pos}); não há nenhum adversário atrás de ti na classificação.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        requestedPosNum = pos + 1;
        targetOpp = stGaps.carBehindByPosition;
        targetRoleLabel = `o carro atrás de nós (P${pos + 1})`;
      } else if (targetSpec?.kind === 'ahead') {
        if (pos <= 0) {
          return {
            reply: sanitizeFn(
              `A nossa posição na classificação está temporariamente indisponível na telemetria, pelo que não é possível identificar o carro à frente neste momento.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (stGaps.isLeader) {
          const lappedNote = stGaps.nearbyLappedCarAhead
            ? ` O carro fisicamente à frente (${formatOppName(stGaps.nearbyLappedCarAhead)}) é um retardatário com ${stGaps.nearbyLappedCarAhead.lapsBehindPlayer} ${stGaps.nearbyLappedCarAhead.lapsBehindPlayer === 1 ? 'volta' : 'voltas'} de atraso, não o adversário pela posição.`
            : '';
          return {
            reply: sanitizeFn(
              `Estás em P1, não tens nenhum adversário à frente pela posição de corrida.${lappedNote}${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        requestedPosNum = pos - 1;
        targetOpp = stGaps.carAheadByPosition;
        targetRoleLabel = `o carro à nossa frente (P${pos - 1})`;
      } else if (targetSpec?.kind === 'direct_rival') {
        if (pos <= 0) {
          return {
            reply: sanitizeFn(
              `A nossa posição na classificação está temporariamente indisponível na telemetria, pelo que não é possível identificar o adversário direto neste momento.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        if (stGaps.isLeader) {
          requestedPosNum = 2;
          targetOpp = stGaps.p2;
          targetRoleLabel = 'o teu adversário direto (P2)';
        } else {
          requestedPosNum = pos - 1;
          targetOpp = stGaps.carAheadByPosition;
          targetRoleLabel = `o teu adversário direto (P${pos - 1})`;
        }
      } else if (
        targetSpec?.kind === 'last_active' ||
        targetSpec?.kind === 'last_classified'
      ) {
        const { chosenLast, retiredCount } = resolveLastAnchor(targetSpec.kind);
        targetOpp = chosenLast;
        requestedPosNum = chosenLast?.carPosition ?? null;
        targetRoleLabel = chosenLast
          ? targetSpec.kind === 'last_classified'
            ? `o último classificado (P${chosenLast.carPosition})`
            : `o último piloto ativo (P${chosenLast.carPosition})`
          : targetSpec.kind === 'last_classified'
          ? 'o último classificado'
          : 'o último piloto ativo';
        if (chosenLast && retiredCount > 0) {
          lastStandingsExtraNote =
            retiredCount === 1
              ? ' (há ainda 1 piloto retirado/fora de corrida na sessão)'
              : ` (há ainda ${retiredCount} pilotos retirados/fora de corrida na sessão)`;
        }
      }

      if (targetOpp) {
        if (targetOpp.isPlayer) {
          const extraP2 =
            targetOpp.carPosition === 1 && advP2 !== null
              ? ` Tens ${formatGapPrecisePt(advP2)} segundos de vantagem sobre ${formatOppName(stGaps.p2, 2)}.`
              : '';
          return {
            reply: sanitizeFn(
              `És tu em P${targetOpp.carPosition}.${extraP2}${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: targetOpp.carIdx,
          referencedDriverName: targetOpp.name,
          referencedPosition: targetOpp.carPosition,
          nowMs,
        });

        const gapDetailSec =
          targetOpp.carPosition === pos + 1 && gapBehind !== null
            ? gapBehind
            : targetOpp.carPosition === pos - 1 && gapAhead !== null
            ? gapAhead
            : targetOpp.deltaToRaceLeaderSec;
        const gapPhrase =
          targetOpp.carPosition === 1
            ? 'na liderança'
            : gapDetailSec !== null
            ? targetOpp.carPosition === pos + 1
              ? `a ${formatGapPrecisePt(gapDetailSec)} segundos atrás de nós`
              : targetOpp.carPosition === pos - 1
              ? `a ${formatGapPrecisePt(gapDetailSec)} segundos à nossa frente`
              : `a ${formatGapPrecisePt(gapDetailSec)} segundos do líder`
            : 'sem intervalo temporal disponível na telemetria';

        // E03 / B10: Nome indisponível na telemetria UDP -> NUNCA inventar nome; usar fallback de visão controlado quando o utilizador pergunta "Quem..."
        if (!targetOpp.nameAvailable || !targetOpp.name) {
          if (asksWho) {
            const roleGenitive = targetRoleLabel.startsWith('o ')
              ? `do ${targetRoleLabel.slice(2)}`
              : targetRoleLabel.startsWith('a ')
              ? `da ${targetRoleLabel.slice(2)}`
              : `de ${targetRoleLabel}`;
            return {
              reply: sanitizeFn(
                `Na telemetria UDP o nome ${roleGenitive} não está disponível (${gapPhrase}). Vou verificar no ecrã.`
              ),
              functionCalls: [
                {
                  name: 'analisarTelaWindows',
                  args: {
                    pergunta: `Verifica exclusivamente na tabela de classificação do jogo quem está em P${targetOpp.carPosition} e responde de forma curta em PT-PT.`,
                  },
                },
              ],
              searchSources: [],
            };
          }
          return {
            reply: sanitizeFn(
              `${targetRoleLabel} tem o nome indisponível na telemetria UDP e encontra-se ${gapPhrase}.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }

        // E02 / B08: Nome disponível via UDP -> responder diretamente SEM chamar analisarTelaWindows!
        const statusSuffix = targetOpp.isRetiredOrInactive
          ? ' (fora de corrida)'
          : targetOpp.pitStatus === 1 || targetOpp.pitStatus === 2
          ? ' (nas boxes)'
          : '';
        return {
          reply: sanitizeFn(
            `${targetOpp.name} está em P${targetOpp.carPosition}, ${gapPhrase}${statusSuffix}${lastStandingsExtraNote}.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }

      if (requestedPosNum !== null) {
        const dupAtPos = stGaps.standings.filter(
          (o) => o.carPosition === requestedPosNum
        );
        if (dupAtPos.length > 1) {
          const dupLabels = dupAtPos
            .map((o) => (o.nameAvailable && o.name ? o.name : `carro #${o.carIdx}`))
            .join(' e ');
          return {
            reply: sanitizeFn(
              `A posição P${requestedPosNum} surge temporariamente ambígua na telemetria (${dupLabels}). A aguardar estabilização da classificação.${rcTail}`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
        return {
          reply: sanitizeFn(
            `Não existe nenhum carro ativo registado em P${requestedPosNum} na telemetria atual.${rcTail}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }

    // 1E. Gaps padrão (Frente / Trás / Ambos) com rigor semântico (NUNCA confundir ausente com 0!)
    const trendPhrase =
      gapAhead !== null
        ? buildPaceTrendPhraseAhead(f1TelemetryState.paceDeltaAheadSec, gapAhead)
        : '';
    const aheadOpp = stGaps.carAheadByPosition;
    const behindOpp = stGaps.carBehindByPosition;
    const aheadOppLabel =
      aheadOpp && aheadOpp.nameAvailable && aheadOpp.name
        ? `${aheadOpp.name} (P${aheadOpp.carPosition})`
        : pos > 1
        ? `P${pos - 1}`
        : 'o carro da frente';
    const behindOppLabel =
      behindOpp && behindOpp.nameAvailable && behindOpp.name
        ? `${behindOpp.name} (P${behindOpp.carPosition})`
        : pos >= 1
        ? `P${pos + 1}`
        : 'o carro de trás';

    if (!combatAuthorized) {
      if (isAskingGapBehind && !isAskingGapAhead) {
        if (behindOpp) {
          recordF1ConversationContext({
            userKey,
            topic: 'opponent',
            referencedCarIdx: behindOpp.carIdx,
            referencedDriverName: behindOpp.name,
            referencedPosition: behindOpp.carPosition,
            nowMs,
          });
        }
        const behindNeutral = stGaps.isLastPlace
          ? `Estás na última posição ativa (P${pos}), sem carros atrás.`
          : gapBehind !== null
          ? `${behindOppLabel} está a ${formatGapPrecisePt(gapBehind)} segundos atrás.`
          : `O intervalo para ${behindOppLabel} não está disponível na telemetria.`;
        return {
          reply: sanitizeFn(`${behindNeutral} ${rcNeutralSuffix}`),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (isAskingGapAhead && !isAskingGapBehind) {
        if (aheadOpp) {
          recordF1ConversationContext({
            userKey,
            topic: 'opponent',
            referencedCarIdx: aheadOpp.carIdx,
            referencedDriverName: aheadOpp.name,
            referencedPosition: aheadOpp.carPosition,
            nowMs,
          });
        }
        const aheadNeutral = stGaps.isLeader
          ? `Estamos em P1, sem carro à frente por posição.${advP2 !== null ? ` ${behindOppLabel} está a ${formatGapPrecisePt(advP2)} segundos atrás.` : ''}`
          : gapAhead !== null
          ? `${aheadOppLabel} está a ${formatGapPrecisePt(gapAhead)} segundos à frente.`
          : `O intervalo para ${aheadOppLabel} não está disponível na telemetria.`;
        return {
          reply: sanitizeFn(`${aheadNeutral} ${rcNeutralSuffix}`),
          functionCalls: [],
          searchSources: [],
        };
      }
      const aheadBoth = stGaps.isLeader
        ? 'Em P1, sem carro à frente por posição.'
        : gapAhead !== null
        ? `Frente (${aheadOppLabel}) a ${formatGapPrecisePt(gapAhead)}s.`
        : 'Intervalo da frente indisponível.';
      const behindBoth = stGaps.isLastPlace
        ? ' Última posição, sem carros atrás.'
        : gapBehind !== null
        ? ` Trás (${behindOppLabel}) a ${formatGapPrecisePt(gapBehind)}s.`
        : ' Intervalo de trás indisponível.';
      const leaderBoth =
        !stGaps.isLeader && gapLeader !== null
          ? ` Líder a ${formatGapPrecisePt(gapLeader)}s.`
          : '';
      return {
        reply: sanitizeFn(`${aheadBoth}${behindBoth}${leaderBoth} ${rcNeutralSuffix}`),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingGapBehind && !isAskingGapAhead) {
      if (stGaps.isLastPlace) {
        return {
          reply: sanitizeFn(
            `Estás na última posição ativa (P${pos}); não há nenhum carro atrás de ti na classificação.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (behindOpp) {
        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: behindOpp.carIdx,
          referencedDriverName: behindOpp.name,
          referencedPosition: behindOpp.carPosition,
          nowMs,
        });
      }
      if (gapBehind === null) {
        return {
          reply: sanitizeFn(
            `O intervalo temporal para ${behindOppLabel} não está disponível neste momento na telemetria.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const bStr = formatGapPrecisePt(gapBehind);
      if (gapBehind <= 1.0) {
        const defendLines = [
          `Atenção, ${behindOppLabel} está a ${bStr} segundos atrás. Protege a linha interna.`,
          hasFreshErsBattery
            ? `${behindOppLabel} colado a ${bStr} segundos. Usa a bateria na saída de curva para defender.`
            : `${behindOppLabel} colado a ${bStr} segundos. Prepara a defesa na saída de curva.`,
        ];
        return {
          reply: sanitizeFn(pickRadioVariant('gap_behind_defend', defendLines)),
          functionCalls: [],
          searchSources: [],
        };
      }
      const calmBehindLines = [
        `${behindOppLabel} vem a ${bStr} segundos atrás, fora da zona de ataque. Margem confortável.`,
        `Gap para ${behindOppLabel} em ${bStr} segundos. Margem segura, mantém a tua linha.`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('gap_behind_calm', calmBehindLines)),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (isAskingGapAhead && !isAskingGapBehind) {
      if (stGaps.isLeader) {
        const lappedNote = stGaps.nearbyLappedCarAhead
          ? ` Atenção ao retardatário ${formatOppName(stGaps.nearbyLappedCarAhead)} fisicamente à frente (volta de atraso).`
          : '';
        const p2Note =
          advP2 !== null
            ? ` ${behindOppLabel} está a ${formatGapPrecisePt(advP2)} segundos atrás.`
            : '';
        return {
          reply: sanitizeFn(
            `Estás em P1 — não há carro à frente pela posição de corrida.${p2Note}${lappedNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (aheadOpp) {
        recordF1ConversationContext({
          userKey,
          topic: 'opponent',
          referencedCarIdx: aheadOpp.carIdx,
          referencedDriverName: aheadOpp.name,
          referencedPosition: aheadOpp.carPosition,
          nowMs,
        });
      }
      if (gapAhead === null) {
        return {
          reply: sanitizeFn(
            `O intervalo temporal para ${aheadOppLabel} não está disponível neste momento na telemetria.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const aStr = formatGapPrecisePt(gapAhead);
      if (gapAhead <= 1.2) {
        const pushReply =
          drsState === 'active'
            ? pickRadioVariant('gap_ahead_push_active', [
                `${aheadOppLabel} a apenas ${aStr} segundos. DRS aberto, aproveita a reta.`,
                `Gap em ${aStr} segundos para ${aheadOppLabel}. DRS ativo, mantém a pressão na reta.`,
              ])
            : drsState === 'available'
            ? pickRadioVariant('gap_ahead_push_available', [
                `${aheadOppLabel} a apenas ${aStr} segundos. DRS disponível nesta zona, prepara o ataque.`,
                `Gap em ${aStr} segundos para ${aheadOppLabel}. Prepara o ataque com DRS.`,
              ])
            : pickRadioVariant('gap_ahead_push_none', [
                `${aheadOppLabel} a apenas ${aStr} segundos. Prepara a saída de curva para atacar.`,
                `Gap em ${aStr} segundos para ${aheadOppLabel}. Zona de ataque,${isF1CarStatusFieldFresh('ersBatteryPct', nowMs) && f1TelemetryState.ersBatteryPct >= 25 ? ' usa a bateria na reta.' : ' aproveita o cone de aspiração.'}`,
              ]);
        return {
          reply: sanitizeFn(pushReply),
          functionCalls: [],
          searchSources: [],
        };
      }
      const leaderClause =
        gapLeader !== null && pos > 2
          ? ` Líder a ${formatGapPrecisePt(gapLeader)}s.`
          : '';
      const normalAheadLines = [
        `${aheadOppLabel} está a ${aStr} segundos à frente.${leaderClause} ${trendPhrase}`.trim(),
        `Gap para ${aheadOppLabel} em ${aStr} segundos.${leaderClause} ${trendPhrase} Mantém a consistência.`.trim(),
      ];
      return {
        reply: sanitizeFn(
          pickRadioVariant('gap_ahead_normal', normalAheadLines)
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // Ambos os gaps (distinguindo rigorosamente líder, frente e trás — B05, B06, B07)
    recordF1ConversationContext({ userKey, topic: 'gap', nowMs });
    const aheadPart = stGaps.isLeader
      ? 'Estás em P1 (gap ao líder 0s, sem carro à frente por posição).'
      : gapAhead !== null
      ? `Frente (${aheadOppLabel}) a ${formatGapPrecisePt(gapAhead)}s.`
      : `Intervalo para ${aheadOppLabel} indisponível.`;
    const behindPart = stGaps.isLastPlace
      ? ' Última posição, sem carros atrás.'
      : gapBehind !== null
      ? gapBehind <= 1.0
        ? ` Atenção atrás: ${behindOppLabel} a ${formatGapPrecisePt(gapBehind)}s.`
        : ` Trás (${behindOppLabel}) a ${formatGapPrecisePt(gapBehind)}s.`
      : ` Intervalo para ${behindOppLabel} indisponível.`;
    const leaderPart =
      !stGaps.isLeader && gapLeader !== null
        ? ` Líder a ${formatGapPrecisePt(gapLeader)}s.`
        : !stGaps.isLeader
        ? ' Distância ao líder indisponível.'
        : '';
    return {
      reply: sanitizeFn(`${aheadPart}${behindPart}${leaderPart}`),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 2. RECOMENDAÇÃO DE PARAGEM NA BOX / ESTRATÉGIA — UNIFICADA (STARK RACE CONTROL HF01)
  if (isAskingPitStrategy) {
    const formatFlashbackScopePt = (opts: {
      lap: boolean;
      race: boolean;
      damage: boolean;
    }): string => {
      const parts: string[] = [];
      if (opts.lap) parts.push('voltas');
      if (opts.race) parts.push('direção de corrida');
      if (opts.damage) parts.push('integridade do carro');
      if (parts.length === 0) return 'telemetria do carro';
      if (parts.length === 1) return parts[0];
      if (parts.length === 2) return `${parts[0]} e ${parts[1]}`;
      return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
    };

    // B4/D6: Nunca reutilizar danos pré-Flashback invalidados; identificar apenas os domínios efetivamente invalidados
    // e preservar menção factual de penalização obrigatória se LapData já estiver fresco pós-Flashback.
    if (f1TelemetryState.carDamageInvalidatedByFlashback) {
      const scopePt = formatFlashbackScopePt({
        lap: f1TelemetryState.lapDataInvalidatedByFlashback,
        race: f1TelemetryState.raceStateInvalidatedByFlashback,
        damage: true,
      });
      const hasFreshPostFbLap =
        !f1TelemetryState.lapDataInvalidatedByFlashback &&
        isF1PacketCategoryFresh(
          'lap',
          nowMs,
          F1_RACE_CONTROL_LAP_MAX_AGE_MS,
          f1TelemetryState
        );
      const postFbPenLabelPt =
        hasFreshPostFbLap && f1TelemetryState.playerPenaltiesAvailable
          ? formatPendingStopPenaltyLabelPt(
              f1TelemetryState.playerUnservedDriveThroughPens,
              f1TelemetryState.playerUnservedStopGoPens,
              f1TelemetryState.playerPitStopShouldServePen
            )
          : null;
      if (postFbPenLabelPt) {
        return {
          reply: sanitizeFn(
            `Atenção: os dados frescos de voltas já indicam ${postFbPenLabelPt} pendente, mas ainda estou a aguardar dados atualizados de ${scopePt} após o Flashback para avaliar completamente a paragem na box.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          `Estou a aguardar dados atualizados de ${scopePt} após o Flashback para avaliar a paragem na box.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const rcIntel = evaluateF1RaceControlIntelligenceForState(
      f1TelemetryState,
      nowMs
    );

    // 0. Falha terminal de motor (nunca reparável nas boxes; prevalece em qualquer regime de pista com CarDamage fresco e válido)
    if (hasFreshDamage && f1TelemetryState.hasCarDamagePacket) {
      if (f1TelemetryState.engineBlown === 1) {
        return {
          reply: sanitizeFn(
            'Falha terminal confirmada: o motor partiu. Não forces o ritmo; leva o carro em segurança para fora da trajetória e segue as instruções da direção de corrida.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (f1TelemetryState.engineSeized === 1) {
        return {
          reply: sanitizeFn(
            'Falha terminal confirmada: o motor gripou. Não forces o ritmo; imobiliza o carro em zona segura e segue as instruções da direção de corrida.'
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
    }

    // B4/D6: Se LapData ainda está invalidado após Flashback mas CarDamage já é fresco e válido com risco crítico,
    // preservar aviso factual crítico identificando apenas os domínios efetivamente em reconciliação.
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      const scopePt = formatFlashbackScopePt({
        lap: true,
        race: f1TelemetryState.raceStateInvalidatedByFlashback,
        damage: false,
      });
      const postFbDamageUsable = hasFreshDamage && f1TelemetryState.hasCarDamagePacket;
      const postFbFrontWingMax = postFbDamageUsable
        ? Math.max(
            f1TelemetryState.frontLeftWingDamage,
            f1TelemetryState.frontRightWingDamage
          )
        : 0;
      const postFbTyreDmgMax = postFbDamageUsable
        ? Math.max(
            f1TelemetryState.tyresDamage.fl,
            f1TelemetryState.tyresDamage.fr,
            f1TelemetryState.tyresDamage.rl,
            f1TelemetryState.tyresDamage.rr
          )
        : 0;
      const postFbWear = postFbDamageUsable ? f1TelemetryState.maxTyreWear : 0;
      const hasPostFbCriticalRepairable =
        postFbDamageUsable &&
        (postFbTyreDmgMax >= 90 ||
          postFbFrontWingMax >= 25 ||
          postFbWear >= 72 ||
          mechSafety.pitUrgent ||
          mechSafety.hasRepairableCriticalIssue);
      if (hasPostFbCriticalRepairable) {
        const critParts: string[] = [];
        if (mechSafety.repairableIssuesPt.length > 0) {
          critParts.push(`danos reparáveis (${mechSafety.repairableIssuesPt.join(', ')})`);
        }
        critParts.push(`desgaste de pneus em ${postFbWear}%`);
        return {
          reply: sanitizeFn(
            `Os dados de ${scopePt} ainda estão em reconciliação após o Flashback, mas a telemetria fresca do carro confirma risco crítico (${critParts.join('; ')}). Reduz o ritmo e avalia parar nas boxes apenas se for seguro e permitido segundo as indicações oficiais do jogo.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          `Estou a aguardar dados atualizados de ${scopePt} após o Flashback para avaliar a paragem na box.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 1. Neutralização ou transição ativa (FULL_SAFETY_CAR, VIRTUAL_SAFETY_CAR, VSC_ENDING, SC_RETURNING, RESTART_PENDING):
    // Decisão canónica única partilhada com INT-05 e INT-06 para perguntas genéricas e explícitas de SC/VSC.
    if (rcIntel.neutralizationPit.applicable) {
      return {
        reply: sanitizeFn(rcIntel.neutralizationPit.summaryPt),
        functionCalls: [],
        searchSources: [],
      };
    }

    const hasFreshLapOperational = isF1PacketCategoryFresh(
      'lap',
      nowMs,
      F1_RACE_CONTROL_LAP_MAX_AGE_MS,
      f1TelemetryState
    );
    const hasPendingBoxPenalty =
      hasFreshLapOperational &&
      !f1TelemetryState.lapDataInvalidatedByFlashback &&
      f1TelemetryState.playerPenaltiesAvailable &&
      ((f1TelemetryState.playerUnservedDriveThroughPens ?? 0) > 0 ||
        (f1TelemetryState.playerUnservedStopGoPens ?? 0) > 0 ||
        f1TelemetryState.playerPitStopShouldServePen === 1);

    const pendingStopPenLabelPt = hasPendingBoxPenalty
      ? formatPendingStopPenaltyLabelPt(
          f1TelemetryState.playerUnservedDriveThroughPens,
          f1TelemetryState.playerUnservedStopGoPens,
          f1TelemetryState.playerPitStopShouldServePen
        )
      : null;

    // DEF-07: Avaliação individualizada de danos nos pneus, aerodinâmica, travões, motor e caixa
    const resolveMostDamagedWheel = (
      four: F1TyresFour
    ): { maxPct: number; labelPt: string } => {
      const wheelList = [
        { pct: four.fl, labelPt: 'dianteiro esquerdo' },
        { pct: four.fr, labelPt: 'dianteiro direito' },
        { pct: four.rl, labelPt: 'traseiro esquerdo' },
        { pct: four.rr, labelPt: 'traseiro direito' },
      ];
      wheelList.sort((a, b) => b.pct - a.pct);
      return { maxPct: wheelList[0].pct, labelPt: wheelList[0].labelPt };
    };

    const damageUsable = hasFreshDamage && f1TelemetryState.hasCarDamagePacket;
    const frontWingMax = damageUsable
      ? Math.max(
          f1TelemetryState.frontLeftWingDamage,
          f1TelemetryState.frontRightWingDamage
        )
      : 0;
    const maxAeroDmg = damageUsable
      ? Math.max(
          frontWingMax,
          f1TelemetryState.rearWingDamage,
          f1TelemetryState.floorDamage,
          f1TelemetryState.diffuserDamage,
          f1TelemetryState.sidepodDamage
        )
      : 0;
    const tyreDmgInfo = damageUsable
      ? resolveMostDamagedWheel(f1TelemetryState.tyresDamage)
      : { maxPct: 0, labelPt: 'pneu' };
    const brakeDmgInfo = damageUsable
      ? resolveMostDamagedWheel(f1TelemetryState.brakesDamage)
      : { maxPct: 0, labelPt: 'travão' };
    const engineDmg = damageUsable ? f1TelemetryState.engineDamage : 0;
    const gearboxDmg = damageUsable ? f1TelemetryState.gearBoxDamage : 0;
    const wear = damageUsable ? f1TelemetryState.maxTyreWear : 0;
    const compoundLabel =
      isF1CarStatusFieldFresh('visualTyreCompound', nowMs) &&
      f1TelemetryState.visualTyreLabelPt
        ? f1TelemetryState.visualTyreLabelPt
        : 'atual';
    const wornLabel =
      f1TelemetryState.mostWornTyreLabelPt || 'pneu mais exigido';

    const buildFactualPitFactors = (): string[] => {
      const list: string[] = [];
      if (damageUsable && mechSafety.repairableIssuesPt.length > 0) {
        list.push(`danos reparáveis (${mechSafety.repairableIssuesPt.join(', ')})`);
      }
      if (damageUsable && mechSafety.nonRepairableIssuesPt.length > 0) {
        list.push(
          `danos não reparáveis nas boxes (${mechSafety.nonRepairableIssuesPt.join(', ')})`
        );
      }
      if (damageUsable) {
        list.push(`pneu ${compoundLabel} com ${wear}% de desgaste`);
      }
      if (hasPendingBoxPenalty && pendingStopPenLabelPt) {
        list.push(`penalização obrigatória nas boxes pendente (${pendingStopPenLabelPt})`);
      } else if (
        hasFreshLapOperational &&
        f1TelemetryState.playerPenaltiesAvailable &&
        (f1TelemetryState.playerPenaltiesSec ?? 0) > 0
      ) {
        list.push(`penalização temporal de ${f1TelemetryState.playerPenaltiesSec}s`);
      }
      return list;
    };

    // 2. Bandeira vermelha: nunca ordenar entrada estratégica; preservar alertas factuais críticos e penalizações frescas (D3)
    if (rcIntel.canonicalState === 'RED_FLAG') {
      const redPenNote =
        hasPendingBoxPenalty && pendingStopPenLabelPt
          ? ` Nota: consta também ${pendingStopPenLabelPt} pendente nos dados frescos; aguarda as indicações oficiais da direção de corrida.`
          : '';
      if (damageUsable && tyreDmgInfo.maxPct >= 90) {
        return {
          reply: sanitizeFn(
            `Atenção crítica no pneu ${tyreDmgInfo.labelPt}: ${tyreDmgInfo.maxPct}% de dano estrutural (possível furo), apesar de ${wear}% de desgaste. A corrida está suspensa por bandeira vermelha; segue as instruções da direção de corrida.${redPenNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (damageUsable && tyreDmgInfo.maxPct >= 20) {
        return {
          reply: sanitizeFn(
            `Temos dano parcial significativo de ${tyreDmgInfo.maxPct}% no pneu ${tyreDmgInfo.labelPt} (desgaste em ${wear}%). A corrida está suspensa por bandeira vermelha; segue as instruções oficiais.${redPenNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (damageUsable && (maxAeroDmg >= 25 || wear >= 65)) {
        const reason =
          frontWingMax >= 25
            ? `dano grave de ${frontWingMax}% na asa dianteira`
            : maxAeroDmg >= 25
            ? `dano aerodinâmico estrutural de ${maxAeroDmg}%`
            : `${wear}% de desgaste no ${wornLabel}`;
        return {
          reply: sanitizeFn(
            `Temos ${reason}. A corrida está suspensa por bandeira vermelha; segue as instruções da direção de corrida.${redPenNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const redFactors = buildFactualPitFactors();
      const redDetails =
        redFactors.length > 0 ? ` Dados confirmados: ${redFactors.join('; ')}.` : '';
      return {
        reply: sanitizeFn(
          `A corrida está suspensa por bandeira vermelha.${redDetails} Respeita as instruções oficiais da direção de corrida.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 3. Race Control UNKNOWN ou contraditório (inclui sessão expirada entre 4,5s e 12s, contradição SCAR e Flashback na direção de corrida):
    // Nunca usar safetyCarStatus expirado nem inventar SC/VSC, retorno a GREEN ou abertura das boxes.
    // D1: Preservar cumulativamente penalizações frescas, danos reparáveis, danos não reparáveis e desgaste de pneus.
    if (rcIntel.canonicalState === 'UNKNOWN') {
      const unknownReasonPt =
        rcIntel.unknownReason === 'scar_contradiction'
          ? 'contradição ou transição de direção de corrida ainda em reconciliação'
          : rcIntel.unknownReason === 'flashback_invalidation'
          ? 'Flashback recente ainda em reconciliação na direção de corrida'
          : rcIntel.unknownReason === 'session_stale_or_missing'
          ? 'dados de sessão e direção de corrida expirados'
          : rcIntel.unknownReason === 'lap_stale_or_missing'
          ? 'dados de volta e posição nas boxes desatualizados'
          : rcIntel.unknownReason === 'car_status_stale_or_missing'
          ? 'dados de bandeiras do carro desatualizados'
          : 'estado da direção de corrida ainda por confirmar';
      const factualList = buildFactualPitFactors();
      const hasCriticalRepairable =
        damageUsable &&
        (tyreDmgInfo.maxPct >= 90 ||
          frontWingMax >= 25 ||
          wear >= 72 ||
          mechSafety.pitUrgent ||
          mechSafety.hasRepairableCriticalIssue);

      if (hasCriticalRepairable) {
        return {
          reply: sanitizeFn(
            `O estado da direção de corrida está por confirmar (${unknownReasonPt}), pelo que não posso confirmar o regime de pista nem abertura da via das boxes. Contudo, os dados atuais do carro confirmam risco crítico (${factualList.join('; ')}): reduz o ritmo e avalia parar nas boxes apenas se for seguro e permitido segundo as indicações oficiais do jogo.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const nonRepNote =
        damageUsable && mechSafety.nonRepairableIssuesPt.length > 0
          ? ` Nota: parar nas boxes não resolve os danos não reparáveis detetados (${mechSafety.nonRepairableIssuesPt.join(', ')}).`
          : '';
      const factualNote =
        factualList.length > 0
          ? ` Dados atuais do carro: ${factualList.join('; ')}.`
          : '';
      return {
        reply: sanitizeFn(
          `O estado da direção de corrida está por confirmar (${unknownReasonPt}), pelo que não devo recomendar uma paragem de oportunidade sem confirmar o regime de pista nem a abertura das boxes.${factualNote}${nonRepNote} Mantém prudência e segue as indicações oficiais do jogo.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const noActiveNeutralizationPrefix = isAskingNeutralizationPit
      ? `Não há Safety Car nem Safety Car Virtual ativo neste momento (${rcIntel.labelPt}). `
      : '';

    const hasUrgentRepairableRisk =
      damageUsable &&
      (tyreDmgInfo.maxPct >= 90 ||
        frontWingMax >= 25 ||
        wear >= 72 ||
        mechSafety.pitUrgent ||
        mechSafety.hasRepairableCriticalIssue);

    // 4. Estado operacional da via das boxes (entrada, área das boxes, saída/out-lap, ou obsoleto/desconhecido)
    const pitPresence = evaluatePitLanePresenceGuidance({
      pitStatusFresh: hasFreshLapOperational,
      pitStatus: hasFreshLapOperational ? f1TelemetryState.pitStatus : null,
      driverStatus: hasFreshLapOperational ? facts.session.driverStatusRaw : null,
      contextSuffixPt: '',
      factorsPt: buildFactualPitFactors(),
      hasUrgentRepairableRisk,
      hasPendingStopPen: hasPendingBoxPenalty,
      pendingStopPenLabelPt,
      isNeutralization: false,
    });
    if (pitPresence.handled) {
      return {
        reply: sanitizeFn(`${noActiveNeutralizationPrefix}${pitPresence.summaryPt}`),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 5. Verificação de disponibilidade e frescura dos dados de danos/desgaste (fora de neutralização)
    // B3: Uma penalização obrigatória confirmada por LapData fresco nunca desaparece quando CarDamage está ausente ou expirado.
    if (!f1TelemetryState.hasCarDamagePacket || !hasFreshDamage) {
      const damageMissingReasonPt = !f1TelemetryState.hasCarDamagePacket
        ? 'ainda não recebi os dados de desgaste dos pneus e danos do carro'
        : 'os dados de desgaste dos pneus e danos do carro estão desatualizados';
      if (hasPendingBoxPenalty) {
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Temos ${pendingStopPenLabelPt || 'penalização obrigatória pendente nas boxes'} confirmada nos dados frescos de voltas, embora ${damageMissingReasonPt} (não posso confirmar o estado mecânico nem dos pneus). Avalia cumprir a paragem nas boxes em segurança conforme as indicações oficiais do jogo.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (!f1TelemetryState.hasCarDamagePacket) {
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Ainda não recebi os dados de desgaste dos pneus e danos do carro para avaliar a janela de box.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Os dados de desgaste e danos do carro estão desatualizados. A aguardar telemetria atual para avaliar a paragem na box.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (hasPendingBoxPenalty) {
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Temos ${pendingStopPenLabelPt || 'penalização obrigatória'} pendente nas boxes. Avalia entrar na box nesta volta em segurança conforme as indicações oficiais do jogo.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 6. Dano crítico no pneu (>= 90%, ex.: 100% / possível furo) — nunca classificar como saudável mesmo com desgaste baixo
    if (tyreDmgInfo.maxPct >= 90) {
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Atenção crítica no pneu ${tyreDmgInfo.labelPt}: ${tyreDmgInfo.maxPct}% de dano estrutural (possível furo), apesar de ${wear}% de desgaste. Reduz de imediato o ritmo e avalia a entrada nas boxes assim que for seguro e permitido no jogo.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 7. Dano parcial significativo no pneu (20%..89% — sem classificar como furo confirmado)
    if (tyreDmgInfo.maxPct >= 20) {
      const partialAdvice =
        tyreDmgInfo.maxPct >= 50
          ? 'Não há confirmação de furo, mas o dano é crítico; reduz o ritmo e avalia a entrada nas boxes.'
          : 'Não há confirmação de furo; evita os corretores e monitorizamos a evolução antes de decidir a box.';
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Temos dano parcial significativo de ${tyreDmgInfo.maxPct}% no pneu ${tyreDmgInfo.labelPt} (desgaste em ${wear}%). ${partialAdvice}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // D4: Preservar informação de danos reparáveis ligeiros/degradados quando coexistem com danos não reparáveis sob GREEN
    const coexistRepairableIssuesPt = damageUsable
      ? [
          ...mechSafety.repairableIssuesPt,
          ...mechSafety.minorIssues
            .filter((a) => a.repairableInPit)
            .map((a) => a.detailPt),
        ]
      : [];
    const coexistRepairableNote =
      coexistRepairableIssuesPt.length > 0
        ? ` Nota: existe também dano reparável nas boxes (${coexistRepairableIssuesPt.join(', ')}), atualmente sem urgência de paragem imediata.`
        : '';

    // 8. Asa dianteira / dano aerodinâmico grave (>= 25%) ou desgaste crítico (>= 65%)
    if (maxAeroDmg >= 25 || wear >= 65) {
      const remLaps = facts.session.remainingLaps;
      const isFrontWingRepairable = frontWingMax >= 25;
      const reason = isFrontWingRepairable
        ? `dano grave de ${frontWingMax}% na asa dianteira`
        : maxAeroDmg >= 25
        ? `dano aerodinâmico estrutural de ${maxAeroDmg}%`
        : `${wear}% de desgaste no ${wornLabel}`;
      recordF1ConversationContext({
        userKey,
        topic: isFrontWingRepairable || maxAeroDmg >= 25 ? 'damage' : 'tyres',
        nowMs,
      });
      if (!isFrontWingRepairable && maxAeroDmg >= 25 && wear < 65) {
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Temos ${reason}, que não é reparável nas boxes, enquanto os pneus estão com ${wear}% de desgaste. Parar na box não corrige esse dano estrutural; adapta o equilíbrio em curva.${coexistRepairableNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (facts.session.isFixedDistanceRace && facts.session.isLastLap) {
        const severeRiskNote =
          wear >= 80 || frontWingMax >= 55
            ? ' O risco estrutural é elevado; reduz o ritmo e só entres nas boxes se o carro não estiver seguro para concluir a volta.'
            : ' Como falta apenas concluir esta volta, permanece em pista com prudência até à meta.';
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Estamos na última volta com ${reason}.${severeRiskNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      if (isFrontWingRepairable && (!facts.session.isFixedDistanceRace || (remLaps !== null && remLaps >= 2))) {
        const remTxt =
          facts.session.isFixedDistanceRace && remLaps !== null
            ? ` e ainda faltam ${remLaps} voltas`
            : '';
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Temos ${reason} — componente reparável nas boxes${remTxt}. Recomendo avaliar a paragem na box para substituir a asa dianteira e recuperar apoio aerodinâmico, sem poder garantir ganho de posição.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const boxNowLines = [
        `Temos ${reason}: recomendo avaliar a paragem na box nesta volta, conforme o tráfego e as indicações do jogo, sem poder garantir ganho de posição.`,
        `Com ${reason}, precisamos de intervenção na box; prepara a entrada em segurança assim que for permitido no jogo.`,
      ];
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}${pickRadioVariant('pit_box_now', boxNowLines)}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 9. Componentes não reparáveis nas boxes (motor, caixa, travões) com pneus saudáveis (D04, D06, RE-26)
    if (engineDmg >= 25) {
      recordF1ConversationContext({ userKey, topic: 'engine', nowMs });
      const engineSeverityLabelPt =
        engineDmg >= 50 ? 'degradação crítica' : 'degradação elevada';
      if (facts.session.isFixedDistanceRace && facts.session.isLastLap) {
        return {
          reply: sanitizeFn(
            `${noActiveNeutralizationPrefix}Estamos na última volta e os pneus estão em bom estado (${wear}% de desgaste). A ${engineSeverityLabelPt} no motor (${engineDmg}%) não é reparável nas boxes, pelo que entrar agora não resolve o problema. Mantém-te em pista, reduz o regime e gere cuidadosamente a unidade de potência, sem poder garantir que aguente até à meta.${coexistRepairableNote}`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }
      const remNote =
        facts.session.isFixedDistanceRace &&
        facts.session.remainingLaps !== null &&
        facts.session.remainingLaps >= 1
          ? ` Faltam ${facts.session.remainingLaps} ${facts.session.remainingLaps === 1 ? 'volta' : 'voltas'}.`
          : '';
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Os pneus estão em bom estado com ${wear}% de desgaste. Contudo, temos uma ${engineSeverityLabelPt} no motor (${engineDmg}%), que não é reparável nas boxes.${remNote} Reduz o regime e gere a unidade de potência, sem garantia se forçares o ritmo.${coexistRepairableNote}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (gearboxDmg >= 25) {
      recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
      const gearboxSeverityLabelPt =
        gearboxDmg >= 50 ? 'degradação crítica' : 'degradação elevada';
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Os pneus estão em bom estado com ${wear}% de desgaste. Contudo, a caixa de velocidades apresenta ${gearboxSeverityLabelPt} de ${gearboxDmg}%, que não é reparável nas boxes. Faz passagens suaves e evita reduções bruscas.${coexistRepairableNote}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (brakeDmgInfo.maxPct >= 20) {
      recordF1ConversationContext({ userKey, topic: 'brakes', nowMs });
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Os pneus estão em bom estado com ${wear}% de desgaste. Contudo, temos dano ${brakeDmgInfo.maxPct >= 50 ? 'crítico' : 'significativo'} de ${brakeDmgInfo.maxPct}% no travão ${brakeDmgInfo.labelPt}, que não é reparável nas boxes. Gere a travagem, evita bloqueios e antecipa os pontos de travagem.${coexistRepairableNote}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 10. Última volta em corrida de distância fixa sem urgência — nunca recomendar paragem de oportunidade
    if (facts.session.isFixedDistanceRace && facts.session.isLastLap) {
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Estamos na última volta com pneu ${compoundLabel} em ${wear}% de desgaste e sem urgência mecânica reparável. Não há justificação para parar agora; permanece em pista até à meta.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (
      wear >= 45 &&
      (!facts.session.isFixedDistanceRace ||
        facts.session.remainingLaps === null ||
        facts.session.remainingLaps >= 3)
    ) {
      const soonLines = [
        `Aguenta mais duas ou três voltas. Pneus em ${wear}%, janela estratégica de box aproxima-se em breve, sem poder garantir ganho de posição.`,
        `Fica na pista por agora, desgaste em ${wear}%. Prepara a avaliação de paragem se o ritmo degradar ou perto dos 65%.`,
      ];
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}${pickRadioVariant('pit_box_soon', soonLines)}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (!f1TelemetryState.carDamageFullLayoutAvailable) {
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Nos dados parciais recebidos, o pneu ${compoundLabel} tem ${wear}% de desgaste e não há dano crítico confirmado na asa dianteira, mas faltam dados de ${mechSafety.unknownComponentsPt.join(', ')}. Não há indicação clara para parar agora; mantém prudência com o carro.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (!combatAuthorized) {
      return {
        reply: sanitizeFn(
          `${noActiveNeutralizationPrefix}Sem necessidade de box agora. Pneu ${compoundLabel} com ${wear}% de desgaste e estrutura limpa; respeita as instruções da direção de corrida.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const stayOutLines = [
      `Fica na pista. Pneu ${compoundLabel} só com ${wear}% de desgaste e estrutura limpa, ritmo forte.`,
      `Negativo para box por agora. Borracha em ${wear}% e estrutura do carro limpa, mantém o ritmo.`,
    ];
    return {
      reply: sanitizeFn(
        `${noActiveNeutralizationPrefix}${pickRadioVariant('pit_stay_out', stayOutLines)}`
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 3. ESTADO DA PISTA / TEMPO / METEOROLOGIA — requer Packet 1 (session) recebido e atual
  if (isAskingTrackOrWeather) {
    if (!f1TelemetryState.hasSessionPacket) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi o pacote de sessão com a meteorologia e temperaturas da pista.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!hasFreshSession) {
      return {
        reply: sanitizeFn(
          'Os dados meteorológicos e de temperatura da pista estão desatualizados. A aguardar atualização da sessão.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const weatherLabels = [
      'céu limpo e pista seca',
      'poucas nuvens e pista seca',
      'céu nublado, pista seca',
      'chuva leve na pista',
      'chuva forte na pista',
      'tempestade severa',
    ];
    const wLabel =
      weatherLabels[f1TelemetryState.weatherStatus] || 'pista seca';
    const tTrack = f1TelemetryState.trackTempC;
    const tAir = f1TelemetryState.airTempC;
    const isWetWeather = f1TelemetryState.weatherStatus >= 3;
    const compoundAdvice = !isF1CarStatusFieldFresh('visualTyreCompound', nowMs)
      ? ''
      : isWetWeather
      ? f1TelemetryState.visualTyreCompound === 'INTER' ||
        f1TelemetryState.visualTyreCompound === 'WET'
        ? ' Estás no composto de chuva correto.'
        : ' Atenção à aderência, considera box para Intermédios.'
      : ' Aderência ideal para pneu slick.';

    const weatherLines = [
      `Temos ${wLabel}. Asfalto a ${tTrack} graus, ar a ${tAir}.${compoundAdvice}`,
      `Condição atual: ${wLabel}, pista em ${tTrack} graus.${compoundAdvice}`,
    ];
    return {
      reply: sanitizeFn(pickRadioVariant('weather_report', weatherLines)),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 4. MODO DE ERS RECOMENDADO — requer Packet 7 (carStatus) recebido e atual (Race Control prevalece sempre em pedidos ofensivos)
  if (isAskingErsRecommendation) {
    if (!combatAuthorized) {
      const rcSuffix = buildF1RaceControlNeutralSuffixPt(
        raceControlState,
        f1TelemetryState
      );
      const batteryTail = isF1CarStatusFieldFresh('ersBatteryPct', nowMs)
        ? ` A bateria está a ${f1TelemetryState.ersBatteryPct}%.`
        : '';
      return {
        reply: sanitizeFn(
          `Negativo, não tens autorização para usar o ERS em ataque agora. ${rcSuffix}${batteryTail}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (!f1TelemetryState.hasCarStatusPacket) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi o pacote de estado do carro com o nível da bateria ERS.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!isF1CarStatusFieldFresh('ersBatteryPct', nowMs)) {
      return {
        reply: sanitizeFn(
          'Os dados da bateria ERS estão desatualizados. A aguardar telemetria atual do carro.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const pct = f1TelemetryState.ersBatteryPct;
    const gapA = hasFreshLap ? f1TelemetryState.gapToCarAheadSec : 0;
    const gapB = hasFreshLap ? f1TelemetryState.gapToCarBehindSec : 0;

    if (
      !effectiveCombatAuth.ersOffensiveAuthorized ||
      !effectiveCombatAuth.mechanicalAuthorized
    ) {
      return {
        reply: sanitizeFn(
          buildMechanicalSafeFallbackReplyPt(mechSafety, { intent: 'ers' })
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const isExplicitErsAuthAsk =
      /\b(posso|podemos|tenho\s+autorizacao|tenho\s+permissao|estou\s+autorizado|autorizas|da\s+para)\b/.test(
        normMsg
      );
    const ersAuthPrefix = isExplicitErsAuthAsk
      ? 'Sim, tens autorização para usar o ERS. '
      : '';

    if (pct < 20) {
      const lowLines = [
        `${ersAuthPrefix}Bateria crítica em ${pct}%! Baixa para modo Médio e recupera carga nas travagens.`,
        `${ersAuthPrefix}Apenas ${pct}% de carga. Não uses Ultrapassagem agora, mantém em Médio para regenerar.`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('ers_advice_low', lowLines)),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (gapB > 0.05 && gapB <= 1.0) {
      const defLines = [
        `${ersAuthPrefix}Tens ${pct}% de bateria e carro atrás a ${formatSecPt(gapB)}s. Usa Ultrapassagem só na saída para as retas.`,
        `${ersAuthPrefix}Modo defesa: guarda esses ${pct}% de ERS para cortar o ataque dele na reta principal.`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('ers_advice_defend', defLines)),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (
      (hasFreshLap &&
        f1TelemetryState.position > 1 &&
        gapA > 0.05 &&
        gapA <= 1.6 &&
        pct >= 40) ||
      pct >= 85
    ) {
      const attackLines = [
        `${ersAuthPrefix}Bateria forte em ${pct}%. Abre o modo Ultrapassagem nas retas para atacar a frente.`,
        `${ersAuthPrefix}Tens ${pct}% de bateria disponível. Podes usar Hotlap ou Ultrapassagem para ganhar tempo.`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('ers_advice_attack', attackLines)),
        functionCalls: [],
        searchSources: [],
      };
    }
    const balancedLines = [
      `${ersAuthPrefix}Bateria equilibrada em ${pct}%. Mantém no modo Médio e guarda reserva para as retas.`,
      `${ersAuthPrefix}Carga estável em ${pct}%. Modo Médio é o ideal neste momento da corrida.`,
    ];
    return {
      reply: sanitizeFn(
        pickRadioVariant('ers_advice_balanced', balancedLines)
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 5. ESTADO DOS PNEUS — requer Packet 6 (temperaturas) e Packet 7 (composto/idade) recebidos e atuais
  if (isAskingTyres) {
    if (
      !f1TelemetryState.hasCarTelemetryPacket ||
      !f1TelemetryState.hasCarStatusPacket
    ) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi os pacotes de telemetria dos pneus com composto e temperaturas. A aguardar dados do carro.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    const hasFreshVisualTyre = isF1CarStatusFieldFresh(
      'visualTyreCompound',
      nowMs
    );
    const hasFreshTyresAge = isF1CarStatusFieldFresh('tyresAgeLaps', nowMs);
    if (
      !hasFreshTelemetry ||
      !hasFreshVisualTyre ||
      (f1TelemetryState.hasCarDamagePacket && !hasFreshDamage)
    ) {
      return {
        reply: sanitizeFn(
          'Os dados de telemetria dos pneus estão desatualizados. A aguardar novos pacotes UDP.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    recordF1ConversationContext({ userKey, topic: 'tyres', nowMs });
    const avgInnerTemp = Math.round(
      (f1TelemetryState.tyresInnerTempC.fl +
        f1TelemetryState.tyresInnerTempC.fr +
        f1TelemetryState.tyresInnerTempC.rl +
        f1TelemetryState.tyresInnerTempC.rr) /
        4
    );
    const comp = f1TelemetryState.visualTyreLabelPt;
    const age = hasFreshTyresAge ? f1TelemetryState.tyresAgeLaps : null;

    if (!f1TelemetryState.hasCarDamagePacket) {
      const ageTxtOnly =
        age !== null && age > 0
          ? ` com ${age} ${age === 1 ? 'volta' : 'voltas'}`
          : '';
      return {
        reply: sanitizeFn(
          `${comp}${ageTxtOnly} a ${avgInnerTemp} graus. Ainda não recebi o pacote de danos e desgaste (Packet 10); não posso confirmar que os pneus e o carro estão saudáveis.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // DEF-07: Diagnóstico individual de falha terminal, danos nos pneus, travões, asa, motor e caixa
    if (f1TelemetryState.engineBlown === 1) {
      return {
        reply: sanitizeFn(
          'Falha terminal confirmada: o motor partiu. Não forces o ritmo; leva o carro em segurança para fora da trajetória e segue as instruções da direção de corrida.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (f1TelemetryState.engineSeized === 1) {
      return {
        reply: sanitizeFn(
          'Falha terminal confirmada: o motor gripou. Não forces o ritmo; imobiliza o carro em zona segura e segue as instruções da direção de corrida.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const resolveMostDamagedWheelTyreSection = (
      four: F1TyresFour
    ): { maxPct: number; labelPt: string } => {
      const wheelList = [
        { pct: four.fl, labelPt: 'dianteiro esquerdo' },
        { pct: four.fr, labelPt: 'dianteiro direito' },
        { pct: four.rl, labelPt: 'traseiro esquerdo' },
        { pct: four.rr, labelPt: 'traseiro direito' },
      ];
      wheelList.sort((a, b) => b.pct - a.pct);
      return { maxPct: wheelList[0].pct, labelPt: wheelList[0].labelPt };
    };

    const maxW = f1TelemetryState.maxTyreWear;
    const wornWheel =
      f1TelemetryState.mostWornTyreLabelPt || 'dianteiro esquerdo';
    const tyreDmgInfo = resolveMostDamagedWheelTyreSection(
      f1TelemetryState.tyresDamage
    );
    const brakeDmgInfo = resolveMostDamagedWheelTyreSection(
      f1TelemetryState.brakesDamage
    );
    const frontWingMax = Math.max(
      f1TelemetryState.frontLeftWingDamage,
      f1TelemetryState.frontRightWingDamage
    );
    const engineDmg = f1TelemetryState.engineDamage;
    const gearboxDmg = f1TelemetryState.gearBoxDamage;

    const isUnderSafetyCar =
      raceControlState === 'FULL_SAFETY_CAR' ||
      raceControlState === 'VIRTUAL_SAFETY_CAR' ||
      raceControlState === 'SAFETY_CAR_RETURNING';

    // 1. Dano crítico no pneu (>= 90%, ex.: 100% / possível furo) — nunca responder que o pneu está saudável!
    if (tyreDmgInfo.maxPct >= 90) {
      const tailAdvice =
        raceControlState === 'RED_FLAG'
          ? 'A corrida está suspensa por bandeira vermelha; segue as instruções da direção de corrida.'
          : 'Reduz o ritmo imediatamente e avalia a entrada nas boxes quando for seguro.';
      return {
        reply: sanitizeFn(
          `Alerta crítico no pneu ${tyreDmgInfo.labelPt}: ${tyreDmgInfo.maxPct}% de dano estrutural (possível furo), mesmo com apenas ${maxW}% de desgaste e ${avgInnerTemp} graus. ${tailAdvice}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 2. Dano parcial significativo no pneu (20%..89% — não chamar furo confirmado)
    if (tyreDmgInfo.maxPct >= 20) {
      const partialTail =
        raceControlState === 'RED_FLAG'
          ? 'A corrida está suspensa por bandeira vermelha; respeita as instruções oficiais.'
          : tyreDmgInfo.maxPct >= 50
          ? 'Sem confirmação de furo, mas o dano é crítico; reduz o ritmo e avalia a entrada nas boxes.'
          : 'Sem confirmação de furo; evita os corretores e vamos acompanhar a evolução.';
      return {
        reply: sanitizeFn(
          `Pneu ${tyreDmgInfo.labelPt} com dano parcial significativo de ${tyreDmgInfo.maxPct}% (${maxW}% de desgaste, ${avgInnerTemp} graus). ${partialTail}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // Correção Secção 9 (SC25 / SC26): NUNCA usar urgency === 'critical' do Safety Car para classificar pneus novos como críticos!
    if (maxW >= 65) {
      const scPitBonusTxt =
        raceControlState === 'RED_FLAG'
          ? ' A corrida está suspensa por bandeira vermelha; segue as instruções oficiais.'
          : isUnderSafetyCar
          ? ' Com Safety Car ativo, vamos avaliar a paragem na box com menor perda de tempo!'
          : '';
      const critTyreLines = [
        `Temos ${maxW}% de desgaste elevado no ${wornWheel} a ${avgInnerTemp} graus. Janela de box aberta, evita os corretores!${scPitBonusTxt}`,
        `${comp} no limite com ${maxW}% no ${wornWheel}. Cuida da tração e vamos avaliar a entrada na box.${scPitBonusTxt}`,
        `Desgaste elevado de ${maxW}% no ${wornWheel}, temperatura em ${avgInnerTemp} graus. Vamos avaliar a paragem agora!${scPitBonusTxt}`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('tyres_critical', critTyreLines)),
        functionCalls: [],
        searchSources: [],
      };
    }

    // 3. Pneus saudáveis mas com outro subsistema mecânico/estrutural degradado (DEF-07)
    if (frontWingMax >= 25) {
      const aeroTail =
        raceControlState === 'RED_FLAG'
          ? 'A corrida está suspensa por bandeira vermelha; segue as instruções da direção de corrida.'
          : 'Avalia a entrada nas boxes para substituição da asa dianteira.';
      return {
        reply: sanitizeFn(
          `Os pneus estão em bom estado (${maxW}% de desgaste a ${avgInnerTemp} graus). Contudo, temos dano grave de ${frontWingMax}% na asa dianteira. ${aeroTail}`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (engineDmg >= 25) {
      const engineSeverityLabelPt =
        engineDmg >= 50 ? 'degradação crítica' : 'degradação elevada';
      return {
        reply: sanitizeFn(
          `Os pneus estão em bom estado (${maxW}% de desgaste a ${avgInnerTemp} graus). Contudo, temos uma ${engineSeverityLabelPt} no motor (${engineDmg}%), que não é reparável nas boxes. Reduz o regime e gere a unidade de potência.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (gearboxDmg >= 25) {
      const gearboxSeverityLabelPt =
        gearboxDmg >= 50 ? 'degradação crítica' : 'degradação elevada';
      return {
        reply: sanitizeFn(
          `Os pneus estão em bom estado (${maxW}% de desgaste a ${avgInnerTemp} graus). Contudo, a caixa de velocidades apresenta ${gearboxSeverityLabelPt} de ${gearboxDmg}%, que não é reparável nas boxes. Faz passagens de caixa suaves e evita reduções bruscas.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (brakeDmgInfo.maxPct >= 20) {
      return {
        reply: sanitizeFn(
          `Os pneus estão em bom estado (${maxW}% de desgaste a ${avgInnerTemp} graus). Contudo, temos dano ${brakeDmgInfo.maxPct >= 50 ? 'crítico' : 'significativo'} de ${brakeDmgInfo.maxPct}% no travão ${brakeDmgInfo.labelPt}, que não é reparável nas boxes. Gere a travagem e evita bloqueios.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const ageTxt =
      age !== null && age > 0
        ? ` com ${age} ${age === 1 ? 'volta' : 'voltas'}`
        : '';

    // DEF-12: Separar estado mecânico dos pneus da autorização de ritmo competitivo durante RED_FLAG
    if (raceControlState === 'RED_FLAG') {
      return {
        reply: sanitizeFn(
          `Os pneus ${comp}${ageTxt} estão em bom estado a ${avgInnerTemp} graus, apresentando apenas ${maxW}% de desgaste no ${wornWheel}. A corrida está suspensa por bandeira vermelha. Respeita as instruções da direção de corrida.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (
      effectiveCombatAuth.effectiveCombatAuthorized &&
      (urgency === 'push' || urgency === 'defend')
    ) {
      const actionHint =
        urgency === 'defend'
          ? 'Tens aderência para defender na travagem.'
          : 'Borracha pronta para atacar.';
      const battleTyreLines = [
        `${comp} a ${avgInnerTemp} graus, máximo de ${maxW}% no ${wornWheel}. ${actionHint}`,
        `Pneus na janela ideal a ${avgInnerTemp} graus, apenas ${maxW}% no ${wornWheel}. ${actionHint}`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('tyres_battle', battleTyreLines)),
        functionCalls: [],
        searchSources: [],
      };
    }

    const scHealthyAdvice = isUnderSafetyCar
      ? maxW >= 35
        ? ' Sob Safety Car, podemos avaliar paragem estratégica se quiseres trocar de composto.'
        : ' Os pneus estão em bom estado; sob Safety Car mantém a temperatura nas travagens e permanece em pista.'
      : !combatAuthorized
      ? ' Respeita as instruções da direção de corrida.'
      : '';
    const stintTyreAddon = (() => {
      const st = facts.stintAdvisor?.tyres;
      if (!st || !st.available) return '';
      if (st.isOverheating) {
        return ` Atenção ao sobreaquecimento (${st.maxTempC} °C); suaviza a entrada em curva.`;
      }
      if (st.classification === 'ACCELERATED_DEGRADATION') {
        return ' A degradação está a acelerar neste stint.';
      }
      if (
        st.projectionConfidence !== 'INSUFFICIENT_DATA' &&
        st.projectedRemainingLapsMin !== null &&
        st.projectedRemainingLapsMax !== null
      ) {
        const rangeTxt =
          st.projectedRemainingLapsMin === st.projectedRemainingLapsMax
            ? `cerca de ${st.projectedRemainingLapsMin} ${st.projectedRemainingLapsMin === 1 ? 'volta' : 'voltas'}`
            : `${st.projectedRemainingLapsMin} a ${st.projectedRemainingLapsMax} voltas`;
        return ` Estimativa condicional de ${rangeTxt} até à zona crítica.`;
      }
      return '';
    })();
    const calmTyreLines = [
      `${comp}${ageTxt} em bom estado a ${avgInnerTemp} graus, tudo controlado. O mais exigido é o ${wornWheel} com apenas ${maxW}% de desgaste.${stintTyreAddon}${scHealthyAdvice}`,
      `${comp}${ageTxt} saudável a ${avgInnerTemp} graus. Desgaste controlado em ${maxW}% no ${wornWheel}.${stintTyreAddon}${scHealthyAdvice || ' Ritmo sólido.'}`,
      `Temperaturas em ${avgInnerTemp} graus e pneus em bom estado. Máximo de ${maxW}% no ${wornWheel}.${stintTyreAddon}${scHealthyAdvice || ' Podes manter este ritmo.'}`,
    ];
    return {
      reply: sanitizeFn(pickRadioVariant('tyres_calm', calmTyreLines)),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 6. COMBUSTÍVEL E BATERIA ERS — requer Packet 7 (carStatus) recebido e atual (A01–A12, C01)
  if (isAskingFuelOrErs) {
    const mentionsFuel = /\b(combustivel|gasolina|deposito|reabastec|abastec)\b/.test(
      normMsg
    );
    const mentionsErs =
      /\b(bateria|ers|energia)\b/.test(normMsg) || hasContextualRsAsErsCue;
    const askSufficiency =
      /\b(chega|suficiente|da\s+ate|ate\s+ao\s+fim|acabar|terminar|reabastec|abastec)\b/.test(
        normMsg
      );

    if (mentionsFuel || !mentionsErs) {
      recordF1ConversationContext({ userKey, topic: 'fuel', nowMs });
      return {
        reply: sanitizeFn(
          buildF1FuelReplyPt(facts.fuel, facts.session, {
            askSufficiency,
            includeErs: mentionsErs,
            ersBatteryPct: facts.ers.batteryPct,
            ersDeployLabelPt: facts.ers.deployLabelPt,
            combatAuthorized,
          })
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    // Consulta factual focada apenas em bateria ERS (INT-06 Secção 14 + RE-12):
    // NUNCA acrescentar autorização ofensiva indiscriminada (ex.: "podes usar à vontade", "atacar") numa consulta factual!
    if (!f1TelemetryState.hasCarStatusPacket) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi o pacote de estado do carro com os dados da bateria ERS.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!isF1CarStatusFieldFresh('ersBatteryPct', nowMs)) {
      return {
        reply: sanitizeFn(
          'Os dados da bateria ERS estão desatualizados. A aguardar telemetria atual do carro.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    recordF1ConversationContext({ userKey, topic: 'ers', nowMs });
    const stintErs =
      facts.stintAdvisor?.ers ??
      evaluateF1StintAdvisorForState(f1TelemetryState, nowMs).ers;
    return {
      reply: sanitizeFn(stintErs.factualReplyPt),
      functionCalls: [],
      searchSources: [],
    };
  }

  // Helper determinístico partilhado para resumo de penalizações do jogador (reutilizado em 7 + 7B multi-intenção HF-08)
  const buildPlayerPenaltiesReplyPt = (): string => {
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      return 'Quanto às penalizações, estou a aguardar dados de voltas atualizados após o Flashback.';
    }
    if (!f1TelemetryState.hasLapPacket && !f1TelemetryState.lastPenaltyRecord) {
      return 'Ainda não recebi dados de penalizações ou avisos da telemetria UDP.';
    }
    if (f1TelemetryState.hasLapPacket && !hasFreshLap) {
      return 'Os dados de penalizações e avisos da volta atual estão desatualizados.';
    }
    const pLast = f1TelemetryState.lastPenaltyRecord;
    if (f1TelemetryState.hasLapPacket && !f1TelemetryState.playerPenaltiesAvailable) {
      const lastNote = pLast
        ? ` Último evento registado: ${pLast.penaltyTypeLabelPt} por ${pLast.infringementTypeLabelPt}.`
        : '';
      return `Os dados de penalizações do nosso carro não estão disponíveis ou confirmados na telemetria atual.${lastNote}`;
    }
    const pSec = f1TelemetryState.playerPenaltiesSec;
    const pDt = f1TelemetryState.playerUnservedDriveThroughPens;
    const pSg = f1TelemetryState.playerUnservedStopGoPens;
    const pCorner = f1TelemetryState.playerCornerWarnings;
    const pTot = f1TelemetryState.playerTotalWarnings;
    const allPlayerCoreConfirmed =
      pSec !== null &&
      pDt !== null &&
      pSg !== null &&
      pCorner !== null &&
      pTot !== null;
    if (
      allPlayerCoreConfirmed &&
      pSec === 0 &&
      pDt === 0 &&
      pSg === 0 &&
      pCorner === 0 &&
      pTot === 0 &&
      !pLast
    ) {
      return 'Não temos qualquer penalização nem avisos registados na direção de corrida.';
    }
    const items: string[] = [];
    if (pDt !== null && pDt > 0) {
      items.push(
        `${pDt} ${pDt === 1 ? 'passagem pela via das boxes pendente' : 'passagens pela via das boxes pendentes'}`
      );
    }
    if (pSg !== null && pSg > 0) {
      items.push(
        `${pSg} ${pSg === 1 ? 'Stop and Go pendente' : 'Stop and Go pendentes'}`
      );
    }
    if (pSec !== null && pSec > 0) {
      items.push(`${pSec} segundos de penalização acumulada`);
    }
    if (pCorner !== null && pCorner > 0) {
      items.push(
        `${pCorner} ${pCorner === 1 ? 'aviso de limites de pista' : 'avisos de limites de pista'}`
      );
    }
    if (pTot !== null && pTot > 0) {
      items.push(
        `${pTot} ${pTot === 1 ? 'aviso oficial no total' : 'avisos oficiais no total'}`
      );
    }
    if (pLast) {
      if (pLast.penaltyType === 8 && pLast.infringementType === 18) {
        items.push('último registo: Temporizador por permanência excessiva parado');
      } else if (pLast.penaltyType === 9 && pLast.infringementType === 19) {
        items.push('último registo: Infração do regulamento de pneus');
      } else if (pLast.penaltyType === 16 && pLast.infringementType === 41) {
        items.push('último registo: Abandono confirmado por falha mecânica');
      } else if (pLast.penaltyType === 16 && pLast.infringementType === 42) {
        items.push('último registo: Abandono confirmado devido a danos terminais');
      } else if (pLast.penaltyType === 17 && pLast.infringementType === 44) {
        items.push('último registo: Temporizador de bandeira preta ativo');
      } else if (
        pLast.penaltyType === 12 ||
        pLast.penaltyType === 13 ||
        pLast.penaltyType === 15
      ) {
        const cleanInvalidLabel =
          pLast.penaltyType === 12
            ? 'Volta atual invalidada'
            : pLast.penaltyType === 13
            ? 'Volta atual e seguinte invalidadas'
            : 'Volta atual e anterior invalidadas';
        items.push(
          pLast.infringementType === 54
            ? `último registo: ${cleanInvalidLabel}`
            : `último registo: ${cleanInvalidLabel} por ${pLast.infringementTypeLabelPt}`
        );
      } else {
        items.push(
          `último registo: ${pLast.penaltyTypeLabelPt} por ${pLast.infringementTypeLabelPt}`
        );
      }
    }
    const missingPlayerFields: string[] = [];
    if (pSec === null) missingPlayerFields.push('penalizações de tempo');
    if (pDt === null) missingPlayerFields.push('Drive-Through');
    if (pSg === null) missingPlayerFields.push('Stop and Go');
    if (pTot === null || pCorner === null) missingPlayerFields.push('avisos');
    const partialSuffix =
      missingPlayerFields.length > 0
        ? ` (leitura parcial: campos não confirmados na telemetria: ${missingPlayerFields.join(', ')})`
        : '';
    if (items.length === 0) {
      return `Sem penalizações nos campos confirmados da telemetria.${partialSuffix}`;
    }
    return `Registo da direção de corrida: ${items.join(', ')}.${partialSuffix}`;
  };

  // Helper determinístico partilhado para penalizações de adversário (reutilizado em 7 + 7B multi-intenção H2-P2-04)
  const buildPenaltyQueryReplyPt = (): string => {
    const stGapsPen = facts.standings;
    const isExplicitPlayerSelfRef =
      /\b(temos|tenho|eu\s+tenho|nos\s+temos|recebi|recebemos|levei|sofri|sofremos|minha(?:s)?|meu(?:s)?|nossa(?:s)?|nosso(?:s)?)\b/.test(
        normMsg
      );
    const asksAheadOpp =
      /\b(?:piloto|carro|adversario)\s+(?:da\s+|a\s+(?:minha\s+|nossa\s+)?)frente\b/.test(
        normMsg
      );
    const asksBehindOpp =
      /\b(?:piloto|carro|adversario)\s+(?:de\s+tras|atras(?:\s+de\s+(?:mim|nos))?|a\s+tras)\b|\bperseguidor\b/.test(
        normMsg
      );
    const asksLeaderOpp =
      /\b(?:o\s+|do\s+)?lider\b|\bprimeiro(?:\s+classificado|\s+lugar)?\b|\bp1\b/.test(
        normMsg
      );
    const asksP2Opp = /\b(?:segundo(?:\s+classificado|\s+lugar)?|p2)\b/.test(
      normMsg
    );
    const asksP3Opp = /\b(?:terceiro(?:\s+classificado|\s+lugar)?|p3)\b/.test(
      normMsg
    );
    const explicitPosMatch = normMsg.match(/\bp(\d{1,2})\b/);
    const explicitPosNum = explicitPosMatch ? Number(explicitPosMatch[1]) : null;
    const mentionedForPen = findF1OpponentsMentionedInQuery(
      normMsg,
      stGapsPen.standings
    );
    const asksPronounOpponent =
      !isExplicitPlayerSelfRef &&
      !asksAheadOpp &&
      !asksBehindOpp &&
      !asksLeaderOpp &&
      !asksP2Opp &&
      !asksP3Opp &&
      explicitPosNum === null &&
      mentionedForPen.length === 0 &&
      (/\b(?:e\s+)?(?:ele|ela|esse\s+(?:piloto|carro|adversario)|aquele\s+(?:piloto|carro|adversario))\s+(?:tem|leva|levou|recebeu|sofreu)\b/.test(
        normMsg
      ) ||
        /^(?:e\s+)?(?:quantos\s+avisos\s+(?:ele\s+|esse\s+piloto\s+)?tem|quantas\s+penaliza(?:coes|cao)\s+(?:ele\s+|esse\s+piloto\s+)?tem|(?:ele\s+|esse\s+piloto\s+)?tem\s+(?:algum\s+|alguns\s+|alguma\s+|algumas\s+)?(?:penaliza(?:cao|coes)|penalidade(?:s)?|avisos?|drive[\s-]*through|stop[\s-]*(?:and[\s-]*)?go)|(?:e\s+)?(?:ele|esse\s+piloto)\s+tem\s+quantos\s+avisos)\b/.test(
          cleanTrimmed
        ));
    const hasThirdPersonSubjectCue =
      !isExplicitPlayerSelfRef &&
      !asksPronounOpponent &&
      (/\b(?:piloto|adversario)\b/.test(normMsg) ||
        /\b(?:o|a|do|da)\s+[a-z]{2,}\s+(?:tem|leva|levou|recebeu|sofreu)\b/.test(
          normMsg
        ) ||
        /\b(?:tem|leva|levou|recebeu|sofreu)\s+(?:o|a)\s+[a-z]{2,}\b/.test(
          normMsg
        ) ||
        /\b(?:penaliza(?:cao|coes)|penalidade(?:s)?|avisos?)\s+(?:do|da)\s+(?!corrida|volta|pista|direcao|box|boxes|limites)[a-z]{2,}\b/.test(
          normMsg
        ));

    const isOpponentPenaltyQuery =
      asksAheadOpp ||
      asksBehindOpp ||
      asksLeaderOpp ||
      asksP2Opp ||
      asksP3Opp ||
      explicitPosNum !== null ||
      mentionedForPen.length > 0 ||
      asksPronounOpponent ||
      hasThirdPersonSubjectCue;

    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      if (isOpponentPenaltyQuery) {
        const paddedQuery = ` ${normalizeDriverLookupToken(normMsg)} `;
        const participantMatches: string[] = [];
        for (const key of Object.keys(f1TelemetryState.carParticipantsByIndex)) {
          const part = f1TelemetryState.carParticipantsByIndex[Number(key)];
          if (!part || !isParticipantNameUsable(part.name, part)) continue;
          const cleanPartName = part.name.trim();
          const normFull = normalizeDriverLookupToken(cleanPartName);
          const tokens = normFull.split(' ').filter((t) => t.length >= 3);
          const normAbbr = part.abbreviation
            ? normalizeDriverLookupToken(part.abbreviation)
            : '';
          const matched =
            (normFull.length >= 3 && paddedQuery.includes(` ${normFull} `)) ||
            tokens.some((tok) => paddedQuery.includes(` ${tok} `)) ||
            (normAbbr.length === 3 && paddedQuery.includes(` ${normAbbr} `));
          if (matched && !participantMatches.includes(cleanPartName)) {
            participantMatches.push(cleanPartName);
          }
        }
        if (participantMatches.length === 1) {
          return `Identifiquei ${participantMatches[0]} na sessão, mas estou a aguardar dados de voltas e penalizações atualizados após o Flashback.`;
        }
      }
      return 'Estou a aguardar dados de voltas e penalizações atualizados após o Flashback antes de confirmar o estado atual.';
    }

    if (!f1TelemetryState.hasLapPacket && !f1TelemetryState.lastPenaltyRecord) {
      return 'Ainda não recebi dados de penalizações ou avisos da telemetria UDP.';
    }
    if (f1TelemetryState.hasLapPacket && !hasFreshLap) {
      return 'Os dados de penalizações e avisos da volta atual estão desatualizados.';
    }

    if (isOpponentPenaltyQuery) {
      if (!stGapsPen.hasLapPacket) {
        return 'Ainda não recebi o pacote de voltas para consultar as penalizações dos adversários.';
      }

      const formatOpponentPenaltyReply = (
        opp: F1ResolvedOpponentEntry
      ): string => {
        const label =
          opp.nameAvailable && opp.name
            ? `${opp.name} (P${opp.carPosition})`
            : `P${opp.carPosition} (nome indisponível na telemetria)`;
        const statusSuffix = opp.isRetiredOrInactive
          ? ' (piloto fora de corrida)'
          : opp.isFinished
          ? ' (corrida terminada)'
          : '';
        if (!opp.penaltiesAvailable) {
          return `Os dados de penalizações de ${label}${statusSuffix} não estão disponíveis ou confirmados na telemetria atual.`;
        }
        const oppSec = opp.penaltiesSec;
        const oppDt = opp.unservedDriveThroughPens;
        const oppSg = opp.unservedStopGoPens;
        const oppCornerW = opp.cornerWarnings;
        const oppTotW = opp.totalWarnings;
        const oppShouldServe = opp.pitStopShouldServePen;

        const allCoreConfirmed =
          oppSec !== null &&
          oppDt !== null &&
          oppSg !== null &&
          oppCornerW !== null &&
          oppTotW !== null;

        if (
          allCoreConfirmed &&
          oppSec === 0 &&
          oppDt === 0 &&
          oppSg === 0 &&
          oppCornerW === 0 &&
          oppTotW === 0 &&
          oppShouldServe !== 1
        ) {
          return `${label}${statusSuffix} não tem penalizações nem avisos registados na telemetria atual (0 segundos confirmados).`;
        }

        const items: string[] = [];
        const unavailableItems: string[] = [];
        if (oppSec !== null) {
          items.push(
            oppSec > 0
              ? `${oppSec} segundos de penalização de tempo`
              : '0 segundos de penalização de tempo'
          );
        } else {
          unavailableItems.push('penalizações de tempo');
        }
        if (oppDt !== null) {
          if (oppDt > 0) {
            items.push(
              `${oppDt} ${oppDt === 1 ? 'Drive-Through por cumprir' : 'Drive-Throughs por cumprir'}`
            );
          }
        } else {
          unavailableItems.push('Drive-Through');
        }
        if (oppSg !== null) {
          if (oppSg > 0) {
            items.push(
              `${oppSg} ${oppSg === 1 ? 'Stop and Go por cumprir' : 'Stop and Go por cumprir'}`
            );
          }
        } else {
          unavailableItems.push('Stop and Go');
        }
        if (oppShouldServe === 1) {
          items.push(
            'penalização marcada para cumprir na próxima paragem nas boxes'
          );
        }
        if (oppCornerW !== null) {
          if (oppCornerW > 0) {
            items.push(
              `${oppCornerW} ${oppCornerW === 1 ? 'aviso por limites de pista' : 'avisos por limites de pista'}`
            );
          }
        } else {
          unavailableItems.push('avisos por limites de pista');
        }
        if (oppTotW !== null) {
          if (oppTotW > 0) {
            items.push(
              `${oppTotW} ${oppTotW === 1 ? 'aviso oficial no total' : 'avisos oficiais no total'}`
            );
          }
        } else {
          unavailableItems.push('total de avisos');
        }

        const unavailableNote =
          unavailableItems.length > 0
            ? ` (leitura parcial: campos não confirmados na telemetria: ${unavailableItems.join(', ')})`
            : '';
        if (items.length === 0) {
          return `${label}${statusSuffix} tem dados parciais confirmados sem ocorrências ativas nos campos válidos${unavailableNote}.`;
        }
        return `${label}${statusSuffix}: ${items.join(', ')}.${unavailableNote}`;
      };

      const replyAmbiguousPosPenText = (posNum: number): string | null => {
        const posMatches = stGapsPen.standings.filter(
          (o) => o.carPosition === posNum
        );
        if (posMatches.length > 1) {
          const dupNames = posMatches
            .map((o) =>
              o.nameAvailable && o.name ? o.name : `carro #${o.carIdx}`
            )
            .join(' e ');
          return `A posição P${posNum} surge temporariamente ambígua na telemetria (${dupNames}). Indica o nome do piloto para confirmar as penalizações.`;
        }
        return null;
      };

      let targetOpp: F1ResolvedOpponentEntry | null = null;

      if (asksAheadOpp) {
        if (stGapsPen.isLeader) {
          return 'Tu és o líder em P1; não há nenhum carro à tua frente por posição.';
        }
        targetOpp = stGapsPen.carAheadByPosition;
        if (!targetOpp) {
          if (stGapsPen.playerPosition !== null && stGapsPen.playerPosition > 1) {
            const amb = replyAmbiguousPosPenText(stGapsPen.playerPosition - 1);
            if (amb) return amb;
          }
          return 'Não tenho o carro à tua frente identificado na telemetria atual para verificar penalizações.';
        }
      } else if (asksBehindOpp) {
        if (stGapsPen.isLastPlace) {
          return 'Estás na última posição ativa; não há nenhum carro atrás de ti por posição.';
        }
        targetOpp = stGapsPen.carBehindByPosition;
        if (!targetOpp) {
          if (stGapsPen.playerPosition !== null) {
            const amb = replyAmbiguousPosPenText(stGapsPen.playerPosition + 1);
            if (amb) return amb;
          }
          return 'Não tenho o carro atrás de ti identificado na telemetria atual para verificar penalizações.';
        }
      } else if (asksLeaderOpp) {
        targetOpp = stGapsPen.leader;
        if (!targetOpp) {
          const amb = replyAmbiguousPosPenText(1);
          if (amb) return amb;
          return 'Não tenho o líder identificado na telemetria atual para verificar penalizações.';
        }
      } else if (asksP2Opp) {
        targetOpp = stGapsPen.p2;
        if (!targetOpp) {
          const amb = replyAmbiguousPosPenText(2);
          if (amb) return amb;
          return 'Não tenho o segundo classificado identificado na telemetria atual para verificar penalizações.';
        }
      } else if (asksP3Opp) {
        targetOpp = stGapsPen.p3;
        if (!targetOpp) {
          const amb = replyAmbiguousPosPenText(3);
          if (amb) return amb;
          return 'Não tenho o terceiro classificado identificado na telemetria atual para verificar penalizações.';
        }
      } else if (explicitPosNum !== null) {
        const amb = replyAmbiguousPosPenText(explicitPosNum);
        if (amb) return amb;
        const posMatches = stGapsPen.standings.filter(
          (o) => o.carPosition === explicitPosNum
        );
        targetOpp = posMatches[0] ?? null;
        if (!targetOpp) {
          return `Não encontrei nenhum carro ativo na posição P${explicitPosNum} na telemetria atual.`;
        }
      } else if (mentionedForPen.length > 0) {
        if (mentionedForPen.length === 1) {
          targetOpp = mentionedForPen[0];
        } else {
          const paddedQuery = ` ${normalizeDriverLookupToken(normMsg)} `;
          const exactFullMatches = mentionedForPen.filter((opp) => {
            if (!opp.name) return false;
            const normFull = normalizeDriverLookupToken(opp.name);
            return normFull.length >= 3 && paddedQuery.includes(` ${normFull} `);
          });
          if (exactFullMatches.length === 1) {
            targetOpp = exactFullMatches[0];
          } else {
            const candidates = mentionedForPen
              .map((o) =>
                o.name ? `${o.name} (P${o.carPosition})` : `P${o.carPosition}`
              )
              .join(', ');
            return `A referência ao piloto é ambígua (${candidates}). Indica o nome completo ou a posição em pista para confirmar as penalizações.`;
          }
        }
      } else if (asksPronounOpponent) {
        const activePenCtx = getValidF1ConversationContext(userKey, nowMs);
        if (activePenCtx && activePenCtx.referencedCarIdx !== null) {
          targetOpp =
            stGapsPen.standings.find(
              (o) => o.carIdx === activePenCtx.referencedCarIdx
            ) ?? null;
          if (!targetOpp) {
            return 'Esse adversário já não surge ativo na telemetria atual da sessão.';
          }
        }
        if (!targetOpp) {
          return 'A que piloto ou posição te referes para verificar as penalizações?';
        }
      } else {
        if (!stGapsPen.hasParticipantsPacket || !stGapsPen.hasFreshParticipants) {
          return 'Não consigo identificar esse piloto porque os nomes dos participantes não estão disponíveis ou estão desatualizados na telemetria UDP.';
        }
        return 'Não encontrei esse piloto de forma inequívoca na telemetria atual da sessão. Confirma o nome ou a posição em pista.';
      }

      if (targetOpp && !targetOpp.isPlayer) {
        const prevCtxForSwap = asksPronounOpponent
          ? getValidF1ConversationContext(userKey, nowMs)
          : null;
        const posChangedPrefix =
          prevCtxForSwap &&
          prevCtxForSwap.referencedCarIdx === targetOpp.carIdx &&
          prevCtxForSwap.referencedPosition !== null &&
          targetOpp.carPosition !== prevCtxForSwap.referencedPosition
            ? `${targetOpp.nameAvailable && targetOpp.name ? targetOpp.name : 'O carro'} mudou de posição (está agora em P${targetOpp.carPosition}, estava em P${prevCtxForSwap.referencedPosition}). `
            : '';

        recordF1ConversationContext({
          userKey,
          topic: 'penalties',
          referencedCarIdx: targetOpp.carIdx,
          referencedDriverName: targetOpp.name,
          referencedPosition: targetOpp.carPosition,
          nowMs,
        });

        const alsoAsksDistance =
          /\b(a\s+que\s+distancia|distancia|diferenca|gap|a\s+quanto\s+tempo)\b/.test(
            normMsg
          );
        let distanceTail = '';
        if (alsoAsksDistance) {
          const rcTailPen = !combatAuthorized ? ` ${rcNeutralSuffix}` : '';
          if (targetOpp.isRetiredOrInactive) {
            distanceTail = ' Encontra-se fora de corrida.';
          } else {
            const playerPos = stGapsPen.playerPosition;
            const playerGapLeader = stGapsPen.gapToLeaderSec;
            let relGapSec: number | null = null;
            if (
              playerPos !== null &&
              targetOpp.carPosition === playerPos - 1 &&
              stGapsPen.gapToCarAheadSec !== null
            ) {
              relGapSec = stGapsPen.gapToCarAheadSec;
            } else if (
              playerPos !== null &&
              targetOpp.carPosition === playerPos + 1 &&
              stGapsPen.gapToCarBehindSec !== null
            ) {
              relGapSec = stGapsPen.gapToCarBehindSec;
            } else if (
              playerGapLeader !== null &&
              targetOpp.deltaToRaceLeaderSec !== null &&
              stGapsPen.playerLap !== null &&
              targetOpp.currentLapNum === stGapsPen.playerLap
            ) {
              relGapSec = Math.abs(
                targetOpp.deltaToRaceLeaderSec - playerGapLeader
              );
            }
            if (relGapSec !== null) {
              const relDir =
                playerPos !== null && targetOpp.carPosition < playerPos
                  ? 'à nossa frente'
                  : 'atrás de nós';
              distanceTail = ` Está a ${formatGapPrecisePt(relGapSec)} segundos ${relDir}.${rcTailPen}`;
            } else if (targetOpp.isLappedRelativeToPlayer) {
              distanceTail = ` Está ${targetOpp.lapsBehindPlayer} ${targetOpp.lapsBehindPlayer === 1 ? 'volta' : 'voltas'} atrás de nós.${rcTailPen}`;
            } else {
              distanceTail = ` O intervalo temporal para este piloto não está disponível na telemetria atual.${rcTailPen}`;
            }
          }
        }

        return `${posChangedPrefix}${formatOpponentPenaltyReply(targetOpp)}${distanceTail}`;
      }
      if (targetOpp && targetOpp.isPlayer && /\bquem\b/.test(normMsg) && asksLeaderOpp) {
        return `Tu és o líder em P1. ${buildPlayerPenaltiesReplyPt()}`;
      }
    }

    recordF1ConversationContext({ userKey, topic: 'penalties', nowMs });
    return buildPlayerPenaltiesReplyPt();
  };

  // 7. RELATÓRIO DE DANOS E ESTADO DO CARRO — requer Packet 10 (carDamage) recebido e atual
  if (isAskingCarDamageReport) {
    // INT-01 HOTFIX 01 (HF-08) + HOTFIX 02 (H2-P2-04): Multi-intenção determinística
    // (Danos + Penalizações do jogador OU de adversário — ex.: "Tenho danos e alguma penalização?",
    // "Tenho alguma penalização e como estão os danos?", "Temos danos e o Leclerc tem alguma penalização?")
    const mandatoryPostPitPenTail =
      (isAskingFrontWingPostPitCheck || isAskingPostPitDamageCheck) &&
      !isAskingPenalties &&
      hasFreshLap &&
      (f1TelemetryState.unservedDriveThroughPens > 0 ||
        f1TelemetryState.unservedStopGoPens > 0)
        ? (() => {
            const pParts: string[] = [];
            if (f1TelemetryState.unservedDriveThroughPens > 0) {
              pParts.push('Drive-Through');
            }
            if (f1TelemetryState.unservedStopGoPens > 0) {
              pParts.push('Stop-and-Go');
            }
            return ` Atenção: manténs penalização obrigatória de ${pParts.join(' e ')} por cumprir.`;
          })()
        : '';

    const withOptionalPenalties = (
      damageReply: string
    ): F1RadioLocalInterceptResult => ({
      reply: sanitizeFn(
        isAskingPenalties
          ? `${damageReply} ${buildPenaltyQueryReplyPt()}`
          : `${damageReply}${mandatoryPostPitPenTail}`
      ),
      functionCalls: [],
      searchSources: [],
    });

    if (f1TelemetryState.pendingCollisionInspection) {
      return withOptionalPenalties(
        isAskingFrontWingPostPitCheck
          ? 'Não consigo confirmar se a asa dianteira foi substituída ou reparada. Contacto confirmado; ainda estou a aguardar dados atualizados de danos do carro.'
          : 'Contacto confirmado. Ainda estou a aguardar dados atualizados para verificar os danos do carro.'
      );
    }
    if (f1TelemetryState.carDamageInvalidatedByFlashback) {
      return withOptionalPenalties(
        isAskingFrontWingPostPitCheck
          ? 'Não consigo confirmar se a asa dianteira foi substituída ou reparada. Estou a aguardar dados de integridade e danos do carro atualizados após o Flashback.'
          : 'Estou a aguardar dados de integridade e danos do carro atualizados após o Flashback.'
      );
    }
    if (
      f1TelemetryState.lastResolvedCollisionInspection?.inspectionState ===
        'TIMED_OUT' &&
      (!f1TelemetryState.hasCarDamagePacket ||
        f1TelemetryState.lastCarDamagePacketAtMs <
          f1TelemetryState.lastResolvedCollisionInspection.collisionAtMs)
    ) {
      return withOptionalPenalties(
        isAskingFrontWingPostPitCheck
          ? 'Não consigo confirmar se a asa dianteira foi substituída ou reparada. A telemetria de danos do carro ainda não foi atualizada.'
          : 'Não consegui confirmar os danos. A telemetria do carro ainda não foi atualizada.'
      );
    }
    if (!f1TelemetryState.hasCarDamagePacket) {
      return withOptionalPenalties(
        isAskingFrontWingPostPitCheck
          ? 'Não consigo confirmar se a asa dianteira foi substituída ou reparada. Ainda não recebi o pacote de danos e integridade estrutural do carro.'
          : 'Ainda não recebi o pacote de danos e integridade estrutural do carro.'
      );
    }
    if (!hasFreshDamage) {
      return withOptionalPenalties(
        isAskingFrontWingPostPitCheck
          ? 'Não consigo confirmar se a asa dianteira foi substituída ou reparada porque os dados de integridade e danos do carro estão desatualizados.'
          : 'Os dados de integridade e danos do carro estão desatualizados.'
      );
    }

    if (isAskingFrontWingPostPitCheck) {
      recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
      return withOptionalPenalties(
        buildMechanicalStatusQueryReplyPt(mechSafety, effectiveCombatAuth, {
          queryKind: 'front_wing_post_pit_check',
          pitStatus: pitStatusForMech,
          isTerminalSession: isTerminalState,
          frontLeftWingDamage: f1TelemetryState.frontLeftWingDamage,
          frontRightWingDamage: f1TelemetryState.frontRightWingDamage,
        })
      );
    }

    if (isAskingFrontWingSpecific) {
      recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
      return withOptionalPenalties(
        buildMechanicalStatusQueryReplyPt(mechSafety, effectiveCombatAuth, {
          queryKind: 'front_wing_status',
          pitStatus: pitStatusForMech,
          isTerminalSession: isTerminalState,
        })
      );
    }

    if (isAskingSeriousDamage) {
      recordF1ConversationContext({ userKey, topic: 'damage', nowMs });
      return withOptionalPenalties(
        buildMechanicalStatusQueryReplyPt(mechSafety, effectiveCombatAuth, {
          queryKind: 'has_serious_damage',
          pitStatus: pitStatusForMech,
          isTerminalSession: isTerminalState,
        })
      );
    }

    const flW = f1TelemetryState.frontLeftWingDamage;
    const frW = f1TelemetryState.frontRightWingDamage;
    const rW = f1TelemetryState.rearWingDamage;
    const flr = f1TelemetryState.floorDamage;
    const diff = f1TelemetryState.diffuserDamage;
    const side = f1TelemetryState.sidepodDamage;
    const gbox = f1TelemetryState.gearBoxDamage;
    const engD = f1TelemetryState.engineDamage;
    const drsF = f1TelemetryState.drsFault;
    const ersF = f1TelemetryState.ersFault;
    const engB = f1TelemetryState.engineBlown;
    const engS = f1TelemetryState.engineSeized;
    const maxTyreDmg = Math.max(
      f1TelemetryState.tyresDamage.rl,
      f1TelemetryState.tyresDamage.rr,
      f1TelemetryState.tyresDamage.fl,
      f1TelemetryState.tyresDamage.fr
    );
    const maxBrakeDmg = Math.max(
      f1TelemetryState.brakesDamage.rl,
      f1TelemetryState.brakesDamage.rr,
      f1TelemetryState.brakesDamage.fl,
      f1TelemetryState.brakesDamage.fr
    );
    const maxBlister = Math.max(
      f1TelemetryState.tyreBlisters.rl,
      f1TelemetryState.tyreBlisters.rr,
      f1TelemetryState.tyreBlisters.fl,
      f1TelemetryState.tyreBlisters.fr
    );

    const maxDmg = Math.max(
      flW,
      frW,
      rW,
      flr,
      diff,
      side,
      gbox,
      engD,
      maxTyreDmg,
      maxBrakeDmg
    );
    const hasBinaryFault = drsF === 1 || ersF === 1 || engB === 1 || engS === 1;
    const motorClause = hasFreshTelemetry
      ? `, motor a ${f1TelemetryState.engineTempC} graus`
      : '';

    if (maxDmg === 0 && !hasBinaryFault && maxBlister === 0) {
      if (!f1TelemetryState.carDamageFullLayoutAvailable) {
        return withOptionalPenalties(
          buildMechanicalStatusQueryReplyPt(mechSafety, effectiveCombatAuth, {
            queryKind: 'general_car_status',
            pitStatus: pitStatusForMech,
            isTerminalSession: isTerminalState,
          })
        );
      }
      const cleanCarLines = !effectiveCombatAuth.raceControlAuthorized
        ? [
            `Carro 100% limpo, zero danos estruturais ou mecânicos. Pneus em ${f1TelemetryState.maxTyreWear}%${motorClause}.`,
            `Estrutura e mecânica do carro intactas${motorClause}. Desgaste máximo em ${f1TelemetryState.maxTyreWear}%, mantém a posição até à bandeira verde.`,
          ]
        : !effectiveCombatAuth.mechanicalAuthorized
        ? [
            `Carro sem danos estruturais registados, mas atenção ao estado crítico (${mechSafety.primaryReasonPt}). Pneus em ${f1TelemetryState.maxTyreWear}%${motorClause}.`,
          ]
        : [
            `Carro 100% limpo, zero danos estruturais ou mecânicos. Pneus em ${f1TelemetryState.maxTyreWear}%${motorClause}.`,
            `Estrutura e mecânica do carro intactas${motorClause}. Desgaste máximo em ${f1TelemetryState.maxTyreWear}%, podes atacar.`,
          ];
      return withOptionalPenalties(
        pickRadioVariant('damage_clean', cleanCarLines)
      );
    }

    const parts: string[] = [];
    if (engB === 1) parts.push('falha terminal no motor');
    if (engS === 1) parts.push('motor gripado');
    if (flW > 0) parts.push(`asa dianteira esquerda ${flW}%`);
    if (frW > 0) parts.push(`asa dianteira direita ${frW}%`);
    if (rW > 0) parts.push(`asa traseira ${rW}%`);
    if (flr > 0) parts.push(`fundo plano ${flr}%`);
    if (diff > 0) parts.push(`difusor ${diff}%`);
    if (side > 0) parts.push(`flanco lateral ${side}%`);
    if (gbox > 0) parts.push(`caixa de velocidades ${gbox}%`);
    if (engD > 0) parts.push(`motor ${engD}%`);
    if (maxTyreDmg > 0) parts.push(`dano estrutural nos pneus ${maxTyreDmg}%`);
    if (maxBrakeDmg > 0) {
      const damagedBrakeParts = [
        { dmg: f1TelemetryState.brakesDamage.fl, lbl: 'travão dianteiro esquerdo' },
        { dmg: f1TelemetryState.brakesDamage.fr, lbl: 'travão dianteiro direito' },
        { dmg: f1TelemetryState.brakesDamage.rl, lbl: 'travão traseiro esquerdo' },
        { dmg: f1TelemetryState.brakesDamage.rr, lbl: 'travão traseiro direito' },
      ].filter((b) => b.dmg > 0);
      if (damagedBrakeParts.length === 1) {
        parts.push(`${damagedBrakeParts[0].lbl} ${damagedBrakeParts[0].dmg}%`);
      } else {
        parts.push(`travões ${maxBrakeDmg}%`);
      }
    }
    if (maxBlister > 0) parts.push(`bolhas nos pneus ${maxBlister}%`);
    if (drsF === 1) parts.push('avaria no DRS');
    if (ersF === 1) parts.push('avaria no ERS');

    const dmgSummary = parts.join(', ');
    const maxPitRepairableDmg = Math.max(flW, frW, maxTyreDmg);
    const maxStructuralAeroDmg = Math.max(rW, flr, diff, side);
    const maxPowertrainDmg = Math.max(gbox, engD);
    const actionAdvice =
      engB === 1
        ? 'Falha terminal no motor confirmada, encosta o carro em segurança!'
        : engS === 1
        ? 'Motor gripado confirmado, encosta o carro em segurança!'
        : maxPitRepairableDmg >= 55
        ? 'Dano crítico registado, recomendo parar na box nesta volta!'
        : maxPitRepairableDmg >= 25
        ? 'Vamos avaliar a entrada na box.'
        : maxStructuralAeroDmg >= 55
        ? 'Dano estrutural crítico, atenção à forte perda de apoio aerodinâmico em curva!'
        : maxStructuralAeroDmg >= 25
        ? 'Dano estrutural não reparável na box, adapta o equilíbrio aerodinâmico em curva.'
        : maxBrakeDmg >= 50
        ? 'Dano crítico nos travões, tem muita atenção às zonas de travagem!'
        : maxBrakeDmg >= 20
        ? 'Dano elevado nos travões, tem atenção às zonas de travagem.'
        : drsF === 1 || ersF === 1
        ? 'Avaria eletrónica confirmada, não tem reparação na box.'
        : maxPowertrainDmg >= 50
        ? 'Degradação crítica na unidade de potência ou caixa de velocidades, reduz o regime e suaviza as passagens de caixa.'
        : maxPowertrainDmg >= 25
        ? 'Degradação elevada na unidade de potência ou caixa de velocidades, gere cuidadosamente o regime e as passagens de caixa.'
        : 'Condição ligeira, dá para manter em pista.';

    if (isAskingEngineSpecific) {
      recordF1ConversationContext({ userKey, topic: 'engine', nowMs });
      if (engB === 1) {
        return withOptionalPenalties(
          'Falha terminal confirmada: o motor partiu. Encosta o carro em zona segura.'
        );
      }
      if (engS === 1) {
        return withOptionalPenalties(
          'Falha terminal confirmada: o motor gripou. Imobiliza o carro em zona segura.'
        );
      }
      const engTempTxt = hasFreshTelemetry
        ? ` e temperatura de ${f1TelemetryState.engineTempC} graus`
        : '';
      const asksGearboxToo =
        /\b(caixa(?:\s+de\s+velocidades)?|cambio|transmissao)\b/.test(normMsg);
      const gearboxClause =
        asksGearboxToo || gbox >= 25
          ? gbox >= 50
            ? ` A caixa de velocidades apresenta degradação crítica de ${gbox}%, não reparável nas boxes; suaviza as passagens de caixa.`
            : gbox >= 25
            ? ` A caixa de velocidades apresenta degradação elevada de ${gbox}% (não reparável nas boxes); gere suavemente as passagens de caixa.`
            : asksGearboxToo
            ? ` A caixa de velocidades está em ${gbox}% de desgaste.`
            : ''
          : '';
      if (engD >= 50) {
        return withOptionalPenalties(
          `O motor apresenta degradação crítica de ${engD}%${engTempTxt}, não reparável nas boxes. Reduz o regime e gere cuidadosamente a unidade de potência.${gearboxClause}`
        );
      }
      if (engD >= 25) {
        return withOptionalPenalties(
          `O motor apresenta degradação elevada de ${engD}%${engTempTxt} (não reparável nas boxes). Reduz o regime e gere cuidadosamente a unidade de potência.${gearboxClause}`
        );
      }
      return withOptionalPenalties(
        `O motor apresenta ${engD}% de desgaste${engTempTxt}, em estado normal.${gearboxClause}`
      );
    }

    recordF1ConversationContext({
      userKey,
      topic: engD >= 25 && maxPitRepairableDmg < 25 ? 'engine' : 'damage',
      nowMs,
    });

    const damagedLines = [
      `Registo de danos: ${dmgSummary}. ${actionAdvice}`,
      `Relatório estrutural e mecânico: ${dmgSummary}. Pneus em ${f1TelemetryState.maxTyreWear}%. ${actionAdvice}`,
    ];
    return withOptionalPenalties(
      pickRadioVariant('damage_report', damagedLines)
    );
  }

  // 7C. INTELIGÊNCIA ESTRATÉGICA INTEGRADA & CLASSIFICAÇÃO VIRTUAL (D01–D08, INT-01 HOTFIX 02, INT-02)
  if (isAskingWinChanceOrStrategy) {
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      return {
        reply: sanitizeFn(
          'Estou a aguardar dados de voltas e penalizações atualizados após o Flashback para avaliar a estratégia da corrida.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!facts.standings.hasLapPacket || !facts.standings.hasFreshLap) {
      return {
        reply: sanitizeFn(
          'Os dados de posição e intervalos estão indisponíveis ou desatualizados para avaliar a estratégia da corrida.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const evaluation = evaluateVirtualRaceStrategy(facts);

    let queryKind: VirtualStrategyQueryKind = 'win_chance';
    let targetCarIdx: number | null = null;
    if (isAskingHeadToHeadVirtual) {
      queryKind = 'head_to_head';
      const mentioned = findF1OpponentsMentionedInQuery(
        normMsg,
        facts.standings.standings
      );
      if (mentioned.length === 1) {
        targetCarIdx = mentioned[0].carIdx;
      } else if (mentioned.length > 1) {
        const paddedQuery = ` ${normalizeDriverLookupToken(normMsg)} `;
        const exactFull = mentioned.filter((o) => {
          if (!o.name) return false;
          const nf = normalizeDriverLookupToken(o.name);
          return nf.length >= 3 && paddedQuery.includes(` ${nf} `);
        });
        if (exactFull.length === 1) {
          targetCarIdx = exactFull[0].carIdx;
        } else {
          const candidates = mentioned
            .map((o) => (o.name ? `${o.name} (P${o.carPosition})` : `P${o.carPosition}`))
            .join(', ');
          return {
            reply: sanitizeFn(
              `A referência ao piloto é ambígua (${candidates}). Indica o nome completo ou a posição em pista para a comparação virtual.`
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
      } else {
        const expPos = normMsg.match(/\bp(\d{1,2})\b/);
        if (expPos) {
          const posNum = Number(expPos[1]);
          const posMatches = facts.standings.standings.filter(
            (o) => o.carPosition === posNum
          );
          if (posMatches.length > 1) {
            return {
              reply: sanitizeFn(
                `A posição P${posNum} surge temporariamente ambígua na telemetria atual. Indica o nome do piloto para a comparação virtual.`
              ),
              functionCalls: [],
              searchSources: [],
            };
          }
          if (posMatches.length === 1 && !posMatches[0].isPlayer) {
            targetCarIdx = posMatches[0].carIdx;
          }
        }
        if (targetCarIdx === null) {
          return {
            reply: sanitizeFn(
              'Não identifiquei de forma inequívoca esse piloto na telemetria atual da sessão para a comparação virtual.'
            ),
            functionCalls: [],
            searchSources: [],
          };
        }
      }
    } else if (isAskingVirtualPosition) {
      queryKind = 'virtual_position';
    } else if (isAskingVirtualLeader) {
      queryKind = 'virtual_leader';
    } else if (isAskingBiggestThreat) {
      queryKind = 'biggest_threat';
    } else if (isAskingPodiumChance) {
      queryKind = 'podium_chance';
    } else if (isAskingRequiredMargin) {
      queryKind = 'required_margin';
    }

    const strategyResult = buildVirtualStrategyReplyPt({
      facts,
      evaluation,
      queryKind,
      rcNeutralSuffix,
      targetCarIdx,
    });

    const refOpp =
      strategyResult.referencedEntry ??
      (targetCarIdx !== null
        ? facts.standings.standings.find((o) => o.carIdx === targetCarIdx) ?? null
        : null);

    recordF1ConversationContext({
      userKey,
      topic: 'strategy',
      referencedCarIdx: refOpp ? refOpp.carIdx : null,
      referencedDriverName: refOpp ? refOpp.name : null,
      referencedPosition: refOpp
        ? 'actualPosition' in refOpp
          ? refOpp.actualPosition
          : refOpp.carPosition
        : null,
      nowMs,
    });

    const mechStrategyWarningSuffix =
      buildMechanicalStrategyWarningSuffixPt(mechSafety);
    return {
      reply: sanitizeFn(
        `${strategyResult.reply}${mechStrategyWarningSuffix}`
      ),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 7B. ESTADO DE PENALIZAÇÕES E AVISOS — jogador e adversários (Packet 2 LapData + Packet 3 PENA)
  if (isAskingPenalties) {
    return {
      reply: sanitizeFn(buildPenaltyQueryReplyPt()),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 8. VOLTA ATUAL E VOLTAS RESTANTES — usa currentLap (Packet 2) e totalLaps (Packet 1)
  if (isAskingLapsRemaining) {
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      return {
        reply: sanitizeFn(
          'Estou a aguardar dados de volta atualizados após o Flashback.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!f1TelemetryState.hasLapPacket) {
      return {
        reply: sanitizeFn(
          'Ainda não recebi o pacote de voltas da telemetria UDP para confirmar a volta atual.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (!hasFreshLap) {
      return {
        reply: sanitizeFn(
          'Os dados de volta atual estão desatualizados. A aguardar telemetria atual da pista.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const curLap = f1TelemetryState.currentLap;
    const pos = f1TelemetryState.position;
    const posTxt = pos > 0 ? `, em P${pos}` : '';

    // D09: Em Qualificação / Treinos / Contra-relógio, a sessão é temporizada — NUNCA ler totalLaps (ex. 2) como distância fixa de corrida!
    if (facts.session.isTimedSession) {
      return {
        reply: sanitizeFn(
          `Estamos em ${facts.session.sessionKindLabelPt.toLowerCase()}, na volta ${curLap} (${facts.session.driverStatusLabelPt})${posTxt}. Esta é uma sessão temporizada sem número fixo de voltas.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (!f1TelemetryState.hasSessionPacket || f1TelemetryState.totalLaps <= 0) {
      const noTotalReply =
        curLap >= 1
          ? `Estamos na volta ${curLap}${posTxt}. Ainda não recebi o total de voltas do pacote de sessão.`
          : `Estamos na grelha de partida${posTxt}. Ainda não recebi o total de voltas do pacote de sessão.`;
      return {
        reply: sanitizeFn(noTotalReply),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (!hasFreshSession) {
      return {
        reply: sanitizeFn(
          `Estamos na volta ${curLap}${posTxt}, mas os dados da sessão com o total de voltas estão desatualizados.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (facts.session.sessionKind === 'UNKNOWN') {
      return {
        reply: sanitizeFn(
          `Estamos na volta ${curLap}${posTxt} (${facts.session.driverStatusLabelPt}). O tipo de sessão não está confirmado na telemetria, pelo que não assumo distância fixa de voltas.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const total = f1TelemetryState.totalLaps;
    const remaining = Math.max(0, total - curLap);

    if (curLap >= total) {
      return {
        reply: sanitizeFn(
          `Estamos na última volta, volta ${curLap} de ${total}${posTxt}.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (remaining === 1) {
      return {
        reply: sanitizeFn(
          `Volta ${curLap} de ${total}${posTxt}. Falta apenas uma volta depois desta.`
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    const lapsLines = [
      `Volta ${curLap} de ${total}${posTxt}. Faltam ${remaining} voltas para o fim.`,
      `Estamos na volta ${curLap} de ${total}${posTxt}, com ${remaining} voltas restantes.`,
    ];
    return {
      reply: sanitizeFn(pickRadioVariant('laps_remaining', lapsLines)),
      functionCalls: [],
      searchSources: [],
    };
  }

  // 9. SITUAÇÃO DA CORRIDA / POSIÇÃO — requer Packet 2 (lap) recebido e atual
  if (isAskingRaceSituation) {
    if (f1TelemetryState.lapDataInvalidatedByFlashback) {
      return {
        reply: sanitizeFn(
          'Estou a aguardar dados de posição e volta atualizados após o Flashback.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }
    if (f1TelemetryState.hasLapPacket && !hasFreshLap) {
      return {
        reply: sanitizeFn(
          'Os dados de posição e volta estão desatualizados. A aguardar telemetria atual da corrida.'
        ),
        functionCalls: [],
        searchSources: [],
      };
    }

    if (hasFreshLap && f1TelemetryState.position > 0) {
      const pos = f1TelemetryState.position;
      const lap = f1TelemetryState.currentLap;
      const lapTxt = lap >= 1 ? ` na volta ${lap}` : '';
      const gapA = f1TelemetryState.gapToCarAheadSec;
      const gapB = f1TelemetryState.gapToCarBehindSec;
      const wear = f1TelemetryState.maxTyreWear;
      const ers = f1TelemetryState.ersBatteryPct;

      const hasFreshFuelMarginSit = isF1CarStatusFieldFresh(
        'fuelRemainingLaps',
        nowMs
      );
      const hasFreshErsSit = isF1CarStatusFieldFresh('ersBatteryPct', nowMs);
      const hasFreshVisualTyreSit = isF1CarStatusFieldFresh(
        'visualTyreCompound',
        nowMs
      );

      if (
        mechUrgency === 'critical' &&
        (hasFreshDamage || hasFreshFuelMarginSit || hasFreshErsSit)
      ) {
        const fuelMarginSitTxt = hasFreshFuelMarginSit
          ? ` Margem de combustível de ${f1TelemetryState.fuelRemainingLaps >= 0 ? '+' : '-'}${formatFuelNumPt(Math.abs(f1TelemetryState.fuelRemainingLaps), 2)} voltas.`
          : '';
        const critSitLines = [
          `P${pos}${lapTxt}, atenção máxima!${hasFreshDamage ? ` Pneus em ${wear}%.` : ''}${fuelMarginSitTxt} Avalia a gestão do carro agora!`,
          `Estamos em P${pos}${lapTxt} sob alerta mecânico crítico!${hasFreshDamage ? ` Desgaste em ${wear}%.` : ''}${hasFreshErsSit ? ` ERS a ${ers}%.` : ''} Foco na gestão do carro!`,
        ];
        return {
          reply: sanitizeFn(pickRadioVariant('sit_critical', critSitLines)),
          functionCalls: [],
          searchSources: [],
        };
      }

      if (!combatAuthorized) {
        const stateSitLabel =
          raceControlState === 'FULL_SAFETY_CAR'
            ? 'sob Safety Car'
            : raceControlState === 'VIRTUAL_SAFETY_CAR'
            ? 'sob Safety Car Virtual'
            : raceControlState === 'SAFETY_CAR_RETURNING'
            ? f1TelemetryState.safetyCarStatus ===
                F1SafetyCarStatus.VIRTUAL_SAFETY_CAR ||
              f1TelemetryState.scarSafetyCarType ===
                F1SafetyCarStatus.VIRTUAL_SAFETY_CAR
              ? 'com Safety Car Virtual a terminar'
              : 'com Safety Car a regressar às boxes'
            : raceControlState === 'RESTART_PENDING'
            ? 'a aguardar bandeira verde no relançamento'
            : raceControlState === 'YELLOW_LOCAL'
            ? 'sob bandeira amarela local'
            : raceControlState === 'RED_FLAG'
            ? 'sob bandeira vermelha'
            : raceControlState === 'FORMATION_LAP'
            ? 'em volta de formação'
            : 'sob condição de pista neutralizada';
        const aheadNeutral =
          pos > 1 && facts.standings.gapToCarAheadSec !== null
            ? ` Carro da frente a ${formatGapPrecisePt(facts.standings.gapToCarAheadSec)}s.`
            : '';
        const behindNeutral =
          facts.standings.gapToCarBehindSec !== null
            ? ` Carro de trás a ${formatGapPrecisePt(facts.standings.gapToCarBehindSec)}s.`
            : '';
        const statusNeutral =
          hasFreshDamage && hasFreshErsSit
            ? ` Pneus em ${wear}% e bateria a ${ers}%.`
            : '';
        return {
          reply: sanitizeFn(
            `P${pos}${lapTxt}, ${stateSitLabel}.${aheadNeutral}${behindNeutral}${statusNeutral} Mantém a posição e respeita as instruções da direção de corrida.`
          ),
          functionCalls: [],
          searchSources: [],
        };
      }

      if (effectiveCombatAuth.effectiveCombatAuthorized && urgency === 'defend') {
        const defSitLines = [
          `P${pos}${lapTxt}, pressão atrás a ${formatGapPrecisePt(gapB)} segundos.${hasFreshErsSit && effectiveCombatAuth.ersOffensiveAuthorized ? ` Tens ${ers}% de bateria,` : ''} defende a linha interna.`,
          `Estás em P${pos}${lapTxt} sob ataque, carro de trás a ${formatGapPrecisePt(gapB)}s.${hasFreshDamage ? ` Pneus em ${wear}%,` : ''} fecha a trajetória na travagem.`,
        ];
        return {
          reply: sanitizeFn(pickRadioVariant('sit_defend', defSitLines)),
          functionCalls: [],
          searchSources: [],
        };
      }

      if (effectiveCombatAuth.effectiveCombatAuthorized && urgency === 'push') {
        const pushSitLines = [
          `P${pos}${lapTxt}, colado ao P${pos - 1} a ${formatGapPrecisePt(gapA)} segundos.${hasFreshDamage ? ` Pneus em ${wear}%` : ''}${hasFreshErsSit && effectiveCombatAuth.ersOffensiveAuthorized ? ` e ${ers}% de bateria,` : ''} prepara o ataque.`,
          `Zona de ataque em P${pos}${lapTxt}, a ${formatGapPrecisePt(gapA)}s do carro da frente. Aproveita a reta para passar.`,
        ];
        return {
          reply: sanitizeFn(pickRadioVariant('sit_push', pushSitLines)),
          functionCalls: [],
          searchSources: [],
        };
      }

      const aheadTxt =
        pos > 1 && facts.standings.gapToCarAheadSec !== null
          ? ` Frente a ${formatGapPrecisePt(facts.standings.gapToCarAheadSec)}s.`
          : pos === 1
          ? ' Em P1, sem carro à frente por posição.'
          : '';
      const behindTxt =
        facts.standings.gapToCarBehindSec !== null
          ? ` Trás a ${formatGapPrecisePt(facts.standings.gapToCarBehindSec)}s.`
          : '';
      const extraStatusTxt =
        hasFreshVisualTyreSit &&
        hasFreshErsSit &&
        hasFreshDamage &&
        f1TelemetryState.visualTyreLabelPt
          ? ` ${f1TelemetryState.visualTyreLabelPt} em ${wear}% e bateria a ${ers}%.`
          : '';
      const calmSitLines = [
        `P${pos}${lapTxt}, ritmo estável.${aheadTxt}${behindTxt}${extraStatusTxt}`,
        `Estás em P${pos}${lapTxt}, corrida controlada.${aheadTxt}${behindTxt}${extraStatusTxt}`,
      ];
      return {
        reply: sanitizeFn(pickRadioVariant('sit_calm', calmSitLines)),
        functionCalls: [],
        searchSources: [],
      };
    }

    const replyFallbackSit = sanitizeFn(
      'A verificar a posição no HUD da pista agora.'
    );
    return {
      reply: replyFallbackSit,
      functionCalls: [
        {
          name: 'analisarTelaWindows',
          args: {
            pergunta:
              'Olhe exclusivamente para o HUD da corrida no ecrã (ex: POS 1/20, P3, Volta) e responda como um Engenheiro de Corrida de Fórmula 1 direto ao ponto em que posição da corrida e em que volta o piloto está neste momento.',
          },
        },
      ],
      searchSources: [],
    };
  }

  // INT-01 HOTFIX 02 (H2-P2-05): Se o turno não pertenceu a nenhum comando local F1 nem ao domínio F1,
  // invalida o contexto conversacional curto de F1 deste utilizador para impedir fugas de entidade.
  if (!isF1RelatedTurnForContextRetention(userMessage)) {
    clearF1ConversationContextForUser(userKey, 'unrelated_turn');
  }

  return null;
}
