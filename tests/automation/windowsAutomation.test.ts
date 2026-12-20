import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';

import {
  installStrictNetworkGuard,
  restoreNetworkGuard,
  getNetworkGuardMetrics,
  resetNetworkGuardCounters,
} from '../helpers/networkGuard.ts';

import {
  setWindowsAutomationTestMock,
  clearAllPendingConfirmationsForTest,
  setSpotifyProtocolAvailabilityForTest,
  isDangerousOrUncWindowsPath,
  isBlockedRawInterpreterOrScript,
  parseValidatedHttpUrl,
  isApprovedGameOrAppProtocol,
  validateOpenCommandIntent,
  validateCloseCommandIntent,
  parseSmartCloseIntent,
  matchWindowsPowerCommandIntent,
  validateWindowsPowerOperationGuard,
  createForceCloseConfirmation,
  createSystemOperationConfirmation,
  consumePendingConfirmationToken,
  getPendingConfirmationsForSession,
  filterSafeBrowserWindowsForClose,
  isJarvisHudWindowTitle,
  computeProtectedJarvisPids,
  executeWindowsSystemOperation,
  getScannedPcItems,
  type ScannedPcItem,
} from '../../src/server/windowsAutomation.ts';

import {
  resolveCatalogGameOrAppTarget,
  resolveContextualAnaphoraCommand,
  recordActiveTargetContext,
  clearActiveTargetContextIfMatches,
} from '../../src/server/voiceCatalogAndContextEngine.ts';

import {
  setWindowsAudioSessionEngineTestMock,
  resolveAuthorizedAudioAppTarget,
  isAuthorizedAudioAppTarget,
  validateRequestedAudioVolumePercent,
  queryWindowsAppAudioSessions,
  setWindowsAppAudioVolume,
} from '../../src/server/windowsAudioSessionEngine.ts';

const SAMPLE_CATALOG: ScannedPcItem[] = [
  {
    id: 'cat-spotify',
    name: 'Spotify',
    normalizedName: 'spotify',
    category: 'app',
    targetPath: 'spotify:',
    source: 'uwp',
  },
  {
    id: 'cat-discord',
    name: 'Discord',
    normalizedName: 'discord',
    category: 'app',
    targetPath: 'C:\\Users\\User\\AppData\\Local\\Discord\\Update.exe',
    source: 'startmenu',
  },
  {
    id: 'cat-f125',
    name: 'F1 25',
    normalizedName: 'f1 25',
    category: 'game',
    targetPath: 'steam://rungameid/3059520',
    source: 'steam',
  },
  {
    id: 'cat-chrome',
    name: 'Google Chrome',
    normalizedName: 'google chrome',
    category: 'app',
    targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    source: 'startmenu',
  },
];

function normalizeVirtualCatalogPath(targetPath: fs.PathLike | number): string {
  return String(targetPath)
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function refreshIsolatedPcCatalogCache(
  virtualFiles: Record<string, string> = {}
): ScannedPcItem[] {
  const fileMap = new Map<string, string>();
  const dirChildrenMap = new Map<string, Map<string, string>>();

  for (const [rawPath, content] of Object.entries(virtualFiles)) {
    const slashPath = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const normPath = slashPath.toLowerCase();
    fileMap.set(normPath, content);
    const lastSlash = slashPath.lastIndexOf('/');
    if (lastSlash > 0) {
      const parentDirNorm = slashPath.slice(0, lastSlash).toLowerCase();
      const baseName = slashPath.slice(lastSlash + 1);
      if (baseName) {
        const children = dirChildrenMap.get(parentDirNorm) ?? new Map<string, string>();
        children.set(baseName.toLowerCase(), baseName);
        dirChildrenMap.set(parentDirNorm, children);
      }
    }
  }

  const origExistsSync = fs.existsSync;
  const origReaddirSync = fs.readdirSync;
  const origReadFileSync = fs.readFileSync;

  try {
    fs.existsSync = ((p: fs.PathLike): boolean => {
      const norm = normalizeVirtualCatalogPath(p);
      return fileMap.has(norm) || dirChildrenMap.has(norm);
    }) as typeof fs.existsSync;

    fs.readdirSync = ((
      p: fs.PathLike,
      options?: { withFileTypes?: boolean } | BufferEncoding | null
    ) => {
      const norm = normalizeVirtualCatalogPath(p);
      const names = Array.from(dirChildrenMap.get(norm)?.values() ?? []);
      if (options && typeof options === 'object' && options.withFileTypes) {
        return names.map((name) => ({
          name,
          isDirectory: () => false,
          isFile: () => true,
        }));
      }
      return names;
    }) as unknown as typeof fs.readdirSync;

    fs.readFileSync = ((p: fs.PathOrFileDescriptor, ..._rest: unknown[]) => {
      if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) {
        const norm = normalizeVirtualCatalogPath(p);
        const content = fileMap.get(norm);
        if (content !== undefined) {
          return content;
        }
      }
      const err = new Error(
        `ENOENT: isolated test catalog fs blocked reading ${String(p)}`
      ) as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      throw err;
    }) as typeof fs.readFileSync;

    return getScannedPcItems(true);
  } finally {
    fs.existsSync = origExistsSync;
    fs.readdirSync = origReaddirSync;
    fs.readFileSync = origReadFileSync;
  }
}

describe('Block 3 — B06 & B07: Windows Automation Security & Audio Sessions (100% Mocked)', () => {
  before(() => {
    installStrictNetworkGuard();
    resetNetworkGuardCounters();
    setWindowsAutomationTestMock({
      simulateWin32: true,
      onPowerShell: () => ({ stdout: '[]', stderr: '', err: null }),
      onExecSpec: () => ({ stdout: 'OK', stderr: '', err: null }),
    });
    setWindowsAudioSessionEngineTestMock({
      simulatePlatform: 'win32',
      onExecutePowerShellEncoded: async () => ({
        stdout: JSON.stringify({
          ok: true,
          sessions: [],
          outputDevice: { id: 'dev-1', name: 'Headset Mock' },
        }),
        stderr: '',
        err: null,
      }),
    });
    refreshIsolatedPcCatalogCache();
  });

  after(() => {
    clearAllPendingConfirmationsForTest();
    clearActiveTargetContextIfMatches('*');
    refreshIsolatedPcCatalogCache();
    setWindowsAutomationTestMock(null);
    setWindowsAudioSessionEngineTestMock(null);
    setSpotifyProtocolAvailabilityForTest(null);
    assert.equal(getNetworkGuardMetrics().blockedExternalAttempts, 0);
    restoreNetworkGuard();
  });

  beforeEach(() => {
    clearAllPendingConfirmationsForTest();
    clearActiveTargetContextIfMatches('*');
    refreshIsolatedPcCatalogCache();
  });

  it('blocks UNC shares, raw script interpreters, and unsafe URLs while allowing safe HTTP/HTTPS and game protocols', () => {
    assert.equal(isDangerousOrUncWindowsPath('\\\\evil-server\\share\\payload.exe').dangerous, true);
    assert.equal(isDangerousOrUncWindowsPath('file://evil-host/run.bat').dangerous, true);
    assert.equal(
      isDangerousOrUncWindowsPath('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe').dangerous,
      false
    );

    assert.equal(isBlockedRawInterpreterOrScript('C:\\Windows\\System32\\cmd.exe'), true);
    assert.equal(isBlockedRawInterpreterOrScript('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), true);
    assert.equal(isBlockedRawInterpreterOrScript('C:\\temp\\run.ps1'), true);
    assert.equal(isBlockedRawInterpreterOrScript('C:\\temp\\dropper.vbs'), true);
    assert.equal(isBlockedRawInterpreterOrScript('C:\\Program Files\\Spotify\\Spotify.exe'), false);

    assert.equal(parseValidatedHttpUrl('https://www.youtube.com/watch?v=123'), 'https://www.youtube.com/watch?v=123');
    assert.equal(parseValidatedHttpUrl('javascript:alert(1)'), null);
    assert.equal(parseValidatedHttpUrl('file:///C:/Windows/System32/calc.exe'), null);

    assert.equal(isApprovedGameOrAppProtocol('steam://rungameid/3059520'), true);
    assert.equal(isApprovedGameOrAppProtocol('spotify:'), true);
    assert.equal(isApprovedGameOrAppProtocol('ms-msdt:/id'), false);
  });

  it('resolves authorized apps/games and contextual anaphora without executing OS commands', () => {
    setSpotifyProtocolAvailabilityForTest(true);
    const openValid = validateOpenCommandIntent('abre o Spotify');
    assert.equal(openValid.authorized, true);

    const resolvedGame = resolveCatalogGameOrAppTarget('F1 25', SAMPLE_CATALOG);
    assert.equal(resolvedGame.status, 'resolved');
    assert.equal(resolvedGame.item?.id, 'cat-f125');
    assert.equal(resolvedGame.item?.name, 'F1 25');
    assert.equal(resolvedGame.item?.normalizedName, 'f1 25');
    assert.equal(resolvedGame.item?.category, 'game');
    assert.equal(resolvedGame.item?.targetPath, 'steam://rungameid/3059520');
    assert.equal(resolvedGame.aliasGroup?.id, 'alias-f1-25');

    recordActiveTargetContext({
      name: 'Spotify',
      category: 'app',
      targetPath: 'spotify:',
    });
    const anaphora = resolveContextualAnaphoraCommand('fecha isso', []);
    assert.equal(anaphora.resolved, true);
    assert.match((anaphora.targetEntry?.name || '').toLowerCase(), /spotify/);
  });

  it('normalizes Windows Steam F1® 25 manifest deterministically under isolated FS and rejects F1 24 as F1 25', () => {
    try {
      const scanned = refreshIsolatedPcCatalogCache({
        'C:\\Program Files (x86)\\Steam\\steamapps\\appmanifest_3059520.acf':
          '"AppState"\n{\n\t"appid"\t\t"3059520"\n\t"name"\t\t"F1® 25"\n}\n',
      });
      assert.equal(
        scanned.some(
          (item) =>
            item.id === 'pc-steam-3059520' &&
            item.name === 'F1® 25' &&
            item.normalizedName === 'f1 25' &&
            item.targetPath === 'steam://rungameid/3059520'
        ),
        true
      );

      const resolvedWindowsSteam = resolveCatalogGameOrAppTarget('F1 25', SAMPLE_CATALOG);
      assert.equal(resolvedWindowsSteam.status, 'resolved');
      assert.equal(resolvedWindowsSteam.item?.name, 'F1® 25');
      assert.equal(resolvedWindowsSteam.item?.normalizedName, 'f1 25');
      assert.equal(resolvedWindowsSteam.item?.category, 'game');
      assert.equal(resolvedWindowsSteam.item?.targetPath, 'steam://rungameid/3059520');
      assert.equal(resolvedWindowsSteam.item?.source, 'Steam Library');
      assert.equal(resolvedWindowsSteam.aliasGroup?.id, 'alias-f1-25');
    } finally {
      refreshIsolatedPcCatalogCache();
    }

    const f124Item: ScannedPcItem = {
      id: 'cat-f124',
      name: 'F1 24',
      normalizedName: 'f1 24',
      category: 'game',
      targetPath: 'steam://rungameid/2488620',
      source: 'steam',
    };

    const f124OnlyResolution = resolveCatalogGameOrAppTarget('F1 25', [f124Item]);
    assert.equal(f124OnlyResolution.status, 'not_found');

    const withBothF1Titles = resolveCatalogGameOrAppTarget('F1 25', [
      f124Item,
      ...SAMPLE_CATALOG,
    ]);
    assert.equal(withBothF1Titles.status, 'resolved');
    assert.equal(withBothF1Titles.item?.id, 'cat-f125');
    assert.equal(withBothF1Titles.item?.targetPath, 'steam://rungameid/3059520');
    assert.notEqual(withBothF1Titles.item?.targetPath, 'steam://rungameid/2488620');
    assert.equal(withBothF1Titles.aliasGroup?.id, 'alias-f1-25');
  });

  it('enforces mandatory destructive confirmation tokens isolated per session and never executes unconfirmed shutdown', () => {
    const powerIntent = matchWindowsPowerCommandIntent('desliga o computador agora');
    assert.ok(powerIntent);
    assert.equal(powerIntent.operacao, 'desligar_pc');

    const guardAllowed = validateWindowsPowerOperationGuard('desligar_pc', 'desliga o computador agora');
    assert.equal(guardAllowed, true);
    const guardBlocked = validateWindowsPowerOperationGuard('desligar_pc', 'que horas são?');
    assert.equal(guardBlocked, false);

    // Executing destructive power op without confirmation token MUST require confirmation and NOT run PowerShell
    let osExecuted = 0;
    setWindowsAutomationTestMock({
      simulateWin32: true,
      onPowerShell: () => {
        osExecuted += 1;
        return { stdout: 'OK', stderr: '', err: null };
      },
      onExecSpec: () => {
        osExecuted += 1;
        return { stdout: 'OK', stderr: '', err: null };
      },
    });

    let responseStatus = 0;
    let responsePayload: Record<string, unknown> = {};
    executeWindowsSystemOperation(
      'desligar_pc',
      '',
      '',
      (t) => t,
      (statusCode, payload) => {
        responseStatus = statusCode;
        responsePayload = payload;
      },
      { sessionId: 'session-A' }
    );
    assert.equal(responseStatus, 200);
    assert.equal(responsePayload.requiresConfirmation, true);
    assert.equal(osExecuted, 0);

    // Confirmation token created for session-A cannot be cancelled/consumed by session-B
    const conf = createSystemOperationConfirmation('desligar_pc', '', '', { sessionId: 'session-A' });
    assert.ok(conf.token);
    assert.equal(getPendingConfirmationsForSession('session-A').length >= 1, true);

    let crossStatus = 0;
    consumePendingConfirmationToken(
      { cancelToken: conf.token, sessionId: 'session-B' },
      (t) => t,
      (status) => {
        crossStatus = status;
      }
    );
    assert.equal(crossStatus, 403);

    let sameStatus = 0;
    consumePendingConfirmationToken(
      { cancelToken: conf.token, sessionId: 'session-A' },
      (t) => t,
      (status) => {
        sameStatus = status;
      }
    );
    assert.equal(sameStatus, 200);

    // Force-close confirmation also binds strictly to session
    const fcConf = createForceCloseConfirmation(
      'Discord',
      [{ pid: 4242, processName: 'Discord.exe', creationDate: '20261218000000' }],
      { sessionId: 'session-A' }
    );
    let fcCross = 0;
    consumePendingConfirmationToken(
      { cancelToken: fcConf.token, sessionId: 'session-B' },
      (t) => t,
      (status) => {
        fcCross = status;
      }
    );
    assert.equal(fcCross, 403);

    let fcSame = 0;
    consumePendingConfirmationToken(
      { cancelToken: fcConf.token, sessionId: 'session-A' },
      (t) => t,
      (status) => {
        fcSame = status;
      }
    );
    assert.equal(fcSame, 200);
  });

  it('protects J.A.R.V.I.S. HUD windows and PIDs during smart close filtering', () => {
    assert.equal(isJarvisHudWindowTitle('J.A.R.V.I.S. // STARK OS'), true);
    assert.equal(isJarvisHudWindowTitle('YouTube - Google Chrome'), false);

    const closeIntent = validateCloseCommandIntent('fecha o separador do YouTube');
    assert.equal(closeIntent.authorized, true);
    const parsedClose = parseSmartCloseIntent('fecha o separador do YouTube');
    assert.equal(parsedClose.scope, 'named_tab');

    const safeFilter = filterSafeBrowserWindowsForClose(
      [
        {
          pid: 100,
          hWnd: 1,
          windowTitle: 'J.A.R.V.I.S. // STARK OS',
          processName: 'msedge',
          commandLine: '--app=http://127.0.0.1:3000',
          isVisible: true,
        },
        {
          pid: 200,
          hWnd: 2,
          windowTitle: 'YouTube - Google Chrome',
          processName: 'chrome',
          commandLine: 'chrome.exe',
          isVisible: true,
        },
      ],
      {
        targetBrowsers: ['msedge', 'chrome'],
        protectedPids: new Set([100]),
        scope: 'browser_app',
      }
    );
    assert.equal(safeFilter.closableWindows.length, 1);
    assert.equal(safeFilter.closableWindows[0].pid, 200);
    assert.equal(safeFilter.protectedWindows.length, 1);

    const protectedPids = computeProtectedJarvisPids(
      [
        { pid: 400, parentPid: 1, processName: 'cmd.exe', commandLine: 'Iniciar-Jarvis.bat' },
        { pid: 500, parentPid: 400, processName: 'node.exe', commandLine: 'tsx server.ts' },
        { pid: 600, parentPid: 500, processName: 'msedge.exe', commandLine: '--app=http://127.0.0.1:3000' },
        { pid: 999, parentPid: 1, processName: 'Spotify.exe', commandLine: 'Spotify.exe' },
      ],
      [500]
    );
    assert.equal(protectedPids.has(500), true);
    assert.equal(protectedPids.has(600), true);
    assert.equal(protectedPids.has(999), false);
  });

  it('enforces Windows per-app audio allowlist, volume bounds, and mocked session query/control', async () => {
    assert.equal(isAuthorizedAudioAppTarget('spotify'), true);
    assert.equal(isAuthorizedAudioAppTarget('discord'), true);
    assert.equal(isAuthorizedAudioAppTarget('powershell.exe'), false);
    assert.equal(isAuthorizedAudioAppTarget('cmd'), false);

    const resolvedSpotify = resolveAuthorizedAudioAppTarget('Spotify');
    assert.equal(resolvedSpotify?.targetId, 'spotify');

    assert.equal(validateRequestedAudioVolumePercent(50)?.volumePercent, 50);
    assert.equal(validateRequestedAudioVolumePercent(0)?.volumePercent, 0);
    assert.equal(validateRequestedAudioVolumePercent(100)?.volumePercent, 100);
    assert.equal(validateRequestedAudioVolumePercent(150), null);
    assert.equal(validateRequestedAudioVolumePercent(-10), null);

    setWindowsAudioSessionEngineTestMock({
      simulatePlatform: 'win32',
      onExecutePowerShellEncoded: async () => ({
        stdout: JSON.stringify({
          ok: true,
          outputDevice: { id: 'mock-dev', name: 'Mock Speakers' },
          sessions: [
            {
              pid: 3333,
              processName: 'Spotify',
              executablePath: 'C:\\Program Files\\Spotify\\Spotify.exe',
              state: 'Active',
              volumeScalar: 0.6,
              muted: false,
              isSystemSounds: false,
            },
          ],
        }),
        stderr: '',
        err: null,
      }),
    });

    const queryRes = await queryWindowsAppAudioSessions('spotify');
    assert.ok(queryRes && typeof queryRes.status === 'string');

    const ctrlRes = await setWindowsAppAudioVolume('powershell.exe', 50);
    assert.equal(ctrlRes.ok, false);
  });
});
