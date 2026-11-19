import dgram from 'dgram';

// ============================================================================
// TELEMETRIA UDP NATIVA EA SPORTS F1 (F1 23 / F1 24 / F1 25 — PORTA 20777)
// Monitora posição na corrida, volta atual e Safety Car com 0ms de latência!
// ============================================================================
export type F1AlertPriority = 1 | 2 | 3; // 3 = CRÍTICA (SC, VSC, Punição, Box), 2 = ALTA (Ultrapassagem/Perda), 1 = NORMAL (Volta/DRS)

export interface F1VoiceAlertItem {
  text: string;
  priority: F1AlertPriority;
  createdAtMs: number;
}

export interface F1TyresFour {
  rl: number;
  rr: number;
  fl: number;
  fr: number;
}

export interface F1LiveTelemetryState {
  lastPacketAtMs: number;
  packetFormat: number;
  gameYear: number;
  position: number;
  candidatePosition: number;
  candidatePositionSinceMs: number;
  currentLap: number;
  pitStatus: number;
  speedKmh: number;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  gapToCarAheadSec: number;
  penaltiesSec: number;
  cornerWarnings: number;
  safetyCarStatus: number;
  // Packet 7 (Car Status)
  fuelInTankKg: number;
  fuelRemainingLaps: number;
  fuelMix: number; // 0=Lean, 1=Standard, 2=Rich, 3=Max
  ersBatteryPct: number; // 0..100
  ersDeployMode: number; // 0=None, 1=Medium, 2=Hotlap, 3=Overtake
  visualTyreCompound: string; // 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET'
  visualTyreLabelPt: string; // 'Macio' | 'Médio' | 'Duro' | 'Intermediário' | 'Chuva'
  tyresAgeLaps: number;
  // Packet 10 (Car Damage)
  tyresWear: F1TyresFour; // RL, RR, FL, FR (%)
  maxTyreWear: number;
  mostWornTyreLabelPt: string;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  // Packet 6 (Car Telemetry Temperatures)
  tyresSurfaceTempC: F1TyresFour;
  tyresInnerTempC: F1TyresFour;
  engineTempC: number;
  // Controle de Alertas e Cooldown Anti-Spam
  alertsEnabled: boolean;
  raceEngineerMode: boolean;
  lastAlertAtMs: number;
  lastDrsAlertAtMs: number;
  lastErsAlertAtMs: number;
  warnedTyreWear50: boolean;
  warnedTyreWear70: boolean;
  warnedLowFuel: boolean;
  warnedLowErs: boolean;
  warnedFullErs: boolean;
  lastWarnedFrontWingDamage: number;
  lastWarnedRearWingDamage: number;
  lastOvertakeVariant: number;
  lastLossVariant: number;
  hasLoggedConnection: boolean;
  hasLoggedLapPacket: boolean;
  lockedHeaderSize: number;
  lockedCarStride: number;
  lockedPosOffset: number;
  pendingVoiceAlerts: F1VoiceAlertItem[];
  lastEnqueuedAlertText: string;
  lastEnqueuedAlertAtMs: number;
}

export const f1TelemetryState: F1LiveTelemetryState = {
  lastPacketAtMs: 0,
  packetFormat: 2026,
  gameYear: 25,
  position: 0,
  candidatePosition: 0,
  candidatePositionSinceMs: 0,
  currentLap: 0,
  pitStatus: 0,
  speedKmh: 0,
  gear: 0,
  engineRpm: 0,
  drsActive: false,
  drsAllowed: false,
  gapToCarAheadSec: 0,
  penaltiesSec: 0,
  cornerWarnings: 0,
  safetyCarStatus: 0,
  fuelInTankKg: 0,
  fuelRemainingLaps: 1.5,
  fuelMix: 1,
  ersBatteryPct: 100,
  ersDeployMode: 1,
  visualTyreCompound: 'SOFT',
  visualTyreLabelPt: 'Macio',
  tyresAgeLaps: 0,
  tyresWear: { rl: 0, rr: 0, fl: 0, fr: 0 },
  maxTyreWear: 0,
  mostWornTyreLabelPt: 'dianteiro esquerdo',
  frontLeftWingDamage: 0,
  frontRightWingDamage: 0,
  rearWingDamage: 0,
  floorDamage: 0,
  tyresSurfaceTempC: { rl: 85, rr: 85, fl: 88, fr: 88 },
  tyresInnerTempC: { rl: 92, rr: 92, fl: 95, fr: 95 },
  engineTempC: 105,
  alertsEnabled: true,
  raceEngineerMode: true,
  lastAlertAtMs: 0,
  lastDrsAlertAtMs: 0,
  lastErsAlertAtMs: 0,
  warnedTyreWear50: false,
  warnedTyreWear70: false,
  warnedLowFuel: false,
  warnedLowErs: false,
  warnedFullErs: false,
  lastWarnedFrontWingDamage: 0,
  lastWarnedRearWingDamage: 0,
  lastOvertakeVariant: -1,
  lastLossVariant: -1,
  hasLoggedConnection: false,
  hasLoggedLapPacket: false,
  lockedHeaderSize: -1,
  lockedCarStride: -1,
  lockedPosOffset: -1,
  pendingVoiceAlerts: [],
  lastEnqueuedAlertText: '',
  lastEnqueuedAlertAtMs: 0,
};

let sanitizeF1TextFn: (text: string) => string = (text: string) => text;

// Fila Inteligente de Prioridade de Rádio F1 25:
// 3 = CRÍTICA (Safety Car, VSC, Punição, Box), 2 = ALTA (Ultrapassagem, Perda de Posição), 1 = NORMAL (Volta, DRS)
// Nunca permite que um alerta NORMAL apague um alerta ALTA ou CRÍTICA, e evita duplicatas seguidas!
export function enqueueF1VoiceAlert(
  rawText: string,
  priority: F1AlertPriority
): void {
  const cleanText = sanitizeF1TextFn(rawText.trim());
  if (!cleanText) return;
  const nowMs = Date.now();

  // Evita enfileirar o mesmo alerta repetido em menos de 6 segundos
  if (
    f1TelemetryState.lastEnqueuedAlertText === cleanText &&
    nowMs - f1TelemetryState.lastEnqueuedAlertAtMs < 6000
  ) {
    return;
  }
  if (f1TelemetryState.pendingVoiceAlerts.some((a) => a.text === cleanText)) {
    return;
  }

  f1TelemetryState.lastEnqueuedAlertText = cleanText;
  f1TelemetryState.lastEnqueuedAlertAtMs = nowMs;

  // Se chegar um alerta CRÍTICO (3) ou ALTA (2), descarta avisos NORMAIS (1) antigos que ainda não foram falados
  // para que uma ultrapassagem ou Safety Car seja falado imediatamente sem atraso!
  if (priority >= 2) {
    f1TelemetryState.pendingVoiceAlerts =
      f1TelemetryState.pendingVoiceAlerts.filter((a) => a.priority >= 2);
  } else {
    // Se chegar um alerta NORMAL (1) mas já houver um alerta CRÍTICO (3) ou ALTA (2) esperando na fila,
    // ignora o aviso menor para não congestionar o rádio!
    const hasHighPriorityPending = f1TelemetryState.pendingVoiceAlerts.some(
      (a) => a.priority >= 2
    );
    if (hasHighPriorityPending) {
      return;
    }
  }

  f1TelemetryState.pendingVoiceAlerts.push({
    text: cleanText,
    priority,
    createdAtMs: nowMs,
  });

  // Ordena por maior prioridade primeiro e mais antigo dentro da mesma prioridade, mantendo no máximo 3 alertas
  f1TelemetryState.pendingVoiceAlerts.sort((a, b) =>
    b.priority !== a.priority
      ? b.priority - a.priority
      : a.createdAtMs - b.createdAtMs
  );
  if (f1TelemetryState.pendingVoiceAlerts.length > 3) {
    f1TelemetryState.pendingVoiceAlerts.length = 3;
  }
}

function pickF1OvertakeCallout(
  prevPos: number,
  newPos: number,
  lapNum: number,
  gapAheadSec = 0
): string {
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const gapHint =
    newPos > 1 && gapAheadSec > 0.1 && gapAheadSec < 15
      ? ` O P${newPos - 1} está a ${gapAheadSec.toFixed(1).replace('.', ',')} segundos à frente!`
      : '';
  if (newPos === 1) {
    const p1Lines = [
      `Liderança da corrida, P1! Bela manobra${lapSuffix}, agora abre vantagem e controla o ritmo!`,
      `Assumimos o P1${lapSuffix}! Ultrapassagem perfeita, pista limpa pela frente!`,
      `P1 é nosso${lapSuffix}! Excelente execução na freada, agora gerencia os pneus e a bateria!`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % p1Lines.length;
    return sanitizeF1TextFn(p1Lines[f1TelemetryState.lastOvertakeVariant]);
  }

  if (newPos <= 3 && prevPos > 3) {
    const podiumLines = [
      `Entramos na zona de pódio! Subimos de P${prevPos} para P${newPos}${lapSuffix}, bela manobra!${gapHint}`,
      `P${newPos} garantido${lapSuffix}! Estamos no pódio, mantém esse ritmo forte!${gapHint}`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % podiumLines.length;
    return sanitizeF1TextFn(
      podiumLines[f1TelemetryState.lastOvertakeVariant]
    );
  }

  const lines = [
    `Boa manobra na freada! Subimos de P${prevPos} para P${newPos}${lapSuffix}!${gapHint}`,
    `Bela ultrapassagem por dentro! P${newPos} é nosso${lapSuffix}!${gapHint || ' Já foca no próximo carro à frente!'}`,
    `Posição ganha! Deixamos o P${prevPos} para trás, estamos em P${newPos}${lapSuffix}.${gapHint || ' Ritmo excelente!'}`,
    `Ultrapassagem limpa! Subimos para P${newPos}${lapSuffix}, cuida da tração na saída de curva!${gapHint}`,
    `Isso aí, bela execução! Ganhamos o P${newPos}${lapSuffix}, mantém o pé embaixo!${gapHint}`,
    `Passamos! P${newPos} confirmado${lapSuffix}, usa o DRS para descolar do carro de trás!`,
  ];
  f1TelemetryState.lastOvertakeVariant =
    (f1TelemetryState.lastOvertakeVariant + 1) % lines.length;
  return sanitizeF1TextFn(lines[f1TelemetryState.lastOvertakeVariant]);
}

function pickF1PositionLossCallout(
  prevPos: number,
  newPos: number,
  lapNum: number
): string {
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const lines = [
    `Perdemos posição, caímos de P${prevPos} para P${newPos}${lapSuffix}. Cola no vácuo para dar o troco no DRS!`,
    `Caímos para P${newPos}${lapSuffix}. Cabeça fria, prepara a saída de curva e busca de volta na reta!`,
    `Posição perdida, estamos em P${newPos}${lapSuffix}. Economiza bateria agora para contra-atacar na zona de DRS!`,
    `Fomos ultrapassados, P${newPos} agora${lapSuffix}. Mantém a pressão no espelho dele que ele vai errar!`,
    `Descemos de P${prevPos} para P${newPos}${lapSuffix}. Sem pânico, mantém o ritmo constante que a janela vai abrir!`,
  ];
  f1TelemetryState.lastLossVariant =
    (f1TelemetryState.lastLossVariant + 1) % lines.length;
  return sanitizeF1TextFn(lines[f1TelemetryState.lastLossVariant]);
}

function detectLapDataLayout(
  msg: Buffer,
  packetFormat = 2026
): {
  headerSize: number;
  carStride: number;
  posOffset: number;
  playerCarIdx: number;
  numCars: number;
} | null {
  // No Formato UDP 2026 (F1 25 Expansão 2026 com 11 equipes), m_lapData tem 24 carros (m_lapData[24]).
  // Nos Formatos 2023/2024/2025, m_lapData tem 22 carros (m_lapData[22]).
  const candidateCarCounts =
    packetFormat >= 2026 ? [24, 22, 20] : [22, 24, 20];
  const candidateHeaders = [29, 28, 30, 24, 31, 32];
  const candidateTrails = [2, 0, 1, 3, 4, 6, 8];
  const priorityOffsets = [32, 33, 34, 30, 31, 35, 36, 37, 38];

  let bestMatch: {
    headerSize: number;
    carStride: number;
    posOffset: number;
    playerCarIdx: number;
    numCars: number;
    score: number;
  } | null = null;

  for (const numCars of candidateCarCounts) {
    for (const h of candidateHeaders) {
      for (const trail of candidateTrails) {
        const rem = msg.length - h - trail;
        if (rem < numCars * 40 || rem > numCars * 72 || rem % numCars !== 0) {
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

          // Valida os 6 bytes consecutivos reais da estrutura LapData da EA Sports:
          // [0]=carPosition(1..24), [1]=currentLapNum(0..200), [2]=pitStatus(0..2),
          // [3]=numPitStops(0..25), [4]=sector(0..2), [5]=currentLapInvalid(0..1)
          if (
            playerPos < 1 ||
            playerPos > numCars ||
            playerLap > 200 ||
            playerPit > 2 ||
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

          if (!validGrid || activeCars < 1) continue;

          let score = activeCars * 15;
          if (seenPositions.has(1)) score += 25;
          if (activeCars >= 10 && maxPosSeen === activeCars) score += 30;
          if (h === 29) score += 25;
          if (trail === 2) score += 25;
          if (off === 32 || off === 33 || off === 30) score += 35;
          else if (off >= 30 && off <= 35) score += 20;
          if (packetFormat >= 2026 && numCars === 24) score += 30;
          if (packetFormat < 2026 && numCars === 22) score += 30;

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
              score,
            };
          }
        }
      }
    }
  }

  // Fallback direto para a geometria oficial do PacketLapData (ID=2) caso o jogador esteja em Time Trial ou volta única
  if (!bestMatch && msg.length >= 900) {
    const h = 29;
    const numCars =
      (msg.length - h - 2) % 24 === 0
        ? 24
        : (msg.length - h - 2) % 22 === 0
        ? 22
        : packetFormat >= 2026
        ? 24
        : 22;
    const stride = Math.floor((msg.length - h) / numCars);
    const pIdx = msg.readUInt8(27) < numCars ? msg.readUInt8(27) : 0;
    const playerBase = h + pIdx * stride;

    for (const off of [32, 33, 30, 34, 31, 35]) {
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
          };
        }
      }
    }
  }

  return bestMatch;
}

export function resetF1SessionTelemetryState(): void {
  f1TelemetryState.position = 0;
  f1TelemetryState.candidatePosition = 0;
  f1TelemetryState.candidatePositionSinceMs = 0;
  f1TelemetryState.currentLap = 0;
  f1TelemetryState.pitStatus = 0;
  f1TelemetryState.penaltiesSec = 0;
  f1TelemetryState.cornerWarnings = 0;
  f1TelemetryState.safetyCarStatus = 0;
  f1TelemetryState.warnedTyreWear50 = false;
  f1TelemetryState.warnedTyreWear70 = false;
  f1TelemetryState.warnedLowFuel = false;
  f1TelemetryState.warnedLowErs = false;
  f1TelemetryState.warnedFullErs = false;
  f1TelemetryState.lastWarnedFrontWingDamage = 0;
  f1TelemetryState.lastWarnedRearWingDamage = 0;
  f1TelemetryState.lockedHeaderSize = -1;
  f1TelemetryState.lockedCarStride = -1;
  f1TelemetryState.lockedPosOffset = -1;
}

let activeF1UdpSocket: dgram.Socket | null = null;

export function stopF1UdpTelemetryListener(): void {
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

    udpSocket.on('message', (msg: Buffer) => {
      if (msg.length < 29) return;
      const packetFormat = msg.readUInt16LE(0);
      if (packetFormat < 2020 || packetFormat > 2035) return;

      const gameYear = msg.readUInt8(2);
      const packetId = msg.readUInt8(6);

      const nowPacketMs = Date.now();
      // Se ficou mais de 20 segundos sem pacotes (saiu para o menu/lobby), reseta o estado de sessão para a próxima corrida!
      if (
        f1TelemetryState.lastPacketAtMs > 0 &&
        nowPacketMs - f1TelemetryState.lastPacketAtMs > 20000
      ) {
        resetF1SessionTelemetryState();
      }
      f1TelemetryState.lastPacketAtMs = nowPacketMs;
      f1TelemetryState.packetFormat = packetFormat;
      f1TelemetryState.gameYear = gameYear || 25;

      if (!f1TelemetryState.hasLoggedConnection) {
        f1TelemetryState.hasLoggedConnection = true;
        console.log(
          `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
        );
      }

      // Packet ID 1 = Session Packet (Safety Car status)
      if (packetId === 1 && msg.length >= 49) {
        const scStatus = msg.readUInt8(48);
        if (
          scStatus !== f1TelemetryState.safetyCarStatus &&
          f1TelemetryState.safetyCarStatus !== 0 &&
          f1TelemetryState.alertsEnabled
        ) {
          if (scStatus === 1) {
            enqueueF1VoiceAlert(
              'Chefe, atenção! Safety Car na pista! Reduza o ritmo e avalie janela de box.',
              3
            );
          } else if (scStatus === 2) {
            enqueueF1VoiceAlert(
              'Chefe, Safety Car Virtual ativado! Mantenha o delta positivo.',
              3
            );
          } else if (scStatus === 3) {
            enqueueF1VoiceAlert(
              'Bandeira vermelha! Sessão interrompida, recolha o carro para o pit lane com cuidado.',
              3
            );
          }
        }
        f1TelemetryState.safetyCarStatus = scStatus;
        return;
      }

      // Helper seguro de resolução de Stride para pacotes por carro (22 carros F1 23-25 ou 24 carros Expansão 2026)
      const resolveCarPacketBase = (
        trailCandidates: number[],
        minStride: number,
        maxStride: number
      ): { base: number; stride: number; numCars: number } | null => {
        const headerLen =
          f1TelemetryState.lockedHeaderSize >= 24 &&
          f1TelemetryState.lockedHeaderSize <= 32
            ? f1TelemetryState.lockedHeaderSize
            : 29;
        if (msg.length <= headerLen + 20 * minStride) return null;
        const carCounts = packetFormat >= 2026 ? [24, 22] : [22, 24];
        for (const nCars of carCounts) {
          for (const trail of trailCandidates) {
            const rem = msg.length - headerLen - trail;
            if (rem > 0 && rem % nCars === 0) {
              const s = rem / nCars;
              if (s >= minStride && s <= maxStride) {
                const rawIdx =
                  headerLen >= 2 && msg.readUInt8(headerLen - 2) < nCars
                    ? msg.readUInt8(headerLen - 2)
                    : msg.length > 27 && msg.readUInt8(27) < nCars
                    ? msg.readUInt8(27)
                    : 0;
                const base = headerLen + rawIdx * s;
                if (base + s <= msg.length) {
                  return { base, stride: s, numCars: nCars };
                }
              }
            }
          }
        }
        const fallbackCars = packetFormat >= 2026 ? 24 : 22;
        const fallbackStride = Math.floor(
          (msg.length - headerLen) / fallbackCars
        );
        if (fallbackStride >= minStride && fallbackStride <= maxStride) {
          const pIdx =
            msg.length > 27 && msg.readUInt8(27) < fallbackCars
              ? msg.readUInt8(27)
              : 0;
          const base = headerLen + pIdx * fallbackStride;
          if (base + fallbackStride <= msg.length) {
            return { base, stride: fallbackStride, numCars: fallbackCars };
          }
        }
        return null;
      };

      // Packet ID 6 = Car Telemetry Packet (Velocidade, Marcha, RPM, DRS Ativo, Temperaturas de Pneus e Motor)
      if (packetId === 6 && msg.length >= 29 + 20 * 50) {
        const layout6 = resolveCarPacketBase([3, 0, 1, 2, 4], 52, 72);
        if (!layout6) return;
        const { base } = layout6;

        // Offset 0: m_speed (uint16)
        if (base + 2 <= msg.length) {
          const spd = msg.readUInt16LE(base);
          if (spd >= 0 && spd <= 420) {
            f1TelemetryState.speedKmh = spd;
          }
        }
        // Offset 15: m_gear (int8), Offset 16: m_engineRPM (uint16), Offset 18: m_drs (uint8)
        if (base + 19 <= msg.length) {
          const gear = msg.readInt8(base + 15);
          const rpm = msg.readUInt16LE(base + 16);
          const drs = msg.readUInt8(base + 18);
          if (gear >= -1 && gear <= 8) f1TelemetryState.gear = gear;
          if (rpm >= 0 && rpm <= 18000) f1TelemetryState.engineRpm = rpm;
          if (drs === 0 || drs === 1) f1TelemetryState.drsActive = drs === 1;
        }
        // Offset 30..33: m_tyresSurfaceTemperature[4] (uint8[4]: RL, RR, FL, FR)
        // Offset 34..37: m_tyresInnerTemperature[4] (uint8[4]: RL, RR, FL, FR)
        // Offset 38..39: m_engineTemperature (uint16)
        if (base + 40 <= msg.length) {
          const sRL = msg.readUInt8(base + 30);
          const sRR = msg.readUInt8(base + 31);
          const sFL = msg.readUInt8(base + 32);
          const sFR = msg.readUInt8(base + 33);
          if (sRL >= 15 && sRL <= 220 && sFL >= 15 && sFL <= 220) {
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
          if (iRL >= 15 && iRL <= 230 && iFL >= 15 && iFL <= 230) {
            f1TelemetryState.tyresInnerTempC = {
              rl: iRL,
              rr: iRR,
              fl: iFL,
              fr: iFR,
            };
          }
          const engTemp = msg.readUInt16LE(base + 38);
          if (engTemp >= 30 && engTemp <= 190) {
            f1TelemetryState.engineTempC = engTemp;
          }
        }
        return;
      }

      // Packet ID 7 = Car Status Packet (Combustível em Voltas, Bateria ERS %, Modo ERS, Composto de Pneu, Idade, DRS Permitido)
      if (packetId === 7 && msg.length >= 29 + 20 * 45) {
        const layout7 = resolveCarPacketBase([0, 1, 2, 3, 4], 45, 68);
        if (!layout7) return;
        const { base, stride } = layout7;
        const nowMs = Date.now();

        // Offset 2: m_fuelMix (uint8), Offset 5: m_fuelInTank (float), Offset 13: m_fuelRemainingLaps (float)
        if (base + 17 <= msg.length) {
          const mix = msg.readUInt8(base + 2);
          const fuelKg = msg.readFloatLE(base + 5);
          const fuelLaps = msg.readFloatLE(base + 13);
          if (mix <= 3) f1TelemetryState.fuelMix = mix;
          if (Number.isFinite(fuelKg) && fuelKg >= 0 && fuelKg <= 160) {
            f1TelemetryState.fuelInTankKg = Number(fuelKg.toFixed(1));
          }
          if (Number.isFinite(fuelLaps) && fuelLaps >= -30 && fuelLaps <= 150) {
            f1TelemetryState.fuelRemainingLaps = Number(fuelLaps.toFixed(2));

            // Alerta CRÍTICO (3): Combustível abaixo de 0.4 voltas (com trava anti-spam)
            if (fuelLaps > 0.85) {
              f1TelemetryState.warnedLowFuel = false;
            } else if (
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
                `Margem de combustível crítica, ${fuelStr} voltas! Economize ou faça Lift and Coast nas freadas.`,
                3
              );
            }
          }
        }

        // Offset 22: m_drsAllowed (uint8), Offset 26: m_visualTyreCompound (uint8), Offset 27: m_tyresAgeLaps (uint8)
        if (base + 28 <= msg.length) {
          const drsAll = msg.readUInt8(base + 22);
          const visComp = msg.readUInt8(base + 26);
          const ageLaps = msg.readUInt8(base + 27);
          if (drsAll === 0 || drsAll === 1) {
            f1TelemetryState.drsAllowed = drsAll === 1;
          }
          if (ageLaps <= 200) {
            f1TelemetryState.tyresAgeLaps = ageLaps;
          }
          if (visComp === 16 || visComp === 19 || visComp === 20) {
            f1TelemetryState.visualTyreCompound = 'SOFT';
            f1TelemetryState.visualTyreLabelPt = 'Macio';
          } else if (visComp === 17 || visComp === 21) {
            f1TelemetryState.visualTyreCompound = 'MEDIUM';
            f1TelemetryState.visualTyreLabelPt = 'Médio';
          } else if (visComp === 18 || visComp === 22) {
            f1TelemetryState.visualTyreCompound = 'HARD';
            f1TelemetryState.visualTyreLabelPt = 'Duro';
          } else if (visComp === 7) {
            f1TelemetryState.visualTyreCompound = 'INTER';
            f1TelemetryState.visualTyreLabelPt = 'Intermediário';
          } else if (visComp === 8 || visComp === 15) {
            f1TelemetryState.visualTyreCompound = 'WET';
            f1TelemetryState.visualTyreLabelPt = 'Chuva';
          }
        }

        // Offset ERS: 37 nos pacotes F1 23/24/25 (stride >= 55) ou 29 no F1 22 (stride < 55)
        const ersOffset = stride >= 55 ? 37 : 29;
        if (base + ersOffset + 5 <= msg.length) {
          const ersJoules = msg.readFloatLE(base + ersOffset);
          const deployMode = msg.readUInt8(base + ersOffset + 4);
          if (deployMode <= 3) {
            f1TelemetryState.ersDeployMode = deployMode;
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

            // Reset de travas ERS quando a bateria normaliza
            if (pct >= 35) f1TelemetryState.warnedLowErs = false;
            if (pct <= 82) f1TelemetryState.warnedFullErs = false;

            if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.currentLap >= 1 &&
              f1TelemetryState.pitStatus === 0 &&
              nowMs - f1TelemetryState.lastErsAlertAtMs > 45000 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 6000
            ) {
              if (pct > 0 && pct <= 14 && !f1TelemetryState.warnedLowErs) {
                f1TelemetryState.warnedLowErs = true;
                f1TelemetryState.lastErsAlertAtMs = nowMs;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Bateria ERS baixa, em ${pct}%. Desative o modo Ultrapassagem para recuperar carga nas freadas.`,
                  1
                );
              } else if (
                pct >= 98 &&
                deployMode <= 1 &&
                f1TelemetryState.speedKmh > 170 &&
                !f1TelemetryState.warnedFullErs
              ) {
                f1TelemetryState.warnedFullErs = true;
                f1TelemetryState.lastErsAlertAtMs = nowMs;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Bateria ERS cheia em ${pct}%! Pode usar o botão de Ultrapassagem nas retas para ganhar tempo de volta.`,
                  1
                );
              }
            }
          }
        }
        return;
      }

      // Packet ID 10 = Car Damage Packet (Desgaste % dos 4 Pneus RL, RR, FL, FR e Danos nas Asas e Assoalho)
      if (packetId === 10 && msg.length >= 29 + 20 * 38) {
        const layout10 = resolveCarPacketBase([0, 1, 2, 3, 4], 38, 60);
        if (!layout10) return;
        const { base, stride } = layout10;
        const nowMs = Date.now();

        // Offset 0..15: m_tyresWear[4] (float[4]: RL=0, RR=4, FL=8, FR=12)
        if (base + 16 <= msg.length) {
          const wRL = msg.readFloatLE(base + 0);
          const wRR = msg.readFloatLE(base + 4);
          const wFL = msg.readFloatLE(base + 8);
          const wFR = msg.readFloatLE(base + 12);

          if (
            Number.isFinite(wRL) &&
            Number.isFinite(wRR) &&
            Number.isFinite(wFL) &&
            Number.isFinite(wFR) &&
            wRL >= 0 &&
            wRL <= 100 &&
            wFL >= 0 &&
            wFL <= 100
          ) {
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

            // Se trocou pneus no box (desgaste voltou abaixo de 15%), reseta avisos de 50% e 70%
            if (maxWear < 15) {
              f1TelemetryState.warnedTyreWear50 = false;
              f1TelemetryState.warnedTyreWear70 = false;
            } else if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.currentLap >= 1 &&
              f1TelemetryState.pitStatus === 0
            ) {
              if (maxWear >= 70 && !f1TelemetryState.warnedTyreWear70) {
                f1TelemetryState.warnedTyreWear70 = true;
                f1TelemetryState.warnedTyreWear50 = true;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Pneus no limite! ${maxWear}% de desgaste no pneu ${maxLabel}, considere box nesta volta!`,
                  3
                );
              } else if (
                maxWear >= 50 &&
                maxWear < 70 &&
                !f1TelemetryState.warnedTyreWear50
              ) {
                f1TelemetryState.warnedTyreWear50 = true;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Atenção nos pneus, chegamos a ${maxWear}% de desgaste no ${maxLabel}. Cuide da tração nas saídas de curva.`,
                  2
                );
              }
            }
          }
        }

        // Offset de Danos de Asa: No F1 24/25 (stride >= 46, com m_tyreBlisters[4]), fica no byte 28; no F1 23 (stride 42), no byte 24
        const wingOffset = stride >= 46 ? 28 : 24;
        if (base + wingOffset + 4 <= msg.length) {
          const flWing = msg.readUInt8(base + wingOffset);
          const frWing = msg.readUInt8(base + wingOffset + 1);
          const rWing = msg.readUInt8(base + wingOffset + 2);
          const floorDmg = msg.readUInt8(base + wingOffset + 3);

          if (
            flWing <= 100 &&
            frWing <= 100 &&
            rWing <= 100 &&
            floorDmg <= 100
          ) {
            f1TelemetryState.frontLeftWingDamage = flWing;
            f1TelemetryState.frontRightWingDamage = frWing;
            f1TelemetryState.rearWingDamage = rWing;
            f1TelemetryState.floorDamage = floorDmg;

            const maxFrontWing = Math.max(flWing, frWing);
            if (maxFrontWing < 10) {
              f1TelemetryState.lastWarnedFrontWingDamage = 0;
            }
            if (rWing < 10) {
              f1TelemetryState.lastWarnedRearWingDamage = 0;
            }

            if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.pitStatus === 0
            ) {
              if (
                maxFrontWing >= 25 &&
                maxFrontWing - f1TelemetryState.lastWarnedFrontWingDamage >= 15
              ) {
                f1TelemetryState.lastWarnedFrontWingDamage = maxFrontWing;
                f1TelemetryState.lastAlertAtMs = nowMs;
                const sideTxt =
                  flWing > frWing
                    ? 'no lado esquerdo da asa dianteira'
                    : frWing > flWing
                    ? 'no lado direito da asa dianteira'
                    : 'na asa dianteira';
                enqueueF1VoiceAlert(
                  `Detectamos dano ${sideTxt} em ${maxFrontWing}%! Cuidado com a perda de downforce nas curvas e avalie box.`,
                  3
                );
              } else if (
                rWing >= 25 &&
                rWing - f1TelemetryState.lastWarnedRearWingDamage >= 15
              ) {
                f1TelemetryState.lastWarnedRearWingDamage = rWing;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Atenção! Dano severo na asa traseira em ${rWing}%, cuidado com a traseira solta nas freadas!`,
                  3
                );
              }
            }
          }
        }
        return;
      }

      // EXCLUSIVAMENTE Packet ID 2 = Lap Data Packet (suporta 22 carros F1 23-25 e 24 carros Formato 2026)
      if (packetId === 2 && msg.length >= 29 + 20 * 40) {
        let headerSize = f1TelemetryState.lockedHeaderSize;
        let carStride = f1TelemetryState.lockedCarStride;
        let posOffset = f1TelemetryState.lockedPosOffset;
        let playerCarIdx = msg.readUInt8(27) <= 23 ? msg.readUInt8(27) : 0;

        if (headerSize < 0 || carStride < 0 || posOffset < 0) {
          const layout = detectLapDataLayout(msg, packetFormat);
          if (!layout) {
            if (!f1TelemetryState.hasLoggedLapPacket) {
              f1TelemetryState.hasLoggedLapPacket = true;
              console.log(
                `[STARK F1 UDP] Pacote LapData (ID=2) recebido (Tam=${msg.length}B, Formato=${packetFormat}). Aguardando saída dos carros para travar grelha...`
              );
            }
            return;
          }
          headerSize = layout.headerSize;
          carStride = layout.carStride;
          posOffset = layout.posOffset;
          playerCarIdx = layout.playerCarIdx;

          f1TelemetryState.lockedHeaderSize = headerSize;
          f1TelemetryState.lockedCarStride = carStride;
          f1TelemetryState.lockedPosOffset = posOffset;
          console.log(
            `[STARK F1 UDP] Grelha LapData (ID=2) TRAVADA com sucesso! (Tam=${msg.length}B, Carros=${layout.numCars}, Header=${headerSize}, Stride=${carStride}, Offset=${posOffset}, PlayerIdx=${playerCarIdx})`
          );
        } else if (headerSize >= 2 && msg.readUInt8(headerSize - 2) <= 23) {
          playerCarIdx = msg.readUInt8(headerSize - 2);
        }

        const carBaseOffset = headerSize + playerCarIdx * carStride;
        if (carBaseOffset + posOffset + 2 < msg.length) {
          const carPos = msg.readUInt8(carBaseOffset + posOffset);
          const lapNum = msg.readUInt8(carBaseOffset + posOffset + 1);
          const pitStat = msg.readUInt8(carBaseOffset + posOffset + 2);

          // Lê Delta para o carro da frente (em segundos) e Punições/Advertências de limite de pista se caberem no stride
          if (posOffset >= 18 && carBaseOffset + posOffset - 16 <= msg.length) {
            const deltaMs = msg.readUInt16LE(carBaseOffset + posOffset - 18);
            const deltaMin = msg.readUInt8(carBaseOffset + posOffset - 16);
            if (carPos > 1 && deltaMin === 0 && deltaMs > 40 && deltaMs < 45000) {
              f1TelemetryState.gapToCarAheadSec = Number(
                (deltaMs / 1000).toFixed(1)
              );
            } else if (carPos === 1) {
              f1TelemetryState.gapToCarAheadSec = 0;
            }
          }

          if (carBaseOffset + posOffset + 8 < msg.length) {
            const penSec = msg.readUInt8(carBaseOffset + posOffset + 6);
            const cornerWarn = msg.readUInt8(carBaseOffset + posOffset + 8);
            const nowPenMs = Date.now();
            if (
              penSec <= 60 &&
              penSec > f1TelemetryState.penaltiesSec &&
              f1TelemetryState.position > 0 &&
              f1TelemetryState.alertsEnabled &&
              nowPenMs - f1TelemetryState.lastAlertAtMs > 4000
            ) {
              f1TelemetryState.lastAlertAtMs = nowPenMs;
              enqueueF1VoiceAlert(
                `Atenção! Punição de ${penSec} segundos aplicada pela direção de prova. Foco no ritmo para compensar na pista!`,
                3
              );
            } else if (
              cornerWarn <= 15 &&
              cornerWarn > f1TelemetryState.cornerWarnings &&
              f1TelemetryState.position > 0 &&
              f1TelemetryState.alertsEnabled &&
              nowPenMs - f1TelemetryState.lastAlertAtMs > 5000
            ) {
              f1TelemetryState.lastAlertAtMs = nowPenMs;
              enqueueF1VoiceAlert(
                `Cuidado com os limites de pista! Recebemos advertência de corte de curva, mantém o carro dentro das linhas brancas!`,
                2
              );
            }
            if (penSec <= 60) f1TelemetryState.penaltiesSec = penSec;
            if (cornerWarn <= 15) f1TelemetryState.cornerWarnings = cornerWarn;
          }

          if (carPos >= 1 && carPos <= 24 && pitStat <= 3) {
            const nowMs = Date.now();
            const prevLap = f1TelemetryState.currentLap;
            const prevPit = f1TelemetryState.pitStatus;

            // Se a volta atual recuou (ex: reiniciou a corrida ou iniciou nova sessão a partir do menu), reseta travas e posição!
            if (prevLap >= 1 && lapNum < prevLap) {
              resetF1SessionTelemetryState();
            }

            f1TelemetryState.currentLap = lapNum;
            f1TelemetryState.pitStatus = pitStat;

            // Define a posição inicial imediatamente ao entrar na pista e avisa no rádio
            if (f1TelemetryState.position === 0) {
              f1TelemetryState.position = carPos;
              f1TelemetryState.candidatePosition = carPos;
              f1TelemetryState.candidatePositionSinceMs = nowMs;
              console.log(
                `[STARK F1 PISTA] Posicao Inicial: P${carPos} | Volta: ${lapNum}`
              );
              if (f1TelemetryState.alertsEnabled) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                const lapInitTxt =
                  lapNum >= 1 ? ` na volta ${lapNum}` : ' no grid de largada';
                enqueueF1VoiceAlert(
                  `Rádio de pista conectado! Estamos em P${carPos}${lapInitTxt}. Boa corrida, foco na largada!`,
                  3
                );
              }
              return;
            }

            // Aviso de Entrada/Saída do Box (Pit Stop) — Prioridade CRÍTICA (3)
            if (
              f1TelemetryState.alertsEnabled &&
              pitStat !== prevPit &&
              nowMs - f1TelemetryState.lastAlertAtMs > 4000
            ) {
              if (pitStat === 1 && prevPit === 0) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  'Box, box! Atenção ao limite de velocidade na entrada do pit lane!',
                  3
                );
              } else if (pitStat === 0 && (prevPit === 1 || prevPit === 2)) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Saída do box limpa, voltamos à pista em P${carPos}. Aquece bem os pneus nas primeiras curvas!`,
                  3
                );
              }
            }

            // Aviso de ataque na janela de DRS (< 0.9s do carro da frente) — Prioridade NORMAL (1)
            if (
              f1TelemetryState.alertsEnabled &&
              carPos > 1 &&
              lapNum >= 2 &&
              pitStat === 0 &&
              f1TelemetryState.gapToCarAheadSec >= 0.2 &&
              f1TelemetryState.gapToCarAheadSec <= 0.9 &&
              nowMs - f1TelemetryState.lastDrsAlertAtMs > 38000 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 6000
            ) {
              f1TelemetryState.lastDrsAlertAtMs = nowMs;
              f1TelemetryState.lastAlertAtMs = nowMs;
              const gapStr = f1TelemetryState.gapToCarAheadSec
                .toFixed(1)
                .replace('.', ',');
              enqueueF1VoiceAlert(
                `Estamos a ${gapStr} segundos do P${carPos - 1}! Dentro da janela de DRS, prepara o ataque na reta!`,
                1
              );
            }

            // Aviso de abertura de nova volta (se não houve alerta de posição nos últimos 7s) — Prioridade NORMAL (1)
            if (
              f1TelemetryState.alertsEnabled &&
              prevLap >= 1 &&
              lapNum === prevLap + 1 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 7000
            ) {
              f1TelemetryState.lastAlertAtMs = nowMs;
              const gapLapTxt =
                carPos > 1 &&
                f1TelemetryState.gapToCarAheadSec > 0.1 &&
                f1TelemetryState.gapToCarAheadSec < 20
                  ? ` Carro da frente a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')} segundos.`
                  : '';
              enqueueF1VoiceAlert(
                `Abrindo a volta ${lapNum} em P${carPos}.${gapLapTxt} Ritmo consistente!`,
                1
              );
            }

            // Estabilizador rápido (1.0s): Confirma a mudança real de posição na pista sem atrasar o aviso de ultrapassagem
            if (carPos !== f1TelemetryState.candidatePosition) {
              f1TelemetryState.candidatePosition = carPos;
              f1TelemetryState.candidatePositionSinceMs = nowMs;
              return;
            }

            if (
              carPos !== f1TelemetryState.position &&
              nowMs - f1TelemetryState.candidatePositionSinceMs >= 1000
            ) {
              const prevPos = f1TelemetryState.position;
              f1TelemetryState.position = carPos;

              console.log(
                `[STARK F1 PISTA] Posicao Confirmada: P${prevPos} -> P${carPos} | Volta: ${lapNum}`
              );

              if (
                f1TelemetryState.alertsEnabled &&
                nowMs - f1TelemetryState.lastAlertAtMs > 2500
              ) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                if (carPos > prevPos) {
                  enqueueF1VoiceAlert(
                    pickF1PositionLossCallout(prevPos, carPos, lapNum),
                    2
                  );
                } else if (carPos < prevPos) {
                  enqueueF1VoiceAlert(
                    pickF1OvertakeCallout(
                      prevPos,
                      carPos,
                      lapNum,
                      f1TelemetryState.gapToCarAheadSec
                    ),
                  2
                  );
                }
              }
            }
          }
        }
      }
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

export function matchF1RadioLocalQuery(
  userMessage: string,
  sanitizeFn: (text: string) => string
): F1RadioLocalInterceptResult | null {
  const f1Recent = Date.now() - f1TelemetryState.lastPacketAtMs < 30000;
  const isAskingTyres =
    /\b(estado\s+dos\s+pneus|como\s+est[aã]o\s+os\s+pneus|desgaste\s+dos\s+pneus|temperatura\s+dos\s+pneus|vida\s+dos\s+pneus|meus\s+pneus|relat[oó]rio\s+de\s+pneus)\b/i.test(
      userMessage
    );
  const isAskingFuelOrErs =
    /\b(quanto\s+combust[ií]vel|como\s+est[aá]\s+o\s+combust[ií]vel|combust[ií]vel\s+e\s+bateria|como\s+est[aá]\s+a\s+bateria|carga\s+da\s+bateria|bateria\s+ers|quanto\s+temos\s+de\s+(?:combust[ií]vel|bateria|ers)|voltas?\s+de\s+combust[ií]vel)\b/i.test(
      userMessage
    );
  const isAskingCarDamageReport =
    /\b(relat[oó]rio\s+do\s+carro|estado\s+do\s+carro|algum\s+dano|temos\s+dano|dano\s+no\s+carro|dano\s+na\s+asa|como\s+est[aá]\s+o\s+carro|integridade\s+do\s+carro)\b/i.test(
      userMessage
    );
  const isAskingRaceSituation =
    /\b(situa[cç][aã]o\s+da\s+corrida|resumo\s+da\s+corrida|minha\s+posi[cç][aã]o|em\s+que\s+posi[cç][aã]o|que\s+posi[cç][aã]o\s+(?:eu\s+)?(?:estou|t[oô]|vou)|qual\s+(?:[eé]\s+)?(?:a\s+)?minha\s+posi[cç][aã]o|em\s+que\s+lugar\s+(?:eu\s+)?(?:estou|t[oô]|vou)|qual\s+(?:[eé]\s+)?(?:o\s+)?meu\s+lugar|posi[cç][aã]o\s+na\s+corrida)\b/i.test(
      userMessage
    );

  if (isAskingTyres && f1Recent) {
    const { fl, fr, rl, rr } = f1TelemetryState.tyresWear;
    const avgInnerTemp = Math.round(
      (f1TelemetryState.tyresInnerTempC.fl +
        f1TelemetryState.tyresInnerTempC.fr +
        f1TelemetryState.tyresInnerTempC.rl +
        f1TelemetryState.tyresInnerTempC.rr) /
        4
    );
    const ageTxt =
      f1TelemetryState.tyresAgeLaps > 0
        ? ` com ${f1TelemetryState.tyresAgeLaps} ${f1TelemetryState.tyresAgeLaps === 1 ? 'volta' : 'voltas'} de uso`
        : '';
    const wearAdvice =
      f1TelemetryState.maxTyreWear >= 65
        ? ' Desgaste elevado, janela de box aberta!'
        : f1TelemetryState.maxTyreWear >= 40
        ? ' Pneus na metade da vida útil, cuida da tração.'
        : ' Borracha em ótimo estado, pode atacar!';
    const replyTyres = sanitizeFn(
      `Estamos de pneu ${f1TelemetryState.visualTyreLabelPt}${ageTxt}. Desgaste atual: dianteiros em ${fl}% e ${fr}%, traseiros em ${rl}% e ${rr}%, temperatura interna média de ${avgInnerTemp} graus.${wearAdvice}`
    );
    return {
      reply: replyTyres,
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingFuelOrErs && f1Recent) {
    const lapsVal = f1TelemetryState.fuelRemainingLaps;
    const signPrefix = lapsVal >= 0 ? 'mais ' : 'menos ';
    const lapsStr = Math.abs(lapsVal).toFixed(1).replace('.', ',');
    const deployNames = ['Desativado', 'Médio', 'Hotlap', 'Ultrapassagem'];
    const deployLabel =
      deployNames[f1TelemetryState.ersDeployMode] || 'Médio';
    const fuelAdvice =
      lapsVal < 0.4
        ? ' Atenção: faça Lift and Coast para economizar combustível!'
        : ' Margem de combustível saudável para atacar.';
    const replyFuel = sanitizeFn(
      `Temos ${f1TelemetryState.fuelInTankKg.toFixed(1).replace('.', ',')} quilos no tanque, margem para ${signPrefix}${lapsStr} voltas. Bateria ERS em ${f1TelemetryState.ersBatteryPct}% no modo ${deployLabel}.${fuelAdvice}`
    );
    return {
      reply: replyFuel,
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingCarDamageReport && f1Recent) {
    const flW = f1TelemetryState.frontLeftWingDamage;
    const frW = f1TelemetryState.frontRightWingDamage;
    const rW = f1TelemetryState.rearWingDamage;
    const flr = f1TelemetryState.floorDamage;
    const maxDmg = Math.max(flW, frW, rW, flr);
    const dmgReport =
      maxDmg === 0
        ? 'Aerodinâmica 100% intacta, sem nenhum dano nas asas ou no assoalho.'
        : `Atenção aos danos: asa dianteira esquerda ${flW}%, direita ${frW}%, asa traseira ${rW}% e assoalho ${flr}%.`;
    const replyDmg = sanitizeFn(
      `${dmgReport} Pneu mais exigido é o ${f1TelemetryState.mostWornTyreLabelPt} com ${f1TelemetryState.maxTyreWear}% de desgaste, bateria em ${f1TelemetryState.ersBatteryPct}% e motor a ${f1TelemetryState.engineTempC} graus.`
    );
    return {
      reply: replyDmg,
      functionCalls: [],
      searchSources: [],
    };
  }

  if (isAskingRaceSituation) {
    if (f1Recent && f1TelemetryState.position > 0) {
      const pos = f1TelemetryState.position;
      const lap = f1TelemetryState.currentLap;
      const lapTxt = lap >= 1 ? `, na volta ${lap}` : '';
      const spdTxt =
        f1TelemetryState.speedKmh > 0
          ? `, a ${f1TelemetryState.speedKmh} por hora`
          : '';
      const gapTxt =
        pos > 1 &&
        f1TelemetryState.gapToCarAheadSec > 0.1 &&
        f1TelemetryState.gapToCarAheadSec < 30
          ? ` O P${pos - 1} está a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')} segundos à nossa frente.`
          : '';
      const tyreAndFuelTxt = ` Pneus ${f1TelemetryState.visualTyreLabelPt} com máximo de ${f1TelemetryState.maxTyreWear}% de desgaste e bateria ERS em ${f1TelemetryState.ersBatteryPct}%.`;
      const replySit = sanitizeFn(
        `Estás em P${pos}${lapTxt}${spdTxt}.${gapTxt}${tyreAndFuelTxt}`
      );
      return {
        reply: replySit,
        functionCalls: [],
        searchSources: [],
      };
    }

    const replyFallbackSit = sanitizeFn(
      'Conferindo a posição no HUD da pista agora.'
    );
    return {
      reply: replyFallbackSit,
      functionCalls: [
        {
          name: 'analisarTelaWindows',
          args: {
            pergunta:
              'Olhe exclusivamente para o HUD da corrida na tela (ex: POS 1/20, P3, Volta) e responda como um Engenheiro de Corrida de Fórmula 1 direto ao ponto em qual posição da corrida e em qual volta o piloto está neste momento.',
          },
        },
      ],
      searchSources: [],
    };
  }

  return null;
}
