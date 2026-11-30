// ============================================================================
// V6-B3 — FASE 3B: RECONCILIAÇÃO DE ESTADO, PREFERÊNCIAS E HTTP 409
// Módulo folha (leaf module) 100% puro e autónomo (zero imports, zero I/O,
// zero acesso a estado global ou disco).
// ============================================================================

export interface PersistedVoiceProfilePreferences {
  enabled: boolean;
  voiceId: string;
  voiceName: string;
  modelId: string;
  stability: number;
  similarityBoost: number;
  style: number;
  useSpeakerBoost: boolean;
}

export interface PersistedUserPreferences {
  speechLang: 'pt-PT' | 'pt-BR';
  wakeWordOnly: boolean;
  pushToTalkMode: boolean;
  pttKeyCode: string;
  pttKeyLabel: string;
  selectedMicDeviceId: string;
  hudTheme: 'cyan' | 'gold' | 'crimson' | 'emerald';
  hudVisible: boolean;
  ecoMode: boolean;
  ttsEnabled: boolean;
  f1HudPinned: boolean;
  deletedPcItemIds: string[];
  voiceProfile: PersistedVoiceProfilePreferences;
}

export function isLegacyFactoryChefeRule(ruleText: string): boolean {
  const norm = String(ruleText || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return (
    norm.includes('tratando o operador como "chefe"') ||
    norm.includes("tratando o operador como 'chefe'") ||
    norm.includes('(cs2 / cyberpunk 2077)')
  );
}

export const ALLOWED_HUD_THEMES = new Set(['cyan', 'gold', 'crimson', 'emerald']);

export const FORBIDDEN_PREFERENCE_SECRET_KEYS_RE =
  /^(apiKey|api_key|geminiApiKey|elevenLabsApiKey|GEMINI_API_KEY|ELEVENLABS_API_KEY|token|authToken|sessionToken|secret|password|credential|privateKey)$/i;

export const FORBIDDEN_SECRET_VALUE_PATTERN_RE =
  /(?:AIza[0-9A-Za-z_-]{16,}|sk_[0-9A-Za-z]{16,}|xi-[0-9A-Za-z]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|GEMINI_API_KEY\s*=|ELEVENLABS_API_KEY\s*=)/i;

export function hasForbiddenSecretInPreferencesPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (Array.isArray(raw)) {
    return raw.some((item) =>
      typeof item === 'string'
        ? FORBIDDEN_SECRET_VALUE_PATTERN_RE.test(item)
        : hasForbiddenSecretInPreferencesPayload(item)
    );
  }
  const obj = raw as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_PREFERENCE_SECRET_KEYS_RE.test(k)) {
      return true;
    }
    if (typeof v === 'string' && FORBIDDEN_SECRET_VALUE_PATTERN_RE.test(v)) {
      return true;
    }
    if (v && typeof v === 'object' && hasForbiddenSecretInPreferencesPayload(v)) {
      return true;
    }
  }
  return false;
}

export function sanitizeSafePrefString(
  rawVal: unknown,
  fallback: string,
  maxLen: number,
  allowSpaces = true
): string {
  if (typeof rawVal !== 'string') return fallback;
  const cleaned = (
    allowSpaces
      ? rawVal.replace(/[\x00-\x1f\x7f]/g, ' ')
      : rawVal.replace(/[\x00-\x1f\x7f]/g, '')
  )
    .trim()
    .slice(0, maxLen);
  if (FORBIDDEN_SECRET_VALUE_PATTERN_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function clampUnitNumber(rawVal: unknown, fallback: number): number {
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

export function getDefaultPersistedUserPreferences(): PersistedUserPreferences {
  return {
    speechLang: 'pt-PT',
    wakeWordOnly: true,
    pushToTalkMode: true,
    pttKeyCode: 'Space',
    pttKeyLabel: 'ESPAÇO',
    selectedMicDeviceId: '',
    hudTheme: 'cyan',
    hudVisible: false,
    ecoMode: true,
    ttsEnabled: true,
    f1HudPinned: false,
    deletedPcItemIds: [],
    voiceProfile: {
      enabled: true,
      voiceId: 'edge_antonio_neural',
      voiceName: 'António (Português de Portugal - Masculino Natural)',
      modelId: 'eleven_multilingual_v2',
      stability: 0.6,
      similarityBoost: 0.88,
      style: 0.22,
      useSpeakerBoost: true,
    },
  };
}

/**
 * V5-B3-C (C-DEF-02 / C-DEF-03 / C-RISK-01):
 * Sanitiza rigorosamente as preferências não secretas do utilizador.
 * Exclui expressamente apiKey, GEMINI_API_KEY, ELEVENLABS_API_KEY, tokens e propriedades desconhecidas.
 */
export function sanitizePersistedPreferences(
  rawPrefs: unknown,
  fallbackPrefs?: PersistedUserPreferences
): PersistedUserPreferences | undefined {
  if (
    rawPrefs === undefined ||
    rawPrefs === null ||
    typeof rawPrefs !== 'object' ||
    Array.isArray(rawPrefs)
  ) {
    return fallbackPrefs;
  }
  const base = fallbackPrefs || getDefaultPersistedUserPreferences();
  const obj = rawPrefs as Record<string, unknown>;

  const speechLang: 'pt-PT' | 'pt-BR' =
    obj.speechLang === 'pt-BR'
      ? 'pt-BR'
      : obj.speechLang === 'pt-PT'
      ? 'pt-PT'
      : base.speechLang;

  const wakeWordOnly =
    typeof obj.wakeWordOnly === 'boolean' ? obj.wakeWordOnly : base.wakeWordOnly;
  const pushToTalkMode =
    typeof obj.pushToTalkMode === 'boolean'
      ? obj.pushToTalkMode
      : base.pushToTalkMode;

  const pttKeyCode =
    sanitizeSafePrefString(obj.pttKeyCode, base.pttKeyCode, 64, false) ||
    base.pttKeyCode;
  const pttKeyLabel =
    sanitizeSafePrefString(obj.pttKeyLabel, base.pttKeyLabel, 64, true) ||
    base.pttKeyLabel;
  const selectedMicDeviceId =
    typeof obj.selectedMicDeviceId === 'string'
      ? sanitizeSafePrefString(obj.selectedMicDeviceId, '', 160, false)
      : base.selectedMicDeviceId;

  const rawTheme = String(obj.hudTheme || '').trim();
  const hudTheme = ALLOWED_HUD_THEMES.has(rawTheme)
    ? (rawTheme as PersistedUserPreferences['hudTheme'])
    : base.hudTheme;

  const hudVisible =
    typeof obj.hudVisible === 'boolean' ? obj.hudVisible : base.hudVisible;
  const ecoMode = typeof obj.ecoMode === 'boolean' ? obj.ecoMode : base.ecoMode;
  const ttsEnabled =
    typeof obj.ttsEnabled === 'boolean' ? obj.ttsEnabled : base.ttsEnabled;
  const f1HudPinned =
    typeof obj.f1HudPinned === 'boolean' ? obj.f1HudPinned : base.f1HudPinned;

  const deletedPcItemIds: string[] = [];
  if (Array.isArray(obj.deletedPcItemIds)) {
    const seen = new Set<string>();
    for (const rawId of obj.deletedPcItemIds) {
      if (typeof rawId !== 'string') continue;
      const cleanId = sanitizeSafePrefString(rawId, '', 120, false);
      if (cleanId && !cleanId.startsWith('custom-') && !seen.has(cleanId)) {
        seen.add(cleanId);
        deletedPcItemIds.push(cleanId);
      }
      if (deletedPcItemIds.length >= 300) break;
    }
  } else {
    deletedPcItemIds.push(...base.deletedPcItemIds);
  }

  const rawVp =
    obj.voiceProfile &&
    typeof obj.voiceProfile === 'object' &&
    !Array.isArray(obj.voiceProfile)
      ? (obj.voiceProfile as Record<string, unknown>)
      : {};
  const baseVp = base.voiceProfile;

  const voiceProfile: PersistedVoiceProfilePreferences = {
    enabled:
      typeof rawVp.enabled === 'boolean' ? rawVp.enabled : baseVp.enabled,
    voiceId:
      sanitizeSafePrefString(rawVp.voiceId, baseVp.voiceId, 80, false) ||
      baseVp.voiceId,
    voiceName:
      sanitizeSafePrefString(rawVp.voiceName, baseVp.voiceName, 120, true) ||
      baseVp.voiceName,
    modelId:
      sanitizeSafePrefString(rawVp.modelId, baseVp.modelId, 80, false) ||
      baseVp.modelId,
    stability: clampUnitNumber(rawVp.stability, baseVp.stability),
    similarityBoost: clampUnitNumber(
      rawVp.similarityBoost,
      baseVp.similarityBoost
    ),
    style: clampUnitNumber(rawVp.style, baseVp.style),
    useSpeakerBoost:
      typeof rawVp.useSpeakerBoost === 'boolean'
        ? rawVp.useSpeakerBoost
        : baseVp.useSpeakerBoost,
  };

  return {
    speechLang,
    wakeWordOnly,
    pushToTalkMode,
    pttKeyCode,
    pttKeyLabel,
    selectedMicDeviceId,
    hudTheme,
    hudVisible,
    ecoMode,
    ttsEnabled,
    f1HudPinned,
    deletedPcItemIds,
    voiceProfile,
  };
}

/**
 * V5-B3-C (C-RISK-02):
 * Reverte de forma segura para o microfone padrão ('') se o selectedMicDeviceId guardado
 * já não existir entre os dispositivos de áudio enumerados com deviceId concreto.
 */
export function resolveSafeMicrophoneDeviceId(
  selectedMicDeviceId: unknown,
  availableDevices: unknown
): { effectiveDeviceId: string; fellBackToDefault: boolean } {
  const currentId =
    typeof selectedMicDeviceId === 'string' ? selectedMicDeviceId.trim() : '';
  if (!currentId) {
    return { effectiveDeviceId: '', fellBackToDefault: false };
  }
  if (!Array.isArray(availableDevices) || availableDevices.length === 0) {
    return { effectiveDeviceId: currentId, fellBackToDefault: false };
  }
  const concreteDeviceIds = availableDevices
    .filter((d) => d && typeof d === 'object')
    .map((d) => String((d as { deviceId?: unknown }).deviceId || '').trim())
    .filter((id) => id.length > 0);
  if (concreteDeviceIds.length === 0) {
    return { effectiveDeviceId: currentId, fellBackToDefault: false };
  }
  if (concreteDeviceIds.includes(currentId)) {
    return { effectiveDeviceId: currentId, fellBackToDefault: false };
  }
  return { effectiveDeviceId: '', fellBackToDefault: true };
}

export interface ClientBaselineSnapshotFor409 {
  stateRevision: number;
  hydrationToken: string;
  memoriesJson: string;
  tasksJson: string;
  timersJson: string;
  customItemsJson: string;
  preferencesJson?: string;
}

export interface ClientReconcile409Result<TMem, TTask, TTimer, TItem> {
  hasPendingLocalChanges: boolean;
  syncPausedByConflict: boolean;
  dirtyCollections: {
    memories: boolean;
    tasks: boolean;
    timers: boolean;
    customItems: boolean;
    preferences?: boolean;
  };
  nextMemories: TMem[];
  nextTasks: TTask[];
  nextTimers: TTimer[];
  nextCustomItems: TItem[];
  nextPreferences?: PersistedUserPreferences | null;
  adoptedServerRevision: number | null;
  adoptedHydrationToken: string | null;
  pendingConflictRecord: {
    baseRevision: number;
    serverRevision: number;
    dirtyCollections: {
      memories: boolean;
      tasks: boolean;
      timers: boolean;
      customItems: boolean;
      preferences?: boolean;
    };
    baseSnapshot?: {
      memories: TMem[];
      tasks: TTask[];
      timers: TTimer[];
      customItems: TItem[];
      preferences?: PersistedUserPreferences | null;
    };
    pendingLocal: {
      memories: TMem[];
      tasks: TTask[];
      timers: TTimer[];
      customItems: TItem[];
      preferences?: PersistedUserPreferences | null;
    };
  } | null;
}

/**
 * Secção 3: Reconciliação segura no cliente ao receber HTTP 409 Conflict.
 * - Nunca sobrescreve silenciosamente coleções ou preferências locais com alterações ainda não guardadas.
 * - Atualiza apenas as coleções/preferências locais que não tinham alterações pendentes face à revisão base.
 * - Pausa o reenvio automático (syncPausedByConflict = true) quando existem alterações locais pendentes,
 *   preservando o trabalho pendente (incluindo baseSnapshot para reconciliação 3-way após F5) até resolução segura.
 */
export function reconcileClientStateOnHttp409<TMem, TTask, TTimer, TItem>(params: {
  baseline: ClientBaselineSnapshotFor409 | null;
  localCurrent: {
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    customItems: TItem[];
    preferences?: PersistedUserPreferences | null;
  };
  serverCurrent: {
    stateRevision: number;
    hydrationToken: string;
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    customItems: TItem[];
    preferences?: PersistedUserPreferences | null;
  };
}): ClientReconcile409Result<TMem, TTask, TTimer, TItem> {
  const { baseline, localCurrent, serverCurrent } = params;
  const localMemJson = JSON.stringify(localCurrent.memories);
  const localTasksJson = JSON.stringify(localCurrent.tasks);
  const localTimersJson = JSON.stringify(localCurrent.timers);
  const localCustomJson = JSON.stringify(localCurrent.customItems);
  const localPrefsSanitized =
    localCurrent.preferences !== undefined && localCurrent.preferences !== null
      ? sanitizePersistedPreferences(localCurrent.preferences) ?? null
      : null;
  const serverPrefsSanitized =
    serverCurrent.preferences !== undefined && serverCurrent.preferences !== null
      ? sanitizePersistedPreferences(serverCurrent.preferences) ?? null
      : null;
  const localPrefsJson = JSON.stringify(localPrefsSanitized);
  const serverPrefsJson = JSON.stringify(serverPrefsSanitized);

  const serverMemJson = JSON.stringify(serverCurrent.memories);
  const serverTasksJson = JSON.stringify(serverCurrent.tasks);
  const serverTimersJson = JSON.stringify(serverCurrent.timers);
  const serverCustomJson = JSON.stringify(serverCurrent.customItems);

  const dirtyMemories = baseline
    ? localMemJson !== baseline.memoriesJson && localMemJson !== serverMemJson
    : localCurrent.memories.length > 0 && localMemJson !== serverMemJson;
  const dirtyTasks = baseline
    ? localTasksJson !== baseline.tasksJson && localTasksJson !== serverTasksJson
    : localCurrent.tasks.length > 0 && localTasksJson !== serverTasksJson;
  const dirtyTimers = baseline
    ? localTimersJson !== baseline.timersJson &&
      localTimersJson !== serverTimersJson
    : localCurrent.timers.length > 0 && localTimersJson !== serverTimersJson;
  const dirtyCustomItems = baseline
    ? localCustomJson !== baseline.customItemsJson &&
      localCustomJson !== serverCustomJson
    : localCurrent.customItems.length > 0 &&
      localCustomJson !== serverCustomJson;
  const dirtyPreferences =
    baseline?.preferencesJson !== undefined
      ? localPrefsJson !== baseline.preferencesJson &&
        localPrefsJson !== serverPrefsJson
      : false;

  const hasPendingLocalChanges =
    dirtyMemories ||
    dirtyTasks ||
    dirtyTimers ||
    dirtyCustomItems ||
    dirtyPreferences;

  const nextMemories = dirtyMemories
    ? localCurrent.memories
    : serverCurrent.memories;
  const nextTasks = dirtyTasks ? localCurrent.tasks : serverCurrent.tasks;
  const nextTimers = dirtyTimers ? localCurrent.timers : serverCurrent.timers;
  const nextCustomItems = dirtyCustomItems
    ? localCurrent.customItems
    : serverCurrent.customItems;
  const nextPreferences = dirtyPreferences
    ? localPrefsSanitized
    : serverPrefsSanitized ?? localPrefsSanitized;

  let parsedBaseSnapshot:
    | {
        memories: TMem[];
        tasks: TTask[];
        timers: TTimer[];
        customItems: TItem[];
        preferences?: PersistedUserPreferences | null;
      }
    | undefined;
  if (baseline) {
    try {
      parsedBaseSnapshot = {
        memories: JSON.parse(baseline.memoriesJson || '[]'),
        tasks: JSON.parse(baseline.tasksJson || '[]'),
        timers: JSON.parse(baseline.timersJson || '[]'),
        customItems: JSON.parse(baseline.customItemsJson || '[]'),
        ...(baseline.preferencesJson !== undefined
          ? {
              preferences: JSON.parse(baseline.preferencesJson || 'null'),
            }
          : {}),
      };
    } catch {
      parsedBaseSnapshot = undefined;
    }
  }

  return {
    hasPendingLocalChanges,
    syncPausedByConflict: hasPendingLocalChanges,
    dirtyCollections: {
      memories: dirtyMemories,
      tasks: dirtyTasks,
      timers: dirtyTimers,
      customItems: dirtyCustomItems,
      preferences: dirtyPreferences,
    },
    nextMemories,
    nextTasks,
    nextTimers,
    nextCustomItems,
    nextPreferences,
    adoptedServerRevision: hasPendingLocalChanges
      ? null
      : serverCurrent.stateRevision,
    adoptedHydrationToken: hasPendingLocalChanges
      ? null
      : serverCurrent.hydrationToken,
    pendingConflictRecord: hasPendingLocalChanges
      ? {
          baseRevision: baseline?.stateRevision ?? -1,
          serverRevision: serverCurrent.stateRevision,
          dirtyCollections: {
            memories: dirtyMemories,
            tasks: dirtyTasks,
            timers: dirtyTimers,
            customItems: dirtyCustomItems,
            preferences: dirtyPreferences,
          },
          baseSnapshot: parsedBaseSnapshot,
          pendingLocal: {
            memories: localCurrent.memories,
            tasks: localCurrent.tasks,
            timers: localCurrent.timers,
            customItems: localCurrent.customItems,
            preferences: localPrefsSanitized,
          },
        }
      : null,
  };
}

/**
 * Grupo B (B3-DEF-02) + Grupo C (B3-DEF-07):
 * Hidratação autoritativa a partir do servidor quando stateRevision >= 1.
 * - O servidor é a única fonte autoritativa para memórias, tarefas, temporizadores e atalhos custom-*
 *   sempre que stateRevision >= 1, impedindo que itens apagados ressuscitem a partir do localStorage.
 * - Temporizadores ou alarmes cujo targetTimestampMs expirou enquanto o Jarvis esteve fechado
 *   são concluídos silenciosamente (expiredDuringDowntime), sem disparo sonoro tardio nem repetição em cada F5.
 * - Temporizadores em execução sem targetTimestampMs recebem targetTimestampMs determinístico.
 */
export function reconcileUserPreferences3Way(params: {
  basePrefs: PersistedUserPreferences | null | undefined;
  localPrefs: PersistedUserPreferences | null | undefined;
  serverPrefs: PersistedUserPreferences | null | undefined;
  isDirtyFlag: boolean;
  sameRevisionAsBase: boolean;
}): {
  reconciled: PersistedUserPreferences | null;
  changedVsServer: boolean;
  hasAmbiguousConflict: boolean;
} {
  const sPrefs =
    params.serverPrefs !== undefined && params.serverPrefs !== null
      ? sanitizePersistedPreferences(params.serverPrefs) ?? null
      : null;
  const lPrefs =
    params.localPrefs !== undefined && params.localPrefs !== null
      ? sanitizePersistedPreferences(params.localPrefs) ?? null
      : null;
  const bPrefs =
    params.basePrefs !== undefined && params.basePrefs !== null
      ? sanitizePersistedPreferences(params.basePrefs) ?? null
      : params.sameRevisionAsBase
      ? sPrefs
      : null;

  if (!params.isDirtyFlag || !lPrefs) {
    return {
      reconciled: sPrefs ?? lPrefs,
      changedVsServer: false,
      hasAmbiguousConflict: false,
    };
  }
  if (!sPrefs) {
    return {
      reconciled: lPrefs,
      changedVsServer: true,
      hasAmbiguousConflict: false,
    };
  }
  if (!bPrefs) {
    const same = JSON.stringify(lPrefs) === JSON.stringify(sPrefs);
    return {
      reconciled: lPrefs,
      changedVsServer: !same,
      hasAmbiguousConflict: !same,
    };
  }

  let hasAmbiguousConflict = false;
  const pickField = <K extends keyof Omit<PersistedUserPreferences, 'voiceProfile'>>(
    key: K
  ): PersistedUserPreferences[K] => {
    const bVal = JSON.stringify(bPrefs[key]);
    const lVal = JSON.stringify(lPrefs[key]);
    const sVal = JSON.stringify(sPrefs[key]);
    const localChanged = bVal !== lVal;
    const serverChanged = bVal !== sVal;
    if (!localChanged) return sPrefs[key];
    if (!serverChanged || lVal === sVal) return lPrefs[key];
    hasAmbiguousConflict = true;
    return lPrefs[key];
  };

  const pickVoiceField = <K extends keyof PersistedVoiceProfilePreferences>(
    key: K
  ): PersistedVoiceProfilePreferences[K] => {
    const bVal = JSON.stringify(bPrefs.voiceProfile[key]);
    const lVal = JSON.stringify(lPrefs.voiceProfile[key]);
    const sVal = JSON.stringify(sPrefs.voiceProfile[key]);
    const localChanged = bVal !== lVal;
    const serverChanged = bVal !== sVal;
    if (!localChanged) return sPrefs.voiceProfile[key];
    if (!serverChanged || lVal === sVal) return lPrefs.voiceProfile[key];
    hasAmbiguousConflict = true;
    return lPrefs.voiceProfile[key];
  };

  const reconciled: PersistedUserPreferences = {
    speechLang: pickField('speechLang'),
    wakeWordOnly: pickField('wakeWordOnly'),
    pushToTalkMode: pickField('pushToTalkMode'),
    pttKeyCode: pickField('pttKeyCode'),
    pttKeyLabel: pickField('pttKeyLabel'),
    selectedMicDeviceId: pickField('selectedMicDeviceId'),
    hudTheme: pickField('hudTheme'),
    hudVisible: pickField('hudVisible'),
    ecoMode: pickField('ecoMode'),
    ttsEnabled: pickField('ttsEnabled'),
    f1HudPinned: pickField('f1HudPinned'),
    deletedPcItemIds: pickField('deletedPcItemIds'),
    voiceProfile: {
      enabled: pickVoiceField('enabled'),
      voiceId: pickVoiceField('voiceId'),
      voiceName: pickVoiceField('voiceName'),
      modelId: pickVoiceField('modelId'),
      stability: pickVoiceField('stability'),
      similarityBoost: pickVoiceField('similarityBoost'),
      style: pickVoiceField('style'),
      useSpeakerBoost: pickVoiceField('useSpeakerBoost'),
    },
  };

  const changedVsServer =
    JSON.stringify(reconciled) !== JSON.stringify(sPrefs);
  return {
    reconciled,
    changedVsServer,
    hasAmbiguousConflict,
  };
}

export function hydrateAuthoritativeClientCollections<
  TMem extends { id?: string; categoria?: string; fatoOuRegra?: string; learnedAt?: string },
  TTask extends { id?: string; title?: string; completed?: boolean },
  TTimer extends {
    id?: string;
    label?: string;
    totalSeconds?: number;
    remainingSeconds?: number;
    running?: boolean;
    completed?: boolean;
    targetTimestampMs?: number;
  },
  TItem extends { id?: string; name?: string; targetPath?: string }
>(params: {
  serverState: {
    stateRevision: number;
    memories: TMem[] | null;
    tasks: TTask[] | null;
    timers: TTimer[] | null;
    items: TItem[] | null;
    preferences?: PersistedUserPreferences | null;
  };
  localStorageFallback: {
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    items: TItem[];
    preferences?: PersistedUserPreferences | null;
    hasPreExistingLocalStoragePrefs?: boolean;
  };
  defaultCatalogItems: TItem[];
  nowMs?: number;
}): {
  authoritativeFromServer: boolean;
  memories: TMem[];
  tasks: TTask[];
  timers: TTimer[];
  customItems: TItem[];
  catalogItems: TItem[];
  preferences: PersistedUserPreferences;
  preferencesAuthoritativeFromServer: boolean;
  needsOneTimePreferencesMigration: boolean;
  expiredDuringDowntime: TTimer[];
  needsPostHydrationTimerCleanupSync: boolean;
} {
  const nowMs = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const isServerAuthoritative =
    typeof params.serverState.stateRevision === 'number' &&
    params.serverState.stateRevision >= 1;

  const hasServerPreferences =
    params.serverState.preferences !== undefined &&
    params.serverState.preferences !== null &&
    typeof params.serverState.preferences === 'object';

  const resolvedPreferences = hasServerPreferences
    ? sanitizePersistedPreferences(params.serverState.preferences)!
    : sanitizePersistedPreferences(
        params.localStorageFallback.preferences,
        getDefaultPersistedUserPreferences()
      )!;

  const needsOneTimePreferencesMigration =
    !hasServerPreferences &&
    Boolean(params.localStorageFallback.hasPreExistingLocalStoragePrefs);

  const deletedPcSet = new Set<string>(resolvedPreferences.deletedPcItemIds);

  const filterCleanMemories = (list: TMem[] | null | undefined): TMem[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: TMem[] = [];
    for (const m of list) {
      if (!m || typeof m !== 'object') continue;
      const rule = String(m.fatoOuRegra || '').trim();
      if (!rule || isLegacyFactoryChefeRule(rule)) continue;
      const key = rule.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(m);
      }
    }
    return out;
  };

  const memories = isServerAuthoritative
    ? filterCleanMemories(params.serverState.memories)
    : filterCleanMemories(
        Array.isArray(params.serverState.memories) &&
          params.serverState.memories.length > 0
          ? params.serverState.memories
          : params.localStorageFallback.memories
      );

  const tasks = isServerAuthoritative
    ? Array.isArray(params.serverState.tasks)
      ? [...params.serverState.tasks]
      : []
    : Array.isArray(params.serverState.tasks) &&
      params.serverState.tasks.length > 0
    ? [...params.serverState.tasks]
    : Array.isArray(params.localStorageFallback.tasks)
    ? [...params.localStorageFallback.tasks]
    : [];

  const rawTimersSource = isServerAuthoritative
    ? Array.isArray(params.serverState.timers)
      ? params.serverState.timers
      : []
    : Array.isArray(params.serverState.timers) &&
      params.serverState.timers.length > 0
    ? params.serverState.timers
    : Array.isArray(params.localStorageFallback.timers)
    ? params.localStorageFallback.timers
    : [];

  const expiredDuringDowntime: TTimer[] = [];
  const activeTimers: TTimer[] = [];
  let needsPostHydrationTimerCleanupSync = false;

  for (const tm of rawTimersSource) {
    if (!tm || typeof tm !== 'object') continue;
    if (tm.completed) {
      needsPostHydrationTimerCleanupSync = true;
      continue;
    }
    if (tm.running) {
      if (
        typeof tm.targetTimestampMs === 'number' &&
        Number.isFinite(tm.targetTimestampMs) &&
        tm.targetTimestampMs > 0
      ) {
        const diffSec = Math.ceil((tm.targetTimestampMs - nowMs) / 1000);
        if (diffSec <= 0) {
          // B3-DEF-07: Expirou enquanto o Jarvis esteve encerrado -> não agenda remainingSeconds=1
          // para evitar disparo sonoro surpresa 1s após arranque e repetição eterna a cada F5!
          expiredDuringDowntime.push({
            ...tm,
            remainingSeconds: 0,
            running: false,
            completed: true,
          });
          needsPostHydrationTimerCleanupSync = true;
          continue;
        }
        activeTimers.push({
          ...tm,
          remainingSeconds: diffSec,
        });
      } else {
        const safeRem = Math.max(1, Math.floor(Number(tm.remainingSeconds) || 1));
        activeTimers.push({
          ...tm,
          remainingSeconds: safeRem,
          targetTimestampMs: nowMs + safeRem * 1000,
        });
      }
    } else {
      activeTimers.push({ ...tm });
    }
  }

  // B3-DEF-02: Atalhos custom-* são extraídos exclusivamente do servidor quando stateRevision >= 1
  const extractCustomItems = (list: TItem[] | null | undefined): TItem[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: TItem[] = [];
    for (const it of list) {
      if (!it || typeof it !== 'object') continue;
      const id = String(it.id || '');
      if (!id.startsWith('custom-') || seen.has(id)) continue;
      seen.add(id);
      out.push(it);
    }
    return out;
  };

  const customItems = isServerAuthoritative
    ? extractCustomItems(params.serverState.items)
    : extractCustomItems(
        Array.isArray(params.serverState.items) &&
          params.serverState.items.length > 0
          ? params.serverState.items
          : params.localStorageFallback.items
      );

  // Combina atalhos custom-* autoritativos com os itens base/scanner (nunca ressuscitando custom-* do localStorage nem itens em deletedPcItemIds)
  const nonCustomSource =
    Array.isArray(params.serverState.items) &&
    params.serverState.items.some(
      (it) => it && !String(it.id || '').startsWith('custom-')
    )
      ? params.serverState.items.filter(
          (it) =>
            it &&
            !String(it.id || '').startsWith('custom-') &&
            !deletedPcSet.has(String(it.id || ''))
        )
      : Array.isArray(params.localStorageFallback.items) &&
        params.localStorageFallback.items.some(
          (it) => it && !String(it.id || '').startsWith('custom-')
        )
      ? params.localStorageFallback.items.filter(
          (it) =>
            it &&
            !String(it.id || '').startsWith('custom-') &&
            !deletedPcSet.has(String(it.id || ''))
        )
      : params.defaultCatalogItems.filter(
          (it) =>
            it &&
            !String(it.id || '').startsWith('custom-') &&
            !deletedPcSet.has(String(it.id || ''))
        );

  const seenIds = new Set<string>();
  const catalogItems: TItem[] = [];
  for (const it of [...customItems, ...nonCustomSource]) {
    if (!it || typeof it !== 'object') continue;
    const id = String(it.id || '');
    if (!id || seenIds.has(id)) continue;
    if (!id.startsWith('custom-') && deletedPcSet.has(id)) continue;
    seenIds.add(id);
    catalogItems.push(it);
  }
  for (const defIt of params.defaultCatalogItems) {
    const id = String(defIt?.id || '');
    if (
      id &&
      !id.startsWith('custom-') &&
      !deletedPcSet.has(id) &&
      !seenIds.has(id)
    ) {
      seenIds.add(id);
      catalogItems.push(defIt);
    }
  }

  return {
    authoritativeFromServer: isServerAuthoritative,
    memories,
    tasks,
    timers: activeTimers,
    customItems,
    catalogItems,
    preferences: resolvedPreferences,
    preferencesAuthoritativeFromServer: hasServerPreferences,
    needsOneTimePreferencesMigration,
    expiredDuringDowntime,
    needsPostHydrationTimerCleanupSync,
  };
}

export interface PendingSessionJournalRecord<TMem, TTask, TTimer, TItem> {
  baseRevision: number;
  serverRevision?: number;
  dirtyCollections?: {
    memories?: boolean;
    tasks?: boolean;
    timers?: boolean;
    customItems?: boolean;
    preferences?: boolean;
  };
  baseSnapshot?: {
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    customItems: TItem[];
    preferences?: PersistedUserPreferences | null;
  };
  pendingLocal: {
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    customItems: TItem[];
    preferences?: PersistedUserPreferences | null;
  };
}

export interface ReconcilePendingSessionResult<TMem, TTask, TTimer, TItem> {
  memories: TMem[];
  tasks: TTask[];
  timers: TTimer[];
  customItems: TItem[];
  preferences?: PersistedUserPreferences | null;
  hasPendingChangesToSync: boolean;
  hasAmbiguousConflict: boolean;
  requiresReplaceMemories: boolean;
  confirmEmptyCollections: {
    memories: boolean;
    tasks: boolean;
    timers: boolean;
    customItems: boolean;
  };
  shouldClearSessionStorageImmediately: boolean;
}

/**
 * Grupo B (B3-DEF-01) + Grupo C (B3-DEF-06) + V5-B3-C:
 * Reconciliação 3-way (baseSnapshot vs pendingLocal vs hydratedServer) ao arrancar / F5.
 * - Preserva criações locais, edições locais, eliminações locais e preferências pendentes.
 * - Se o mesmo item ou a mesma preferência tiver sido modificado de forma incompatível localmente e no servidor,
 *   marca hasAmbiguousConflict = true para bloquear sobrescrita automática e manter o registo pendente em sessionStorage.
 */
export function reconcilePendingSessionJournalOnHydration<
  TMem extends { id?: string; categoria?: string; fatoOuRegra?: string; learnedAt?: string },
  TTask extends { id?: string; title?: string; completed?: boolean },
  TTimer extends {
    id?: string;
    label?: string;
    totalSeconds?: number;
    remainingSeconds?: number;
    running?: boolean;
    completed?: boolean;
    targetTimestampMs?: number;
  },
  TItem extends { id?: string; name?: string; targetPath?: string }
>(params: {
  hydratedServer: {
    stateRevision: number;
    memories: TMem[];
    tasks: TTask[];
    timers: TTimer[];
    customItems: TItem[];
    preferences?: PersistedUserPreferences | null;
  };
  pendingRecord: PendingSessionJournalRecord<TMem, TTask, TTimer, TItem> | null | undefined;
}): ReconcilePendingSessionResult<TMem, TTask, TTimer, TItem> {
  const { hydratedServer, pendingRecord } = params;
  if (!pendingRecord || !pendingRecord.pendingLocal) {
    return {
      memories: hydratedServer.memories,
      tasks: hydratedServer.tasks,
      timers: hydratedServer.timers,
      customItems: hydratedServer.customItems,
      preferences: hydratedServer.preferences ?? null,
      hasPendingChangesToSync: false,
      hasAmbiguousConflict: false,
      requiresReplaceMemories: false,
      confirmEmptyCollections: {
        memories: false,
        tasks: false,
        timers: false,
        customItems: false,
      },
      shouldClearSessionStorageImmediately: true,
    };
  }

  let hasAmbiguousConflict = false;
  let requiresReplaceMemories = false;
  const confirmEmptyCollections = {
    memories: false,
    tasks: false,
    timers: false,
    customItems: false,
  };

  const reconcileCollection3Way = <T>(
    baseList: T[] | undefined,
    localList: T[],
    serverList: T[],
    isCollectionDirtyFlag: boolean,
    getKey: (item: T) => string,
    getComparableJson: (item: T) => string
  ): {
    reconciled: T[];
    hadLocalDeletion: boolean;
    changedVsServer: boolean;
  } => {
    if (!isCollectionDirtyFlag) {
      return {
        reconciled: serverList,
        hadLocalDeletion: false,
        changedVsServer: false,
      };
    }

    const effectiveBaseList =
      baseList !== undefined
        ? baseList
        : pendingRecord.baseRevision === hydratedServer.stateRevision
        ? serverList
        : undefined;

    if (!effectiveBaseList) {
      const localJson = JSON.stringify(localList.map(getComparableJson));
      const serverJson = JSON.stringify(serverList.map(getComparableJson));
      if (localJson !== serverJson) {
        hasAmbiguousConflict = true;
      }
      return {
        reconciled: localList,
        hadLocalDeletion: localList.length < serverList.length,
        changedVsServer: localJson !== serverJson,
      };
    }

    const baseMap = new Map<string, T>();
    for (const it of effectiveBaseList) {
      const k = getKey(it);
      if (k) baseMap.set(k, it);
    }
    const localMap = new Map<string, T>();
    for (const it of localList) {
      const k = getKey(it);
      if (k) localMap.set(k, it);
    }
    const serverMap = new Map<string, T>();
    for (const it of serverList) {
      const k = getKey(it);
      if (k) serverMap.set(k, it);
    }

    const orderedKeys: string[] = [];
    const seenKeys = new Set<string>();
    for (const it of [...localList, ...serverList, ...effectiveBaseList]) {
      const k = getKey(it);
      if (k && !seenKeys.has(k)) {
        seenKeys.add(k);
        orderedKeys.push(k);
      }
    }

    const reconciled: T[] = [];
    let hadLocalDeletion = false;

    for (const k of orderedKeys) {
      const bItem = baseMap.get(k);
      const lItem = localMap.get(k);
      const sItem = serverMap.get(k);

      const bJson = bItem !== undefined ? getComparableJson(bItem) : null;
      const lJson = lItem !== undefined ? getComparableJson(lItem) : null;
      const sJson = sItem !== undefined ? getComparableJson(sItem) : null;

      const localChanged = bJson !== lJson;
      const serverChanged = bJson !== sJson;

      if (!localChanged) {
        if (sItem !== undefined) {
          reconciled.push(sItem);
        }
      } else if (!serverChanged) {
        if (lItem !== undefined) {
          reconciled.push(lItem);
        } else if (bItem !== undefined) {
          hadLocalDeletion = true;
        }
      } else {
        if (lJson === sJson) {
          if (lItem !== undefined) {
            reconciled.push(lItem);
          } else if (bItem !== undefined) {
            hadLocalDeletion = true;
          }
        } else {
          hasAmbiguousConflict = true;
          if (lItem !== undefined) {
            reconciled.push(lItem);
          } else if (sItem !== undefined) {
            reconciled.push(sItem);
          }
        }
      }
    }

    const reconciledJson = JSON.stringify(reconciled.map(getComparableJson));
    const serverListJson = JSON.stringify(serverList.map(getComparableJson));
    return {
      reconciled,
      hadLocalDeletion,
      changedVsServer: reconciledJson !== serverListJson,
    };
  };

  const baseSnap = pendingRecord.baseSnapshot;
  const dirtyFlags = pendingRecord.dirtyCollections || {
    memories:
      !baseSnap ||
      JSON.stringify(pendingRecord.pendingLocal.memories) !==
        JSON.stringify(baseSnap.memories),
    tasks:
      !baseSnap ||
      JSON.stringify(pendingRecord.pendingLocal.tasks) !==
        JSON.stringify(baseSnap.tasks),
    timers:
      !baseSnap ||
      JSON.stringify(pendingRecord.pendingLocal.timers) !==
        JSON.stringify(baseSnap.timers),
    customItems:
      !baseSnap ||
      JSON.stringify(pendingRecord.pendingLocal.customItems) !==
        JSON.stringify(baseSnap.customItems),
    preferences:
      pendingRecord.pendingLocal.preferences !== undefined &&
      (!baseSnap ||
        JSON.stringify(pendingRecord.pendingLocal.preferences) !==
          JSON.stringify(baseSnap.preferences)),
  };

  const memRes = reconcileCollection3Way<TMem>(
    baseSnap?.memories,
    pendingRecord.pendingLocal.memories || [],
    hydratedServer.memories,
    Boolean(dirtyFlags.memories),
    (m) =>
      String(m?.fatoOuRegra || m?.id || '')
        .trim()
        .toLowerCase(),
    (m) =>
      JSON.stringify({
        categoria: String(m?.categoria || 'preferencia').trim(),
        fatoOuRegra: String(m?.fatoOuRegra || '')
          .trim()
          .toLowerCase(),
      })
  );

  const taskRes = reconcileCollection3Way<TTask>(
    baseSnap?.tasks,
    pendingRecord.pendingLocal.tasks || [],
    hydratedServer.tasks,
    Boolean(dirtyFlags.tasks),
    (t) => String(t?.id || t?.title || '').trim(),
    (t) =>
      JSON.stringify({
        id: t?.id,
        title: t?.title,
        completed: Boolean(t?.completed),
      })
  );

  const timerRes = reconcileCollection3Way<TTimer>(
    baseSnap?.timers,
    pendingRecord.pendingLocal.timers || [],
    hydratedServer.timers,
    Boolean(dirtyFlags.timers),
    (tm) => String(tm?.id || tm?.label || '').trim(),
    (tm) =>
      JSON.stringify({
        id: tm?.id,
        label: tm?.label,
        totalSeconds: tm?.totalSeconds,
        running: Boolean(tm?.running),
        completed: Boolean(tm?.completed),
        targetTimestampMs: tm?.targetTimestampMs,
      })
  );

  const customRes = reconcileCollection3Way<TItem>(
    baseSnap?.customItems,
    pendingRecord.pendingLocal.customItems || [],
    hydratedServer.customItems,
    Boolean(dirtyFlags.customItems),
    (it) => String(it?.id || '').trim(),
    (it) =>
      JSON.stringify({
        id: it?.id,
        name: it?.name,
        targetPath: it?.targetPath,
      })
  );

  const prefRes = reconcileUserPreferences3Way({
    basePrefs: baseSnap?.preferences,
    localPrefs: pendingRecord.pendingLocal.preferences,
    serverPrefs: hydratedServer.preferences,
    isDirtyFlag: Boolean(dirtyFlags.preferences),
    sameRevisionAsBase:
      pendingRecord.baseRevision === hydratedServer.stateRevision,
  });
  if (prefRes.hasAmbiguousConflict) {
    hasAmbiguousConflict = true;
  }

  if (memRes.hadLocalDeletion) {
    requiresReplaceMemories = true;
    if (memRes.reconciled.length === 0) {
      confirmEmptyCollections.memories = true;
    }
  }
  if (taskRes.hadLocalDeletion && taskRes.reconciled.length === 0) {
    confirmEmptyCollections.tasks = true;
  }
  if (timerRes.hadLocalDeletion && timerRes.reconciled.length === 0) {
    confirmEmptyCollections.timers = true;
  }
  if (customRes.hadLocalDeletion && customRes.reconciled.length === 0) {
    confirmEmptyCollections.customItems = true;
  }

  const hasPendingChangesToSync =
    memRes.changedVsServer ||
    taskRes.changedVsServer ||
    timerRes.changedVsServer ||
    customRes.changedVsServer ||
    prefRes.changedVsServer;

  return {
    memories: memRes.reconciled,
    tasks: taskRes.reconciled,
    timers: timerRes.reconciled,
    customItems: customRes.reconciled,
    preferences: prefRes.reconciled,
    hasPendingChangesToSync,
    hasAmbiguousConflict,
    requiresReplaceMemories,
    confirmEmptyCollections,
    shouldClearSessionStorageImmediately:
      !hasPendingChangesToSync && !hasAmbiguousConflict,
  };
}
