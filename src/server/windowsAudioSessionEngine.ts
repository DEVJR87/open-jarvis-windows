import { execFile } from 'child_process';
import { deflateRawSync } from 'zlib';

// ============================================================================
// J.A.R.V.I.S. / STARK OS — V6-B3
// FASE 11B.1 — WINDOWS AUDIO SESSION ENGINE (READ-ONLY OPERACIONAL)
// ============================================================================
// Módulo independente de consulta e enumeração de sessões de áudio por aplicação
// via Windows Core Audio (IMMDeviceEnumerator, IMMDeviceCollection, IMMDevice,
// IPropertyStore, IAudioSessionManager2, IAudioSessionEnumerator,
// IAudioSessionControl2, ISimpleAudioVolume).
//
// GARANTIA DE SEGURANÇA (FASE 11B.1):
// - Estritamente READ-ONLY ao nível operacional de áudio.
// - Nenhuma invocação de métodos de escrita de volume/mute, endpoints master
//   ou simulação de teclas virtuais de multimédia.
// - Os slots de escrita nas vtables COM estão isolados como placeholders
//   reservados não invocáveis.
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
using System.Runtime.InteropServices;

namespace StarkCoreAudioReadOnly {
  [StructLayout(LayoutKind.Sequential)]
  public struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPVARIANT {
    public ushort vt;
    public ushort wReserved1;
    public ushort wReserved2;
    public ushort wReserved3;
    public IntPtr p;
    public int p2;
  }

  [ComImport]
  [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint cProps);
    [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
    [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    [PreserveSig] int _VtableReservedSetValue();
    [PreserveSig] int _VtableReservedCommit();
  }

  [ComImport]
  [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    [PreserveSig] int OpenPropertyStore(uint stgmAccess, out IPropertyStore ppProperties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    [PreserveSig] int GetState(out uint pdwState);
  }

  [ComImport]
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint pcDevices);
    [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
  }

  [ComImport]
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
    [PreserveSig] int _VtableReservedRegisterCallback();
    [PreserveSig] int _VtableReservedUnregisterCallback();
  }

  [ComImport]
  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int SessionCount);
    [PreserveSig] int GetSession(int SessionCount, [MarshalAs(UnmanagedType.IUnknown)] out object Session);
  }

  [ComImport]
  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionManager2 {
    [PreserveSig] int _VtableReservedGetAudioSessionControl();
    [PreserveSig] int _VtableReservedGetSimpleAudioVolume();
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
    [PreserveSig] int _VtableReservedRegisterSessionNotification();
    [PreserveSig] int _VtableReservedUnregisterSessionNotification();
    [PreserveSig] int _VtableReservedRegisterDuckNotification();
    [PreserveSig] int _VtableReservedUnregisterDuckNotification();
  }

  [ComImport]
  [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int pRetVal);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int _VtableReservedSetDisplayName();
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int _VtableReservedSetIconPath();
    [PreserveSig] int GetGroupingParam(out Guid pRetVal);
    [PreserveSig] int _VtableReservedSetGroupingParam();
    [PreserveSig] int _VtableReservedRegisterAudioSessionNotification();
    [PreserveSig] int _VtableReservedUnregisterAudioSessionNotification();
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    [PreserveSig] int GetProcessId(out uint pRetVal);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int _VtableReservedSetDuckingPreference();
  }

  [ComImport]
  [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface ISimpleAudioVolume {
    [PreserveSig] int _VtableReservedSlot0_Unused();
    [PreserveSig] int GetMasterVolume(out float pfLevel);
    [PreserveSig] int _VtableReservedSlot2_Unused();
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  }

  public class OutputDeviceRecord {
    public string deviceId;
    public string friendlyName;
    public bool isDefaultMultimedia;
    public bool isDefaultCommunications;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct WINTRUST_FILE_INFO {
    public uint cbStruct;
    public IntPtr pcwszFilePath;
    public IntPtr hFile;
    public IntPtr pgKnownSubject;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct WINTRUST_DATA {
    public uint cbStruct;
    public IntPtr pPolicyCallbackData;
    public IntPtr pSIPClientData;
    public uint dwUIChoice;
    public uint fdwRevocationChecks;
    public uint dwUnionChoice;
    public IntPtr pFile;
    public uint dwStateAction;
    public IntPtr hWVTStateData;
    public IntPtr pwszURLReference;
    public uint dwProvFlags;
    public uint dwUIContext;
    public IntPtr pSignatureSettings;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct CRYPT_PROVIDER_SGNR_HEADER {
    public uint cbStruct;
    public uint sftVerifyAsOfLow;
    public uint sftVerifyAsOfHigh;
    public uint csCertChain;
    public IntPtr pasCertChain;
    public uint dwSignerType;
    public IntPtr psSigner;
    public uint dwError;
    public uint csCounterSigners;
    public IntPtr pasCounterSigners;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct CRYPT_PROVIDER_CERT_HEADER {
    public uint cbStruct;
    public IntPtr pCert;
    public int fCommercial;
    public int fTrustedRoot;
    public int fSelfSigned;
    public int fTestCert;
    public uint dwRevokedReason;
    public uint dwConfidence;
    public uint dwError;
  }

  public class AuthenticodeVerificationEntry {
    public bool isMicrosoftSigned;
    public int winVerifyTrustStatus;
    public string signerSubjectCn;
    public string signerSubjectOrg;
    public string signerIssuerOrg;
    public bool temporalValidityConfirmed;
    public bool hasValidTimestamp;
  }

  public class AudioSessionRecord {
    public int pid;
    public string processName;
    public string executablePath;
    public bool isMicrosoftSigned;
    public int winVerifyTrustStatus;
    public string signerSubjectCn;
    public string signerSubjectOrg;
    public string signerIssuerOrg;
    public bool temporalValidityConfirmed;
    public bool hasValidTimestamp;
    public bool processTerminated;
    public string displayName;
    public string sessionIdentifier;
    public string sessionInstanceIdentifier;
    public string state;
    public float rawVolumeScalar;
    public bool muted;
    public string outputDeviceId;
    public string outputDeviceName;
    public bool isDefaultMultimediaDevice;
    public bool isDefaultCommunicationsDevice;
  }

  public class QueryExecutionReport {
    public bool ok;
    public bool is64BitProcess;
    public string errorCode;
    public string errorMessage;
    public string comHresult;
    public string queryScope;
    public int[] runningProcessIds;
    public OutputDeviceRecord[] inspectedOutputDevices;
    public AudioSessionRecord[] sessions;
    public int totalRawSessionsExamined;
    public int ignoredExpiredSessionCount;
    public int ignoredTerminatedPidSessionCount;
    public int ignoredSystemSessionCount;
  }

  public static class AudioSessionInspector {
    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern int CoInitializeEx(IntPtr pvReserved, uint dwCoInit);

    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern void CoUninitialize();

    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern int CoCreateInstance(
      ref Guid rclsid,
      IntPtr pUnkOuter,
      uint dwClsContext,
      ref Guid riid,
      [MarshalAs(UnmanagedType.IUnknown)] out object ppv
    );

    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(
      uint dwDesiredAccess,
      [MarshalAs(UnmanagedType.Bool)] bool bInheritHandle,
      int dwProcessId
    );

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(
      IntPtr hProcess,
      uint dwFlags,
      System.Text.StringBuilder lpExeName,
      ref int lpdwSize
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("wintrust.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern int WinVerifyTrust(
      IntPtr hwnd,
      ref Guid pgActionID,
      IntPtr pWVTData
    );

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperProvDataFromStateData(IntPtr hStateData);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperGetProvSignerFromChain(
      IntPtr pProvData,
      uint idxSigner,
      [MarshalAs(UnmanagedType.Bool)] bool fCounterSigner,
      uint idxCounterSigner
    );

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperGetProvCertFromChain(
      IntPtr pSgnr,
      uint idxCert
    );

    [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint CertGetNameStringW(
      IntPtr pCertContext,
      uint dwType,
      uint dwFlags,
      IntPtr pvTypePara,
      System.Text.StringBuilder pszNameString,
      uint cchNameString
    );

    private static void SafeRelease(object comObj, List<object> releasedRcws) {
      if (comObj == null) return;
      if (!Marshal.IsComObject(comObj)) return;
      for (int i = 0; i < releasedRcws.Count; i++) {
        if (object.ReferenceEquals(releasedRcws[i], comObj)) {
          return;
        }
      }
      releasedRcws.Add(comObj);
      try {
        Marshal.FinalReleaseComObject(comObj);
      } catch {
      }
    }

    private static string TryReadProcessExecutablePath(Process proc) {
      if (proc == null) return "";
      try {
        int pid = proc.Id;
        if (pid > 0) {
          IntPtr hProc = OpenProcess(0x1000, false, pid);
          if (hProc != IntPtr.Zero) {
            try {
              System.Text.StringBuilder sb = new System.Text.StringBuilder(1024);
              int cap = sb.Capacity;
              if (QueryFullProcessImageNameW(hProc, 0, sb, ref cap) && cap > 0) {
                return sb.ToString(0, cap);
              }
            } finally {
              CloseHandle(hProc);
            }
          }
        }
      } catch {
      }
      try {
        if (proc.MainModule != null && !string.IsNullOrEmpty(proc.MainModule.FileName)) {
          return proc.MainModule.FileName;
        }
      } catch {
      }
      return "";
    }

    private static bool IsEdgeWebViewProcess(string rawProcName, string exePath) {
      if (!string.IsNullOrEmpty(rawProcName)) {
        if (string.Equals(rawProcName, "msedgewebview2", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(rawProcName, "msedgewebview2.exe", StringComparison.OrdinalIgnoreCase) ||
            rawProcName.IndexOf("webview2", StringComparison.OrdinalIgnoreCase) >= 0) {
          return true;
        }
      }
      if (!string.IsNullOrEmpty(exePath)) {
        string norm = exePath.Replace('/', '\\');
        if (norm.IndexOf("\\EdgeWebView\\", StringComparison.OrdinalIgnoreCase) >= 0 ||
            norm.IndexOf("\\EdgeCore\\", StringComparison.OrdinalIgnoreCase) >= 0 ||
            norm.EndsWith("\\msedgewebview2.exe", StringComparison.OrdinalIgnoreCase)) {
          return true;
        }
      }
      return false;
    }

    private static bool IsLegitimateMicrosoftEdgeBrowserPath(string exePath) {
      if (string.IsNullOrEmpty(exePath)) return false;
      string norm = exePath.Trim().Replace('/', '\\');
      if (norm.StartsWith("\\\\") || norm.IndexOf("..", StringComparison.Ordinal) >= 0) {
        return false;
      }
      if (IsEdgeWebViewProcess("msedge.exe", norm)) {
        return false;
      }
      string sysPattern = @"^[a-zA-Z]:\\Program Files(?: \(x86\))?\\Microsoft\\Edge(?: (?:Beta|Dev|Canary))?\\Application\\(?:[0-9]+(?:\.[0-9]+){1,3}\\)*msedge\.exe$";
      string usrPattern = @"^[a-zA-Z]:\\Users\\[^\\/:*?""<>|]+\\AppData\\Local\\Microsoft\\Edge(?: (?:Beta|Dev|Canary))?\\Application\\(?:[0-9]+(?:\.[0-9]+){1,3}\\)*msedge\.exe$";
      return System.Text.RegularExpressions.Regex.IsMatch(norm, sysPattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase) ||
             System.Text.RegularExpressions.Regex.IsMatch(norm, usrPattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }

    private static string ReadCertOidAttribute(IntPtr pCertContext, string oidAnsi, uint dwFlags) {
      if (pCertContext == IntPtr.Zero || string.IsNullOrEmpty(oidAnsi)) return "";
      IntPtr pOid = IntPtr.Zero;
      try {
        pOid = Marshal.StringToCoTaskMemAnsi(oidAnsi);
        uint needed = CertGetNameStringW(pCertContext, 3, dwFlags, pOid, null, 0);
        if (needed <= 1) return "";
        System.Text.StringBuilder sb = new System.Text.StringBuilder((int)needed);
        uint written = CertGetNameStringW(pCertContext, 3, dwFlags, pOid, sb, needed);
        if (written <= 1) return "";
        return sb.ToString().Trim();
      } catch {
        return "";
      } finally {
        if (pOid != IntPtr.Zero) {
          Marshal.FreeCoTaskMem(pOid);
        }
      }
    }

    private static AuthenticodeVerificationEntry VerifyMicrosoftAuthenticodeSignature(
      string exePath,
      Dictionary<string, AuthenticodeVerificationEntry> sigCache
    ) {
      AuthenticodeVerificationEntry failEntry = new AuthenticodeVerificationEntry();
      failEntry.isMicrosoftSigned = false;
      failEntry.winVerifyTrustStatus = -1;
      failEntry.signerSubjectCn = "";
      failEntry.signerSubjectOrg = "";
      failEntry.signerIssuerOrg = "";
      failEntry.temporalValidityConfirmed = false;
      failEntry.hasValidTimestamp = false;

      if (string.IsNullOrEmpty(exePath)) return failEntry;

      string cacheKey = null;
      try {
        System.IO.FileInfo fi = new System.IO.FileInfo(exePath);
        if (!fi.Exists) return failEntry;
        cacheKey = string.Format(
          "{0}|{1}|{2}",
          fi.FullName.ToLowerInvariant(),
          fi.Length,
          fi.LastWriteTimeUtc.Ticks
        );
      } catch {
        return failEntry;
      }

      if (sigCache != null && cacheKey != null && sigCache.ContainsKey(cacheKey)) {
        return sigCache[cacheKey];
      }

      AuthenticodeVerificationEntry entry = new AuthenticodeVerificationEntry();
      entry.isMicrosoftSigned = false;
      entry.winVerifyTrustStatus = -1;
      entry.signerSubjectCn = "";
      entry.signerSubjectOrg = "";
      entry.signerIssuerOrg = "";
      entry.temporalValidityConfirmed = false;
      entry.hasValidTimestamp = false;

      IntPtr pFilePathUni = IntPtr.Zero;
      IntPtr pFileInfo = IntPtr.Zero;
      IntPtr pWvtData = IntPtr.Zero;
      bool verifyInvoked = false;
      WINTRUST_DATA wtd = new WINTRUST_DATA();
      Guid actionGenericVerifyV2 = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");

      try {
        pFilePathUni = Marshal.StringToCoTaskMemUni(exePath);

        WINTRUST_FILE_INFO fileInfo = new WINTRUST_FILE_INFO();
        fileInfo.cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_FILE_INFO));
        fileInfo.pcwszFilePath = pFilePathUni;
        fileInfo.hFile = IntPtr.Zero;
        fileInfo.pgKnownSubject = IntPtr.Zero;

        pFileInfo = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(WINTRUST_FILE_INFO)));
        Marshal.StructureToPtr(fileInfo, pFileInfo, false);

        const uint WTD_UI_NONE = 2;
        const uint WTD_REVOKE_WHOLECHAIN = 1;
        const uint WTD_CHOICE_FILE = 1;
        const uint WTD_STATEACTION_VERIFY = 1;
        const uint WTD_REVOCATION_CHECK_CHAIN = 0x00000040;
        const uint WTD_CACHE_ONLY_URL_RETRIEVAL = 0x00001000;

        wtd.cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_DATA));
        wtd.pPolicyCallbackData = IntPtr.Zero;
        wtd.pSIPClientData = IntPtr.Zero;
        wtd.dwUIChoice = WTD_UI_NONE;
        wtd.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
        wtd.dwUnionChoice = WTD_CHOICE_FILE;
        wtd.pFile = pFileInfo;
        wtd.dwStateAction = WTD_STATEACTION_VERIFY;
        wtd.hWVTStateData = IntPtr.Zero;
        wtd.pwszURLReference = IntPtr.Zero;
        wtd.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_CHAIN;
        wtd.dwUIContext = 0;
        wtd.pSignatureSettings = IntPtr.Zero;

        pWvtData = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(WINTRUST_DATA)));
        Marshal.StructureToPtr(wtd, pWvtData, false);

        verifyInvoked = true;
        int trustStatus = WinVerifyTrust(IntPtr.Zero, ref actionGenericVerifyV2, pWvtData);
        wtd = (WINTRUST_DATA)Marshal.PtrToStructure(pWvtData, typeof(WINTRUST_DATA));
        entry.winVerifyTrustStatus = trustStatus;

        if (trustStatus == 0 && wtd.hWVTStateData != IntPtr.Zero) {
          IntPtr pProvData = WTHelperProvDataFromStateData(wtd.hWVTStateData);
          if (pProvData != IntPtr.Zero) {
            IntPtr pProvSigner = WTHelperGetProvSignerFromChain(pProvData, 0, false, 0);
            if (pProvSigner != IntPtr.Zero) {
              CRYPT_PROVIDER_SGNR_HEADER sgnrHeader =
                (CRYPT_PROVIDER_SGNR_HEADER)Marshal.PtrToStructure(
                  pProvSigner,
                  typeof(CRYPT_PROVIDER_SGNR_HEADER)
                );

              IntPtr pProvCert = WTHelperGetProvCertFromChain(pProvSigner, 0);
              if (pProvCert != IntPtr.Zero && sgnrHeader.dwError == 0) {
                CRYPT_PROVIDER_CERT_HEADER certHeader =
                  (CRYPT_PROVIDER_CERT_HEADER)Marshal.PtrToStructure(
                    pProvCert,
                    typeof(CRYPT_PROVIDER_CERT_HEADER)
                  );
                if (certHeader.pCert != IntPtr.Zero &&
                    certHeader.fTestCert == 0 &&
                    certHeader.dwRevokedReason == 0 &&
                    certHeader.dwError == 0) {
                  string subjectCn = ReadCertOidAttribute(certHeader.pCert, "2.5.4.3", 0);
                  string subjectOrg = ReadCertOidAttribute(certHeader.pCert, "2.5.4.10", 0);
                  string issuerOrg = ReadCertOidAttribute(certHeader.pCert, "2.5.4.10", 1);

                  entry.signerSubjectCn = subjectCn;
                  entry.signerSubjectOrg = subjectOrg;
                  entry.signerIssuerOrg = issuerOrg;

                  if (string.Equals(subjectCn, "Microsoft Corporation", StringComparison.Ordinal) &&
                      string.Equals(subjectOrg, "Microsoft Corporation", StringComparison.Ordinal)) {
                    bool temporalValid = false;
                    bool hasCounterTimestamp = false;
                    bool ekuValid = true;
                    try {
                      long verifyAsOfFileTime =
                        ((long)sgnrHeader.sftVerifyAsOfHigh << 32) | (uint)sgnrHeader.sftVerifyAsOfLow;
                      if (sgnrHeader.csCounterSigners > 0) {
                        IntPtr pCounterSgnr = WTHelperGetProvSignerFromChain(pProvData, 0, true, 0);
                        if (pCounterSgnr != IntPtr.Zero) {
                          CRYPT_PROVIDER_SGNR_HEADER counterHeader =
                            (CRYPT_PROVIDER_SGNR_HEADER)Marshal.PtrToStructure(
                              pCounterSgnr,
                              typeof(CRYPT_PROVIDER_SGNR_HEADER)
                            );
                          if (counterHeader.dwError == 0) {
                            hasCounterTimestamp = true;
                          }
                        }
                      }

                      System.Security.Cryptography.X509Certificates.X509Certificate2 managedCert =
                        new System.Security.Cryptography.X509Certificates.X509Certificate2(certHeader.pCert);
                      DateTime notBeforeUtc = managedCert.NotBefore.ToUniversalTime();
                      DateTime notAfterUtc = managedCert.NotAfter.ToUniversalTime();
                      DateTime nowUtc = DateTime.UtcNow;

                      if (verifyAsOfFileTime > 0) {
                        DateTime verifyAsOfUtc = DateTime.FromFileTimeUtc(verifyAsOfFileTime);
                        bool validAtVerifyTime =
                          (verifyAsOfUtc >= notBeforeUtc && verifyAsOfUtc <= notAfterUtc);
                        bool currentlyValid =
                          (nowUtc >= notBeforeUtc && nowUtc <= notAfterUtc);
                        if (validAtVerifyTime && (currentlyValid || hasCounterTimestamp)) {
                          temporalValid = true;
                        }
                      }

                      foreach (System.Security.Cryptography.X509Certificates.X509Extension ext in managedCert.Extensions) {
                        System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension eku =
                          ext as System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension;
                        if (eku != null) {
                          bool hasCodeSigningOid = false;
                          foreach (System.Security.Cryptography.Oid oid in eku.EnhancedKeyUsages) {
                            if (oid != null && string.Equals(oid.Value, "1.3.6.1.5.5.7.3.3", StringComparison.Ordinal)) {
                              hasCodeSigningOid = true;
                              break;
                            }
                          }
                          if (!hasCodeSigningOid) {
                            ekuValid = false;
                          }
                        }
                      }
                    } catch {
                      temporalValid = false;
                      ekuValid = false;
                    }

                    entry.hasValidTimestamp = hasCounterTimestamp;
                    entry.temporalValidityConfirmed = temporalValid;
                    if (temporalValid && ekuValid) {
                      entry.isMicrosoftSigned = true;
                    }
                  }
                }
              }
            }
          }
        }
      } catch {
        entry.isMicrosoftSigned = false;
        entry.temporalValidityConfirmed = false;
      } finally {
        if (verifyInvoked && pWvtData != IntPtr.Zero && wtd.hWVTStateData != IntPtr.Zero) {
          try {
            const uint WTD_STATEACTION_CLOSE = 2;
            wtd.dwStateAction = WTD_STATEACTION_CLOSE;
            Marshal.StructureToPtr(wtd, pWvtData, false);
            WinVerifyTrust(IntPtr.Zero, ref actionGenericVerifyV2, pWvtData);
          } catch {
          }
        }
        if (pWvtData != IntPtr.Zero) {
          try { Marshal.FreeCoTaskMem(pWvtData); } catch { }
        }
        if (pFileInfo != IntPtr.Zero) {
          try { Marshal.FreeCoTaskMem(pFileInfo); } catch { }
        }
        if (pFilePathUni != IntPtr.Zero) {
          try { Marshal.FreeCoTaskMem(pFilePathUni); } catch { }
        }
      }

      if (sigCache != null && cacheKey != null) {
        sigCache[cacheKey] = entry;
      }
      return entry;
    }

    private static string MatchAllowedExe(
      string rawProcName,
      string exePath,
      string[] allowedExes,
      Dictionary<string, AuthenticodeVerificationEntry> sigCache,
      out AuthenticodeVerificationEntry authOut
    ) {
      authOut = new AuthenticodeVerificationEntry();
      authOut.isMicrosoftSigned = false;
      authOut.winVerifyTrustStatus = -1;
      authOut.signerSubjectCn = "";
      authOut.signerSubjectOrg = "";
      authOut.signerIssuerOrg = "";
      authOut.temporalValidityConfirmed = false;
      authOut.hasValidTimestamp = false;

      if (string.IsNullOrEmpty(rawProcName) || allowedExes == null) return null;
      if (IsEdgeWebViewProcess(rawProcName, exePath)) return null;
      string candidate = rawProcName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
        ? rawProcName
        : (rawProcName + ".exe");
      for (int i = 0; i < allowedExes.Length; i++) {
        if (string.Equals(candidate, allowedExes[i], StringComparison.OrdinalIgnoreCase)) {
          if (string.Equals(allowedExes[i], "msedge.exe", StringComparison.OrdinalIgnoreCase)) {
            if (!IsLegitimateMicrosoftEdgeBrowserPath(exePath)) {
              return null;
            }
            AuthenticodeVerificationEntry verified = VerifyMicrosoftAuthenticodeSignature(exePath, sigCache);
            authOut = verified;
            if (verified == null ||
                !verified.isMicrosoftSigned ||
                !verified.temporalValidityConfirmed ||
                verified.winVerifyTrustStatus != 0) {
              return null;
            }
          }
          return allowedExes[i];
        }
      }
      return null;
    }

    private static string ReadDeviceFriendlyName(IMMDevice device, string fallbackId, List<object> releasedRcws) {
      IPropertyStore propStore = null;
      try {
        int hr = device.OpenPropertyStore(0, out propStore);
        if (hr < 0 || propStore == null) return fallbackId;
        PROPERTYKEY pkey = new PROPERTYKEY();
        pkey.fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0");
        pkey.pid = 14;
        PROPVARIANT pv = new PROPVARIANT();
        int hrVal = propStore.GetValue(ref pkey, out pv);
        if (hrVal >= 0) {
          try {
            if (pv.vt == 31 && pv.p != IntPtr.Zero) {
              string name = Marshal.PtrToStringUni(pv.p);
              if (!string.IsNullOrEmpty(name)) return name;
            }
          } finally {
            PropVariantClear(ref pv);
          }
        }
      } catch {
      } finally {
        SafeRelease(propStore, releasedRcws);
      }
      return fallbackId;
    }

    private static string GetEndpointIdSafe(IMMDevice device) {
      if (device == null) return "";
      try {
        string id = null;
        int hr = device.GetId(out id);
        if (hr >= 0 && !string.IsNullOrEmpty(id)) return id;
      } catch {
      }
      return "";
    }

    public static QueryExecutionReport QuerySessions(string[] allowedExecutables, string requestedScope) {
      QueryExecutionReport report = new QueryExecutionReport();
      report.ok = false;
      report.is64BitProcess = Environment.Is64BitProcess;
      report.queryScope = string.IsNullOrEmpty(requestedScope) ? "all_active_render_endpoints" : requestedScope;
      report.runningProcessIds = new int[0];
      report.inspectedOutputDevices = new OutputDeviceRecord[0];
      report.sessions = new AudioSessionRecord[0];

      if (!Environment.Is64BitProcess) {
        report.errorCode = "PLATFORM_NOT_WIN32_X64";
        report.errorMessage = "O processo PowerShell/CoreAudio não está a correr em modo 64-bit.";
        return report;
      }

      List<int> runningPidList = new List<int>();
      Dictionary<int, string> liveWindowTitles = new Dictionary<int, string>();
      Dictionary<string, AuthenticodeVerificationEntry> signatureCache =
        new Dictionary<string, AuthenticodeVerificationEntry>(StringComparer.Ordinal);
      Process[] snapshotProcs = null;
      try {
        snapshotProcs = Process.GetProcesses();
        for (int i = 0; i < snapshotProcs.Length; i++) {
          Process proc = snapshotProcs[i];
          try {
            string snapExePath = TryReadProcessExecutablePath(proc);
            AuthenticodeVerificationEntry snapAuth = null;
            string matchedExe = MatchAllowedExe(proc.ProcessName, snapExePath, allowedExecutables, signatureCache, out snapAuth);
            if (matchedExe != null) {
              bool exited = false;
              try { exited = proc.HasExited; } catch { exited = false; }
              if (!exited) {
                int pid = proc.Id;
                if (!runningPidList.Contains(pid)) {
                  runningPidList.Add(pid);
                }
                try {
                  if (!string.IsNullOrEmpty(proc.MainWindowTitle)) {
                    liveWindowTitles[pid] = proc.MainWindowTitle;
                  }
                } catch { }
              }
            }
          } catch {
          } finally {
            try { proc.Dispose(); } catch { }
          }
        }
      } catch {
      }

      List<object> releasedRcws = new List<object>();
      int coInitHr = CoInitializeEx(IntPtr.Zero, 0);
      bool shouldUninitializeCom = (coInitHr == 0 || coInitHr == 1);

      object enumeratorObj = null;
      IMMDevice defaultMultiDevice = null;
      IMMDevice defaultCommDevice = null;
      IMMDeviceCollection deviceCollection = null;

      try {
        Guid clsidEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        Guid iidEnumerator = new Guid("A95664D2-9614-4F35-A746-DE8DB63617E6");
        int hrCreate = CoCreateInstance(ref clsidEnumerator, IntPtr.Zero, 23, ref iidEnumerator, out enumeratorObj);
        if (hrCreate < 0 || enumeratorObj == null) {
          report.errorCode = "COM_ERROR";
          report.comHresult = string.Format("0x{0:X8}", hrCreate);
          report.errorMessage = "Falha ao instanciar IMMDeviceEnumerator via CoCreateInstance.";
          return report;
        }

        IMMDeviceEnumerator enumerator = enumeratorObj as IMMDeviceEnumerator;
        if (enumerator == null) {
          report.errorCode = "COM_ERROR";
          report.errorMessage = "Falha no QueryInterface para IMMDeviceEnumerator.";
          return report;
        }

        string defaultMultiId = "";
        string defaultCommId = "";

        int hrDefMulti = enumerator.GetDefaultAudioEndpoint(0, 1, out defaultMultiDevice);
        if (hrDefMulti >= 0 && defaultMultiDevice != null) {
          defaultMultiId = GetEndpointIdSafe(defaultMultiDevice);
        }

        int hrDefComm = enumerator.GetDefaultAudioEndpoint(0, 2, out defaultCommDevice);
        if (hrDefComm >= 0 && defaultCommDevice != null) {
          defaultCommId = GetEndpointIdSafe(defaultCommDevice);
        }

        List<IMMDevice> devicesToInspect = new List<IMMDevice>();
        if (string.Equals(report.queryScope, "default_multimedia_render_endpoint", StringComparison.OrdinalIgnoreCase)) {
          if (defaultMultiDevice != null) {
            devicesToInspect.Add(defaultMultiDevice);
          }
        } else {
          int hrEnum = enumerator.EnumAudioEndpoints(0, 1, out deviceCollection);
          if (hrEnum < 0) {
            report.errorCode = "COM_ERROR";
            report.comHresult = string.Format("0x{0:X8}", hrEnum);
            report.errorMessage = "Falha ao enumerar endpoints de saída ativos (EnumAudioEndpoints).";
            return report;
          }
          uint count = 0;
          if (deviceCollection != null) {
            int hrCount = deviceCollection.GetCount(out count);
            if (hrCount < 0) {
              report.errorCode = "COM_ERROR";
              report.comHresult = string.Format("0x{0:X8}", hrCount);
              report.errorMessage = "Falha em IMMDeviceCollection.GetCount.";
              return report;
            }
            for (uint d = 0; d < count; d++) {
              IMMDevice itemDev = null;
              if (deviceCollection.Item(d, out itemDev) >= 0 && itemDev != null) {
                devicesToInspect.Add(itemDev);
              }
            }
          }
        }

        List<OutputDeviceRecord> deviceRecords = new List<OutputDeviceRecord>();
        List<AudioSessionRecord> sessionRecords = new List<AudioSessionRecord>();
        Guid iidSessionMgr2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

        for (int dIdx = 0; dIdx < devicesToInspect.Count; dIdx++) {
          IMMDevice currentDevice = devicesToInspect[dIdx];
          object mgrObj = null;
          IAudioSessionEnumerator sessionEnum = null;
          try {
            string devId = GetEndpointIdSafe(currentDevice);
            string devName = ReadDeviceFriendlyName(currentDevice, string.IsNullOrEmpty(devId) ? "Output Device" : devId, releasedRcws);
            bool isDefMulti = (!string.IsNullOrEmpty(devId) && string.Equals(devId, defaultMultiId, StringComparison.OrdinalIgnoreCase));
            bool isDefComm = (!string.IsNullOrEmpty(devId) && string.Equals(devId, defaultCommId, StringComparison.OrdinalIgnoreCase));

            OutputDeviceRecord devRec = new OutputDeviceRecord();
            devRec.deviceId = devId;
            devRec.friendlyName = devName;
            devRec.isDefaultMultimedia = isDefMulti;
            devRec.isDefaultCommunications = isDefComm;
            deviceRecords.Add(devRec);

            int hrAct = currentDevice.Activate(ref iidSessionMgr2, 23, IntPtr.Zero, out mgrObj);
            if (hrAct < 0 || mgrObj == null) {
              report.errorCode = "COM_ERROR";
              report.comHresult = string.Format("0x{0:X8}", hrAct);
              report.errorMessage = "Falha ao ativar IAudioSessionManager2 no endpoint de áudio.";
              return report;
            }

            IAudioSessionManager2 mgr2 = mgrObj as IAudioSessionManager2;
            if (mgr2 == null) {
              report.errorCode = "COM_ERROR";
              report.errorMessage = "Falha no QueryInterface para IAudioSessionManager2.";
              return report;
            }

            int hrSessEnum = mgr2.GetSessionEnumerator(out sessionEnum);
            if (hrSessEnum < 0 || sessionEnum == null) {
              report.errorCode = "COM_ERROR";
              report.comHresult = string.Format("0x{0:X8}", hrSessEnum);
              report.errorMessage = "Falha ao obter IAudioSessionEnumerator.";
              return report;
            }

            int sessionCount = 0;
            int hrSessCount = sessionEnum.GetCount(out sessionCount);
            if (hrSessCount < 0) {
              report.errorCode = "COM_ERROR";
              report.comHresult = string.Format("0x{0:X8}", hrSessCount);
              report.errorMessage = "Falha em IAudioSessionEnumerator.GetCount.";
              return report;
            }

            for (int sIdx = 0; sIdx < sessionCount; sIdx++) {
              object sessionObj = null;
              try {
                int hrGetSess = sessionEnum.GetSession(sIdx, out sessionObj);
                if (hrGetSess < 0 || sessionObj == null) continue;

                report.totalRawSessionsExamined++;

                IAudioSessionControl2 ctl2 = sessionObj as IAudioSessionControl2;
                ISimpleAudioVolume simpleVol = sessionObj as ISimpleAudioVolume;
                if (ctl2 == null || simpleVol == null) continue;

                int rawState = -1;
                if (ctl2.GetState(out rawState) < 0) continue;

                if (rawState == 2) {
                  report.ignoredExpiredSessionCount++;
                  continue;
                }

                int sysHr = ctl2.IsSystemSoundsSession();
                uint rawPid = 0;
                int hrPid = ctl2.GetProcessId(out rawPid);
                if (sysHr == 0 || hrPid < 0 || rawPid == 0) {
                  report.ignoredSystemSessionCount++;
                  continue;
                }

                int sessionPid = (int)rawPid;
                string liveProcessName = null;
                string liveExePath = "";
                string fallbackWindowTitle = "";
                Process liveProc = null;
                try {
                  liveProc = Process.GetProcessById(sessionPid);
                  bool hasExited = false;
                  try { hasExited = liveProc.HasExited; } catch { hasExited = false; }
                  if (hasExited) {
                    report.ignoredTerminatedPidSessionCount++;
                    continue;
                  }
                  liveProcessName = liveProc.ProcessName;
                  liveExePath = TryReadProcessExecutablePath(liveProc);
                  try {
                    if (!string.IsNullOrEmpty(liveProc.MainWindowTitle)) {
                      fallbackWindowTitle = liveProc.MainWindowTitle;
                    }
                  } catch { }
                } catch {
                  report.ignoredTerminatedPidSessionCount++;
                  continue;
                } finally {
                  if (liveProc != null) {
                    try { liveProc.Dispose(); } catch { }
                  }
                }

                AuthenticodeVerificationEntry liveAuth = null;
                string canonicalExe = MatchAllowedExe(liveProcessName, liveExePath, allowedExecutables, signatureCache, out liveAuth);
                if (canonicalExe == null) {
                  runningPidList.Remove(sessionPid);
                  continue;
                }

                if (!runningPidList.Contains(sessionPid)) {
                  runningPidList.Add(sessionPid);
                }

                string dispName = null;
                ctl2.GetDisplayName(out dispName);
                if (string.IsNullOrEmpty(dispName)) {
                  if (!string.IsNullOrEmpty(fallbackWindowTitle)) {
                    dispName = fallbackWindowTitle;
                  } else if (liveWindowTitles.ContainsKey(sessionPid)) {
                    dispName = liveWindowTitles[sessionPid];
                  } else {
                    dispName = canonicalExe;
                  }
                }

                string sessId = null;
                ctl2.GetSessionIdentifier(out sessId);

                string sessInstId = null;
                ctl2.GetSessionInstanceIdentifier(out sessInstId);

                float volLevel = 0.0f;
                int hrVol = simpleVol.GetMasterVolume(out volLevel);
                if (hrVol < 0) continue;

                bool isMuted = false;
                int hrMute = simpleVol.GetMute(out isMuted);
                if (hrMute < 0) continue;

                AudioSessionRecord rec = new AudioSessionRecord();
                rec.pid = sessionPid;
                rec.processName = canonicalExe;
                rec.executablePath = liveExePath ?? "";
                rec.isMicrosoftSigned = (liveAuth != null && liveAuth.isMicrosoftSigned);
                rec.winVerifyTrustStatus = (liveAuth != null) ? liveAuth.winVerifyTrustStatus : -1;
                rec.signerSubjectCn = (liveAuth != null && liveAuth.signerSubjectCn != null) ? liveAuth.signerSubjectCn : "";
                rec.signerSubjectOrg = (liveAuth != null && liveAuth.signerSubjectOrg != null) ? liveAuth.signerSubjectOrg : "";
                rec.signerIssuerOrg = (liveAuth != null && liveAuth.signerIssuerOrg != null) ? liveAuth.signerIssuerOrg : "";
                rec.temporalValidityConfirmed = (liveAuth != null && liveAuth.temporalValidityConfirmed);
                rec.hasValidTimestamp = (liveAuth != null && liveAuth.hasValidTimestamp);
                rec.processTerminated = false;
                rec.displayName = dispName ?? canonicalExe;
                rec.sessionIdentifier = sessId ?? "";
                rec.sessionInstanceIdentifier = sessInstId ?? "";
                rec.state = (rawState == 1) ? "Active" : "Inactive";
                rec.rawVolumeScalar = volLevel;
                rec.muted = isMuted;
                rec.outputDeviceId = devId;
                rec.outputDeviceName = devName;
                rec.isDefaultMultimediaDevice = isDefMulti;
                rec.isDefaultCommunicationsDevice = isDefComm;
                sessionRecords.Add(rec);
              } finally {
                SafeRelease(sessionObj, releasedRcws);
              }
            }
          } finally {
            SafeRelease(sessionEnum, releasedRcws);
            SafeRelease(mgrObj, releasedRcws);
            SafeRelease(currentDevice, releasedRcws);
          }
        }

        report.ok = true;
        report.runningProcessIds = runningPidList.ToArray();
        report.inspectedOutputDevices = deviceRecords.ToArray();
        report.sessions = sessionRecords.ToArray();
        return report;
      } catch (Exception ex) {
        report.ok = false;
        report.errorCode = "COM_ERROR";
        report.errorMessage = ex.Message;
        return report;
      } finally {
        SafeRelease(deviceCollection, releasedRcws);
        SafeRelease(defaultCommDevice, releasedRcws);
        SafeRelease(defaultMultiDevice, releasedRcws);
        SafeRelease(enumeratorObj, releasedRcws);
        if (shouldUninitializeCom) {
          try { CoUninitialize(); } catch { }
        }
      }
    }
  }
}
`.trim();

export function encodePowerShellUtf16Base64(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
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
  const preservedLinesCsharp = CSHARP_CORE_AUDIO_READONLY_SOURCE.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  const csharpDeflatedBase64 = deflateRawSync(
    Buffer.from(preservedLinesCsharp, 'utf8'),
    { level: 9 }
  ).toString('base64');

  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "if (-not ('StarkCoreAudioReadOnly.AudioSessionInspector' -as [type])) {",
    `  $csDeflated = [System.Convert]::FromBase64String('${csharpDeflatedBase64}')`,
    '  $ms = New-Object System.IO.MemoryStream(,$csDeflated)',
    '  $ds = New-Object System.IO.Compression.DeflateStream($ms, [System.IO.Compression.CompressionMode]::Decompress)',
    '  $sr = New-Object System.IO.StreamReader($ds, [System.Text.Encoding]::UTF8)',
    '  $csCode = $sr.ReadToEnd()',
    '  $sr.Dispose(); $ds.Dispose(); $ms.Dispose()',
    '  Add-Type -TypeDefinition $csCode -Language CSharp',
    '}',
    `$cfgB64 = '${payloadBase64}'`,
    '$cfgJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($cfgB64))',
    '$cfg = ConvertFrom-Json $cfgJson',
    '$exeArray = [string[]]@($cfg.executables)',
    '$scopeStr = [string]$cfg.queryScope',
    '$report = [StarkCoreAudioReadOnly.AudioSessionInspector]::QuerySessions($exeArray, $scopeStr)',
    '$outJson = ConvertTo-Json -InputObject $report -Depth 6 -Compress',
    '[Console]::Out.Write($outJson)',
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
  const totalRawSessionsExamined =
    typeof report.totalRawSessionsExamined === 'number' &&
    report.totalRawSessionsExamined >= 0
      ? Math.floor(report.totalRawSessionsExamined)
      : report.sessions.length;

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
  if (validSessions.length > 0) {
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
    diagnostics: {
      durationMs,
      inspectedDeviceCount: inspectedOutputDevices.length,
      totalRawSessionsExamined,
      ignoredExpiredSessionCount,
      ignoredTerminatedPidSessionCount,
      ignoredSystemSessionCount,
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
