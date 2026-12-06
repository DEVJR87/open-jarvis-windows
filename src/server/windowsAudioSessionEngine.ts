import { execFile } from 'child_process';
import { deflateRawSync } from 'zlib';

// ============================================================================
// J.A.R.V.I.S. / STARK OS — V6-B3
// FASE 11B.1 & FASE 11B.3 — WINDOWS AUDIO SESSION ENGINE (QUERY & INDIVIDUAL CONTROL)
// ============================================================================
// Módulo de consulta e controlo individual de sessões de áudio por aplicação
// via Windows Core Audio (IMMDeviceEnumerator, IMMDeviceCollection, IMMDevice,
// IPropertyStore, IAudioSessionManager2, IAudioSessionEnumerator,
// IAudioSessionControl2, ISimpleAudioVolume).
//
// GARANTIAS DE SEGURANÇA (FASE 11B.1 & FASE 11B.3):
// - Controlo estritamente individual por sessão (ISimpleAudioVolume), nunca
//   invocando IAudioEndpointVolume nem alterando o volume global do Windows.
// - Proteção fail-closed contra sessões partilhadas cross-process
//   (exigindo IAudioSessionControl2::GetProcessId == S_OK e rejeitando
//   AUDCLNT_S_NO_SINGLE_PROCESS).
// - Ciclo de vida contínuo de handle nativo (PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE)
//   com verificação anti-TOCTOU (WaitForSingleObject == WAIT_TIMEOUT, FILETIME creationTime,
//   GetProcessId == S_OK e caminho/identidade Authenticode) antes e depois da operação.
// - Read-after-write obrigatório após SetMasterVolume / SetMute.
// - Nenhuma interpolação de strings do utilizador em PowerShell.
// - Nenhum ficheiro temporário criado em disco (usa exclusivamente -EncodedCommand).
// ============================================================================

export type AuthorizedAudioAppTargetId =
  | 'discord'
  | 'spotify'
  | 'edge'
  | 'chrome'
  | 'firefox'
  | 'brave'
  | 'opera'
  | 'vlc'
  | 'obs';

export type WindowsAudioSessionState = 'Active' | 'Inactive' | 'Expired';

export type WindowsValidAudioSessionState = 'Active' | 'Inactive';

export type WindowsAudioSessionQueryStatus =
  | 'OK'
  | 'APP_NOT_RUNNING'
  | 'NO_AUDIO_SESSION'
  | 'TARGET_NOT_AUTHORIZED'
  | 'PLATFORM_NOT_SUPPORTED'
  | 'EXECUTION_ERROR';

export type WindowsAudioSessionControlAction =
  | 'set_volume'
  | 'set_mute';

export type WindowsAudioSessionControlStatus =
  | 'APPLIED_ALL'
  | 'APPLIED_PARTIAL'
  | 'CONTROL_WRITE_FAILED'
  | 'CONTROL_VERIFICATION_FAILED'
  | 'SHARED_SESSION_NOT_CONTROLLABLE'
  | 'APP_NOT_RUNNING'
  | 'NO_AUDIO_SESSION'
  | 'TARGET_NOT_AUTHORIZED'
  | 'INVALID_VOLUME_LEVEL'
  | 'PLATFORM_NOT_SUPPORTED'
  | 'EXECUTION_ERROR'
  | 'PROCESS_TERMINATED_DURING_OPERATION'
  | 'PID_IDENTITY_MISMATCH';

export type WindowsAudioQueryScope =
  | 'all_active_render_endpoints'
  | 'default_multimedia_render_endpoint';

export type WindowsAudioErrorCode =
  | 'TARGET_NOT_IN_ALLOWLIST'
  | 'PLATFORM_NOT_WIN32_X64'
  | 'TIMEOUT'
  | 'POWERSHELL_EXEC_ERROR'
  | 'COM_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_PAYLOAD_SCHEMA';

export type WindowsAudioControlErrorCode =
  | WindowsAudioErrorCode
  | 'INVALID_VOLUME_PERCENT'
  | 'INVALID_MUTE_VALUE'
  | 'CROSS_PROCESS_SHARED_SESSION'
  | 'SYSTEM_SESSION_CLASSIFICATION_FAILED'
  | 'COM_INITIAL_READ_FAILED'
  | 'COM_SET_VOLUME_FAILED'
  | 'COM_SET_MUTE_FAILED'
  | 'COM_READBACK_FAILED'
  | 'READBACK_VALUE_MISMATCH'
  | 'PROCESS_TERMINATED_DURING_OPERATION'
  | 'PID_IDENTITY_MISMATCH'
  | 'PARTIAL_SESSION_UPDATE_FAILURE';

export interface AuthorizedAudioAppAllowlistEntry {
  readonly targetId: AuthorizedAudioAppTargetId;
  readonly displayName: string;
  readonly executables: readonly string[];
  readonly aliases: readonly string[];
}

export interface WindowsAudioOutputDeviceInfo {
  deviceId: string;
  friendlyName: string;
  isDefaultMultimedia: boolean;
  isDefaultCommunications: boolean;
}

export type WindowsSessionVolumeScope = 'session_relative_to_endpoint';

export type WindowsQueryVolumeSemantics = 'individual_session_relative_volume';

export interface WindowsAppAudioSessionInfo {
  pid: number;
  processName: string;
  displayName: string;
  sessionIdentifier: string;
  sessionInstanceIdentifier: string;
  state: WindowsValidAudioSessionState;
  volumePercent: number;
  rawVolumeScalar: number;
  volumeScope: WindowsSessionVolumeScope;
  muted: boolean;
  outputDeviceId: string;
  outputDeviceName: string;
  isDefaultMultimediaDevice: boolean;
  isDefaultCommunicationsDevice: boolean;
}

export interface WindowsAudioSessionQueryDiagnostics {
  durationMs: number;
  inspectedDeviceCount: number;
  totalRawSessionsExamined: number;
  ignoredExpiredSessionCount: number;
  ignoredTerminatedPidSessionCount: number;
  ignoredSystemSessionCount: number;
  ignoredSystemSessionCheckFailureCount?: number;
  ignoredSharedCrossProcessSessionCount?: number;
  ignoredInvalidPidSessionCount?: number;
  comHresult?: string;
}

export interface WindowsAudioSessionQueryResult {
  status: WindowsAudioSessionQueryStatus;
  requestedTarget: string;
  resolvedTargetId: AuthorizedAudioAppTargetId | null;
  targetDisplayName: string | null;
  allowedExecutables: string[];
  isAppRunning: boolean;
  runningProcessIds: number[];
  queryScope: WindowsAudioQueryScope;
  volumeSemantics: WindowsQueryVolumeSemantics;
  inspectedOutputDevices: WindowsAudioOutputDeviceInfo[];
  sessions: WindowsAppAudioSessionInfo[];
  activeSessionCount: number;
  inactiveSessionCount: number;
  errorCode?: WindowsAudioErrorCode;
  errorMessage?: string;
  diagnostics: WindowsAudioSessionQueryDiagnostics;
}

export interface WindowsAudioSessionQueryOptions {
  timeoutMs?: number;
  queryScope?: WindowsAudioQueryScope;
}

export type WindowsAudioSessionControlFailureReason =
  | 'NONE'
  | 'COM_INITIAL_READ_FAILED'
  | 'COM_SET_VOLUME_FAILED'
  | 'COM_SET_MUTE_FAILED'
  | 'COM_READBACK_FAILED'
  | 'READBACK_VALUE_MISMATCH'
  | 'PROCESS_TERMINATED_DURING_OPERATION'
  | 'PID_IDENTITY_MISMATCH';

export interface WindowsAppAudioSessionControlInfo extends WindowsAppAudioSessionInfo {
  previousVolumePercent: number;
  previousRawVolumeScalar: number;
  previousMuted: boolean;
  applied: boolean;
  verified: boolean;
  failureReason: WindowsAudioSessionControlFailureReason;
  writeHresult?: string;
  readbackHresult?: string;
}

export interface WindowsAudioSessionControlDiagnostics {
  durationMs: number;
  inspectedDeviceCount: number;
  totalRawSessionsExamined: number;
  ignoredExpiredSessionCount: number;
  ignoredTerminatedPidSessionCount: number;
  ignoredSystemSessionCount: number;
  ignoredSystemSessionCheckFailureCount: number;
  ignoredSharedCrossProcessSessionCount: number;
  ignoredInvalidPidSessionCount: number;
  processTerminatedDuringOperationCount: number;
  pidIdentityMismatchCount: number;
  initialReadFailureCount: number;
  writeFailureCount: number;
  readbackFailureCount: number;
  readbackMismatchCount: number;
  comHresult?: string;
}

export interface WindowsAudioSessionControlResult {
  ok: boolean;
  action: WindowsAudioSessionControlAction;
  status: WindowsAudioSessionControlStatus;
  requestedTarget: string;
  resolvedTargetId: AuthorizedAudioAppTargetId | null;
  targetDisplayName: string | null;
  allowedExecutables: string[];
  requestedVolumePercent: number | null;
  requestedVolumeScalar: number | null;
  requestedMuted: boolean | null;
  isAppRunning: boolean;
  runningProcessIds: number[];
  queryScope: WindowsAudioQueryScope;
  volumeSemantics: WindowsQueryVolumeSemantics;
  inspectedOutputDevices: WindowsAudioOutputDeviceInfo[];
  sessions: WindowsAppAudioSessionControlInfo[];
  matchedSessionCount: number;
  appliedSessionCount: number;
  failedSessionCount: number;
  activeSessionCount: number;
  inactiveSessionCount: number;
  sharedCrossProcessSessionDetected: boolean;
  errorCode?: WindowsAudioControlErrorCode;
  errorMessage?: string;
  diagnostics: WindowsAudioSessionControlDiagnostics;
}

export interface WindowsAudioSessionControlOptions {
  timeoutMs?: number;
  queryScope?: WindowsAudioQueryScope;
}

export interface WindowsAudioSessionEngineTestMock {
  simulatePlatform?: NodeJS.Platform;
  simulateArch?: string;
  onExecutePowerShellEncoded?: (params: {
    script: string;
    encodedCommand: string;
    timeoutMs: number;
  }) =>
    | Promise<{
        err?: (Error & { killed?: boolean; code?: string | number }) | null;
        stdout?: string;
        stderr?: string;
        timedOut?: boolean;
      }>
    | {
        err?: (Error & { killed?: boolean; code?: string | number }) | null;
        stdout?: string;
        stderr?: string;
        timedOut?: boolean;
      };
}

let activeAudioEngineTestMock: WindowsAudioSessionEngineTestMock | null = null;

export function setWindowsAudioSessionEngineTestMock(
  mock: WindowsAudioSessionEngineTestMock | null
): void {
  activeAudioEngineTestMock = mock;
}

// ============================================================================
// 1. ALLOWLIST ESTÁTICA DE APLICAÇÕES AUTORIZADAS (FASE 11B.1)
// ============================================================================
export const WINDOWS_AUDIO_APP_ALLOWLIST: Readonly<
  Record<AuthorizedAudioAppTargetId, AuthorizedAudioAppAllowlistEntry>
> = Object.freeze({
  discord: Object.freeze({
    targetId: 'discord',
    displayName: 'Discord',
    executables: Object.freeze(['Discord.exe']),
    aliases: Object.freeze(['discord', 'app discord']),
  }),
  spotify: Object.freeze({
    targetId: 'spotify',
    displayName: 'Spotify',
    executables: Object.freeze(['Spotify.exe']),
    aliases: Object.freeze(['spotify', 'app spotify']),
  }),
  edge: Object.freeze({
    targetId: 'edge',
    displayName: 'Microsoft Edge',
    executables: Object.freeze(['msedge.exe']),
    aliases: Object.freeze(['edge', 'microsoft edge', 'ms edge']),
  }),
  chrome: Object.freeze({
    targetId: 'chrome',
    displayName: 'Google Chrome',
    executables: Object.freeze(['chrome.exe']),
    aliases: Object.freeze(['chrome', 'google chrome']),
  }),
  firefox: Object.freeze({
    targetId: 'firefox',
    displayName: 'Mozilla Firefox',
    executables: Object.freeze(['firefox.exe']),
    aliases: Object.freeze(['firefox', 'mozilla firefox']),
  }),
  brave: Object.freeze({
    targetId: 'brave',
    displayName: 'Brave',
    executables: Object.freeze(['brave.exe']),
    aliases: Object.freeze(['brave', 'brave browser']),
  }),
  opera: Object.freeze({
    targetId: 'opera',
    displayName: 'Opera',
    executables: Object.freeze(['opera.exe']),
    aliases: Object.freeze(['opera', 'opera browser']),
  }),
  vlc: Object.freeze({
    targetId: 'vlc',
    displayName: 'VLC Media Player',
    executables: Object.freeze(['vlc.exe']),
    aliases: Object.freeze(['vlc', 'vlc media player', 'vlc player']),
  }),
  obs: Object.freeze({
    targetId: 'obs',
    displayName: 'OBS Studio',
    executables: Object.freeze(['obs64.exe', 'obs32.exe']),
    aliases: Object.freeze(['obs', 'obs studio']),
  }),
});

export const DEFAULT_AUDIO_QUERY_TIMEOUT_MS = 5000;

export function getAuthorizedAudioAppAllowlist(): readonly AuthorizedAudioAppAllowlistEntry[] {
  return Object.values(WINDOWS_AUDIO_APP_ALLOWLIST);
}

function normalizeAudioTargetInput(rawTarget: string): string {
  return String(rawTarget || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve e valida estritamente o alvo contra a allowlist estática da Fase 11B.1.
 * Rejeita nomes de executáveis arbitrários (.exe), caminhos, metacaracteres,
 * aplicações fora da lista e jogos por texto livre.
 */
export function resolveAuthorizedAudioAppTarget(
  rawTarget: string
): AuthorizedAudioAppAllowlistEntry | null {
  if (typeof rawTarget !== 'string') return null;
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.length > 64) return null;

  // Bloquear qualquer tentativa de passar nomes de executáveis (.exe), caminhos,
  // flags ou metacaracteres de linha de comandos.
  if (
    /[\\/:;|$`&<>'"()*?[\]{}~!]/.test(trimmed) ||
    /\.(?:exe|lnk|url|bat|cmd|ps1|vbs|js|msi|com|scr)\b/i.test(trimmed)
  ) {
    return null;
  }

  const normalized = normalizeAudioTargetInput(trimmed);
  if (!normalized || !/^[a-z0-9 ]+$/.test(normalized)) {
    return null;
  }

  const directEntry =
    WINDOWS_AUDIO_APP_ALLOWLIST[normalized as AuthorizedAudioAppTargetId];
  if (directEntry) {
    return directEntry;
  }

  for (const entry of Object.values(WINDOWS_AUDIO_APP_ALLOWLIST)) {
    if (entry.aliases.includes(normalized)) {
      return entry;
    }
  }

  return null;
}

export function isAuthorizedAudioAppTarget(rawTarget: string): boolean {
  return resolveAuthorizedAudioAppTarget(rawTarget) !== null;
}

// ============================================================================
// 2. HELPERS PUROS DE PARSING E VALIDAÇÃO DE SESSÕES
// ============================================================================
export function parseRawAudioSessionState(
  rawState: unknown
): WindowsAudioSessionState | null {
  if (typeof rawState === 'number' && Number.isInteger(rawState)) {
    if (rawState === 0) return 'Inactive';
    if (rawState === 1) return 'Active';
    if (rawState === 2) return 'Expired';
    return null;
  }
  if (typeof rawState === 'string') {
    const clean = rawState.trim().toLowerCase();
    if (clean === 'active' || clean === '1') return 'Active';
    if (clean === 'inactive' || clean === '0') return 'Inactive';
    if (clean === 'expired' || clean === '2') return 'Expired';
  }
  return null;
}

export function normalizeVolumeScalarToPercent(
  rawScalar: unknown
): { volumePercent: number; rawVolumeScalar: number } | null {
  let num: number;
  if (typeof rawScalar === 'number') {
    num = rawScalar;
  } else if (typeof rawScalar === 'string' && rawScalar.trim() !== '') {
    num = Number(rawScalar);
  } else {
    return null;
  }

  if (!Number.isFinite(num)) {
    return null;
  }

  // Tolerar apenas deriva de vírgula flutuante residual de float32 (ex.: -0.0001 a 1.0001),
  // ou valores já expressos em percentagem se estritamente indicado; o Core Audio devolve [0.0, 1.0].
  if (num < -0.001 || num > 1.001) {
    return null;
  }

  const clamped = Math.min(1, Math.max(0, num));
  const volumePercent = Math.min(100, Math.max(0, Math.round(clamped * 100)));
  const rawVolumeScalar = Math.round(clamped * 10000) / 10000;
  return { volumePercent, rawVolumeScalar };
}

/**
 * Tolerância única e consistente de vírgula flutuante (float32 WASAPI) entre
 * o escalar solicitado [0.0, 1.0] e o escalar devolvido por GetMasterVolume:
 * 0.005 (meio ponto percentual), exigindo simultaneamente que o inteiro
 * arredondado (0..100) coincida exatamente com a percentagem solicitada.
 */
export const VOLUME_SCALAR_READBACK_TOLERANCE = 0.005;

export function validateRequestedAudioVolumePercent(
  rawVolumePercent: unknown
): { volumePercent: number; volumeScalar: number } | null {
  if (typeof rawVolumePercent !== 'number' || !Number.isFinite(rawVolumePercent)) {
    return null;
  }
  if (rawVolumePercent < 0 || rawVolumePercent > 100) {
    return null;
  }
  const volumePercent = Math.round(rawVolumePercent);
  const volumeScalar = Math.round((volumePercent / 100) * 10000) / 10000;
  return { volumePercent, volumeScalar };
}

export function isVolumeReadbackConfirmed(
  requestedVolumePercent: number,
  requestedVolumeScalar: number,
  readbackRawScalar: unknown
): boolean {
  const normalized = normalizeVolumeScalarToPercent(readbackRawScalar);
  if (!normalized) return false;
  if (normalized.volumePercent !== requestedVolumePercent) {
    return false;
  }
  return (
    Math.abs(normalized.rawVolumeScalar - requestedVolumeScalar) <=
    VOLUME_SCALAR_READBACK_TOLERANCE + 1e-6
  );
}

export const WIN32_WAIT_OBJECT_0 = 0x00000000;
export const WIN32_WAIT_ABANDONED = 0x00000080;
export const WIN32_WAIT_TIMEOUT = 0x00000102;
export const WIN32_WAIT_FAILED = 0xffffffff;
export const WIN32_STILL_ACTIVE = 259;

export const COM_HRESULT_S_OK = 0;
export const COM_HRESULT_S_FALSE = 1;
export const COM_HRESULT_E_FAIL = -2147467259; // 0x80004005 (int32 signed)

export type SystemSoundsSessionHresultClassification =
  | 'system_sounds_session'
  | 'normal_app_session'
  | 'check_failed';

/**
 * Avalia de forma fail-closed o HRESULT devolvido por
 * IAudioSessionControl2::IsSystemSoundsSession() (espelhando exatamente a lógica
 * nativa C# de AudioSessionInspector.RunOp):
 * - S_OK (0): sessão de sons do sistema -> ignorar ('system_sounds_session').
 * - S_FALSE (1): sessão normal de aplicação -> pode prosseguir para GetProcessId ('normal_app_session').
 * - Qualquer outro HRESULT (negativo como E_FAIL ou positivo inesperado != 0 e != 1):
 *   falha de identificação -> rejeitar a sessão sem invocar GetProcessId, SetMasterVolume ou SetMute ('check_failed').
 */
export function classifySystemSoundsSessionHresult(
  hresult: unknown
): SystemSoundsSessionHresultClassification {
  if (typeof hresult !== 'number' || !Number.isInteger(hresult)) {
    return 'check_failed';
  }
  if (hresult === COM_HRESULT_S_OK) {
    return 'system_sounds_session';
  }
  if (hresult === COM_HRESULT_S_FALSE) {
    return 'normal_app_session';
  }
  return 'check_failed';
}

/**
 * Avalia de forma fail-closed se um handle nativo de processo Windows permanece
 * ativo (espelhando exatamente a lógica nativa C# de AudioSessionInspector.IsProcAlive):
 * 1. Rejeita handle nulo (0) ou INVALID_HANDLE_VALUE (-1).
 * 2. Exige sucesso explícito de GetExitCodeProcess (getExitCodeSucceeded === true).
 * 3. Exige que o código de saída devolvido seja exatamente STILL_ACTIVE (259).
 * 4. Executa WaitForSingleObject(hProc, 0) como verificação final e aceita
 *    exclusivamente WAIT_TIMEOUT (0x00000102), rejeitando WAIT_OBJECT_0 (0),
 *    WAIT_FAILED (0xFFFFFFFF) e qualquer resultado inesperado (impedindo que um
 *    processo já terminado com código de saída 259 seja confundido com ativo).
 */
export function evaluateWin32ProcessHandleLiveness(params: {
  handleValue: number | bigint | null | undefined;
  getExitCodeSucceeded: boolean;
  exitCode: number;
  waitForSingleObjectResult: number;
}): boolean {
  const {
    handleValue,
    getExitCodeSucceeded,
    exitCode,
    waitForSingleObjectResult,
  } = params;

  if (
    handleValue === null ||
    handleValue === undefined ||
    handleValue === 0 ||
    handleValue === -1 ||
    handleValue === 0n ||
    handleValue === -1n
  ) {
    return false;
  }

  if (getExitCodeSucceeded !== true) {
    return false;
  }

  if (
    typeof exitCode !== 'number' ||
    !Number.isInteger(exitCode) ||
    exitCode !== WIN32_STILL_ACTIVE
  ) {
    return false;
  }

  if (
    typeof waitForSingleObjectResult !== 'number' ||
    !Number.isInteger(waitForSingleObjectResult) ||
    waitForSingleObjectResult === WIN32_WAIT_OBJECT_0 ||
    waitForSingleObjectResult === WIN32_WAIT_FAILED ||
    waitForSingleObjectResult !== WIN32_WAIT_TIMEOUT
  ) {
    return false;
  }

  return true;
}

export function isEdgeWebViewRuntimeExecutableOrPath(
  rawProcessName: unknown,
  rawExecutablePath?: unknown
): boolean {
  if (typeof rawProcessName === 'string') {
    const cleanName = rawProcessName.trim().toLowerCase();
    if (
      cleanName === 'msedgewebview2' ||
      cleanName === 'msedgewebview2.exe' ||
      cleanName.includes('webview2')
    ) {
      return true;
    }
  }
  if (typeof rawExecutablePath === 'string' && rawExecutablePath.trim()) {
    const normalizedPath = rawExecutablePath
      .trim()
      .replace(/\//g, '\\')
      .toLowerCase();
    if (
      normalizedPath.includes('\\edgewebview\\') ||
      normalizedPath.includes('\\edgecore\\') ||
      normalizedPath.endsWith('\\msedgewebview2.exe')
    ) {
      return true;
    }
  }
  return false;
}

const LEGITIMATE_EDGE_SYSTEM_PATH_REGEX =
  /^[a-zA-Z]:\\Program Files(?: \(x86\))?\\Microsoft\\Edge(?: (?:Beta|Dev|Canary))?\\Application\\(?:[0-9]+(?:\.[0-9]+){1,3}\\)*msedge\.exe$/i;

const LEGITIMATE_EDGE_USER_PATH_REGEX =
  /^[a-zA-Z]:\\Users\\[^\\/:*?"<>|]+\\AppData\\Local\\Microsoft\\Edge(?: (?:Beta|Dev|Canary))?\\Application\\(?:[0-9]+(?:\.[0-9]+){1,3}\\)*msedge\.exe$/i;

/**
 * Valida positivamente se o caminho completo do executável pertence a uma
 * instalação legítima do navegador Microsoft Edge no Windows 11.
 * Rejeita (fail-closed) caminhos vazios, inacessíveis, UNC, traversal (..),
 * EdgeWebView, EdgeCore ou pastas de outras aplicações.
 */
export function isLegitimateMicrosoftEdgeBrowserPath(
  rawExecutablePath: unknown
): boolean {
  if (typeof rawExecutablePath !== 'string') return false;
  const trimmed = rawExecutablePath.trim();
  if (!trimmed) return false;

  const normalized = trimmed.replace(/\//g, '\\');
  if (
    normalized.startsWith('\\\\') ||
    normalized.includes('..') ||
    isEdgeWebViewRuntimeExecutableOrPath('msedge.exe', normalized)
  ) {
    return false;
  }

  return (
    LEGITIMATE_EDGE_SYSTEM_PATH_REGEX.test(normalized) ||
    LEGITIMATE_EDGE_USER_PATH_REGEX.test(normalized)
  );
}

export interface AuthenticodeSignerValidationDetails {
  winVerifyTrustStatus?: unknown;
  signerSubjectCn?: unknown;
  signerSubjectOrg?: unknown;
  signerIssuerOrg?: unknown;
  temporalValidityConfirmed?: unknown;
  hasValidTimestamp?: unknown;
}

/**
 * Valida estritamente (fail-closed) os metadados estruturados da assinatura
 * Authenticode (Fase 11B.1.4.1):
 * - Rejeita metadados ausentes, nulos ou incompletos.
 * - Exige que winVerifyTrustStatus esteja presente e seja estritamente === 0 (ERROR_SUCCESS).
 * - Exige identidade Microsoft Corporation confirmada através dos atributos estruturados
 *   ASN.1 do Subject do certificado do signatário efetivo (OID 2.5.4.3 = CN e OID 2.5.4.10 = O).
 * - Não utiliza o Issuer (signerIssuerOrg) como critério de identidade do publicador,
 *   mantendo-o apenas como informação de diagnóstico (permitindo CAs externas/subordinadas).
 * - Exige obrigatoriamente temporalValidityConfirmed === true (rejeita ausente, null, false ou outros tipos).
 * - Exige obrigatoriamente que hasValidTimestamp esteja presente e seja booleano (true ou false);
 *   não exige que seja sempre true, pois uma assinatura sem timestamp é válida se o certificado
 *   estiver dentro da janela de validade no momento da verificação (temporalValidityConfirmed === true).
 */
export function validateMicrosoftAuthenticodeSignerDetails(
  details?: AuthenticodeSignerValidationDetails | null
): boolean {
  if (!details || typeof details !== 'object') {
    return false;
  }

  if (
    typeof details.winVerifyTrustStatus !== 'number' ||
    !Number.isInteger(details.winVerifyTrustStatus) ||
    details.winVerifyTrustStatus !== 0
  ) {
    return false;
  }

  if (
    typeof details.signerSubjectCn !== 'string' ||
    details.signerSubjectCn.trim() !== 'Microsoft Corporation'
  ) {
    return false;
  }

  if (
    typeof details.signerSubjectOrg !== 'string' ||
    details.signerSubjectOrg.trim() !== 'Microsoft Corporation'
  ) {
    return false;
  }

  // signerIssuerOrg é mantido apenas como informação de diagnóstico:
  // não se exige que seja "Microsoft Corporation", mas se for fornecido não pode ter tipo inválido.
  if (
    details.signerIssuerOrg !== undefined &&
    details.signerIssuerOrg !== null &&
    typeof details.signerIssuerOrg !== 'string'
  ) {
    return false;
  }

  // Requisito 1 (Fase 11B.1.4.1): exigir obrigatoriamente temporalValidityConfirmed === true.
  if (details.temporalValidityConfirmed !== true) {
    return false;
  }

  // Requisito 2 (Fase 11B.1.4.1): exigir que hasValidTimestamp esteja presente e seja booleano (true ou false).
  if (typeof details.hasValidTimestamp !== 'boolean') {
    return false;
  }

  return true;
}

/**
 * Validação positiva e fail-closed da identidade do processo Microsoft Edge (Fase 11B.1.4):
 * 1. Nome tem de ser exatamente msedge / msedge.exe (nunca msedgewebview2.exe).
 * 2. Caminho tem de ser obtido e corresponder a uma localização legítima do Microsoft Edge.
 * 3. isMicrosoftSigned tem de ser obrigatoriamente === true (rejeita false, undefined, null ou outros tipos).
 * 4. Metadados estruturados de WinVerifyTrust e atributos ASN.1 do Subject do signatário
 *    são obrigatórios e têm de confirmar winVerifyTrustStatus === 0, Subject CN/O === "Microsoft Corporation"
 *    e validade temporal confirmada.
 */
export function validateMicrosoftEdgeProcessIdentity(params: {
  rawProcessName: unknown;
  rawExecutablePath: unknown;
  isMicrosoftSigned?: unknown;
  authenticodeDetails?: AuthenticodeSignerValidationDetails | null;
}): boolean {
  const {
    rawProcessName,
    rawExecutablePath,
    isMicrosoftSigned,
    authenticodeDetails,
  } = params;
  if (typeof rawProcessName !== 'string') return false;
  const cleanName = rawProcessName.trim().toLowerCase();
  if (cleanName !== 'msedge' && cleanName !== 'msedge.exe') {
    return false;
  }
  if (isEdgeWebViewRuntimeExecutableOrPath(rawProcessName, rawExecutablePath)) {
    return false;
  }
  if (!isLegitimateMicrosoftEdgeBrowserPath(rawExecutablePath)) {
    return false;
  }
  if (isMicrosoftSigned !== true) {
    return false;
  }
  if (!validateMicrosoftAuthenticodeSignerDetails(authenticodeDetails)) {
    return false;
  }
  return true;
}

export function normalizeCanonicalAllowedProcessName(
  rawProcessName: unknown,
  allowedExecutables: readonly string[],
  rawExecutablePath?: unknown,
  isMicrosoftSigned?: unknown,
  authenticodeDetails?: AuthenticodeSignerValidationDetails | null
): string | null {
  if (typeof rawProcessName !== 'string') return null;
  const trimmed = rawProcessName.trim();
  if (!trimmed) return null;

  // Bloquear inequivocamente qualquer processo/runtime WebView2 (msedgewebview2.exe
  // ou binários executados a partir de diretórios EdgeWebView / EdgeCore).
  if (isEdgeWebViewRuntimeExecutableOrPath(trimmed, rawExecutablePath)) {
    return null;
  }

  const withExe = trimmed.toLowerCase().endsWith('.exe')
    ? trimmed
    : `${trimmed}.exe`;
  const lowerCandidate = withExe.toLowerCase();

  for (const allowed of allowedExecutables) {
    if (allowed.toLowerCase() === lowerCandidate) {
      // Hardening Fase 11B.1.4: Para msedge.exe, exigir validação positiva e fail-closed
      // do caminho legítimo do Microsoft Edge, isMicrosoftSigned === true e metadados completos WinVerifyTrust.
      if (allowed.toLowerCase() === 'msedge.exe') {
        if (
          !validateMicrosoftEdgeProcessIdentity({
            rawProcessName: trimmed,
            rawExecutablePath,
            isMicrosoftSigned,
            authenticodeDetails,
          })
        ) {
          return null;
        }
      }
      return allowed;
    }
  }
  return null;
}

// ============================================================================
// 3. CONSTRUÇÃO DO SCRIPT POWERSHELL 5.1 + C# CORE AUDIO (READ-ONLY)
// ============================================================================
// NOTA ARQUITETURAL (FASE 11B.1.4 / 11B.1.5.1):
// - String.raw garante que todas as barras invertidas (\) chegam literalmente ao C#
//   sem interpretação de sequências de escape pelo TypeScript/JavaScript.
// - Política de Revogação e Cache Offline (WinVerifyTrust):
//   * WTD_REVOKE_WHOLECHAIN (1): exige verificação de revogação em toda a cadeia.
//   * WTD_CACHE_ONLY_URL_RETRIEVAL (0x00001000) | WTD_REVOCATION_CHECK_CHAIN (0x00000040):
//     consulta exclusivamente a cache local CRL/OCSP do Windows sem efetuar pedidos de rede.
//     Certificados revogados (CERT_E_REVOKED / CRYPT_E_REVOKED) ou estados de revogação
//     indeterminados/indisponíveis em cache local (CRYPT_E_NO_REVOCATION_CHECK /
//     CRYPT_E_REVOCATION_OFFLINE / CERT_E_REVOCATION_FAILURE) devolvem trustStatus != 0
//     e são rejeitados (fail-closed).
// - Identidade do Publicador e Validação Temporal:
//   * Confirma "Microsoft Corporation" exclusivamente via OIDs estruturados ASN.1 do Subject
//     (2.5.4.3 = CN, 2.5.4.10 = O); mantém o Issuer (signerIssuerOrg) apenas para diagnóstico.
//   * Respeita timestamps Authenticode validados pelo WinTrust através de sftVerifyAsOf
//     e counter-signers (WTHelperGetProvSignerFromChain(..., true, 0)).
const CSHARP_CORE_AUDIO_READONLY_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;

namespace StarkCoreAudioReadOnly {
  [StructLayout(LayoutKind.Sequential)]
  public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPVARIANT {
    public ushort vt, r1, r2, r3;
    public IntPtr p;
    public int p2;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint a);
    [PreserveSig] int GetAt(uint a, out PROPERTYKEY b);
    [PreserveSig] int GetValue(ref PROPERTYKEY a, out PROPVARIANT b);
    [PreserveSig] int _V1();
    [PreserveSig] int _V2();
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    [PreserveSig] int Activate(ref Guid a, uint b, IntPtr c, [MarshalAs(UnmanagedType.IUnknown)] out object d);
    [PreserveSig] int OpenPropertyStore(uint a, out IPropertyStore b);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string a);
    [PreserveSig] int GetState(out uint a);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint a);
    [PreserveSig] int Item(uint a, out IMMDevice b);
  }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int a, uint b, out IMMDeviceCollection c);
    [PreserveSig] int GetDefaultAudioEndpoint(int a, int b, out IMMDevice c);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string a, out IMMDevice b);
    [PreserveSig] int _V1();
    [PreserveSig] int _V2();
  }

  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int a);
    [PreserveSig] int GetSession(int a, [MarshalAs(UnmanagedType.IUnknown)] out object b);
  }

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionManager2 {
    [PreserveSig] int _V1();
    [PreserveSig] int _V2();
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator a);
    [PreserveSig] int _V3();
    [PreserveSig] int _V4();
    [PreserveSig] int _V5();
    [PreserveSig] int _V6();
  }

  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int a);
    [PreserveSig] int GetDisplayName(out IntPtr a);
    [PreserveSig] int _V1();
    [PreserveSig] int GetIconPath(out IntPtr a);
    [PreserveSig] int _V2();
    [PreserveSig] int GetGroupingParam(out Guid a);
    [PreserveSig] int _V3();
    [PreserveSig] int _V4();
    [PreserveSig] int _V5();
    [PreserveSig] int GetSessionIdentifier(out IntPtr a);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr a);
    [PreserveSig] int GetProcessId(out uint a);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int _V6();
  }

  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float fLevel, ref Guid EventContext);
    [PreserveSig] int GetMasterVolume(out float pfLevel);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid EventContext);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct FILETIME { public uint dwLowDateTime, dwHighDateTime; }

  public class OutputDeviceRecord {
    public string deviceId, friendlyName;
    public bool isDefaultMultimedia, isDefaultCommunications;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct WT_FILE {
    public uint cbStruct;
    public IntPtr pcwszFilePath, hFile, pgKnownSubject;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct WT_DATA {
    public uint cbStruct;
    public IntPtr p1, p2;
    public uint dwUIChoice, fdwRevocationChecks, dwUnionChoice;
    public IntPtr pFile;
    public uint dwStateAction;
    public IntPtr hWVTStateData, p3;
    public uint dwProvFlags, u1;
    public IntPtr p4;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct SGNR_HDR {
    public uint cbStruct, sftVerifyAsOfLow, sftVerifyAsOfHigh, c1;
    public IntPtr p1;
    public uint u1;
    public IntPtr p2;
    public uint dwError, csCounterSigners;
    public IntPtr p3;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct CERT_HDR {
    public uint cbStruct;
    public IntPtr pCert;
    public int f1, f2, f3, fTestCert;
    public uint dwRevokedReason, u1, dwError;
  }

  public class AudioSessionRecord {
    public int pid, winVerifyTrustStatus = -1;
    public string processName, executablePath, signerSubjectCn = "", signerSubjectOrg = "", signerIssuerOrg = "";
    public bool isMicrosoftSigned, temporalValidityConfirmed, hasValidTimestamp, processTerminated;
    public string displayName, sessionIdentifier = "", sessionInstanceIdentifier = "", state;
    public float rawVolumeScalar, previousRawVolumeScalar;
    public bool muted, previousMuted, applied, verified;
    public string failureReason = "NONE", writeHresult = "", readbackHresult = "", outputDeviceId, outputDeviceName;
    public bool isDefaultMultimediaDevice, isDefaultCommunicationsDevice;
  }

  public class QueryExecutionReport {
    public bool ok, is64BitProcess;
    public string operationMode, errorCode, errorMessage, comHresult, queryScope;
    public int[] runningProcessIds = new int[0];
    public OutputDeviceRecord[] inspectedOutputDevices = new OutputDeviceRecord[0];
    public AudioSessionRecord[] sessions = new AudioSessionRecord[0];
    public int totalRawSessionsExamined, ignoredExpiredSessionCount, ignoredTerminatedPidSessionCount;
    public int ignoredSystemSessionCount, ignoredSystemSessionCheckFailureCount, ignoredSharedCrossProcessSessionCount, ignoredInvalidPidSessionCount;
    public int processTerminatedDuringOperationCount, pidIdentityMismatchCount, initialReadFailureCount;
    public int writeFailureCount, readbackFailureCount, readbackMismatchCount;
  }

  public static class AudioSessionInspector {
    private const int S_OK = 0;
    private const int S_FALSE = 1;
    private const int NO_SINGLE_PROC = 0x0889000D;
    private const int NO_SINGLE_PROC_L = 0x0000000D;
    private const uint PROC_ACCESS = 0x00101000;
    private const uint WAIT_OBJECT_0 = 0x00000000;
    private const uint WAIT_TIMEOUT = 0x00000102;
    private const uint WAIT_FAILED = 0xFFFFFFFF;
    private const uint STILL_ACTIVE = 259;
    private const float VOL_TOL = 0.005f;

    [DllImport("ole32.dll", ExactSpelling = true)] private static extern int CoInitializeEx(IntPtr a, uint b);
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern void CoUninitialize();
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern int CoCreateInstance(ref Guid a, IntPtr b, uint c, ref Guid d, [MarshalAs(UnmanagedType.IUnknown)] out object e);
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern int PropVariantClear(ref PROPVARIANT a);

    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint a, [MarshalAs(UnmanagedType.Bool)] bool b, int c);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool QueryFullProcessImageNameW(IntPtr a, uint b, StringBuilder c, ref int d);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetProcessTimes(IntPtr a, out FILETIME b, out FILETIME c, out FILETIME d, out FILETIME e);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr a, uint b);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetExitCodeProcess(IntPtr a, out uint b);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CloseHandle(IntPtr a);

    [DllImport("wintrust.dll", ExactSpelling = true, CharSet = CharSet.Unicode)] private static extern int WinVerifyTrust(IntPtr a, ref Guid b, IntPtr c);
    [DllImport("wintrust.dll", ExactSpelling = true)] private static extern IntPtr WTHelperProvDataFromStateData(IntPtr a);
    [DllImport("wintrust.dll", ExactSpelling = true)] private static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr a, uint b, [MarshalAs(UnmanagedType.Bool)] bool c, uint d);
    [DllImport("wintrust.dll", ExactSpelling = true)] private static extern IntPtr WTHelperGetProvCertFromChain(IntPtr a, uint b);
    [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern uint CertGetNameStringW(IntPtr a, uint b, uint c, IntPtr d, StringBuilder e, uint f);

    private static bool EqI(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    private static void FreeMem(IntPtr p) { if (p != IntPtr.Zero) { try { Marshal.FreeCoTaskMem(p); } catch { } } }

    private static void SafeRelease(object o, List<object> list) {
      if (o == null || !Marshal.IsComObject(o)) return;
      for (int i = 0; i < list.Count; i++) if (object.ReferenceEquals(list[i], o)) return;
      list.Add(o);
      try { Marshal.FinalReleaseComObject(o); } catch { }
    }

    private static string ReadUniStr(int hr, IntPtr ptr) {
      try { return (hr == S_OK && ptr != IntPtr.Zero) ? (Marshal.PtrToStringUni(ptr) ?? "") : ""; }
      catch { return ""; }
      finally { FreeMem(ptr); }
    }

    private static string ReadExePath(IntPtr hProc) {
      if (hProc == IntPtr.Zero) return "";
      try {
        StringBuilder sb = new StringBuilder(2048);
        int cap = sb.Capacity;
        if (QueryFullProcessImageNameW(hProc, 0, sb, ref cap) && cap > 0) return sb.ToString(0, cap);
      } catch { }
      return "";
    }

    private static bool GetCtime(IntPtr hProc, out FILETIME ft) {
      ft = new FILETIME();
      if (hProc == IntPtr.Zero) return false;
      try { FILETIME e, k, u; return GetProcessTimes(hProc, out ft, out e, out k, out u); } catch { return false; }
    }

    private static bool IsProcAlive(IntPtr hProc) {
      if (hProc == IntPtr.Zero || hProc == new IntPtr(-1)) return false;
      uint code = 0;
      if (!GetExitCodeProcess(hProc, out code) || code != STILL_ACTIVE) return false;
      uint w = WaitForSingleObject(hProc, 0);
      return w != WAIT_OBJECT_0 && w != WAIT_FAILED && w == WAIT_TIMEOUT;
    }

    private static string BaseName(string p) {
      if (string.IsNullOrEmpty(p)) return "";
      try { return Path.GetFileNameWithoutExtension(p) ?? ""; } catch { return ""; }
    }

    private static bool IsWv2(string name, string exePath) {
      if (!string.IsNullOrEmpty(name) && (EqI(name, "msedgewebview2") || EqI(name, "msedgewebview2.exe") ||
          name.IndexOf("webview2", StringComparison.OrdinalIgnoreCase) >= 0)) return true;
      if (!string.IsNullOrEmpty(exePath)) {
        string norm = exePath.Replace('/', '\\');
        if (norm.IndexOf("\\EdgeWebView\\", StringComparison.OrdinalIgnoreCase) >= 0 ||
            norm.IndexOf("\\EdgeCore\\", StringComparison.OrdinalIgnoreCase) >= 0 ||
            norm.EndsWith("\\msedgewebview2.exe", StringComparison.OrdinalIgnoreCase)) return true;
      }
      return false;
    }

    private static bool ValidEdge(string exePath) {
      if (string.IsNullOrEmpty(exePath)) return false;
      string norm = exePath.Trim().Replace('/', '\\');
      if (norm.StartsWith("\\\\") || norm.IndexOf("..", StringComparison.Ordinal) >= 0 || IsWv2("msedge.exe", norm)) return false;
      string sfx = @"\\Microsoft\\Edge(?: (?:Beta|Dev|Canary))?\\Application\\(?:[0-9]+(?:\.[0-9]+){1,3}\\)*msedge\.exe$";
      return Regex.IsMatch(norm, @"^[a-zA-Z]:\\Program Files(?: \(x86\))?" + sfx, RegexOptions.IgnoreCase) ||
             Regex.IsMatch(norm, @"^[a-zA-Z]:\\Users\\[^\\/:*?""<>|]+\\AppData\\Local" + sfx, RegexOptions.IgnoreCase);
    }

    private static string ReadOid(IntPtr pCert, string oid, uint flags) {
      if (pCert == IntPtr.Zero || string.IsNullOrEmpty(oid)) return "";
      IntPtr pOid = IntPtr.Zero;
      try {
        pOid = Marshal.StringToCoTaskMemAnsi(oid);
        uint n = CertGetNameStringW(pCert, 3, flags, pOid, null, 0);
        if (n <= 1) return "";
        StringBuilder sb = new StringBuilder((int)n);
        return (CertGetNameStringW(pCert, 3, flags, pOid, sb, n) > 1) ? sb.ToString().Trim() : "";
      } catch { return ""; } finally { FreeMem(pOid); }
    }

    private static AudioSessionRecord VerifyAuth(string exePath, Dictionary<string, AudioSessionRecord> cache) {
      AudioSessionRecord res = new AudioSessionRecord();
      if (string.IsNullOrEmpty(exePath)) return res;
      string key = null;
      try {
        FileInfo fi = new FileInfo(exePath);
        if (!fi.Exists) return res;
        key = string.Format("{0}|{1}|{2}", fi.FullName.ToLowerInvariant(), fi.Length, fi.LastWriteTimeUtc.Ticks);
      } catch { return res; }
      if (cache != null && key != null && cache.ContainsKey(key)) return cache[key];

      IntPtr pPath = IntPtr.Zero, pFi = IntPtr.Zero, pWvt = IntPtr.Zero;
      bool invoked = false;
      WT_DATA wtd = new WT_DATA();
      Guid actionId = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
      try {
        pPath = Marshal.StringToCoTaskMemUni(exePath);
        WT_FILE fi = new WT_FILE();
        int fiSz = Marshal.SizeOf(typeof(WT_FILE)), wtdSz = Marshal.SizeOf(typeof(WT_DATA));
        fi.cbStruct = (uint)fiSz;
        fi.pcwszFilePath = pPath;
        pFi = Marshal.AllocCoTaskMem(fiSz);
        Marshal.StructureToPtr(fi, pFi, false);

        wtd.cbStruct = (uint)wtdSz;
        wtd.dwUIChoice = 2;
        wtd.fdwRevocationChecks = 1;
        wtd.dwUnionChoice = 1;
        wtd.pFile = pFi;
        wtd.dwStateAction = 1;
        wtd.dwProvFlags = 0x00001040;
        pWvt = Marshal.AllocCoTaskMem(wtdSz);
        Marshal.StructureToPtr(wtd, pWvt, false);

        invoked = true;
        int st = WinVerifyTrust(IntPtr.Zero, ref actionId, pWvt);
        wtd = (WT_DATA)Marshal.PtrToStructure(pWvt, typeof(WT_DATA));
        res.winVerifyTrustStatus = st;

        if (st == 0 && wtd.hWVTStateData != IntPtr.Zero) {
          IntPtr pProv = WTHelperProvDataFromStateData(wtd.hWVTStateData);
          IntPtr pSgnr = (pProv != IntPtr.Zero) ? WTHelperGetProvSignerFromChain(pProv, 0, false, 0) : IntPtr.Zero;
          if (pSgnr != IntPtr.Zero) {
            SGNR_HDR sh = (SGNR_HDR)Marshal.PtrToStructure(pSgnr, typeof(SGNR_HDR));
            IntPtr pCert = WTHelperGetProvCertFromChain(pSgnr, 0);
            if (pCert != IntPtr.Zero && sh.dwError == 0) {
              CERT_HDR ch = (CERT_HDR)Marshal.PtrToStructure(pCert, typeof(CERT_HDR));
              if (ch.pCert != IntPtr.Zero && ch.fTestCert == 0 && ch.dwRevokedReason == 0 && ch.dwError == 0) {
                res.signerSubjectCn = ReadOid(ch.pCert, "2.5.4.3", 0);
                res.signerSubjectOrg = ReadOid(ch.pCert, "2.5.4.10", 0);
                res.signerIssuerOrg = ReadOid(ch.pCert, "2.5.4.10", 1);
                if (string.Equals(res.signerSubjectCn, "Microsoft Corporation", StringComparison.Ordinal) &&
                    string.Equals(res.signerSubjectOrg, "Microsoft Corporation", StringComparison.Ordinal)) {
                  bool tValid = false, hasTs = false, ekuOk = true;
                  try {
                    long vFt = ((long)sh.sftVerifyAsOfHigh << 32) | (uint)sh.sftVerifyAsOfLow;
                    if (sh.csCounterSigners > 0) {
                      IntPtr pCs = WTHelperGetProvSignerFromChain(pProv, 0, true, 0);
                      if (pCs != IntPtr.Zero && ((SGNR_HDR)Marshal.PtrToStructure(pCs, typeof(SGNR_HDR))).dwError == 0) hasTs = true;
                    }
                    X509Certificate2 c2 = new X509Certificate2(ch.pCert);
                    DateTime nb = c2.NotBefore.ToUniversalTime(), na = c2.NotAfter.ToUniversalTime(), now = DateTime.UtcNow;
                    if (vFt > 0) {
                      DateTime vUtc = DateTime.FromFileTimeUtc(vFt);
                      if (vUtc >= nb && vUtc <= na && ((now >= nb && now <= na) || hasTs)) tValid = true;
                    }
                    foreach (X509Extension ext in c2.Extensions) {
                      X509EnhancedKeyUsageExtension eku = ext as X509EnhancedKeyUsageExtension;
                      if (eku != null) {
                        bool found = false;
                        foreach (Oid oid in eku.EnhancedKeyUsages) {
                          if (oid != null && string.Equals(oid.Value, "1.3.6.1.5.5.7.3.3", StringComparison.Ordinal)) { found = true; break; }
                        }
                        if (!found) ekuOk = false;
                      }
                    }
                  } catch { tValid = false; ekuOk = false; }
                  res.hasValidTimestamp = hasTs;
                  res.temporalValidityConfirmed = tValid;
                  if (tValid && ekuOk) res.isMicrosoftSigned = true;
                }
              }
            }
          }
        }
      } catch { res.isMicrosoftSigned = false; res.temporalValidityConfirmed = false; }
      finally {
        if (invoked && pWvt != IntPtr.Zero && wtd.hWVTStateData != IntPtr.Zero) {
          try { wtd.dwStateAction = 2; Marshal.StructureToPtr(wtd, pWvt, false); WinVerifyTrust(IntPtr.Zero, ref actionId, pWvt); } catch { }
        }
        FreeMem(pWvt); FreeMem(pFi); FreeMem(pPath);
      }
      if (cache != null && key != null) cache[key] = res;
      return res;
    }

    private static string MatchExe(string name, string exePath, string[] allowed, Dictionary<string, AudioSessionRecord> cache, out AudioSessionRecord auth) {
      auth = new AudioSessionRecord();
      if (string.IsNullOrEmpty(name) || allowed == null || IsWv2(name, exePath)) return null;
      string cand = name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? name : (name + ".exe");
      for (int i = 0; i < allowed.Length; i++) {
        if (EqI(cand, allowed[i])) {
          if (EqI(allowed[i], "msedge.exe")) {
            if (!ValidEdge(exePath)) return null;
            auth = VerifyAuth(exePath, cache);
            if (auth == null || !auth.isMicrosoftSigned || !auth.temporalValidityConfirmed || auth.winVerifyTrustStatus != 0) return null;
          }
          return allowed[i];
        }
      }
      return null;
    }

    private static string FriendlyName(IMMDevice dev, string fb, List<object> rcws) {
      IPropertyStore ps = null;
      try {
        if (dev.OpenPropertyStore(0, out ps) < 0 || ps == null) return fb;
        PROPERTYKEY pk = new PROPERTYKEY();
        pk.fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0");
        pk.pid = 14;
        PROPVARIANT pv = new PROPVARIANT();
        if (ps.GetValue(ref pk, out pv) >= 0) {
          try { if (pv.vt == 31 && pv.p != IntPtr.Zero) { string s = Marshal.PtrToStringUni(pv.p); if (!string.IsNullOrEmpty(s)) return s; } }
          finally { PropVariantClear(ref pv); }
        }
      } catch { } finally { SafeRelease(ps, rcws); }
      return fb;
    }

    private static string EndpointId(IMMDevice dev) {
      if (dev == null) return "";
      try { string id = null; if (dev.GetId(out id) >= 0 && !string.IsNullOrEmpty(id)) return id; } catch { }
      return "";
    }

    private static QueryExecutionReport FailCom(QueryExecutionReport r, int hr, string msg) {
      r.errorCode = "COM_ERROR";
      if (hr != 0) r.comHresult = string.Format("0x{0:X8}", hr);
      r.errorMessage = msg;
      return r;
    }

    private static bool CheckId(IntPtr hProc, IAudioSessionControl2 ctl2, int pid, FILETIME ft0, string path0, string[] allowed, Dictionary<string, AudioSessionRecord> cache) {
      uint curPid = 0;
      FILETIME ft1;
      if (ctl2.GetProcessId(out curPid) != S_OK || curPid != (uint)pid || !GetCtime(hProc, out ft1)) return false;
      if (ft0.dwLowDateTime != ft1.dwLowDateTime || ft0.dwHighDateTime != ft1.dwHighDateTime) return false;
      string curPath = ReadExePath(hProc);
      if (string.IsNullOrEmpty(curPath) || !EqI(curPath, path0)) return false;
      AudioSessionRecord a;
      return MatchExe(BaseName(curPath), curPath, allowed, cache, out a) != null;
    }

    private static bool GuardLive(IntPtr hProc, IAudioSessionControl2 ctl2, int sPid, FILETIME ft0, string exePath, string[] allowed, Dictionary<string, AudioSessionRecord> sigCache, AudioSessionRecord rec, QueryExecutionReport r, List<int> runPids, List<AudioSessionRecord> sessRecs) {
      if (!IsProcAlive(hProc)) {
        rec.processTerminated = true; rec.failureReason = "PROCESS_TERMINATED_DURING_OPERATION";
        r.processTerminatedDuringOperationCount++; runPids.Remove(sPid); sessRecs.Add(rec); return false;
      }
      if (!CheckId(hProc, ctl2, sPid, ft0, exePath, allowed, sigCache)) {
        rec.failureReason = "PID_IDENTITY_MISMATCH";
        r.pidIdentityMismatchCount++; runPids.Remove(sPid); sessRecs.Add(rec); return false;
      }
      return true;
    }

    public static QueryExecutionReport QuerySessions(string[] allowed, string scope) {
      return RunOp(allowed, scope, "query", 0.0f, false);
    }

    public static QueryExecutionReport ControlSessions(string[] allowed, string scope, string mode, float tVol, bool tMute) {
      return RunOp(allowed, scope, mode, tVol, tMute);
    }

    private static QueryExecutionReport RunOp(string[] allowed, string scope, string mode, float targetVol, bool targetMuted) {
      QueryExecutionReport r = new QueryExecutionReport();
      r.is64BitProcess = Environment.Is64BitProcess;
      r.operationMode = string.IsNullOrEmpty(mode) ? "query" : mode;
      r.queryScope = string.IsNullOrEmpty(scope) ? "all_active_render_endpoints" : scope;

      if (!Environment.Is64BitProcess) {
        r.errorCode = "PLATFORM_NOT_WIN32_X64";
        r.errorMessage = "Not 64-bit.";
        return r;
      }

      bool isVol = EqI(r.operationMode, "set_volume");
      bool isMute = EqI(r.operationMode, "set_mute");
      bool isCtrl = isVol || isMute;

      List<int> runPids = new List<int>();
      Dictionary<int, string> titles = new Dictionary<int, string>();
      Dictionary<string, AudioSessionRecord> sigCache = new Dictionary<string, AudioSessionRecord>(StringComparer.Ordinal);
      try {
        Process[] procs = Process.GetProcesses();
        for (int i = 0; i < procs.Length; i++) {
          Process p = procs[i];
          IntPtr hp = IntPtr.Zero;
          try {
            int pid = p.Id;
            if (pid <= 0) continue;
            hp = OpenProcess(PROC_ACCESS, false, pid);
            if (!IsProcAlive(hp)) continue;
            string path = ReadExePath(hp);
            string pName = BaseName(path);
            if (string.IsNullOrEmpty(pName)) { try { pName = p.ProcessName; } catch { pName = ""; } }
            AudioSessionRecord sa;
            if (MatchExe(pName, path, allowed, sigCache, out sa) != null && IsProcAlive(hp)) {
              if (!runPids.Contains(pid)) runPids.Add(pid);
              try { if (!string.IsNullOrEmpty(p.MainWindowTitle)) titles[pid] = p.MainWindowTitle; } catch { }
            }
          } catch { } finally {
            if (hp != IntPtr.Zero) { try { CloseHandle(hp); } catch { } }
            try { p.Dispose(); } catch { }
          }
        }
      } catch { }

      List<object> rcws = new List<object>();
      int coHr = CoInitializeEx(IntPtr.Zero, 0);
      bool uninit = (coHr == 0 || coHr == 1);
      object enumObj = null;
      IMMDevice defMulti = null, defComm = null;
      IMMDeviceCollection devCol = null;

      try {
        Guid clsidEnum = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), iidEnum = new Guid("A95664D2-9614-4F35-A746-DE8DB63617E6");
        int hr = CoCreateInstance(ref clsidEnum, IntPtr.Zero, 23, ref iidEnum, out enumObj);
        if (hr < 0 || enumObj == null) return FailCom(r, hr, "CoCreate");
        IMMDeviceEnumerator devEnum = enumObj as IMMDeviceEnumerator;
        if (devEnum == null) return FailCom(r, 0, "DevEnum");

        string defMultiId = (devEnum.GetDefaultAudioEndpoint(0, 1, out defMulti) >= 0) ? EndpointId(defMulti) : "";
        string defCommId = (devEnum.GetDefaultAudioEndpoint(0, 2, out defComm) >= 0) ? EndpointId(defComm) : "";

        List<IMMDevice> devs = new List<IMMDevice>();
        if (EqI(r.queryScope, "default_multimedia_render_endpoint")) {
          if (defMulti != null) devs.Add(defMulti);
        } else {
          hr = devEnum.EnumAudioEndpoints(0, 1, out devCol);
          if (hr < 0) return FailCom(r, hr, "EnumDevs");
          uint cnt = 0;
          if (devCol != null) {
            hr = devCol.GetCount(out cnt);
            if (hr < 0) return FailCom(r, hr, "Count");
            for (uint d = 0; d < cnt; d++) { IMMDevice item = null; if (devCol.Item(d, out item) >= 0 && item != null) devs.Add(item); }
          }
        }

        List<OutputDeviceRecord> devRecs = new List<OutputDeviceRecord>();
        List<AudioSessionRecord> sessRecs = new List<AudioSessionRecord>();
        Guid iidMgr2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), evtGuid = new Guid("7E3B18A4-91C2-4D5A-8B6E-1F2031425364");

        for (int dIdx = 0; dIdx < devs.Count; dIdx++) {
          IMMDevice curDev = devs[dIdx];
          object mgrObj = null;
          IAudioSessionEnumerator sEnum = null;
          try {
            string devId = EndpointId(curDev);
            string devName = FriendlyName(curDev, string.IsNullOrEmpty(devId) ? "Output Device" : devId, rcws);
            bool isM = (!string.IsNullOrEmpty(devId) && EqI(devId, defMultiId));
            bool isC = (!string.IsNullOrEmpty(devId) && EqI(devId, defCommId));

            OutputDeviceRecord dr = new OutputDeviceRecord();
            dr.deviceId = devId; dr.friendlyName = devName; dr.isDefaultMultimedia = isM; dr.isDefaultCommunications = isC;
            devRecs.Add(dr);

            hr = curDev.Activate(ref iidMgr2, 23, IntPtr.Zero, out mgrObj);
            if (hr < 0 || mgrObj == null) return FailCom(r, hr, "Mgr2");
            IAudioSessionManager2 mgr2 = mgrObj as IAudioSessionManager2;
            if (mgr2 == null) return FailCom(r, 0, "Mgr2");

            hr = mgr2.GetSessionEnumerator(out sEnum);
            if (hr < 0 || sEnum == null) return FailCom(r, hr, "SessEnum");
            int sCnt = 0;
            hr = sEnum.GetCount(out sCnt);
            if (hr < 0) return FailCom(r, hr, "Count");

            for (int sIdx = 0; sIdx < sCnt; sIdx++) {
              object sObj = null;
              IntPtr hProc = IntPtr.Zero;
              try {
                if (sEnum.GetSession(sIdx, out sObj) < 0 || sObj == null) continue;
                r.totalRawSessionsExamined++;
                IAudioSessionControl2 ctl2 = sObj as IAudioSessionControl2;
                ISimpleAudioVolume sVol = sObj as ISimpleAudioVolume;
                if (ctl2 == null || sVol == null) continue;

                int st = -1;
                if (ctl2.GetState(out st) < 0) continue;
                if (st == 2) { r.ignoredExpiredSessionCount++; continue; }
                int hrSys = ctl2.IsSystemSoundsSession();
                if (hrSys == S_OK) { r.ignoredSystemSessionCount++; continue; }
                if (hrSys != S_FALSE) {
                  r.ignoredSystemSessionCheckFailureCount++;
                  if (string.IsNullOrEmpty(r.comHresult)) r.comHresult = string.Format("0x{0:X8}", hrSys);
                  continue;
                }

                uint rawPid = 0;
                int hrPid = ctl2.GetProcessId(out rawPid);
                if (hrPid != S_OK) {
                  if (hrPid == NO_SINGLE_PROC || hrPid == NO_SINGLE_PROC_L || hrPid > 0) r.ignoredSharedCrossProcessSessionCount++;
                  else r.ignoredInvalidPidSessionCount++;
                  continue;
                }
                if (rawPid == 0) { r.ignoredSystemSessionCount++; continue; }
                int sPid = (int)rawPid;
                if (sPid <= 0) { r.ignoredInvalidPidSessionCount++; continue; }

                hProc = OpenProcess(PROC_ACCESS, false, sPid);
                FILETIME ft0;
                string exePath = ReadExePath(hProc);
                if (!IsProcAlive(hProc) || !GetCtime(hProc, out ft0) || string.IsNullOrEmpty(exePath)) {
                  r.ignoredTerminatedPidSessionCount++;
                  runPids.Remove(sPid);
                  continue;
                }

                AudioSessionRecord auth;
                string canonExe = MatchExe(BaseName(exePath), exePath, allowed, sigCache, out auth);
                if (canonExe == null) { runPids.Remove(sPid); continue; }
                if (!IsProcAlive(hProc)) { r.ignoredTerminatedPidSessionCount++; runPids.Remove(sPid); continue; }
                if (!runPids.Contains(sPid)) runPids.Add(sPid);

                IntPtr pD = IntPtr.Zero, pSi = IntPtr.Zero, pSii = IntPtr.Zero;
                string disp = ReadUniStr(ctl2.GetDisplayName(out pD), pD);
                if (string.IsNullOrEmpty(disp)) disp = (titles.ContainsKey(sPid) && !string.IsNullOrEmpty(titles[sPid])) ? titles[sPid] : canonExe;
                string sId = ReadUniStr(ctl2.GetSessionIdentifier(out pSi), pSi);
                string sInstId = ReadUniStr(ctl2.GetSessionInstanceIdentifier(out pSii), pSii);

                AudioSessionRecord rec = new AudioSessionRecord();
                rec.pid = sPid;
                rec.processName = canonExe;
                rec.executablePath = exePath;
                if (auth != null) {
                  rec.isMicrosoftSigned = auth.isMicrosoftSigned;
                  rec.winVerifyTrustStatus = auth.winVerifyTrustStatus;
                  rec.signerSubjectCn = auth.signerSubjectCn ?? "";
                  rec.signerSubjectOrg = auth.signerSubjectOrg ?? "";
                  rec.signerIssuerOrg = auth.signerIssuerOrg ?? "";
                  rec.temporalValidityConfirmed = auth.temporalValidityConfirmed;
                  rec.hasValidTimestamp = auth.hasValidTimestamp;
                }
                rec.displayName = disp ?? canonExe;
                rec.sessionIdentifier = sId ?? "";
                rec.sessionInstanceIdentifier = sInstId ?? "";
                rec.state = (st == 1) ? "Active" : "Inactive";
                rec.outputDeviceId = devId;
                rec.outputDeviceName = devName;
                rec.isDefaultMultimediaDevice = isM;
                rec.isDefaultCommunicationsDevice = isC;

                float prevVol = 0.0f;
                bool prevMute = false;
                int hrIv = sVol.GetMasterVolume(out prevVol);
                if (hrIv >= 0) {
                  rec.previousRawVolumeScalar = prevVol;
                  rec.rawVolumeScalar = prevVol;
                }
                int hrIm = sVol.GetMute(out prevMute);
                if (hrIm >= 0) {
                  rec.previousMuted = prevMute;
                  rec.muted = prevMute;
                }
                if (hrIv < 0 || hrIm < 0) {
                  r.initialReadFailureCount++;
                  r.readbackFailureCount++;
                  if (isCtrl) {
                    rec.readbackHresult = string.Format("0x{0:X8}", (hrIv < 0) ? hrIv : hrIm);
                    rec.failureReason = "COM_INITIAL_READ_FAILED";
                    sessRecs.Add(rec);
                  }
                  continue;
                }

                if (isCtrl) {
                  if (!GuardLive(hProc, ctl2, sPid, ft0, exePath, allowed, sigCache, rec, r, runPids, sessRecs)) continue;

                  int hrW = isVol ? sVol.SetMasterVolume(targetVol, ref evtGuid) : sVol.SetMute(targetMuted, ref evtGuid);
                  rec.writeHresult = string.Format("0x{0:X8}", hrW);
                  if (hrW < 0) {
                    rec.failureReason = isVol ? "COM_SET_VOLUME_FAILED" : "COM_SET_MUTE_FAILED";
                    r.writeFailureCount++; sessRecs.Add(rec); continue;
                  }

                  float rbVol = 0.0f; bool rbMute = false;
                  int hrRv = sVol.GetMasterVolume(out rbVol), hrRm = sVol.GetMute(out rbMute);
                  if (hrRv < 0 || hrRm < 0) {
                    rec.readbackHresult = string.Format("0x{0:X8}", (hrRv < 0) ? hrRv : hrRm);
                    rec.failureReason = "COM_READBACK_FAILED";
                    r.readbackFailureCount++; sessRecs.Add(rec); continue;
                  }

                  rec.readbackHresult = "0x00000000";
                  rec.rawVolumeScalar = rbVol;
                  rec.muted = rbMute;

                  bool match = false;
                  if (isVol) {
                    float cT = Math.Min(1.0f, Math.Max(0.0f, targetVol)), cR = Math.Min(1.0f, Math.Max(0.0f, rbVol));
                    match = ((int)Math.Round(cR * 100.0f) == (int)Math.Round(cT * 100.0f)) && (Math.Abs(cR - cT) <= VOL_TOL + 0.00001f);
                  } else {
                    match = (rbMute == targetMuted);
                  }

                  if (!match) {
                    rec.failureReason = "READBACK_VALUE_MISMATCH";
                    r.readbackMismatchCount++; sessRecs.Add(rec); continue;
                  }
                  if (!GuardLive(hProc, ctl2, sPid, ft0, exePath, allowed, sigCache, rec, r, runPids, sessRecs)) continue;

                  rec.applied = true;
                  rec.verified = true;
                }

                sessRecs.Add(rec);
              } finally {
                if (hProc != IntPtr.Zero) { try { CloseHandle(hProc); } catch { } }
                SafeRelease(sObj, rcws);
              }
            }
          } finally {
            SafeRelease(sEnum, rcws);
            SafeRelease(mgrObj, rcws);
            SafeRelease(curDev, rcws);
          }
        }

        r.ok = true;
        r.runningProcessIds = runPids.ToArray();
        r.inspectedOutputDevices = devRecs.ToArray();
        r.sessions = sessRecs.ToArray();
        return r;
      } catch (Exception ex) {
        r.ok = false; r.errorCode = "COM_ERROR"; r.errorMessage = ex.Message;
        return r;
      } finally {
        SafeRelease(devCol, rcws);
        SafeRelease(defComm, rcws);
        SafeRelease(defMulti, rcws);
        SafeRelease(enumObj, rcws);
        if (uninit) { try { CoUninitialize(); } catch { } }
      }
    }
  }
}
`.trim();

export function encodePowerShellUtf16Base64(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function buildCompressedCsharpTypeRegistrationLines(): string[] {
  const preservedLinesCsharp = CSHARP_CORE_AUDIO_READONLY_SOURCE.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  const csharpDeflatedBase64 = deflateRawSync(
    Buffer.from(preservedLinesCsharp, 'utf8'),
    { level: 9 }
  ).toString('base64');

  return [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    "if(-not('StarkCoreAudioReadOnly.AudioSessionInspector'-as[type])){",
    `$b=[System.Convert]::FromBase64String('${csharpDeflatedBase64}')`,
    '$m=New-Object System.IO.MemoryStream(,$b)',
    '$d=New-Object System.IO.Compression.DeflateStream($m,[System.IO.Compression.CompressionMode]::Decompress)',
    '$s=New-Object System.IO.StreamReader($d,[System.Text.Encoding]::UTF8)',
    '$c=$s.ReadToEnd();$s.Dispose();$d.Dispose();$m.Dispose()',
    'Add-Type -TypeDefinition $c -Language CSharp',
    '}',
  ];
}

export function buildCoreAudioSessionQueryPowerShellScript(
  allowedExecutables: readonly string[],
  queryScope: WindowsAudioQueryScope = 'all_active_render_endpoints'
): string {
  const safePayloadJson = JSON.stringify({
    executables: [...allowedExecutables],
    queryScope,
  });
  const payloadBase64 = Buffer.from(safePayloadJson, 'utf8').toString('base64');

  return [
    ...buildCompressedCsharpTypeRegistrationLines(),
    `$j=ConvertFrom-Json([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadBase64}')))`,
    '$r=[StarkCoreAudioReadOnly.AudioSessionInspector]::QuerySessions([string[]]@($j.executables),[string]$j.queryScope)',
    '[Console]::Out.Write((ConvertTo-Json -InputObject $r -Depth 6 -Compress))',
  ].join('\n');
}

export function buildCoreAudioSessionControlPowerShellScript(params: {
  allowedExecutables: readonly string[];
  action: WindowsAudioSessionControlAction;
  targetVolumeScalar: number;
  targetMuted: boolean;
  queryScope?: WindowsAudioQueryScope;
}): string {
  const queryScope = params.queryScope ?? 'all_active_render_endpoints';
  const safePayloadJson = JSON.stringify({
    executables: [...params.allowedExecutables],
    queryScope,
    operationMode: params.action,
    targetVolumeScalar: params.targetVolumeScalar,
    targetMuted: Boolean(params.targetMuted),
  });
  const payloadBase64 = Buffer.from(safePayloadJson, 'utf8').toString('base64');

  return [
    ...buildCompressedCsharpTypeRegistrationLines(),
    `$j=ConvertFrom-Json([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadBase64}')))`,
    '$r=[StarkCoreAudioReadOnly.AudioSessionInspector]::ControlSessions([string[]]@($j.executables),[string]$j.queryScope,[string]$j.operationMode,[single]$j.targetVolumeScalar,[bool]$j.targetMuted)',
    '[Console]::Out.Write((ConvertTo-Json -InputObject $r -Depth 6 -Compress))',
  ].join('\n');
}

// ============================================================================
// 4. EXECUTOR PRIVADO POWERSHELL (-EncodedCommand, SEM SHELL, SEM TEMP FILES)
// ============================================================================
async function executePowerShellEncodedReadOnly(
  script: string,
  timeoutMs: number
): Promise<{
  err: (Error & { killed?: boolean; code?: string | number }) | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}> {
  const encodedCommand = encodePowerShellUtf16Base64(script);

  if (activeAudioEngineTestMock?.onExecutePowerShellEncoded) {
    const mocked = await activeAudioEngineTestMock.onExecutePowerShellEncoded({
      script,
      encodedCommand,
      timeoutMs,
    });
    return {
      err: mocked.err ?? null,
      stdout: String(mocked.stdout ?? ''),
      stderr: String(mocked.stderr ?? ''),
      timedOut: Boolean(mocked.timedOut),
    };
  }

  return new Promise((resolve) => {
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      encodedCommand,
    ];

    execFile(
      'powershell.exe',
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        const errObj = error as
          | (Error & { killed?: boolean; code?: string | number; signal?: string })
          | null;
        const timedOut = Boolean(
          errObj &&
            (errObj.killed ||
              errObj.code === 'ETIMEDOUT' ||
              errObj.signal === 'SIGTERM' ||
              /timed?\s*out/i.test(String(errObj.message || '')))
        );
        resolve({
          err: errObj,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut,
        });
      }
    );
  });
}

// ============================================================================
// 5. PARSER E CLASSIFICADOR DETERMINÍSTICO DO PAYLOAD CORE AUDIO
// ============================================================================
export function parseAndClassifyCoreAudioQueryOutput(params: {
  requestedTarget: string;
  allowlistEntry: AuthorizedAudioAppAllowlistEntry;
  rawStdout: string;
  queryScope: WindowsAudioQueryScope;
  durationMs: number;
}): WindowsAudioSessionQueryResult {
  const {
    requestedTarget,
    allowlistEntry,
    rawStdout,
    queryScope,
    durationMs,
  } = params;

  const baseEmptyResult = (
    status: WindowsAudioSessionQueryStatus,
    errorCode?: WindowsAudioErrorCode,
    errorMessage?: string,
    comHresult?: string
  ): WindowsAudioSessionQueryResult => ({
    status,
    requestedTarget,
    resolvedTargetId: allowlistEntry.targetId,
    targetDisplayName: allowlistEntry.displayName,
    allowedExecutables: [...allowlistEntry.executables],
    isAppRunning: false,
    runningProcessIds: [],
    queryScope,
    volumeSemantics: 'individual_session_relative_volume',
    inspectedOutputDevices: [],
    sessions: [],
    activeSessionCount: 0,
    inactiveSessionCount: 0,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    diagnostics: {
      durationMs,
      inspectedDeviceCount: 0,
      totalRawSessionsExamined: 0,
      ignoredExpiredSessionCount: 0,
      ignoredTerminatedPidSessionCount: 0,
      ignoredSystemSessionCount: 0,
      ...(comHresult ? { comHresult } : {}),
    },
  });

  const trimmed = String(rawStdout ?? '').trim();
  if (!trimmed) {
    return baseEmptyResult(
      'EXECUTION_ERROR',
      'INVALID_JSON',
      'A consulta ao Windows Core Audio devolveu uma resposta vazia.'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseEmptyResult(
      'EXECUTION_ERROR',
      'INVALID_JSON',
      'Não foi possível fazer parse do JSON devolvido pelo Windows Core Audio.'
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return baseEmptyResult(
      'EXECUTION_ERROR',
      'INVALID_PAYLOAD_SCHEMA',
      'O payload devolvido pelo motor Core Audio não é um objeto JSON válido.'
    );
  }

  const report = parsed as Record<string, unknown>;

  if (report.is64BitProcess === false || report.errorCode === 'PLATFORM_NOT_WIN32_X64') {
    return baseEmptyResult(
      'PLATFORM_NOT_SUPPORTED',
      'PLATFORM_NOT_WIN32_X64',
      typeof report.errorMessage === 'string' && report.errorMessage
        ? report.errorMessage
        : 'O Windows Audio Session Engine requer Windows 11 64-bit.'
    );
  }

  if (report.ok !== true) {
    const comHresult =
      typeof report.comHresult === 'string' && report.comHresult
        ? report.comHresult
        : undefined;
    const errMsg =
      typeof report.errorMessage === 'string' && report.errorMessage
        ? report.errorMessage
        : 'Erro COM ao consultar sessões no Windows Core Audio.';
    return baseEmptyResult('EXECUTION_ERROR', 'COM_ERROR', errMsg, comHresult);
  }

  if (
    !Array.isArray(report.runningProcessIds) ||
    !Array.isArray(report.sessions)
  ) {
    return baseEmptyResult(
      'EXECUTION_ERROR',
      'INVALID_PAYLOAD_SCHEMA',
      'O payload Core Audio não contém as listas obrigatórias runningProcessIds e sessions.'
    );
  }

  const runningPidSet = new Set<number>();
  for (const rawPid of report.runningProcessIds) {
    const pidNum = typeof rawPid === 'number' ? rawPid : Number(rawPid);
    if (Number.isInteger(pidNum) && pidNum > 0) {
      runningPidSet.add(pidNum);
    }
  }

  const inspectedOutputDevices: WindowsAudioOutputDeviceInfo[] = [];
  if (Array.isArray(report.inspectedOutputDevices)) {
    for (const rawDev of report.inspectedOutputDevices) {
      if (!rawDev || typeof rawDev !== 'object') continue;
      const devObj = rawDev as Record<string, unknown>;
      inspectedOutputDevices.push({
        deviceId: String(devObj.deviceId ?? ''),
        friendlyName: String(devObj.friendlyName ?? 'Output Device'),
        isDefaultMultimedia: Boolean(devObj.isDefaultMultimedia),
        isDefaultCommunications: Boolean(devObj.isDefaultCommunications),
      });
    }
  }

  let ignoredExpiredSessionCount =
    typeof report.ignoredExpiredSessionCount === 'number' &&
    report.ignoredExpiredSessionCount >= 0
      ? Math.floor(report.ignoredExpiredSessionCount)
      : 0;
  let ignoredTerminatedPidSessionCount =
    typeof report.ignoredTerminatedPidSessionCount === 'number' &&
    report.ignoredTerminatedPidSessionCount >= 0
      ? Math.floor(report.ignoredTerminatedPidSessionCount)
      : 0;
  const ignoredSystemSessionCount =
    typeof report.ignoredSystemSessionCount === 'number' &&
    report.ignoredSystemSessionCount >= 0
      ? Math.floor(report.ignoredSystemSessionCount)
      : 0;
  const ignoredSystemSessionCheckFailureCount =
    typeof report.ignoredSystemSessionCheckFailureCount === 'number' &&
    report.ignoredSystemSessionCheckFailureCount >= 0
      ? Math.floor(report.ignoredSystemSessionCheckFailureCount)
      : 0;
  const ignoredSharedCrossProcessSessionCount =
    typeof report.ignoredSharedCrossProcessSessionCount === 'number' &&
    report.ignoredSharedCrossProcessSessionCount >= 0
      ? Math.floor(report.ignoredSharedCrossProcessSessionCount)
      : 0;
  const ignoredInvalidPidSessionCount =
    typeof report.ignoredInvalidPidSessionCount === 'number' &&
    report.ignoredInvalidPidSessionCount >= 0
      ? Math.floor(report.ignoredInvalidPidSessionCount)
      : 0;
  const totalRawSessionsExamined =
    typeof report.totalRawSessionsExamined === 'number' &&
    report.totalRawSessionsExamined >= 0
      ? Math.floor(report.totalRawSessionsExamined)
      : report.sessions.length;
  const reportComHresult =
    typeof report.comHresult === 'string' && report.comHresult.trim()
      ? report.comHresult.trim()
      : undefined;

  const validSessions: WindowsAppAudioSessionInfo[] = [];
  let activeSessionCount = 0;
  let inactiveSessionCount = 0;

  for (const rawSess of report.sessions) {
    if (!rawSess || typeof rawSess !== 'object') {
      return baseEmptyResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        'Elemento de sessão inválido no payload Core Audio.'
      );
    }
    const sessObj = rawSess as Record<string, unknown>;

    // 1. Verificar estado Active / Inactive / Expired
    const parsedState = parseRawAudioSessionState(sessObj.state);
    if (!parsedState) {
      return baseEmptyResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Estado de sessão de áudio desconhecido: ${String(sessObj.state)}`
      );
    }
    if (parsedState === 'Expired') {
      ignoredExpiredSessionCount++;
      continue;
    }

    // 2. Verificar PID válido e se o processo terminou durante a consulta
    const pid = typeof sessObj.pid === 'number' ? sessObj.pid : Number(sessObj.pid);
    if (!Number.isInteger(pid) || pid <= 0) {
      ignoredTerminatedPidSessionCount++;
      continue;
    }

    if (sessObj.processTerminated === true) {
      ignoredTerminatedPidSessionCount++;
      runningPidSet.delete(pid);
      continue;
    }

    // 3. Validar se o processo real pertence à allowlist do alvo pedido
    // (Para Microsoft Edge: fail-closed exigindo caminho legítimo + isMicrosoftSigned === true + WinVerifyTrust == 0 + Subject CN/O Microsoft Corporation + validade temporal confirmada; excluindo WebView2/EdgeCore)
    const canonicalProcessName = normalizeCanonicalAllowedProcessName(
      sessObj.processName,
      allowlistEntry.executables,
      sessObj.executablePath,
      sessObj.isMicrosoftSigned,
      {
        winVerifyTrustStatus: sessObj.winVerifyTrustStatus,
        signerSubjectCn: sessObj.signerSubjectCn,
        signerSubjectOrg: sessObj.signerSubjectOrg,
        signerIssuerOrg: sessObj.signerIssuerOrg,
        temporalValidityConfirmed: sessObj.temporalValidityConfirmed,
        hasValidTimestamp: sessObj.hasValidTimestamp,
      }
    );
    if (!canonicalProcessName) {
      ignoredTerminatedPidSessionCount++;
      runningPidSet.delete(pid);
      continue;
    }

    // 4. Validar volume (0-100) e mute (boolean)
    const normalizedVol = normalizeVolumeScalarToPercent(
      sessObj.rawVolumeScalar
    );
    if (!normalizedVol) {
      return baseEmptyResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Volume escalar inválido na sessão PID ${pid}: ${String(sessObj.rawVolumeScalar)}`
      );
    }

    if (typeof sessObj.muted !== 'boolean') {
      return baseEmptyResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Estado de mute inválido na sessão PID ${pid}.`
      );
    }

    runningPidSet.add(pid);

    if (parsedState === 'Active') {
      activeSessionCount++;
    } else {
      inactiveSessionCount++;
    }

    validSessions.push({
      pid,
      processName: canonicalProcessName,
      displayName:
        typeof sessObj.displayName === 'string' && sessObj.displayName.trim()
          ? sessObj.displayName.trim()
          : canonicalProcessName,
      sessionIdentifier: String(sessObj.sessionIdentifier ?? ''),
      sessionInstanceIdentifier: String(sessObj.sessionInstanceIdentifier ?? ''),
      state: parsedState,
      volumePercent: normalizedVol.volumePercent,
      rawVolumeScalar: normalizedVol.rawVolumeScalar,
      volumeScope: 'session_relative_to_endpoint',
      muted: sessObj.muted,
      outputDeviceId: String(sessObj.outputDeviceId ?? ''),
      outputDeviceName:
        typeof sessObj.outputDeviceName === 'string' &&
        sessObj.outputDeviceName.trim()
          ? sessObj.outputDeviceName.trim()
          : 'Default Output Device',
      isDefaultMultimediaDevice: Boolean(sessObj.isDefaultMultimediaDevice),
      isDefaultCommunicationsDevice: Boolean(
        sessObj.isDefaultCommunicationsDevice
      ),
    });
  }

  const runningProcessIds = Array.from(runningPidSet).sort((a, b) => a - b);
  const isAppRunning = runningProcessIds.length > 0;

  let status: WindowsAudioSessionQueryStatus;
  let errorCode: WindowsAudioErrorCode | undefined;
  let errorMessage: string | undefined;

  if (ignoredSystemSessionCheckFailureCount > 0) {
    status = 'EXECUTION_ERROR';
    errorCode = 'COM_ERROR';
    errorMessage = `Falha na identificação de ${ignoredSystemSessionCheckFailureCount} sessão(ões) via IAudioSessionControl2::IsSystemSoundsSession()${
      reportComHresult ? ` (HRESULT ${reportComHresult})` : ''
    }. A consulta foi rejeitada de forma fail-closed para evitar falsos negativos.`;
  } else if (validSessions.length > 0) {
    status = 'OK';
  } else if (isAppRunning) {
    status = 'NO_AUDIO_SESSION';
  } else {
    status = 'APP_NOT_RUNNING';
  }

  const resolvedScope: WindowsAudioQueryScope =
    report.queryScope === 'default_multimedia_render_endpoint'
      ? 'default_multimedia_render_endpoint'
      : queryScope;

  return {
    status,
    requestedTarget,
    resolvedTargetId: allowlistEntry.targetId,
    targetDisplayName: allowlistEntry.displayName,
    allowedExecutables: [...allowlistEntry.executables],
    isAppRunning,
    runningProcessIds,
    queryScope: resolvedScope,
    volumeSemantics: 'individual_session_relative_volume',
    inspectedOutputDevices,
    sessions: validSessions,
    activeSessionCount,
    inactiveSessionCount,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    diagnostics: {
      durationMs,
      inspectedDeviceCount: inspectedOutputDevices.length,
      totalRawSessionsExamined,
      ignoredExpiredSessionCount,
      ignoredTerminatedPidSessionCount,
      ignoredSystemSessionCount,
      ignoredSystemSessionCheckFailureCount,
      ignoredSharedCrossProcessSessionCount,
      ignoredInvalidPidSessionCount,
      ...(reportComHresult ? { comHresult: reportComHresult } : {}),
    },
  };
}

// ============================================================================
// 6. FUNÇÃO PÚBLICA DE CONSULTA DE SESSÕES DE ÁUDIO (READ-ONLY)
// ============================================================================
function getEffectivePlatform(): { platform: NodeJS.Platform; arch: string } {
  return {
    platform: activeAudioEngineTestMock?.simulatePlatform ?? process.platform,
    arch: activeAudioEngineTestMock?.simulateArch ?? process.arch,
  };
}

/**
 * Consulta todas as sessões de áudio Windows Core Audio pertencentes a uma
 * aplicação autorizada da allowlist estática.
 *
 * Operação 100% READ-ONLY: nunca altera volume nem estado de mute.
 */
export async function queryWindowsAppAudioSessions(
  target: string,
  options: WindowsAudioSessionQueryOptions = {}
): Promise<WindowsAudioSessionQueryResult> {
  const startTime = Date.now();
  const requestedTarget = String(target ?? '');
  const queryScope: WindowsAudioQueryScope =
    options.queryScope ?? 'all_active_render_endpoints';
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.min(30000, Math.max(500, Math.floor(options.timeoutMs)))
      : DEFAULT_AUDIO_QUERY_TIMEOUT_MS;

  // 1. Validar target contra a allowlist estática antes de verificar plataforma ou invocar PowerShell
  const allowlistEntry = resolveAuthorizedAudioAppTarget(requestedTarget);
  if (!allowlistEntry) {
    return {
      status: 'TARGET_NOT_AUTHORIZED',
      requestedTarget,
      resolvedTargetId: null,
      targetDisplayName: null,
      allowedExecutables: [],
      isAppRunning: false,
      runningProcessIds: [],
      queryScope,
      volumeSemantics: 'individual_session_relative_volume',
      inspectedOutputDevices: [],
      sessions: [],
      activeSessionCount: 0,
      inactiveSessionCount: 0,
      errorCode: 'TARGET_NOT_IN_ALLOWLIST',
      errorMessage: `O alvo "${requestedTarget}" não pertence à allowlist estática de aplicações autorizadas do Windows Audio Session Engine.`,
      diagnostics: {
        durationMs: Date.now() - startTime,
        inspectedDeviceCount: 0,
        totalRawSessionsExamined: 0,
        ignoredExpiredSessionCount: 0,
        ignoredTerminatedPidSessionCount: 0,
        ignoredSystemSessionCount: 0,
      },
    };
  }

  // 2. Verificar compatibilidade de plataforma (Windows 11 64-bit)
  const { platform, arch } = getEffectivePlatform();
  if (platform !== 'win32' || arch !== 'x64') {
    return {
      status: 'PLATFORM_NOT_SUPPORTED',
      requestedTarget,
      resolvedTargetId: allowlistEntry.targetId,
      targetDisplayName: allowlistEntry.displayName,
      allowedExecutables: [...allowlistEntry.executables],
      isAppRunning: false,
      runningProcessIds: [],
      queryScope,
      volumeSemantics: 'individual_session_relative_volume',
      inspectedOutputDevices: [],
      sessions: [],
      activeSessionCount: 0,
      inactiveSessionCount: 0,
      errorCode: 'PLATFORM_NOT_WIN32_X64',
      errorMessage: `Plataforma atual (${platform}/${arch}) não suportada. O motor Core Audio requer Windows 11 64-bit (win32/x64).`,
      diagnostics: {
        durationMs: Date.now() - startTime,
        inspectedDeviceCount: 0,
        totalRawSessionsExamined: 0,
        ignoredExpiredSessionCount: 0,
        ignoredTerminatedPidSessionCount: 0,
        ignoredSystemSessionCount: 0,
      },
    };
  }

  // 3. Construir e executar o script PowerShell + C# Core Audio (Read-Only)
  const psScript = buildCoreAudioSessionQueryPowerShellScript(
    allowlistEntry.executables,
    queryScope
  );

  const execRes = await executePowerShellEncodedReadOnly(psScript, timeoutMs);
  const durationMs = Date.now() - startTime;

  if (execRes.timedOut) {
    return {
      status: 'EXECUTION_ERROR',
      requestedTarget,
      resolvedTargetId: allowlistEntry.targetId,
      targetDisplayName: allowlistEntry.displayName,
      allowedExecutables: [...allowlistEntry.executables],
      isAppRunning: false,
      runningProcessIds: [],
      queryScope,
      volumeSemantics: 'individual_session_relative_volume',
      inspectedOutputDevices: [],
      sessions: [],
      activeSessionCount: 0,
      inactiveSessionCount: 0,
      errorCode: 'TIMEOUT',
      errorMessage: `A consulta de sessões de áudio excedeu o limite de tempo de ${timeoutMs}ms.`,
      diagnostics: {
        durationMs,
        inspectedDeviceCount: 0,
        totalRawSessionsExamined: 0,
        ignoredExpiredSessionCount: 0,
        ignoredTerminatedPidSessionCount: 0,
        ignoredSystemSessionCount: 0,
      },
    };
  }

  if (execRes.err && !execRes.stdout.trim()) {
    const stderrClean = execRes.stderr.trim();
    return {
      status: 'EXECUTION_ERROR',
      requestedTarget,
      resolvedTargetId: allowlistEntry.targetId,
      targetDisplayName: allowlistEntry.displayName,
      allowedExecutables: [...allowlistEntry.executables],
      isAppRunning: false,
      runningProcessIds: [],
      queryScope,
      volumeSemantics: 'individual_session_relative_volume',
      inspectedOutputDevices: [],
      sessions: [],
      activeSessionCount: 0,
      inactiveSessionCount: 0,
      errorCode: 'POWERSHELL_EXEC_ERROR',
      errorMessage:
        stderrClean ||
        execRes.err.message ||
        'Falha na execução do Windows PowerShell durante a consulta Core Audio.',
      diagnostics: {
        durationMs,
        inspectedDeviceCount: 0,
        totalRawSessionsExamined: 0,
        ignoredExpiredSessionCount: 0,
        ignoredTerminatedPidSessionCount: 0,
        ignoredSystemSessionCount: 0,
      },
    };
  }

  return parseAndClassifyCoreAudioQueryOutput({
    requestedTarget,
    allowlistEntry,
    rawStdout: execRes.stdout,
    queryScope,
    durationMs,
  });
}

// ============================================================================
// 7. PARSER E CLASSIFICADOR DETERMINÍSTICO DE CONTROLO INDIVIDUAL (FASE 11B.3)
// ============================================================================
function normalizeControlFailureReason(
  rawReason: unknown,
  action: WindowsAudioSessionControlAction
): WindowsAudioSessionControlFailureReason {
  if (typeof rawReason === 'string') {
    const clean = rawReason.trim().toUpperCase();
    if (clean === 'NONE' || clean === '') return 'NONE';
    if (
      clean === 'COM_INITIAL_READ_FAILED' ||
      clean === 'INITIAL_READ_FAILED' ||
      clean === 'COM_GET_VOLUME_FAILED' ||
      clean === 'COM_GET_MUTE_FAILED'
    ) {
      return 'COM_INITIAL_READ_FAILED';
    }
    if (clean === 'COM_SET_VOLUME_FAILED') return 'COM_SET_VOLUME_FAILED';
    if (clean === 'COM_SET_MUTE_FAILED') return 'COM_SET_MUTE_FAILED';
    if (clean === 'COM_READBACK_FAILED') return 'COM_READBACK_FAILED';
    if (clean === 'READBACK_VALUE_MISMATCH') return 'READBACK_VALUE_MISMATCH';
    if (clean === 'PROCESS_TERMINATED_DURING_OPERATION') {
      return 'PROCESS_TERMINATED_DURING_OPERATION';
    }
    if (clean === 'PID_IDENTITY_MISMATCH') return 'PID_IDENTITY_MISMATCH';
  }
  return action === 'set_volume' ? 'COM_SET_VOLUME_FAILED' : 'COM_SET_MUTE_FAILED';
}

export function parseAndClassifyCoreAudioControlOutput(params: {
  action: WindowsAudioSessionControlAction;
  requestedTarget: string;
  allowlistEntry: AuthorizedAudioAppAllowlistEntry;
  requestedVolumePercent: number | null;
  requestedVolumeScalar: number | null;
  requestedMuted: boolean | null;
  rawStdout: string;
  queryScope: WindowsAudioQueryScope;
  durationMs: number;
}): WindowsAudioSessionControlResult {
  const {
    action,
    requestedTarget,
    allowlistEntry,
    requestedVolumePercent,
    requestedVolumeScalar,
    requestedMuted,
    rawStdout,
    queryScope,
    durationMs,
  } = params;

  const baseControlErrorResult = (
    status: WindowsAudioSessionControlStatus,
    errorCode?: WindowsAudioControlErrorCode,
    errorMessage?: string,
    comHresult?: string
  ): WindowsAudioSessionControlResult => ({
    ok: false,
    action,
    status,
    requestedTarget,
    resolvedTargetId: allowlistEntry.targetId,
    targetDisplayName: allowlistEntry.displayName,
    allowedExecutables: [...allowlistEntry.executables],
    requestedVolumePercent,
    requestedVolumeScalar,
    requestedMuted,
    isAppRunning: false,
    runningProcessIds: [],
    queryScope,
    volumeSemantics: 'individual_session_relative_volume',
    inspectedOutputDevices: [],
    sessions: [],
    matchedSessionCount: 0,
    appliedSessionCount: 0,
    failedSessionCount: 0,
    activeSessionCount: 0,
    inactiveSessionCount: 0,
    sharedCrossProcessSessionDetected: false,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    diagnostics: {
      durationMs,
      inspectedDeviceCount: 0,
      totalRawSessionsExamined: 0,
      ignoredExpiredSessionCount: 0,
      ignoredTerminatedPidSessionCount: 0,
      ignoredSystemSessionCount: 0,
      ignoredSystemSessionCheckFailureCount: 0,
      ignoredSharedCrossProcessSessionCount: 0,
      ignoredInvalidPidSessionCount: 0,
      processTerminatedDuringOperationCount: 0,
      pidIdentityMismatchCount: 0,
      initialReadFailureCount: 0,
      writeFailureCount: 0,
      readbackFailureCount: 0,
      readbackMismatchCount: 0,
      ...(comHresult ? { comHresult } : {}),
    },
  });

  const trimmed = String(rawStdout ?? '').trim();
  if (!trimmed) {
    return baseControlErrorResult(
      'EXECUTION_ERROR',
      'INVALID_JSON',
      'A operação de controlo no Windows Core Audio devolveu uma resposta vazia.'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseControlErrorResult(
      'EXECUTION_ERROR',
      'INVALID_JSON',
      'Não foi possível fazer parse do JSON devolvido pela operação de controlo Core Audio.'
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return baseControlErrorResult(
      'EXECUTION_ERROR',
      'INVALID_PAYLOAD_SCHEMA',
      'O payload devolvido pela operação de controlo Core Audio não é um objeto JSON válido.'
    );
  }

  const report = parsed as Record<string, unknown>;

  if (
    report.is64BitProcess === false ||
    report.errorCode === 'PLATFORM_NOT_WIN32_X64'
  ) {
    return baseControlErrorResult(
      'PLATFORM_NOT_SUPPORTED',
      'PLATFORM_NOT_WIN32_X64',
      typeof report.errorMessage === 'string' && report.errorMessage
        ? report.errorMessage
        : 'O Windows Audio Session Engine requer Windows 11 64-bit.'
    );
  }

  if (report.ok !== true) {
    const comHresult =
      typeof report.comHresult === 'string' && report.comHresult
        ? report.comHresult
        : undefined;
    const errMsg =
      typeof report.errorMessage === 'string' && report.errorMessage
        ? report.errorMessage
        : 'Erro COM durante o controlo de sessão no Windows Core Audio.';
    return baseControlErrorResult(
      'EXECUTION_ERROR',
      'COM_ERROR',
      errMsg,
      comHresult
    );
  }

  if (
    !Array.isArray(report.runningProcessIds) ||
    !Array.isArray(report.sessions)
  ) {
    return baseControlErrorResult(
      'EXECUTION_ERROR',
      'INVALID_PAYLOAD_SCHEMA',
      'O payload de controlo Core Audio não contém as listas obrigatórias runningProcessIds e sessions.'
    );
  }

  const runningPidSet = new Set<number>();
  for (const rawPid of report.runningProcessIds) {
    const pidNum = typeof rawPid === 'number' ? rawPid : Number(rawPid);
    if (Number.isInteger(pidNum) && pidNum > 0) {
      runningPidSet.add(pidNum);
    }
  }

  const inspectedOutputDevices: WindowsAudioOutputDeviceInfo[] = [];
  if (Array.isArray(report.inspectedOutputDevices)) {
    for (const rawDev of report.inspectedOutputDevices) {
      if (!rawDev || typeof rawDev !== 'object') continue;
      const devObj = rawDev as Record<string, unknown>;
      inspectedOutputDevices.push({
        deviceId: String(devObj.deviceId ?? ''),
        friendlyName: String(devObj.friendlyName ?? 'Output Device'),
        isDefaultMultimedia: Boolean(devObj.isDefaultMultimedia),
        isDefaultCommunications: Boolean(devObj.isDefaultCommunications),
      });
    }
  }

  let ignoredExpiredSessionCount =
    typeof report.ignoredExpiredSessionCount === 'number' &&
    report.ignoredExpiredSessionCount >= 0
      ? Math.floor(report.ignoredExpiredSessionCount)
      : 0;
  let ignoredTerminatedPidSessionCount =
    typeof report.ignoredTerminatedPidSessionCount === 'number' &&
    report.ignoredTerminatedPidSessionCount >= 0
      ? Math.floor(report.ignoredTerminatedPidSessionCount)
      : 0;
  const ignoredSystemSessionCount =
    typeof report.ignoredSystemSessionCount === 'number' &&
    report.ignoredSystemSessionCount >= 0
      ? Math.floor(report.ignoredSystemSessionCount)
      : 0;
  const ignoredSystemSessionCheckFailureCount =
    typeof report.ignoredSystemSessionCheckFailureCount === 'number' &&
    report.ignoredSystemSessionCheckFailureCount >= 0
      ? Math.floor(report.ignoredSystemSessionCheckFailureCount)
      : 0;
  const ignoredSharedCrossProcessSessionCount =
    typeof report.ignoredSharedCrossProcessSessionCount === 'number' &&
    report.ignoredSharedCrossProcessSessionCount >= 0
      ? Math.floor(report.ignoredSharedCrossProcessSessionCount)
      : 0;
  const ignoredInvalidPidSessionCount =
    typeof report.ignoredInvalidPidSessionCount === 'number' &&
    report.ignoredInvalidPidSessionCount >= 0
      ? Math.floor(report.ignoredInvalidPidSessionCount)
      : 0;
  let processTerminatedDuringOperationCount =
    typeof report.processTerminatedDuringOperationCount === 'number' &&
    report.processTerminatedDuringOperationCount >= 0
      ? Math.floor(report.processTerminatedDuringOperationCount)
      : 0;
  let pidIdentityMismatchCount =
    typeof report.pidIdentityMismatchCount === 'number' &&
    report.pidIdentityMismatchCount >= 0
      ? Math.floor(report.pidIdentityMismatchCount)
      : 0;
  let initialReadFailureCount =
    typeof report.initialReadFailureCount === 'number' &&
    report.initialReadFailureCount >= 0
      ? Math.floor(report.initialReadFailureCount)
      : 0;
  let writeFailureCount =
    typeof report.writeFailureCount === 'number' &&
    report.writeFailureCount >= 0
      ? Math.floor(report.writeFailureCount)
      : 0;
  let readbackFailureCount =
    typeof report.readbackFailureCount === 'number' &&
    report.readbackFailureCount >= 0
      ? Math.floor(report.readbackFailureCount)
      : 0;
  let readbackMismatchCount =
    typeof report.readbackMismatchCount === 'number' &&
    report.readbackMismatchCount >= 0
      ? Math.floor(report.readbackMismatchCount)
      : 0;
  const totalRawSessionsExamined =
    typeof report.totalRawSessionsExamined === 'number' &&
    report.totalRawSessionsExamined >= 0
      ? Math.floor(report.totalRawSessionsExamined)
      : report.sessions.length;
  const reportComHresult =
    typeof report.comHresult === 'string' && report.comHresult.trim()
      ? report.comHresult.trim()
      : undefined;

  const controlledSessions: WindowsAppAudioSessionControlInfo[] = [];
  let activeSessionCount = 0;
  let inactiveSessionCount = 0;
  let appliedSessionCount = 0;
  let failedSessionCount = 0;
  let observedInitialReadFailures = 0;

  for (const rawSess of report.sessions) {
    if (!rawSess || typeof rawSess !== 'object') {
      return baseControlErrorResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        'Elemento de sessão inválido no payload de controlo Core Audio.'
      );
    }
    const sessObj = rawSess as Record<string, unknown>;

    const parsedState = parseRawAudioSessionState(sessObj.state);
    if (!parsedState) {
      return baseControlErrorResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Estado de sessão de áudio desconhecido: ${String(sessObj.state)}`
      );
    }
    if (parsedState === 'Expired') {
      ignoredExpiredSessionCount++;
      continue;
    }

    const pid =
      typeof sessObj.pid === 'number' ? sessObj.pid : Number(sessObj.pid);
    if (!Number.isInteger(pid) || pid <= 0) {
      ignoredTerminatedPidSessionCount++;
      continue;
    }

    // Validar positivamente a identidade do processo (e Authenticode no caso do Microsoft Edge)
    const canonicalProcessName = normalizeCanonicalAllowedProcessName(
      sessObj.processName,
      allowlistEntry.executables,
      sessObj.executablePath,
      sessObj.isMicrosoftSigned,
      {
        winVerifyTrustStatus: sessObj.winVerifyTrustStatus,
        signerSubjectCn: sessObj.signerSubjectCn,
        signerSubjectOrg: sessObj.signerSubjectOrg,
        signerIssuerOrg: sessObj.signerIssuerOrg,
        temporalValidityConfirmed: sessObj.temporalValidityConfirmed,
        hasValidTimestamp: sessObj.hasValidTimestamp,
      }
    );
    if (!canonicalProcessName) {
      ignoredTerminatedPidSessionCount++;
      runningPidSet.delete(pid);
      continue;
    }

    let failureReason = normalizeControlFailureReason(
      sessObj.failureReason,
      action
    );
    const isInitialReadFailure = failureReason === 'COM_INITIAL_READ_FAILED';
    if (isInitialReadFailure) {
      observedInitialReadFailures++;
    }

    const rawNormalizedVol = normalizeVolumeScalarToPercent(
      sessObj.rawVolumeScalar
    );
    if (!rawNormalizedVol && !isInitialReadFailure) {
      return baseControlErrorResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Volume escalar inválido na sessão PID ${pid}: ${String(sessObj.rawVolumeScalar)}`
      );
    }
    const normalizedVol = rawNormalizedVol ?? {
      volumePercent: 0,
      rawVolumeScalar: 0,
    };

    if (typeof sessObj.muted !== 'boolean' && !isInitialReadFailure) {
      return baseControlErrorResult(
        'EXECUTION_ERROR',
        'INVALID_PAYLOAD_SCHEMA',
        `Estado de mute inválido na sessão PID ${pid}.`
      );
    }
    const currentMuted =
      typeof sessObj.muted === 'boolean' ? sessObj.muted : false;

    const normalizedPrevVol =
      normalizeVolumeScalarToPercent(sessObj.previousRawVolumeScalar) ??
      normalizedVol;
    const previousMuted =
      typeof sessObj.previousMuted === 'boolean'
        ? sessObj.previousMuted
        : currentMuted;

    let sessionApplied = !isInitialReadFailure && sessObj.applied === true;
    let sessionVerified = !isInitialReadFailure && sessObj.verified === true;

    if (sessObj.processTerminated === true) {
      sessionApplied = false;
      sessionVerified = false;
      if (failureReason === 'NONE') {
        failureReason = 'PROCESS_TERMINATED_DURING_OPERATION';
        processTerminatedDuringOperationCount++;
      }
      runningPidSet.delete(pid);
    } else if (failureReason === 'PID_IDENTITY_MISMATCH') {
      sessionApplied = false;
      sessionVerified = false;
      runningPidSet.delete(pid);
    } else {
      runningPidSet.add(pid);
    }

    // Re-verificação estrita no lado TypeScript (read-after-write fail-closed):
    if (sessionApplied && sessionVerified && failureReason === 'NONE') {
      if (action === 'set_volume') {
        if (
          requestedVolumePercent === null ||
          requestedVolumeScalar === null ||
          !isVolumeReadbackConfirmed(
            requestedVolumePercent,
            requestedVolumeScalar,
            sessObj.rawVolumeScalar
          )
        ) {
          sessionApplied = false;
          sessionVerified = false;
          failureReason = 'READBACK_VALUE_MISMATCH';
          readbackMismatchCount++;
        }
      } else if (action === 'set_mute') {
        if (requestedMuted === null || currentMuted !== requestedMuted) {
          sessionApplied = false;
          sessionVerified = false;
          failureReason = 'READBACK_VALUE_MISMATCH';
          readbackMismatchCount++;
        }
      }
    } else {
      sessionApplied = false;
      sessionVerified = false;
      if (failureReason === 'NONE') {
        failureReason =
          action === 'set_volume'
            ? 'COM_SET_VOLUME_FAILED'
            : 'COM_SET_MUTE_FAILED';
        writeFailureCount++;
      }
    }

    if (sessionApplied && sessionVerified) {
      appliedSessionCount++;
    } else {
      failedSessionCount++;
    }

    if (parsedState === 'Active') {
      activeSessionCount++;
    } else {
      inactiveSessionCount++;
    }

    const writeHresult =
      !isInitialReadFailure &&
      typeof sessObj.writeHresult === 'string' &&
      sessObj.writeHresult.trim()
        ? sessObj.writeHresult.trim()
        : undefined;
    const readbackHresult =
      typeof sessObj.readbackHresult === 'string' &&
      sessObj.readbackHresult.trim()
        ? sessObj.readbackHresult.trim()
        : undefined;

    controlledSessions.push({
      pid,
      processName: canonicalProcessName,
      displayName:
        typeof sessObj.displayName === 'string' && sessObj.displayName.trim()
          ? sessObj.displayName.trim()
          : canonicalProcessName,
      sessionIdentifier: String(sessObj.sessionIdentifier ?? ''),
      sessionInstanceIdentifier: String(
        sessObj.sessionInstanceIdentifier ?? ''
      ),
      state: parsedState,
      volumePercent: normalizedVol.volumePercent,
      rawVolumeScalar: normalizedVol.rawVolumeScalar,
      volumeScope: 'session_relative_to_endpoint',
      muted: currentMuted,
      previousVolumePercent: normalizedPrevVol.volumePercent,
      previousRawVolumeScalar: normalizedPrevVol.rawVolumeScalar,
      previousMuted,
      applied: sessionApplied,
      verified: sessionVerified,
      failureReason,
      ...(writeHresult ? { writeHresult } : {}),
      ...(readbackHresult ? { readbackHresult } : {}),
      outputDeviceId: String(sessObj.outputDeviceId ?? ''),
      outputDeviceName:
        typeof sessObj.outputDeviceName === 'string' &&
        sessObj.outputDeviceName.trim()
          ? sessObj.outputDeviceName.trim()
          : 'Default Output Device',
      isDefaultMultimediaDevice: Boolean(sessObj.isDefaultMultimediaDevice),
      isDefaultCommunicationsDevice: Boolean(
        sessObj.isDefaultCommunicationsDevice
      ),
    });
  }

  const unlistedInitialReadFailures = Math.max(
    0,
    initialReadFailureCount - observedInitialReadFailures
  );
  initialReadFailureCount = Math.max(
    initialReadFailureCount,
    observedInitialReadFailures
  );
  readbackFailureCount = Math.max(
    readbackFailureCount,
    initialReadFailureCount
  );
  failedSessionCount +=
    unlistedInitialReadFailures + ignoredSystemSessionCheckFailureCount;

  const matchedSessionCount =
    controlledSessions.length + unlistedInitialReadFailures;
  const runningProcessIds = Array.from(runningPidSet).sort((a, b) => a - b);
  const isAppRunning = runningProcessIds.length > 0;
  const sharedCrossProcessSessionDetected =
    ignoredSharedCrossProcessSessionCount > 0;
  const systemSessionClassificationFailed =
    ignoredSystemSessionCheckFailureCount > 0;

  let status: WindowsAudioSessionControlStatus;
  let ok = false;
  let errorCode: WindowsAudioControlErrorCode | undefined;
  let errorMessage: string | undefined;

  if (matchedSessionCount === 0) {
    if (systemSessionClassificationFailed) {
      status = 'EXECUTION_ERROR';
      errorCode = 'SYSTEM_SESSION_CLASSIFICATION_FAILED';
      errorMessage = `Falha na identificação de ${ignoredSystemSessionCheckFailureCount} sessão(ões) via IAudioSessionControl2::IsSystemSoundsSession()${
        reportComHresult ? ` (HRESULT ${reportComHresult})` : ''
      }. A operação de controlo para ${allowlistEntry.displayName} foi abortada de forma fail-closed.`;
    } else if (sharedCrossProcessSessionDetected) {
      status = 'SHARED_SESSION_NOT_CONTROLLABLE';
      errorCode = 'CROSS_PROCESS_SHARED_SESSION';
      errorMessage = `Foram detetadas ${ignoredSharedCrossProcessSessionCount} sessão(ões) partilhadas cross-process (AUDCLNT_S_NO_SINGLE_PROCESS) sem nenhuma sessão individual exclusiva pertencente a ${allowlistEntry.displayName}. O controlo individual foi bloqueado por segurança.`;
    } else if (processTerminatedDuringOperationCount > 0) {
      status = 'PROCESS_TERMINATED_DURING_OPERATION';
      errorCode = 'PROCESS_TERMINATED_DURING_OPERATION';
      errorMessage = `O processo de ${allowlistEntry.displayName} terminou durante a operação de controlo de áudio.`;
    } else if (pidIdentityMismatchCount > 0) {
      status = 'PID_IDENTITY_MISMATCH';
      errorCode = 'PID_IDENTITY_MISMATCH';
      errorMessage = `A identidade do processo ou creationTime de ${allowlistEntry.displayName} divergiu durante a validação anti-TOCTOU.`;
    } else if (isAppRunning) {
      status = 'NO_AUDIO_SESSION';
      errorMessage = `${allowlistEntry.displayName} está em execução, mas não possui nenhuma sessão de áudio ativa ou inativa no mixer do Windows.`;
    } else {
      status = 'APP_NOT_RUNNING';
      errorMessage = `${allowlistEntry.displayName} não está em execução.`;
    }
  } else if (
    appliedSessionCount === matchedSessionCount &&
    failedSessionCount === 0 &&
    initialReadFailureCount === 0 &&
    !systemSessionClassificationFailed
  ) {
    if (sharedCrossProcessSessionDetected) {
      status = 'APPLIED_PARTIAL';
      ok = false;
      errorCode = 'CROSS_PROCESS_SHARED_SESSION';
      errorMessage = `A alteração foi confirmada em ${appliedSessionCount} sessão(ões) individual(is) comprovadamente pertencentes a ${allowlistEntry.displayName}, mas ${ignoredSharedCrossProcessSessionCount} sessão(ões) partilhada(s) cross-process (AUDCLNT_S_NO_SINGLE_PROCESS) foram ignoradas por segurança.`;
    } else {
      status = 'APPLIED_ALL';
      ok = true;
    }
  } else if (appliedSessionCount > 0 && failedSessionCount > 0) {
    status = 'APPLIED_PARTIAL';
    ok = false;
    if (
      systemSessionClassificationFailed &&
      appliedSessionCount === matchedSessionCount
    ) {
      errorCode = 'SYSTEM_SESSION_CLASSIFICATION_FAILED';
      errorMessage = `A alteração foi confirmada em ${appliedSessionCount} sessão(ões) de ${allowlistEntry.displayName}, mas ${ignoredSystemSessionCheckFailureCount} sessão(ões) falharam na verificação IAudioSessionControl2::IsSystemSoundsSession()${
        reportComHresult ? ` (HRESULT ${reportComHresult})` : ''
      } e foram rejeitadas por segurança.`;
    } else {
      errorCode = 'PARTIAL_SESSION_UPDATE_FAILURE';
      errorMessage = `A alteração foi confirmada apenas em ${appliedSessionCount} de ${matchedSessionCount} sessão(ões) de ${allowlistEntry.displayName} (${failedSessionCount} falharam).`;
    }
  } else {
    // appliedSessionCount === 0 && matchedSessionCount > 0
    ok = false;
    const hasTerminatedFailure = controlledSessions.some(
      (s) => s.failureReason === 'PROCESS_TERMINATED_DURING_OPERATION'
    );
    const hasPidMismatchFailure = controlledSessions.some(
      (s) => s.failureReason === 'PID_IDENTITY_MISMATCH'
    );
    const hasInitialReadFailure =
      controlledSessions.some(
        (s) => s.failureReason === 'COM_INITIAL_READ_FAILED'
      ) || initialReadFailureCount > 0;
    const hasWriteFailure = controlledSessions.some(
      (s) =>
        s.failureReason === 'COM_SET_VOLUME_FAILED' ||
        s.failureReason === 'COM_SET_MUTE_FAILED'
    );
    const hasReadbackComFailure = controlledSessions.some(
      (s) => s.failureReason === 'COM_READBACK_FAILED'
    );

    if (hasTerminatedFailure || processTerminatedDuringOperationCount > 0) {
      status = 'PROCESS_TERMINATED_DURING_OPERATION';
      errorCode = 'PROCESS_TERMINATED_DURING_OPERATION';
      errorMessage = `O processo de ${allowlistEntry.displayName} terminou durante a alteração/confirmação da sessão de áudio.`;
    } else if (hasPidMismatchFailure || pidIdentityMismatchCount > 0) {
      status = 'PID_IDENTITY_MISMATCH';
      errorCode = 'PID_IDENTITY_MISMATCH';
      errorMessage = `O PID ou creationTime da sessão de ${allowlistEntry.displayName} divergiu durante a verificação de integridade.`;
    } else if (hasWriteFailure || writeFailureCount > 0) {
      status = 'CONTROL_WRITE_FAILED';
      errorCode =
        action === 'set_volume'
          ? 'COM_SET_VOLUME_FAILED'
          : 'COM_SET_MUTE_FAILED';
      errorMessage = `Falha na escrita COM (${errorCode}) ao tentar alterar o áudio individual de ${allowlistEntry.displayName}.`;
    } else if (hasInitialReadFailure) {
      status = 'CONTROL_VERIFICATION_FAILED';
      errorCode = 'COM_INITIAL_READ_FAILED';
      errorMessage = `Falha na leitura COM inicial (GetMasterVolume/GetMute) antes de tentar alterar o áudio de ${allowlistEntry.displayName}. Nenhuma escrita COM foi executada.`;
    } else if (systemSessionClassificationFailed) {
      status = 'EXECUTION_ERROR';
      errorCode = 'SYSTEM_SESSION_CLASSIFICATION_FAILED';
      errorMessage = `Falha na identificação de ${ignoredSystemSessionCheckFailureCount} sessão(ões) via IAudioSessionControl2::IsSystemSoundsSession()${
        reportComHresult ? ` (HRESULT ${reportComHresult})` : ''
      }.`;
    } else {
      status = 'CONTROL_VERIFICATION_FAILED';
      errorCode =
        hasReadbackComFailure || readbackFailureCount > 0
          ? 'COM_READBACK_FAILED'
          : 'READBACK_VALUE_MISMATCH';
      errorMessage =
        errorCode === 'COM_READBACK_FAILED'
          ? `Falha na releitura COM (GetMasterVolume/GetMute) após tentar alterar o áudio de ${allowlistEntry.displayName}.`
          : `O valor lido após a operação não corresponde ao valor solicitado para ${allowlistEntry.displayName}.`;
    }
  }

  const resolvedScope: WindowsAudioQueryScope =
    report.queryScope === 'default_multimedia_render_endpoint'
      ? 'default_multimedia_render_endpoint'
      : queryScope;

  return {
    ok,
    action,
    status,
    requestedTarget,
    resolvedTargetId: allowlistEntry.targetId,
    targetDisplayName: allowlistEntry.displayName,
    allowedExecutables: [...allowlistEntry.executables],
    requestedVolumePercent,
    requestedVolumeScalar,
    requestedMuted,
    isAppRunning,
    runningProcessIds,
    queryScope: resolvedScope,
    volumeSemantics: 'individual_session_relative_volume',
    inspectedOutputDevices,
    sessions: controlledSessions,
    matchedSessionCount,
    appliedSessionCount,
    failedSessionCount,
    activeSessionCount,
    inactiveSessionCount,
    sharedCrossProcessSessionDetected,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    diagnostics: {
      durationMs,
      inspectedDeviceCount: inspectedOutputDevices.length,
      totalRawSessionsExamined,
      ignoredExpiredSessionCount,
      ignoredTerminatedPidSessionCount,
      ignoredSystemSessionCount,
      ignoredSystemSessionCheckFailureCount,
      ignoredSharedCrossProcessSessionCount,
      ignoredInvalidPidSessionCount,
      processTerminatedDuringOperationCount,
      pidIdentityMismatchCount,
      initialReadFailureCount,
      writeFailureCount,
      readbackFailureCount,
      readbackMismatchCount,
      ...(reportComHresult ? { comHresult: reportComHresult } : {}),
    },
  };
}

// ============================================================================
// 8. FUNÇÕES PÚBLICAS DE CONTROLO INDIVIDUAL DE ÁUDIO POR APLICAÇÃO (FASE 11B.3)
// ============================================================================
function createEmptyControlResult(params: {
  action: WindowsAudioSessionControlAction;
  status: WindowsAudioSessionControlStatus;
  requestedTarget: string;
  allowlistEntry: AuthorizedAudioAppAllowlistEntry | null;
  requestedVolumePercent: number | null;
  requestedVolumeScalar: number | null;
  requestedMuted: boolean | null;
  queryScope: WindowsAudioQueryScope;
  durationMs: number;
  errorCode?: WindowsAudioControlErrorCode;
  errorMessage?: string;
}): WindowsAudioSessionControlResult {
  return {
    ok: false,
    action: params.action,
    status: params.status,
    requestedTarget: params.requestedTarget,
    resolvedTargetId: params.allowlistEntry?.targetId ?? null,
    targetDisplayName: params.allowlistEntry?.displayName ?? null,
    allowedExecutables: params.allowlistEntry
      ? [...params.allowlistEntry.executables]
      : [],
    requestedVolumePercent: params.requestedVolumePercent,
    requestedVolumeScalar: params.requestedVolumeScalar,
    requestedMuted: params.requestedMuted,
    isAppRunning: false,
    runningProcessIds: [],
    queryScope: params.queryScope,
    volumeSemantics: 'individual_session_relative_volume',
    inspectedOutputDevices: [],
    sessions: [],
    matchedSessionCount: 0,
    appliedSessionCount: 0,
    failedSessionCount: 0,
    activeSessionCount: 0,
    inactiveSessionCount: 0,
    sharedCrossProcessSessionDetected: false,
    ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    diagnostics: {
      durationMs: params.durationMs,
      inspectedDeviceCount: 0,
      totalRawSessionsExamined: 0,
      ignoredExpiredSessionCount: 0,
      ignoredTerminatedPidSessionCount: 0,
      ignoredSystemSessionCount: 0,
      ignoredSystemSessionCheckFailureCount: 0,
      ignoredSharedCrossProcessSessionCount: 0,
      ignoredInvalidPidSessionCount: 0,
      processTerminatedDuringOperationCount: 0,
      pidIdentityMismatchCount: 0,
      initialReadFailureCount: 0,
      writeFailureCount: 0,
      readbackFailureCount: 0,
      readbackMismatchCount: 0,
    },
  };
}

/**
 * Define o volume individual (0 a 100%) de todas as sessões de áudio Active e Inactive
 * comprovadamente pertencentes a uma aplicação autorizada da allowlist estática,
 * confirmando obrigatoriamente a alteração via leitura nativa posterior (GetMasterVolume).
 */
export async function setWindowsAppAudioVolume(
  target: string,
  volumePercent: number,
  options: WindowsAudioSessionControlOptions = {}
): Promise<WindowsAudioSessionControlResult> {
  const startTime = Date.now();
  const requestedTarget = String(target ?? '');
  const queryScope: WindowsAudioQueryScope =
    options.queryScope ?? 'all_active_render_endpoints';
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.min(30000, Math.max(500, Math.floor(options.timeoutMs)))
      : DEFAULT_AUDIO_QUERY_TIMEOUT_MS;

  // 1. Validar a aplicação contra a allowlist antes de iniciar PowerShell
  const allowlistEntry = resolveAuthorizedAudioAppTarget(requestedTarget);
  if (!allowlistEntry) {
    return createEmptyControlResult({
      action: 'set_volume',
      status: 'TARGET_NOT_AUTHORIZED',
      requestedTarget,
      allowlistEntry: null,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: null,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'TARGET_NOT_IN_ALLOWLIST',
      errorMessage: `O alvo "${requestedTarget}" não pertence à allowlist estática de aplicações autorizadas do Windows Audio Session Engine.`,
    });
  }

  // 2. Validar o nível de volume (exclusivamente números finitos entre 0 e 100) antes de iniciar PowerShell
  const validatedVolume = validateRequestedAudioVolumePercent(volumePercent);
  if (!validatedVolume) {
    return createEmptyControlResult({
      action: 'set_volume',
      status: 'INVALID_VOLUME_LEVEL',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: null,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'INVALID_VOLUME_PERCENT',
      errorMessage: `Valor de volume inválido (${String(volumePercent)}). São aceites exclusivamente números finitos entre 0 e 100.`,
    });
  }

  // 3. Verificar compatibilidade de plataforma (Windows 11 64-bit)
  const { platform, arch } = getEffectivePlatform();
  if (platform !== 'win32' || arch !== 'x64') {
    return createEmptyControlResult({
      action: 'set_volume',
      status: 'PLATFORM_NOT_SUPPORTED',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: validatedVolume.volumePercent,
      requestedVolumeScalar: validatedVolume.volumeScalar,
      requestedMuted: null,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'PLATFORM_NOT_WIN32_X64',
      errorMessage: `Plataforma atual (${platform}/${arch}) não suportada. O motor Core Audio requer Windows 11 64-bit (win32/x64).`,
    });
  }

  // 4. Construir e executar o script PowerShell + C# Core Audio
  const psScript = buildCoreAudioSessionControlPowerShellScript({
    allowedExecutables: allowlistEntry.executables,
    action: 'set_volume',
    targetVolumeScalar: validatedVolume.volumeScalar,
    targetMuted: false,
    queryScope,
  });

  const execRes = await executePowerShellEncodedReadOnly(psScript, timeoutMs);
  const durationMs = Date.now() - startTime;

  if (execRes.timedOut) {
    return createEmptyControlResult({
      action: 'set_volume',
      status: 'EXECUTION_ERROR',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: validatedVolume.volumePercent,
      requestedVolumeScalar: validatedVolume.volumeScalar,
      requestedMuted: null,
      queryScope,
      durationMs,
      errorCode: 'TIMEOUT',
      errorMessage: `A operação de controlo de volume excedeu o limite de tempo de ${timeoutMs}ms.`,
    });
  }

  if (execRes.err && !execRes.stdout.trim()) {
    const stderrClean = execRes.stderr.trim();
    return createEmptyControlResult({
      action: 'set_volume',
      status: 'EXECUTION_ERROR',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: validatedVolume.volumePercent,
      requestedVolumeScalar: validatedVolume.volumeScalar,
      requestedMuted: null,
      queryScope,
      durationMs,
      errorCode: 'POWERSHELL_EXEC_ERROR',
      errorMessage:
        stderrClean ||
        execRes.err.message ||
        'Falha na execução do Windows PowerShell durante o controlo de volume Core Audio.',
    });
  }

  return parseAndClassifyCoreAudioControlOutput({
    action: 'set_volume',
    requestedTarget,
    allowlistEntry,
    requestedVolumePercent: validatedVolume.volumePercent,
    requestedVolumeScalar: validatedVolume.volumeScalar,
    requestedMuted: null,
    rawStdout: execRes.stdout,
    queryScope,
    durationMs,
  });
}

/**
 * Silencia (muted = true) ou reativa o som (muted = false) individualmente em todas
 * as sessões de áudio Active e Inactive comprovadamente pertencentes a uma aplicação
 * autorizada da allowlist estática, confirmando obrigatoriamente a alteração via
 * leitura nativa posterior (GetMute).
 */
export async function setWindowsAppAudioMute(
  target: string,
  muted: boolean,
  options: WindowsAudioSessionControlOptions = {}
): Promise<WindowsAudioSessionControlResult> {
  const startTime = Date.now();
  const requestedTarget = String(target ?? '');
  const queryScope: WindowsAudioQueryScope =
    options.queryScope ?? 'all_active_render_endpoints';
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.min(30000, Math.max(500, Math.floor(options.timeoutMs)))
      : DEFAULT_AUDIO_QUERY_TIMEOUT_MS;

  // 1. Validar a aplicação contra a allowlist antes de iniciar PowerShell
  const allowlistEntry = resolveAuthorizedAudioAppTarget(requestedTarget);
  if (!allowlistEntry) {
    return createEmptyControlResult({
      action: 'set_mute',
      status: 'TARGET_NOT_AUTHORIZED',
      requestedTarget,
      allowlistEntry: null,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: typeof muted === 'boolean' ? muted : null,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'TARGET_NOT_IN_ALLOWLIST',
      errorMessage: `O alvo "${requestedTarget}" não pertence à allowlist estática de aplicações autorizadas do Windows Audio Session Engine.`,
    });
  }

  // 2. Validar parâmetro booleano de mute antes de iniciar PowerShell
  if (typeof muted !== 'boolean') {
    return createEmptyControlResult({
      action: 'set_mute',
      status: 'EXECUTION_ERROR',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: null,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'INVALID_MUTE_VALUE',
      errorMessage: `Parâmetro muted inválido (${String(muted)}). É exigido um booleano estrito (true ou false).`,
    });
  }

  // 3. Verificar compatibilidade de plataforma (Windows 11 64-bit)
  const { platform, arch } = getEffectivePlatform();
  if (platform !== 'win32' || arch !== 'x64') {
    return createEmptyControlResult({
      action: 'set_mute',
      status: 'PLATFORM_NOT_SUPPORTED',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: muted,
      queryScope,
      durationMs: Date.now() - startTime,
      errorCode: 'PLATFORM_NOT_WIN32_X64',
      errorMessage: `Plataforma atual (${platform}/${arch}) não suportada. O motor Core Audio requer Windows 11 64-bit (win32/x64).`,
    });
  }

  // 4. Construir e executar o script PowerShell + C# Core Audio
  const psScript = buildCoreAudioSessionControlPowerShellScript({
    allowedExecutables: allowlistEntry.executables,
    action: 'set_mute',
    targetVolumeScalar: 0,
    targetMuted: muted,
    queryScope,
  });

  const execRes = await executePowerShellEncodedReadOnly(psScript, timeoutMs);
  const durationMs = Date.now() - startTime;

  if (execRes.timedOut) {
    return createEmptyControlResult({
      action: 'set_mute',
      status: 'EXECUTION_ERROR',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: muted,
      queryScope,
      durationMs,
      errorCode: 'TIMEOUT',
      errorMessage: `A operação de controlo de mute excedeu o limite de tempo de ${timeoutMs}ms.`,
    });
  }

  if (execRes.err && !execRes.stdout.trim()) {
    const stderrClean = execRes.stderr.trim();
    return createEmptyControlResult({
      action: 'set_mute',
      status: 'EXECUTION_ERROR',
      requestedTarget,
      allowlistEntry,
      requestedVolumePercent: null,
      requestedVolumeScalar: null,
      requestedMuted: muted,
      queryScope,
      durationMs,
      errorCode: 'POWERSHELL_EXEC_ERROR',
      errorMessage:
        stderrClean ||
        execRes.err.message ||
        'Falha na execução do Windows PowerShell durante o controlo de mute Core Audio.',
    });
  }

  return parseAndClassifyCoreAudioControlOutput({
    action: 'set_mute',
    requestedTarget,
    allowlistEntry,
    requestedVolumePercent: null,
    requestedVolumeScalar: null,
    requestedMuted: muted,
    rawStdout: execRes.stdout,
    queryScope,
    durationMs,
  });
}
