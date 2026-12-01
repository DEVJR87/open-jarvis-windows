import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  type ScannedPcItem,
  normalizeText,
  isSafePersistedCustomItemPath,
} from './windowsAutomation';
import {
  getEffectiveUserTreatmentMemory,
  isUserTreatmentMemoryRule,
} from '../voice/wakeWordFilter';
import {
  type PersistedUserPreferences,
  isLegacyFactoryChefeRule,
  ALLOWED_HUD_THEMES,
  hasForbiddenSecretInPreferencesPayload,
  sanitizePersistedPreferences,
} from './stateReconciliation';
import { registerHardwareSpokenReplySanitizer } from './hardwareTelemetryEngine';
import {
  registerVoiceCatalogSpokenReplySanitizer,
  registerAuthorizedCustomCatalogProvider,
} from './voiceCatalogAndContextEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT_DIR = path.resolve(__dirname, '..', '..');
export const MEMORY_FILE_PATH = path.join(PROJECT_ROOT_DIR, 'jarvis-memory.json');

// ============================================================================
// CACHE EM RAM PARA O ESTADO E MEMÓRIA EVOLUTIVA (ZERO LEITURAS DE DISCO EM PISTA!)
// ============================================================================
export interface PersistedDiskState {
  updatedAt?: string;
  stateRevision?: number;
  structuralHash?: string;
  lineageHashes?: string[];
  memories?: Array<{ id?: string; categoria?: string; fatoOuRegra?: string; learnedAt?: string }>;
  tasks?: unknown[];
  items?: unknown[];
  timers?: unknown[];
  preferences?: PersistedUserPreferences;
}

let ramDiskStateCache: PersistedDiskState | null = null;

function isLegacyFactoryTask(task: unknown): boolean {
  if (!task || typeof task !== 'object') return false;
  const t = task as { id?: string; title?: string };
  const id = String(t.id || '').trim();
  const title = String(t.title || '').toLowerCase();
  return (
    id === 'task-1' ||
    id === 'task-2' ||
    title.includes('testar iniciar-jarvis.bat') ||
    title.includes('ensinar uma preferência nova') ||
    title.includes('ensinar uma preferencia nova')
  );
}

function isLegacyFactoryCatalogItem(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const it = item as { id?: string; name?: string };
  const id = String(it.id || '').trim();
  return (
    id === 'game-cs2' ||
    id === 'game-cyberpunk' ||
    id === 'app-obs' ||
    id === 'app-discord' ||
    id === 'app-vscode'
  );
}

const ALLOWED_MEMORY_CATEGORIES = new Set([
  'preferencia',
  'regra_sistema',
  'perfil_usuario',
  'habito',
]);

function sanitizePersistedMemories(
  rawList: unknown
): Array<{ id: string; categoria: string; fatoOuRegra: string; learnedAt: string }> {
  if (!Array.isArray(rawList)) return [];
  const out: Array<{
    id: string;
    categoria: string;
    fatoOuRegra: string;
    learnedAt: string;
  }> = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fato = String(obj.fatoOuRegra || '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 400);
    if (!fato || isLegacyFactoryChefeRule(fato)) continue;
    const rawCat = String(obj.categoria || 'preferencia').trim();
    const categoria = ALLOWED_MEMORY_CATEGORIES.has(rawCat)
      ? rawCat
      : 'preferencia';
    out.push({
      id: String(obj.id || `mem-${Date.now()}-${out.length}`).slice(0, 64),
      categoria,
      fatoOuRegra: fato,
      learnedAt: String(obj.learnedAt || '').slice(0, 24),
    });
    if (out.length >= 150) break;
  }
  return out;
}

function sanitizePersistedTasks(rawList: unknown): unknown[] {
  if (!Array.isArray(rawList)) return [];
  const out: unknown[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || isLegacyFactoryTask(item)) continue;
    const t = item as Record<string, unknown>;
    const title = String(t.title || '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 200);
    if (!title) continue;
    out.push({
      id: String(t.id || `task-${Date.now()}-${out.length}`).slice(0, 64),
      title,
      done: Boolean(t.done),
      ...(typeof t.createdAt === 'string'
        ? { createdAt: t.createdAt.slice(0, 32) }
        : {}),
    });
    if (out.length >= 100) break;
  }
  return out;
}

function sanitizePersistedCatalogItems(rawList: unknown): unknown[] {
  if (!Array.isArray(rawList)) return [];
  const out: unknown[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || isLegacyFactoryCatalogItem(item))
      continue;
    const it = item as Record<string, unknown>;
    const name = String(it.name || '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 120);
    const targetPath = String(it.targetPath || '')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
      .slice(0, 400);
    if (!name || !targetPath) continue;
    // V2.1 + V2.4: Bloqueia UNC, traversal, ADS, interpretadores/LOLBins e scripts perigosos via estado persistente
    if (!isSafePersistedCustomItemPath(targetPath)) {
      continue;
    }
    const rawCat = String(it.category || 'app').toLowerCase();
    const category =
      rawCat === 'game' || rawCat === 'folder' ? rawCat : 'app';
    out.push({
      ...it,
      id: String(it.id || `item-${Date.now()}-${out.length}`).slice(0, 80),
      name,
      category,
      targetPath,
    });
    if (out.length >= 150) break;
  }
  return out;
}

function sanitizePersistedTimers(rawList: unknown): unknown[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((t) => t && typeof t === 'object')
    .slice(0, 50);
}

const MEMORY_BACKUP_FILE_NAME_RE =
  /^jarvis-memory\.backup-(\d+)-([a-f0-9]{12})\.json$/;
const MEMORY_BACKUP_MAX_RETAINED = 15;
const MEMORY_LINEAGE_MAX_HASHES = 16;
const EMPTY_STATE_STRUCTURAL_HASH = 'EMPTY_INITIAL_STATE';

let activeServerHydrationInstanceId = crypto.randomBytes(12).toString('hex');
let activeServerHydrationHmacSecret = crypto.randomBytes(32);

export interface RevisionSnapshotInfo {
  structuralHash: string;
  onlyServerMemoryAdditionsSince: boolean;
  snapshotMemoryRuleKeys?: string[];
}

export interface MemoryPathBackupTracker {
  initialDone: boolean;
  vaultInitialized: boolean;
  lastSha256: string | null;
  lastStructuralHash: string | null;
  stateRevision: number;
  lineageHashes: string[];
  vaultWriteLockedByConflict: boolean;
  conflictReason: string | null;
  lastVaultSha256: string | null;
  lastVaultStructuralHash: string | null;
  cachedState: PersistedDiskState | null;
  revisionSnapshots: Map<number, RevisionSnapshotInfo>;
}

const memoryBackupTrackerByPath = new Map<string, MemoryPathBackupTracker>();

export function getMemoryBackupTracker(filePath: string): MemoryPathBackupTracker {
  const key = path.resolve(filePath);
  let tracker = memoryBackupTrackerByPath.get(key);
  if (!tracker) {
    tracker = {
      initialDone: false,
      vaultInitialized: false,
      lastSha256: null,
      lastStructuralHash: null,
      stateRevision: 0,
      lineageHashes: [],
      vaultWriteLockedByConflict: false,
      conflictReason: null,
      lastVaultSha256: null,
      lastVaultStructuralHash: null,
      cachedState: null,
      revisionSnapshots: new Map<number, RevisionSnapshotInfo>(),
    };
    memoryBackupTrackerByPath.set(key, tracker);
  }
  return tracker;
}

export function issueStateHydrationToken(
  revision: number,
  structuralHash: string,
  instanceId = activeServerHydrationInstanceId,
  secret: Buffer = activeServerHydrationHmacSecret
): string {
  const rev = Math.max(0, Math.floor(Number(revision) || 0));
  const sHash = String(structuralHash || EMPTY_STATE_STRUCTURAL_HASH).trim();
  const payload = `${instanceId}:${rev}:${sHash}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `v5b3b2.${instanceId}.${rev}.${sHash}.${sig}`;
}

export function verifyStateHydrationToken(
  token: unknown,
  expectedInstanceId = activeServerHydrationInstanceId,
  secret: Buffer = activeServerHydrationHmacSecret
): {
  valid: boolean;
  reason: string;
  revision?: number;
  structuralHash?: string;
  instanceId?: string;
} {
  if (typeof token !== 'string' || !token.trim()) {
    return { valid: false, reason: 'MISSING_HYDRATION_TOKEN' };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 5 || parts[0] !== 'v5b3b2') {
    return { valid: false, reason: 'MALFORMED_HYDRATION_TOKEN' };
  }
  const [, instId, revStr, sHash, providedSig] = parts;
  if (!instId || !/^\d+$/.test(revStr) || !sHash || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'INVALID_HYDRATION_TOKEN_FIELDS' };
  }
  if (instId !== expectedInstanceId) {
    return { valid: false, reason: 'STALE_SERVER_INSTANCE', instanceId: instId };
  }
  const rev = Number(revStr);
  const payload = `${instId}:${rev}:${sHash}`;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  try {
    const a = Buffer.from(providedSig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'INVALID_HYDRATION_TOKEN_SIGNATURE' };
    }
  } catch {
    return { valid: false, reason: 'INVALID_HYDRATION_TOKEN_SIGNATURE' };
  }
  return {
    valid: true,
    reason: 'OK',
    revision: rev,
    structuralHash: sHash,
    instanceId: instId,
  };
}

export interface RawMemoryBufferInspection {
  valid: boolean;
  reason:
    | 'OK'
    | 'EMPTY_FILE'
    | 'CORRUPT_JSON'
    | 'NOT_JSON_OBJECT'
    | 'INCOMPATIBLE_STRUCTURE'
    | 'EMPTY_OR_INCOMPLETE_STATE';
  parsed?: Record<string, unknown>;
  sha256?: string;
  hash12?: string;
  structuralHash?: string;
}

export interface MemoryBackupDirectoryResolution {
  ok: boolean;
  backupsDir?: string;
  reason: string;
}

export interface MemoryVaultDirectoryResolution {
  ok: boolean;
  vaultDir?: string;
  vaultFilePath?: string;
  reason: string;
}

export interface MemoryBackupOperationResult {
  ok: boolean;
  skipped?: boolean;
  deduplicated?: boolean;
  backupPath?: string;
  sha256?: string;
  structuralHash?: string;
  reason: string;
}

export interface MemoryVaultInitializationResult {
  ok: boolean;
  action:
    | 'RESTORED_FROM_VAULT'
    | 'RESTORED_FROM_VAULT_AFTER_LOCAL_CORRUPT'
    | 'VAULT_CREATED_FROM_LOCAL'
    | 'VAULT_FAST_FORWARDED_FROM_LOCAL'
    | 'IN_SYNC'
    | 'CONFLICT_ISOLATED'
    | 'CONFLICT_LOCAL_OLDER_THAN_VAULT'
    | 'VAULT_CORRUPT_ISOLATED'
    | 'LOCAL_CORRUPT_NO_VALID_VAULT'
    | 'COLD_START_EMPTY'
    | 'VAULT_DIR_UNAVAILABLE_LOCAL_ONLY';
  restored: boolean;
  conflictIsolated: boolean;
  stateRevision: number;
  structuralHash: string;
  corruptBackupPath?: string;
  vaultCorruptBackupPath?: string;
  reason: string;
}

const TOP_LEVEL_METADATA_KEYS_IGNORED_IN_FINGERPRINT = new Set([
  'updatedAt',
  'stateRevision',
  'structuralHash',
  'lineageHashes',
]);

function canonicalizeForStructuralFingerprint(
  value: unknown,
  isTopLevel = false,
  isTimersArray = false
): unknown {
  if (Array.isArray(value)) {
    if (isTimersArray) {
      return value.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return canonicalizeForStructuralFingerprint(item, false, false);
        }
        const tm = item as Record<string, unknown>;
        const isActiveRunningTimer =
          Boolean(tm.running) === true && Boolean(tm.completed) === false;
        const sortedKeys = Object.keys(tm).sort();
        const out: Record<string, unknown> = {};
        for (const k of sortedKeys) {
          if (k === 'remainingSeconds' && isActiveRunningTimer) {
            out[k] = '<ACTIVE_RUNNING_TIMER_TICK>';
          } else {
            out[k] = canonicalizeForStructuralFingerprint(tm[k], false, false);
          }
        }
        return out;
      });
    }
    return value.map((item) =>
      canonicalizeForStructuralFingerprint(item, false, false)
    );
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sortedKeys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const k of sortedKeys) {
      if (isTopLevel && TOP_LEVEL_METADATA_KEYS_IGNORED_IN_FINGERPRINT.has(k)) {
        continue;
      }
      if (obj[k] === undefined) {
        continue;
      }
      out[k] = canonicalizeForStructuralFingerprint(
        obj[k],
        false,
        isTopLevel && k === 'timers'
      );
    }
    return out;
  }
  return value;
}

export function computeMemoryStructuralFingerprint(
  obj: Record<string, unknown>
): string {
  const canonical = canonicalizeForStructuralFingerprint(obj, true, false);
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex');
}

export function inspectRawMemoryFileBuffer(
  rawBuf: Buffer
): RawMemoryBufferInspection {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0) {
    return { valid: false, reason: 'EMPTY_FILE' };
  }
  const rawText = rawBuf.toString('utf-8');
  if (!rawText.trim()) {
    return { valid: false, reason: 'EMPTY_FILE' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { valid: false, reason: 'CORRUPT_JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'NOT_JSON_OBJECT' };
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of ['memories', 'tasks', 'timers', 'items'] as const) {
    if (obj[key] !== undefined && obj[key] !== null && !Array.isArray(obj[key])) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
  }
  if (
    obj.updatedAt !== undefined &&
    obj.updatedAt !== null &&
    typeof obj.updatedAt !== 'string'
  ) {
    return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
  }

  if (obj.preferences !== undefined && obj.preferences !== null) {
    if (typeof obj.preferences !== 'object' || Array.isArray(obj.preferences)) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
    if (hasForbiddenSecretInPreferencesPayload(obj.preferences)) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
    const p = obj.preferences as Record<string, unknown>;
    if (
      p.speechLang !== undefined &&
      p.speechLang !== 'pt-PT' &&
      p.speechLang !== 'pt-BR'
    ) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
    if (
      p.hudTheme !== undefined &&
      !ALLOWED_HUD_THEMES.has(String(p.hudTheme))
    ) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
    for (const boolKey of [
      'wakeWordOnly',
      'pushToTalkMode',
      'hudVisible',
      'ecoMode',
      'ttsEnabled',
      'f1HudPinned',
    ] as const) {
      if (p[boolKey] !== undefined && typeof p[boolKey] !== 'boolean') {
        return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
      }
    }
    for (const strKey of [
      'pttKeyCode',
      'pttKeyLabel',
      'selectedMicDeviceId',
    ] as const) {
      if (p[strKey] !== undefined && typeof p[strKey] !== 'string') {
        return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
      }
    }
    if (
      p.deletedPcItemIds !== undefined &&
      (!Array.isArray(p.deletedPcItemIds) ||
        p.deletedPcItemIds.some((id) => typeof id !== 'string'))
    ) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
    if (
      p.voiceProfile !== undefined &&
      (p.voiceProfile === null ||
        typeof p.voiceProfile !== 'object' ||
        Array.isArray(p.voiceProfile))
    ) {
      return { valid: false, reason: 'INCOMPATIBLE_STRUCTURE' };
    }
  }

  const hasValidMemory =
    Array.isArray(obj.memories) &&
    obj.memories.some(
      (m) =>
        m !== null &&
        typeof m === 'object' &&
        !Array.isArray(m) &&
        typeof (m as Record<string, unknown>).fatoOuRegra === 'string' &&
        String((m as Record<string, unknown>).fatoOuRegra).trim().length > 0
    );
  const hasValidTask =
    Array.isArray(obj.tasks) &&
    obj.tasks.some(
      (t) =>
        t !== null &&
        typeof t === 'object' &&
        !Array.isArray(t) &&
        typeof (t as Record<string, unknown>).title === 'string' &&
        String((t as Record<string, unknown>).title).trim().length > 0
    );
  const hasValidTimer =
    Array.isArray(obj.timers) &&
    obj.timers.some(
      (tm) =>
        tm !== null &&
        typeof tm === 'object' &&
        !Array.isArray(tm) &&
        ((typeof (tm as Record<string, unknown>).id === 'string' &&
          String((tm as Record<string, unknown>).id).trim().length > 0) ||
          (typeof (tm as Record<string, unknown>).label === 'string' &&
            String((tm as Record<string, unknown>).label).trim().length > 0))
    );
  const hasValidItem =
    Array.isArray(obj.items) &&
    obj.items.some(
      (it) =>
        it !== null &&
        typeof it === 'object' &&
        !Array.isArray(it) &&
        typeof (it as Record<string, unknown>).name === 'string' &&
        String((it as Record<string, unknown>).name).trim().length > 0 &&
        typeof (it as Record<string, unknown>).targetPath === 'string' &&
        String((it as Record<string, unknown>).targetPath).trim().length > 0
    );
  const hasValidPreferences =
    obj.preferences !== undefined &&
    obj.preferences !== null &&
    typeof obj.preferences === 'object' &&
    !Array.isArray(obj.preferences) &&
    (typeof (obj.preferences as Record<string, unknown>).speechLang ===
      'string' ||
      typeof (obj.preferences as Record<string, unknown>).hudTheme ===
        'string' ||
      typeof (obj.preferences as Record<string, unknown>).pttKeyCode ===
        'string');

  if (
    !hasValidMemory &&
    !hasValidTask &&
    !hasValidTimer &&
    !hasValidItem &&
    !hasValidPreferences
  ) {
    return { valid: false, reason: 'EMPTY_OR_INCOMPLETE_STATE' };
  }

  const sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
  const hash12 = sha256.slice(0, 12);
  const structuralHash = computeMemoryStructuralFingerprint(obj);

  return {
    valid: true,
    reason: 'OK',
    parsed: obj,
    sha256,
    hash12,
    structuralHash,
  };
}

function validateSafeLocalAppDataRoot(
  customLocalAppData?: string
): { ok: boolean; localAppData?: string; reason: string } {
  const la = String(
    customLocalAppData !== undefined
      ? customLocalAppData
      : process.env.LOCALAPPDATA ||
        (process.platform !== 'win32' ? os.tmpdir() : '')
  ).trim();
  if (
    !la ||
    !(path.isAbsolute(la) || path.win32.isAbsolute(la)) ||
    la.startsWith('\\\\') ||
    la.startsWith('//') ||
    la.includes('..') ||
    /[\x00-\x1f\x7f]/.test(la)
  ) {
    return { ok: false, reason: 'UNSAFE_OR_RELATIVE_LOCALAPPDATA' };
  }
  const norm = la.replace(/\//g, '\\').toLowerCase();
  if (
    norm.includes('\\users\\public') ||
    norm.endsWith('\\public') ||
    norm.includes('\\windows\\') ||
    norm.includes('\\program files') ||
    norm.includes('\\programdata')
  ) {
    return { ok: false, reason: 'PUBLIC_OR_SYSTEM_PATH_REJECTED' };
  }
  try {
    if (!fs.existsSync(la)) {
      return { ok: false, reason: 'LOCALAPPDATA_NOT_FOUND' };
    }
    const stLa = fs.lstatSync(la);
    if (stLa.isSymbolicLink() || !stLa.isDirectory()) {
      return { ok: false, reason: 'LOCALAPPDATA_SYMLINK_OR_NOT_DIR' };
    }
    return { ok: true, localAppData: la, reason: 'OK' };
  } catch {
    return { ok: false, reason: 'LOCALAPPDATA_ACCESS_ERROR' };
  }
}

export function resolveVerifiedMemoryBackupDir(
  customLocalAppData?: string,
  createIfMissing = true
): MemoryBackupDirectoryResolution {
  const rootRes = validateSafeLocalAppDataRoot(customLocalAppData);
  if (!rootRes.ok || !rootRes.localAppData) {
    return { ok: false, reason: rootRes.reason };
  }
  const la = rootRes.localAppData;
  try {
    const baseDir = path.join(la, 'OpenJarvisWindows');
    const backupsDir = path.join(baseDir, 'backups');
    for (const dirPath of [baseDir, backupsDir]) {
      if (!fs.existsSync(dirPath)) {
        if (!createIfMissing) {
          continue;
        }
        fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
      }
      const st = fs.lstatSync(dirPath);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return { ok: false, reason: 'BACKUP_DIR_SYMLINK_OR_NOT_DIR' };
      }
    }
    if (path.dirname(path.resolve(backupsDir)) !== path.resolve(baseDir)) {
      return { ok: false, reason: 'BACKUP_DIR_BOUNDARY_VIOLATION' };
    }
    return { ok: true, backupsDir, reason: 'OK' };
  } catch {
    return { ok: false, reason: 'BACKUP_DIR_ACCESS_ERROR' };
  }
}

export function resolveVerifiedMemoryVaultDir(
  customLocalAppData?: string,
  createIfMissing = true
): MemoryVaultDirectoryResolution {
  const rootRes = validateSafeLocalAppDataRoot(customLocalAppData);
  if (!rootRes.ok || !rootRes.localAppData) {
    return { ok: false, reason: rootRes.reason };
  }
  const la = rootRes.localAppData;
  try {
    const baseDir = path.join(la, 'OpenJarvisWindows');
    const vaultDir = path.join(baseDir, 'data');
    for (const dirPath of [baseDir, vaultDir]) {
      if (!fs.existsSync(dirPath)) {
        if (!createIfMissing) {
          continue;
        }
        fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
      }
      if (fs.existsSync(dirPath)) {
        const st = fs.lstatSync(dirPath);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          return { ok: false, reason: 'VAULT_DIR_SYMLINK_OR_NOT_DIR' };
        }
      }
    }
    if (path.dirname(path.resolve(vaultDir)) !== path.resolve(baseDir)) {
      return { ok: false, reason: 'VAULT_DIR_BOUNDARY_VIOLATION' };
    }
    const vaultFilePath = path.join(vaultDir, 'jarvis-memory.json');
    if (path.dirname(path.resolve(vaultFilePath)) !== path.resolve(vaultDir)) {
      return { ok: false, reason: 'VAULT_FILE_BOUNDARY_VIOLATION' };
    }
    if (fs.existsSync(vaultFilePath)) {
      const vfStat = fs.lstatSync(vaultFilePath);
      if (vfStat.isSymbolicLink() || !vfStat.isFile()) {
        return { ok: false, reason: 'VAULT_FILE_SYMLINK_OR_NOT_REGULAR_FILE' };
      }
    }
    return { ok: true, vaultDir, vaultFilePath, reason: 'OK' };
  } catch {
    return { ok: false, reason: 'VAULT_DIR_ACCESS_ERROR' };
  }
}

function sleepSyncShort(ms: number): void {
  const clamped = Math.max(1, Math.min(100, Math.floor(ms)));
  try {
    const sab = new SharedArrayBuffer(4);
    const arr = new Int32Array(sab);
    Atomics.wait(arr, 0, 0, clamped);
  } catch {
    const end = Date.now() + clamped;
    while (Date.now() < end) {
      // fallback spin-wait curto
    }
  }
}

export function acquireVaultCrossProcessLock(
  vaultDir: string,
  options?: {
    maxRetries?: number;
    retryDelayMs?: number;
    staleLockMs?: number;
  }
): { ok: boolean; lockFilePath?: string; reason: string } {
  const maxRetries = options?.maxRetries ?? 5;
  const retryDelayMs = options?.retryDelayMs ?? 20;
  const staleLockMs = options?.staleLockMs ?? 10000;
  const lockFilePath = path.join(vaultDir, '.jarvis-memory.vault.lock');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const fd = fs.openSync(lockFilePath, 'wx', 0o600);
      const payload = JSON.stringify({
        pid: process.pid,
        acquiredAtMs: Date.now(),
      });
      fs.writeFileSync(fd, payload, 'utf-8');
      fs.closeSync(fd);
      return { ok: true, lockFilePath, reason: 'LOCK_ACQUIRED' };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code || '';
      if (code === 'EEXIST') {
        try {
          const st = fs.lstatSync(lockFilePath);
          if (!st.isSymbolicLink() && Date.now() - st.mtimeMs > staleLockMs) {
            fs.unlinkSync(lockFilePath);
            continue;
          }
        } catch {
          // ignore race on unlink
        }
        if (attempt < maxRetries) {
          sleepSyncShort(retryDelayMs * (attempt + 1));
          continue;
        }
        return { ok: false, reason: 'VAULT_LOCKED_BY_CONCURRENT_PROCESS' };
      }
      if (
        (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') &&
        attempt < maxRetries
      ) {
        sleepSyncShort(retryDelayMs * (attempt + 1));
        continue;
      }
      return { ok: false, reason: `VAULT_LOCK_ERROR_${code || 'UNKNOWN'}` };
    }
  }
  return { ok: false, reason: 'VAULT_LOCKED_BY_CONCURRENT_PROCESS' };
}

export function releaseVaultCrossProcessLock(lockFilePath?: string): void {
  if (!lockFilePath) return;
  try {
    if (fs.existsSync(lockFilePath)) {
      fs.unlinkSync(lockFilePath);
    }
  } catch {
    // ignore cleanup error
  }
}

export function atomicWriteVerifiedBufferToFile(
  rawBuf: Buffer,
  targetFilePath: string,
  requireValidNonEmptyStructure = true,
  options?: {
    maxTransientRetries?: number;
    retryDelayMs?: number;
    customFsRenameSync?: (oldPath: string, newPath: string) => void;
    customFsWriteFileSync?: (
      filePath: string,
      data: Buffer,
      opts?: fs.WriteFileOptions
    ) => void;
  }
): { ok: boolean; sha256?: string; reason: string; errorCode?: string } {
  try {
    const targetDir = path.dirname(path.resolve(targetFilePath));
    if (!fs.existsSync(targetDir)) {
      return { ok: false, reason: 'TARGET_DIR_NOT_FOUND' };
    }
    const dirStat = fs.lstatSync(targetDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: 'TARGET_DIR_SYMLINK_OR_INVALID' };
    }
    if (fs.existsSync(targetFilePath)) {
      const existingStat = fs.lstatSync(targetFilePath);
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
        return { ok: false, reason: 'TARGET_FILE_SYMLINK_OR_NOT_REGULAR' };
      }
    }

    const expectedSha256 = crypto
      .createHash('sha256')
      .update(rawBuf)
      .digest('hex');
    const maxRetries = options?.maxTransientRetries ?? 3;
    const retryDelayMs = options?.retryDelayMs ?? 15;
    const writeFn = options?.customFsWriteFileSync || fs.writeFileSync;
    const renameFn = options?.customFsRenameSync || fs.renameSync;

    let lastErrCode = '';

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const tmpFilePath = path.join(
        targetDir,
        `.${path.basename(targetFilePath)}.tmp-${process.pid}-${Date.now()}-${attempt}-${crypto
          .randomBytes(6)
          .toString('hex')}`
      );

      try {
        writeFn(tmpFilePath, rawBuf, { mode: 0o600 });
        const tmpStat = fs.lstatSync(tmpFilePath);
        if (tmpStat.isSymbolicLink() || !tmpStat.isFile()) {
          throw new Error('TMP_NOT_REGULAR_FILE');
        }
        const verifyTmpBuf = fs.readFileSync(tmpFilePath);
        if (!verifyTmpBuf.equals(rawBuf)) {
          throw new Error('TMP_BYTE_MISMATCH');
        }
        const verifyTmpHash = crypto
          .createHash('sha256')
          .update(verifyTmpBuf)
          .digest('hex');
        if (verifyTmpHash !== expectedSha256) {
          throw new Error('TMP_SHA256_MISMATCH');
        }
        if (requireValidNonEmptyStructure) {
          const insp = inspectRawMemoryFileBuffer(verifyTmpBuf);
          if (!insp.valid) {
            throw new Error('TMP_STRUCTURE_INVALID');
          }
        } else {
          JSON.parse(verifyTmpBuf.toString('utf-8'));
        }

        // Retentativa específica para o renameSync no Windows NTFS (EPERM/EBUSY/EACCES transitórios)
        let renameDone = false;
        let renameErr: unknown = null;
        for (let rAttempt = 0; rAttempt <= maxRetries; rAttempt++) {
          try {
            renameFn(tmpFilePath, targetFilePath);
            renameDone = true;
            break;
          } catch (rErr: unknown) {
            renameErr = rErr;
            const rCode = (rErr as NodeJS.ErrnoException)?.code || '';
            lastErrCode = rCode;
            if (
              (rCode === 'EPERM' || rCode === 'EBUSY' || rCode === 'EACCES') &&
              rAttempt < maxRetries
            ) {
              sleepSyncShort(retryDelayMs * (rAttempt + 1));
              continue;
            }
            break;
          }
        }
        if (!renameDone) {
          throw renameErr || new Error('RENAME_FAILED');
        }

        const finalStat = fs.lstatSync(targetFilePath);
        if (finalStat.isSymbolicLink() || !finalStat.isFile()) {
          throw new Error('FINAL_NOT_REGULAR_FILE');
        }
        const verifyFinalBuf = fs.readFileSync(targetFilePath);
        if (!verifyFinalBuf.equals(rawBuf)) {
          throw new Error('FINAL_BYTE_MISMATCH');
        }
        const verifyFinalHash = crypto
          .createHash('sha256')
          .update(verifyFinalBuf)
          .digest('hex');
        if (verifyFinalHash !== expectedSha256) {
          throw new Error('FINAL_SHA256_MISMATCH');
        }
        return { ok: true, sha256: expectedSha256, reason: 'OK' };
      } catch (err: unknown) {
        try {
          if (fs.existsSync(tmpFilePath)) {
            fs.unlinkSync(tmpFilePath);
          }
        } catch {
          // ignore cleanup error
        }
        const errCode = (err as NodeJS.ErrnoException)?.code || '';
        if (errCode) {
          lastErrCode = errCode;
        }
        if (errCode === 'ENOSPC') {
          return {
            ok: false,
            reason: 'ATOMIC_WRITE_ENOSPC',
            errorCode: 'ENOSPC',
          };
        }
        if (
          (errCode === 'EPERM' ||
            errCode === 'EBUSY' ||
            errCode === 'EACCES') &&
          attempt < maxRetries
        ) {
          sleepSyncShort(retryDelayMs * (attempt + 1));
          continue;
        }
        break;
      }
    }

    const specificReason =
      lastErrCode === 'EPERM'
        ? 'ATOMIC_WRITE_EPERM'
        : lastErrCode === 'EBUSY'
        ? 'ATOMIC_WRITE_EBUSY'
        : lastErrCode === 'EACCES'
        ? 'ATOMIC_WRITE_EACCES'
        : 'ATOMIC_WRITE_OR_VERIFY_FAILED';
    return {
      ok: false,
      reason: specificReason,
      ...(lastErrCode ? { errorCode: lastErrCode } : {}),
    };
  } catch {
    return { ok: false, reason: 'ATOMIC_WRITE_EXCEPTION' };
  }
}

export function rotateVerifiedMemoryBackups(
  backupsDir: string,
  maxRetained = MEMORY_BACKUP_MAX_RETAINED
): void {
  const safeLimit = Math.max(2, maxRetained);
  try {
    if (!fs.existsSync(backupsDir)) return;
    const dirStat = fs.lstatSync(backupsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;

    const entries = fs.readdirSync(backupsDir);
    const validBackups: Array<{
      fileName: string;
      fullPath: string;
      timestampMs: number;
    }> = [];

    for (const entry of entries) {
      const m = entry.match(MEMORY_BACKUP_FILE_NAME_RE);
      if (!m) continue;
      const fullPath = path.join(backupsDir, entry);
      try {
        const st = fs.lstatSync(fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const buf = fs.readFileSync(fullPath);
        const insp = inspectRawMemoryFileBuffer(buf);
        if (!insp.valid || insp.hash12 !== m[2]) continue;
        validBackups.push({
          fileName: entry,
          fullPath,
          timestampMs: Number(m[1]),
        });
      } catch {
        // Ignora ficheiro ilegível durante a listagem sem apagar nada indevidamente
      }
    }

    if (validBackups.length <= safeLimit) {
      return;
    }

    validBackups.sort((a, b) =>
      a.timestampMs !== b.timestampMs
        ? a.timestampMs - b.timestampMs
        : a.fileName.localeCompare(b.fileName)
    );

    // Preserva sempre validBackups[0] (primeiro backup conhecido como válido)
    // e os (safeLimit - 1) backups mais recentes; remove apenas os intermédios.
    const toRemoveCount = validBackups.length - safeLimit;
    const removableSlice = validBackups.slice(1, 1 + toRemoveCount);
    for (const oldItem of removableSlice) {
      try {
        if (
          path.dirname(path.resolve(oldItem.fullPath)) ===
          path.resolve(backupsDir)
        ) {
          fs.unlinkSync(oldItem.fullPath);
        }
      } catch {
        // ignore single unlink failure
      }
    }
  } catch {
    // Nunca lança exceção durante rotação
  }
}

export function createVerifiedMemoryBackup(
  sourceFilePath = MEMORY_FILE_PATH,
  options?: {
    customLocalAppData?: string;
    maxRetainedBackups?: number;
  }
): MemoryBackupOperationResult {
  try {
    if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
      return { ok: false, skipped: true, reason: 'SOURCE_MISSING' };
    }
    const srcStat = fs.lstatSync(sourceFilePath);
    if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
      return {
        ok: false,
        skipped: false,
        reason: 'SOURCE_SYMLINK_OR_NOT_REGULAR_FILE',
      };
    }

    const rawBuf = fs.readFileSync(sourceFilePath);
    const inspection = inspectRawMemoryFileBuffer(rawBuf);
    if (!inspection.valid || !inspection.sha256 || !inspection.hash12) {
      const isBenignEmpty =
        inspection.reason === 'EMPTY_FILE' ||
        inspection.reason === 'EMPTY_OR_INCOMPLETE_STATE';
      return {
        ok: false,
        skipped: isBenignEmpty,
        reason: inspection.reason,
      };
    }

    const dirRes = resolveVerifiedMemoryBackupDir(
      options?.customLocalAppData,
      true
    );
    if (!dirRes.ok || !dirRes.backupsDir) {
      return {
        ok: false,
        skipped: false,
        reason: dirRes.reason || 'BACKUP_DIR_UNAVAILABLE',
      };
    }

    const backupsDir = dirRes.backupsDir;
    const resolvedBackupsDir = path.resolve(backupsDir);
    const tracker = getMemoryBackupTracker(sourceFilePath);

    // Deduplicação byte a byte: evita criar novo ficheiro se já existir cópia exata verificada
    const existingEntries = fs.readdirSync(backupsDir);
    for (const entry of existingEntries) {
      const m = entry.match(MEMORY_BACKUP_FILE_NAME_RE);
      if (!m || m[2] !== inspection.hash12) continue;
      const candidatePath = path.join(backupsDir, entry);
      try {
        const st = fs.lstatSync(candidatePath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const candidateBuf = fs.readFileSync(candidatePath);
        if (candidateBuf.equals(rawBuf)) {
          tracker.initialDone = true;
          tracker.lastSha256 = inspection.sha256;
          tracker.lastStructuralHash = inspection.structuralHash || null;
          return {
            ok: true,
            deduplicated: true,
            backupPath: candidatePath,
            sha256: inspection.sha256,
            structuralHash: inspection.structuralHash,
            reason: 'DEDUPLICATED_IDENTICAL',
          };
        }
      } catch {
        // continue scan
      }
    }

    let ts = Date.now();
    let finalFileName = `jarvis-memory.backup-${ts}-${inspection.hash12}.json`;
    let finalBackupPath = path.join(backupsDir, finalFileName);
    while (fs.existsSync(finalBackupPath)) {
      ts += 1;
      finalFileName = `jarvis-memory.backup-${ts}-${inspection.hash12}.json`;
      finalBackupPath = path.join(backupsDir, finalFileName);
    }

    if (path.dirname(path.resolve(finalBackupPath)) !== resolvedBackupsDir) {
      return {
        ok: false,
        skipped: false,
        reason: 'TARGET_OUTSIDE_AUTHORIZED_BACKUP_DIR',
      };
    }

    const tmpFileName = `.jarvis-memory.backup.tmp-${process.pid}-${ts}-${crypto
      .randomBytes(6)
      .toString('hex')}`;
    const tmpBackupPath = path.join(backupsDir, tmpFileName);

    try {
      fs.writeFileSync(tmpBackupPath, rawBuf, { mode: 0o600 });
      const tmpStat = fs.lstatSync(tmpBackupPath);
      if (tmpStat.isSymbolicLink() || !tmpStat.isFile()) {
        throw new Error('TMP_NOT_REGULAR_FILE');
      }
      const verifyTmpBuf = fs.readFileSync(tmpBackupPath);
      if (!verifyTmpBuf.equals(rawBuf)) {
        throw new Error('TMP_BYTE_MISMATCH');
      }
      const verifyTmpHash = crypto
        .createHash('sha256')
        .update(verifyTmpBuf)
        .digest('hex');
      if (verifyTmpHash !== inspection.sha256) {
        throw new Error('TMP_SHA256_MISMATCH');
      }
      const verifyTmpJson = inspectRawMemoryFileBuffer(verifyTmpBuf);
      if (!verifyTmpJson.valid) {
        throw new Error('TMP_JSON_INVALID');
      }
      if (fs.existsSync(finalBackupPath)) {
        throw new Error('FINAL_BACKUP_COLLISION');
      }

      fs.renameSync(tmpBackupPath, finalBackupPath);

      const finalStat = fs.lstatSync(finalBackupPath);
      if (finalStat.isSymbolicLink() || !finalStat.isFile()) {
        throw new Error('FINAL_NOT_REGULAR_FILE');
      }
      const verifyFinalBuf = fs.readFileSync(finalBackupPath);
      if (!verifyFinalBuf.equals(rawBuf)) {
        throw new Error('FINAL_BYTE_MISMATCH');
      }
      const verifyFinalHash = crypto
        .createHash('sha256')
        .update(verifyFinalBuf)
        .digest('hex');
      if (verifyFinalHash !== inspection.sha256) {
        throw new Error('FINAL_SHA256_MISMATCH');
      }
    } catch {
      try {
        if (fs.existsSync(tmpBackupPath)) {
          fs.unlinkSync(tmpBackupPath);
        }
      } catch {
        // ignore cleanup error
      }
      console.warn(
        '[STARK OS] [AVISO] Falha ao gravar ou verificar ficheiro de backup de jarvis-memory.json.'
      );
      return {
        ok: false,
        skipped: false,
        reason: 'BACKUP_WRITE_OR_VERIFY_FAILED',
      };
    }

    // Só executa rotação após confirmação integral do novo backup
    rotateVerifiedMemoryBackups(
      backupsDir,
      options?.maxRetainedBackups ?? MEMORY_BACKUP_MAX_RETAINED
    );

    tracker.initialDone = true;
    tracker.lastSha256 = inspection.sha256;
    tracker.lastStructuralHash = inspection.structuralHash || null;

    return {
      ok: true,
      deduplicated: false,
      backupPath: finalBackupPath,
      sha256: inspection.sha256,
      structuralHash: inspection.structuralHash,
      reason: 'BACKUP_CREATED_AND_VERIFIED',
    };
  } catch {
    console.warn(
      '[STARK OS] [AVISO] Não foi possível concluir a rotina de backup de jarvis-memory.json.'
    );
    return {
      ok: false,
      skipped: false,
      reason: 'UNEXPECTED_BACKUP_EXCEPTION',
    };
  }
}

export function ensureInitialMemoryBackup(
  sourceFilePath = MEMORY_FILE_PATH,
  customLocalAppData?: string
): MemoryBackupOperationResult {
  const res = createVerifiedMemoryBackup(sourceFilePath, {
    customLocalAppData,
  });
  if (!res.ok && !res.skipped) {
    console.warn(
      `[STARK OS] [AVISO] Backup inicial de jarvis-memory.json não realizado (motivo=${res.reason}).`
    );
  }
  return res;
}

function sanitizeParsedStateObject(
  parsed: Record<string, unknown>
): PersistedDiskState {
  const stateObj: PersistedDiskState = { ...(parsed as PersistedDiskState) };
  if (Array.isArray(stateObj.memories)) {
    stateObj.memories = sanitizePersistedMemories(stateObj.memories);
  }
  if (Array.isArray(stateObj.tasks)) {
    stateObj.tasks = sanitizePersistedTasks(stateObj.tasks);
  }
  if (Array.isArray(stateObj.items)) {
    stateObj.items = sanitizePersistedCatalogItems(stateObj.items);
  }
  if (Array.isArray(stateObj.timers)) {
    stateObj.timers = sanitizePersistedTimers(stateObj.timers);
  }
  if (stateObj.preferences !== undefined && stateObj.preferences !== null) {
    stateObj.preferences = sanitizePersistedPreferences(stateObj.preferences);
  } else {
    delete stateObj.preferences;
  }
  return stateObj;
}

function extractLineageHashesFromParsed(
  parsed?: Record<string, unknown>
): string[] {
  if (!parsed || !Array.isArray(parsed.lineageHashes)) return [];
  return parsed.lineageHashes
    .filter((h): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h))
    .slice(-MEMORY_LINEAGE_MAX_HASHES);
}

function extractStateRevisionFromParsed(
  parsed?: Record<string, unknown>,
  fallbackRevision = 1
): number {
  const raw = parsed?.stateRevision;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  return fallbackRevision;
}

function extractNormalizedMemoryRuleKeys(
  memories: PersistedDiskState['memories'] | unknown
): string[] {
  if (!Array.isArray(memories)) return [];
  const out: string[] = [];
  for (const m of memories) {
    if (!m || typeof m !== 'object') continue;
    const rule = String((m as { fatoOuRegra?: unknown }).fatoOuRegra || '')
      .trim()
      .toLowerCase();
    if (rule && !out.includes(rule)) {
      out.push(rule);
    }
  }
  return out;
}

function applyTrackerSnapshotFromValidInspection(
  tracker: MemoryPathBackupTracker,
  insp: RawMemoryBufferInspection,
  overrideRevision?: number
): void {
  const rev =
    overrideRevision !== undefined
      ? overrideRevision
      : extractStateRevisionFromParsed(insp.parsed, Math.max(1, tracker.stateRevision));
  const structHash = insp.structuralHash || EMPTY_STATE_STRUCTURAL_HASH;
  const lineage = extractLineageHashesFromParsed(insp.parsed);
  tracker.stateRevision = rev;
  tracker.lastSha256 = insp.sha256 || tracker.lastSha256;
  tracker.lastStructuralHash = structHash;
  tracker.lineageHashes = lineage;
  tracker.cachedState = insp.parsed ? sanitizeParsedStateObject(insp.parsed) : {};
  tracker.revisionSnapshots.set(rev, {
    structuralHash: structHash,
    onlyServerMemoryAdditionsSince: true,
    snapshotMemoryRuleKeys: extractNormalizedMemoryRuleKeys(
      tracker.cachedState?.memories
    ),
  });
}

function preserveCorruptDiagnosticCopy(
  corruptFilePath: string,
  prefix: 'jarvis-memory.corrupt' | 'jarvis-memory.vault-corrupt'
): string | undefined {
  try {
    if (!fs.existsSync(corruptFilePath)) return undefined;
    const st = fs.lstatSync(corruptFilePath);
    if (st.isSymbolicLink() || !st.isFile()) return undefined;
    const dir = path.dirname(path.resolve(corruptFilePath));
    let ts = Date.now();
    let diagPath = path.join(dir, `${prefix}-${ts}.json`);
    while (fs.existsSync(diagPath)) {
      ts += 1;
      diagPath = path.join(dir, `${prefix}-${ts}.json`);
    }
    fs.copyFileSync(corruptFilePath, diagPath);
    return diagPath;
  } catch {
    return undefined;
  }
}

export function initializeMemoryVaultAndDiskState(
  localFilePath = MEMORY_FILE_PATH,
  options?: {
    customLocalAppData?: string;
    maxRetainedBackups?: number;
  }
): MemoryVaultInitializationResult {
  const tracker = getMemoryBackupTracker(localFilePath);
  tracker.vaultInitialized = true;
  tracker.vaultWriteLockedByConflict = false;
  tracker.conflictReason = null;

  let localExists = false;
  let localBuf: Buffer | null = null;
  let localInsp: RawMemoryBufferInspection = {
    valid: false,
    reason: 'EMPTY_FILE',
  };
  let corruptBackupPath: string | undefined;

  try {
    if (fs.existsSync(localFilePath)) {
      const stLocal = fs.lstatSync(localFilePath);
      if (stLocal.isSymbolicLink() || !stLocal.isFile()) {
        tracker.vaultWriteLockedByConflict = true;
        tracker.conflictReason = 'LOCAL_SYMLINK_OR_NOT_REGULAR_FILE';
        return {
          ok: false,
          action: 'CONFLICT_ISOLATED',
          restored: false,
          conflictIsolated: true,
          stateRevision: 0,
          structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
          reason: 'LOCAL_SYMLINK_OR_NOT_REGULAR_FILE',
        };
      }
      localExists = true;
      localBuf = fs.readFileSync(localFilePath);
      localInsp = inspectRawMemoryFileBuffer(localBuf);
      if (
        !localInsp.valid &&
        (localInsp.reason === 'CORRUPT_JSON' ||
          localInsp.reason === 'NOT_JSON_OBJECT' ||
          localInsp.reason === 'INCOMPATIBLE_STRUCTURE')
      ) {
        corruptBackupPath = preserveCorruptDiagnosticCopy(
          localFilePath,
          'jarvis-memory.corrupt'
        );
        console.warn(
          '[STARK OS] [AVISO] jarvis-memory.json local corrompido: cópia de diagnóstico preservada.'
        );
      }
    }
  } catch {
    // prossegue para verificação do cofre
  }

  const vaultDirRes = resolveVerifiedMemoryVaultDir(
    options?.customLocalAppData,
    false
  );
  let vaultExists = false;
  let vaultBuf: Buffer | null = null;
  let vaultInsp: RawMemoryBufferInspection = {
    valid: false,
    reason: 'EMPTY_FILE',
  };
  let vaultCorruptBackupPath: string | undefined;
  let vaultFilePath: string | undefined = vaultDirRes.vaultFilePath;

  if (!vaultDirRes.ok) {
    // Se o caminho do cofre for inseguro (symlink, UNC, Users\Public) ou indisponível
    if (localInsp.valid && localBuf) {
      ensureInitialMemoryBackup(localFilePath, options?.customLocalAppData);
      applyTrackerSnapshotFromValidInspection(tracker, localInsp);
      if (localFilePath === MEMORY_FILE_PATH) {
        ramDiskStateCache = tracker.cachedState;
      }
      return {
        ok: false,
        action: 'VAULT_DIR_UNAVAILABLE_LOCAL_ONLY',
        restored: false,
        conflictIsolated: false,
        stateRevision: tracker.stateRevision,
        structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
        reason: vaultDirRes.reason,
      };
    }
    return {
      ok: false,
      action: 'VAULT_DIR_UNAVAILABLE_LOCAL_ONLY',
      restored: false,
      conflictIsolated: false,
      stateRevision: 0,
      structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
      reason: vaultDirRes.reason,
    };
  }

  if (vaultFilePath && fs.existsSync(vaultFilePath)) {
    try {
      const stVault = fs.lstatSync(vaultFilePath);
      if (stVault.isSymbolicLink() || !stVault.isFile()) {
        tracker.vaultWriteLockedByConflict = true;
        tracker.conflictReason = 'VAULT_FILE_SYMLINK_OR_NOT_REGULAR';
        return {
          ok: false,
          action: 'CONFLICT_ISOLATED',
          restored: false,
          conflictIsolated: true,
          stateRevision: 0,
          structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
          reason: 'VAULT_FILE_SYMLINK_OR_NOT_REGULAR',
        };
      }
      vaultExists = true;
      vaultBuf = fs.readFileSync(vaultFilePath);
      vaultInsp = inspectRawMemoryFileBuffer(vaultBuf);
      if (
        !vaultInsp.valid &&
        (vaultInsp.reason === 'CORRUPT_JSON' ||
          vaultInsp.reason === 'NOT_JSON_OBJECT' ||
          vaultInsp.reason === 'INCOMPATIBLE_STRUCTURE')
      ) {
        vaultCorruptBackupPath = preserveCorruptDiagnosticCopy(
          vaultFilePath,
          'jarvis-memory.vault-corrupt'
        );
        console.warn(
          '[STARK OS] [AVISO] [DIAG] MEMORY_VAULT_CORRUPT_ISOLATED: cofre corrompido preservado para diagnóstico; restauro suspenso.'
        );
      }
    } catch {
      // erro ao ler cofre
    }
  }

  // CASO 1: Local válido e Cofre ausente (ou vazio não corrompido) -> Criar Cofre a partir do Local
  if (
    localInsp.valid &&
    localBuf &&
    (!vaultExists ||
      vaultInsp.reason === 'EMPTY_FILE' ||
      vaultInsp.reason === 'EMPTY_OR_INCOMPLETE_STATE')
  ) {
    ensureInitialMemoryBackup(localFilePath, options?.customLocalAppData);
    const createVaultDir = resolveVerifiedMemoryVaultDir(
      options?.customLocalAppData,
      true
    );
    if (createVaultDir.ok && createVaultDir.vaultFilePath) {
      const writeRes = atomicWriteVerifiedBufferToFile(
        localBuf,
        createVaultDir.vaultFilePath,
        true
      );
      if (writeRes.ok) {
        tracker.lastVaultSha256 = localInsp.sha256 || null;
        tracker.lastVaultStructuralHash = localInsp.structuralHash || null;
      }
    }
    applyTrackerSnapshotFromValidInspection(tracker, localInsp);
    if (localFilePath === MEMORY_FILE_PATH) {
      ramDiskStateCache = tracker.cachedState;
    }
    return {
      ok: true,
      action: 'VAULT_CREATED_FROM_LOCAL',
      restored: false,
      conflictIsolated: false,
      stateRevision: tracker.stateRevision,
      structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
      reason: 'VAULT_CREATED_AND_VERIFIED',
    };
  }

  // CASO 2: Local válido, mas Cofre corrompido -> Preservar ambos, não sobrescrever nem restaurar cofre corrompido
  if (localInsp.valid && localBuf && vaultExists && !vaultInsp.valid) {
    ensureInitialMemoryBackup(localFilePath, options?.customLocalAppData);
    tracker.vaultWriteLockedByConflict = true;
    tracker.conflictReason = 'VAULT_CORRUPT_ISOLATED';
    applyTrackerSnapshotFromValidInspection(tracker, localInsp);
    if (localFilePath === MEMORY_FILE_PATH) {
      ramDiskStateCache = tracker.cachedState;
    }
    return {
      ok: true,
      action: 'VAULT_CORRUPT_ISOLATED',
      restored: false,
      conflictIsolated: true,
      stateRevision: tracker.stateRevision,
      structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
      vaultCorruptBackupPath,
      reason: 'VAULT_CORRUPT_PRESERVED_LOCAL_ACTIVE',
    };
  }

  // CASO 3: Local ausente, vazio/incompleto ou corrompido, e Cofre VÁLIDO -> Restaurar do Cofre!
  const isLocalMissingOrEmpty =
    !localExists ||
    localInsp.reason === 'EMPTY_FILE' ||
    localInsp.reason === 'EMPTY_OR_INCOMPLETE_STATE';
  const isLocalCorrupt =
    localExists && !localInsp.valid && !isLocalMissingOrEmpty;

  if ((isLocalMissingOrEmpty || isLocalCorrupt) && vaultInsp.valid && vaultBuf) {
    const restoreWrite = atomicWriteVerifiedBufferToFile(
      vaultBuf,
      localFilePath,
      true
    );
    if (!restoreWrite.ok) {
      return {
        ok: false,
        action: 'CONFLICT_ISOLATED',
        restored: false,
        conflictIsolated: true,
        stateRevision: 0,
        structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
        corruptBackupPath,
        reason: 'VAULT_RESTORE_ATOMIC_WRITE_FAILED',
      };
    }

    const restoredBuf = fs.readFileSync(localFilePath);
    const restoredInsp = inspectRawMemoryFileBuffer(restoredBuf);
    if (
      !restoredInsp.valid ||
      !restoredBuf.equals(vaultBuf) ||
      restoredInsp.sha256 !== vaultInsp.sha256
    ) {
      return {
        ok: false,
        action: 'CONFLICT_ISOLATED',
        restored: false,
        conflictIsolated: true,
        stateRevision: 0,
        structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
        corruptBackupPath,
        reason: 'VAULT_RESTORE_POST_VERIFY_FAILED',
      };
    }

    tracker.lastVaultSha256 = vaultInsp.sha256 || null;
    tracker.lastVaultStructuralHash = vaultInsp.structuralHash || null;
    ensureInitialMemoryBackup(localFilePath, options?.customLocalAppData);
    applyTrackerSnapshotFromValidInspection(tracker, restoredInsp);
    if (localFilePath === MEMORY_FILE_PATH) {
      ramDiskStateCache = tracker.cachedState;
    }

    console.log('[DIAG] MEMORY_VAULT_RESTORED');
    return {
      ok: true,
      action: isLocalCorrupt
        ? 'RESTORED_FROM_VAULT_AFTER_LOCAL_CORRUPT'
        : 'RESTORED_FROM_VAULT',
      restored: true,
      conflictIsolated: false,
      stateRevision: tracker.stateRevision,
      structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
      corruptBackupPath,
      reason: 'MEMORY_VAULT_RESTORED',
    };
  }

  // CASO 4: Ambos (Local e Cofre) são VÁLIDOS
  if (localInsp.valid && localBuf && vaultInsp.valid && vaultBuf && vaultFilePath) {
    // Garante sempre backups V5-B3-B1 verificados de ambos os estados válidos antes de qualquer decisão
    const localBackupRes = createVerifiedMemoryBackup(localFilePath, {
      customLocalAppData: options?.customLocalAppData,
      maxRetainedBackups: options?.maxRetainedBackups,
    });
    const vaultBackupRes = createVerifiedMemoryBackup(vaultFilePath, {
      customLocalAppData: options?.customLocalAppData,
      maxRetainedBackups: options?.maxRetainedBackups,
    });

    if (localInsp.structuralHash === vaultInsp.structuralHash) {
      const mergedRev = Math.max(
        extractStateRevisionFromParsed(localInsp.parsed, 1),
        extractStateRevisionFromParsed(vaultInsp.parsed, 1)
      );
      tracker.vaultWriteLockedByConflict = false;
      tracker.conflictReason = null;
      tracker.lastVaultSha256 = vaultInsp.sha256 || null;
      tracker.lastVaultStructuralHash = vaultInsp.structuralHash || null;
      applyTrackerSnapshotFromValidInspection(tracker, localInsp, mergedRev);
      const vaultLineage = extractLineageHashesFromParsed(vaultInsp.parsed);
      for (const h of vaultLineage) {
        if (!tracker.lineageHashes.includes(h)) {
          tracker.lineageHashes.push(h);
        }
      }
      tracker.lineageHashes = tracker.lineageHashes.slice(-MEMORY_LINEAGE_MAX_HASHES);
      if (localFilePath === MEMORY_FILE_PATH) {
        ramDiskStateCache = tracker.cachedState;
      }
      return {
        ok: true,
        action: 'IN_SYNC',
        restored: false,
        conflictIsolated: false,
        stateRevision: tracker.stateRevision,
        structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
        reason: 'LOCAL_AND_VAULT_IN_SYNC',
      };
    }

    // Subcaso 4B: Ambos são válidos mas estruturalmente DIFERENTES!
    // Verificação bidirecional de linhagem criptográfica (NUNCA usa mtime):
    const localHash = localInsp.structuralHash || '';
    const vaultHash = vaultInsp.structuralHash || '';
    const localLineage = extractLineageHashesFromParsed(localInsp.parsed);
    const vaultLineage = extractLineageHashesFromParsed(vaultInsp.parsed);
    const localRev = extractStateRevisionFromParsed(localInsp.parsed, 1);
    const vaultRev = extractStateRevisionFromParsed(vaultInsp.parsed, 1);

    const isLocalProvenDescendantOfVault =
      Boolean(vaultHash) &&
      localLineage.includes(vaultHash) &&
      !vaultLineage.includes(localHash) &&
      localRev >= vaultRev;

    const isVaultProvenDescendantOfLocal =
      Boolean(localHash) &&
      vaultLineage.includes(localHash) &&
      !localLineage.includes(vaultHash) &&
      vaultRev >= localRev;

    // Direção 1 (B3-DEF-03): O ficheiro local é descendente direto comprovado do cofre
    // (ex.: interrupção ou falha transitória entre escrita local e escrita no cofre).
    if (isLocalProvenDescendantOfVault && vaultBackupRes.ok) {
      const lockRes = acquireVaultCrossProcessLock(path.dirname(vaultFilePath));
      if (lockRes.ok) {
        try {
          const recheckVaultBuf = fs.existsSync(vaultFilePath)
            ? fs.readFileSync(vaultFilePath)
            : null;
          const recheckVaultInsp = recheckVaultBuf
            ? inspectRawMemoryFileBuffer(recheckVaultBuf)
            : null;
          if (
            recheckVaultInsp?.valid &&
            recheckVaultInsp.structuralHash === vaultHash
          ) {
            const ffVaultWrite = atomicWriteVerifiedBufferToFile(
              localBuf,
              vaultFilePath,
              true
            );
            if (ffVaultWrite.ok) {
              tracker.vaultWriteLockedByConflict = false;
              tracker.conflictReason = null;
              tracker.lastVaultSha256 = localInsp.sha256 || null;
              tracker.lastVaultStructuralHash = localInsp.structuralHash || null;
              applyTrackerSnapshotFromValidInspection(
                tracker,
                localInsp,
                localRev
              );
              for (const h of vaultLineage) {
                if (!tracker.lineageHashes.includes(h)) {
                  tracker.lineageHashes.push(h);
                }
              }
              tracker.lineageHashes = tracker.lineageHashes.slice(
                -MEMORY_LINEAGE_MAX_HASHES
              );
              if (localFilePath === MEMORY_FILE_PATH) {
                ramDiskStateCache = tracker.cachedState;
              }
              return {
                ok: true,
                action: 'VAULT_FAST_FORWARDED_FROM_LOCAL',
                restored: false,
                conflictIsolated: false,
                stateRevision: tracker.stateRevision,
                structuralHash:
                  tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
                reason: 'VAULT_FAST_FORWARDED_FROM_PROVEN_LOCAL_LINEAGE',
              };
            }
          }
        } finally {
          releaseVaultCrossProcessLock(lockRes.lockFilePath);
        }
      }
    }

    // Direção 2 (B3-DEF-04): O cofre é descendente direto comprovado do ficheiro local
    // (ex.: instalação antiga reaberta após evolução linear comprovada noutra pasta).
    if (isVaultProvenDescendantOfLocal && localBackupRes.ok) {
      const ffLocalWrite = atomicWriteVerifiedBufferToFile(
        vaultBuf,
        localFilePath,
        true
      );
      if (ffLocalWrite.ok) {
        const restoredBuf = fs.readFileSync(localFilePath);
        const restoredInsp = inspectRawMemoryFileBuffer(restoredBuf);
        if (
          restoredInsp.valid &&
          restoredBuf.equals(vaultBuf) &&
          restoredInsp.sha256 === vaultInsp.sha256
        ) {
          tracker.vaultWriteLockedByConflict = false;
          tracker.conflictReason = null;
          tracker.lastVaultSha256 = vaultInsp.sha256 || null;
          tracker.lastVaultStructuralHash = vaultInsp.structuralHash || null;
          applyTrackerSnapshotFromValidInspection(
            tracker,
            restoredInsp,
            vaultRev
          );
          if (localFilePath === MEMORY_FILE_PATH) {
            ramDiskStateCache = tracker.cachedState;
          }
          console.log('[DIAG] MEMORY_VAULT_RESTORED');
          return {
            ok: true,
            action: 'RESTORED_FROM_VAULT',
            restored: true,
            conflictIsolated: false,
            stateRevision: tracker.stateRevision,
            structuralHash:
              tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
            reason: 'LOCAL_FAST_FORWARDED_FROM_PROVEN_VAULT_LINEAGE',
          };
        }
      }
    }

    // Direção 3: Divergência real ou linhagem não comprovada (nunca escolhe por mtime nem revisão sem linhagem)
    tracker.vaultWriteLockedByConflict = true;
    tracker.conflictReason = 'CONFLICT_DIVERGENT_VALID_STATES';
    tracker.lastVaultSha256 = vaultInsp.sha256 || null;
    tracker.lastVaultStructuralHash = vaultInsp.structuralHash || null;
    applyTrackerSnapshotFromValidInspection(tracker, localInsp, localRev);
    if (localFilePath === MEMORY_FILE_PATH) {
      ramDiskStateCache = tracker.cachedState;
    }

    console.warn(
      `[STARK OS] [AVISO] [DIAG] MEMORY_VAULT_CONFLICT_ISOLATED (motivo=${tracker.conflictReason}): ficheiro local e cofre preservados sem sobrescrita destrutiva.`
    );
    return {
      ok: true,
      action: 'CONFLICT_ISOLATED',
      restored: false,
      conflictIsolated: true,
      stateRevision: tracker.stateRevision,
      structuralHash: tracker.lastStructuralHash || EMPTY_STATE_STRUCTURAL_HASH,
      reason: tracker.conflictReason,
    };
  }

  // CASO 5: Local corrompido e não existe cofre válido para recuperar
  if (isLocalCorrupt) {
    tracker.vaultWriteLockedByConflict = true;
    tracker.conflictReason = 'LOCAL_CORRUPT_NO_VALID_VAULT';
    tracker.stateRevision = 0;
    tracker.lastStructuralHash = EMPTY_STATE_STRUCTURAL_HASH;
    tracker.cachedState = {};
    if (localFilePath === MEMORY_FILE_PATH) {
      ramDiskStateCache = {};
    }
    return {
      ok: false,
      action: 'LOCAL_CORRUPT_NO_VALID_VAULT',
      restored: false,
      conflictIsolated: true,
      stateRevision: 0,
      structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
      corruptBackupPath,
      vaultCorruptBackupPath,
      reason: 'LOCAL_CORRUPT_PRESERVED_NO_VAULT',
    };
  }

  // CASO 6: Arranque a frio (nem local válido nem cofre válido) -> Não criar cofre artificial vazio
  tracker.stateRevision = 0;
  tracker.lastStructuralHash = EMPTY_STATE_STRUCTURAL_HASH;
  tracker.cachedState = {};
  tracker.revisionSnapshots.set(0, {
    structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
    onlyServerMemoryAdditionsSince: true,
  });
  if (localFilePath === MEMORY_FILE_PATH) {
    ramDiskStateCache = {};
  }
  return {
    ok: true,
    action: 'COLD_START_EMPTY',
    restored: false,
    conflictIsolated: false,
    stateRevision: 0,
    structuralHash: EMPTY_STATE_STRUCTURAL_HASH,
    reason: 'COLD_START_NO_DATA',
  };
}

export function syncConfirmedStateToMemoryVault(
  rawStateBuffer: Buffer,
  sourceFilePath = MEMORY_FILE_PATH,
  options?: {
    customLocalAppData?: string;
    maxRetainedBackups?: number;
    expectedParentStructuralHash?: string | null;
    allowIntentionalFullClear?: boolean;
  }
): { ok: boolean; skipped?: boolean; reason: string; vaultFilePath?: string } {
  const tracker = getMemoryBackupTracker(sourceFilePath);
  if (tracker.vaultWriteLockedByConflict) {
    return {
      ok: false,
      skipped: true,
      reason: tracker.conflictReason || 'VAULT_LOCKED_BY_CONFLICT',
    };
  }

  const nextInsp = inspectRawMemoryFileBuffer(rawStateBuffer);
  if (!nextInsp.valid && !options?.allowIntentionalFullClear) {
    return {
      ok: false,
      skipped: true,
      reason: 'REFUSED_UNCONFIRMED_EMPTY_VAULT_OVERWRITE',
    };
  }

  const vaultDirRes = resolveVerifiedMemoryVaultDir(
    options?.customLocalAppData,
    true
  );
  if (!vaultDirRes.ok || !vaultDirRes.vaultFilePath || !vaultDirRes.vaultDir) {
    return {
      ok: false,
      skipped: false,
      reason: vaultDirRes.reason || 'VAULT_DIR_UNAVAILABLE',
    };
  }

  const vaultFilePath = vaultDirRes.vaultFilePath;
  const lockRes = acquireVaultCrossProcessLock(vaultDirRes.vaultDir);
  if (!lockRes.ok) {
    // Falha transitória de lock entre processos: não marca conflito permanente para permitir retentativa
    return {
      ok: false,
      skipped: true,
      vaultFilePath,
      reason: lockRes.reason,
    };
  }

  try {
    if (fs.existsSync(vaultFilePath)) {
      const vfStat = fs.lstatSync(vaultFilePath);
      if (vfStat.isSymbolicLink() || !vfStat.isFile()) {
        tracker.vaultWriteLockedByConflict = true;
        tracker.conflictReason = 'VAULT_FILE_SYMLINK_OR_INVALID';
        return {
          ok: false,
          skipped: false,
          reason: 'VAULT_FILE_SYMLINK_OR_INVALID',
        };
      }
      const existingVaultBuf = fs.readFileSync(vaultFilePath);
      if (existingVaultBuf.equals(rawStateBuffer)) {
        tracker.lastVaultSha256 = nextInsp.sha256 || null;
        tracker.lastVaultStructuralHash =
          nextInsp.structuralHash || EMPTY_STATE_STRUCTURAL_HASH;
        return {
          ok: true,
          skipped: true,
          vaultFilePath,
          reason: 'VAULT_ALREADY_IDENTICAL',
        };
      }
      const existingVaultInsp = inspectRawMemoryFileBuffer(existingVaultBuf);
      if (existingVaultInsp.valid) {
        // Verifica se o cofre não foi atualizado concorrentemente por outra instalação
        const expectedParent = options?.expectedParentStructuralHash;
        const nextStructHash = nextInsp.structuralHash;
        if (
          existingVaultInsp.structuralHash === nextStructHash &&
          !options?.allowIntentionalFullClear
        ) {
          // Apenas tick de remainingSeconds / updatedAt sem mudança estrutural -> evita escrita redundante no cofre!
          tracker.lastVaultStructuralHash = existingVaultInsp.structuralHash || null;
          return {
            ok: true,
            skipped: true,
            vaultFilePath,
            reason: 'VAULT_SKIPPED_TIMER_TICK_OR_IDENTICAL_STRUCTURE',
          };
        }

        const nextPayloadLineage = extractLineageHashesFromParsed(
          nextInsp.parsed
        );
        const knownInLineage =
          (expectedParent &&
            existingVaultInsp.structuralHash === expectedParent) ||
          (tracker.lastVaultStructuralHash &&
            existingVaultInsp.structuralHash ===
              tracker.lastVaultStructuralHash) ||
          (existingVaultInsp.structuralHash &&
            (tracker.lineageHashes.includes(existingVaultInsp.structuralHash) ||
              nextPayloadLineage.includes(existingVaultInsp.structuralHash)));

        if (!knownInLineage) {
          // Outra instalação modificou o cofre entretanto; isolar conflito e não sobrescrever!
          createVerifiedMemoryBackup(vaultFilePath, {
            customLocalAppData: options?.customLocalAppData,
            maxRetainedBackups: options?.maxRetainedBackups,
          });
          tracker.vaultWriteLockedByConflict = true;
          tracker.conflictReason = 'CONCURRENT_EXTERNAL_VAULT_MODIFICATION';
          console.warn(
            '[STARK OS] [AVISO] [DIAG] MEMORY_VAULT_CONFLICT_ISOLATED: o cofre foi modificado por outra instância; sincronização suspensa para evitar perda de dados.'
          );
          return {
            ok: false,
            skipped: false,
            vaultFilePath,
            reason: 'CONCURRENT_EXTERNAL_VAULT_MODIFICATION',
          };
        }

        // Garante backup V5-B3-B1 do estado anterior do cofre antes de o atualizar
        const vaultBackup = createVerifiedMemoryBackup(vaultFilePath, {
          customLocalAppData: options?.customLocalAppData,
          maxRetainedBackups: options?.maxRetainedBackups,
        });
        if (!vaultBackup.ok) {
          return {
            ok: false,
            skipped: false,
            vaultFilePath,
            reason: 'VAULT_PRE_WRITE_BACKUP_FAILED',
          };
        }
      }
    }

    const writeRes = atomicWriteVerifiedBufferToFile(
      rawStateBuffer,
      vaultFilePath,
      !options?.allowIntentionalFullClear
    );
    if (!writeRes.ok) {
      return {
        ok: false,
        skipped: false,
        vaultFilePath,
        reason: writeRes.reason,
      };
    }

    tracker.lastVaultSha256 = writeRes.sha256 || null;
    tracker.lastVaultStructuralHash =
      nextInsp.structuralHash || EMPTY_STATE_STRUCTURAL_HASH;
    return {
      ok: true,
      skipped: false,
      vaultFilePath,
      reason: 'VAULT_SYNCED_AND_VERIFIED',
    };
  } catch {
    return {
      ok: false,
      skipped: false,
      vaultFilePath,
      reason: 'VAULT_SYNC_EXCEPTION',
    };
  } finally {
    releaseVaultCrossProcessLock(lockRes.lockFilePath);
  }
}

export function getRamDiskState(
  targetMemoryFilePath = MEMORY_FILE_PATH,
  customLocalAppData?: string
): PersistedDiskState {
  const isDefault = targetMemoryFilePath === MEMORY_FILE_PATH;
  const tracker = getMemoryBackupTracker(targetMemoryFilePath);

  if (isDefault && ramDiskStateCache !== null) {
    return ramDiskStateCache;
  }
  if (!isDefault && tracker.cachedState !== null) {
    return tracker.cachedState;
  }
  if (!tracker.vaultInitialized) {
    initializeMemoryVaultAndDiskState(targetMemoryFilePath, {
      customLocalAppData,
    });
    if (isDefault && ramDiskStateCache !== null) {
      return ramDiskStateCache;
    }
    if (!isDefault && tracker.cachedState !== null) {
      return tracker.cachedState;
    }
  }
  if (!tracker.initialDone) {
    ensureInitialMemoryBackup(targetMemoryFilePath, customLocalAppData);
  }
  try {
    if (fs.existsSync(targetMemoryFilePath)) {
      const rawBuf = fs.readFileSync(targetMemoryFilePath);
      const parsed = JSON.parse(rawBuf.toString('utf-8'));
      const stateObj =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? sanitizeParsedStateObject(parsed as Record<string, unknown>)
          : {};
      const insp = inspectRawMemoryFileBuffer(rawBuf);
      if (insp.valid) {
        applyTrackerSnapshotFromValidInspection(tracker, insp);
      }
      tracker.cachedState = stateObj;
      if (isDefault) {
        ramDiskStateCache = stateObj;
      }
      return stateObj;
    }
  } catch {
    // Preserva cópia de segurança caso jarvis-memory.json esteja corrompido
    preserveCorruptDiagnosticCopy(
      targetMemoryFilePath,
      'jarvis-memory.corrupt'
    );
  }
  tracker.cachedState = {};
  if (isDefault) {
    ramDiskStateCache = {};
  }
  return tracker.cachedState;
}

/**
 * V2.2: Extrai exclusivamente os atalhos personalizados criados pelo utilizador no Jarvis
 * (id "custom-...") guardados no estado persistente do servidor e já validados contra
 * UNC, traversal, ADS, interpretadores e scripts perigosos.
 */
export function getAuthorizedCustomCatalogItems(): ScannedPcItem[] {
  const persisted = getRamDiskState();
  if (!Array.isArray(persisted.items)) return [];
  const out: ScannedPcItem[] = [];
  for (const raw of persisted.items) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as Record<string, unknown>;
    const id = String(it.id || '').trim();
    if (!id.startsWith('custom-')) continue;
    const name = String(it.name || '').trim();
    const targetPath = String(it.targetPath || '').trim();
    if (!name || !targetPath) continue;
    if (!isSafePersistedCustomItemPath(targetPath)) continue;
    const rawCat = String(it.category || 'app').toLowerCase();
    const category: 'app' | 'game' | 'folder' =
      rawCat === 'game' || rawCat === 'folder' ? rawCat : 'app';
    const rawArgs = Array.isArray(it.launchArgs)
      ? it.launchArgs
          .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
          .slice(0, 12)
      : undefined;
    out.push({
      id,
      name,
      category,
      targetPath,
      source: 'user-custom',
      normalizedName: normalizeText(name),
      ...(rawArgs && rawArgs.length > 0 ? { launchArgs: rawArgs } : {}),
    });
  }
  return out;
}

registerAuthorizedCustomCatalogProvider(getAuthorizedCustomCatalogItems);

export function saveMemoryStateFileWithVerifiedBackup(
  sanitizedState: PersistedDiskState,
  targetMemoryFilePath = MEMORY_FILE_PATH,
  options?: {
    customLocalAppData?: string;
    maxRetainedBackups?: number;
    allowIntentionalFullClear?: boolean;
    isServerSideAdditiveMemory?: boolean;
    syncVault?: boolean;
  }
): {
  ok: boolean;
  reason: string;
  stateRevision?: number;
  structuralHash?: string;
  backupResult?: MemoryBackupOperationResult;
  vaultResult?: { ok: boolean; skipped?: boolean; reason: string; vaultFilePath?: string };
} {
  const tracker = getMemoryBackupTracker(targetMemoryFilePath);
  const previousStructuralHash = tracker.lastStructuralHash;
  const candidateStructHash = computeMemoryStructuralFingerprint(
    sanitizedState as unknown as Record<string, unknown>
  );

  let existingInsp: RawMemoryBufferInspection | null = null;
  let existingRawBuf: Buffer | null = null;
  let backupResult: MemoryBackupOperationResult | undefined;

  try {
    if (fs.existsSync(targetMemoryFilePath)) {
      const targetStat = fs.lstatSync(targetMemoryFilePath);
      if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
        console.warn(
          '[STARK OS] [AVISO] Caminho de jarvis-memory.json inválido (symlink ou diretório); gravação cancelada.'
        );
        return { ok: false, reason: 'TARGET_SYMLINK_OR_NOT_FILE' };
      }
      existingRawBuf = fs.readFileSync(targetMemoryFilePath);
      existingInsp = inspectRawMemoryFileBuffer(existingRawBuf);
    }
  } catch {
    console.warn(
      '[STARK OS] [AVISO] Erro ao inspecionar jarvis-memory.json antes da gravação; substituição suspensa por segurança.'
    );
    return { ok: false, reason: 'PRE_WRITE_INSPECTION_ERROR' };
  }

  // Verifica se o novo estado tem dados válidos ou se é uma limpeza intencional explícita
  const probeSerialized = Buffer.from(
    JSON.stringify(sanitizedState, null, 2),
    'utf-8'
  );
  const probeInsp = inspectRawMemoryFileBuffer(probeSerialized);
  if (!probeInsp.valid && !options?.allowIntentionalFullClear) {
    if (existingInsp?.valid) {
      // Impede que um estado vazio não confirmado apague um ficheiro local válido!
      return {
        ok: false,
        reason: 'REFUSED_UNCONFIRMED_EMPTY_OVERWRITE',
      };
    }
  }

  const diskStructHash = existingInsp?.valid
    ? existingInsp.structuralHash || null
    : null;
  const isStructuralChange =
    diskStructHash === null
      ? probeInsp.valid || Boolean(options?.allowIntentionalFullClear)
      : candidateStructHash !== diskStructHash;

  // Atualiza revisão e linhagem apenas em alterações estruturais reais (ignora ticks de 1s de temporizadores)
  let nextRevision = Math.max(1, tracker.stateRevision || 1);
  const nextLineage = [...tracker.lineageHashes];
  if (isStructuralChange) {
    if (tracker.stateRevision >= 1 || diskStructHash !== null) {
      nextRevision = Math.max(
        tracker.stateRevision + 1,
        extractStateRevisionFromParsed(existingInsp?.parsed, 1) + 1
      );
    } else {
      nextRevision = 1;
    }
    const parentHash = diskStructHash || previousStructuralHash;
    if (
      parentHash &&
      parentHash !== EMPTY_STATE_STRUCTURAL_HASH &&
      !nextLineage.includes(parentHash)
    ) {
      nextLineage.push(parentHash);
    }
  }
  const boundedLineage = nextLineage.slice(-MEMORY_LINEAGE_MAX_HASHES);

  const enrichedState: PersistedDiskState = {
    ...sanitizedState,
    stateRevision: nextRevision,
    structuralHash: probeInsp.valid
      ? candidateStructHash
      : EMPTY_STATE_STRUCTURAL_HASH,
    lineageHashes: boundedLineage,
  };

  const serialized = JSON.stringify(enrichedState, null, 2);
  const nextBuf = Buffer.from(serialized, 'utf-8');

  if (existingInsp?.valid && existingRawBuf) {
    const needsPreWriteBackup =
      !tracker.initialDone ||
      tracker.lastStructuralHash === null ||
      existingInsp.structuralHash !== tracker.lastStructuralHash ||
      isStructuralChange;

    if (needsPreWriteBackup) {
      backupResult = createVerifiedMemoryBackup(targetMemoryFilePath, {
        customLocalAppData: options?.customLocalAppData,
        maxRetainedBackups: options?.maxRetainedBackups,
      });
      if (!backupResult.ok && !existingRawBuf.equals(nextBuf)) {
        console.warn(
          `[STARK OS] [AVISO] Backup pré-gravação falhou (motivo=${backupResult.reason}); substituição de jarvis-memory.json suspensa para preservar o ficheiro original intacto.`
        );
        return {
          ok: false,
          reason: 'PRE_WRITE_BACKUP_FAILED_ABORTED',
          backupResult,
        };
      }
    }
  }

  const localWriteRes = atomicWriteVerifiedBufferToFile(
    nextBuf,
    targetMemoryFilePath,
    !options?.allowIntentionalFullClear && probeInsp.valid
  );
  if (!localWriteRes.ok) {
    console.warn(
      '[STARK OS] [AVISO] Falha ao gravar jarvis-memory.json no disco; ficheiro anterior preservado.'
    );
    return {
      ok: false,
      reason: 'LOCAL_ATOMIC_WRITE_FAILED',
      backupResult,
    };
  }

  if (!tracker.initialDone && probeInsp.valid) {
    ensureInitialMemoryBackup(
      targetMemoryFilePath,
      options?.customLocalAppData
    );
  }

  const finalStructHash = probeInsp.valid
    ? candidateStructHash
    : EMPTY_STATE_STRUCTURAL_HASH;

  const currentMemoryRuleKeys = extractNormalizedMemoryRuleKeys(
    enrichedState.memories
  );

  if (isStructuralChange) {
    if (!options?.isServerSideAdditiveMemory) {
      for (const snap of tracker.revisionSnapshots.values()) {
        snap.onlyServerMemoryAdditionsSince = false;
      }
    }
    tracker.revisionSnapshots.set(nextRevision, {
      structuralHash: finalStructHash,
      onlyServerMemoryAdditionsSince: true,
      snapshotMemoryRuleKeys: currentMemoryRuleKeys,
    });
  } else if (!tracker.revisionSnapshots.has(nextRevision)) {
    tracker.revisionSnapshots.set(nextRevision, {
      structuralHash: finalStructHash,
      onlyServerMemoryAdditionsSince: true,
      snapshotMemoryRuleKeys: currentMemoryRuleKeys,
    });
  }

  tracker.stateRevision = nextRevision;
  tracker.lastSha256 = localWriteRes.sha256 || null;
  tracker.lastStructuralHash = finalStructHash;
  tracker.lineageHashes = boundedLineage;
  tracker.cachedState = enrichedState;
  if (targetMemoryFilePath === MEMORY_FILE_PATH) {
    ramDiskStateCache = enrichedState;
  }

  let vaultResult:
    | { ok: boolean; skipped?: boolean; reason: string; vaultFilePath?: string }
    | undefined;
  const shouldSyncVault = options?.syncVault !== false;
  const isVaultOutOfSync =
    !tracker.lastVaultStructuralHash ||
    tracker.lastVaultStructuralHash !== finalStructHash;

  if (shouldSyncVault && (isStructuralChange || isVaultOutOfSync)) {
    vaultResult = syncConfirmedStateToMemoryVault(
      nextBuf,
      targetMemoryFilePath,
      {
        customLocalAppData: options?.customLocalAppData,
        maxRetainedBackups: options?.maxRetainedBackups,
        expectedParentStructuralHash:
          diskStructHash || previousStructuralHash || null,
        allowIntentionalFullClear: options?.allowIntentionalFullClear,
      }
    );
  } else if (shouldSyncVault && !isStructuralChange) {
    vaultResult = {
      ok: true,
      skipped: true,
      reason: 'VAULT_SKIPPED_TIMER_TICK',
    };
  }

  return {
    ok: true,
    reason: 'SAVED',
    stateRevision: nextRevision,
    structuralHash: finalStructHash,
    backupResult,
    vaultResult,
  };
}

export function updateRamAndSaveDiskState(
  nextState: PersistedDiskState,
  options?: {
    targetMemoryFilePath?: string;
    customLocalAppData?: string;
    allowIntentionalFullClear?: boolean;
    isServerSideAdditiveMemory?: boolean;
  }
): ReturnType<typeof saveMemoryStateFileWithVerifiedBackup> {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const sanitizedPrefs =
    nextState.preferences !== undefined && nextState.preferences !== null
      ? sanitizePersistedPreferences(nextState.preferences)
      : undefined;
  const sanitizedState: PersistedDiskState = {
    updatedAt: nextState.updatedAt || new Date().toISOString(),
    memories: Array.isArray(nextState.memories)
      ? sanitizePersistedMemories(nextState.memories)
      : undefined,
    tasks: Array.isArray(nextState.tasks)
      ? sanitizePersistedTasks(nextState.tasks)
      : undefined,
    items: Array.isArray(nextState.items)
      ? sanitizePersistedCatalogItems(nextState.items)
      : undefined,
    timers: Array.isArray(nextState.timers)
      ? sanitizePersistedTimers(nextState.timers)
      : undefined,
    ...(sanitizedPrefs !== undefined ? { preferences: sanitizedPrefs } : {}),
  };
  return saveMemoryStateFileWithVerifiedBackup(sanitizedState, targetPath, {
    customLocalAppData: options?.customLocalAppData,
    allowIntentionalFullClear: options?.allowIntentionalFullClear,
    isServerSideAdditiveMemory: options?.isServerSideAdditiveMemory,
  });
}

export function persistNewMemoryRuleOnServer(
  categoria: string,
  fatoOuRegra: string,
  options?: {
    targetMemoryFilePath?: string;
    customLocalAppData?: string;
  }
): { id: string; categoria: string; fatoOuRegra: string; learnedAt: string } {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const cleanRule = fatoOuRegra.trim();
  const cleanCat = (categoria || 'perfil_usuario').trim();
  const existing = getRamDiskState(targetPath, options?.customLocalAppData);
  const prevList = Array.isArray(existing.memories) ? existing.memories : [];
  const normNew = cleanRule
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const isNewAntiChefe = /chefe/.test(normNew);

  const filteredPrev = prevList.filter((m) => {
    const r = String(m?.fatoOuRegra || '').trim();
    if (!r || isLegacyFactoryChefeRule(r)) return false;
    const nr = r
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (nr === normNew) return false;
    // Se a nova regra fala sobre "chefe", substitui regras antigas sobre "chefe" para nunca haver contradição
    if (isNewAntiChefe && /\bchefe\b/.test(nr)) return false;
    return true;
  });

  const newMem = {
    id: `mem-${Date.now()}`,
    categoria: cleanCat,
    fatoOuRegra: cleanRule,
    learnedAt: new Date().toTimeString().slice(0, 5),
  };

  updateRamAndSaveDiskState(
    {
      ...existing,
      updatedAt: new Date().toISOString(),
      memories: [newMem, ...filteredPrev],
    },
    {
      targetMemoryFilePath: targetPath,
      customLocalAppData: options?.customLocalAppData,
      isServerSideAdditiveMemory: true,
    }
  );

  return newMem;
}

export function rotateServerHydrationInstance(
  targetMemoryFilePath = MEMORY_FILE_PATH,
  customLocalAppData?: string
): { instanceId: string; stateRevision: number } {
  activeServerHydrationInstanceId = crypto.randomBytes(12).toString('hex');
  activeServerHydrationHmacSecret = crypto.randomBytes(32);
  const key = path.resolve(targetMemoryFilePath);
  memoryBackupTrackerByPath.delete(key);
  if (targetMemoryFilePath === MEMORY_FILE_PATH) {
    ramDiskStateCache = null;
  }
  const initRes = initializeMemoryVaultAndDiskState(targetMemoryFilePath, {
    customLocalAppData,
  });
  return {
    instanceId: activeServerHydrationInstanceId,
    stateRevision: initRes.stateRevision,
  };
}

export function buildGetJarvisStateResponse(options?: {
  targetMemoryFilePath?: string;
  customLocalAppData?: string;
}): {
  ok: true;
  stateRevision: number;
  structuralHash: string;
  hydrationToken: string;
  conflictIsolated: boolean;
  memories: PersistedDiskState['memories'] | null;
  tasks: unknown[] | null;
  items: unknown[] | null;
  timers: unknown[] | null;
  preferences: PersistedUserPreferences | null;
} {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const cached = getRamDiskState(targetPath, options?.customLocalAppData);
  const tracker = getMemoryBackupTracker(targetPath);
  const structHash =
    tracker.lastStructuralHash ||
    (cached && Object.keys(cached).length > 0
      ? computeMemoryStructuralFingerprint(
          cached as unknown as Record<string, unknown>
        )
      : EMPTY_STATE_STRUCTURAL_HASH);
  const rev = tracker.stateRevision;
  const hydrationToken = issueStateHydrationToken(rev, structHash);

  if (!tracker.revisionSnapshots.has(rev)) {
    tracker.revisionSnapshots.set(rev, {
      structuralHash: structHash,
      onlyServerMemoryAdditionsSince: true,
      snapshotMemoryRuleKeys: extractNormalizedMemoryRuleKeys(cached.memories),
    });
  }

  return {
    ok: true,
    stateRevision: rev,
    structuralHash: structHash,
    hydrationToken,
    conflictIsolated: tracker.vaultWriteLockedByConflict,
    memories: cached.memories ?? null,
    tasks: cached.tasks ?? null,
    items: cached.items ?? null,
    timers: cached.timers ?? null,
    preferences: cached.preferences ?? null,
  };
}

export function processPostJarvisStateRequest(
  body: Record<string, unknown> | null | undefined,
  options?: {
    targetMemoryFilePath?: string;
    customLocalAppData?: string;
  }
): { statusCode: number; payload: Record<string, unknown> } {
  const targetPath = options?.targetMemoryFilePath || MEMORY_FILE_PATH;
  const existing = getRamDiskState(targetPath, options?.customLocalAppData);
  const tracker = getMemoryBackupTracker(targetPath);
  const currentServerRevision = tracker.stateRevision;

  const buildConflictResponse = (reason: string) => {
    const currentState = buildGetJarvisStateResponse(options);
    return {
      statusCode: 409,
      payload: {
        ok: false,
        conflict: true,
        reason,
        serverRevision: currentState.stateRevision,
        currentState,
      },
    };
  };

  if (!body || typeof body !== 'object') {
    return buildConflictResponse('INVALID_REQUEST_BODY');
  }

  const {
    memories,
    tasks,
    items,
    timers,
    preferences,
    migratingLocalPreferences,
    replaceMemories,
    hydrationToken,
    baseRevision,
    clientHydrated,
    confirmEmptyCollections,
  } = body as {
    memories?: unknown[];
    tasks?: unknown[];
    items?: unknown[];
    timers?: unknown[];
    preferences?: unknown;
    migratingLocalPreferences?: boolean;
    replaceMemories?: boolean;
    hydrationToken?: unknown;
    baseRevision?: unknown;
    clientHydrated?: unknown;
    confirmEmptyCollections?: {
      tasks?: boolean;
      timers?: boolean;
      customItems?: boolean;
      memories?: boolean;
    };
  };

  if (
    preferences !== undefined &&
    preferences !== null &&
    (typeof preferences !== 'object' || Array.isArray(preferences))
  ) {
    return buildConflictResponse('INVALID_PREFERENCES_PAYLOAD');
  }

  // 1. Validar prova criptográfica de hidratação (hydrationToken HMAC-SHA256 + clientHydrated)
  const tokenCheck = verifyStateHydrationToken(hydrationToken);
  if (!tokenCheck.valid || clientHydrated !== true) {
    return buildConflictResponse(
      tokenCheck.valid ? 'CLIENT_NOT_HYDRATED' : tokenCheck.reason
    );
  }

  const clientBaseRev =
    typeof baseRevision === 'number' && Number.isInteger(baseRevision)
      ? baseRevision
      : tokenCheck.revision ?? -1;

  if (clientBaseRev !== tokenCheck.revision) {
    return buildConflictResponse('BASE_REVISION_TOKEN_MISMATCH');
  }

  // 2. Comparação condicional de revisão (proteção contra duas janelas / sessões desatualizadas)
  // B3-DEF-05: Se o servidor apenas adicionou memórias evolutivas de voz após clientBaseRev,
  // permite o fast-forward seguro (mesmo quando replaceMemories === true), preservando as novas
  // memórias adicionadas por voz no servidor e aplicando as eliminações intencionais sobre as antigas.
  let baseSnapshotMemoryRuleKeySet: Set<string> | null = null;
  if (clientBaseRev !== currentServerRevision) {
    const baseSnap = tracker.revisionSnapshots.get(clientBaseRev);
    const canFastForwardAdditiveServerMemory =
      clientBaseRev < currentServerRevision &&
      Boolean(baseSnap?.onlyServerMemoryAdditionsSince);

    if (!canFastForwardAdditiveServerMemory) {
      return buildConflictResponse('STATE_REVISION_CONFLICT');
    }
    baseSnapshotMemoryRuleKeySet = new Set(
      baseSnap?.snapshotMemoryRuleKeys || []
    );
  }

  // 3. Proteção explícita entre Caso C (arrays vazios não confirmados) e Caso D (eliminação intencional)
  const existingTasks = Array.isArray(existing.tasks) ? existing.tasks : [];
  const existingTimers = Array.isArray(existing.timers) ? existing.timers : [];
  const existingMemories = Array.isArray(existing.memories)
    ? existing.memories
    : [];
  const existingItems = Array.isArray(existing.items) ? existing.items : [];
  const existingCustomItems = existingItems.filter(
    (it) =>
      it &&
      typeof it === 'object' &&
      String((it as Record<string, unknown>).id || '').startsWith('custom-')
  );

  if (
    Array.isArray(tasks) &&
    tasks.length === 0 &&
    existingTasks.length > 0 &&
    confirmEmptyCollections?.tasks !== true
  ) {
    return buildConflictResponse('UNCONFIRMED_EMPTY_TASKS_REJECTED');
  }

  if (
    Array.isArray(timers) &&
    timers.length === 0 &&
    existingTimers.length > 0 &&
    confirmEmptyCollections?.timers !== true
  ) {
    return buildConflictResponse('UNCONFIRMED_EMPTY_TIMERS_REJECTED');
  }

  if (
    replaceMemories &&
    Array.isArray(memories) &&
    memories.length === 0 &&
    existingMemories.length > 0 &&
    confirmEmptyCollections?.memories !== true
  ) {
    return buildConflictResponse('UNCONFIRMED_EMPTY_MEMORIES_REJECTED');
  }

  // 4. Fusão segura de memórias (preserva memórias de voz e texto, exceto eliminação intencional confirmada)
  let mergedMemList = [...existingMemories];
  if (Array.isArray(memories)) {
    if (replaceMemories) {
      const sanitizedClientMemories = sanitizePersistedMemories(memories);
      if (baseSnapshotMemoryRuleKeySet) {
        const serverAddedAfterClientBase = existingMemories.filter((m) => {
          const rKey = String(m?.fatoOuRegra || '')
            .trim()
            .toLowerCase();
          return rKey && !baseSnapshotMemoryRuleKeySet!.has(rKey);
        });
        const clientSeen = new Set(
          sanitizedClientMemories.map((m) =>
            String(m?.fatoOuRegra || '')
              .trim()
              .toLowerCase()
          )
        );
        const preservedServerAdded = serverAddedAfterClientBase.filter((m) => {
          const rKey = String(m?.fatoOuRegra || '')
            .trim()
            .toLowerCase();
          return rKey && !clientSeen.has(rKey);
        });
        mergedMemList = [...preservedServerAdded, ...sanitizedClientMemories];
      } else {
        mergedMemList = sanitizedClientMemories;
      }
    } else {
      const seen = new Set(
        mergedMemList.map((m) =>
          String(m?.fatoOuRegra || '')
            .trim()
            .toLowerCase()
        )
      );
      for (const rawClientMem of memories) {
        if (!rawClientMem || typeof rawClientMem !== 'object') continue;
        const clientMem = rawClientMem as {
          id?: string;
          categoria?: string;
          fatoOuRegra?: string;
          learnedAt?: string;
        };
        const r = String(clientMem?.fatoOuRegra || '').trim();
        if (!r || isLegacyFactoryChefeRule(r)) continue;
        const key = r.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          mergedMemList.push(clientMem);
        }
      }
    }
  }

  // 5. Preservação de atalhos personalizados (custom-*)
  let nextItemsList: unknown[] | undefined = existing.items;
  if (Array.isArray(items)) {
    const incomingCustom = items.filter(
      (it) =>
        it &&
        typeof it === 'object' &&
        String((it as Record<string, unknown>).id || '').startsWith('custom-')
    );
    if (
      incomingCustom.length === 0 &&
      existingCustomItems.length > 0 &&
      confirmEmptyCollections?.customItems !== true
    ) {
      // Preserva atalhos custom-* existentes caso o catálogo enviado ainda não os inclua
      nextItemsList = [...existingCustomItems, ...items];
    } else {
      nextItemsList = items;
    }
  }

  const nextTasksList = Array.isArray(tasks) ? tasks : existing.tasks;
  const nextTimersList = Array.isArray(timers) ? timers : existing.timers;

  // 6. Persistência e migração segura de preferências não secretas (V5-B3-C)
  let nextPreferences: PersistedUserPreferences | undefined =
    existing.preferences;
  if (preferences !== undefined && preferences !== null) {
    if (migratingLocalPreferences === true && existing.preferences !== undefined) {
      // Não sobrescreve preferências já confirmadas no servidor com uma migração tardia de localStorage
      nextPreferences = existing.preferences;
    } else {
      nextPreferences = sanitizePersistedPreferences(
        preferences,
        existing.preferences
      );
    }
  }

  const isIntentionalFullClear =
    mergedMemList.length === 0 &&
    (!Array.isArray(nextTasksList) || nextTasksList.length === 0) &&
    (!Array.isArray(nextTimersList) || nextTimersList.length === 0) &&
    (!Array.isArray(nextItemsList) ||
      sanitizePersistedCatalogItems(nextItemsList).length === 0) &&
    (confirmEmptyCollections?.tasks === true ||
      confirmEmptyCollections?.timers === true ||
      confirmEmptyCollections?.memories === true ||
      confirmEmptyCollections?.customItems === true ||
      Boolean(replaceMemories));

  const payload: PersistedDiskState = {
    updatedAt: new Date().toISOString(),
    memories: mergedMemList,
    tasks: nextTasksList,
    items: nextItemsList,
    timers: nextTimersList,
    ...(nextPreferences !== undefined ? { preferences: nextPreferences } : {}),
  };

  const saveRes = updateRamAndSaveDiskState(payload, {
    targetMemoryFilePath: targetPath,
    customLocalAppData: options?.customLocalAppData,
    allowIntentionalFullClear: isIntentionalFullClear,
  });

  if (!saveRes.ok) {
    return {
      statusCode: 500,
      payload: {
        ok: false,
        reason: saveRes.reason,
      },
    };
  }

  const updatedState = buildGetJarvisStateResponse(options);
  return {
    statusCode: 200,
    payload: {
      ok: true,
      stateRevision: updatedState.stateRevision,
      structuralHash: updatedState.structuralHash,
      hydrationToken: updatedState.hydrationToken,
      memories: updatedState.memories ?? [],
      preferences: updatedState.preferences ?? null,
    },
  };
}

export function collectAllMemoryRulesText(
  extraMemories?: Array<{ fatoOuRegra?: string }>
): string[] {
  // A memória persistida no servidor é a fonte autoritativa. A memória
  // local do cliente só complementa o que ainda não foi gravado no servidor.
  const collected: Array<{ fatoOuRegra: string }> = [];
  const diskCached = getRamDiskState();
  if (Array.isArray(diskCached?.memories)) {
    for (const m of diskCached.memories) {
      if (m?.fatoOuRegra && !isLegacyFactoryChefeRule(m.fatoOuRegra)) {
        collected.push({ fatoOuRegra: String(m.fatoOuRegra) });
      }
    }
  }
  if (Array.isArray(extraMemories)) {
    for (const m of extraMemories) {
      if (m?.fatoOuRegra && !isLegacyFactoryChefeRule(m.fatoOuRegra)) {
        collected.push({ fatoOuRegra: String(m.fatoOuRegra) });
      }
    }
  }
  const effective = getEffectiveUserTreatmentMemory(collected);
  const output: string[] = [];
  const seen = new Set<string>();
  for (const item of collected) {
    const rule = item.fatoOuRegra;
    // Apenas a preferência de tratamento mais recente é efetiva; as entradas
    // antigas continuam guardadas e visíveis na memória, sem instruir o Gemini.
    if (effective && isUserTreatmentMemoryRule(rule) && rule !== effective.rule) continue;
    const key = rule.trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      output.push(rule);
    }
  }
  return output;
}

export function extractPreferredUserName(
  extraMemories?: Array<{ fatoOuRegra?: string }>
): string {
  const rules = collectAllMemoryRulesText(extraMemories);
  return getEffectiveUserTreatmentMemory(rules.map((fatoOuRegra) => ({ fatoOuRegra })))?.preferredName || '';
}

// Lê as memórias diretamente da RAM (0ms, zero I/O de disco durante a corrida!)
export function shouldAvoidCallingChefe(
  extraMemories?: Array<{ fatoOuRegra?: string }>
): boolean {
  try {
    const rules = collectAllMemoryRulesText(extraMemories);
    if (rules.length === 0) return false;
    const combined = rules
      .join(' | ')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    // Reconhece tanto 1ª pessoa ("não me chames de chefe") quanto 3ª pessoa gerada pela IA ("evitar chamar o utilizador de chefe", "proibido usar chefe", "sem tratar por chefe")
    if (
      /(?:nao|nunca|jamais|evit(?:e|ar|ando)|par(?:e|ar|ou)|deix(?:e|ar)\s+de|sem|proibid[oa])[^|.;]{0,45}\bchefe\b/.test(
        combined
      ) ||
      /\bchefe\b[^|.;]{0,35}(?:proibid[oa]|banid[oa]|nunca|nao\s+usar|evitar)/.test(
        combined
      )
    ) {
      return true;
    }

    // Se o utilizador definiu um nome preferido explícito (ex: "chama-me Júnior"), evita "chefe" automaticamente
    if (extractPreferredUserName(extraMemories)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function sanitizeChefeByMemory(
  text: string,
  extraMemories?: Array<{ fatoOuRegra?: string }>
): string {
  if (!shouldAvoidCallingChefe(extraMemories)) return text;
  const preferredName = extractPreferredUserName(extraMemories);
  if (preferredName) {
    return text
      .replace(/^chefe,\s*/i, `${preferredName}, `)
      .replace(/,\s*chefe([!?.])/gi, `, ${preferredName}$1`)
      .replace(/,\s*chefe,\s*/gi, `, ${preferredName}, `)
      .replace(/\s+chefe([!?.])/gi, ` ${preferredName}$1`)
      .trim();
  }
  return text
    .replace(/^chefe[,!\s]+/i, '')
    .replace(/,\s*chefe([!?.])/gi, '$1')
    .replace(/,\s*chefe,\s*/gi, ', ')
    .replace(/\s+chefe([!?.])/gi, '$1')
    .replace(/\bchefe,\s*/gi, '')
    .replace(/^([a-záéíóúâêôãõç])/, (m) => m.toUpperCase())
    .trim();
}

registerHardwareSpokenReplySanitizer(sanitizeChefeByMemory);
registerVoiceCatalogSpokenReplySanitizer(sanitizeChefeByMemory);
