import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  f1TelemetryState,
  startF1UdpTelemetryListener,
  stopF1UdpTelemetryListener,
  matchF1RadioLocalQuery,
} from './src/server/f1TelemetryEngine';
import {
  resolveActiveGeminiApiKey,
  getGenClient,
  formatGeminiErrorDiagnostic,
  generateWithModelFallback,
} from './src/server/aiEngine';
import {
  sanitizeElevenLabsKey,
  getServerTtsCacheKey,
  getServerTtsRamCacheHit,
  storeServerTtsRamCache,
  getOrSynthesizeFreeNeuralMp3,
  prewarmFreeNeuralTtsIfNeeded,
} from './src/server/neuralTtsEngine';
import {
  type ScannedPcItem,
  getCpuDeltaPct,
  normalizeText,
  getScannedPcItems,
  buildRealUiCatalogItems,
  findBestPcMatchWithScore,
  getCachedOpenWindowsText,
  refreshOpenWindowsInBackground,
  stopOpenWindowsPolling,
  searchFirstYouTubeVideo,
  executeSmartCloseOnWindows,
  executeOnWindows,
  runPowerShellEncoded,
  validateCloseCommandIntent,
  parseSmartCloseIntent,
  isDangerousOrUncWindowsPath,
  isBlockedRawInterpreterOrScript,
  isApprovedGameOrAppProtocol,
  parseValidatedHttpUrl,
  extractDiscordSquirrelLaunch,
  isSafePersistedCustomItemPath,
  validateOpenCommandIntent,
  matchWindowsPowerCommandIntent,
  validateWindowsPowerOperationGuard,
  resolveContextualFollowUpOpenIntent,
  buildWindowsNativeSpec,
  extractSessionIdFromRequestHeaders,
  classifyPendingConfirmationVoiceCommand,
  consumePendingConfirmationToken,
  invalidatePendingConfirmationsForSession,
} from './src/server/windowsAutomation';
import { getEffectiveUserTreatmentMemory, isUserTreatmentMemoryRule } from './src/voice/wakeWordFilter';
import { globalWindowsPttManager } from './src/server/globalPttEngine';
import { starkF1OverlayManager, matchF1OverlayVoiceCommand } from './src/server/f1OverlayEngine';
import {
  resolveBindHost,
  createSecurityHeadersMiddleware,
  createHostAndSessionBootstrapMiddleware,
  createJarvisApiAuthMiddleware,
  registerJarvisSecurityRoutes,
} from './src/server/securityMiddleware';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PID_FILE_PATH = path.join(__dirname, '.jarvis-server.pid');
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '.env.txt') });
dotenv.config();

// ============================================================================
// 4. DECLARAÇÕES DE FERRAMENTAS GEMINI + CLIMA LOCAL (OPEN-METEO)
// ============================================================================
import {
  executarComandoPCDeclaration,
  executarRotinaPCDeclaration,
  controlarSistemaWindowsDeclaration,
  processarAreaDeTransferenciaDeclaration,
  controlarMidiaPCDeclaration,
  buscarOuAbrirYouTubeDeclaration,
  desfazerOuFecharUltimaAcaoDeclaration,
  analisarTelaWindowsDeclaration,
  abrirPainelHolograficoDeclaration,
  gerenciarTarefasETimersDeclaration,
  salvarMemoriaEvolutivaDeclaration,
  controlarInterfaceHUDDeclaration,
  cachedWeatherText,
  cachedWeatherShort,
  lastWeatherFetchMs,
  getCachedWeatherText,
  resetWeatherCacheState,
  decodeWmoWeatherCode,
  fetchLocalWeatherSummary,
} from './src/server/geminiToolsAndWeather';

export {
  executarComandoPCDeclaration,
  executarRotinaPCDeclaration,
  controlarSistemaWindowsDeclaration,
  processarAreaDeTransferenciaDeclaration,
  controlarMidiaPCDeclaration,
  buscarOuAbrirYouTubeDeclaration,
  desfazerOuFecharUltimaAcaoDeclaration,
  analisarTelaWindowsDeclaration,
  abrirPainelHolograficoDeclaration,
  gerenciarTarefasETimersDeclaration,
  salvarMemoriaEvolutivaDeclaration,
  controlarInterfaceHUDDeclaration,
  cachedWeatherText,
  cachedWeatherShort,
  lastWeatherFetchMs,
  getCachedWeatherText,
  resetWeatherCacheState,
  decodeWmoWeatherCode,
  fetchLocalWeatherSummary,
};

import {
  formatHumanPortugueseTimeServer,
  type SystemCalendarDateInfoPt,
  getSystemCalendarDateInfoPt,
  matchCurrentCalendarDateQuery,
  type SafeArithmeticEvalOutcome,
  type MathToken,
  formatPortugueseMathResult,
  evaluateSafeArithmeticExpression,
  matchDeterministicMathQuery,
} from './src/server/deterministicUtilities';

export {
  formatHumanPortugueseTimeServer,
  type SystemCalendarDateInfoPt,
  getSystemCalendarDateInfoPt,
  matchCurrentCalendarDateQuery,
  type SafeArithmeticEvalOutcome,
  type MathToken,
  formatPortugueseMathResult,
  evaluateSafeArithmeticExpression,
  matchDeterministicMathQuery,
};

import {
  type PersistedVoiceProfilePreferences,
  type PersistedUserPreferences,
  isLegacyFactoryChefeRule,
  ALLOWED_HUD_THEMES,
  FORBIDDEN_PREFERENCE_SECRET_KEYS_RE,
  FORBIDDEN_SECRET_VALUE_PATTERN_RE,
  hasForbiddenSecretInPreferencesPayload,
  sanitizeSafePrefString,
  clampUnitNumber,
  getDefaultPersistedUserPreferences,
  sanitizePersistedPreferences,
  resolveSafeMicrophoneDeviceId,
  type ClientBaselineSnapshotFor409,
  type ClientReconcile409Result,
  reconcileClientStateOnHttp409,
  reconcileUserPreferences3Way,
  hydrateAuthoritativeClientCollections,
  type PendingSessionJournalRecord,
  type ReconcilePendingSessionResult,
  reconcilePendingSessionJournalOnHydration,
} from './src/server/stateReconciliation';

export {
  type PersistedVoiceProfilePreferences,
  type PersistedUserPreferences,
  isLegacyFactoryChefeRule,
  ALLOWED_HUD_THEMES,
  FORBIDDEN_PREFERENCE_SECRET_KEYS_RE,
  FORBIDDEN_SECRET_VALUE_PATTERN_RE,
  hasForbiddenSecretInPreferencesPayload,
  sanitizeSafePrefString,
  clampUnitNumber,
  getDefaultPersistedUserPreferences,
  sanitizePersistedPreferences,
  resolveSafeMicrophoneDeviceId,
  type ClientBaselineSnapshotFor409,
  type ClientReconcile409Result,
  reconcileClientStateOnHttp409,
  reconcileUserPreferences3Way,
  hydrateAuthoritativeClientCollections,
  type PendingSessionJournalRecord,
  type ReconcilePendingSessionResult,
  reconcilePendingSessionJournalOnHydration,
};

// ============================================================================
// V6-B4 / ETAPA 1.2 — MOTOR INTELIGENTE DE INVENTÁRIO DE HARDWARE E TELEMETRIA
// Extraído na Fase V6-B3 4B para src/server/hardwareTelemetryEngine.ts
// ============================================================================
import {
  type HardwareSpokenReplySanitizer,
  registerHardwareSpokenReplySanitizer,
  isHardwareSpokenReplySanitizerRegistered,
  type HardwareOrTelemetryFocus,
  type HardwareOrTelemetryIntent,
  type RawWindowsHardwareWmiPayload,
  type SystemHardwareAndTelemetrySnapshot,
  collectSystemHardwareAndTelemetrySnapshot,
  classifyHardwareOrTelemetryIntent,
  buildHardwareOrTelemetryReport,
  validateHolographicPanelIntent,
} from './src/server/hardwareTelemetryEngine';

export {
  type HardwareSpokenReplySanitizer,
  registerHardwareSpokenReplySanitizer,
  isHardwareSpokenReplySanitizerRegistered,
  type HardwareOrTelemetryFocus,
  type HardwareOrTelemetryIntent,
  type RawWindowsHardwareWmiPayload,
  type SystemHardwareAndTelemetrySnapshot,
  collectSystemHardwareAndTelemetrySnapshot,
  classifyHardwareOrTelemetryIntent,
  buildHardwareOrTelemetryReport,
  validateHolographicPanelIntent,
};

// ============================================================================
// V6-B4 — ETAPA 1.3: VOCABULÁRIO INTELIGENTE, RESOLUÇÃO DETERMINÍSTICA DE
// JOGOS/APLICAÇÕES (INCLUINDO ROB RUN), COMPREENSÃO CONTEXTUAL E DIAGNÓSTICO
// Extraído na Fase V6-B3 5B para src/server/voiceCatalogAndContextEngine.ts
// ============================================================================
import {
  type VoiceCatalogSpokenReplySanitizer,
  registerVoiceCatalogSpokenReplySanitizer,
  isVoiceCatalogSpokenReplySanitizerRegistered,
  type AuthorizedCustomCatalogProvider,
  registerAuthorizedCustomCatalogProvider,
  isAuthorizedCustomCatalogProviderRegistered,
  type VoiceRecognitionFailureKind,
  type VoiceRecognitionDiagnostic,
  createVoiceDiagnostic,
  type DeterministicCatalogAliasGroup,
  DETERMINISTIC_CATALOG_ALIAS_GROUPS,
  type ActiveTargetContextEntry,
  recordActiveTargetContext,
  clearActiveTargetContextIfMatches,
  buildCombinedCatalogItemsForResolution,
  stripNaturalOpenTargetAffixes,
  resolveAliasGroupForTarget,
  type CatalogTargetResolutionResult,
  resolveCatalogGameOrAppTarget,
  extractRecentTargetFromHistory,
  type ContextualAnaphoraResolution,
  resolveContextualAnaphoraCommand,
  type NaturalOpenCommandExtraction,
  extractNaturalOpenCommandTarget,
  type NaturalCloseCommandNormalization,
  normalizeNaturalCloseCommand,
  type DirectMultimediaOrWindowIntercept,
  matchNaturalMultimediaOrWindowCommand,
  detectSuspectedTranscriptionFailureA,
  stripFalsePanelClaimsFromText,
  recoverInformativeReplyFromBlockedPanel,
  type SessionSearchGroundingState,
  isShowLastSearchSourcesPanelCommand,
  evaluateSearchSourcesPanelPolicy,
} from './src/server/voiceCatalogAndContextEngine';

export {
  type VoiceCatalogSpokenReplySanitizer,
  registerVoiceCatalogSpokenReplySanitizer,
  isVoiceCatalogSpokenReplySanitizerRegistered,
  type AuthorizedCustomCatalogProvider,
  registerAuthorizedCustomCatalogProvider,
  isAuthorizedCustomCatalogProviderRegistered,
  type VoiceRecognitionFailureKind,
  type VoiceRecognitionDiagnostic,
  createVoiceDiagnostic,
  type DeterministicCatalogAliasGroup,
  DETERMINISTIC_CATALOG_ALIAS_GROUPS,
  type ActiveTargetContextEntry,
  recordActiveTargetContext,
  clearActiveTargetContextIfMatches,
  buildCombinedCatalogItemsForResolution,
  stripNaturalOpenTargetAffixes,
  resolveAliasGroupForTarget,
  type CatalogTargetResolutionResult,
  resolveCatalogGameOrAppTarget,
  extractRecentTargetFromHistory,
  type ContextualAnaphoraResolution,
  resolveContextualAnaphoraCommand,
  type NaturalOpenCommandExtraction,
  extractNaturalOpenCommandTarget,
  type NaturalCloseCommandNormalization,
  normalizeNaturalCloseCommand,
  type DirectMultimediaOrWindowIntercept,
  matchNaturalMultimediaOrWindowCommand,
  detectSuspectedTranscriptionFailureA,
  stripFalsePanelClaimsFromText,
  recoverInformativeReplyFromBlockedPanel,
  type SessionSearchGroundingState,
  isShowLastSearchSourcesPanelCommand,
  evaluateSearchSourcesPanelPolicy,
};


// ============================================================================
// CACHE EM RAM PARA O ESTADO E MEMÓRIA EVOLUTIVA (ZERO LEITURAS DE DISCO EM PISTA!)
// Extraído na Fase V6-B3 6B para src/server/memoryVaultAndDiskState.ts
// ============================================================================
import {
  PROJECT_ROOT_DIR,
  MEMORY_FILE_PATH,
  type PersistedDiskState,
  type RevisionSnapshotInfo,
  type MemoryPathBackupTracker,
  getMemoryBackupTracker,
  issueStateHydrationToken,
  verifyStateHydrationToken,
  type RawMemoryBufferInspection,
  type MemoryBackupDirectoryResolution,
  type MemoryVaultDirectoryResolution,
  type MemoryBackupOperationResult,
  type MemoryVaultInitializationResult,
  computeMemoryStructuralFingerprint,
  inspectRawMemoryFileBuffer,
  resolveVerifiedMemoryBackupDir,
  resolveVerifiedMemoryVaultDir,
  acquireVaultCrossProcessLock,
  releaseVaultCrossProcessLock,
  atomicWriteVerifiedBufferToFile,
  rotateVerifiedMemoryBackups,
  createVerifiedMemoryBackup,
  ensureInitialMemoryBackup,
  initializeMemoryVaultAndDiskState,
  syncConfirmedStateToMemoryVault,
  getRamDiskState,
  getAuthorizedCustomCatalogItems,
  saveMemoryStateFileWithVerifiedBackup,
  updateRamAndSaveDiskState,
  persistNewMemoryRuleOnServer,
  rotateServerHydrationInstance,
  buildGetJarvisStateResponse,
  processPostJarvisStateRequest,
  collectAllMemoryRulesText,
  extractPreferredUserName,
  shouldAvoidCallingChefe,
  sanitizeChefeByMemory,
} from './src/server/memoryVaultAndDiskState';

export {
  PROJECT_ROOT_DIR,
  MEMORY_FILE_PATH,
  type PersistedDiskState,
  type RevisionSnapshotInfo,
  type MemoryPathBackupTracker,
  getMemoryBackupTracker,
  issueStateHydrationToken,
  verifyStateHydrationToken,
  type RawMemoryBufferInspection,
  type MemoryBackupDirectoryResolution,
  type MemoryVaultDirectoryResolution,
  type MemoryBackupOperationResult,
  type MemoryVaultInitializationResult,
  computeMemoryStructuralFingerprint,
  inspectRawMemoryFileBuffer,
  resolveVerifiedMemoryBackupDir,
  resolveVerifiedMemoryVaultDir,
  acquireVaultCrossProcessLock,
  releaseVaultCrossProcessLock,
  atomicWriteVerifiedBufferToFile,
  rotateVerifiedMemoryBackups,
  createVerifiedMemoryBackup,
  ensureInitialMemoryBackup,
  initializeMemoryVaultAndDiskState,
  syncConfirmedStateToMemoryVault,
  getRamDiskState,
  getAuthorizedCustomCatalogItems,
  saveMemoryStateFileWithVerifiedBackup,
  updateRamAndSaveDiskState,
  persistNewMemoryRuleOnServer,
  rotateServerHydrationInstance,
  buildGetJarvisStateResponse,
  processPostJarvisStateRequest,
  collectAllMemoryRulesText,
  extractPreferredUserName,
  shouldAvoidCallingChefe,
  sanitizeChefeByMemory,
};

// Inicializa o cofre e o estado local ANTES de o servidor aceitar qualquer pedido HTTP
initializeMemoryVaultAndDiskState();

// ============================================================================
// MOTOR AUTORITATIVO DE ALARMES E TEMPORIZADORES
// Extraído na Fase V6-B3 7B para src/server/authoritativeTimersAndAlarmsEngine.ts
// ============================================================================
import {
  type PersistedHudTimer,
  type AuthoritativeTimerOrAlarmOptionContext,
  type DeleteAuthoritativeTimerOrAlarmParams,
  type DeleteAuthoritativeTimerOrAlarmResult,
  isClockAlarmTimerItem,
  extractAlarmHHMMFromTimerItem,
  normalizePortugueseNumberWordsForTimers,
  parseTargetClockTimeFromVoiceCommand,
  parseCountdownDurationFromVoiceCommand,
  isDeleteOrCancelAlarmOrTimerCommand,
  createAuthoritativeTimerOrAlarmOnServer,
  deleteAuthoritativeTimerOrAlarmOnServer,
  executeAuthoritativeTimerOrAlarmVoiceAction,
} from './src/server/authoritativeTimersAndAlarmsEngine';

export {
  type PersistedHudTimer,
  type AuthoritativeTimerOrAlarmOptionContext,
  type DeleteAuthoritativeTimerOrAlarmParams,
  type DeleteAuthoritativeTimerOrAlarmResult,
  isClockAlarmTimerItem,
  extractAlarmHHMMFromTimerItem,
  normalizePortugueseNumberWordsForTimers,
  parseTargetClockTimeFromVoiceCommand,
  parseCountdownDurationFromVoiceCommand,
  isDeleteOrCancelAlarmOrTimerCommand,
  createAuthoritativeTimerOrAlarmOnServer,
  deleteAuthoritativeTimerOrAlarmOnServer,
  executeAuthoritativeTimerOrAlarmVoiceAction,
};

// ============================================================================
// ROTAS HTTP AUXILIARES E PERIFÉRICAS (SAUDAÇÃO, TELEMETRIA, CATÁLOGO, ESTADO,
// YOUTUBE, SMART-CLOSE, EXECUÇÃO NATIVA, TTS, VISÃO, CLIPBOARD, PTT E F1 OVERLAY)
// Extraído na Fase V6-B3 8B para src/server/auxiliaryHttpRoutes.ts
// ============================================================================
import {
  openSafeYouTubeUrlOnWindows,
  registerJarvisAuxiliaryHttpRoutesBeforeCommand,
  registerJarvisAuxiliaryHttpRoutesAfterCommand,
} from './src/server/auxiliaryHttpRoutes';

export {
  openSafeYouTubeUrlOnWindows,
  registerJarvisAuxiliaryHttpRoutesBeforeCommand,
  registerJarvisAuxiliaryHttpRoutesAfterCommand,
};

// ============================================================================
// ORQUESTRADOR PRINCIPAL DE COMANDOS DE VOZ/TEXTO E PIPELINE GEMINI (/api/jarvis/command)
// Extraído na Fase V6-B3 9B para src/server/commandOrchestrationEngine.ts
// ============================================================================
import {
  registerJarvisMainCommandRoute,
} from './src/server/commandOrchestrationEngine';

export {
  registerJarvisMainCommandRoute,
};

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const bindHost = resolveBindHost();

  app.disable('x-powered-by');
  app.use(createSecurityHeadersMiddleware());
  app.use(createHostAndSessionBootstrapMiddleware(PORT));

  // Limite JSON restrito (512kb) por defeito; apenas /api/jarvis/vision aceita imagens até 6mb
  const defaultJsonParser = express.json({ limit: '512kb' });
  const visionJsonParser = express.json({ limit: '6mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/jarvis/vision') {
      visionJsonParser(req, res, next);
    } else {
      defaultJsonParser(req, res, next);
    }
  });

  // Rotas de healthcheck e bootstrap de sessão same-origin + proteção de toda a API /api/jarvis/*
  registerJarvisSecurityRoutes(app, PORT);
  app.use('/api/jarvis', createJarvisApiAuthMiddleware(PORT));

  // Inicia o receptor de Telemetria UDP F1 (porta 20777); o scan de disco do PC e clima rodam logo após abrir a porta 3000
  startF1UdpTelemetryListener((txt) => sanitizeChefeByMemory(txt));

  // Regista as 14 rotas HTTP auxiliares anteriores à rota principal /api/jarvis/command (Fase V6-B3 8B)
  registerJarvisAuxiliaryHttpRoutesBeforeCommand(app);

  // Regista o endpoint principal de orquestração de comandos /api/jarvis/command (Fase V6-B3 9B)
  registerJarvisMainCommandRoute(app);

  // Regista as 4 rotas HTTP periféricas (PTT Global e STARK F1 Overlay) posteriores a /api/jarvis/command (Fase V6-B3 8B)
  registerJarvisAuxiliaryHttpRoutesAfterCommand(app);

  // Middleware global de erros sem exposição de stack trace ou detalhes internos
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? ((err as { status: number }).status)
          : 500;
      if (status === 413) {
        res.status(413).json({
          ok: false,
          error: 'Pedido excede o limite de tamanho permitido.',
        });
        return;
      }
      if (status === 400) {
        res.status(400).json({
          ok: false,
          error: 'Corpo JSON inválido.',
        });
        return;
      }
      console.error('[STARK OS] Erro interno tratado:', err instanceof Error ? err.message : 'erro');
      res.status(500).json({
        ok: false,
        error: 'Erro interno temporário no servidor J.A.R.V.I.S.',
      });
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, bindHost, () => {
    try {
      fs.writeFileSync(PID_FILE_PATH, String(process.pid), 'utf-8');
    } catch {
      // ignore pid write errors
    }

    const startupKey = resolveActiveGeminiApiKey();
    if (startupKey && startupKey !== 'MY_GEMINI_API_KEY') {
      console.log('[STARK OS] Chave GEMINI_API_KEY carregada do ambiente seguro.');
    } else {
      console.warn(
        '[STARK OS] AVISO: Chave GEMINI_API_KEY não encontrada no .env / .env.txt!'
      );
    }
    const displayUrl =
      bindHost === '127.0.0.1'
        ? `http://127.0.0.1:${PORT}`
        : `http://localhost:${PORT}`;
    console.log(
      `[STARK OS] J.A.R.V.I.S. Unificado rodando em ${displayUrl} (Bind: ${bindHost} | Plataforma: ${process.platform})`
    );
    setTimeout(() => {
      getScannedPcItems(true);
      refreshOpenWindowsInBackground();
      fetchLocalWeatherSummary().catch(() => {});
    }, 600);
  });

  // Encerramento seguro e limpeza de recursos/processos filhos (zero processos órfãos)
  let shuttingDown = false;
  const gracefulShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopOpenWindowsPolling();
    stopF1UdpTelemetryListener();
    globalWindowsPttManager.shutdown();
    starkF1OverlayManager.shutdown();
    try {
      if (fs.existsSync(PID_FILE_PATH)) {
        fs.unlinkSync(PID_FILE_PATH);
      }
    } catch {
      // ignore
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref?.();
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

startServer();
