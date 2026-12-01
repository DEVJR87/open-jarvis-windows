import path from 'path';
import { normalizeText } from './windowsAutomation';
import {
  MEMORY_FILE_PATH,
  type PersistedDiskState,
  getRamDiskState,
  getMemoryBackupTracker,
  verifyStateHydrationToken,
  updateRamAndSaveDiskState,
  buildGetJarvisStateResponse,
  sanitizeChefeByMemory,
} from './memoryVaultAndDiskState';

export interface PersistedHudTimer {
  id: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
  completed: boolean;
  targetTimeHHMM?: string;
  targetTimestampMs?: number;
}

const deletedTimerIdsByPath = new Map<string, Set<string>>();
let authoritativeTimerSeq = 0;

function getDeletedTimerTombstoneSet(filePath: string): Set<string> {
  const key = path.resolve(filePath);
  let set = deletedTimerIdsByPath.get(key);
  if (!set) {
    set = new Set<string>();
    deletedTimerIdsByPath.set(key, set);
  }
  return set;
}

export function isClockAlarmTimerItem(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const t = raw as Record<string, unknown>;
  if (
    typeof t.targetTimeHHMM === 'string' &&
    /^\d{2}:\d{2}$/.test(t.targetTimeHHMM.trim())
  ) {
    return true;
  }
  const id = String(t.id || '').trim();
  if (id.startsWith('tm-clock-')) return true;
  const label = String(t.label || '').trim();
  if (/^\d{2}:\d{2}\s*[—-]/.test(label)) return true;
  return false;
}

export function extractAlarmHHMMFromTimerItem(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const t = raw as Record<string, unknown>;
  if (
    typeof t.targetTimeHHMM === 'string' &&
    /^\d{2}:\d{2}$/.test(t.targetTimeHHMM.trim())
  ) {
    return t.targetTimeHHMM.trim();
  }
  const label = String(t.label || '').trim();
  const m = label.match(/^(\d{2}:\d{2})\b/);
  return m ? m[1] : '';
}

export function normalizePortugueseNumberWordsForTimers(text: string): string {
  let out = String(text || '');
  out = out.replace(/\bmeia\s+hora\b/gi, '30 minutos');
  const compoundMap: Array<[RegExp, string]> = [
    [/\bquarenta\s+e\s+cinco\b/gi, '45'],
    [/\btrinta\s+e\s+cinco\b/gi, '35'],
    [/\bvinte\s+e\s+cinco\b/gi, '25'],
    [/\bcinquenta\b/gi, '50'],
    [/\bsessenta\b/gi, '60'],
    [/\bquarenta\b/gi, '40'],
    [/\btrinta\b/gi, '30'],
    [/\bvinte\b/gi, '20'],
    [/\bquinze\b/gi, '15'],
    [/\bdoze\b/gi, '12'],
    [/\bonze\b/gi, '11'],
    [/\bdez\b/gi, '10'],
    [/\bnove\b/gi, '9'],
    [/\boito\b/gi, '8'],
    [/\bsete\b/gi, '7'],
    [/\bseis\b/gi, '6'],
    [/\bcinco\b/gi, '5'],
    [/\bquatro\b/gi, '4'],
    [/\btr[eê]s\b/gi, '3'],
    [/\b(?:dois|duas)\b/gi, '2'],
    [/\b(?:um|uma)(?=\s+(?:segundos?|seg|minutos?|min|horas?)\b)/gi, '1'],
  ];
  for (const [re, digit] of compoundMap) {
    out = out.replace(re, digit);
  }
  return out;
}

export function parseTargetClockTimeFromVoiceCommand(commandText: string): {
  targetH: number;
  targetM: number;
  hhmm: string;
  spokenMinPart: string;
} | null {
  const cmd = String(commandText || '').trim();
  if (!cmd) return null;

  let targetH: number | null = null;
  let targetM: number | null = null;

  const explicitTimeMatch = cmd.match(
    /\b([01]?\d|2[0-3])\s*(?:horas?\s+e\s+|horas?\s+|h\s*|:|\s+e\s+)\s*([0-5]?\d|meia)\b/i
  );
  if (explicitTimeMatch) {
    targetH = parseInt(explicitTimeMatch[1], 10);
    targetM =
      explicitTimeMatch[2].toLowerCase() === 'meia'
        ? 30
        : parseInt(explicitTimeMatch[2], 10);
  } else {
    const compactMatch = cmd.match(
      /(?:^|[\s,;:!?(])(?:[aà]s|das|para\s+as|quando\s+for(?:em)?)\s*(\d{3,4})\b/i
    );
    if (compactMatch) {
      const digits = compactMatch[1];
      if (digits.length === 4) {
        const h4 = parseInt(digits.slice(0, 2), 10);
        const m4 = parseInt(digits.slice(2, 4), 10);
        if (h4 >= 0 && h4 <= 23 && m4 >= 0 && m4 <= 59) {
          targetH = h4;
          targetM = m4;
        }
      } else if (digits.length === 3) {
        const h3Two = parseInt(digits.slice(0, 2), 10);
        const m3One = parseInt(digits.slice(2, 3), 10);
        const h3One = parseInt(digits.slice(0, 1), 10);
        const m3Two = parseInt(digits.slice(1, 3), 10);
        if (h3Two >= 10 && h3Two <= 23 && m3One >= 0 && m3One <= 9) {
          targetH = h3Two;
          targetM = m3One;
        } else if (h3One >= 0 && h3One <= 9 && m3Two >= 0 && m3Two <= 59) {
          targetH = h3One;
          targetM = m3Two;
        }
      }
    } else {
      const hourOnlyMatch = cmd.match(
        /(?:^|[\s,;:!?(])(?:[aà]s|das|para\s+as|quando\s+for(?:em)?)\s+([01]?\d|2[0-3])(?:\s*horas?|\s*h)?\b/i
      );
      if (hourOnlyMatch) {
        targetH = parseInt(hourOnlyMatch[1], 10);
        targetM = 0;
      }
    }
  }

  if (
    targetH === null ||
    targetM === null ||
    targetH < 0 ||
    targetH > 23 ||
    targetM < 0 ||
    targetM > 59
  ) {
    return null;
  }

  const hhmm = `${String(targetH).padStart(2, '0')}:${String(targetM).padStart(2, '0')}`;
  const spokenMinPart =
    targetM === 0
      ? `${targetH} horas em ponto`
      : targetM === 30
      ? `${targetH} e meia`
      : `${targetH} e ${targetM}`;

  return { targetH, targetM, hhmm, spokenMinPart };
}

export function parseCountdownDurationFromVoiceCommand(commandText: string): {
  amount: number;
  unitRaw: string;
  totalSeconds: number;
  unitLabel: string;
} | null {
  const raw = String(commandText || '').trim();
  if (!raw) return null;
  if (/\b(quando\s+for(?:em)?|[aà]s\s+\d{1,2}|das\s+\d{1,2})\b/i.test(raw)) {
    return null;
  }
  const normalized = normalizePortugueseNumberWordsForTimers(raw);
  const relMatch =
    normalized.match(
      /\b(?:daqui\s+a|em|de|por|com|para)\s+(\d{1,3})\s*(segundos?|seg|s|minutos?|min|m|horas?|h)\b/i
    ) ||
    normalized.match(
      /\b(?:timer|temporizador|cron[oô]metro)\s+(?:de\s+|para\s+|com\s+)?(\d{1,3})\s*(segundos?|seg|s|minutos?|min|m|horas?|h)\b/i
    );
  if (!relMatch) return null;

  const amount = Math.max(1, parseInt(relMatch[1], 10));
  const unitRaw = relMatch[2].toLowerCase();
  const multiplier = unitRaw.startsWith('h')
    ? 3600
    : unitRaw.startsWith('s')
    ? 1
    : 60;
  const totalSeconds = amount * multiplier;
  const unitLabel = unitRaw.startsWith('h')
    ? amount === 1
      ? 'hora'
      : 'horas'
    : unitRaw.startsWith('s')
    ? amount === 1
      ? 'segundo'
      : 'segundos'
    : amount === 1
    ? 'minuto'
    : 'minutos';

  return { amount, unitRaw, totalSeconds, unitLabel };
}

/**
 * V6A-DEF-04:
 * Distingue rigorosamente comandos de eliminar/apagar/cancelar/remover/desativar/parar
 * alarmes ou temporizadores dos comandos de criação/agendamento.
 */
export function isDeleteOrCancelAlarmOrTimerCommand(
  commandText: string
): boolean {
  const cmd = String(commandText || '').trim();
  if (!cmd) return false;
  const hasTargetNoun =
    /\b(alarme|alarmes|despertador|despertadores|timer|timers|temporizador|temporizadores|cron[oô]metro|cron[oô]metros|contagem\s+regressiva|aviso\s+agendado|avisos\s+agendados)\b/i.test(
      cmd
    );
  if (!hasTargetNoun) return false;

  const hasExplicitRemoveVerb =
    /\b(elimina(?:r|s)?|apaga(?:r|s)?|cancela(?:r|s)?|remov(?:e|er|a|as)?|desativ(?:a|ar|e|es)?|tira(?:r|s)?|limpa(?:r|s)?|exclui(?:r)?|exclu(?:a|as)|interromp(?:e|er|a)|desliga(?:r|s)?)\b/i.test(
      cmd
    );
  if (hasExplicitRemoveVerb) return true;

  const hasStopVerb =
    /\b(?:parar|para|pare)\s+(?:o|a|os|as|esse|este|aquele|meu|todos\s+os)\s+(?:alarme|alarmes|despertador|despertadores|timer|timers|temporizador|temporizadores|cron[oô]metro|cron[oô]metros)\b/i.test(
      cmd
    );
  return hasStopVerb;
}

export interface AuthoritativeTimerOrAlarmOptionContext {
  targetMemoryFilePath?: string;
  customLocalAppData?: string;
  evolutionaryMemories?: unknown[];
  baseRevision?: unknown;
  hydrationToken?: unknown;
  clientHydrated?: unknown;
  currentTimers?: unknown[];
  simulateDiskWriteFailure?: boolean;
}

function resolveAuthoritativeTimersWithClientReconciliation(
  targetPath: string,
  customLocalAppData: string | undefined,
  options?: AuthoritativeTimerOrAlarmOptionContext
): {
  conflict: boolean;
  conflictReason?: string;
  existingState: PersistedDiskState;
  authoritativeTimers: PersistedHudTimer[];
} {
  const existingState = getRamDiskState(targetPath, customLocalAppData);
  const tracker = getMemoryBackupTracker(targetPath);
  const currentServerRevision = tracker.stateRevision;

  const hasRevisionConstraint =
    (typeof options?.baseRevision === 'number' &&
      Number.isInteger(options.baseRevision)) ||
    (typeof options?.hydrationToken === 'string' &&
      options.hydrationToken.trim().length > 0);

  if (hasRevisionConstraint) {
    if (
      typeof options?.hydrationToken === 'string' &&
      options.hydrationToken.trim().length > 0
    ) {
      const tokenCheck = verifyStateHydrationToken(options.hydrationToken);
      if (!tokenCheck.valid) {
        return {
          conflict: true,
          conflictReason: tokenCheck.reason,
          existingState,
          authoritativeTimers: [],
        };
      }
      if (
        typeof options.baseRevision === 'number' &&
        Number.isInteger(options.baseRevision) &&
        options.baseRevision !== tokenCheck.revision
      ) {
        return {
          conflict: true,
          conflictReason: 'BASE_REVISION_TOKEN_MISMATCH',
          existingState,
          authoritativeTimers: [],
        };
      }
    }

    const clientBaseRev =
      typeof options?.baseRevision === 'number' &&
      Number.isInteger(options.baseRevision)
        ? options.baseRevision
        : currentServerRevision;

    if (clientBaseRev !== currentServerRevision) {
      const baseSnap = tracker.revisionSnapshots.get(clientBaseRev);
      const canFastForward =
        clientBaseRev < currentServerRevision &&
        Boolean(baseSnap?.onlyServerMemoryAdditionsSince);
      if (!canFastForward) {
        return {
          conflict: true,
          conflictReason: 'STATE_REVISION_CONFLICT',
          existingState,
          authoritativeTimers: [],
        };
      }
    }
  }

  const serverTimersRaw = Array.isArray(existingState.timers)
    ? (existingState.timers as PersistedHudTimer[])
    : [];
  const serverTimers: PersistedHudTimer[] = serverTimersRaw
    .filter((t) => t && typeof t === 'object')
    .map((t) => ({ ...t }));

  const tombstones = getDeletedTimerTombstoneSet(targetPath);
  const serverIds = new Set(serverTimers.map((t) => String(t.id || '').trim()));

  // Se o cliente enviou currentTimers na mesma revisão confirmada (ex: criado há <600ms antes do debounce),
  // inclui apenas timers ativos que não tenham sido eliminados no servidor (protegidos por tombstone).
  if (
    Array.isArray(options?.currentTimers) &&
    (options?.clientHydrated === true || !hasRevisionConstraint) &&
    (typeof options?.baseRevision !== 'number' ||
      options.baseRevision === currentServerRevision)
  ) {
    for (const rawClientTm of options.currentTimers) {
      if (!rawClientTm || typeof rawClientTm !== 'object') continue;
      const cTm = rawClientTm as PersistedHudTimer;
      const cId = String(cTm.id || '').trim();
      if (!cId || serverIds.has(cId) || tombstones.has(cId) || cTm.completed) {
        continue;
      }
      serverIds.add(cId);
      serverTimers.push({ ...cTm });
    }
  }

  return {
    conflict: false,
    existingState,
    authoritativeTimers: serverTimers,
  };
}

export function createAuthoritativeTimerOrAlarmOnServer(
  params: {
    kind: 'alarm' | 'timer';
    horarioAlvo?: string;
    tempoSegundos?: number;
    descricao?: string;
  },
  options?: AuthoritativeTimerOrAlarmOptionContext
): {
  ok: boolean;
  status: 'created' | 'conflict' | 'write_error';
  statusCode: number;
  reason: string;
  createdTimer?: PersistedHudTimer;
  spokenReply: string;
  functionCalls: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
  }>;
  stateSync: ReturnType<typeof buildGetJarvisStateResponse>;
} {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const resolved = resolveAuthoritativeTimersWithClientReconciliation(
    targetPath,
    options?.customLocalAppData,
    options
  );

  if (resolved.conflict) {
    const stateSync = buildGetJarvisStateResponse({
      targetMemoryFilePath: targetPath,
      customLocalAppData: options?.customLocalAppData,
    });
    return {
      ok: false,
      status: 'conflict',
      statusCode: 409,
      reason: resolved.conflictReason || 'STATE_REVISION_CONFLICT',
      spokenReply: sanitizeChefeByMemory(
        'Chefe, o estado do HUD foi atualizado noutra janela ou sessão (conflito 409). Sincronizei o estado atual; repete o comando se ainda quiseres agendar.',
        options?.evolutionaryMemories as Array<{ fatoOuRegra?: string }>
      ),
      functionCalls: [],
      stateSync,
    };
  }

  authoritativeTimerSeq += 1;
  const nowMs = Date.now();
  let newTimer: PersistedHudTimer;
  let spokenReply = '';
  let fcArgs: Record<string, unknown> = {};

  if (params.kind === 'alarm') {
    const rawHHMM = String(params.horarioAlvo || '17:00').trim();
    const m = rawHHMM.match(/^(\d{1,2}):(\d{2})$/);
    const targetH = Math.min(23, Math.max(0, parseInt(m?.[1] || '17', 10)));
    const targetM = Math.min(59, Math.max(0, parseInt(m?.[2] || '0', 10)));
    const hhmm = `${String(targetH).padStart(2, '0')}:${String(targetM).padStart(2, '0')}`;
    const nowAlarm = new Date();
    const targetDate = new Date(
      nowAlarm.getFullYear(),
      nowAlarm.getMonth(),
      nowAlarm.getDate(),
      targetH,
      targetM,
      0,
      0
    );
    if (targetDate.getTime() <= nowAlarm.getTime()) {
      targetDate.setDate(targetDate.getDate() + 1);
    }
    const secsUntil =
      typeof params.tempoSegundos === 'number' && params.tempoSegundos >= 5
        ? Math.round(params.tempoSegundos)
        : Math.max(
            5,
            Math.round((targetDate.getTime() - nowAlarm.getTime()) / 1000)
          );
    const descClean =
      String(params.descricao || 'Aviso Agendado').trim() || 'Aviso Agendado';
    const labelPrefix = `${hhmm} — `;
    const fullLabel = descClean.toUpperCase().startsWith(labelPrefix)
      ? descClean.toUpperCase()
      : `${hhmm} — ${descClean.toUpperCase()}`;

    newTimer = {
      id: `tm-clock-${nowMs}-${authoritativeTimerSeq}`,
      label: fullLabel,
      totalSeconds: secsUntil,
      remainingSeconds: secsUntil,
      running: true,
      completed: false,
      targetTimeHHMM: hhmm,
      targetTimestampMs: targetDate.getTime(),
    };

    const spokenMinPart =
      targetM === 0
        ? `${targetH} horas em ponto`
        : targetM === 30
        ? `${targetH} e meia`
        : `${targetH} e ${targetM}`;

    spokenReply = sanitizeChefeByMemory(
      `Combinado, chefe! Alarme agendado: vou avisar-te assim que forem ${spokenMinPart} (${hhmm}).`,
      options?.evolutionaryMemories as Array<{ fatoOuRegra?: string }>
    );
    fcArgs = {
      acao: 'agendar_horario',
      descricao: descClean,
      horarioAlvo: hhmm,
      tempoSegundos: secsUntil,
      alvoId: newTimer.id,
    };
  } else {
    const totalSecs = Math.max(
      1,
      Math.round(Number(params.tempoSegundos) || 120)
    );
    const descClean =
      String(params.descricao || `Timer de ${totalSecs} segundos`).trim() ||
      `Timer de ${totalSecs} segundos`;

    newTimer = {
      id: `tm-${nowMs}-${authoritativeTimerSeq}`,
      label: descClean.toUpperCase(),
      totalSeconds: totalSecs,
      remainingSeconds: totalSecs,
      running: true,
      completed: false,
      targetTimestampMs: nowMs + totalSecs * 1000,
    };

    const mins = Math.floor(totalSecs / 60);
    const hours = Math.floor(totalSecs / 3600);
    const humanDur =
      totalSecs % 3600 === 0 && hours >= 1
        ? `${hours} ${hours === 1 ? 'hora' : 'horas'}`
        : totalSecs % 60 === 0 && mins >= 1
        ? `${mins} ${mins === 1 ? 'minuto' : 'minutos'}`
        : `${totalSecs} ${totalSecs === 1 ? 'segundo' : 'segundos'}`;

    spokenReply = sanitizeChefeByMemory(
      `Combinado, chefe! Ativei um temporizador para daqui a ${humanDur}.`,
      options?.evolutionaryMemories as Array<{ fatoOuRegra?: string }>
    );
    fcArgs = {
      acao: 'criar_timer',
      descricao: descClean,
      tempoSegundos: totalSecs,
      alvoId: newTimer.id,
    };
  }

  const nextTimers = [newTimer, ...resolved.authoritativeTimers];
  const saveRes = options?.simulateDiskWriteFailure
    ? { ok: false, reason: 'SIMULATED_DISK_WRITE_FAILURE' }
    : updateRamAndSaveDiskState(
        {
          ...resolved.existingState,
          updatedAt: new Date().toISOString(),
          timers: nextTimers,
        },
        {
          targetMemoryFilePath: targetPath,
          customLocalAppData: options?.customLocalAppData,
        }
      );

  if (!saveRes.ok) {
    const stateSync = buildGetJarvisStateResponse({
      targetMemoryFilePath: targetPath,
      customLocalAppData: options?.customLocalAppData,
    });
    return {
      ok: false,
      status: 'write_error',
      statusCode: 500,
      reason: saveRes.reason || 'DISK_WRITE_FAILED',
      spokenReply: sanitizeChefeByMemory(
        'Chefe, ocorreu uma falha ao guardar o alarme no disco. O estado anterior foi preservado.',
        options?.evolutionaryMemories as Array<{ fatoOuRegra?: string }>
      ),
      functionCalls: [],
      stateSync,
    };
  }

  const stateSync = buildGetJarvisStateResponse({
    targetMemoryFilePath: targetPath,
    customLocalAppData: options?.customLocalAppData,
  });

  return {
    ok: true,
    status: 'created',
    statusCode: 200,
    reason: 'CREATED_AND_PERSISTED',
    createdTimer: newTimer,
    spokenReply,
    functionCalls: [
      {
        id: `fc-timer-create-${nowMs}-${authoritativeTimerSeq}`,
        name: 'gerenciarTarefasETimers',
        args: fcArgs,
      },
    ],
    stateSync,
  };
}

export interface DeleteAuthoritativeTimerOrAlarmParams {
  kind?: 'alarm' | 'timer' | 'auto';
  horarioAlvo?: string;
  tempoSegundos?: number;
  descricao?: string;
  alvoId?: string;
  rawCommand?: string;
  confirmBulkDelete?: boolean;
}

export interface DeleteAuthoritativeTimerOrAlarmResult {
  ok: boolean;
  status:
    | 'deleted'
    | 'not_found'
    | 'ambiguous'
    | 'requires_bulk_confirmation'
    | 'conflict'
    | 'write_error';
  statusCode: number;
  reason: string;
  removedTimers: PersistedHudTimer[];
  candidates?: PersistedHudTimer[];
  spokenReply: string;
  functionCalls: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
  }>;
  stateSync: ReturnType<typeof buildGetJarvisStateResponse>;
}

/**
 * V6A-DEF-01 / V6A-DEF-02 / V6A-DEF-03 / V6A-DEF-04:
 * Executa a eliminação de alarmes ou cancelamento de temporizadores diretamente sobre o
 * estado autoritativo do servidor (jarvis-memory.json + Cofre Windows), validando revisão/token,
 * ambiguidade entre múltiplos alarmes, inexistência e falhas de escrita antes de confirmar sucesso.
 */
export function deleteAuthoritativeTimerOrAlarmOnServer(
  params: DeleteAuthoritativeTimerOrAlarmParams,
  options?: AuthoritativeTimerOrAlarmOptionContext
): DeleteAuthoritativeTimerOrAlarmResult {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const memList = options?.evolutionaryMemories as
    | Array<{ fatoOuRegra?: string }>
    | undefined;

  const resolved = resolveAuthoritativeTimersWithClientReconciliation(
    targetPath,
    options?.customLocalAppData,
    options
  );

  if (resolved.conflict) {
    const stateSync = buildGetJarvisStateResponse({
      targetMemoryFilePath: targetPath,
      customLocalAppData: options?.customLocalAppData,
    });
    return {
      ok: false,
      status: 'conflict',
      statusCode: 409,
      reason: resolved.conflictReason || 'STATE_REVISION_CONFLICT',
      removedTimers: [],
      spokenReply: sanitizeChefeByMemory(
        'Chefe, o estado dos alarmes foi atualizado noutra sessão ou janela (conflito 409). Por segurança, nenhum alarme foi eliminado antes de sincronizar o HUD.',
        memList
      ),
      functionCalls: [],
      stateSync,
    };
  }

  const allTimers = resolved.authoritativeTimers;
  const rawCmd = String(params.rawCommand || '').trim();
  const parsedTime = parseTargetClockTimeFromVoiceCommand(rawCmd);
  const parsedDur = parseCountdownDurationFromVoiceCommand(rawCmd);

  let effectiveKind: 'alarm' | 'timer' = 'alarm';
  if (params.kind === 'alarm' || params.kind === 'timer') {
    effectiveKind = params.kind;
  } else if (
    /\b(temporizador|temporizadores|timer|timers|cron[oô]metro|cron[oô]metros|contagem\s+regressiva)\b/i.test(
      rawCmd
    ) &&
    !/\b(alarme|alarmes|despertador|despertadores)\b/i.test(rawCmd)
  ) {
    effectiveKind = 'timer';
  } else if (parsedDur && !parsedTime) {
    effectiveKind = 'timer';
  }

  const rawHorarioAlvo = String(params.horarioAlvo || '').trim();
  let targetHHMM = '';
  if (rawHorarioAlvo) {
    const hm = rawHorarioAlvo.match(/(\d{1,2})[:h](\d{2})/);
    if (hm) {
      targetHHMM = `${String(parseInt(hm[1], 10)).padStart(2, '0')}:${hm[2]}`;
    } else if (/^\d{1,2}$/.test(rawHorarioAlvo)) {
      targetHHMM = `${String(parseInt(rawHorarioAlvo, 10)).padStart(2, '0')}:00`;
    }
  } else if (parsedTime) {
    targetHHMM = parsedTime.hhmm;
  }

  const targetDurationSeconds =
    typeof params.tempoSegundos === 'number' && params.tempoSegundos > 0
      ? Math.round(params.tempoSegundos)
      : parsedDur?.totalSeconds || 0;

  const targetId = String(params.alvoId || '').trim();
  const rawDesc = String(params.descricao || '').trim();
  const isGenericDescription =
    !rawDesc ||
    /^(?:alarme|alarmes|despertador|despertadores|timer|timers|temporizador|temporizadores|cron[oô]metro|cron[oô]metros|aviso|aviso\s+agendado|que\s+acabei\s+de\s+criar|[uú]ltimo\s+alarme)$/i.test(
      rawDesc
    );

  const isBulkRequest =
    /\b(?:todos\s+os\s+(?:alarmes|despertadores|timers|temporizadores|cron[oô]metros)|eliminar\s+todos|apagar\s+todos|cancelar\s+todos)\b/i.test(
      rawCmd
    );

  const pool =
    effectiveKind === 'alarm'
      ? allTimers.filter((t) => isClockAlarmTimerItem(t) && !t.completed)
      : allTimers.filter((t) => !isClockAlarmTimerItem(t) && !t.completed);

  const buildCurrentStateSync = () =>
    buildGetJarvisStateResponse({
      targetMemoryFilePath: targetPath,
      customLocalAppData: options?.customLocalAppData,
    });

  if (pool.length === 0) {
    const nounPt =
      effectiveKind === 'alarm'
        ? targetHHMM
          ? `alarme agendado para as ${targetHHMM}`
          : 'alarme ativo'
        : targetDurationSeconds > 0
        ? `temporizador de ${Math.round(targetDurationSeconds / 60) || targetDurationSeconds} ${targetDurationSeconds >= 60 ? 'minutos' : 'segundos'}`
        : 'temporizador regressivo ativo';
    return {
      ok: false,
      status: 'not_found',
      statusCode: 200,
      reason:
        effectiveKind === 'alarm' ? 'ALARM_NOT_FOUND' : 'TIMER_NOT_FOUND',
      removedTimers: [],
      spokenReply: sanitizeChefeByMemory(
        `Chefe, não existe nenhum ${nounPt} no HUD neste momento para ${effectiveKind === 'alarm' ? 'eliminar' : 'cancelar'}.`,
        memList
      ),
      functionCalls: [],
      stateSync: buildCurrentStateSync(),
    };
  }

  if (isBulkRequest) {
    if (pool.length > 1 && !params.confirmBulkDelete) {
      const listStr =
        effectiveKind === 'alarm'
          ? pool
              .map((a) => extractAlarmHHMMFromTimerItem(a) || a.label)
              .join(', ')
          : pool.map((t) => t.label).join(', ');
      return {
        ok: false,
        status: 'requires_bulk_confirmation',
        statusCode: 200,
        reason: 'BULK_DELETE_CONFIRMATION_REQUIRED',
        removedTimers: [],
        candidates: pool,
        spokenReply: sanitizeChefeByMemory(
          `Chefe, existem ${pool.length} ${effectiveKind === 'alarm' ? 'alarmes ativos' : 'temporizadores ativos'} (${listStr}). Por segurança, confirma explicitamente qual horário queres eliminar ou confirma a eliminação em massa.`,
          memList
        ),
        functionCalls: [],
        stateSync: buildCurrentStateSync(),
      };
    }
  }

  let matched: PersistedHudTimer[] = [];

  if (isBulkRequest && (pool.length === 1 || params.confirmBulkDelete)) {
    matched = [...pool];
  } else if (targetId) {
    matched = pool.filter((t) => String(t.id) === targetId);
  } else if (effectiveKind === 'alarm' && targetHHMM) {
    matched = pool.filter(
      (t) =>
        extractAlarmHHMMFromTimerItem(t) === targetHHMM ||
        String(t.label || '').startsWith(targetHHMM)
    );
  } else if (effectiveKind === 'timer' && targetDurationSeconds > 0) {
    matched = pool.filter(
      (t) => Number(t.totalSeconds) === targetDurationSeconds
    );
    if (matched.length === 0 && parsedDur) {
      const durPattern = new RegExp(
        `\\b${parsedDur.amount}\\s*${parsedDur.unitLabel.slice(0, 3)}`,
        'i'
      );
      matched = pool.filter((t) => durPattern.test(String(t.label || '')));
    }
  } else if (!isGenericDescription) {
    const normDesc = normalizeText(rawDesc);
    matched = pool.filter((t) =>
      normalizeText(String(t.label || '')).includes(normDesc)
    );
  } else {
    // Sem horário/duração nem descrição específica:
    if (pool.length === 1) {
      matched = [pool[0]];
    } else {
      // Múltiplos candidatos ativos e pedido sem especificar qual -> pedir esclarecimento, não apagar nenhum!
      const listStr =
        effectiveKind === 'alarm'
          ? pool
              .map((a) => extractAlarmHHMMFromTimerItem(a) || a.label)
              .join(' e ')
          : pool.map((t) => t.label).join(' e ');
      return {
        ok: false,
        status: 'ambiguous',
        statusCode: 200,
        reason:
          effectiveKind === 'alarm'
            ? 'MULTIPLE_ALARMS_AMBIGUOUS'
            : 'MULTIPLE_TIMERS_AMBIGUOUS',
        removedTimers: [],
        candidates: pool,
        spokenReply: sanitizeChefeByMemory(
          effectiveKind === 'alarm'
            ? `Chefe, tens ${pool.length} alarmes ativos no HUD (${listStr}). Qual deles pretendes eliminar? Indica o horário, por favor.`
            : `Chefe, tens ${pool.length} temporizadores ativos no HUD (${listStr}). Qual deles pretendes cancelar?`,
          memList
        ),
        functionCalls: [],
        stateSync: buildCurrentStateSync(),
      };
    }
  }

  if (matched.length === 0) {
    if (effectiveKind === 'alarm') {
      const activeList = pool
        .map((a) => extractAlarmHHMMFromTimerItem(a) || a.label)
        .join(' e ');
      return {
        ok: false,
        status: 'not_found',
        statusCode: 200,
        reason: 'ALARM_TARGET_NOT_FOUND',
        removedTimers: [],
        spokenReply: sanitizeChefeByMemory(
          targetHHMM
            ? `Chefe, não encontrei nenhum alarme agendado para as ${targetHHMM}. No HUD tens alarme ativo para as ${activeList}.`
            : `Chefe, não encontrei esse alarme no HUD. Os alarmes ativos são: ${activeList}.`,
          memList
        ),
        functionCalls: [],
        stateSync: buildCurrentStateSync(),
      };
    }
    const activeTimersList = pool.map((t) => t.label).join(' e ');
    return {
      ok: false,
      status: 'not_found',
      statusCode: 200,
      reason: 'TIMER_TARGET_NOT_FOUND',
      removedTimers: [],
      spokenReply: sanitizeChefeByMemory(
        `Chefe, não encontrei esse temporizador no HUD. No momento tens ativo: ${activeTimersList}.`,
        memList
      ),
      functionCalls: [],
      stateSync: buildCurrentStateSync(),
    };
  }

  if (matched.length > 1 && !isBulkRequest) {
    // Caso existam múltiplos itens no mesmo filtro mas sem confirmação em massa, pede esclarecimento
    const listStr = matched
      .map((a) => extractAlarmHHMMFromTimerItem(a) || a.label)
      .join(' e ');
    return {
      ok: false,
      status: 'ambiguous',
      statusCode: 200,
      reason: 'MULTIPLE_MATCHING_CANDIDATES',
      removedTimers: [],
      candidates: matched,
      spokenReply: sanitizeChefeByMemory(
        `Chefe, encontrei ${matched.length} itens correspondentes (${listStr}). Qual deles pretendes remover?`,
        memList
      ),
      functionCalls: [],
      stateSync: buildCurrentStateSync(),
    };
  }

  const idsToRemove = new Set(matched.map((m) => String(m.id)));
  const remainingTimers = allTimers.filter(
    (t) => !idsToRemove.has(String(t.id))
  );

  const saveRes = options?.simulateDiskWriteFailure
    ? { ok: false, reason: 'SIMULATED_DISK_WRITE_FAILURE' }
    : updateRamAndSaveDiskState(
        {
          ...resolved.existingState,
          updatedAt: new Date().toISOString(),
          timers: remainingTimers,
        },
        {
          targetMemoryFilePath: targetPath,
          customLocalAppData: options?.customLocalAppData,
          allowIntentionalFullClear: remainingTimers.length === 0,
        }
      );

  if (!saveRes.ok) {
    return {
      ok: false,
      status: 'write_error',
      statusCode: 500,
      reason: saveRes.reason || 'DISK_WRITE_FAILED',
      removedTimers: [],
      spokenReply: sanitizeChefeByMemory(
        `Chefe, ocorreu uma falha ao gravar a eliminação no disco (${saveRes.reason || 'erro de escrita'}). O ${effectiveKind === 'alarm' ? 'alarme' : 'temporizador'} não foi removido.`,
        memList
      ),
      functionCalls: [],
      stateSync: buildCurrentStateSync(),
    };
  }

  const tombstones = getDeletedTimerTombstoneSet(targetPath);
  for (const rem of matched) {
    if (rem?.id) {
      tombstones.add(String(rem.id));
    }
  }

  const firstRemoved = matched[0];
  const removedHHMM = extractAlarmHHMMFromTimerItem(firstRemoved);
  const spokenReply = sanitizeChefeByMemory(
    effectiveKind === 'alarm'
      ? matched.length > 1
        ? `Pronto, chefe! Eliminei os ${matched.length} alarmes do HUD.`
        : `Pronto, chefe! Eliminei o alarme das ${removedHHMM || firstRemoved.label} do HUD.`
      : matched.length > 1
      ? `Pronto, chefe! Cancelei os ${matched.length} temporizadores do HUD.`
      : `Pronto, chefe! Cancelei e removi o temporizador (${firstRemoved.label}) do HUD.`,
    memList
  );

  authoritativeTimerSeq += 1;
  const stateSync = buildCurrentStateSync();

  return {
    ok: true,
    status: 'deleted',
    statusCode: 200,
    reason:
      effectiveKind === 'alarm'
        ? 'ALARM_DELETED_AND_PERSISTED'
        : 'TIMER_CANCELED_AND_PERSISTED',
    removedTimers: matched,
    spokenReply,
    functionCalls: matched.map((rem, idx) => ({
      id: `fc-timer-del-${Date.now()}-${authoritativeTimerSeq}-${idx}`,
      name: 'gerenciarTarefasETimers',
      args: {
        acao: effectiveKind === 'alarm' ? 'eliminar_alarme' : 'cancelar_timer',
        descricao: rem.label,
        ...(extractAlarmHHMMFromTimerItem(rem)
          ? { horarioAlvo: extractAlarmHHMMFromTimerItem(rem) }
          : {}),
        tempoSegundos: rem.totalSeconds,
        alvoId: rem.id,
      },
    })),
    stateSync,
  };
}

export function executeAuthoritativeTimerOrAlarmVoiceAction(
  commandText: string,
  options?: AuthoritativeTimerOrAlarmOptionContext
):
  | ({ handled: true; actionType: 'delete' } & DeleteAuthoritativeTimerOrAlarmResult)
  | ({
      handled: true;
      actionType: 'create';
    } & ReturnType<typeof createAuthoritativeTimerOrAlarmOnServer>)
  | { handled: false } {
  const cleaned = String(commandText || '').trim();
  if (!cleaned) return { handled: false };

  // 1. Prioridade absoluta: deteção de eliminação/cancelamento (V6A-DEF-04)
  if (isDeleteOrCancelAlarmOrTimerCommand(cleaned)) {
    const delRes = deleteAuthoritativeTimerOrAlarmOnServer(
      {
        kind: 'auto',
        rawCommand: cleaned,
      },
      options
    );
    return {
      handled: true,
      actionType: 'delete',
      ...delRes,
    };
  }

  // 2. Intercetor de criação de temporizador ou alarme por horário
  const hasAlarmOrTimerKeyword =
    /\b(avisa|avisar|avise|avisa-me|me\s+avisa|lembra|lembrar|lembre|lembra-me|despertador|alarme|timer|temporizador|cron[oô]metro|quando\s+for(?:em)?|p[aã]o\s+de\s+flor|daqui\s+a)\b/i.test(
      cleaned
    );
  if (!hasAlarmOrTimerKeyword) {
    return { handled: false };
  }

  const parsedDur = parseCountdownDurationFromVoiceCommand(cleaned);
  if (parsedDur) {
    const createTimerRes = createAuthoritativeTimerOrAlarmOnServer(
      {
        kind: 'timer',
        tempoSegundos: parsedDur.totalSeconds,
        descricao: `Timer de ${parsedDur.amount} ${parsedDur.unitLabel}`,
      },
      options
    );
    return {
      handled: true,
      actionType: 'create',
      ...createTimerRes,
    };
  }

  const parsedTime = parseTargetClockTimeFromVoiceCommand(cleaned);
  if (parsedTime) {
    const createAlarmRes = createAuthoritativeTimerOrAlarmOnServer(
      {
        kind: 'alarm',
        horarioAlvo: parsedTime.hhmm,
        descricao: 'Aviso Agendado',
      },
      options
    );
    return {
      handled: true,
      actionType: 'create',
      ...createAlarmRes,
    };
  }

  return { handled: false };
}
