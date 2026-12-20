/**
 * Offline F1 UDP Replay Harness (Test-Only).
 *
 * Feeds synthetic or captured JSONL UDP packets directly into `processF1UdpPacketBuffer`
 * preserving raw payload bytes, sequence ordering, inter-packet `deltaMs`, `sessionUID`,
 * `packetFormat`, and sanitized metadata — WITHOUT opening UDP sockets or port 20777.
 */

import {
  processF1UdpPacketBuffer,
  parseAndValidateF1PacketHeader,
  type F1PacketProcessOutcome,
} from '../../../src/server/f1TelemetryEngine.ts';

export interface F1UdpReplayRecord {
  seq: number;
  deltaMs: number;
  packetFormat: number;
  packetId: number;
  sessionUID: string;
  payloadBase64: string;
  meta?: {
    source: 'synthetic' | 'controlled_windows_capture';
    scenario?: string;
    note?: string;
  };
}

export interface F1UdpReplayStepResult {
  seq: number;
  simulatedNowMs: number;
  outcome: F1PacketProcessOutcome;
}

export interface F1UdpReplaySummary {
  totalPackets: number;
  acceptedPackets: number;
  rejectedPackets: number;
  rejectReasons: Record<string, number>;
  steps: F1UdpReplayStepResult[];
}

export function createReplayRecordFromBuffer(
  seq: number,
  deltaMs: number,
  payload: Buffer,
  meta?: F1UdpReplayRecord['meta']
): F1UdpReplayRecord {
  const parsed = parseAndValidateF1PacketHeader(payload);
  return {
    seq,
    deltaMs: Math.max(0, Math.round(deltaMs)),
    packetFormat: parsed.header ? parsed.header.packetFormat : 0,
    packetId: parsed.header ? parsed.header.packetId : -1,
    sessionUID: parsed.header ? parsed.header.sessionUID : '0',
    payloadBase64: payload.toString('base64'),
    meta: meta ?? { source: 'synthetic' },
  };
}

export function serializeReplayToJsonl(records: readonly F1UdpReplayRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

export function parseReplayFromJsonl(jsonl: string): F1UdpReplayRecord[] {
  return jsonl
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as F1UdpReplayRecord)
    .sort((a, b) => a.seq - b.seq);
}

export function replayUdpPacketsOffline(
  records: readonly F1UdpReplayRecord[],
  startNowMs = 1_760_000_000_000
): F1UdpReplaySummary {
  let currentNowMs = startNowMs;
  const steps: F1UdpReplayStepResult[] = [];
  const rejectReasons: Record<string, number> = {};
  let acceptedPackets = 0;
  let rejectedPackets = 0;

  for (const record of records) {
    currentNowMs += Math.max(0, record.deltaMs);
    const rawBuf = Buffer.from(record.payloadBase64, 'base64');
    const outcome = processF1UdpPacketBuffer(rawBuf, currentNowMs);
    steps.push({
      seq: record.seq,
      simulatedNowMs: currentNowMs,
      outcome,
    });
    if (outcome.accepted) {
      acceptedPackets += 1;
    } else {
      rejectedPackets += 1;
      rejectReasons[outcome.reason] = (rejectReasons[outcome.reason] ?? 0) + 1;
    }
  }

  return {
    totalPackets: records.length,
    acceptedPackets,
    rejectedPackets,
    rejectReasons,
    steps,
  };
}
