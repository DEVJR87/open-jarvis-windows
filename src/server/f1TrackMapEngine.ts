import type {
  F1CarLapDataRecord,
  F1CarMotionRecord,
  F1LiveTelemetryState,
} from './f1TelemetryEngine';

// ============================================================================
// FASE F1.4-A2 + HOTFIX F1.4-A2.1 + HOTFIX F1.4-A2.2 — REAL TRACK MAP ENGINE
// (F1 25 — UDP FORMAT 2026 — 24 CARROS)
// Motor determinístico em memória de reconstrução 2D real do circuito a partir
// exclusivamente da trajetória observada do carro do jogador (Packet 0 + 1 + 2).
// Sem persistência em disco, sem dependências externas, memória limitada.
// ============================================================================

export const F1_TRACK_MAP_BUCKET_SIZE_METERS = 5;
export const F1_TRACK_MAP_MIN_TRACK_LENGTH_M = 200;
export const F1_TRACK_MAP_MAX_TRACK_LENGTH_M = 30000;
export const F1_TRACK_MAP_MAX_BUCKETS = Math.ceil(
  F1_TRACK_MAP_MAX_TRACK_LENGTH_M / F1_TRACK_MAP_BUCKET_SIZE_METERS
); // 6000 buckets máx.
export const F1_TRACK_MAP_PACKET_MAX_AGE_MS = 12000;
export const F1_TRACK_MAP_MAX_FRAME_DELTA = 2;
export const F1_TRACK_MAP_MAX_SESSION_TIME_DELTA_SEC = 0.1;
export const F1_TRACK_MAP_MIN_MOVING_SPEED_MS = 1.5; // ~5.4 km/h — aceita ganchos lentos (<40 km/h), rejeita carro parado
export const F1_TRACK_MAP_MIN_LAP_DISTANCE_DELTA_M = 0.001;
export const F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M = 25;
export const F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M = 12;
export const F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M = 2.0; // tolerância estrita para fração float32 acima de uint16 trackLength (ex.: Mónaco 3323.958 vs 3323)
export const F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M = 15;
export const F1_TRACK_MAP_MAX_ENDPOINT_CLOSURE_DISTANCE_M = 35;
export const F1_TRACK_MAP_MIN_CLOSURE_COVERAGE = 0.95;
export const F1_TRACK_MAP_MIN_COMPLETE_LAP_COVERAGE = 0.9;
export const F1_TRACK_MAP_MIN_INVALID_CORROBORATION_LAPS = 2;
export const F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET = 10000;
export const F1_TRACK_MAP_NEIGHBOR_SEARCH_BUCKETS = 4;
export const F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M = 18;
export const F1_TRACK_MAP_INVALID_LAP_NEIGHBOR_LATERAL_TOLERANCE_M = 12;
export const F1_TRACK_MAP_FLASHBACK_DEDUP_FRAME_WINDOW = 5;
export const F1_TRACK_MAP_RECENT_PAIRS_CAPACITY = 16;
export const F1_TRACK_MAP_SUPPORTED_FORMAT = 2026;
export const F1_TRACK_MAP_MAX_CARS_2026 = 24;

const BUCKET_FLAG_CLEAN = 1;
const BUCKET_FLAG_INVALID = 2;

export type F1TrackMapSource =
  | 'none'
  | 'player_live_partial'
  | 'player_confirmed';

export type F1TrackMapIngestRejectReason =
  | 'accepted'
  | 'unsupported_format'
  | 'missing_session_or_track'
  | 'invalid_player_index'
  | 'missing_motion_or_lap'
  | 'not_player_car'
  | 'session_uid_mismatch'
  | 'stale_packet'
  | 'pre_flashback_packet'
  | 'motion_lap_misaligned'
  | 'duplicate_or_reused_frame'
  | 'non_finite_coordinates'
  | 'invalid_lap_distance'
  | 'in_pit_lane'
  | 'inactive_result_status'
  | 'invalid_driver_status'
  | 'invalid_lap'
  | 'stationary_car'
  | 'no_forward_progression'
  | 'spatial_outlier';

export interface F1TrackMapPoint {
  x: number;
  z: number;
  bucketIndex: number;
  lapDistanceM: number;
}

export type F1TrackMapSegment = F1TrackMapPoint[];

export interface F1TrackMapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  height: number;
}

export interface F1TrackMapFreshness {
  fresh: boolean;
  sessionFresh: boolean;
  sampleFresh: boolean;
  ageMs: number | null;
  sessionAgeMs: number | null;
  lastSampleAtMs: number | null;
  confirmedLaps: number;
  pendingLapBuckets: number;
}

export interface F1TrackMapSnapshot {
  available: boolean;
  trackId: number | null;
  trackLength: number | null;
  bucketSizeMeters: number;
  coverage: number;
  observedBuckets: number;
  totalBuckets: number;
  closed: boolean;
  segments: F1TrackMapSegment[];
  bounds: F1TrackMapBounds | null;
  referenceCarIdx: number | null;
  updatedAtMs: number | null;
  source: F1TrackMapSource;
  freshness: F1TrackMapFreshness;
}

export interface F1TrackMapSampleInput {
  packetFormat: number;
  sessionUID: string;
  trackId: number | null;
  trackLength: number | null;
  sessionType: number | null;
  playerCarIndex: number;
  motion: F1CarMotionRecord | null | undefined;
  lap: F1CarLapDataRecord | null | undefined;
  nowMs?: number;
}

export interface F1TrackMapIngestResult {
  accepted: boolean;
  reason: F1TrackMapIngestRejectReason;
  bucketIndex: number | null;
  lapConfirmed: boolean;
}

export interface F1TrackMapMemoryStats {
  totalBuckets: number;
  typedArrayBytes: number;
  maxTheoreticalTypedArrayBytes: number;
  confirmedObservedBuckets: number;
  pendingObservedBuckets: number;
  confirmedValidLaps: number;
  cachedSegmentsCount: number;
  cachedPointsCount: number;
}

interface F1TrackMapBoundarySample {
  x: number;
  z: number;
  lapDistance: number;
  bucketIndex: number;
  frameIdentifier: number;
  isClean: boolean;
}

interface F1TrackMapChallenger {
  bucketIdx: number;
  sumX: number;
  sumZ: number;
  count: number;
  lapDistance: number;
  frameIdentifier: number;
  bucketFlags: number;
}

interface F1TrackMapRecentPairRecord {
  sessionUID: string;
  motionFrame: number;
  lapFrame: number;
  frameDelta: number;
  sessionTimeDelta: number;
}

interface F1TrackMapProvisionalUndo {
  sessionUID: string;
  motionFrame: number;
  lapFrame: number;
  frameDelta: number;
  sessionTimeDelta: number;
  bucketIdx: number;
  prevBucketSumX: number;
  prevBucketSumZ: number;
  prevBucketCount: number;
  prevBucketTrusted: number;
  prevBucketMinFrame: number;
  prevBucketMaxFrame: number;
  prevBucketFlags: number;
  corroboratedNeighborIdx: number | null;
  prevCorroboratedNeighborTrusted: number;
  promotedChallengerIdx: number | null;
  prevPromotedSumX: number;
  prevPromotedSumZ: number;
  prevPromotedCount: number;
  prevPromotedTrusted: number;
  prevPromotedMinFrame: number;
  prevPromotedMaxFrame: number;
  prevPromotedFlags: number;
  prevPendingChallenger: F1TrackMapChallenger | null;
  prevPendingObservedBuckets: number;
  prevPendingLapNum: number | null;
  prevPendingLapMinDistance: number | null;
  prevPendingLapMaxDistance: number | null;
  prevPendingLapSportingInvalid: boolean;
  prevPendingFirstInvalidFrame: number | null;
  prevPendingStartSample: F1TrackMapBoundarySample | null;
  prevPendingEndSample: F1TrackMapBoundarySample | null;
  prevPendingStartCandidates: F1TrackMapBoundarySample[];
  prevPendingEndCandidates: F1TrackMapBoundarySample[];
  prevLastAcceptedLapNum: number | null;
  prevLastAcceptedLapDistance: number | null;
  prevLastAcceptedX: number | null;
  prevLastAcceptedZ: number | null;
  prevLastAcceptedSessionTime: number | null;
  prevLastAcceptedTrusted: boolean;
  prevUpdatedAtMs: number | null;
}

interface F1TrackMapInternalState {
  sessionUID: string;
  trackId: number | null;
  trackLength: number | null;
  sessionType: number | null;
  referenceCarIdx: number | null;
  totalBuckets: number;

  // Camada confirmada (preservada em FLBK e entre voltas; apenas limpa em mudança de sessão/pista/carro/formato)
  confirmedSumX: Float64Array | null;
  confirmedSumZ: Float64Array | null;
  confirmedCount: Uint32Array | null;
  confirmedObservedBuckets: number;
  confirmedValidLaps: number;
  geometryConfirmed: boolean;
  confirmedStartSample: F1TrackMapBoundarySample | null;
  confirmedEndSample: F1TrackMapBoundarySample | null;

  // Camada intermédia multi-volta validada (preservada entre voltas e em FLBK; acumula segmentos complementares)
  stagedSumX: Float64Array | null;
  stagedSumZ: Float64Array | null;
  stagedCount: Uint32Array | null;
  stagedLapPasses: Uint16Array | null;
  stagedCleanFlags: Uint8Array | null;
  stagedPromoted: Uint8Array | null;
  stagedObservedBuckets: number;
  stagedStartCandidates: F1TrackMapBoundarySample[];
  stagedEndCandidates: F1TrackMapBoundarySample[];

  // Camada pendente da volta atual em curso (revertida seletivamente por targetFrame em FLBK)
  pendingSumX: Float64Array | null;
  pendingSumZ: Float64Array | null;
  pendingCount: Uint32Array | null;
  pendingTrusted: Uint8Array | null;
  pendingMinFrame: Uint32Array | null;
  pendingMaxFrame: Uint32Array | null;
  pendingBucketFlags: Uint8Array | null;
  pendingObservedBuckets: number;
  pendingLapNum: number | null;
  pendingLapMinDistance: number | null;
  pendingLapMaxDistance: number | null;
  pendingLapInPit: boolean;
  pendingFirstPitFrame: number | null;
  pendingLapSportingInvalid: boolean;
  pendingFirstInvalidFrame: number | null;
  pendingLapHadFlashback: boolean;
  pendingStartSample: F1TrackMapBoundarySample | null;
  pendingEndSample: F1TrackMapBoundarySample | null;
  pendingStartCandidates: F1TrackMapBoundarySample[];
  pendingEndCandidates: F1TrackMapBoundarySample[];
  pendingChallenger: F1TrackMapChallenger | null;

  // Controlo de progressão real e sincronização Motion <-> LapData (identidade conjunta limitada)
  lastAcceptedLapNum: number | null;
  lastAcceptedLapDistance: number | null;
  lastAcceptedX: number | null;
  lastAcceptedZ: number | null;
  lastAcceptedSessionTime: number | null;
  lastAcceptedTrusted: boolean;
  recentIngestedPairs: F1TrackMapRecentPairRecord[];
  lastProvisionalUndo: F1TrackMapProvisionalUndo | null;
  flashbackMinOverallFrame: number | null;
  lastFlashbackOverallFrame: number | null;
  lastFlashbackTargetFrame: number | null;

  updatedAtMs: number | null;
  lastResetReason: string;

  // Cache lazy do snapshot geométrico (reconstruído apenas quando dirty em leitura HTTP)
  snapshotDirty: boolean;
  cachedSegments: F1TrackMapSegment[];
  cachedBounds: F1TrackMapBounds | null;
  cachedObservedBuckets: number;
  cachedCoverage: number;
  cachedClosed: boolean;
}

const trackMapState: F1TrackMapInternalState = {
  sessionUID: '',
  trackId: null,
  trackLength: null,
  sessionType: null,
  referenceCarIdx: null,
  totalBuckets: 0,

  confirmedSumX: null,
  confirmedSumZ: null,
  confirmedCount: null,
  confirmedObservedBuckets: 0,
  confirmedValidLaps: 0,
  geometryConfirmed: false,
  confirmedStartSample: null,
  confirmedEndSample: null,

  stagedSumX: null,
  stagedSumZ: null,
  stagedCount: null,
  stagedLapPasses: null,
  stagedCleanFlags: null,
  stagedPromoted: null,
  stagedObservedBuckets: 0,
  stagedStartCandidates: [],
  stagedEndCandidates: [],

  pendingSumX: null,
  pendingSumZ: null,
  pendingCount: null,
  pendingTrusted: null,
  pendingMinFrame: null,
  pendingMaxFrame: null,
  pendingBucketFlags: null,
  pendingObservedBuckets: 0,
  pendingLapNum: null,
  pendingLapMinDistance: null,
  pendingLapMaxDistance: null,
  pendingLapInPit: false,
  pendingFirstPitFrame: null,
  pendingLapSportingInvalid: false,
  pendingFirstInvalidFrame: null,
  pendingLapHadFlashback: false,
  pendingStartSample: null,
  pendingEndSample: null,
  pendingStartCandidates: [],
  pendingEndCandidates: [],
  pendingChallenger: null,

  lastAcceptedLapNum: null,
  lastAcceptedLapDistance: null,
  lastAcceptedX: null,
  lastAcceptedZ: null,
  lastAcceptedSessionTime: null,
  lastAcceptedTrusted: false,
  recentIngestedPairs: [],
  lastProvisionalUndo: null,
  flashbackMinOverallFrame: null,
  lastFlashbackOverallFrame: null,
  lastFlashbackTargetFrame: null,

  updatedAtMs: null,
  lastResetReason: 'init',

  snapshotDirty: true,
  cachedSegments: [],
  cachedBounds: null,
  cachedObservedBuckets: 0,
  cachedCoverage: 0,
  cachedClosed: false,
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function uint32FrameDistance(a: number, b: number): number {
  const diff = (a - b) >>> 0;
  return diff <= 0x7fffffff ? diff : (b - a) >>> 0;
}

function isUint32StrictlyAfter(candidate: number, reference: number): boolean {
  const c = candidate >>> 0;
  const r = reference >>> 0;
  if (c === r) return false;
  const diff = (c - r) >>> 0;
  return diff > 0 && diff < 0x80000000;
}

function isUint32StrictlyBefore(candidate: number, reference: number): boolean {
  return isUint32StrictlyAfter(reference, candidate);
}

function maxExpectedNeighborDistance(
  bucketGap: number,
  lateralToleranceM = F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M
): number {
  return bucketGap * F1_TRACK_MAP_BUCKET_SIZE_METERS + lateralToleranceM;
}

function isStrictlyBetterPair(
  newFrameDelta: number,
  newTimeDelta: number,
  oldFrameDelta: number,
  oldTimeDelta: number
): boolean {
  if (newFrameDelta !== oldFrameDelta) {
    return newFrameDelta < oldFrameDelta;
  }
  return newTimeDelta < oldTimeDelta - 1e-6;
}

function recordRecentIngestedPair(rec: F1TrackMapRecentPairRecord): void {
  trackMapState.recentIngestedPairs.push(rec);
  if (
    trackMapState.recentIngestedPairs.length >
    F1_TRACK_MAP_RECENT_PAIRS_CAPACITY
  ) {
    trackMapState.recentIngestedPairs.shift();
  }
}

function removeRecentIngestedPair(
  sessionUID: string,
  motionFrame: number,
  lapFrame: number
): void {
  for (let i = trackMapState.recentIngestedPairs.length - 1; i >= 0; i--) {
    const r = trackMapState.recentIngestedPairs[i];
    if (
      r.sessionUID === sessionUID &&
      r.motionFrame === motionFrame &&
      r.lapFrame === lapFrame
    ) {
      trackMapState.recentIngestedPairs.splice(i, 1);
      return;
    }
  }
}

function cloneChallenger(
  ch: F1TrackMapChallenger | null
): F1TrackMapChallenger | null {
  return ch ? { ...ch } : null;
}

function rollbackLastProvisionalUndo(): void {
  const undo = trackMapState.lastProvisionalUndo;
  if (!undo) return;

  const {
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
    pendingMinFrame,
    pendingMaxFrame,
    pendingBucketFlags,
  } = trackMapState;
  if (
    pendingSumX &&
    pendingSumZ &&
    pendingCount &&
    pendingTrusted &&
    pendingMinFrame &&
    pendingMaxFrame &&
    pendingBucketFlags
  ) {
    pendingSumX[undo.bucketIdx] = undo.prevBucketSumX;
    pendingSumZ[undo.bucketIdx] = undo.prevBucketSumZ;
    pendingCount[undo.bucketIdx] = undo.prevBucketCount;
    pendingTrusted[undo.bucketIdx] = undo.prevBucketTrusted;
    pendingMinFrame[undo.bucketIdx] = undo.prevBucketMinFrame;
    pendingMaxFrame[undo.bucketIdx] = undo.prevBucketMaxFrame;
    pendingBucketFlags[undo.bucketIdx] = undo.prevBucketFlags;
    if (undo.corroboratedNeighborIdx !== null) {
      pendingTrusted[undo.corroboratedNeighborIdx] =
        undo.prevCorroboratedNeighborTrusted;
    }
    if (undo.promotedChallengerIdx !== null) {
      pendingSumX[undo.promotedChallengerIdx] = undo.prevPromotedSumX;
      pendingSumZ[undo.promotedChallengerIdx] = undo.prevPromotedSumZ;
      pendingCount[undo.promotedChallengerIdx] = undo.prevPromotedCount;
      pendingTrusted[undo.promotedChallengerIdx] = undo.prevPromotedTrusted;
      pendingMinFrame[undo.promotedChallengerIdx] = undo.prevPromotedMinFrame;
      pendingMaxFrame[undo.promotedChallengerIdx] = undo.prevPromotedMaxFrame;
      pendingBucketFlags[undo.promotedChallengerIdx] = undo.prevPromotedFlags;
    }
  }

  trackMapState.pendingChallenger = undo.prevPendingChallenger;
  trackMapState.pendingObservedBuckets = undo.prevPendingObservedBuckets;
  trackMapState.pendingLapNum = undo.prevPendingLapNum;
  trackMapState.pendingLapMinDistance = undo.prevPendingLapMinDistance;
  trackMapState.pendingLapMaxDistance = undo.prevPendingLapMaxDistance;
  trackMapState.pendingLapSportingInvalid = undo.prevPendingLapSportingInvalid;
  trackMapState.pendingFirstInvalidFrame = undo.prevPendingFirstInvalidFrame;
  trackMapState.pendingStartSample = undo.prevPendingStartSample;
  trackMapState.pendingEndSample = undo.prevPendingEndSample;
  trackMapState.pendingStartCandidates = undo.prevPendingStartCandidates;
  trackMapState.pendingEndCandidates = undo.prevPendingEndCandidates;
  trackMapState.lastAcceptedLapNum = undo.prevLastAcceptedLapNum;
  trackMapState.lastAcceptedLapDistance = undo.prevLastAcceptedLapDistance;
  trackMapState.lastAcceptedX = undo.prevLastAcceptedX;
  trackMapState.lastAcceptedZ = undo.prevLastAcceptedZ;
  trackMapState.lastAcceptedSessionTime = undo.prevLastAcceptedSessionTime;
  trackMapState.lastAcceptedTrusted = undo.prevLastAcceptedTrusted;
  trackMapState.updatedAtMs = undo.prevUpdatedAtMs;
  trackMapState.snapshotDirty = true;

  removeRecentIngestedPair(undo.sessionUID, undo.motionFrame, undo.lapFrame);
  trackMapState.lastProvisionalUndo = null;
}

function cloneBoundarySample(
  s: F1TrackMapBoundarySample | null
): F1TrackMapBoundarySample | null {
  return s ? { ...s } : null;
}

function cloneBoundarySampleList(
  list: F1TrackMapBoundarySample[]
): F1TrackMapBoundarySample[] {
  return list.map((item) => ({ ...item }));
}

function resetLiveProgressionTrackers(): void {
  trackMapState.pendingChallenger = null;
  trackMapState.lastAcceptedLapNum = null;
  trackMapState.lastAcceptedLapDistance = null;
  trackMapState.lastAcceptedX = null;
  trackMapState.lastAcceptedZ = null;
  trackMapState.lastAcceptedSessionTime = null;
  trackMapState.lastAcceptedTrusted = false;
  trackMapState.lastProvisionalUndo = null;
}

function clearPendingLapBuffers(): void {
  if (trackMapState.pendingSumX) trackMapState.pendingSumX.fill(0);
  if (trackMapState.pendingSumZ) trackMapState.pendingSumZ.fill(0);
  if (trackMapState.pendingCount) trackMapState.pendingCount.fill(0);
  if (trackMapState.pendingTrusted) trackMapState.pendingTrusted.fill(0);
  if (trackMapState.pendingMinFrame) trackMapState.pendingMinFrame.fill(0);
  if (trackMapState.pendingMaxFrame) trackMapState.pendingMaxFrame.fill(0);
  if (trackMapState.pendingBucketFlags) trackMapState.pendingBucketFlags.fill(0);
  trackMapState.pendingObservedBuckets = 0;
  trackMapState.pendingLapNum = null;
  trackMapState.pendingLapMinDistance = null;
  trackMapState.pendingLapMaxDistance = null;
  trackMapState.pendingLapInPit = false;
  trackMapState.pendingFirstPitFrame = null;
  trackMapState.pendingLapSportingInvalid = false;
  trackMapState.pendingFirstInvalidFrame = null;
  trackMapState.pendingLapHadFlashback = false;
  trackMapState.pendingStartSample = null;
  trackMapState.pendingEndSample = null;
  trackMapState.pendingStartCandidates = [];
  trackMapState.pendingEndCandidates = [];
  resetLiveProgressionTrackers();
  trackMapState.snapshotDirty = true;
}

function allocateTrackBuffers(
  sessionUID: string,
  trackId: number,
  trackLength: number,
  sessionType: number | null,
  playerCarIndex: number
): void {
  const totalBuckets = Math.min(
    F1_TRACK_MAP_MAX_BUCKETS,
    Math.max(1, Math.ceil(trackLength / F1_TRACK_MAP_BUCKET_SIZE_METERS))
  );

  trackMapState.sessionUID = sessionUID;
  trackMapState.trackId = trackId;
  trackMapState.trackLength = trackLength;
  trackMapState.sessionType = sessionType;
  trackMapState.referenceCarIdx = playerCarIndex;
  trackMapState.totalBuckets = totalBuckets;

  trackMapState.confirmedSumX = new Float64Array(totalBuckets);
  trackMapState.confirmedSumZ = new Float64Array(totalBuckets);
  trackMapState.confirmedCount = new Uint32Array(totalBuckets);
  trackMapState.confirmedObservedBuckets = 0;
  trackMapState.confirmedValidLaps = 0;
  trackMapState.geometryConfirmed = false;
  trackMapState.confirmedStartSample = null;
  trackMapState.confirmedEndSample = null;

  trackMapState.stagedSumX = new Float64Array(totalBuckets);
  trackMapState.stagedSumZ = new Float64Array(totalBuckets);
  trackMapState.stagedCount = new Uint32Array(totalBuckets);
  trackMapState.stagedLapPasses = new Uint16Array(totalBuckets);
  trackMapState.stagedCleanFlags = new Uint8Array(totalBuckets);
  trackMapState.stagedPromoted = new Uint8Array(totalBuckets);
  trackMapState.stagedObservedBuckets = 0;
  trackMapState.stagedStartCandidates = [];
  trackMapState.stagedEndCandidates = [];

  trackMapState.pendingSumX = new Float64Array(totalBuckets);
  trackMapState.pendingSumZ = new Float64Array(totalBuckets);
  trackMapState.pendingCount = new Uint32Array(totalBuckets);
  trackMapState.pendingTrusted = new Uint8Array(totalBuckets);
  trackMapState.pendingMinFrame = new Uint32Array(totalBuckets);
  trackMapState.pendingMaxFrame = new Uint32Array(totalBuckets);
  trackMapState.pendingBucketFlags = new Uint8Array(totalBuckets);
  trackMapState.pendingObservedBuckets = 0;
  trackMapState.pendingLapNum = null;
  trackMapState.pendingLapMinDistance = null;
  trackMapState.pendingLapMaxDistance = null;
  trackMapState.pendingLapInPit = false;
  trackMapState.pendingFirstPitFrame = null;
  trackMapState.pendingLapSportingInvalid = false;
  trackMapState.pendingFirstInvalidFrame = null;
  trackMapState.pendingLapHadFlashback = false;
  trackMapState.pendingStartSample = null;
  trackMapState.pendingEndSample = null;
  trackMapState.pendingStartCandidates = [];
  trackMapState.pendingEndCandidates = [];
  trackMapState.pendingChallenger = null;

  trackMapState.lastAcceptedLapNum = null;
  trackMapState.lastAcceptedLapDistance = null;
  trackMapState.lastAcceptedX = null;
  trackMapState.lastAcceptedZ = null;
  trackMapState.lastAcceptedSessionTime = null;
  trackMapState.lastAcceptedTrusted = false;
  trackMapState.recentIngestedPairs = [];
  trackMapState.lastProvisionalUndo = null;
  trackMapState.flashbackMinOverallFrame = null;
  trackMapState.lastFlashbackOverallFrame = null;
  trackMapState.lastFlashbackTargetFrame = null;

  trackMapState.updatedAtMs = null;
  trackMapState.snapshotDirty = true;
  trackMapState.cachedSegments = [];
  trackMapState.cachedBounds = null;
  trackMapState.cachedObservedBuckets = 0;
  trackMapState.cachedCoverage = 0;
  trackMapState.cachedClosed = false;
}

/**
 * Reinicia integralmente o estado em memória do mapa real do circuito.
 * Deve ser chamado em mudança de sessão, pista, formato UDP ou carro do jogador.
 */
export function resetF1TrackMapState(reason = 'manual_reset'): void {
  trackMapState.sessionUID = '';
  trackMapState.trackId = null;
  trackMapState.trackLength = null;
  trackMapState.sessionType = null;
  trackMapState.referenceCarIdx = null;
  trackMapState.totalBuckets = 0;

  trackMapState.confirmedSumX = null;
  trackMapState.confirmedSumZ = null;
  trackMapState.confirmedCount = null;
  trackMapState.confirmedObservedBuckets = 0;
  trackMapState.confirmedValidLaps = 0;
  trackMapState.geometryConfirmed = false;
  trackMapState.confirmedStartSample = null;
  trackMapState.confirmedEndSample = null;

  trackMapState.stagedSumX = null;
  trackMapState.stagedSumZ = null;
  trackMapState.stagedCount = null;
  trackMapState.stagedLapPasses = null;
  trackMapState.stagedCleanFlags = null;
  trackMapState.stagedPromoted = null;
  trackMapState.stagedObservedBuckets = 0;
  trackMapState.stagedStartCandidates = [];
  trackMapState.stagedEndCandidates = [];

  trackMapState.pendingSumX = null;
  trackMapState.pendingSumZ = null;
  trackMapState.pendingCount = null;
  trackMapState.pendingTrusted = null;
  trackMapState.pendingMinFrame = null;
  trackMapState.pendingMaxFrame = null;
  trackMapState.pendingBucketFlags = null;
  trackMapState.pendingObservedBuckets = 0;
  trackMapState.pendingLapNum = null;
  trackMapState.pendingLapMinDistance = null;
  trackMapState.pendingLapMaxDistance = null;
  trackMapState.pendingLapInPit = false;
  trackMapState.pendingFirstPitFrame = null;
  trackMapState.pendingLapSportingInvalid = false;
  trackMapState.pendingFirstInvalidFrame = null;
  trackMapState.pendingLapHadFlashback = false;
  trackMapState.pendingStartSample = null;
  trackMapState.pendingEndSample = null;
  trackMapState.pendingStartCandidates = [];
  trackMapState.pendingEndCandidates = [];
  trackMapState.pendingChallenger = null;

  trackMapState.lastAcceptedLapNum = null;
  trackMapState.lastAcceptedLapDistance = null;
  trackMapState.lastAcceptedX = null;
  trackMapState.lastAcceptedZ = null;
  trackMapState.lastAcceptedSessionTime = null;
  trackMapState.lastAcceptedTrusted = false;
  trackMapState.recentIngestedPairs = [];
  trackMapState.lastProvisionalUndo = null;
  trackMapState.flashbackMinOverallFrame = null;
  trackMapState.lastFlashbackOverallFrame = null;
  trackMapState.lastFlashbackTargetFrame = null;

  trackMapState.updatedAtMs = null;
  trackMapState.lastResetReason = reason;

  trackMapState.snapshotDirty = true;
  trackMapState.cachedSegments = [];
  trackMapState.cachedBounds = null;
  trackMapState.cachedObservedBuckets = 0;
  trackMapState.cachedCoverage = 0;
  trackMapState.cachedClosed = false;
}

function prunePendingBucketsFromTargetFrame(targetFrame: number): void {
  const {
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
    pendingMinFrame,
    pendingMaxFrame,
    pendingBucketFlags,
    totalBuckets,
    trackLength,
  } = trackMapState;

  if (
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingTrusted ||
    !pendingMinFrame ||
    !pendingMaxFrame ||
    !pendingBucketFlags ||
    totalBuckets <= 0
  ) {
    return;
  }

  let survivingBuckets = 0;
  let minSurvivingBucket = -1;
  let maxSurvivingBucket = -1;

  for (let b = 0; b < totalBuckets; b++) {
    if (pendingCount[b] === 0) continue;
    // Conserva apenas buckets cuja última amostra ocorreu estritamente ANTES do frame alvo do Flashback.
    // Qualquer bucket tocado no frame de recuo ou posteriormente pertence à trajetória desfeita -> revertido.
    if (isUint32StrictlyBefore(pendingMaxFrame[b], targetFrame)) {
      survivingBuckets += 1;
      if (minSurvivingBucket < 0) minSurvivingBucket = b;
      maxSurvivingBucket = b;
    } else {
      pendingSumX[b] = 0;
      pendingSumZ[b] = 0;
      pendingCount[b] = 0;
      pendingTrusted[b] = 0;
      pendingMinFrame[b] = 0;
      pendingMaxFrame[b] = 0;
      pendingBucketFlags[b] = 0;
    }
  }

  trackMapState.pendingObservedBuckets = survivingBuckets;

  // Filtrar candidatos de fronteira pendentes pertencentes à trajetória desfeita
  trackMapState.pendingStartCandidates =
    trackMapState.pendingStartCandidates.filter(
      (c) =>
        isUint32StrictlyBefore(c.frameIdentifier, targetFrame) &&
        pendingCount[c.bucketIndex] > 0
    );
  trackMapState.pendingEndCandidates =
    trackMapState.pendingEndCandidates.filter(
      (c) =>
        isUint32StrictlyBefore(c.frameIdentifier, targetFrame) &&
        pendingCount[c.bucketIndex] > 0
    );

  let bestStart: F1TrackMapBoundarySample | null = null;
  for (let i = 0; i < trackMapState.pendingStartCandidates.length; i++) {
    const cand = trackMapState.pendingStartCandidates[i];
    if (!bestStart || cand.lapDistance < bestStart.lapDistance) {
      bestStart = cand;
    }
  }
  trackMapState.pendingStartSample = bestStart;

  let bestEnd: F1TrackMapBoundarySample | null = null;
  for (let i = 0; i < trackMapState.pendingEndCandidates.length; i++) {
    const cand = trackMapState.pendingEndCandidates[i];
    if (!bestEnd || cand.lapDistance > bestEnd.lapDistance) {
      bestEnd = cand;
    }
  }
  trackMapState.pendingEndSample = bestEnd;

  // Recalcular envelope longitudinal da volta pendente a partir dos buckets sobreviventes
  if (survivingBuckets === 0) {
    trackMapState.pendingLapNum = null;
    trackMapState.pendingLapMinDistance = null;
    trackMapState.pendingLapMaxDistance = null;
    trackMapState.pendingLapInPit = false;
    trackMapState.pendingFirstPitFrame = null;
    trackMapState.pendingLapSportingInvalid = false;
    trackMapState.pendingFirstInvalidFrame = null;
    trackMapState.pendingLapHadFlashback = false;
  } else {
    trackMapState.pendingLapMinDistance =
      bestStart !== null
        ? bestStart.lapDistance
        : minSurvivingBucket * F1_TRACK_MAP_BUCKET_SIZE_METERS;
    const approxMaxDist =
      (maxSurvivingBucket + 1) * F1_TRACK_MAP_BUCKET_SIZE_METERS;
    trackMapState.pendingLapMaxDistance =
      bestEnd !== null
        ? bestEnd.lapDistance
        : trackLength !== null
        ? Math.min(trackLength, approxMaxDist)
        : approxMaxDist;

    if (
      trackMapState.pendingFirstInvalidFrame !== null &&
      !isUint32StrictlyBefore(
        trackMapState.pendingFirstInvalidFrame,
        targetFrame
      )
    ) {
      trackMapState.pendingLapSportingInvalid = false;
      trackMapState.pendingFirstInvalidFrame = null;
    }
    if (
      trackMapState.pendingFirstPitFrame !== null &&
      !isUint32StrictlyBefore(trackMapState.pendingFirstPitFrame, targetFrame)
    ) {
      trackMapState.pendingLapInPit = false;
      trackMapState.pendingFirstPitFrame = null;
    }
    trackMapState.pendingLapHadFlashback = true;
  }

  trackMapState.snapshotDirty = true;
}

/**
 * Trata evento FLBK (Flashback) ou recuo legítimo de frameIdentifier:
 * - Preserva integralmente a geometria confirmada e a camada intermédia multi-volta (staged);
 * - Quando flashbackTargetFrame é conhecido, reverte seletivamente apenas os buckets pendentes
 *   toccados no frame de recuo ou posteriormente, preservando toda a geometria válida anterior;
 * - Quando flashbackTargetFrame não está disponível, aplica recuperação conservadora sobre pending;
 * - Deduplica eventos FLBK repetidos/duplicados (com suporte a wraparound uint32);
 * - Repõe os estados de progressão longitudinal e temporal para evitar falsos no_forward_progression;
 * - Preserva a barreira de frames overallFrameIdentifier pós-Flashback.
 */
export function handleF1TrackMapFlashback(
  flashbackOverallFrame?: number | null,
  flashbackTargetFrame?: number | null
): void {
  const normalizedOverall =
    typeof flashbackOverallFrame === 'number' &&
    Number.isFinite(flashbackOverallFrame) &&
    flashbackOverallFrame >= 0
      ? flashbackOverallFrame >>> 0
      : null;
  const normalizedTarget =
    typeof flashbackTargetFrame === 'number' &&
    Number.isFinite(flashbackTargetFrame) &&
    flashbackTargetFrame >= 0
      ? flashbackTargetFrame >>> 0
      : null;

  // Deduplicação de FLBK duplicado ou re-disparo dentro da mesma janela curta de frames
  if (
    normalizedOverall !== null &&
    trackMapState.lastFlashbackOverallFrame !== null
  ) {
    const sameOverall =
      normalizedOverall === trackMapState.lastFlashbackOverallFrame;
    const withinWindow =
      uint32FrameDistance(
        normalizedOverall,
        trackMapState.lastFlashbackOverallFrame
      ) <= F1_TRACK_MAP_FLASHBACK_DEDUP_FRAME_WINDOW;

    if (sameOverall) {
      if (
        normalizedTarget !== null &&
        trackMapState.lastFlashbackTargetFrame !== null &&
        isUint32StrictlyBefore(
          normalizedTarget,
          trackMapState.lastFlashbackTargetFrame
        )
      ) {
        trackMapState.lastFlashbackTargetFrame = normalizedTarget;
        prunePendingBucketsFromTargetFrame(normalizedTarget);
        resetLiveProgressionTrackers();
        trackMapState.recentIngestedPairs = [];
      }
      return;
    }

    if (
      withinWindow &&
      normalizedTarget !== null &&
      trackMapState.lastFlashbackTargetFrame !== null &&
      uint32FrameDistance(
        normalizedTarget,
        trackMapState.lastFlashbackTargetFrame
      ) <= F1_TRACK_MAP_FLASHBACK_DEDUP_FRAME_WINDOW
    ) {
      if (
        isUint32StrictlyBefore(
          normalizedTarget,
          trackMapState.lastFlashbackTargetFrame
        )
      ) {
        trackMapState.lastFlashbackTargetFrame = normalizedTarget;
        prunePendingBucketsFromTargetFrame(normalizedTarget);
        resetLiveProgressionTrackers();
        trackMapState.recentIngestedPairs = [];
      }
      // Não avança flashbackMinOverallFrame em re-disparos duplicados do mesmo FLBK
      return;
    }
  }

  if (normalizedOverall !== null) {
    trackMapState.lastFlashbackOverallFrame = normalizedOverall;
    if (
      trackMapState.flashbackMinOverallFrame === null ||
      isUint32StrictlyAfter(
        normalizedOverall,
        trackMapState.flashbackMinOverallFrame
      )
    ) {
      trackMapState.flashbackMinOverallFrame = normalizedOverall;
    }
  }
  trackMapState.lastFlashbackTargetFrame = normalizedTarget;

  if (normalizedTarget !== null) {
    prunePendingBucketsFromTargetFrame(normalizedTarget);
  } else {
    // Sem frame alvo de recuo: recuperação conservadora limpa apenas pending,
    // preservando integralmente confirmed e staged.
    clearPendingLapBuffers();
  }

  resetLiveProgressionTrackers();
  trackMapState.recentIngestedPairs = [];
  trackMapState.snapshotDirty = true;
}

interface NeighborBucketRef {
  bucketIdx: number;
  gap: number;
  x: number;
  z: number;
  trusted: boolean;
  fromPending: boolean;
}

function isStagedBucketTrusted(idx: number): boolean {
  const { stagedCount, stagedCleanFlags, stagedLapPasses } = trackMapState;
  if (!stagedCount || !stagedCleanFlags || !stagedLapPasses) return false;
  if (stagedCount[idx] === 0) return false;
  return (
    (stagedCleanFlags[idx] & BUCKET_FLAG_CLEAN) !== 0 ||
    stagedLapPasses[idx] >= F1_TRACK_MAP_MIN_INVALID_CORROBORATION_LAPS
  );
}

function getBucketReferencePoint(
  idx: number,
  requireTrusted: boolean,
  includePending = true
): { x: number; z: number; trusted: boolean; fromPending: boolean } | null {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
  } = trackMapState;
  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingTrusted
  ) {
    return null;
  }

  const cCount = confirmedCount[idx];
  if (cCount > 0) {
    return {
      x: confirmedSumX[idx] / cCount,
      z: confirmedSumZ[idx] / cCount,
      trusted: true,
      fromPending: false,
    };
  }

  const sCount = stagedCount[idx];
  const sTrusted = sCount > 0 && isStagedBucketTrusted(idx);
  if (sCount > 0 && sTrusted) {
    return {
      x: stagedSumX[idx] / sCount,
      z: stagedSumZ[idx] / sCount,
      trusted: true,
      fromPending: false,
    };
  }

  if (includePending) {
    const pCount = pendingCount[idx];
    if (pCount > 0) {
      const isTrusted = pendingTrusted[idx] === 1;
      if (!requireTrusted || isTrusted) {
        return {
          x: pendingSumX[idx] / pCount,
          z: pendingSumZ[idx] / pCount,
          trusted: isTrusted,
          fromPending: true,
        };
      }
    }
  }

  if (!requireTrusted && sCount > 0) {
    return {
      x: stagedSumX[idx] / sCount,
      z: stagedSumZ[idx] / sCount,
      trusted: false,
      fromPending: false,
    };
  }

  return null;
}

function findNearestNeighbor(
  bucketIdx: number,
  direction: -1 | 1,
  requireTrusted: boolean,
  allowCircularWrap = false,
  includePending = true
): NeighborBucketRef | null {
  const total = trackMapState.totalBuckets;
  if (total <= 1) return null;

  for (let k = 1; k <= F1_TRACK_MAP_NEIGHBOR_SEARCH_BUCKETS; k++) {
    let idx = bucketIdx + direction * k;
    if (idx < 0 || idx >= total) {
      if (!allowCircularWrap) break;
      idx = ((idx % total) + total) % total;
    }
    if (idx === bucketIdx) break;

    const pt = getBucketReferencePoint(idx, requireTrusted, includePending);
    if (pt) {
      return {
        bucketIdx: idx,
        gap: k,
        x: pt.x,
        z: pt.z,
        trusted: pt.trusted,
        fromPending: pt.fromPending,
      };
    }
  }
  return null;
}

function evaluateLocalContinuity(
  bucketIdx: number,
  x: number,
  z: number,
  requireTrustedNeighbors: boolean,
  allowCircularWrap = false,
  includePending = true,
  lateralToleranceM = F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M
): {
  hasNeighbor: boolean;
  consistent: boolean;
  corroboratedNeighbor: NeighborBucketRef | null;
} {
  const left = findNearestNeighbor(
    bucketIdx,
    -1,
    requireTrustedNeighbors,
    allowCircularWrap,
    includePending
  );
  const right = findNearestNeighbor(
    bucketIdx,
    1,
    requireTrustedNeighbors,
    allowCircularWrap,
    includePending
  );

  const leftOk =
    left !== null &&
    Math.hypot(x - left.x, z - left.z) <=
      maxExpectedNeighborDistance(left.gap, lateralToleranceM);
  const rightOk =
    right !== null &&
    Math.hypot(x - right.x, z - right.z) <=
      maxExpectedNeighborDistance(right.gap, lateralToleranceM);

  if (left !== null && right !== null) {
    const neighborsAgree =
      Math.hypot(right.x - left.x, right.z - left.z) <=
      maxExpectedNeighborDistance(left.gap + right.gap, lateralToleranceM);
    if (neighborsAgree) {
      const consistent = leftOk && rightOk;
      return {
        hasNeighbor: true,
        consistent,
        corroboratedNeighbor: leftOk ? left : rightOk ? right : null,
      };
    }
    return {
      hasNeighbor: true,
      consistent: leftOk || rightOk,
      corroboratedNeighbor: leftOk ? left : rightOk ? right : null,
    };
  }

  if (left !== null) {
    return {
      hasNeighbor: true,
      consistent: leftOk,
      corroboratedNeighbor: leftOk ? left : null,
    };
  }

  if (right !== null) {
    return {
      hasNeighbor: true,
      consistent: rightOk,
      corroboratedNeighbor: rightOk ? right : null,
    };
  }

  return {
    hasNeighbor: false,
    consistent: false,
    corroboratedNeighbor: null,
  };
}

function upsertBoundaryCandidate(
  list: F1TrackMapBoundarySample[],
  sample: F1TrackMapBoundarySample,
  preferSmallerDistance: boolean,
  forceReplaceBucket: boolean
): void {
  const existingIdx = list.findIndex((c) => c.bucketIndex === sample.bucketIndex);
  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    const cleanUpgrade = sample.isClean && !existing.isClean;
    const cleanDowngrade = !sample.isClean && existing.isClean;
    const isCloser = preferSmallerDistance
      ? sample.lapDistance < existing.lapDistance
      : sample.lapDistance > existing.lapDistance;
    if (forceReplaceBucket || cleanUpgrade || (!cleanDowngrade && isCloser)) {
      list[existingIdx] = sample;
    }
    return;
  }
  // No máximo 4 buckets podem coexistir nos primeiros/últimos 15 m (bucket = 5 m)
  if (list.length < 6) {
    list.push(sample);
  }
}

function updatePendingBoundarySamples(
  bucketIdx: number,
  lapDistance: number,
  x: number,
  z: number,
  trackLength: number,
  frameIdentifier: number,
  isClean: boolean,
  forceReplaceBucket = false
): void {
  if (lapDistance <= F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M) {
    const candidate: F1TrackMapBoundarySample = {
      x,
      z,
      lapDistance,
      bucketIndex: bucketIdx,
      frameIdentifier: frameIdentifier >>> 0,
      isClean,
    };
    upsertBoundaryCandidate(
      trackMapState.pendingStartCandidates,
      candidate,
      true,
      forceReplaceBucket
    );
    const prev = trackMapState.pendingStartSample;
    if (
      !prev ||
      (forceReplaceBucket && prev.bucketIndex === bucketIdx) ||
      (isClean && !prev.isClean) ||
      ((isClean || !prev.isClean) && lapDistance < prev.lapDistance)
    ) {
      trackMapState.pendingStartSample = candidate;
    }
  }

  if (
    lapDistance >= trackLength - F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
    lapDistance <= trackLength + F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M
  ) {
    const candidate: F1TrackMapBoundarySample = {
      x,
      z,
      lapDistance,
      bucketIndex: bucketIdx,
      frameIdentifier: frameIdentifier >>> 0,
      isClean,
    };
    upsertBoundaryCandidate(
      trackMapState.pendingEndCandidates,
      candidate,
      false,
      forceReplaceBucket
    );
    const prev = trackMapState.pendingEndSample;
    if (
      !prev ||
      (forceReplaceBucket && prev.bucketIndex === bucketIdx) ||
      (isClean && !prev.isClean) ||
      ((isClean || !prev.isClean) && lapDistance > prev.lapDistance)
    ) {
      trackMapState.pendingEndSample = candidate;
    }
  }
}

function buildValidatedPendingMask(): {
  validMask: Uint8Array;
  validPendingCount: number;
} {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingBucketFlags,
    totalBuckets,
  } = trackMapState;

  const validMask = new Uint8Array(Math.max(0, totalBuckets));
  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingBucketFlags ||
    totalBuckets <= 0
  ) {
    return { validMask, validPendingCount: 0 };
  }

  let validPendingCount = 0;

  // Passo 1: Validar consistência espacial local de cada bucket pendente
  for (let b = 0; b < totalBuckets; b++) {
    const pCount = pendingCount[b];
    if (pCount === 0) continue;

    const pMeanX = pendingSumX[b] / pCount;
    const pMeanZ = pendingSumZ[b] / pCount;
    const isBucketClean = (pendingBucketFlags[b] & BUCKET_FLAG_CLEAN) !== 0;
    const allowedDivM = isBucketClean
      ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
      : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;
    const allowedLatM = isBucketClean
      ? F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M
      : F1_TRACK_MAP_INVALID_LAP_NEIGHBOR_LATERAL_TOLERANCE_M;

    const cCount = confirmedCount[b];
    if (cCount > 0) {
      const cMeanX = confirmedSumX[b] / cCount;
      const cMeanZ = confirmedSumZ[b] / cCount;
      if (Math.hypot(pMeanX - cMeanX, pMeanZ - cMeanZ) <= allowedDivM) {
        validMask[b] = 1;
        validPendingCount += 1;
      }
      continue;
    }

    const sCount = stagedCount[b];
    if (sCount > 0 && isStagedBucketTrusted(b)) {
      const sMeanX = stagedSumX[b] / sCount;
      const sMeanZ = stagedSumZ[b] / sCount;
      if (Math.hypot(pMeanX - sMeanX, pMeanZ - sMeanZ) <= allowedDivM) {
        validMask[b] = 1;
        validPendingCount += 1;
      }
      continue;
    }

    // Bucket novo ainda não confirmado nem em staged fiável: exigir continuidade espacial local
    const trustedCont = evaluateLocalContinuity(
      b,
      pMeanX,
      pMeanZ,
      true,
      false,
      true,
      allowedLatM
    );
    if (trustedCont.hasNeighbor) {
      if (trustedCont.consistent) {
        validMask[b] = 1;
        validPendingCount += 1;
      }
      continue;
    }

    // Fallback se não houver vizinhos marcados como trusted no raio: consenso com vizinhos diretos
    const anyCont = evaluateLocalContinuity(
      b,
      pMeanX,
      pMeanZ,
      false,
      false,
      true,
      allowedLatM
    );
    if (anyCont.hasNeighbor && anyCont.consistent) {
      validMask[b] = 1;
      validPendingCount += 1;
    }
  }

  // Passo 1b: Rejeitar micro-ilhas isoladas (1-2 buckets) desconectadas da trajetória principal
  let runBuckets: number[] = [];
  const flushRun = () => {
    if (runBuckets.length > 0 && runBuckets.length <= 2) {
      let hasAnchorMember = false;
      for (let i = 0; i < runBuckets.length; i++) {
        const rb = runBuckets[i];
        if (confirmedCount[rb] > 0 || isStagedBucketTrusted(rb)) {
          hasAnchorMember = true;
          break;
        }
      }
      if (!hasAnchorMember) {
        for (let i = 0; i < runBuckets.length; i++) {
          const rb = runBuckets[i];
          if (validMask[rb] === 1) {
            validMask[rb] = 0;
            validPendingCount -= 1;
          }
        }
      }
    }
    runBuckets = [];
  };

  let prevRunBucket = -1;
  let prevRunX = 0;
  let prevRunZ = 0;
  let prevRunClean = true;
  for (let b = 0; b < totalBuckets; b++) {
    if (validMask[b] !== 1) continue;
    const pCount = pendingCount[b];
    const mx = pendingSumX[b] / pCount;
    const mz = pendingSumZ[b] / pCount;
    const curClean = (pendingBucketFlags[b] & BUCKET_FLAG_CLEAN) !== 0;

    if (prevRunBucket >= 0) {
      const gap = b - prevRunBucket;
      const dist = Math.hypot(mx - prevRunX, mz - prevRunZ);
      const latTol =
        curClean && prevRunClean
          ? F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M
          : F1_TRACK_MAP_INVALID_LAP_NEIGHBOR_LATERAL_TOLERANCE_M;
      if (
        gap > F1_TRACK_MAP_NEIGHBOR_SEARCH_BUCKETS ||
        dist > maxExpectedNeighborDistance(gap, latTol)
      ) {
        flushRun();
      }
    }

    runBuckets.push(b);
    prevRunBucket = b;
    prevRunX = mx;
    prevRunZ = mz;
    prevRunClean = curClean;
  }
  flushRun();

  return { validMask, validPendingCount };
}

function updateConfirmedBoundaryFromCandidates(
  candidates: F1TrackMapBoundarySample[],
  isStart: boolean,
  trackLength: number,
  requireMask?: Uint8Array | null
): void {
  const { confirmedSumX, confirmedSumZ, confirmedCount } = trackMapState;
  if (!confirmedSumX || !confirmedSumZ || !confirmedCount) return;

  let best: F1TrackMapBoundarySample | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (cand.bucketIndex < 0 || cand.bucketIndex >= trackMapState.totalBuckets) {
      continue;
    }
    const withinBoundary = isStart
      ? cand.lapDistance <= F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M
      : cand.lapDistance >= trackLength - F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
        cand.lapDistance <=
          trackLength + F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M;
    if (!withinBoundary) continue;
    if (requireMask && requireMask[cand.bucketIndex] !== 1) continue;

    const cCount = confirmedCount[cand.bucketIndex];
    if (cCount === 0) continue;

    const cMeanX = confirmedSumX[cand.bucketIndex] / cCount;
    const cMeanZ = confirmedSumZ[cand.bucketIndex] / cCount;
    const maxDiv = cand.isClean
      ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
      : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;
    if (Math.hypot(cand.x - cMeanX, cand.z - cMeanZ) > maxDiv) continue;

    if (!best) {
      best = cand;
    } else if (cand.isClean && !best.isClean) {
      best = cand;
    } else if (cand.isClean === best.isClean) {
      const betterDist = isStart
        ? cand.lapDistance < best.lapDistance
        : cand.lapDistance > best.lapDistance;
      if (betterDist) best = cand;
    }
  }

  if (!best) return;

  if (isStart) {
    const cur = trackMapState.confirmedStartSample;
    if (
      !cur ||
      (best.isClean && !cur.isClean) ||
      ((best.isClean || !cur.isClean) && best.lapDistance <= cur.lapDistance)
    ) {
      trackMapState.confirmedStartSample = { ...best };
    }
  } else {
    const cur = trackMapState.confirmedEndSample;
    if (
      !cur ||
      (best.isClean && !cur.isClean) ||
      ((best.isClean || !cur.isClean) && best.lapDistance >= cur.lapDistance)
    ) {
      trackMapState.confirmedEndSample = { ...best };
    }
  }
}

/**
 * Colhe buckets localmente validados da volta pendente para a camada `staged` multi-volta,
 * acumulando segmentos complementares sem nunca misturar trajetórias incompatíveis.
 */
function harvestPendingLapIntoStaged(validMask: Uint8Array): number {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    stagedLapPasses,
    stagedCleanFlags,
    stagedPromoted,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingBucketFlags,
    totalBuckets,
    trackLength,
  } = trackMapState;

  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !stagedLapPasses ||
    !stagedCleanFlags ||
    !stagedPromoted ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingBucketFlags ||
    totalBuckets <= 0 ||
    trackLength === null
  ) {
    return 0;
  }

  let harvestedCount = 0;

  for (let b = 0; b < totalBuckets; b++) {
    if (validMask[b] !== 1) continue;
    const pCount = pendingCount[b];
    if (pCount === 0) continue;

    const pFlags = pendingBucketFlags[b];
    const pHasClean = (pFlags & BUCKET_FLAG_CLEAN) !== 0;
    const pMeanX = pendingSumX[b] / pCount;
    const pMeanZ = pendingSumZ[b] / pCount;
    const allowedDivM = pHasClean
      ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
      : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;

    // Se o bucket já está em confirmed, não duplicar em staged (já consolidado)
    const cCount = confirmedCount[b];
    if (cCount > 0) {
      continue;
    }

    const sCount = stagedCount[b];
    if (sCount === 0) {
      const cappedCount = Math.min(F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET, pCount);
      const scale = cappedCount / pCount;
      stagedSumX[b] = pendingSumX[b] * scale;
      stagedSumZ[b] = pendingSumZ[b] * scale;
      stagedCount[b] = cappedCount;
      stagedLapPasses[b] = 1;
      stagedCleanFlags[b] = pFlags;
      stagedPromoted[b] = 0;
      trackMapState.stagedObservedBuckets += 1;
      harvestedCount += 1;
    } else {
      const sMeanX = stagedSumX[b] / sCount;
      const sMeanZ = stagedSumZ[b] / sCount;
      const dist = Math.hypot(pMeanX - sMeanX, pMeanZ - sMeanZ);
      const sHasClean = (stagedCleanFlags[b] & BUCKET_FLAG_CLEAN) !== 0;
      const sPasses = stagedLapPasses[b];

      if (dist <= allowedDivM) {
        const room = F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET - sCount;
        if (room > 0) {
          const addCount = Math.min(room, pCount);
          const scale = addCount / pCount;
          stagedSumX[b] += pendingSumX[b] * scale;
          stagedSumZ[b] += pendingSumZ[b] * scale;
          stagedCount[b] = sCount + addCount;
        }
        stagedLapPasses[b] = Math.min(65535, sPasses + 1);
        stagedCleanFlags[b] = stagedCleanFlags[b] | pFlags;
        harvestedCount += 1;
      } else if (!sHasClean && sPasses === 1 && pHasClean) {
        // Recuperação segura: um bucket staged vindo de apenas 1 volta invalidada (ex.: atalho)
        // nunca sobrevive nem se funde com uma trajetória limpa validada de volta posterior.
        const cappedCount = Math.min(F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET, pCount);
        const scale = cappedCount / pCount;
        stagedSumX[b] = pendingSumX[b] * scale;
        stagedSumZ[b] = pendingSumZ[b] * scale;
        stagedCount[b] = cappedCount;
        stagedLapPasses[b] = 1;
        stagedCleanFlags[b] = pFlags;
        stagedPromoted[b] = 0;
        harvestedCount += 1;
      }
      // Trajetórias incompatíveis nunca são mediadas.
    }
  }

  // Colher candidatos de fronteira validados para stagedStartCandidates / stagedEndCandidates
  for (let i = 0; i < trackMapState.pendingStartCandidates.length; i++) {
    const cand = trackMapState.pendingStartCandidates[i];
    if (
      cand.lapDistance <= F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
      validMask[cand.bucketIndex] === 1
    ) {
      const refCount =
        confirmedCount[cand.bucketIndex] > 0
          ? confirmedCount[cand.bucketIndex]
          : stagedCount[cand.bucketIndex];
      if (refCount > 0) {
        const refX =
          confirmedCount[cand.bucketIndex] > 0
            ? confirmedSumX[cand.bucketIndex] / refCount
            : stagedSumX[cand.bucketIndex] / refCount;
        const refZ =
          confirmedCount[cand.bucketIndex] > 0
            ? confirmedSumZ[cand.bucketIndex] / refCount
            : stagedSumZ[cand.bucketIndex] / refCount;
        const maxDiv = cand.isClean
          ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
          : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;
        if (Math.hypot(cand.x - refX, cand.z - refZ) <= maxDiv) {
          upsertBoundaryCandidate(
            trackMapState.stagedStartCandidates,
            { ...cand },
            true,
            false
          );
        }
      }
    }
  }

  for (let i = 0; i < trackMapState.pendingEndCandidates.length; i++) {
    const cand = trackMapState.pendingEndCandidates[i];
    if (
      cand.lapDistance >= trackLength - F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
      cand.lapDistance <=
        trackLength + F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M &&
      validMask[cand.bucketIndex] === 1
    ) {
      const refCount =
        confirmedCount[cand.bucketIndex] > 0
          ? confirmedCount[cand.bucketIndex]
          : stagedCount[cand.bucketIndex];
      if (refCount > 0) {
        const refX =
          confirmedCount[cand.bucketIndex] > 0
            ? confirmedSumX[cand.bucketIndex] / refCount
            : stagedSumX[cand.bucketIndex] / refCount;
        const refZ =
          confirmedCount[cand.bucketIndex] > 0
            ? confirmedSumZ[cand.bucketIndex] / refCount
            : stagedSumZ[cand.bucketIndex] / refCount;
        const maxDiv = cand.isClean
          ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
          : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;
        if (Math.hypot(cand.x - refX, cand.z - refZ) <= maxDiv) {
          upsertBoundaryCandidate(
            trackMapState.stagedEndCandidates,
            { ...cand },
            false,
            false
          );
        }
      }
    }
  }

  if (harvestedCount > 0) {
    trackMapState.snapshotDirty = true;
  }
  return harvestedCount;
}

/**
 * Promove cobertura geométrica multi-volta validada (`confirmed` + `staged` elegível)
 * para `confirmed` quando atinge >= 90% do circuito sem micro-ilhas, com continuidade local,
 * exigindo que cada bucket `staged` seja limpo OU corroborado em >= 2 voltas distintas.
 * Nunca inflaciona `confirmedValidLaps`.
 */
function tryPromoteStagedToConfirmed(): boolean {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    stagedLapPasses,
    stagedCleanFlags,
    stagedPromoted,
    totalBuckets,
    trackLength,
  } = trackMapState;

  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !stagedLapPasses ||
    !stagedCleanFlags ||
    !stagedPromoted ||
    totalBuckets <= 0 ||
    trackLength === null
  ) {
    return false;
  }

  // Passo 1: Marcar buckets elegíveis (confirmed OU staged limpo OU staged corroborado em >= 2 voltas)
  const eligibleMask = new Uint8Array(totalBuckets);
  let eligibleCount = 0;

  for (let b = 0; b < totalBuckets; b++) {
    if (confirmedCount[b] > 0) {
      eligibleMask[b] = 1;
      eligibleCount += 1;
      continue;
    }
    if (stagedCount[b] > 0 && isStagedBucketTrusted(b)) {
      eligibleMask[b] = 1;
      eligibleCount += 1;
    }
  }

  if (eligibleCount / totalBuckets < F1_TRACK_MAP_MIN_COMPLETE_LAP_COVERAGE) {
    return false;
  }

  // Passo 2: Verificar continuidade espacial e remover micro-ilhas (<= 2 buckets) no conjunto combinado
  const getCombinedEligiblePoint = (
    idx: number
  ): { x: number; z: number; isClean: boolean } | null => {
    if (eligibleMask[idx] !== 1) return null;
    if (confirmedCount[idx] > 0) {
      return {
        x: confirmedSumX[idx] / confirmedCount[idx],
        z: confirmedSumZ[idx] / confirmedCount[idx],
        isClean: true,
      };
    }
    if (stagedCount[idx] > 0) {
      return {
        x: stagedSumX[idx] / stagedCount[idx],
        z: stagedSumZ[idx] / stagedCount[idx],
        isClean: (stagedCleanFlags[idx] & BUCKET_FLAG_CLEAN) !== 0,
      };
    }
    return null;
  };

  let runBuckets: number[] = [];
  const flushRun = () => {
    if (runBuckets.length > 0 && runBuckets.length <= 2) {
      let hasConfirmed = false;
      for (let i = 0; i < runBuckets.length; i++) {
        if (confirmedCount[runBuckets[i]] > 0) {
          hasConfirmed = true;
          break;
        }
      }
      if (!hasConfirmed) {
        for (let i = 0; i < runBuckets.length; i++) {
          const rb = runBuckets[i];
          if (eligibleMask[rb] === 1) {
            eligibleMask[rb] = 0;
            eligibleCount -= 1;
          }
        }
      }
    }
    runBuckets = [];
  };

  let prevIdx = -1;
  let prevX = 0;
  let prevZ = 0;
  let prevClean = true;
  let firstEligibleBucket = -1;
  let lastEligibleBucket = -1;

  for (let b = 0; b < totalBuckets; b++) {
    const pt = getCombinedEligiblePoint(b);
    if (!pt) continue;

    if (prevIdx >= 0) {
      const gap = b - prevIdx;
      const dist = Math.hypot(pt.x - prevX, pt.z - prevZ);
      const latTol =
        pt.isClean && prevClean
          ? F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M
          : F1_TRACK_MAP_INVALID_LAP_NEIGHBOR_LATERAL_TOLERANCE_M;
      if (
        gap > F1_TRACK_MAP_NEIGHBOR_SEARCH_BUCKETS ||
        dist > maxExpectedNeighborDistance(gap, latTol)
      ) {
        flushRun();
      }
    }

    runBuckets.push(b);
    prevIdx = b;
    prevX = pt.x;
    prevZ = pt.z;
    prevClean = pt.isClean;
  }
  flushRun();

  if (eligibleCount / totalBuckets < F1_TRACK_MAP_MIN_COMPLETE_LAP_COVERAGE) {
    return false;
  }

  for (let b = 0; b < totalBuckets; b++) {
    if (eligibleMask[b] === 1) {
      if (firstEligibleBucket < 0) firstEligibleBucket = b;
      lastEligibleBucket = b;
    }
  }

  const startMarginM = Math.max(50, trackLength * 0.05);
  const coversNearStart =
    firstEligibleBucket >= 0 &&
    firstEligibleBucket * F1_TRACK_MAP_BUCKET_SIZE_METERS <= startMarginM;
  const coversNearEnd =
    lastEligibleBucket >= 0 &&
    (lastEligibleBucket + 1) * F1_TRACK_MAP_BUCKET_SIZE_METERS >=
      trackLength - startMarginM;

  if (!coversNearStart || !coversNearEnd) {
    return false;
  }

  // Passo 3: Promover buckets staged elegíveis ainda não promovidos para confirmed
  let newlyPromoted = 0;
  for (let b = 0; b < totalBuckets; b++) {
    if (eligibleMask[b] !== 1) continue;
    const sCount = stagedCount[b];
    if (sCount === 0 || stagedPromoted[b] === 1) continue;

    const cCount = confirmedCount[b];
    if (cCount === 0) {
      confirmedSumX[b] = stagedSumX[b];
      confirmedSumZ[b] = stagedSumZ[b];
      confirmedCount[b] = Math.min(F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET, sCount);
      trackMapState.confirmedObservedBuckets += 1;
      stagedPromoted[b] = 1;
      newlyPromoted += 1;
    } else {
      const cMeanX = confirmedSumX[b] / cCount;
      const cMeanZ = confirmedSumZ[b] / cCount;
      const sMeanX = stagedSumX[b] / sCount;
      const sMeanZ = stagedSumZ[b] / sCount;
      const sClean = (stagedCleanFlags[b] & BUCKET_FLAG_CLEAN) !== 0;
      const maxDiv = sClean
        ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
        : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;
      if (Math.hypot(sMeanX - cMeanX, sMeanZ - cMeanZ) <= maxDiv) {
        const room = F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET - cCount;
        if (room > 0) {
          const addCount = Math.min(room, sCount);
          const scale = addCount / sCount;
          confirmedSumX[b] += stagedSumX[b] * scale;
          confirmedSumZ[b] += stagedSumZ[b] * scale;
          confirmedCount[b] = cCount + addCount;
        }
        stagedPromoted[b] = 1;
        newlyPromoted += 1;
      }
    }
  }

  // Passo 4: Promover amostras reais de fronteira provenientes de staged (sem fabricar pontos)
  const eligibleStartCandidates = trackMapState.stagedStartCandidates.filter(
    (c) =>
      c.isClean ||
      (stagedLapPasses[c.bucketIndex] ?? 0) >=
        F1_TRACK_MAP_MIN_INVALID_CORROBORATION_LAPS
  );
  const eligibleEndCandidates = trackMapState.stagedEndCandidates.filter(
    (c) =>
      c.isClean ||
      (stagedLapPasses[c.bucketIndex] ?? 0) >=
        F1_TRACK_MAP_MIN_INVALID_CORROBORATION_LAPS
  );
  updateConfirmedBoundaryFromCandidates(
    eligibleStartCandidates,
    true,
    trackLength,
    eligibleMask
  );
  updateConfirmedBoundaryFromCandidates(
    eligibleEndCandidates,
    false,
    trackLength,
    eligibleMask
  );

  const wasGeometryConfirmed = trackMapState.geometryConfirmed;
  trackMapState.geometryConfirmed = true;
  trackMapState.snapshotDirty = true;

  return !wasGeometryConfirmed || newlyPromoted > 0;
}

function tryCommitPendingLapIfComplete(): boolean {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
    totalBuckets,
    trackLength,
  } = trackMapState;

  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingTrusted ||
    totalBuckets <= 0 ||
    trackLength === null
  ) {
    return false;
  }

  const { validMask, validPendingCount } = buildValidatedPendingMask();
  if (validPendingCount === 0) {
    return false;
  }

  const startMarginM = Math.max(50, trackLength * 0.05);
  const startedNearStart =
    trackMapState.pendingLapMinDistance !== null &&
    trackMapState.pendingLapMinDistance <= startMarginM;
  const reachedNearEnd =
    trackMapState.pendingLapMaxDistance !== null &&
    trackMapState.pendingLapMaxDistance >= trackLength - startMarginM;

  const isStrictlyCleanCompleteLap =
    !trackMapState.pendingLapInPit &&
    !trackMapState.pendingLapSportingInvalid &&
    !trackMapState.pendingLapHadFlashback &&
    startedNearStart &&
    reachedNearEnd &&
    validPendingCount / totalBuckets >= F1_TRACK_MAP_MIN_COMPLETE_LAP_COVERAGE;

  if (isStrictlyCleanCompleteLap) {
    // Caminho A: Volta única 100% limpa, sem boxes, sem invalidação desportiva e sem Flashback
    for (let b = 0; b < totalBuckets; b++) {
      if (validMask[b] !== 1) continue;
      const pCount = pendingCount[b];
      if (pCount === 0) continue;

      const cCount = confirmedCount[b];
      if (cCount === 0) {
        confirmedSumX[b] = pendingSumX[b];
        confirmedSumZ[b] = pendingSumZ[b];
        confirmedCount[b] = Math.min(
          F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET,
          pCount
        );
        trackMapState.confirmedObservedBuckets += 1;
      } else {
        const room = F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET - cCount;
        if (room > 0) {
          const addCount = Math.min(room, pCount);
          const scale = addCount / pCount;
          confirmedSumX[b] += pendingSumX[b] * scale;
          confirmedSumZ[b] += pendingSumZ[b] * scale;
          confirmedCount[b] = cCount + addCount;
        }
      }
    }

    updateConfirmedBoundaryFromCandidates(
      trackMapState.pendingStartCandidates,
      true,
      trackLength,
      validMask
    );
    updateConfirmedBoundaryFromCandidates(
      trackMapState.pendingEndCandidates,
      false,
      trackLength,
      validMask
    );

    trackMapState.confirmedValidLaps += 1;
    trackMapState.geometryConfirmed = true;
    trackMapState.snapshotDirty = true;
    return true;
  }

  // Caminho B (Correção 3): Acumulação multi-volta controlada via camada `staged`
  // Preserva trabalho validado de voltas parciais, pós-Flashback ou desportivamente invalidadas
  // sem nunca inflacionar `confirmedValidLaps`.
  harvestPendingLapIntoStaged(validMask);
  return tryPromoteStagedToConfirmed();
}

/**
 * Ingestão em tempo real (custo constante limitado O(1)) de um par correlacionado
 * Motion (Packet 0) + LapData (Packet 2) + metadados Session (Packet 1) do jogador.
 * Âmbito exclusivo: F1 25 — UDP Format 2026 (24 carros).
 */
export function ingestF1TrackMapSample(
  input: F1TrackMapSampleInput
): F1TrackMapIngestResult {
  const nowMs = input.nowMs ?? Date.now();

  // 1. Âmbito exclusivo: F1 25 UDP 2026
  if (input.packetFormat !== F1_TRACK_MAP_SUPPORTED_FORMAT) {
    return {
      accepted: false,
      reason: 'unsupported_format',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 2. Validação obrigatória de sessão e circuito (Packet 1)
  if (
    !input.sessionUID ||
    input.trackId === null ||
    !Number.isInteger(input.trackId) ||
    input.trackId < 0 ||
    input.trackId > 100 ||
    input.trackLength === null ||
    !Number.isFinite(input.trackLength) ||
    input.trackLength < F1_TRACK_MAP_MIN_TRACK_LENGTH_M ||
    input.trackLength > F1_TRACK_MAP_MAX_TRACK_LENGTH_M
  ) {
    return {
      accepted: false,
      reason: 'missing_session_or_track',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 3. Índice válido do jogador em UDP 2026 (0..23)
  if (
    !Number.isInteger(input.playerCarIndex) ||
    input.playerCarIndex < 0 ||
    input.playerCarIndex >= F1_TRACK_MAP_MAX_CARS_2026
  ) {
    return {
      accepted: false,
      reason: 'invalid_player_index',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  const { motion, lap } = input;
  if (!motion || !lap) {
    return {
      accepted: false,
      reason: 'missing_motion_or_lap',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 4. Estritamente o carro do jogador — nunca misturar trajetórias de adversários
  if (
    motion.carIdx !== input.playerCarIndex ||
    lap.carIdx !== input.playerCarIndex
  ) {
    return {
      accepted: false,
      reason: 'not_player_car',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 5. Mesma sessão em Motion, LapData e estado ativo
  if (
    motion.sessionUID !== input.sessionUID ||
    lap.sessionUID !== input.sessionUID
  ) {
    return {
      accepted: false,
      reason: 'session_uid_mismatch',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 6. Frescura temporal dos pacotes (rejeitar pacotes expirados/obsoletos)
  if (
    !Number.isFinite(motion.receivedAtMs) ||
    !Number.isFinite(lap.receivedAtMs) ||
    nowMs - motion.receivedAtMs > F1_TRACK_MAP_PACKET_MAX_AGE_MS ||
    nowMs - lap.receivedAtMs > F1_TRACK_MAP_PACKET_MAX_AGE_MS ||
    motion.receivedAtMs > nowMs + 1000 ||
    lap.receivedAtMs > nowMs + 1000
  ) {
    return {
      accepted: false,
      reason: 'stale_packet',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 7. Proteção de mudança de sessão, circuito, comprimento de pista ou carro do jogador
  if (
    trackMapState.confirmedSumX === null ||
    trackMapState.sessionUID !== input.sessionUID ||
    trackMapState.trackId !== input.trackId ||
    trackMapState.trackLength !== input.trackLength ||
    trackMapState.referenceCarIdx !== input.playerCarIndex
  ) {
    allocateTrackBuffers(
      input.sessionUID,
      input.trackId,
      input.trackLength,
      input.sessionType,
      input.playerCarIndex
    );
  } else {
    trackMapState.sessionType = input.sessionType;
  }

  // 8. Bloqueio de amostras pré-flashback ainda residuais em cache
  if (trackMapState.flashbackMinOverallFrame !== null) {
    const motionAfterFlbk = isUint32StrictlyAfter(
      motion.overallFrameIdentifier,
      trackMapState.flashbackMinOverallFrame
    );
    const lapAfterFlbk = isUint32StrictlyAfter(
      lap.overallFrameIdentifier,
      trackMapState.flashbackMinOverallFrame
    );
    if (!motionAfterFlbk || !lapAfterFlbk) {
      return {
        accepted: false,
        reason: 'pre_flashback_packet',
        bucketIndex: null,
        lapConfirmed: false,
      };
    }
    trackMapState.flashbackMinOverallFrame = null;
  }

  // 9. Correlação estrita Motion <-> LapData (sem misturar frames desalinhados)
  const motionFrame = motion.overallFrameIdentifier >>> 0;
  const lapFrame = lap.overallFrameIdentifier >>> 0;
  const frameDelta = uint32FrameDistance(motionFrame, lapFrame);
  const sessionTimeDelta = Math.abs(motion.sessionTime - lap.sessionTime);
  if (
    frameDelta > F1_TRACK_MAP_MAX_FRAME_DELTA ||
    !Number.isFinite(sessionTimeDelta) ||
    sessionTimeDelta > F1_TRACK_MAP_MAX_SESSION_TIME_DELTA_SEC
  ) {
    return {
      accepted: false,
      reason: 'motion_lap_misaligned',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 10. Deduplicação por identidade conjunta (sessionUID + motionFrame + lapFrame)
  // e substituição limpa de associação provisória F/F-1 pelo par exato F/F (Bug 3).
  let shouldReplaceLastProvisional = false;
  for (let i = trackMapState.recentIngestedPairs.length - 1; i >= 0; i--) {
    const rec = trackMapState.recentIngestedPairs[i];
    if (rec.sessionUID !== input.sessionUID) continue;

    // Par exatamente igual já ingerido -> deduplicar
    if (rec.motionFrame === motionFrame && rec.lapFrame === lapFrame) {
      return {
        accepted: false,
        reason: 'duplicate_or_reused_frame',
        bucketIndex: null,
        lapConfirmed: false,
      };
    }

    // Mesmo motionFrame ou mesmo lapFrame já usado anteriormente
    if (rec.motionFrame === motionFrame || rec.lapFrame === lapFrame) {
      const incomingIsBetter = isStrictlyBetterPair(
        frameDelta,
        sessionTimeDelta,
        rec.frameDelta,
        rec.sessionTimeDelta
      );
      if (!incomingIsBetter) {
        return {
          accepted: false,
          reason: 'duplicate_or_reused_frame',
          bucketIndex: null,
          lapConfirmed: false,
        };
      }
      // Apenas substitui se a contribuição anterior for a associação provisória ativa reversível
      const undo = trackMapState.lastProvisionalUndo;
      if (
        undo !== null &&
        undo.sessionUID === rec.sessionUID &&
        undo.motionFrame === rec.motionFrame &&
        undo.lapFrame === rec.lapFrame
      ) {
        shouldReplaceLastProvisional = true;
      } else {
        return {
          accepted: false,
          reason: 'duplicate_or_reused_frame',
          bucketIndex: null,
          lapConfirmed: false,
        };
      }
    }
  }

  // 11. Validação de finitude das coordenadas e variáveis físicas
  if (
    !Number.isFinite(motion.worldPositionX) ||
    !Number.isFinite(motion.worldPositionY) ||
    !Number.isFinite(motion.worldPositionZ) ||
    !Number.isFinite(motion.worldVelocityX) ||
    !Number.isFinite(motion.worldVelocityZ) ||
    !Number.isFinite(motion.yaw) ||
    lap.lapDistance === null ||
    !Number.isFinite(lap.lapDistance)
  ) {
    return {
      accepted: false,
      reason: 'non_finite_coordinates',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  const trackLength = input.trackLength;
  const lapDistance = lap.lapDistance;
  const lapSimFrame = lap.frameIdentifier >>> 0;

  // 12. Correção 4 — Validação estrita de lapDistance na linha de meta:
  // Rejeitar valores negativos (grelha/antes da linha) ou overflow acima da tolerância física
  // de 2.0 m (suporta o arredondamento real uint16 de m_trackLength em circuitos como Mónaco:
  // 3323 m vs lapDistance real até 3323.958 m, sem wrap cego por módulo).
  if (
    lapDistance < 0 ||
    lapDistance > trackLength + F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M
  ) {
    return {
      accepted: false,
      reason: 'invalid_lap_distance',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 13. Apenas carro ativo em pista (resultStatus === 2)
  if (lap.resultStatus !== 2) {
    return {
      accepted: false,
      reason: 'inactive_result_status',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 14. Rejeitar boxes (pitStatus !== 0) e marcar volta pendente como não elegível para confirmedValidLaps
  if (lap.pitStatus !== 0) {
    if (shouldReplaceLastProvisional) {
      rollbackLastProvisionalUndo();
    }
    if (
      trackMapState.pendingLapNum !== null &&
      lap.currentLapNum === trackMapState.pendingLapNum
    ) {
      trackMapState.pendingLapInPit = true;
      if (
        trackMapState.pendingFirstPitFrame === null ||
        isUint32StrictlyBefore(lapSimFrame, trackMapState.pendingFirstPitFrame)
      ) {
        trackMapState.pendingFirstPitFrame = lapSimFrame;
      }
    }
    return {
      accepted: false,
      reason: 'in_pit_lane',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 14b. HF-2026-PIT-EXIT — Validar driverStatus ANTES de qualquer transição/limpeza destrutiva
  // de volta (clearPendingLapBuffers). Rejeita garagem (0), in-lap (2) e out-lap (3) preservando
  // integralmente a geometria parcial pendente até o carro regressar a flying lap (1) ou on track (4).
  if (lap.driverStatus !== 1 && lap.driverStatus !== 4) {
    if (shouldReplaceLastProvisional) {
      rollbackLastProvisionalUndo();
    }
    return {
      accepted: false,
      reason: 'invalid_driver_status',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // 15. Correção 5 — Guarda estrita de transição de volta contra pares provisórios desalinhados:
  // Nunca iniciar commit/harvest/limpeza de volta com frameDelta > 0.
  const preRollbackIsNewLap =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum > trackMapState.pendingLapNum;
  const preRollbackIsLapWrap =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum === trackMapState.pendingLapNum &&
    trackMapState.lastAcceptedLapDistance !== null &&
    trackMapState.lastAcceptedLapDistance >= trackLength * 0.85 &&
    lapDistance <= trackLength * 0.15;
  const preRollbackIsLapRegression =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum < trackMapState.pendingLapNum;

  if (
    (preRollbackIsNewLap ||
      preRollbackIsLapWrap ||
      preRollbackIsLapRegression) &&
    frameDelta > 0
  ) {
    return {
      accepted: false,
      reason: 'motion_lap_misaligned',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  // Se este par melhor (ex.: F/F) substitui uma associação provisória pior (ex.: F/F-1),
  // reverte integralmente a contribuição provisória ANTES de avaliar fecho de volta e acumuladores.
  if (shouldReplaceLastProvisional) {
    rollbackLastProvisionalUndo();
  }

  // Reavaliar transição de volta sobre o estado limpo pós-rollback
  let lapConfirmed = false;
  const isNewLapNumber =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum > trackMapState.pendingLapNum;
  const isLapWrapSameNum =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum === trackMapState.pendingLapNum &&
    trackMapState.lastAcceptedLapDistance !== null &&
    trackMapState.lastAcceptedLapDistance >= trackLength * 0.85 &&
    lapDistance <= trackLength * 0.15;
  const isLapRegression =
    trackMapState.pendingLapNum !== null &&
    lap.currentLapNum < trackMapState.pendingLapNum;

  if (isLapRegression) {
    return {
      accepted: false,
      reason: 'no_forward_progression',
      bucketIndex: null,
      lapConfirmed: false,
    };
  }

  if (isNewLapNumber || isLapWrapSameNum) {
    const crossedCleanlyIntoStart =
      lapDistance <= Math.max(150, trackLength * 0.25);
    if (crossedCleanlyIntoStart) {
      lapConfirmed = tryCommitPendingLapIfComplete();
    } else {
      // Transição fora da zona inicial (ex.: queda de pacotes): colher trabalho validado para staged
      // sem promover nem incrementar confirmedValidLaps até cruzamento limpo.
      const { validMask, validPendingCount } = buildValidatedPendingMask();
      if (validPendingCount > 0) {
        harvestPendingLapIntoStaged(validMask);
      }
    }
    clearPendingLapBuffers();
    resetLiveProgressionTrackers();
  }

  // 17. Correção 2 — Separar invalidação desportiva (currentLapInvalid !== 0) da validade geométrica:
  // Nunca destruir trabalho limpo anterior nem confirmar volta única invalidada; exigir continuidade
  // espacial mais estrita (12 m) e bloquear atalhos/teletransportes/outliers.
  const isSportinglyInvalid = lap.currentLapInvalid !== 0;
  const allowedBucketDivM = isSportinglyInvalid
    ? F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M
    : F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M;
  const allowedNeighborLatM = isSportinglyInvalid
    ? F1_TRACK_MAP_INVALID_LAP_NEIGHBOR_LATERAL_TOLERANCE_M
    : F1_TRACK_MAP_NEIGHBOR_LATERAL_TOLERANCE_M;

  // Em par exato (frameDelta === 0), registar imediatamente a invalidação desportiva da volta
  // mesmo se a amostra individual vier a ser rejeitada (ex.: atalho em relva).
  // Em par provisório (frameDelta > 0), esta flag só é mutada após captura do undo completo.
  if (isSportinglyInvalid && frameDelta === 0) {
    trackMapState.pendingLapSportingInvalid = true;
    if (
      trackMapState.pendingFirstInvalidFrame === null ||
      isUint32StrictlyBefore(lapSimFrame, trackMapState.pendingFirstInvalidFrame)
    ) {
      trackMapState.pendingFirstInvalidFrame = lapSimFrame;
    }
  }

  // 18. Movimento real sem corte rígido a 40 km/h (aceita ganchos lentos, rejeita carro parado)
  const horizontalSpeedMs = Math.hypot(
    motion.worldVelocityX,
    motion.worldVelocityZ
  );
  if (horizontalSpeedMs < F1_TRACK_MAP_MIN_MOVING_SPEED_MS) {
    return {
      accepted: false,
      reason: 'stationary_car',
      bucketIndex: null,
      lapConfirmed,
    };
  }

  // 19. Validação de progressão real em lapDistance e anti-teletransporte / anti-atalho
  if (
    trackMapState.lastAcceptedLapNum !== null &&
    trackMapState.lastAcceptedLapDistance !== null &&
    trackMapState.lastAcceptedX !== null &&
    trackMapState.lastAcceptedZ !== null &&
    lap.currentLapNum === trackMapState.lastAcceptedLapNum
  ) {
    const deltaLapDist = lapDistance - trackMapState.lastAcceptedLapDistance;
    if (deltaLapDist < -0.5) {
      return {
        accepted: false,
        reason: 'no_forward_progression',
        bucketIndex: null,
        lapConfirmed,
      };
    }
    if (deltaLapDist <= F1_TRACK_MAP_MIN_LAP_DISTANCE_DELTA_M) {
      return {
        accepted: false,
        reason: 'no_forward_progression',
        bucketIndex: null,
        lapConfirmed,
      };
    }

    if (trackMapState.lastAcceptedTrusted) {
      const dt =
        trackMapState.lastAcceptedSessionTime !== null
          ? motion.sessionTime - trackMapState.lastAcceptedSessionTime
          : 0;
      const spatialDelta = Math.hypot(
        motion.worldPositionX - trackMapState.lastAcceptedX,
        motion.worldPositionZ - trackMapState.lastAcceptedZ
      );
      if (dt > 0 && dt <= 1.0) {
        const maxAllowedSpatialJump = isSportinglyInvalid
          ? 140 * dt + 15
          : 180 * dt + 25;
        if (spatialDelta > maxAllowedSpatialJump) {
          return {
            accepted: false,
            reason: 'spatial_outlier',
            bucketIndex: null,
            lapConfirmed,
          };
        }
        // Em volta invalidada, rejeitar também saltos longitudinais anómalos (ex.: corte de gancho/chicane)
        if (isSportinglyInvalid && deltaLapDist > 135 * dt + 15) {
          return {
            accepted: false,
            reason: 'spatial_outlier',
            bucketIndex: null,
            lapConfirmed,
          };
        }
      }
      // Em volta invalidada, exigir coerência entre deslocamento 2D e avanço longitudinal
      if (isSportinglyInvalid && spatialDelta > deltaLapDist * 1.5 + 14) {
        return {
          accepted: false,
          reason: 'spatial_outlier',
          bucketIndex: null,
          lapConfirmed,
        };
      }
    }
  }

  // Indexação segura de bucket (Mónaco: 3323.958 m -> último bucket real totalBuckets - 1)
  const clampedLapDistanceForBucket = Math.min(
    lapDistance,
    trackLength - 1e-6
  );
  const bucketIdx = Math.min(
    trackMapState.totalBuckets - 1,
    Math.max(
      0,
      Math.floor(clampedLapDistanceForBucket / F1_TRACK_MAP_BUCKET_SIZE_METERS)
    )
  );

  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
    pendingMinFrame,
    pendingMaxFrame,
    pendingBucketFlags,
  } = trackMapState;

  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingTrusted ||
    !pendingMinFrame ||
    !pendingMaxFrame ||
    !pendingBucketFlags
  ) {
    return {
      accepted: false,
      reason: 'missing_session_or_track',
      bucketIndex: null,
      lapConfirmed,
    };
  }

  const posX = motion.worldPositionX;
  const posZ = motion.worldPositionZ;

  // 20. Proteção contra outliers espaciais relativamente a confirmed e staged fiável
  const cCount = confirmedCount[bucketIdx];
  if (cCount > 0) {
    const cMeanX = confirmedSumX[bucketIdx] / cCount;
    const cMeanZ = confirmedSumZ[bucketIdx] / cCount;
    if (Math.hypot(posX - cMeanX, posZ - cMeanZ) > allowedBucketDivM) {
      return {
        accepted: false,
        reason: 'spatial_outlier',
        bucketIndex: null,
        lapConfirmed,
      };
    }
  }

  const sCount = stagedCount[bucketIdx];
  const sTrusted = sCount > 0 && isStagedBucketTrusted(bucketIdx);
  if (sTrusted) {
    const sMeanX = stagedSumX[bucketIdx] / sCount;
    const sMeanZ = stagedSumZ[bucketIdx] / sCount;
    if (Math.hypot(posX - sMeanX, posZ - sMeanZ) > allowedBucketDivM) {
      return {
        accepted: false,
        reason: 'spatial_outlier',
        bucketIndex: null,
        lapConfirmed,
      };
    }
  }

  // Captura integral do estado anterior para rollback determinístico (Correção 5)
  const prevBucketSumX = pendingSumX[bucketIdx];
  const prevBucketSumZ = pendingSumZ[bucketIdx];
  const prevBucketCount = pendingCount[bucketIdx];
  const prevBucketTrusted = pendingTrusted[bucketIdx];
  const prevBucketMinFrame = pendingMinFrame[bucketIdx];
  const prevBucketMaxFrame = pendingMaxFrame[bucketIdx];
  const prevBucketFlags = pendingBucketFlags[bucketIdx];
  const prevPendingChallenger = cloneChallenger(trackMapState.pendingChallenger);
  const prevPendingObservedBuckets = trackMapState.pendingObservedBuckets;
  const prevPendingLapNum = trackMapState.pendingLapNum;
  const prevPendingLapMinDistance = trackMapState.pendingLapMinDistance;
  const prevPendingLapMaxDistance = trackMapState.pendingLapMaxDistance;
  const prevPendingLapSportingInvalid = trackMapState.pendingLapSportingInvalid;
  const prevPendingFirstInvalidFrame = trackMapState.pendingFirstInvalidFrame;
  const prevPendingStartSample = cloneBoundarySample(
    trackMapState.pendingStartSample
  );
  const prevPendingEndSample = cloneBoundarySample(
    trackMapState.pendingEndSample
  );
  const prevPendingStartCandidates = cloneBoundarySampleList(
    trackMapState.pendingStartCandidates
  );
  const prevPendingEndCandidates = cloneBoundarySampleList(
    trackMapState.pendingEndCandidates
  );
  const prevLastAcceptedLapNum = trackMapState.lastAcceptedLapNum;
  const prevLastAcceptedLapDistance = trackMapState.lastAcceptedLapDistance;
  const prevLastAcceptedX = trackMapState.lastAcceptedX;
  const prevLastAcceptedZ = trackMapState.lastAcceptedZ;
  const prevLastAcceptedSessionTime = trackMapState.lastAcceptedSessionTime;
  const prevLastAcceptedTrusted = trackMapState.lastAcceptedTrusted;
  const prevUpdatedAtMs = trackMapState.updatedAtMs;

  let corroboratedNeighborIdx: number | null = null;
  let prevCorroboratedNeighborTrusted = 0;

  let promotedChallengerIdx: number | null = null;
  let prevPromotedSumX = 0;
  let prevPromotedSumZ = 0;
  let prevPromotedCount = 0;
  let prevPromotedTrusted = 0;
  let prevPromotedMinFrame = 0;
  let prevPromotedMaxFrame = 0;
  let prevPromotedFlags = 0;

  // Promoção de challenger apenas por amostras limpas (nunca por volta invalidada)
  if (
    !isSportinglyInvalid &&
    trackMapState.pendingChallenger !== null &&
    trackMapState.pendingChallenger.bucketIdx !== bucketIdx
  ) {
    const ch = trackMapState.pendingChallenger;
    const gap = Math.abs(bucketIdx - ch.bucketIdx);
    if (
      gap >= 1 &&
      gap <= F1_TRACK_MAP_NEIGHBOR_SEARCH_BUCKETS &&
      confirmedCount[ch.bucketIdx] === 0 &&
      pendingTrusted[ch.bucketIdx] === 0
    ) {
      const chMeanX = ch.sumX / ch.count;
      const chMeanZ = ch.sumZ / ch.count;
      const seedMeanX =
        pendingCount[ch.bucketIdx] > 0
          ? pendingSumX[ch.bucketIdx] / pendingCount[ch.bucketIdx]
          : Number.NaN;
      const seedMeanZ =
        pendingCount[ch.bucketIdx] > 0
          ? pendingSumZ[ch.bucketIdx] / pendingCount[ch.bucketIdx]
          : Number.NaN;
      const newMatchesCh =
        Math.hypot(posX - chMeanX, posZ - chMeanZ) <=
        maxExpectedNeighborDistance(gap);
      const newMatchesSeed =
        Number.isFinite(seedMeanX) &&
        Math.hypot(posX - seedMeanX, posZ - seedMeanZ) <=
          maxExpectedNeighborDistance(gap);

      if (newMatchesCh && !newMatchesSeed) {
        promotedChallengerIdx = ch.bucketIdx;
        prevPromotedSumX = pendingSumX[ch.bucketIdx];
        prevPromotedSumZ = pendingSumZ[ch.bucketIdx];
        prevPromotedCount = pendingCount[ch.bucketIdx];
        prevPromotedTrusted = pendingTrusted[ch.bucketIdx];
        prevPromotedMinFrame = pendingMinFrame[ch.bucketIdx];
        prevPromotedMaxFrame = pendingMaxFrame[ch.bucketIdx];
        prevPromotedFlags = pendingBucketFlags[ch.bucketIdx];

        pendingSumX[ch.bucketIdx] = ch.sumX;
        pendingSumZ[ch.bucketIdx] = ch.sumZ;
        pendingCount[ch.bucketIdx] = ch.count;
        pendingTrusted[ch.bucketIdx] = 1;
        pendingMinFrame[ch.bucketIdx] = ch.frameIdentifier;
        pendingMaxFrame[ch.bucketIdx] = ch.frameIdentifier;
        pendingBucketFlags[ch.bucketIdx] = ch.bucketFlags;
        updatePendingBoundarySamples(
          ch.bucketIdx,
          ch.lapDistance,
          chMeanX,
          chMeanZ,
          trackLength,
          ch.frameIdentifier,
          (ch.bucketFlags & BUCKET_FLAG_CLEAN) !== 0,
          true
        );
      }
    }
    trackMapState.pendingChallenger = null;
  }

  // Avalia continuidade local relativamente a vizinhos já validados (e diretos)
  const trustedContinuity = evaluateLocalContinuity(
    bucketIdx,
    posX,
    posZ,
    true,
    false,
    true,
    allowedNeighborLatM
  );
  const directContinuity = trustedContinuity.hasNeighbor
    ? trustedContinuity
    : evaluateLocalContinuity(
        bucketIdx,
        posX,
        posZ,
        false,
        false,
        true,
        allowedNeighborLatM
      );

  // Correção 2: em volta invalidada, se existir qualquer vizinho e não houver continuidade estrita (<= 12 m),
  // rejeitar imediatamente como spatial_outlier (bloqueia atalhos na relva e desvios fora de pista).
  if (
    isSportinglyInvalid &&
    directContinuity.hasNeighbor &&
    !directContinuity.consistent
  ) {
    return {
      accepted: false,
      reason: 'spatial_outlier',
      bucketIndex: null,
      lapConfirmed,
    };
  }

  let replacedSeed = false;
  let sampleIsTrusted = false;
  const sampleFlag = isSportinglyInvalid
    ? BUCKET_FLAG_INVALID
    : BUCKET_FLAG_CLEAN;

  const pCount = pendingCount[bucketIdx];
  if (pCount > 0) {
    const pMeanX = pendingSumX[bucketIdx] / pCount;
    const pMeanZ = pendingSumZ[bucketIdx] / pCount;
    const distToPending = Math.hypot(posX - pMeanX, posZ - pMeanZ);

    if (distToPending > allowedBucketDivM) {
      // Se já confirmado, staged fiável, validado ou volta invalidada -> rejeitar estritamente
      if (
        cCount > 0 ||
        sTrusted ||
        pendingTrusted[bucketIdx] === 1 ||
        isSportinglyInvalid
      ) {
        return {
          accepted: false,
          reason: 'spatial_outlier',
          bucketIndex: null,
          lapConfirmed,
        };
      }

      // Bucket ainda provisório (untrusted) em volta limpa: tentar recuperação de semente contaminada
      const seedContinuity = evaluateLocalContinuity(
        bucketIdx,
        pMeanX,
        pMeanZ,
        trustedContinuity.hasNeighbor,
        false,
        true,
        allowedNeighborLatM
      );

      if (
        directContinuity.hasNeighbor &&
        directContinuity.consistent &&
        !seedContinuity.consistent
      ) {
        pendingSumX[bucketIdx] = posX;
        pendingSumZ[bucketIdx] = posZ;
        pendingCount[bucketIdx] = 1;
        pendingTrusted[bucketIdx] = 1;
        pendingMinFrame[bucketIdx] = lapSimFrame;
        pendingMaxFrame[bucketIdx] = lapSimFrame;
        pendingBucketFlags[bucketIdx] = sampleFlag;
        sampleIsTrusted = true;
        replacedSeed = true;
        trackMapState.pendingChallenger = null;

        if (
          directContinuity.corroboratedNeighbor &&
          directContinuity.corroboratedNeighbor.fromPending &&
          !directContinuity.corroboratedNeighbor.trusted
        ) {
          corroboratedNeighborIdx =
            directContinuity.corroboratedNeighbor.bucketIdx;
          prevCorroboratedNeighborTrusted =
            pendingTrusted[corroboratedNeighborIdx];
          pendingTrusted[corroboratedNeighborIdx] = 1;
        }
      } else if (!directContinuity.hasNeighbor) {
        const ch = trackMapState.pendingChallenger;
        if (
          ch !== null &&
          ch.bucketIdx === bucketIdx &&
          Math.hypot(posX - ch.sumX / ch.count, posZ - ch.sumZ / ch.count) <=
            F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
        ) {
          ch.sumX += posX;
          ch.sumZ += posZ;
          ch.count += 1;
          ch.frameIdentifier = lapSimFrame;
          ch.bucketFlags |= sampleFlag;
          if (ch.count > pCount) {
            pendingSumX[bucketIdx] = ch.sumX;
            pendingSumZ[bucketIdx] = ch.sumZ;
            pendingCount[bucketIdx] = ch.count;
            pendingTrusted[bucketIdx] = 0;
            pendingMinFrame[bucketIdx] = ch.frameIdentifier;
            pendingMaxFrame[bucketIdx] = ch.frameIdentifier;
            pendingBucketFlags[bucketIdx] = ch.bucketFlags;
            replacedSeed = true;
            sampleIsTrusted = false;
            trackMapState.pendingChallenger = null;
          } else {
            return {
              accepted: false,
              reason: 'spatial_outlier',
              bucketIndex: null,
              lapConfirmed,
            };
          }
        } else {
          trackMapState.pendingChallenger = {
            bucketIdx,
            sumX: posX,
            sumZ: posZ,
            count: 1,
            lapDistance,
            frameIdentifier: lapSimFrame,
            bucketFlags: sampleFlag,
          };
          return {
            accepted: false,
            reason: 'spatial_outlier',
            bucketIndex: null,
            lapConfirmed,
          };
        }
      } else {
        return {
          accepted: false,
          reason: 'spatial_outlier',
          bucketIndex: null,
          lapConfirmed,
        };
      }
    } else {
      // Ponto compatível com o bucket pendente existente
      if (pCount < F1_TRACK_MAP_MAX_SAMPLES_PER_BUCKET) {
        pendingSumX[bucketIdx] += posX;
        pendingSumZ[bucketIdx] += posZ;
        pendingCount[bucketIdx] = pCount + 1;
      }
      if (isUint32StrictlyBefore(lapSimFrame, pendingMinFrame[bucketIdx])) {
        pendingMinFrame[bucketIdx] = lapSimFrame;
      }
      if (isUint32StrictlyAfter(lapSimFrame, pendingMaxFrame[bucketIdx])) {
        pendingMaxFrame[bucketIdx] = lapSimFrame;
      }
      pendingBucketFlags[bucketIdx] |= sampleFlag;

      if (
        cCount > 0 ||
        sTrusted ||
        pendingTrusted[bucketIdx] === 1 ||
        (directContinuity.hasNeighbor && directContinuity.consistent)
      ) {
        pendingTrusted[bucketIdx] = 1;
        sampleIsTrusted = true;
        if (
          directContinuity.corroboratedNeighbor &&
          directContinuity.corroboratedNeighbor.fromPending &&
          !directContinuity.corroboratedNeighbor.trusted
        ) {
          corroboratedNeighborIdx =
            directContinuity.corroboratedNeighbor.bucketIdx;
          prevCorroboratedNeighborTrusted =
            pendingTrusted[corroboratedNeighborIdx];
          pendingTrusted[corroboratedNeighborIdx] = 1;
        }
      }
    }
  } else {
    // Bucket pendente ainda vazio
    pendingSumX[bucketIdx] = posX;
    pendingSumZ[bucketIdx] = posZ;
    pendingCount[bucketIdx] = 1;
    pendingMinFrame[bucketIdx] = lapSimFrame;
    pendingMaxFrame[bucketIdx] = lapSimFrame;
    pendingBucketFlags[bucketIdx] = sampleFlag;
    trackMapState.pendingObservedBuckets += 1;

    if (
      cCount > 0 ||
      sTrusted ||
      (directContinuity.hasNeighbor && directContinuity.consistent)
    ) {
      pendingTrusted[bucketIdx] = 1;
      sampleIsTrusted = true;
      if (
        directContinuity.corroboratedNeighbor &&
        directContinuity.corroboratedNeighbor.fromPending &&
        !directContinuity.corroboratedNeighbor.trusted
      ) {
        corroboratedNeighborIdx =
          directContinuity.corroboratedNeighbor.bucketIdx;
        prevCorroboratedNeighborTrusted =
          pendingTrusted[corroboratedNeighborIdx];
        pendingTrusted[corroboratedNeighborIdx] = 1;
      }
    } else {
      pendingTrusted[bucketIdx] = 0;
      sampleIsTrusted = false;
    }
  }

  // Marcar invalidação desportiva da volta (também para pares provisórios agora aceites)
  if (isSportinglyInvalid) {
    trackMapState.pendingLapSportingInvalid = true;
    if (
      trackMapState.pendingFirstInvalidFrame === null ||
      isUint32StrictlyBefore(lapSimFrame, trackMapState.pendingFirstInvalidFrame)
    ) {
      trackMapState.pendingFirstInvalidFrame = lapSimFrame;
    }
  }

  if (trackMapState.pendingLapNum === null) {
    trackMapState.pendingLapNum = lap.currentLapNum;
  }
  if (
    trackMapState.pendingLapMinDistance === null ||
    lapDistance < trackMapState.pendingLapMinDistance
  ) {
    trackMapState.pendingLapMinDistance = lapDistance;
  }
  if (
    trackMapState.pendingLapMaxDistance === null ||
    lapDistance > trackMapState.pendingLapMaxDistance
  ) {
    trackMapState.pendingLapMaxDistance = lapDistance;
  }

  // Atualiza candidatos reais de fronteira (com frameIdentifier e isClean)
  updatePendingBoundarySamples(
    bucketIdx,
    lapDistance,
    posX,
    posZ,
    trackLength,
    lapSimFrame,
    !isSportinglyInvalid,
    replacedSeed
  );

  // Só atualiza referência de teletransporte/progressão com pontos fiáveis ou quando ainda não há referência
  if (sampleIsTrusted || trackMapState.lastAcceptedX === null) {
    trackMapState.lastAcceptedLapNum = lap.currentLapNum;
    trackMapState.lastAcceptedLapDistance = lapDistance;
    trackMapState.lastAcceptedX = posX;
    trackMapState.lastAcceptedZ = posZ;
    trackMapState.lastAcceptedSessionTime = motion.sessionTime;
    trackMapState.lastAcceptedTrusted = sampleIsTrusted;
  }

  recordRecentIngestedPair({
    sessionUID: input.sessionUID,
    motionFrame,
    lapFrame,
    frameDelta,
    sessionTimeDelta,
  });

  if (frameDelta > 0) {
    trackMapState.lastProvisionalUndo = {
      sessionUID: input.sessionUID,
      motionFrame,
      lapFrame,
      frameDelta,
      sessionTimeDelta,
      bucketIdx,
      prevBucketSumX,
      prevBucketSumZ,
      prevBucketCount,
      prevBucketTrusted,
      prevBucketMinFrame,
      prevBucketMaxFrame,
      prevBucketFlags,
      corroboratedNeighborIdx,
      prevCorroboratedNeighborTrusted,
      promotedChallengerIdx,
      prevPromotedSumX,
      prevPromotedSumZ,
      prevPromotedCount,
      prevPromotedTrusted,
      prevPromotedMinFrame,
      prevPromotedMaxFrame,
      prevPromotedFlags,
      prevPendingChallenger,
      prevPendingObservedBuckets,
      prevPendingLapNum,
      prevPendingLapMinDistance,
      prevPendingLapMaxDistance,
      prevPendingLapSportingInvalid,
      prevPendingFirstInvalidFrame,
      prevPendingStartSample,
      prevPendingEndSample,
      prevPendingStartCandidates,
      prevPendingEndCandidates,
      prevLastAcceptedLapNum,
      prevLastAcceptedLapDistance,
      prevLastAcceptedX,
      prevLastAcceptedZ,
      prevLastAcceptedSessionTime,
      prevLastAcceptedTrusted,
      prevUpdatedAtMs,
    };
  } else {
    trackMapState.lastProvisionalUndo = null;
  }

  trackMapState.updatedAtMs = nowMs;
  trackMapState.snapshotDirty = true;

  return {
    accepted: true,
    reason: 'accepted',
    bucketIndex: bucketIdx,
    lapConfirmed,
  };
}

function getCombinedBucketPoint(bucketIdx: number): {
  x: number;
  z: number;
} | null {
  const {
    confirmedSumX,
    confirmedSumZ,
    confirmedCount,
    stagedSumX,
    stagedSumZ,
    stagedCount,
    pendingSumX,
    pendingSumZ,
    pendingCount,
    pendingTrusted,
    pendingBucketFlags,
  } = trackMapState;
  if (
    !confirmedSumX ||
    !confirmedSumZ ||
    !confirmedCount ||
    !stagedSumX ||
    !stagedSumZ ||
    !stagedCount ||
    !pendingSumX ||
    !pendingSumZ ||
    !pendingCount ||
    !pendingTrusted ||
    !pendingBucketFlags
  ) {
    return null;
  }

  const cCount = confirmedCount[bucketIdx];
  const sCount = stagedCount[bucketIdx];
  const sTrusted = sCount > 0 && isStagedBucketTrusted(bucketIdx);
  const pCount = pendingCount[bucketIdx];
  const pTrusted = pendingTrusted[bucketIdx] === 1;
  const pIsClean = (pendingBucketFlags[bucketIdx] & BUCKET_FLAG_CLEAN) !== 0;
  const pMaxDiv = pIsClean
    ? F1_TRACK_MAP_MAX_BUCKET_SPATIAL_DIVERGENCE_M
    : F1_TRACK_MAP_INVALID_LAP_MAX_DIVERGENCE_M;

  if (cCount > 0) {
    const cMeanX = confirmedSumX[bucketIdx] / cCount;
    const cMeanZ = confirmedSumZ[bucketIdx] / cCount;
    if (pCount > 0 && pTrusted) {
      const pMeanX = pendingSumX[bucketIdx] / pCount;
      const pMeanZ = pendingSumZ[bucketIdx] / pCount;
      if (Math.hypot(pMeanX - cMeanX, pMeanZ - cMeanZ) <= pMaxDiv) {
        const total = cCount + pCount;
        return {
          x: (confirmedSumX[bucketIdx] + pendingSumX[bucketIdx]) / total,
          z: (confirmedSumZ[bucketIdx] + pendingSumZ[bucketIdx]) / total,
        };
      }
    }
    return { x: cMeanX, z: cMeanZ };
  }

  if (sTrusted) {
    const sMeanX = stagedSumX[bucketIdx] / sCount;
    const sMeanZ = stagedSumZ[bucketIdx] / sCount;
    if (pCount > 0 && pTrusted) {
      const pMeanX = pendingSumX[bucketIdx] / pCount;
      const pMeanZ = pendingSumZ[bucketIdx] / pCount;
      if (Math.hypot(pMeanX - sMeanX, pMeanZ - sMeanZ) <= pMaxDiv) {
        const total = sCount + pCount;
        return {
          x: (stagedSumX[bucketIdx] + pendingSumX[bucketIdx]) / total,
          z: (stagedSumZ[bucketIdx] + pendingSumZ[bucketIdx]) / total,
        };
      }
    }
    return { x: sMeanX, z: sMeanZ };
  }

  // HF-2026-PIT-EXIT: separar disponibilidade visual parcial (player_live_partial) da
  // confirmação definitiva (isStagedBucketTrusted / tryPromoteStagedToConfirmed / confirmedValidLaps).
  // Buckets presentes em `staged` já passaram validação geométrica estrita (buildValidatedPendingMask),
  // continuidade local <= 12 m e filtro de micro-ilhas; mantêm-se visíveis após transição
  // pending -> staged na saída das boxes sem nunca relaxar promoção nem confirmação definitiva.
  if (sCount > 0) {
    const sMeanX = stagedSumX[bucketIdx] / sCount;
    const sMeanZ = stagedSumZ[bucketIdx] / sCount;
    if (pCount > 0 && pTrusted) {
      const pMeanX = pendingSumX[bucketIdx] / pCount;
      const pMeanZ = pendingSumZ[bucketIdx] / pCount;
      // Uma trajetória limpa atual nunca se funde nem fica subordinada a um bucket staged
      // vindo de 1 única passagem invalidada (coerência com harvestPendingLapIntoStaged).
      if (pIsClean) {
        return { x: pMeanX, z: pMeanZ };
      }
      if (Math.hypot(pMeanX - sMeanX, pMeanZ - sMeanZ) <= pMaxDiv) {
        const total = sCount + pCount;
        return {
          x: (stagedSumX[bucketIdx] + pendingSumX[bucketIdx]) / total,
          z: (stagedSumZ[bucketIdx] + pendingSumZ[bucketIdx]) / total,
        };
      }
    }
    return { x: sMeanX, z: sMeanZ };
  }

  if (pCount > 0) {
    if (!pTrusted) {
      return null;
    }
    return {
      x: pendingSumX[bucketIdx] / pCount,
      z: pendingSumZ[bucketIdx] / pCount,
    };
  }

  return null;
}

function rebuildCachedGeometryIfDirty(): void {
  if (!trackMapState.snapshotDirty) return;

  const totalBuckets = trackMapState.totalBuckets;
  const trackLength = trackMapState.trackLength;
  if (
    totalBuckets <= 0 ||
    trackLength === null ||
    !trackMapState.confirmedCount
  ) {
    trackMapState.cachedSegments = [];
    trackMapState.cachedBounds = null;
    trackMapState.cachedObservedBuckets = 0;
    trackMapState.cachedCoverage = 0;
    trackMapState.cachedClosed = false;
    trackMapState.snapshotDirty = false;
    return;
  }

  const segments: F1TrackMapSegment[] = [];
  let currentSegment: F1TrackMapSegment = [];
  let observedBuckets = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let b = 0; b < totalBuckets; b++) {
    const pt = getCombinedBucketPoint(b);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) {
      // Lacuna detetada: fecha o segmento atual sem nunca inventar ligação artificial
      if (currentSegment.length > 0) {
        segments.push(currentSegment);
        currentSegment = [];
      }
      continue;
    }

    const rx = round2(pt.x);
    const rz = round2(pt.z);

    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (rz < minZ) minZ = rz;
    if (rz > maxZ) maxZ = rz;

    currentSegment.push({
      x: rx,
      z: rz,
      bucketIndex: b,
      lapDistanceM: b * F1_TRACK_MAP_BUCKET_SIZE_METERS,
    });
    observedBuckets += 1;
  }

  if (currentSegment.length > 0) {
    segments.push(currentSegment);
  }

  const coverage = totalBuckets > 0 ? observedBuckets / totalBuckets : 0;

  // Fecho estrito baseado em amostras reais de fronteira (compatível com 20 Hz, 60 Hz e Mónaco):
  // 1) coverage >= 0.95
  // 2) amostra real confirmada de início com lapDistance <= 15 m
  // 3) amostra real confirmada de final em [trackLength - 15 m, trackLength + 2.0 m]
  // 4) distância euclidiana 2D entre os pontos reais de início e final <= 35 m
  // 5) geometria confirmada (volta limpa única OU promoção multi-volta validada)
  const startSample = trackMapState.confirmedStartSample;
  const endSample = trackMapState.confirmedEndSample;
  const hasRealStartBoundary =
    startSample !== null &&
    startSample.lapDistance <= F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
    (trackMapState.confirmedCount[startSample.bucketIndex] ?? 0) > 0;
  const hasRealEndBoundary =
    endSample !== null &&
    endSample.lapDistance >=
      trackLength - F1_TRACK_MAP_BOUNDARY_MAX_DISTANCE_M &&
    endSample.lapDistance <=
      trackLength + F1_TRACK_MAP_FINISH_LINE_OVERFLOW_TOLERANCE_M &&
    (trackMapState.confirmedCount[endSample.bucketIndex] ?? 0) > 0;

  const endpointDistance =
    hasRealStartBoundary && hasRealEndBoundary
      ? Math.hypot(endSample.x - startSample.x, endSample.z - startSample.z)
      : Number.POSITIVE_INFINITY;

  const hasConfirmedGeometry =
    trackMapState.geometryConfirmed || trackMapState.confirmedValidLaps >= 1;

  const closed =
    coverage >= F1_TRACK_MAP_MIN_CLOSURE_COVERAGE &&
    hasRealStartBoundary &&
    hasRealEndBoundary &&
    endpointDistance <= F1_TRACK_MAP_MAX_ENDPOINT_CLOSURE_DISTANCE_M &&
    hasConfirmedGeometry;

  trackMapState.cachedSegments = segments;
  trackMapState.cachedObservedBuckets = observedBuckets;
  trackMapState.cachedCoverage = round4(coverage);
  trackMapState.cachedClosed = closed;
  trackMapState.cachedBounds =
    observedBuckets > 0 &&
    Number.isFinite(minX) &&
    Number.isFinite(maxX) &&
    Number.isFinite(minZ) &&
    Number.isFinite(maxZ)
      ? {
          minX,
          maxX,
          minZ,
          maxZ,
          width: round2(maxX - minX),
          height: round2(maxZ - minZ),
        }
      : null;
  trackMapState.snapshotDirty = false;
}

export function buildUnavailableF1TrackMapSnapshot(
  nowMs = Date.now(),
  telemetryState?: Pick<
    F1LiveTelemetryState,
    'lastPacketAtMs' | 'trackId' | 'trackLength' | 'playerCarIndex'
  > | null
): F1TrackMapSnapshot {
  const sessionAgeMs =
    telemetryState && telemetryState.lastPacketAtMs > 0
      ? Math.max(0, nowMs - telemetryState.lastPacketAtMs)
      : null;
  const sampleAgeMs =
    trackMapState.updatedAtMs !== null
      ? Math.max(0, nowMs - trackMapState.updatedAtMs)
      : null;

  return {
    available: false,
    trackId: null,
    trackLength: null,
    bucketSizeMeters: F1_TRACK_MAP_BUCKET_SIZE_METERS,
    coverage: 0,
    observedBuckets: 0,
    totalBuckets: 0,
    closed: false,
    segments: [],
    bounds: null,
    referenceCarIdx: null,
    updatedAtMs: null,
    source: 'none',
    freshness: {
      fresh: false,
      sessionFresh: false,
      sampleFresh: false,
      ageMs: sampleAgeMs,
      sessionAgeMs,
      lastSampleAtMs: trackMapState.updatedAtMs,
      confirmedLaps: 0,
      pendingLapBuckets: 0,
    },
  };
}

/**
 * Constrói o snapshot JSON-serializável `trackMap` para GET /api/jarvis/telemetry.
 * Garante frescura, limites estritos de tamanho e independência total de opponents[].
 */
export function buildF1TrackMapSnapshot(
  nowMs = Date.now(),
  telemetryState?: Pick<
    F1LiveTelemetryState,
    | 'packetFormat'
    | 'sessionUID'
    | 'lastPacketAtMs'
    | 'trackId'
    | 'trackLength'
    | 'playerCarIndex'
    | 'sessionLifecycleState'
  > | null
): F1TrackMapSnapshot {
  const hasTelemetryState =
    telemetryState !== null && telemetryState !== undefined;
  const sessionAgeMs =
    hasTelemetryState && telemetryState.lastPacketAtMs > 0
      ? Math.max(0, nowMs - telemetryState.lastPacketAtMs)
      : null;
  const sessionFresh = hasTelemetryState
    ? telemetryState.lastPacketAtMs > 0 &&
      sessionAgeMs !== null &&
      sessionAgeMs < F1_TRACK_MAP_PACKET_MAX_AGE_MS &&
      telemetryState.packetFormat === F1_TRACK_MAP_SUPPORTED_FORMAT &&
      telemetryState.sessionLifecycleState !== 'INACTIVE'
    : trackMapState.updatedAtMs !== null &&
      nowMs - trackMapState.updatedAtMs < F1_TRACK_MAP_PACKET_MAX_AGE_MS;

  if (!sessionFresh) {
    return buildUnavailableF1TrackMapSnapshot(nowMs, telemetryState);
  }

  if (
    hasTelemetryState &&
    (telemetryState.sessionUID === null ||
      telemetryState.sessionUID !== trackMapState.sessionUID ||
      telemetryState.trackId !== trackMapState.trackId ||
      telemetryState.trackLength !== trackMapState.trackLength ||
      telemetryState.playerCarIndex !== trackMapState.referenceCarIdx)
  ) {
    return buildUnavailableF1TrackMapSnapshot(nowMs, telemetryState);
  }

  rebuildCachedGeometryIfDirty();

  const observedBuckets = trackMapState.cachedObservedBuckets;
  const sampleAgeMs =
    trackMapState.updatedAtMs !== null
      ? Math.max(0, nowMs - trackMapState.updatedAtMs)
      : null;
  const sampleFresh =
    sampleAgeMs !== null && sampleAgeMs < F1_TRACK_MAP_PACKET_MAX_AGE_MS;
  const hasConfirmedGeometry =
    trackMapState.geometryConfirmed || trackMapState.confirmedValidLaps >= 1;

  // AUD-F1-03 (HF-F1-C): separar disponibilidade da geometria válida já recolhida na sessão ativa
  // da frescura temporal da última amostra elegível (`sampleFresh`). Durante paragens nas boxes
  // com sessão UDP ativa (`sessionFresh === true`), a geometria parcial válida permanece disponível
  // (`available: true`, `source: 'player_live_partial'`) e é exposta como desatualizada
  // (`fresh: false`) sem falsificar timestamps nem confirmar artificialmente a volta.
  const available =
    sessionFresh &&
    observedBuckets > 0 &&
    trackMapState.trackId !== null &&
    trackMapState.trackLength !== null;

  if (!available) {
    return {
      available: false,
      trackId: trackMapState.trackId,
      trackLength: trackMapState.trackLength,
      bucketSizeMeters: F1_TRACK_MAP_BUCKET_SIZE_METERS,
      coverage: 0,
      observedBuckets: 0,
      totalBuckets: trackMapState.totalBuckets,
      closed: false,
      segments: [],
      bounds: null,
      referenceCarIdx: trackMapState.referenceCarIdx,
      updatedAtMs: trackMapState.updatedAtMs,
      source: 'none',
      freshness: {
        fresh: false,
        sessionFresh,
        sampleFresh,
        ageMs: sampleAgeMs,
        sessionAgeMs,
        lastSampleAtMs: trackMapState.updatedAtMs,
        confirmedLaps: trackMapState.confirmedValidLaps,
        pendingLapBuckets: trackMapState.pendingObservedBuckets,
      },
    };
  }

  const source: F1TrackMapSource = hasConfirmedGeometry
    ? 'player_confirmed'
    : 'player_live_partial';

  return {
    available: true,
    trackId: trackMapState.trackId,
    trackLength: trackMapState.trackLength,
    bucketSizeMeters: F1_TRACK_MAP_BUCKET_SIZE_METERS,
    coverage: trackMapState.cachedCoverage,
    observedBuckets,
    totalBuckets: trackMapState.totalBuckets,
    closed: trackMapState.cachedClosed,
    segments: trackMapState.cachedSegments,
    bounds: trackMapState.cachedBounds,
    referenceCarIdx: trackMapState.referenceCarIdx,
    updatedAtMs: trackMapState.updatedAtMs,
    source,
    freshness: {
      fresh: sessionFresh && (sampleFresh || hasConfirmedGeometry),
      sessionFresh,
      sampleFresh,
      ageMs: sampleAgeMs,
      sessionAgeMs,
      lastSampleAtMs: trackMapState.updatedAtMs,
      confirmedLaps: trackMapState.confirmedValidLaps,
      pendingLapBuckets: trackMapState.pendingObservedBuckets,
    },
  };
}

/**
 * Métricas determinísticas de consumo de memória em RAM (para auditoria técnica).
 */
export function getF1TrackMapMemoryStats(): F1TrackMapMemoryStats {
  // confirmed: Float64X(8)+Float64Z(8)+Uint32Count(4) = 20 B
  // staged: Float64X(8)+Float64Z(8)+Uint32Count(4)+Uint16Passes(2)+Uint8Clean(1)+Uint8Promoted(1) = 24 B
  // pending: Float64X(8)+Float64Z(8)+Uint32Count(4)+Uint8Trusted(1)+Uint32MinF(4)+Uint32MaxF(4)+Uint8Flags(1) = 30 B
  const bytesPerBucket = 20 + 24 + 30;
  const typedArrayBytes =
    trackMapState.confirmedSumX !== null
      ? trackMapState.totalBuckets * bytesPerBucket
      : 0;
  let cachedPointsCount = 0;
  for (let i = 0; i < trackMapState.cachedSegments.length; i++) {
    cachedPointsCount += trackMapState.cachedSegments[i].length;
  }

  return {
    totalBuckets: trackMapState.totalBuckets,
    typedArrayBytes,
    maxTheoreticalTypedArrayBytes: F1_TRACK_MAP_MAX_BUCKETS * bytesPerBucket,
    confirmedObservedBuckets: trackMapState.confirmedObservedBuckets,
    pendingObservedBuckets: trackMapState.pendingObservedBuckets,
    confirmedValidLaps: trackMapState.confirmedValidLaps,
    cachedSegmentsCount: trackMapState.cachedSegments.length,
    cachedPointsCount,
  };
}
