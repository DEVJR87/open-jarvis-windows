import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, execFileSync } from 'child_process';
import { f1TelemetryState } from './f1TelemetryEngine';

// ============================================================================
// TELEMETRIA REAL DE CPU DELTA (PARA /api/jarvis/health)
// ============================================================================
let prevCpuIdle = 0;
let prevCpuTotal = 0;

export function getCpuDeltaPct(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.irq +
      cpu.times.idle;
  }
  const idleDiff = idle - prevCpuIdle;
  const totalDiff = total - prevCpuTotal;
  prevCpuIdle = idle;
  prevCpuTotal = total;
  if (totalDiff <= 0) return 8;
  return Math.max(
    1,
    Math.min(100, Math.round(100 - (100 * idleDiff) / totalDiff))
  );
}

// ============================================================================
// 5. SCANNER AUTOMÁTICO DO PC WINDOWS (.lnk, .url, Steam, Epic, Pastas Reais)
// ============================================================================
export interface ScannedPcItem {
  id: string;
  name: string;
  normalizedName: string;
  category: 'game' | 'app' | 'folder';
  targetPath: string;
  launchArgs?: string[];
  source: string;
  isFallbackOnly?: boolean;
}

export interface RealUiCatalogItem {
  id: string;
  name: string;
  category: 'game' | 'app' | 'folder';
  targetPath: string;
  voiceAlias: string;
  isSystemDefault: boolean;
}

let cachedPcItems: ScannedPcItem[] = [];
let lastScanTimestamp = 0;
const SCAN_CACHE_TTL_MS = 45000;

export function normalizeText(str: string): string {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePhoneticPt(str: string): string {
  return normalizeText(str)
    .replace(/\b(robo|roblox|rob|hobby|hobi|roby|robi)\b/g, 'rob')
    .replace(/\b(ran|ram|rum|rumm|runn|ron)\b/g, 'run')
    .replace(/\brob\s*run\b/g, 'robrun')
    .replace(/\broblox\b/g, 'robrun')
    .replace(/\b(ark|arque|arqui)\b/g, 'arc')
    .replace(/\b(raider|raiders|reider|reiders|rider|riders)\b/g, 'raiders')
    .replace(/\b(counter|conter)\s*(strike|straik)\b/g, 'cs2');
}

function classifyShortcutCategory(
  name: string,
  fullPath: string
): 'game' | 'app' {
  const norm = normalizeText(`${name} ${fullPath}`);
  try {
    if (fullPath.toLowerCase().endsWith('.url')) {
      const content = fs.readFileSync(fullPath, 'utf8');
      if (/steam:\/\/rungameid\/|com\.epicgames\.launcher/i.test(content)) {
        return 'game';
      }
    }
  } catch {
    // ignore read error
  }

  if (
    /\b(steam|epic games|xbox|riot|battle net|ubisoft|ea app|gog|arc raiders|counter strike|cs2|cyberpunk|forza|gta|valorant|fortnite|minecraft|elden ring|call of duty|warzone|fifa|fc 24|fc 25|f1 24|f1 25|dota|league of legends|apex legends|overwatch|diablo|starfield|baldur|helldivers|palworld|roblox|rob run|robrun)\b/i.test(
      norm
    )
  ) {
    return 'game';
  }
  return 'app';
}

function isNoiseShortcut(name: string): boolean {
  return /\b(uninstall|desinstalar|readme|leia me|help|ajuda|manual|website|web site|license|licenca|changelog|release notes|report bug|crash reporter|diagnostic|updater|update|setup|installer)\b/i.test(
    normalizeText(name)
  );
}

function walkShortcutsRecursive(
  dirPath: string,
  maxDepth: number,
  currentDepth = 0,
  results: { name: string; fullPath: string; source: string }[] = [],
  sourceLabel = 'PC'
) {
  if (currentDepth > maxDepth) return results;
  if (!dirPath || !fs.existsSync(dirPath)) return results;

  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        walkShortcutsRecursive(
          fullPath,
          maxDepth,
          currentDepth + 1,
          results,
          sourceLabel
        );
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.lnk' || ext === '.url') {
          const cleanName = path.basename(entry.name, ext).trim();
          if (cleanName.length >= 2 && !isNoiseShortcut(cleanName)) {
            results.push({
              name: cleanName,
              fullPath,
              source: sourceLabel,
            });
          }
        }
      }
    }
  } catch {
    // ignore permission errors
  }
  return results;
}

function scanSteamInstalledGames(): ScannedPcItem[] {
  const items: ScannedPcItem[] = [];
  const possibleSteamApps: string[] = [
    'C:\\Program Files (x86)\\Steam\\steamapps',
    'C:\\Program Files\\Steam\\steamapps',
    'D:\\SteamLibrary\\steamapps',
    'E:\\SteamLibrary\\steamapps',
    'F:\\SteamLibrary\\steamapps',
    'D:\\Steam\\steamapps',
    'E:\\Steam\\steamapps',
  ];

  const vdfPaths = [
    'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf',
    'C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf',
  ];
  for (const vdf of vdfPaths) {
    if (fs.existsSync(vdf)) {
      try {
        const content = fs.readFileSync(vdf, 'utf8');
        const matches = content.matchAll(/"path"\s+"([^"]+)"/g);
        for (const m of matches) {
          const libPath = path.join(
            m[1].replace(/\\\\/g, '\\'),
            'steamapps'
          );
          if (!possibleSteamApps.includes(libPath)) {
            possibleSteamApps.push(libPath);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  for (const steamAppsDir of possibleSteamApps) {
    if (!fs.existsSync(steamAppsDir)) continue;
    try {
      const files = fs.readdirSync(steamAppsDir);
      for (const file of files) {
        if (file.startsWith('appmanifest_') && file.endsWith('.acf')) {
          const fullAcf = path.join(steamAppsDir, file);
          const content = fs.readFileSync(fullAcf, 'utf8');
          const appIdMatch = content.match(/"appid"\s+"(\d+)"/);
          const nameMatch = content.match(/"name"\s+"([^"]+)"/);
          if (appIdMatch && nameMatch) {
            const appId = appIdMatch[1];
            const gameName = nameMatch[1].trim();
            if (
              !/steamworks|redistributable|proton|steam linux runtime/i.test(
                gameName
              )
            ) {
              items.push({
                id: `pc-steam-${appId}`,
                name: gameName,
                normalizedName: normalizeText(gameName),
                category: 'game',
                targetPath: `steam://rungameid/${appId}`,
                source: 'Steam Library',
              });
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return items;
}

function scanEpicInstalledGames(): ScannedPcItem[] {
  const items: ScannedPcItem[] = [];
  const manifestsDir =
    'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  if (!fs.existsSync(manifestsDir)) return items;

  try {
    const files = fs.readdirSync(manifestsDir);
    for (const file of files) {
      if (!file.endsWith('.item')) continue;
      const fullPath = path.join(manifestsDir, file);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const data = JSON.parse(raw);
      if (data?.DisplayName && data?.InstallLocation && data?.LaunchExecutable) {
        const exePath = path.join(data.InstallLocation, data.LaunchExecutable);
        items.push({
          id: `pc-epic-${normalizeText(data.DisplayName).replace(/\s+/g, '-')}`,
          name: String(data.DisplayName).trim(),
          normalizedName: normalizeText(data.DisplayName),
          category: 'game',
          targetPath: exePath,
          source: 'Epic Games',
        });
      }
    }
  } catch {
    // ignore
  }
  return items;
}

function resolveStandardUserFolders() {
  const home = os.homedir();
  const oneDrive =
    process.env.OneDrive ||
    process.env.OneDriveConsumer ||
    path.join(home, 'OneDrive');

  const resolveRealFolder = (candidates: string[], fallback: string) => {
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return fallback;
  };

  const desktopPath = resolveRealFolder(
    [
      path.join(oneDrive, 'Ambiente de Trabalho'),
      path.join(oneDrive, 'Área de Trabalho'),
      path.join(oneDrive, 'Desktop'),
      path.join(home, 'Ambiente de Trabalho'),
      path.join(home, 'Área de Trabalho'),
      path.join(home, 'Desktop'),
    ],
    path.join(home, 'Desktop')
  );

  const downloadsPath = resolveRealFolder(
    [
      path.join(home, 'Downloads'),
      path.join(home, 'Transferências'),
      path.join(oneDrive, 'Downloads'),
      path.join(oneDrive, 'Transferências'),
    ],
    path.join(home, 'Downloads')
  );

  const documentsPath = resolveRealFolder(
    [
      path.join(oneDrive, 'Documentos'),
      path.join(oneDrive, 'Documents'),
      path.join(home, 'Documentos'),
      path.join(home, 'Documents'),
    ],
    path.join(home, 'Documents')
  );

  const picturesPath = resolveRealFolder(
    [
      path.join(oneDrive, 'Imagens'),
      path.join(oneDrive, 'Pictures'),
      path.join(home, 'Imagens'),
      path.join(home, 'Pictures'),
    ],
    path.join(home, 'Pictures')
  );

  const videosPath = resolveRealFolder(
    [
      path.join(home, 'Vídeos'),
      path.join(home, 'Videos'),
      path.join(oneDrive, 'Vídeos'),
      path.join(oneDrive, 'Videos'),
    ],
    path.join(home, 'Videos')
  );

  const musicPath = resolveRealFolder(
    [
      path.join(home, 'Música'),
      path.join(home, 'Músicas'),
      path.join(home, 'Music'),
      path.join(oneDrive, 'Música'),
      path.join(oneDrive, 'Music'),
    ],
    path.join(home, 'Music')
  );

  return {
    home,
    desktopPath,
    downloadsPath,
    documentsPath,
    picturesPath,
    videosPath,
    musicPath,
  };
}

function scanWindowsUserFolders(): ScannedPcItem[] {
  const {
    home,
    desktopPath,
    downloadsPath,
    documentsPath,
    picturesPath,
    videosPath,
    musicPath,
  } = resolveStandardUserFolders();

  const candidateFolders: { name: string; fullPath: string }[] = [
    { name: 'Downloads', fullPath: downloadsPath },
    { name: 'Transferências', fullPath: downloadsPath },
    { name: 'Documentos', fullPath: documentsPath },
    { name: 'Documents', fullPath: documentsPath },
    { name: 'Ambiente de Trabalho', fullPath: desktopPath },
    { name: 'Área de Trabalho', fullPath: desktopPath },
    { name: 'Desktop', fullPath: desktopPath },
    { name: 'Imagens', fullPath: picturesPath },
    { name: 'Pictures', fullPath: picturesPath },
    { name: 'Vídeos', fullPath: videosPath },
    { name: 'Videos', fullPath: videosPath },
    { name: 'Músicas', fullPath: musicPath },
    { name: 'Música', fullPath: musicPath },
    { name: 'Music', fullPath: musicPath },
    { name: 'Pasta do Usuário', fullPath: home },
  ];

  // Também adiciona subpastas reais diretas da Área de Trabalho e Documentos
  const directRoots = [desktopPath, documentsPath, downloadsPath];

  for (const rootDir of directRoots) {
    if (fs.existsSync(rootDir)) {
      try {
        const entries = fs.readdirSync(rootDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            candidateFolders.push({
              name: `Pasta ${entry.name}`,
              fullPath: path.join(rootDir, entry.name),
            });
          }
        }
      } catch {
        // ignore
      }
    }
  }

  const seenPaths = new Set<string>();
  const folders: ScannedPcItem[] = [];
  for (const f of candidateFolders) {
    if (fs.existsSync(f.fullPath)) {
      const key = `${normalizeText(f.name)}::${f.fullPath.toLowerCase()}`;
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        folders.push({
          id: `folder-${normalizeText(f.name).replace(/\s+/g, '-')}`,
          name: f.name,
          normalizedName: normalizeText(f.name),
          category: 'folder',
          targetPath: f.fullPath,
          source: 'Windows Explorer',
        });
      }
    }
  }
  return folders;
}

function scanInstalledRealWindowsApps(): ScannedPcItem[] {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 =
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const realAppCandidates: Array<{
    name: string;
    category: 'game' | 'app';
    paths: string[];
    protocolOrAlias?: string;
  }> = [
    {
      name: 'Google Chrome',
      category: 'app',
      paths: [
        path.join(programFiles, 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
      ],
    },
    {
      name: 'Microsoft Edge',
      category: 'app',
      paths: [
        path.join(programFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe'),
        path.join(programFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
      ],
    },
    {
      name: 'Brave Browser',
      category: 'app',
      paths: [
        path.join(
          programFiles,
          'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
        ),
        path.join(
          localAppData,
          'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
        ),
      ],
    },
    {
      name: 'Opera GX',
      category: 'app',
      paths: [
        path.join(localAppData, 'Programs\\Opera GX\\launcher.exe'),
        path.join(localAppData, 'Programs\\Opera\\launcher.exe'),
      ],
    },
    {
      name: 'Mozilla Firefox',
      category: 'app',
      paths: [
        path.join(programFiles, 'Mozilla Firefox\\firefox.exe'),
        path.join(programFilesX86, 'Mozilla Firefox\\firefox.exe'),
      ],
    },
    {
      name: 'Discord',
      category: 'app',
      paths: [path.join(localAppData, 'Discord\\Update.exe')],
    },
    {
      name: 'Spotify',
      category: 'app',
      paths: [
        path.join(
          process.env.APPDATA || '',
          'Spotify\\Spotify.exe'
        ),
        path.join(localAppData, 'Microsoft\\WindowsApps\\Spotify.exe'),
      ],
    },
    {
      name: 'Visual Studio Code',
      category: 'app',
      paths: [
        path.join(localAppData, 'Programs\\Microsoft VS Code\\Code.exe'),
        path.join(programFiles, 'Microsoft VS Code\\Code.exe'),
      ],
    },
    {
      name: 'OBS Studio',
      category: 'app',
      paths: [
        path.join(programFiles, 'obs-studio\\bin\\64bit\\obs64.exe'),
      ],
    },
    {
      name: 'Steam',
      category: 'game',
      paths: [
        path.join(programFilesX86, 'Steam\\steam.exe'),
        path.join(programFiles, 'Steam\\steam.exe'),
      ],
    },
    {
      name: 'Epic Games Launcher',
      category: 'game',
      paths: [
        path.join(
          programFilesX86,
          'Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe'
        ),
        path.join(
          programFiles,
          'Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe'
        ),
      ],
    },
    {
      name: 'EA App',
      category: 'game',
      paths: [
        path.join(
          programFiles,
          'Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe'
        ),
      ],
    },
    {
      name: 'Ubisoft Connect',
      category: 'game',
      paths: [
        path.join(programFilesX86, 'Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe'),
      ],
    },
    {
      name: 'Battle.net',
      category: 'game',
      paths: [
        path.join(programFilesX86, 'Battle.net\\Battle.net Launcher.exe'),
      ],
    },
    {
      name: 'Riot Client',
      category: 'game',
      paths: ['C:\\Riot Games\\Riot Client\\RiotClientServices.exe'],
    },
    {
      name: 'Bloco de Notas',
      category: 'app',
      paths: ['C:\\Windows\\System32\\notepad.exe'],
    },
    {
      name: 'Calculadora',
      category: 'app',
      paths: ['C:\\Windows\\System32\\calc.exe'],
    },
    {
      name: 'Gerenciador de Tarefas',
      category: 'app',
      paths: ['C:\\Windows\\System32\\Taskmgr.exe'],
    },
    {
      name: 'Explorador de Arquivos',
      category: 'app',
      paths: ['C:\\Windows\\explorer.exe'],
    },
  ];

  const found: ScannedPcItem[] = [];
  for (const candidate of realAppCandidates) {
    for (const p of candidate.paths) {
      if (p && fs.existsSync(p)) {
        found.push({
          id: `pc-exe-${normalizeText(candidate.name).replace(/\s+/g, '-')}`,
          name: candidate.name,
          normalizedName: normalizeText(candidate.name),
          category: candidate.category,
          targetPath: p,
          ...(candidate.name === 'Discord'
            ? { launchArgs: ['--processStart', 'Discord.exe'] }
            : {}),
          source: 'Windows Installed Program',
        });
        break;
      }
    }
  }
  return found;
}

export function getScannedPcItems(forceRefresh = false): ScannedPcItem[] {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedPcItems.length > 0 &&
    now - lastScanTimestamp < SCAN_CACHE_TTL_MS
  ) {
    return cachedPcItems;
  }

  const home = os.homedir();
  const appData =
    process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const programData = process.env.PROGRAMDATA || 'C:\\ProgramData';
  const publicDir = process.env.PUBLIC || 'C:\\Users\\Public';
  const oneDrive =
    process.env.OneDrive ||
    process.env.OneDriveConsumer ||
    path.join(home, 'OneDrive');

  const shortcutFolders: { dir: string; label: string; depth: number }[] = [
    { dir: path.join(home, 'Desktop'), label: 'Desktop', depth: 2 },
    {
      dir: path.join(home, 'Ambiente de Trabalho'),
      label: 'Ambiente de Trabalho',
      depth: 2,
    },
    {
      dir: path.join(home, 'Área de Trabalho'),
      label: 'Área de Trabalho',
      depth: 2,
    },
    {
      dir: path.join(oneDrive, 'Desktop'),
      label: 'OneDrive Desktop',
      depth: 2,
    },
    {
      dir: path.join(oneDrive, 'Ambiente de Trabalho'),
      label: 'OneDrive Ambiente de Trabalho',
      depth: 2,
    },
    {
      dir: path.join(oneDrive, 'Área de Trabalho'),
      label: 'OneDrive Área de Trabalho',
      depth: 2,
    },
    {
      dir: path.join(publicDir, 'Desktop'),
      label: 'Public Desktop',
      depth: 2,
    },
    {
      dir: path.join(
        appData,
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs'
      ),
      label: 'Menu Iniciar (Usuário)',
      depth: 3,
    },
    {
      dir: path.join(
        programData,
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs'
      ),
      label: 'Menu Iniciar (Sistema)',
      depth: 3,
    },
  ];

  const collected: ScannedPcItem[] = [];
  const seenNames = new Set<string>();

  // 1. Jogos da Biblioteca Steam e Epic Games
  for (const game of [
    ...scanSteamInstalledGames(),
    ...scanEpicInstalledGames(),
  ]) {
    if (!seenNames.has(game.normalizedName)) {
      seenNames.add(game.normalizedName);
      collected.push(game);
    }
  }

  // 2. Atalhos reais (.lnk / .url) da Área de Trabalho e Menu Iniciar
  for (const sf of shortcutFolders) {
    const shortcuts = walkShortcutsRecursive(
      sf.dir,
      sf.depth,
      0,
      [],
      sf.label
    );
    for (const sc of shortcuts) {
      const norm = normalizeText(sc.name);
      if (!norm || seenNames.has(norm)) continue;
      let resolvedShortcutTarget = sc.fullPath;
      if (sc.fullPath.toLowerCase().endsWith('.url')) {
        try {
          const urlContent = fs.readFileSync(sc.fullPath, 'utf8');
          const protoMatch = urlContent.match(
            /^[ \t]*URL[ \t]*=[ \t]*((?:steam:\/\/rungameid\/\d+|com\.epicgames\.launcher:\/\/[^\r\n]+))/im
          );
          if (protoMatch && protoMatch[1]) {
            resolvedShortcutTarget = protoMatch[1].trim();
          }
        } catch {
          // ignore read error
        }
      }
      seenNames.add(norm);
      collected.push({
        id: `pc-lnk-${norm.replace(/\s+/g, '-')}`,
        name: sc.name,
        normalizedName: norm,
        category: classifyShortcutCategory(sc.name, sc.fullPath),
        targetPath: resolvedShortcutTarget,
        source: sc.source,
      });
    }
  }

  // 3. Programas reais instalados verificados em disco (.exe reais do PC)
  for (const realApp of scanInstalledRealWindowsApps()) {
    if (!seenNames.has(realApp.normalizedName)) {
      seenNames.add(realApp.normalizedName);
      collected.push(realApp);
    }
  }

  // 4. Pastas reais do Windows Explorer
  for (const folder of scanWindowsUserFolders()) {
    if (!seenNames.has(folder.normalizedName)) {
      seenNames.add(folder.normalizedName);
      collected.push(folder);
    }
  }

  // 5. Atalhos nativos de sistema / web APENAS para fallback de busca por voz (não poluem o catálogo visual)
  const builtInVoiceFallbacks: ScannedPcItem[] = [
    {
      id: 'sys-edge',
      name: 'Microsoft Edge',
      normalizedName: 'microsoft edge navegador browser',
      category: 'app',
      targetPath: 'msedge',
      source: 'Windows System Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-chrome',
      name: 'Google Chrome',
      normalizedName: 'google chrome navegador',
      category: 'app',
      targetPath: 'chrome',
      source: 'Windows System Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-youtube',
      name: 'YouTube',
      normalizedName: 'youtube videos',
      category: 'app',
      targetPath: 'https://www.youtube.com',
      source: 'Web App Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-whatsapp',
      name: 'WhatsApp',
      normalizedName: 'whatsapp web mensagens',
      category: 'app',
      targetPath: 'https://web.whatsapp.com',
      source: 'Web App Fallback',
      isFallbackOnly: true,
    },
  ];

  for (const sys of builtInVoiceFallbacks) {
    if (!seenNames.has(sys.normalizedName)) {
      seenNames.add(sys.normalizedName);
      collected.push(sys);
    }
  }

  cachedPcItems = collected;
  lastScanTimestamp = now;
  return collected;
}

export function buildRealUiCatalogItems(forceRefresh = false): RealUiCatalogItem[] {
  const scanned = getScannedPcItems(forceRefresh);
  return scanned
    .filter((item) => !item.isFallbackOnly)
    .map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      targetPath: item.targetPath,
      voiceAlias: `${item.name.toLowerCase()}, ${item.normalizedName}`,
      isSystemDefault: true,
    }));
}

export function findBestPcMatchWithScore(
  query: string,
  options?:
    | string
    | {
        excludeFolders?: boolean;
        onlyFolders?: boolean;
        preferredType?: string;
      }
): { item: ScannedPcItem; score: number } | null {
  const preferredType =
    typeof options === 'string' ? options : options?.preferredType;
  const excludeFolders =
    typeof options === 'object' && options !== null
      ? Boolean(options.excludeFolders)
      : preferredType === 'game';
  const onlyFolders =
    typeof options === 'object' && options !== null
      ? Boolean(options.onlyFolders)
      : preferredType === 'folder';

  const rawTrimmedQuery = String(query || '').trim();
  // Nunca faz busca difusa em strings que já são protocolos diretos (ex: steam://rungameid/...),
  // evitando que o token "steam" dê match no atalho Steam.lnk do Menu Iniciar!
  if (
    /^(steam|com\.epicgames\.launcher|spotify|discord|ms-settings|xbox|https?|nvidia|system):/i.test(
      rawTrimmedQuery
    )
  ) {
    const exactProtoItem =
      getScannedPcItems(false).find(
        (it) => it.targetPath.toLowerCase() === rawTrimmedQuery.toLowerCase()
      ) || null;
    return exactProtoItem ? { item: exactProtoItem, score: 120 } : null;
  }

  const normQuery = normalizeText(rawTrimmedQuery)
    .replace(
      /\b(abrir|abre|iniciar|inicia|executar|executa|jogar|joga|explorar|explora|pasta|diretorio|aplicativo|programa|jogo|game|app|folder|no|na|do|da|de|dos|das|o|a|os|as|meu|minha|por|favor)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (!normQuery) return null;

  const phoneticQuery = normalizePhoneticPt(normQuery);
  const items = getScannedPcItems(false);
  let bestItem: ScannedPcItem | null = null;
  let bestScore = 0;

  const queryTokens = normQuery.split(' ').filter((t) => t.length >= 2);
  const phoneticQueryTokens = phoneticQuery
    .split(' ')
    .filter((t) => t.length >= 2);

  for (const item of items) {
    let score = 0;
    const itemNorm = item.normalizedName;
    const itemPhonetic = normalizePhoneticPt(item.name);

    // REGRA CRÍTICA: Se excludeFolders está ativo ou pediu JOGO, NUNCA seleciona uma PASTA (folder)
    if ((excludeFolders || preferredType === 'game') && item.category === 'folder') {
      continue;
    }
    // Se onlyFolders está ativo ou pediu PASTA (folder), ignora jogos/apps
    if ((onlyFolders || preferredType === 'folder') && item.category !== 'folder') {
      continue;
    }

    if (itemNorm === normQuery || itemPhonetic === phoneticQuery) {
      score += 100;
    } else if (
      itemNorm.startsWith(normQuery) ||
      normQuery.startsWith(itemNorm) ||
      (phoneticQuery.length >= 3 &&
        (itemPhonetic.startsWith(phoneticQuery) ||
          phoneticQuery.startsWith(itemPhonetic)))
    ) {
      score += 75;
    } else if (
      itemNorm.includes(normQuery) ||
      normQuery.includes(itemNorm) ||
      (phoneticQuery.length >= 4 &&
        (itemPhonetic.includes(phoneticQuery) ||
          phoneticQuery.includes(itemPhonetic)))
    ) {
      score += 55;
    }

    const itemStopwords = new Set([
      'do',
      'da',
      'de',
      'dos',
      'das',
      'no',
      'na',
      'nos',
      'nas',
      'em',
      'para',
      'com',
      'pasta',
      'diretorio',
    ]);
    const itemTokens = itemNorm
      .split(' ')
      .filter((t) => t.length >= 2 && !itemStopwords.has(t));
    for (const qt of queryTokens) {
      if (itemTokens.includes(qt)) {
        score += 22;
      } else if (
        qt.length >= 3 &&
        itemTokens.some(
          (it) => it.length >= 3 && (it.startsWith(qt) || qt.startsWith(it))
        )
      ) {
        score += 10;
      }
    }

    // Bônus fonético PT-BR/PT-PT (ex: "Robô", "Roblox", "Hobby Run" -> "Rob Run")
    const itemPhoneticTokens = itemPhonetic
      .split(' ')
      .filter((t) => t.length >= 2 && !itemStopwords.has(t));
    for (const pqt of phoneticQueryTokens) {
      if (itemPhoneticTokens.includes(pqt)) {
        score += 24;
      } else if (
        pqt.length >= 3 &&
        itemPhoneticTokens.some(
          (ipt) =>
            ipt.length >= 3 && (ipt.startsWith(pqt) || pqt.startsWith(ipt))
        )
      ) {
        score += 14;
      }
    }

    if (preferredType && item.category === preferredType && score > 0) {
      score += 18;
    }
    // Prioridade para protocolos diretos de lançamento de jogos (steam://rungameid/... ou Epic) sobre atalhos .lnk do Menu Iniciar
    if (
      score > 0 &&
      /^(steam:\/\/rungameid\/|com\.epicgames\.launcher:\/\/)/i.test(
        item.targetPath
      )
    ) {
      score += 16;
    }
    if (
      preferredType &&
      preferredType !== item.category &&
      item.category === 'folder'
    ) {
      score -= 40;
    }

    if (score > bestScore) {
      bestScore = score;
      bestItem = item;
    }
  }

  if (!bestItem || bestScore < 22) {
    return null;
  }

  return {
    item: bestItem,
    score: bestScore,
  };
}

export function findBestPcMatch(
  query: string,
  preferredType?: string
): ScannedPcItem | null {
  return findBestPcMatchWithScore(query, preferredType)?.item || null;
}

// ============================================================================
// 6. EXECUÇÃO FÍSICA SEGURA NO WINDOWS 10/11 (ZERO cmd /c / ZERO SHELL INJECTION)
// ============================================================================
export interface WindowsExecSpec {
  file: string;
  args: string[];
  displayCommand: string;
  windowsHide?: boolean;
  timeout?: number;
}

const DANGEROUS_EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.msi',
  '.msp',
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.scr',
  '.com',
  '.pif',
  '.hta',
  '.cpl',
  '.jar',
  '.reg',
  '.dll',
  '.sys',
  '.iso',
  '.img',
  '.vhd',
  '.vhdx',
]);

const BLOCKED_SCRIPT_EXTENSIONS_FOR_LAUNCH = new Set([
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.hta',
  '.scr',
  '.com',
  '.pif',
  '.reg',
  '.cpl',
  '.msi',
  '.msp',
  '.dll',
  '.sys',
  '.jar',
  '.iso',
  '.img',
  '.vhd',
  '.vhdx',
  '.appref-ms',
  '.msc',
  '.inf',
  '.sct',
  '.chm',
]);

const SAFE_DOCUMENT_EXTENSIONS_FOR_LAUNCH = new Set([
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.log',
  '.rtf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.svg',
  '.mp3',
  '.wav',
  '.flac',
  '.ogg',
  '.mp4',
  '.mkv',
  '.mov',
  '.avi',
  '.webm',
]);

const BLOCKED_INTERPRETER_BASENAMES = new Set([
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'wscript',
  'wscript.exe',
  'cscript',
  'cscript.exe',
  'mshta',
  'mshta.exe',
  'msiexec',
  'msiexec.exe',
  'regsvr32',
  'regsvr32.exe',
  'rundll32',
  'rundll32.exe',
  'python',
  'python.exe',
  'pythonw',
  'pythonw.exe',
  'py',
  'py.exe',
  'node',
  'node.exe',
  'java',
  'java.exe',
  'javaw',
  'javaw.exe',
  'certutil',
  'certutil.exe',
  'bitsadmin',
  'bitsadmin.exe',
  'installutil',
  'installutil.exe',
  'msbuild',
  'msbuild.exe',
  'reg',
  'reg.exe',
  'regedit',
  'regedit.exe',
  'net',
  'net.exe',
  'net1',
  'net1.exe',
  'sc',
  'sc.exe',
  'wmic',
  'wmic.exe',
  'schtasks',
  'schtasks.exe',
  'diskpart',
  'diskpart.exe',
  'format',
  'format.com',
  'bash',
  'bash.exe',
  'wsl',
  'wsl.exe',
  'hh',
  'hh.exe',
  'forfiles',
  'forfiles.exe',
  'pcalua',
  'pcalua.exe',
  'control',
  'control.exe',
  'odbcconf',
  'odbcconf.exe',
  'syncappvpublishingserver',
  'syncappvpublishingserver.exe',
  'cmstp',
  'cmstp.exe',
]);

const SAFE_DESKTOP_FILE_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.log',
]);

export const DESTRUCTIVE_WINDOWS_OPERATIONS = new Set([
  'desligar_pc',
  'reiniciar_pc',
  'hibernar_pc',
  'suspender_pc',
  'organizar_downloads',
]);

export interface ForceCloseProcessTarget {
  pid: number;
  processName: string;
  creationDate: string;
  windowTitle?: string;
}

type PendingConfirmationKind = 'system_operation' | 'force_close_process';

interface PendingDestructiveAction {
  token: string;
  kind: PendingConfirmationKind;
  operation: string;
  param: string;
  fileContent: string;
  label: string;
  expiresAt: number;
  forceCloseTargets?: ForceCloseProcessTarget[];
  displayName?: string;
}

const pendingDestructiveConfirmations = new Map<
  string,
  PendingDestructiveAction
>();

function pruneExpiredConfirmations(): void {
  const now = Date.now();
  for (const [k, v] of pendingDestructiveConfirmations.entries()) {
    if (v.expiresAt <= now) {
      pendingDestructiveConfirmations.delete(k);
    }
  }
}

export function createForceCloseConfirmation(
  displayName: string,
  targets: ForceCloseProcessTarget[]
): { token: string; expiresAt: number; label: string } {
  pruneExpiredConfirmations();
  const token = crypto.randomBytes(16).toString('hex');
  const safeName = String(displayName || 'a aplicação').trim() || 'a aplicação';
  const label = `forçar o encerramento de ${safeName} (atenção: trabalho não guardado pode ser perdido)`;
  const expiresAt = Date.now() + 45_000;
  pendingDestructiveConfirmations.set(token, {
    token,
    kind: 'force_close_process',
    operation: 'forcar_fechar_programa',
    param: safeName,
    fileContent: '',
    label,
    expiresAt,
    forceCloseTargets: targets.map((t) => ({
      pid: Math.trunc(Number(t.pid)),
      processName: String(t.processName || '').trim(),
      creationDate: String(t.creationDate || '').trim(),
      windowTitle: t.windowTitle ? String(t.windowTitle).trim() : undefined,
    })),
    displayName: safeName,
  });
  if (pendingDestructiveConfirmations.size > 10) {
    const oldestKey = pendingDestructiveConfirmations.keys().next().value;
    if (oldestKey) pendingDestructiveConfirmations.delete(oldestKey);
  }
  return { token, expiresAt, label };
}

export function encodePowerShellArgs(script: string): string[] {
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  return [
    '-NoProfile',
    '-NonInteractive',
    '-WindowStyle',
    'Hidden',
    '-EncodedCommand',
    b64,
  ];
}

export function runPowerShellEncoded(
  script: string,
  options: { timeout?: number; maxBuffer?: number } = {},
  callback?: (err: Error | null, stdout: string, stderr: string) => void
): void {
  execFile(
    'powershell.exe',
    encodePowerShellArgs(script),
    {
      windowsHide: true,
      timeout: options.timeout ?? 12000,
      maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
    },
    (err, stdout, stderr) => {
      if (callback) {
        callback(err, String(stdout || ''), String(stderr || ''));
      }
    }
  );
}

export function buildSafeStartProcessSpec(
  target: string,
  displayLabel?: string,
  launchArgs?: string[]
): WindowsExecSpec {
  const b64Target = Buffer.from(target, 'utf8').toString('base64');
  const cleanArgs = Array.isArray(launchArgs)
    ? launchArgs.map((a) => String(a || '').trim()).filter(Boolean)
    : [];

  let script: string;
  if (cleanArgs.length > 0) {
    const b64Args = Buffer.from(JSON.stringify(cleanArgs), 'utf8').toString(
      'base64'
    );
    script = `
$target = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Target}'))
$argList = @([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Args}')) | ConvertFrom-Json)
Start-Process -FilePath $target -ArgumentList $argList
`.trim();
  } else {
    script = `
$target = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Target}'))
Start-Process -FilePath $target
`.trim();
  }

  return {
    file: 'powershell.exe',
    args: encodePowerShellArgs(script),
    displayCommand:
      displayLabel ||
      (cleanArgs.length > 0
        ? `Start-Process "${target}" -ArgumentList ${JSON.stringify(cleanArgs)}`
        : `Start-Process "${target}"`),
    windowsHide: true,
    timeout: 12000,
  };
}

export function buildSafeExplorerSpec(
  targetPath: string,
  selectFile = false
): WindowsExecSpec {
  return {
    file: 'explorer.exe',
    args: selectFile ? [`/select,${targetPath}`] : [targetPath],
    displayCommand: selectFile
      ? `explorer.exe /select,"${targetPath}"`
      : `explorer.exe "${targetPath}"`,
    windowsHide: false,
    timeout: 12000,
  };
}

function buildPowerShellExecSpec(
  script: string,
  displayCommand: string,
  timeout = 12000
): WindowsExecSpec {
  return {
    file: 'powershell.exe',
    args: encodePowerShellArgs(script),
    displayCommand,
    windowsHide: true,
    timeout,
  };
}

function runWindowsExecSpec(
  spec: WindowsExecSpec,
  callback: (err: Error | null, stdout: string, stderr: string) => void
): void {
  execFile(
    spec.file,
    spec.args,
    {
      windowsHide: spec.windowsHide ?? true,
      timeout: spec.timeout ?? 12000,
      maxBuffer: 2 * 1024 * 1024,
    },
    (err, stdout, stderr) => {
      callback(err, String(stdout || ''), String(stderr || ''));
    }
  );
}

function hasUnsafeControlChars(str: string): boolean {
  return /[\x00-\x1f\x7f]/.test(str);
}

// ============================================================================
// V2 — POLÍTICA INDEPENDENTE DE SEGURANÇA NA ABERTURA DE PROGRAMAS E ATALHOS
// ============================================================================
export interface PathDangerCheckResult {
  dangerous: boolean;
  reason?: string;
}

export interface LnkInspectionResult {
  targetPath: string;
  arguments?: string;
  workingDirectory?: string;
}

export interface OpenIntentValidationResult {
  authorized: boolean;
  reason: string;
}

/**
 * V2.6 — Separa de forma segura o padrão legado do Discord Squirrel
 * ("...\Discord\Update.exe" --processStart Discord.exe) sem concatenação shell.
 */
export function extractDiscordSquirrelLaunch(raw: string): {
  filePath: string;
  launchArgs: string[];
} | null {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(
    /^"?([^"\r\n]+?[\\/]Discord[\\/]Update\.exe)"?\s+--processStart\s+Discord\.exe$/i
  );
  if (!match || !match[1]) return null;
  const candidatePath = match[1].trim();
  if (isDangerousOrUncWindowsPath(candidatePath).dangerous) return null;
  return {
    filePath: candidatePath,
    launchArgs: ['--processStart', 'Discord.exe'],
  };
}

/**
 * V2.1 — Rejeita caminhos UNC, barras de rede alternativas, prefixos de dispositivo (\\?\, \\.\, \??\),
 * traversal (..), file:// e NTFS Alternate Data Streams ANTES de qualquer acesso ao disco.
 */
export function isDangerousOrUncWindowsPath(
  rawPath: string
): PathDangerCheckResult {
  const raw = String(rawPath || '').trim();
  if (!raw) return { dangerous: true, reason: 'caminho vazio' };
  if (hasUnsafeControlChars(raw)) {
    return { dangerous: true, reason: 'caracteres de controlo inválidos' };
  }

  const unquoted = raw.replace(/^["']|["']$/g, '').trim();
  if (!unquoted) return { dangerous: true, reason: 'caminho vazio' };

  // Rejeita aspas embutidas ou delimitadores suspeitos num caminho de ficheiro
  if (unquoted.includes('"') || unquoted.includes('\0')) {
    return { dangerous: true, reason: 'aspas ou byte nulo embutido no caminho' };
  }

  // Prefixo UNC / Rede / Dispositivo Win32 / NT namespace (com \\, //, /\, \/)
  if (/^[\\/]{2}/.test(unquoted)) {
    return {
      dangerous: true,
      reason: 'caminho UNC, rede ou prefixo de dispositivo bloqueado',
    };
  }
  if (/^\\\?\?\\|^\/\?\?\//i.test(unquoted)) {
    return { dangerous: true, reason: 'prefixo NT namespace bloqueado' };
  }
  if (/^(?:file|smb|dav|ms-msdt|search-ms|javascript|vbscript|data):/i.test(unquoted)) {
    return { dangerous: true, reason: 'esquema de URI perigoso bloqueado' };
  }

  // Rejeita segmentos de traversal ".." antes da normalização
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(unquoted)) {
    return { dangerous: true, reason: 'path traversal (..) bloqueado' };
  }

  // Rejeita NTFS Alternate Data Streams (dois-pontos após letra de unidade, ex.: C:\x\a.txt:evil.exe)
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(unquoted);
  if (isWinDrive) {
    const afterDrive = unquoted.slice(2);
    if (afterDrive.includes(':')) {
      return {
        dangerous: true,
        reason: 'NTFS Alternate Data Stream (ADS) bloqueado',
      };
    }
  } else if (/^[A-Za-z]:(?![\\/])/.test(unquoted)) {
    // Caminhos relativos à diretoria atual de uma unidade (ex.: C:evil.exe) são ambíguos
    return {
      dangerous: true,
      reason: 'caminho relativo de unidade sem separador bloqueado',
    };
  }

  return { dangerous: false };
}

/**
 * V2.1 — Normaliza e canonicaliza caminhos locais de forma compatível com Windows
 * (incluindo resolução de symlinks/junções/reparse points quando checkRealpath=true).
 */
export function canonicalizeLocalWindowsPath(
  rawPath: string,
  options?: { checkRealpath?: boolean }
): string | null {
  const dangerBefore = isDangerousOrUncWindowsPath(rawPath);
  if (dangerBefore.dangerous) return null;

  const unquoted = String(rawPath || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();

  const isWinDrive = /^[A-Za-z]:[\\/]/.test(unquoted);
  const normalized = isWinDrive
    ? path.win32.normalize(unquoted)
    : path.normalize(unquoted);

  // Revalida após normalização para impedir contornos por colapso de barras
  if (isDangerousOrUncWindowsPath(normalized).dangerous) {
    return null;
  }

  if (options?.checkRealpath) {
    try {
      if (fs.existsSync(normalized)) {
        let resolved =
          typeof fs.realpathSync.native === 'function'
            ? fs.realpathSync.native(normalized)
            : fs.realpathSync(normalized);

        // Windows realpathSync.native pode devolver \\?\C:\... (local) ou \\?\UNC\... (rede!)
        if (/^\\\\\?\\UNC\\/i.test(resolved)) {
          return null;
        }
        if (/^\\\\\?\\[A-Za-z]:\\/i.test(resolved)) {
          resolved = resolved.slice(4);
        }
        if (isDangerousOrUncWindowsPath(resolved).dangerous) {
          return null;
        }
        return resolved;
      }
    } catch {
      // Se não foi possível resolver realpath/reparse point com segurança, recusa (fail-closed)
      return null;
    }
  }

  return normalized;
}

function normalizePathKeyForCompare(p: string): string {
  const canonical = canonicalizeLocalWindowsPath(p, { checkRealpath: false });
  if (!canonical) return '';
  return canonical.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function isBlockedRawInterpreterOrScript(targetPath: string): boolean {
  const clean = String(targetPath || '')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!clean || hasUnsafeControlChars(clean)) return true;
  if (isDangerousOrUncWindowsPath(clean).dangerous) return true;
  const base = path.win32.basename(clean).toLowerCase();
  if (BLOCKED_INTERPRETER_BASENAMES.has(base)) return true;
  const ext = path.win32.extname(clean).toLowerCase();
  if (ext && BLOCKED_SCRIPT_EXTENSIONS_FOR_LAUNCH.has(ext)) return true;
  return false;
}

export function isApprovedGameOrAppProtocol(raw: string): boolean {
  if (!raw || hasUnsafeControlChars(raw)) return false;
  if (/^steam:\/\/rungameid\/\d{1,12}$/i.test(raw)) return true;
  if (/^steam:\/\/open\/[a-z0-9_-]{1,40}$/i.test(raw)) return true;
  if (
    /^com\.epicgames\.launcher:\/\/apps\/[a-z0-9._:%/?=&-]{1,220}$/i.test(raw)
  ) {
    return true;
  }
  if (/^(spotify|discord|ms-settings|xbox):[a-z0-9._:/?=&-]{0,160}$/i.test(raw)) {
    return true;
  }
  return false;
}

export function parseValidatedHttpUrl(raw: string): string | null {
  if (!raw || hasUnsafeControlChars(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * V2.3 — Valida conteúdo de atalho .URL: permite apenas protocolos aprovados ou HTTP/HTTPS válidos.
 * Bloqueia file://, ms-msdt:, javascript:, UNC e esquemas desconhecidos (zero fallback perigoso).
 */
export function parseAndValidateUrlShortcutContent(
  urlFileContent: string
): { valid: boolean; target?: string; kind?: 'protocol' | 'http'; reason?: string } {
  const content = String(urlFileContent || '');
  const match = content.match(/^[ \t]*URL[ \t]*=[ \t]*([^\r\n]+)$/im);
  if (!match || !match[1]) {
    return { valid: false, reason: 'campo URL ausente no ficheiro .url' };
  }
  const extracted = match[1].trim();
  if (!extracted || hasUnsafeControlChars(extracted)) {
    return { valid: false, reason: 'URL inválido ou com caracteres de controlo' };
  }
  if (isApprovedGameOrAppProtocol(extracted)) {
    return { valid: true, target: extracted, kind: 'protocol' };
  }
  const validHttp = parseValidatedHttpUrl(extracted);
  if (validHttp) {
    return { valid: true, target: validHttp, kind: 'http' };
  }
  return {
    valid: false,
    reason: `esquema de URL não autorizado no atalho .url`,
  };
}

function inspectUrlShortcutFile(
  filePath: string
): { valid: boolean; target?: string; kind?: 'protocol' | 'http'; reason?: string } {
  const canonical = canonicalizeLocalWindowsPath(filePath, {
    checkRealpath: true,
  });
  if (!canonical) {
    return { valid: false, reason: 'caminho de atalho .url inválido ou UNC' };
  }
  try {
    const content = fs.readFileSync(canonical, 'utf8');
    return parseAndValidateUrlShortcutContent(content);
  } catch {
    return { valid: false, reason: 'não foi possível ler o ficheiro .url' };
  }
}

/**
 * V2.3 — Valida o destino real e os argumentos extraídos de um atalho .LNK.
 * Bloqueia destinos vazios/não inspecionáveis, UNC, interpretadores proibidos e argumentos suspeitos.
 */
export function validateInspectedLnkTarget(
  info: LnkInspectionResult | null | undefined,
  options?: { checkRealpath?: boolean }
): { valid: boolean; canonicalTarget?: string; reason?: string } {
  if (!info || !String(info.targetPath || '').trim()) {
    return {
      valid: false,
      reason: 'destino real do atalho .lnk não pôde ser inspecionado',
    };
  }

  const rawTarget = String(info.targetPath).trim();
  const danger = isDangerousOrUncWindowsPath(rawTarget);
  if (danger.dangerous) {
    return {
      valid: false,
      reason: `destino do atalho .lnk rejeitado (${danger.reason})`,
    };
  }

  if (isBlockedRawInterpreterOrScript(rawTarget)) {
    return {
      valid: false,
      reason: 'atalho .lnk aponta para interpretador ou script proibido',
    };
  }

  const canonicalTarget = canonicalizeLocalWindowsPath(rawTarget, {
    checkRealpath: Boolean(options?.checkRealpath),
  });
  if (!canonicalTarget) {
    return {
      valid: false,
      reason: 'não foi possível canonicalizar com segurança o destino do atalho .lnk',
    };
  }

  if (isBlockedRawInterpreterOrScript(canonicalTarget)) {
    return {
      valid: false,
      reason: 'destino real do atalho .lnk resolve para interpretador ou script proibido',
    };
  }

  const args = String(info.arguments || '').trim();
  if (args) {
    if (hasUnsafeControlChars(args)) {
      return { valid: false, reason: 'argumentos do .lnk contêm caracteres de controlo' };
    }
    // Bloqueia metacaracteres shell, caminhos UNC nos argumentos, download cradles e invocação de interpretadores
    if (
      /[|&;<>`]|(\$\()|\\\\|\/\//i.test(args) ||
      /\b(powershell|pwsh|cmd\.exe|wscript|cscript|mshta|rundll32|regsvr32|certutil|bitsadmin|msiexec|installutil|msbuild|invoke-expression|iex|downloadstring)\b/i.test(
        args
      ) ||
      /(?:^|\s)(?:-encodedcommand|-enc|-ec|\/c|\/k)(?=\s|$)/i.test(args)
    ) {
      return {
        valid: false,
        reason: 'argumentos perigosos detetados no atalho .lnk',
      };
    }
  }

  return { valid: true, canonicalTarget };
}

const lnkInspectionCache = new Map<
  string,
  { mtimeMs: number; result: LnkInspectionResult | null }
>();

/**
 * V2.3 — Inspeção somente-leitura de atalho .LNK no Windows via WScript.Shell (nunca executa o atalho).
 */
export function inspectWindowsLnkShortcutSync(
  lnkPath: string
): LnkInspectionResult | null {
  const canonical = canonicalizeLocalWindowsPath(lnkPath, {
    checkRealpath: true,
  });
  if (!canonical || !canonical.toLowerCase().endsWith('.lnk')) {
    return null;
  }
  if (process.platform !== 'win32') {
    return null;
  }
  try {
    const stat = fs.statSync(canonical);
    const cacheKey = canonical.toLowerCase();
    const cached = lnkInspectionCache.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.result;
    }

    const b64Path = Buffer.from(canonical, 'utf8').toString('base64');
    const psInspect = `
$p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Path}'))
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($p)
$obj = [PSCustomObject]@{
  targetPath = [string]$sc.TargetPath
  arguments = [string]$sc.Arguments
  workingDirectory = [string]$sc.WorkingDirectory
}
$json = $obj | ConvertTo-Json -Compress
[System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
`.trim();

    const stdout = execFileSync(
      'powershell.exe',
      encodePowerShellArgs(psInspect),
      {
        windowsHide: true,
        timeout: 3500,
        encoding: 'utf8',
      }
    );
    const b64Out = String(stdout || '').trim();
    if (!b64Out) {
      lnkInspectionCache.set(cacheKey, { mtimeMs: stat.mtimeMs, result: null });
      return null;
    }
    const parsed = JSON.parse(
      Buffer.from(b64Out, 'base64').toString('utf8')
    ) as LnkInspectionResult;
    const result: LnkInspectionResult = {
      targetPath: String(parsed?.targetPath || '').trim(),
      arguments: String(parsed?.arguments || '').trim(),
      workingDirectory: String(parsed?.workingDirectory || '').trim(),
    };
    lnkInspectionCache.set(cacheKey, { mtimeMs: stat.mtimeMs, result });
    return result;
  } catch {
    return null;
  }
}

/**
 * V2.2 + V2.4 — Valida se um caminho submetido ao gestor de atalhos personalizados
 * é seguro para persistência em jarvis-memory.json (bloqueia UNC, traversal, scripts e interpretadores).
 */
export function isSafePersistedCustomItemPath(rawPath: string): boolean {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed || hasUnsafeControlChars(trimmed)) return false;

  const discordLegacy = extractDiscordSquirrelLaunch(trimmed);
  if (discordLegacy) return true;

  if (isApprovedGameOrAppProtocol(trimmed)) return true;
  if (parseValidatedHttpUrl(trimmed)) return true;
  if (isDangerousOrUncWindowsPath(trimmed).dangerous) return false;
  if (isBlockedRawInterpreterOrScript(trimmed)) return false;
  return true;
}

/**
 * V2.5 — Guarda de intenção de abertura independente do modelo de IA.
 * Distingue ordens explícitas ("Jarvis, abre o Spotify", "Abre o GTA") de perguntas ("Como posso abrir o PowerShell?"),
 * negações ("Não abras o Chrome") e cenários hipotéticos ("O que acontece se abrir este ficheiro?").
 */
export function validateOpenCommandIntent(
  rawUserText: string
): OpenIntentValidationResult {
  const originalTrimmed = String(rawUserText || '').trim();
  if (!originalTrimmed) {
    return { authorized: false, reason: 'comando vazio' };
  }

  const normalized = originalTrimmed
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^(?:ei|ola|hey|ok|entao|sim|claro|certo|por\s+favor|por\s+gentileza|bom\s+dia|boa\s+tarde|boa\s+noite)\s*,?\s+/i,
      ''
    )
    .replace(/^(?:jarvis|javis|jarbas|javes)\s*,?\s*/i, '')
    .replace(
      /^(?:sim|claro|certo|ok|entao|por\s+favor|por\s+gentileza)\s*,?\s+/i,
      ''
    )
    .trim();

  if (!normalized || normalized.length < 3) {
    return { authorized: false, reason: 'comando demasiado curto' };
  }

  const normalizedNoPunct = normalized
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Rejeita negações ou proibições explícitas
  if (
    /^(?:nao|nunca|jamais|evita|evite|evitar|sem|para\s+de\s+abrir|pare\s+de\s+abrir)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'instrução negativa ou proibição de abertura',
    };
  }

  if (
    /\b(?:nao|nunca|jamais|evita|evite|evitar|sem|nao\s+quero|nao\s+e\s+para|nao\s+va[is]?|nao\s+precisa[s]?)\b(?:\s+\w+){0,4}\s+\b(?:abr\w*|inici\w*|execut\w*|rod\w*|jog\w*|lanc\w*|lig\w*|open|launch|start)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'negação associada a verbo de abertura',
    };
  }

  // 2. Rejeita perguntas informativas e cenários hipotéticos
  if (
    /^(?:como|qual|quais|quando|onde|por\s*que|porque|o\s+que|que\s+acontece|sera\s+que|e\s+se|se\s+eu|se\s+tu|se\s+voce|caso\s+eu|posso|devo|vale\s+a\s+pena|tem\s+problema|faz\s+mal|explica|explique|diz\s+me|diga\s+me|me\s+explica|me\s+diz|quero\s+saber|sabes|sabe)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'pergunta informativa ou hipotética',
    };
  }

  if (
    /\b(?:o\s+que\s+acontece\s+se|como\s+(?:posso|faco|fazer|se\s+abre|abrir|executar|iniciar)|caso\s+eu\s+abra|se\s+eu\s+abrir|se\s+abrir|se\s+executar|faz\s+mal\s+abrir|e\s+seguro\s+abrir)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'condicional hipotético ou pedido de explicação',
    };
  }

  const isPoliteOpenRequest =
    /^(?:por\s+favor\s*,?\s*)?(?:podes|pode|poderia|poderias|consegues|consegue|da\s+para)\s+(?:abrir|iniciar|jogar|executar|rodar|ligar|lancar|colocar|botar|meter|entrar\s+(?:no|na)|carregar|pesquisar)\b/i.test(
      normalizedNoPunct
    );

  if (originalTrimmed.endsWith('?') && !isPoliteOpenRequest) {
    return {
      authorized: false,
      reason: 'frase interrogativa sem pedido direto de abertura',
    };
  }

  // 3. Valida ordem explícita de abertura / execução / pesquisa / rotina
  const hasDirectOpenCommand =
    /^(?:(?:por\s+favor|chefe|agora|entao|ja|bora|vamos|ok|pronto|por\s+gentileza)\s*,?\s*)*(?:(?:podes|pode|poderia|poderias|consegues|consegue|da\s+para|quero\s+(?:que\s+(?:tu\s+|voce\s+)?)?|preciso\s+(?:que\s+(?:tu\s+|voce\s+)?)?|faz\s+(?:o\s+)?favor\s+de|vai|va)\s+)?(?:abrir|abre|abra|iniciar|inicia|jogar|joga|executar|executa|rodar|roda|ligar|liga|colocar|coloca|botar|bota|meter|mete|entrar\s+(?:no|na)|entra\s+(?:no|na)|lancar|lanca|carregar|carrega|pesquisar|pesquisa|procurar|procura|aceder\s+(?:ao|a)|acessar|acessa|ir\s+(?:para|ao|a)|open|launch|start)\b/i.test(
      normalizedNoPunct
    );

  if (hasDirectOpenCommand) {
    return { authorized: true, reason: 'ordem explícita de abertura' };
  }

  return {
    authorized: false,
    reason: 'ausência de ordem explícita de abertura',
  };
}

export function buildNvidiaHardwareHotkeySpec(
  vkCode: number,
  useAlt = true
): WindowsExecSpec {
  const safeVk = Math.max(1, Math.min(254, Math.round(vkCode)));
  const psScript = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class JarvisNvidiaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType); }' -ErrorAction SilentlyContinue
$altScan = [byte][JarvisNvidiaKey]::MapVirtualKey(0x12, 0)
$keyScan = [byte][JarvisNvidiaKey]::MapVirtualKey(${safeVk}, 0)
try {
  ${useAlt ? '[JarvisNvidiaKey]::keybd_event(0x12, $altScan, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 75;' : ''}
  [JarvisNvidiaKey]::keybd_event(${safeVk}, $keyScan, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 95
} finally {
  [JarvisNvidiaKey]::keybd_event(${safeVk}, $keyScan, 2, [UIntPtr]::Zero)
  ${useAlt ? 'Start-Sleep -Milliseconds 55; [JarvisNvidiaKey]::keybd_event(0x12, $altScan, 2, [UIntPtr]::Zero);' : ''}
}
`.trim();
  return buildPowerShellExecSpec(
    psScript,
    `NVIDIA.HOTKEY(${useAlt ? 'ALT+' : ''}0x${safeVk.toString(16).toUpperCase()})`
  );
}

export function buildNvidiaHardwareHotkeyCommand(
  vkCode: number,
  useAlt = true
): string {
  return buildNvidiaHardwareHotkeySpec(vkCode, useAlt).displayCommand;
}

function buildValidatedSpecForAuthorizedItem(
  item: ScannedPcItem,
  options?: {
    lnkInspector?: (lnkPath: string) => LnkInspectionResult | null;
    checkRealpath?: boolean;
  }
): WindowsExecSpec | null {
  const rawTarget = String(item.targetPath || '').trim();
  if (!rawTarget || hasUnsafeControlChars(rawTarget)) return null;

  // V2.6: Suporte seguro a Discord Squirrel legado ("...\Update.exe" --processStart Discord.exe)
  const discordLegacy = extractDiscordSquirrelLaunch(rawTarget);
  if (discordLegacy) {
    const canonicalExe = canonicalizeLocalWindowsPath(discordLegacy.filePath, {
      checkRealpath: options?.checkRealpath ?? process.platform === 'win32',
    });
    if (!canonicalExe || isBlockedRawInterpreterOrScript(canonicalExe)) {
      return null;
    }
    return buildSafeStartProcessSpec(
      canonicalExe,
      `LAUNCH_CATALOG("${item.name}")`,
      discordLegacy.launchArgs
    );
  }

  const unquoted = rawTarget.replace(/^["']|["']$/g, '').trim();

  // 1. Protocolo aprovado (Steam / Epic / Spotify / Discord / Xbox / ms-settings)
  if (isApprovedGameOrAppProtocol(unquoted)) {
    return buildSafeStartProcessSpec(unquoted, `LAUNCH_PROTOCOL("${unquoted}")`);
  }

  // 2. URL HTTP/HTTPS válida
  const validHttp = parseValidatedHttpUrl(unquoted);
  if (validHttp) {
    return buildSafeStartProcessSpec(validHttp, `OPEN_URL("${validHttp}")`);
  }

  // 3. Aliases internos confiáveis do fallback de voz (msedge, chrome)
  if (
    item.isFallbackOnly &&
    /^(msedge|chrome|firefox|brave|opera|spotify|discord|code)$/i.test(unquoted)
  ) {
    return buildSafeStartProcessSpec(unquoted, `LAUNCH_CATALOG("${item.name}")`);
  }

  // 4. V2.1: Rejeita UNC/traversal/dispositivo ANTES de qualquer acesso ao disco
  if (isDangerousOrUncWindowsPath(unquoted).dangerous) {
    return null;
  }

  const canonical = canonicalizeLocalWindowsPath(unquoted, {
    checkRealpath: options?.checkRealpath ?? process.platform === 'win32',
  });
  if (!canonical) return null;

  // Pasta local legítima
  if (item.category === 'folder') {
    return buildSafeExplorerSpec(canonical);
  }
  try {
    if (fs.existsSync(canonical) && fs.statSync(canonical).isDirectory()) {
      return buildSafeExplorerSpec(canonical);
    }
  } catch {
    return null;
  }

  // V2.4: Bloqueia interpretadores e scripts proibidos
  if (isBlockedRawInterpreterOrScript(canonical)) {
    return null;
  }

  const ext = path.win32.extname(canonical).toLowerCase();

  // V2.3: Atalho .URL -> extrai e valida estritamente o URL interno (zero fallback perigoso!)
  if (ext === '.url') {
    const urlCheck = inspectUrlShortcutFile(canonical);
    if (!urlCheck.valid || !urlCheck.target) {
      return null;
    }
    return buildSafeStartProcessSpec(
      urlCheck.target,
      urlCheck.kind === 'protocol'
        ? `LAUNCH_PROTOCOL("${urlCheck.target}")`
        : `OPEN_URL("${urlCheck.target}")`
    );
  }

  // V2.3: Atalho .LNK -> inspeciona destino real e argumentos antes de abrir (fail-closed!)
  if (ext === '.lnk') {
    const inspector = options?.lnkInspector || inspectWindowsLnkShortcutSync;
    const inspected = inspector(canonical);
    const lnkCheck = validateInspectedLnkTarget(inspected, {
      checkRealpath: options?.checkRealpath ?? process.platform === 'win32',
    });
    if (!lnkCheck.valid) {
      return null;
    }
    return buildSafeStartProcessSpec(canonical, `LAUNCH_CATALOG("${item.name}")`);
  }

  // Executável/recurso autorizado com argumentos estruturados opcionais (ex.: Discord Update.exe)
  return buildSafeStartProcessSpec(
    canonical,
    `LAUNCH_CATALOG("${item.name}")`,
    item.launchArgs
  );
}

export function buildWindowsNativeSpec(params: {
  target: string;
  targetType?: string;
  targetPath?: string;
  authorizedCustomItems?: ScannedPcItem[];
  scannedItemsOverride?: ScannedPcItem[];
  lnkInspector?: (lnkPath: string) => LnkInspectionResult | null;
}): WindowsExecSpec | null {
  const {
    target = '',
    targetType = 'app',
    targetPath = '',
    authorizedCustomItems = [],
    scannedItemsOverride,
    lnkInspector,
  } = params;
  const rawPath = String(targetPath || target).trim();
  const lowerPath = rawPath.toLowerCase();
  const lowerTarget = String(target || '').toLowerCase();

  // 0. Comandos especiais de sistema e atalhos NVIDIA ShadowPlay / Windows
  if (
    lowerPath === 'nvidia:instant-replay-save' ||
    lowerPath === 'nvidia:clip'
  ) {
    return buildNvidiaHardwareHotkeySpec(0x79, true); // Alt + F10
  }
  if (lowerPath === 'nvidia:record-toggle') {
    return buildNvidiaHardwareHotkeySpec(0x78, true); // Alt + F9
  }
  if (lowerPath === 'nvidia:screenshot') {
    return buildNvidiaHardwareHotkeySpec(0x70, true); // Alt + F1
  }
  if (lowerPath === 'nvidia:overlay') {
    return buildNvidiaHardwareHotkeySpec(0x5a, true); // Alt + Z
  }
  if (lowerPath === 'system:volume-up') {
    return buildPowerShellExecSpec(buildVkTapScript(0xaf, 5), 'SYSTEM.VOLUME_UP');
  }
  if (lowerPath === 'system:volume-down') {
    return buildPowerShellExecSpec(
      buildVkTapScript(0xae, 5),
      'SYSTEM.VOLUME_DOWN'
    );
  }
  if (lowerPath === 'system:volume-mute') {
    return buildPowerShellExecSpec(
      buildVkTapScript(0xad, 1),
      'SYSTEM.VOLUME_MUTE'
    );
  }
  if (lowerPath === 'system:minimize-all') {
    return buildPowerShellExecSpec(
      '(New-Object -ComObject Shell.Application).MinimizeAll()',
      'SYSTEM.MINIMIZE_ALL'
    );
  }

  // V2.6: Trata padrão legado Discord Squirrel antes da verificação de aspas
  const legacyDiscord = extractDiscordSquirrelLaunch(rawPath);
  if (legacyDiscord) {
    const trustedAll = [
      ...(scannedItemsOverride || getScannedPcItems()),
      ...authorizedCustomItems,
    ];
    const discordKey = normalizePathKeyForCompare(legacyDiscord.filePath);
    const matchingDiscord = trustedAll.find(
      (it) =>
        normalizePathKeyForCompare(
          extractDiscordSquirrelLaunch(it.targetPath)?.filePath || it.targetPath
        ) === discordKey
    );
    if (matchingDiscord) {
      return buildValidatedSpecForAuthorizedItem(
        {
          ...matchingDiscord,
          targetPath: legacyDiscord.filePath,
          launchArgs: legacyDiscord.launchArgs,
        },
        { lnkInspector }
      );
    }
  }

  const unquoted = rawPath.replace(/^["']|["']$/g, '').trim();
  if (!unquoted || hasUnsafeControlChars(unquoted)) {
    return null;
  }

  // 1. Protocolos diretos aprovados de jogos ou apps (steam://, Epic, Spotify, Discord, ms-settings, Xbox)
  if (isApprovedGameOrAppProtocol(unquoted)) {
    return buildSafeStartProcessSpec(unquoted, `LAUNCH_PROTOCOL("${unquoted}")`);
  }

  // 2. Se for URL web explícita (https:// ou http://), valida via new URL() e abre sem shell
  const validHttpUrl = parseValidatedHttpUrl(unquoted);
  if (validHttpUrl) {
    return buildSafeStartProcessSpec(validHttpUrl, `OPEN_URL("${validHttpUrl}")`);
  }

  // V2.1: Bloqueia caminhos UNC, prefixos \\?\, \\.\, file://, traversal (..) e ADS ANTES de qualquer acesso ao disco!
  if (isDangerousOrUncWindowsPath(unquoted).dangerous) {
    return null;
  }

  // V2.2: Constrói o universo confiável de origens autorizadas (Scanner do PC + atalhos custom-* autorizados no servidor)
  const scannedItems = scannedItemsOverride || getScannedPcItems();
  const safeCustomItems = authorizedCustomItems.filter(
    (it) =>
      String(it.id || '').startsWith('custom-') &&
      isSafePersistedCustomItemPath(it.targetPath)
  );
  const allAuthorizedItems = [...scannedItems, ...safeCustomItems];

  // 3. Correspondência direta por caminho canónico com item autorizado (Catálogo do PC ou Atalho Personalizado do utilizador)
  const requestedPathKey = normalizePathKeyForCompare(unquoted);
  if (requestedPathKey) {
    const authorizedByPath = allAuthorizedItems.find((item) => {
      const itemRaw =
        extractDiscordSquirrelLaunch(item.targetPath)?.filePath ||
        item.targetPath;
      return normalizePathKeyForCompare(itemRaw) === requestedPathKey;
    });
    if (authorizedByPath) {
      return buildValidatedSpecForAuthorizedItem(authorizedByPath, {
        lnkInspector,
      });
    }
  }

  // 3.5. Pastas locais legítimas ou documentos não-executáveis seguros existentes no disco
  // (V2.2: NUNCA executa .exe/.lnk/.url arbitrários fora do catálogo só porque existem no disco!)
  const canonicalCandidate = canonicalizeLocalWindowsPath(unquoted, {
    checkRealpath: true,
  });
  if (canonicalCandidate && fs.existsSync(canonicalCandidate)) {
    try {
      const stat = fs.statSync(canonicalCandidate);
      if (stat.isDirectory()) {
        return buildSafeExplorerSpec(canonicalCandidate);
      }
      const ext = path.win32.extname(canonicalCandidate).toLowerCase();
      if (
        ext &&
        SAFE_DOCUMENT_EXTENSIONS_FOR_LAUNCH.has(ext) &&
        !DANGEROUS_EXECUTABLE_EXTENSIONS.has(ext) &&
        !BLOCKED_SCRIPT_EXTENSIONS_FOR_LAUNCH.has(ext)
      ) {
        return buildSafeStartProcessSpec(
          canonicalCandidate,
          `OPEN_DOCUMENT("${path.win32.basename(canonicalCandidate)}")`
        );
      }
    } catch {
      return null;
    }
    // É um executável, atalho (.lnk/.url) ou ficheiro não autorizado fora do catálogo -> BLOQUEADO (V2.2)!
    return null;
  }

  // 4. Tenta encontrar automaticamente no Scanner do PC ou Atalhos Personalizados autorizados pelo nome
  const normTargetQuery = normalizeText(target);
  const normRawQuery = normalizeText(rawPath);
  const customByName = safeCustomItems.find((item) => {
    const normItem = normalizeText(item.name);
    return (
      (normTargetQuery && normItem === normTargetQuery) ||
      (normRawQuery && normItem === normRawQuery)
    );
  });
  if (customByName) {
    return buildValidatedSpecForAuthorizedItem(customByName, { lnkInspector });
  }

  let matched: ScannedPcItem | null = null;
  if (scannedItemsOverride) {
    matched =
      scannedItemsOverride.find((item) => {
        const normItem = normalizeText(item.name);
        return (
          (normTargetQuery && normItem === normTargetQuery) ||
          (normRawQuery && normItem === normRawQuery)
        );
      }) || null;
  } else {
    matched =
      findBestPcMatch(target, targetType) ||
      findBestPcMatch(rawPath, targetType);
  }

  if (matched) {
    return buildValidatedSpecForAuthorizedItem(matched, { lnkInspector });
  }

  // 5. Pastas clássicas do Windows por palavra-chave (PT-PT, PT-BR, EN e OneDrive)
  if (targetType === 'folder' || /\b(pasta|diretorio)\b/i.test(lowerTarget)) {
    const folderMatch = findBestPcMatch(target, 'folder');
    if (folderMatch) {
      return buildSafeExplorerSpec(folderMatch.targetPath);
    }
    const normFolderHint = normalizeText(`${rawPath} ${target}`);
    const stdFolders = resolveStandardUserFolders();
    if (
      normFolderHint.includes('download') ||
      normFolderHint.includes('transferencia')
    ) {
      return buildSafeExplorerSpec(stdFolders.downloadsPath);
    }
    if (normFolderHint.includes('document')) {
      return buildSafeExplorerSpec(stdFolders.documentsPath);
    }
    if (
      normFolderHint.includes('desktop') ||
      normFolderHint.includes('trabalho')
    ) {
      return buildSafeExplorerSpec(stdFolders.desktopPath);
    }
    if (
      normFolderHint.includes('imagen') ||
      normFolderHint.includes('picture') ||
      normFolderHint.includes('foto')
    ) {
      return buildSafeExplorerSpec(stdFolders.picturesPath);
    }
    if (normFolderHint.includes('video')) {
      return buildSafeExplorerSpec(stdFolders.videosPath);
    }
    if (normFolderHint.includes('music')) {
      return buildSafeExplorerSpec(stdFolders.musicPath);
    }
    return buildSafeExplorerSpec(stdFolders.home);
  }

  // 6. Se o usuário pediu explicitamente uma pesquisa web
  if (lowerTarget.startsWith('pesquisar ')) {
    const query = encodeURIComponent(
      target.replace(/^pesquisar\s+/i, '').trim()
    );
    const searchUrl = `https://www.google.com/search?q=${query}`;
    return buildSafeStartProcessSpec(searchUrl, `OPEN_URL("${searchUrl}")`);
  }

  // 6.5. Allowlist estrita de utilitários nativos e aplicações comuns do Windows (sem interpretadores/scripts)
  const SAFE_BUILTIN_APP_ALIASES: Record<string, string> = {
    notepad: 'notepad.exe',
    'notepad.exe': 'notepad.exe',
    'bloco de notas': 'notepad.exe',
    calc: 'calc.exe',
    'calc.exe': 'calc.exe',
    calculadora: 'calc.exe',
    mspaint: 'mspaint.exe',
    'mspaint.exe': 'mspaint.exe',
    paint: 'mspaint.exe',
    taskmgr: 'taskmgr.exe',
    'taskmgr.exe': 'taskmgr.exe',
    'gestor de tarefas': 'taskmgr.exe',
    'gerenciador de tarefas': 'taskmgr.exe',
    explorer: 'explorer.exe',
    'explorer.exe': 'explorer.exe',
    explorador: 'explorer.exe',
    snippingtool: 'snippingtool.exe',
    'snippingtool.exe': 'snippingtool.exe',
    chrome: 'chrome',
    'google chrome': 'chrome',
    msedge: 'msedge',
    edge: 'msedge',
    'microsoft edge': 'msedge',
    firefox: 'firefox',
    spotify: 'spotify:',
    discord: 'discord:',
    code: 'code',
    vscode: 'code',
    'vs code': 'code',
    steam: 'steam://open/main',
    winword: 'winword',
    word: 'winword',
    excel: 'excel',
    powerpnt: 'powerpnt',
    powerpoint: 'powerpnt',
    vlc: 'vlc',
    obs: 'obs64',
    obs64: 'obs64',
  };
  const aliasCandidate = normalizeText(rawPath) || normalizeText(target);
  const resolvedBuiltin =
    SAFE_BUILTIN_APP_ALIASES[lowerPath] ||
    SAFE_BUILTIN_APP_ALIASES[aliasCandidate] ||
    SAFE_BUILTIN_APP_ALIASES[normalizeText(target)];
  if (resolvedBuiltin) {
    if (resolvedBuiltin === 'explorer.exe') {
      return buildSafeExplorerSpec(resolveStandardUserFolders().home);
    }
    return buildSafeStartProcessSpec(
      resolvedBuiltin,
      `LAUNCH_ALLOWLIST("${resolvedBuiltin}")`
    );
  }

  // 7. Segurança: bloqueia qualquer caminho ou executável não autorizado (V2.2)
  return null;
}

export function buildWindowsNativeCommand(params: {
  target: string;
  targetType?: string;
  targetPath?: string;
  authorizedCustomItems?: ScannedPcItem[];
}): string {
  const spec = buildWindowsNativeSpec(params);
  return spec ? spec.displayCommand : '';
}

// ============================================================================
// CACHE DE JANELAS ABERTAS EM BACKGROUND (OTIMIZADO + SEM SHELL)
// ============================================================================
let cachedOpenWindowsText = '';
let isPollingWindows = false;
let openWindowsPollInterval: NodeJS.Timeout | null = null;

export function getCachedOpenWindowsText(): string {
  return cachedOpenWindowsText;
}

export function refreshOpenWindowsInBackground() {
  if (process.platform !== 'win32' || isPollingWindows) return;
  isPollingWindows = true;
  const psScript = `Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -Property ProcessName, MainWindowTitle | ConvertTo-Json -Compress`;
  runPowerShellEncoded(psScript, { timeout: 2000 }, (err, stdout) => {
    isPollingWindows = false;
    if (err || !stdout || !stdout.trim()) return;
    try {
      const parsed = JSON.parse(stdout.trim());
      const list = Array.isArray(parsed) ? parsed : [parsed];
      cachedOpenWindowsText = list
        .slice(0, 12)
        .map((p: { ProcessName?: string; MainWindowTitle?: string }) => {
          const safeProc = String(p.ProcessName || '')
            .replace(/[\r\n\t]/g, ' ')
            .slice(0, 40);
          const safeTitle = String(p.MainWindowTitle || '')
            .replace(/[\r\n\t"<>]/g, ' ')
            .slice(0, 70);
          return `${safeProc}: "${safeTitle}"`;
        })
        .join(' | ');
    } catch {
      // ignore parse errors
    }
  });
}

export function stopOpenWindowsPolling(): void {
  if (openWindowsPollInterval) {
    clearInterval(openWindowsPollInterval);
    openWindowsPollInterval = null;
  }
}

if (process.platform === 'win32') {
  openWindowsPollInterval = setInterval(refreshOpenWindowsInBackground, 25000);
  openWindowsPollInterval.unref?.();
  refreshOpenWindowsInBackground();
}

// ============================================================================
// BUSCA AUTOMÁTICA DO PRIMEIRO VÍDEO DO YOUTUBE (PARA DAR PLAY DIRETO)
// ============================================================================
export async function searchFirstYouTubeVideo(
  query: string
): Promise<{
  videoId: string | null;
  title: string | null;
  watchUrl: string;
  url: string;
}> {
  const cleanQuery = String(query || '').trim();
  const fallbackSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`;
  if (!cleanQuery) {
    return {
      videoId: null,
      title: null,
      watchUrl: 'https://www.youtube.com',
      url: 'https://www.youtube.com',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const response = await fetch(fallbackSearchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'pt-PT,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const html = await response.text();

    // Extrai o primeiro videoId real de ytInitialData
    const videoMatch =
      html.match(/"videoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})"/) ||
      html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    const titleMatch = html.match(
      /"videoRenderer":\{"videoId":"[a-zA-Z0-9_-]{11}".*?"title":\{"runs":\[\{"text":"([^"]+)"/
    );

    if (videoMatch && videoMatch[1]) {
      const videoId = videoMatch[1];
      const title = titleMatch?.[1] || cleanQuery;
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}&autoplay=1`;
      return {
        videoId,
        title,
        watchUrl,
        url: watchUrl,
      };
    }
  } catch {
    // Fallback se a rede estiver lenta
  }

  return {
    videoId: null,
    title: cleanQuery,
    watchUrl: fallbackSearchUrl,
    url: fallbackSearchUrl,
  };
}

export type SmartCloseScope =
  | 'current_tab'
  | 'named_tab'
  | 'browser_window'
  | 'browser_app'
  | 'folder'
  | 'application';

export interface SmartClosePendingActionPayload {
  operation: string;
  param: string;
  label: string;
  expiresAt: number;
  targetPids?: number[];
}

export interface SmartCloseResult {
  ok: boolean;
  nativeExecuted?: boolean;
  closedCount?: number;
  closedName?: string;
  query: string;
  spokenReply: string;
  command?: string;
  requiresConfirmation?: boolean;
  confirmationKind?: 'force_close_process';
  confirmToken?: string;
  pendingAction?: SmartClosePendingActionPayload;
  ambiguousCandidates?: string[];
}

export interface CloseIntentValidationResult {
  authorized: boolean;
  reason: string;
}

export interface ParsedSmartCloseIntent {
  scope: SmartCloseScope;
  cleanTarget: string;
  tabKeyword?: string;
  browserTarget?: string;
  folderFilterTokens: string[];
  rawQuery: string;
}

export interface SmartCloseResolutionPlan {
  scope: SmartCloseScope;
  displayName: string;
  allowBrowsers: boolean;
  exactProcessNames: string[];
  compactProcessNames: string[];
  conditionalProcessRules: Array<{
    processName: string;
    requiredTitleSubstring: string;
  }>;
  strictTitlePhrases: string[];
  excludeTitleMatchForEditorsAndBrowsers: boolean;
  allowMultipleDistinctApps: boolean;
  ambiguousReason?: string;
}

export interface ProcessInspectionRecord {
  pid: number;
  parentPid: number;
  processName: string;
  commandLine?: string | null;
  mainWindowTitle?: string | null;
  creationDate?: string | null;
}

const SMART_CLOSE_BROWSER_NAMES = new Set([
  'msedge',
  'chrome',
  'brave',
  'opera',
  'firefox',
]);

const SMART_CLOSE_BROWSER_SPOKEN_MAP: Record<string, string[]> = {
  navegador: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
  browser: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
  edge: ['msedge'],
  'microsoft edge': ['msedge'],
  chrome: ['chrome'],
  'google chrome': ['chrome'],
  brave: ['brave'],
  opera: ['opera'],
  'opera gx': ['opera'],
  firefox: ['firefox'],
  'mozilla firefox': ['firefox'],
};

const SMART_CLOSE_PROTECTED_PROCESSES = new Set([
  'explorer',
  'node',
  'tsx',
  'cmd',
  'powershell',
  'pwsh',
  'conhost',
  'windowsterminal',
  'svchost',
  'dwm',
  'searchhost',
  'startmenuexperiencehost',
  'shellexperiencehost',
  'textinputhost',
  'lsass',
  'csrss',
  'winlogon',
  'services',
  'system',
  'audiodg',
  'ctfmon',
  'runtimebroker',
]);

// Aliases específicos e validados (V3.3): sem tokens genéricos como "studio", "code", "javaw" ou "discovery".
const SMART_CLOSE_PROCESS_ALIASES: Record<string, string[]> = {
  navegador: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
  browser: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
  edge: ['msedge'],
  'microsoft edge': ['msedge'],
  chrome: ['chrome'],
  'google chrome': ['chrome'],
  brave: ['brave'],
  opera: ['opera'],
  'opera gx': ['opera'],
  firefox: ['firefox'],
  'mozilla firefox': ['firefox'],
  discord: ['discord'],
  spotify: ['spotify'],
  steam: ['steam'],
  epic: ['epicgameslauncher'],
  'epic games': ['epicgameslauncher'],
  'epic games launcher': ['epicgameslauncher'],
  'arc raiders': [
    'pioneer',
    'arcraiders',
    'pioneergame',
    'pioneergame-win64-shipping',
  ],
  'rob run': ['robrun'],
  roblox: ['robloxplayerbeta', 'robloxplayerlauncher'],
  cs2: ['cs2'],
  'counter strike': ['cs2'],
  'counter strike 2': ['cs2'],
  f1: ['f1_25', 'f1_24', 'f1_23'],
  'f1 25': ['f1_25'],
  'f1 24': ['f1_24'],
  'f1 23': ['f1_23'],
  valorant: ['valorant', 'valorant-win64-shipping'],
  fortnite: ['fortniteclient-win64-shipping', 'fortnite'],
  gta: ['gta5', 'playgtav'],
  'gta 5': ['gta5', 'playgtav'],
  'gta v': ['gta5', 'playgtav'],
  cyberpunk: ['cyberpunk2077'],
  'cyberpunk 2077': ['cyberpunk2077'],
  vscode: ['code'],
  'vs code': ['code'],
  'visual studio code': ['code'],
  'visual studio': ['devenv'],
  obs: ['obs64', 'obs32'],
  'obs studio': ['obs64', 'obs32'],
  calculadora: ['calculatorapp', 'calc'],
  calculator: ['calculatorapp', 'calc'],
  'bloco de notas': ['notepad'],
  notepad: ['notepad'],
  word: ['winword'],
  'microsoft word': ['winword'],
  excel: ['excel'],
  'microsoft excel': ['excel'],
  powerpoint: ['powerpnt'],
  telegram: ['telegram'],
  vlc: ['vlc'],
  photoshop: ['photoshop'],
};

const SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS = new Set([
  'studio',
  'code',
  'javaw',
  'java',
  'discovery',
  'arc',
  'notas',
  'bloco',
  'visual',
  'game',
  'jogo',
  'app',
  'aplicativo',
  'programa',
  'janela',
  'aba',
  'pasta',
  'system',
  'sistema',
  'win',
  'windows',
  'update',
  'updater',
  'launcher',
  'client',
  'server',
  'service',
  'helper',
  'host',
  'player',
  'manager',
  'editor',
  'viewer',
  'browser',
  'navegador',
  'microsoft',
  'google',
  'adobe',
  'auto',
  'pro',
  'plus',
  'live',
  'web',
  'net',
  'run',
  'start',
  'main',
  'new',
  'open',
  'close',
  'file',
  'data',
  'temp',
  'test',
  'user',
  'home',
  'work',
  'docs',
  'doc',
  'setup',
  'unins000',
  'python',
  'pythonw',
  'node',
  'cmd',
  'powershell',
  'pwsh',
]);

const SMART_CLOSE_DOCUMENT_EDITORS_AND_BROWSERS = new Set([
  'msedge',
  'chrome',
  'brave',
  'opera',
  'firefox',
  'winword',
  'excel',
  'powerpnt',
  'notepad',
  'notepad++',
  'code',
  'devenv',
  'notion',
  'obsidian',
  'onenote',
  'acrobat',
  'acrord32',
]);

function normalizeCloseText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * V3.5 — Validação de intenção de encerramento independente do modelo de IA.
 * Distingue ordens reais ("Fecha o Discord") de perguntas ("Como posso fechar o Discord?"),
 * instruções negativas ("Não feches o Discord") e hipóteses ("O que acontece se fechar o Discord?").
 */
export function validateCloseCommandIntent(
  rawUserText: string,
  options?: { allowUndoCorrection?: boolean }
): CloseIntentValidationResult {
  const originalTrimmed = String(rawUserText || '').trim();
  if (!originalTrimmed) {
    return { authorized: false, reason: 'comando vazio' };
  }

  const normalized = normalizeCloseText(originalTrimmed)
    .replace(/^(?:ei|ola|hey|ok|entao|bom dia|boa tarde|boa noite)\s*,?\s+/i, '')
    .replace(/^(?:jarvis|javis|jarbas|javes)\s*,?\s*/i, '')
    .trim();

  if (!normalized || normalized.length < 3) {
    return { authorized: false, reason: 'comando demasiado curto' };
  }

  const normalizedNoPunct = normalized
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Rejeita negações ou proibições explícitas
  if (
    /^(?:nao|nunca|jamais|evita|evite|evitar|sem|deixa\s+aberto|deixe\s+aberto|mantem\s+aberto|mantenha\s+aberto|para\s+de\s+fechar|pare\s+de\s+fechar)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'instrução negativa ou proibição de encerramento',
    };
  }

  if (
    /\b(?:nao|nunca|jamais|evita|evite|evitar|sem|nao\s+quero|nao\s+e\s+para|nao\s+va[is]?|nao\s+precisa[s]?)\b(?:\s+\w+){0,4}\s+\b(?:fech\w*|encerr\w*|sair|sai|matar|mata|parar|para|deslig\w*|close|kill)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'negação associada a verbo de encerramento',
    };
  }

  if (
    /\b(?:deixa|deixe|mantem|mantenha)\b(?:\s+\w+){0,4}\s+\b(?:aberto|aberta|abertos|abertas|a\s+correr|rodando|ativo|ativa)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'pedido para manter aplicação aberta',
    };
  }

  // 2. Rejeita perguntas informativas e cenários hipotéticos
  if (
    /^(?:como|qual|quais|quando|onde|por\s*que|porque|o\s+que|que\s+acontece|sera\s+que|e\s+se|se\s+eu|se\s+tu|se\s+voce|caso\s+eu|posso|devo|vale\s+a\s+pena|tem\s+problema|faz\s+mal|explica|explique|diz\s+me|diga\s+me|me\s+explica|me\s+diz|quero\s+saber|sabes|sabe)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'pergunta informativa ou hipotética',
    };
  }

  if (
    /\b(?:o\s+que\s+acontece\s+se|como\s+(?:posso|faco|fazer|se\s+fecha|fechar|encerrar|sair)|caso\s+eu\s+feche|se\s+eu\s+fechar|se\s+fechar|se\s+encerrar|se\s+sair|perco\s+algo\s+se\s+fechar|estraga\s+se\s+fechar)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'condicional hipotético ou pedido de explicação',
    };
  }

  const isPoliteRequestQuestion =
    /^(?:por\s+favor\s*,?\s*)?(?:podes|pode|poderia|poderias|consegues|consegue|da\s+para)\s+(?:fechar|encerrar|sair\s+(?:do|da|de))\b/i.test(
      normalizedNoPunct
    );

  if (originalTrimmed.endsWith('?') && !isPoliteRequestQuestion) {
    return {
      authorized: false,
      reason: 'frase interrogativa sem pedido direto de encerramento',
    };
  }

  // 3. Rejeita frases sobre mecânicas de jogo / conversa genérica
  if (
    /\b(?:como\s+matar|matar\s+o\s+boss|matar\s+inimigo|encerrar\s+a\s+conversa|fechar\s+negocio|fechar\s+acordo|fechar\s+contrato)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'expressão idiomática não relacionada com encerramento de app',
    };
  }

  // 4. Valida autorização explícita (imperativo, pedido educado ou correção explícita)
  const hasDirectCloseCommand =
    /^(?:(?:por\s+favor|chefe|agora|entao|ja|ta\s+bom|ok|pronto|acabei|terminei|por\s+gentileza)\s*,?\s*)*(?:(?:podes|pode|poderia|poderias|consegues|consegue|da\s+para|quero\s+que\s+(?:tu\s+|voce\s+)?|preciso\s+que\s+(?:tu\s+|voce\s+)?|faz\s+(?:o\s+)?favor\s+de|vai|va)\s+)?(?:fechar|fecha|feche|feches|encerrar|encerra|encerre|sair\s+(?:do|da|de)|sai\s+(?:do|da|de)|close)\b/i.test(
      normalizedNoPunct
    );

  if (hasDirectCloseCommand) {
    return { authorized: true, reason: 'ordem explícita de encerramento' };
  }

  if (options?.allowUndoCorrection) {
    const hasExplicitUndoClose =
      /\b(?:abriste|abriu)\s+(?:a\s+coisa\s+errada|o\s+errado|errado)|(?:fecha|feche|encerra|encerre)\s+(?:o\s+que\s+abriste|o\s+que\s+abriu|isso|essa\s+janela|essa\s+aba)|^(?:desfaz|desfazer|desfaca)\s+(?:isso|a\s+ultima\s+acao|o\s+ultimo\s+comando)\b/i.test(
        normalizedNoPunct
      );
    if (hasExplicitUndoClose) {
      return {
        authorized: true,
        reason: 'correção explícita para desfazer abertura anterior',
      };
    }
  }

  return {
    authorized: false,
    reason: 'ausência de ordem explícita de encerramento',
  };
}

/**
 * Validação leve usada quando um endpoint recebe apenas o nome do alvo ou uma frase direta.
 * Rejeita perguntas/negações óbvias preservando contratos diretos como { query: "discord" }.
 */
export function isRejectedDirectCloseQuery(rawQuery: string): boolean {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return true;
  const norm = normalizeCloseText(trimmed)
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return true;
  if (
    /^(?:nao|nunca|jamais|como|qual|quais|quando|onde|por\s*que|porque|o\s+que|sera\s+que|e\s+se|se\s+eu|posso|devo)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (
    /\b(?:nao\s+(?:fech|encerr|sair)|o\s+que\s+acontece|como\s+(?:posso\s+)?fechar)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (
    trimmed.endsWith('?') &&
    !/^(?:podes|pode|poderia|consegues|consegue)\s+(?:fechar|encerrar)/i.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

/**
 * V3.4 — Interpreta a intenção original ANTES de remover palavras como "aba" ou "janela".
 */
export function parseSmartCloseIntent(rawQuery: string): ParsedSmartCloseIntent {
  const normRaw = normalizeCloseText(rawQuery)
    .replace(/[^a-z0-9\s._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove apenas palavras de cortesia / verbo inicial preservando "aba", "janela", "esta", "atual", "pasta"
  const withoutLead = normRaw
    .replace(
      /^(?:(?:jarvis|por\s+favor|chefe)\s+)*(?:(?:podes|pode|poderia|consegues|consegue)\s+)?(?:fechar|fecha|feche|encerrar|encerra|encerre|sair\s+(?:do|da|de)|sai\s+(?:do|da|de)|matar|mata|desligar|desliga|parar|para|pare|close)\s+/i,
      ''
    )
    .replace(/\s+(?:por\s+favor|chefe|agora)$/i, '')
    .trim();

  // 1. Pastas / Explorador de Ficheiros
  if (
    /\b(pasta|pastas|transferencias|downloads|documentos|ambiente de trabalho|area de trabalho|desktop|imagens|videos|musicas|explorador|explorer)\b/i.test(
      withoutLead
    ) &&
    !/\b(aba|separador|tab)\b/i.test(withoutLead)
  ) {
    const folderFilterTokens: string[] = [];
    if (
      withoutLead.includes('download') ||
      withoutLead.includes('transferencia')
    ) {
      folderFilterTokens.push('downloads', 'transferencias', 'transferências');
    } else if (withoutLead.includes('document')) {
      folderFilterTokens.push('documents', 'documentos');
    } else if (
      withoutLead.includes('desktop') ||
      withoutLead.includes('trabalho')
    ) {
      folderFilterTokens.push(
        'desktop',
        'ambiente de trabalho',
        'area de trabalho'
      );
    } else if (
      withoutLead.includes('imagen') ||
      withoutLead.includes('picture')
    ) {
      folderFilterTokens.push('pictures', 'imagens');
    } else if (withoutLead.includes('video')) {
      folderFilterTokens.push('videos', 'vídeos');
    } else if (withoutLead.includes('music')) {
      folderFilterTokens.push('music', 'musicas', 'músicas');
    }

    return {
      scope: 'folder',
      cleanTarget: withoutLead || 'pasta',
      folderFilterTokens,
      rawQuery,
    };
  }

  // 2. Diferenciação estrita de ABAS ("fecha esta aba", "fecha a aba do YouTube", "fecha a aba do Edge")
  const hasExplicitTabWord = /\b(aba|abas|separador|tab)\b/i.test(withoutLead);
  const isYoutubeOrWhatsapp = /\b(youtube|whatsapp)\b/i.test(withoutLead);

  if (hasExplicitTabWord || isYoutubeOrWhatsapp) {
    const tabRemainder = withoutLead
      .replace(
        /\b(o|a|os|as|do|da|dos|das|de|no|na|nos|nas|meu|minha|este|esta|esse|essa|atual|ativa|corrente|aqui|aba|abas|separador|tab|janela|navegador|browser)\b/g,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();

    if (
      !tabRemainder ||
      /^(atual|ativa|esta|essa|corrente)$/i.test(tabRemainder)
    ) {
      return {
        scope: 'current_tab',
        cleanTarget: 'aba atual',
        folderFilterTokens: [],
        rawQuery,
      };
    }

    if (tabRemainder.includes('whatsapp')) {
      return {
        scope: 'named_tab',
        cleanTarget: 'whatsapp',
        tabKeyword: 'whatsapp',
        folderFilterTokens: [],
        rawQuery,
      };
    }
    if (tabRemainder.includes('youtube')) {
      return {
        scope: 'named_tab',
        cleanTarget: 'youtube',
        tabKeyword: 'youtube',
        folderFilterTokens: [],
        rawQuery,
      };
    }

    // Ex.: "fecha a aba do Edge" / "fecha a aba do Chrome" -> NUNCA fecha o browser inteiro!
    const matchedBrowserKey = Object.keys(SMART_CLOSE_BROWSER_SPOKEN_MAP).find(
      (k) => tabRemainder === k || tabRemainder.includes(k)
    );
    if (matchedBrowserKey) {
      return {
        scope: 'named_tab',
        cleanTarget: tabRemainder,
        browserTarget: matchedBrowserKey,
        folderFilterTokens: [],
        rawQuery,
      };
    }

    return {
      scope: 'named_tab',
      cleanTarget: tabRemainder,
      tabKeyword: tabRemainder,
      folderFilterTokens: [],
      rawQuery,
    };
  }

  // 3. Limpeza controlada de alvo (agora sabendo se pediu "janela")
  const hasExplicitWindowWord = /\b(janela)\b/i.test(withoutLead);

  const cleanTarget = withoutLead
    .replace(
      /\b(o|a|os|as|do|da|dos|das|de|no|na|nos|nas|meu|minha|este|esta|esse|essa|jogo|game|aplicativo|app|programa|janela)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  // 4. Janela específica de navegador vs Navegador completo
  const matchedBrowserKey = Object.keys(SMART_CLOSE_BROWSER_SPOKEN_MAP).find(
    (k) => cleanTarget === k
  );

  if (matchedBrowserKey) {
    if (hasExplicitWindowWord) {
      return {
        scope: 'browser_window',
        cleanTarget: matchedBrowserKey,
        browserTarget: matchedBrowserKey,
        folderFilterTokens: [],
        rawQuery,
      };
    }
    return {
      scope: 'browser_app',
      cleanTarget: matchedBrowserKey,
      browserTarget: matchedBrowserKey,
      folderFilterTokens: [],
      rawQuery,
    };
  }

  return {
    scope: 'application',
    cleanTarget,
    folderFilterTokens: [],
    rawQuery,
  };
}

/**
 * V3.3 — Hierarquia segura de identificação de processos:
 * 1. Executável conhecido / alias validado (sem tokens genéricos).
 * 2. Catálogo real do PC (quando fiável, score >= 78 e executável não-genérico).
 * 3. Regras condicionais específicas (ex.: Minecraft em javaw apenas com título "minecraft").
 * 4. Título de janela inequívoco (frase completa, excluindo editores/navegadores).
 */
export function resolveSmartCloseTarget(
  parsed: ParsedSmartCloseIntent,
  catalogOverride?: ScannedPcItem[]
): SmartCloseResolutionPlan {
  const cleanTarget = parsed.cleanTarget;
  const exactProcessNames = new Set<string>();
  const compactProcessNames = new Set<string>();
  const conditionalProcessRules: Array<{
    processName: string;
    requiredTitleSubstring: string;
  }> = [];
  const strictTitlePhrases = new Set<string>();

  const allowBrowsers =
    parsed.scope === 'browser_app' || parsed.scope === 'browser_window';

  let displayName = cleanTarget || 'o aplicativo';

  if (allowBrowsers && parsed.browserTarget) {
    const procs = SMART_CLOSE_BROWSER_SPOKEN_MAP[parsed.browserTarget] || [];
    for (const p of procs) exactProcessNames.add(p);
    return {
      scope: parsed.scope,
      displayName: parsed.browserTarget,
      allowBrowsers: true,
      exactProcessNames: Array.from(exactProcessNames),
      compactProcessNames: [],
      conditionalProcessRules: [],
      strictTitlePhrases: [],
      excludeTitleMatchForEditorsAndBrowsers: false,
      allowMultipleDistinctApps:
        parsed.browserTarget === 'navegador' ||
        parsed.browserTarget === 'browser',
    };
  }

  if (!cleanTarget || cleanTarget.length < 2) {
    return {
      scope: parsed.scope,
      displayName,
      allowBrowsers: false,
      exactProcessNames: [],
      compactProcessNames: [],
      conditionalProcessRules: [],
      strictTitlePhrases: [],
      excludeTitleMatchForEditorsAndBrowsers: true,
      allowMultipleDistinctApps: false,
      ambiguousReason: 'Alvo vazio ou insuficiente.',
    };
  }

  // Rejeita palavras genéricas isoladas (ex.: "studio", "code", "javaw", "discovery", "jogo", "programa")
  if (
    SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(cleanTarget) &&
    !SMART_CLOSE_PROCESS_ALIASES[cleanTarget]
  ) {
    return {
      scope: parsed.scope,
      displayName,
      allowBrowsers: false,
      exactProcessNames: [],
      compactProcessNames: [],
      conditionalProcessRules: [],
      strictTitlePhrases: [],
      excludeTitleMatchForEditorsAndBrowsers: true,
      allowMultipleDistinctApps: false,
      ambiguousReason: `O termo "${cleanTarget}" é demasiado genérico para encerrar com segurança.`,
    };
  }

  // Caso especial seguro para Minecraft: nunca mata javaw arbitrário!
  if (cleanTarget === 'minecraft' || cleanTarget.startsWith('minecraft ')) {
    exactProcessNames.add('minecraft.windows');
    exactProcessNames.add('minecraftlauncher');
    conditionalProcessRules.push(
      { processName: 'javaw', requiredTitleSubstring: 'minecraft' },
      { processName: 'java', requiredTitleSubstring: 'minecraft' }
    );
    strictTitlePhrases.add('minecraft');
    return {
      scope: parsed.scope,
      displayName: 'Minecraft',
      allowBrowsers: false,
      exactProcessNames: Array.from(exactProcessNames),
      compactProcessNames: ['minecraft'],
      conditionalProcessRules,
      strictTitlePhrases: Array.from(strictTitlePhrases),
      excludeTitleMatchForEditorsAndBrowsers: true,
      allowMultipleDistinctApps: false,
    };
  }

  // Tier 1: Alias exato validado (sem correspondência parcial perigosa!)
  const directAlias = SMART_CLOSE_PROCESS_ALIASES[cleanTarget];
  if (directAlias) {
    for (const proc of directAlias) {
      exactProcessNames.add(proc.toLowerCase());
    }
    return {
      scope: parsed.scope,
      displayName,
      allowBrowsers: false,
      exactProcessNames: Array.from(exactProcessNames),
      compactProcessNames: [],
      conditionalProcessRules: [],
      // Para aliases conhecidos (ex.: Steam, Discord, VS Code), NUNCA casar por título de janela
      // para evitar fechar documentos Word/Notepad com "Steam" ou "Discord" no título!
      // Exceção: jogos modernos (F1, Arc Raiders) podem também ter título inequívoco se o executável variar.
      strictTitlePhrases:
        cleanTarget === 'arc raiders' ? ['arc raiders'] : [],
      excludeTitleMatchForEditorsAndBrowsers: true,
      allowMultipleDistinctApps: false,
    };
  }

  // Tier 2: Catálogo de aplicações existente (apenas match de alta confiança >= 78)
  let catalogHit: { item: ScannedPcItem; score: number } | null = null;
  if (catalogOverride) {
    const normQuery = normalizeCloseText(cleanTarget);
    for (const item of catalogOverride) {
      if (item.category === 'folder') continue;
      const normName = normalizeCloseText(item.name);
      if (normName === normQuery) {
        catalogHit = { item, score: 100 };
        break;
      }
      if (
        normQuery.length >= 4 &&
        (normName.startsWith(normQuery + ' ') ||
          normName.includes(' ' + normQuery))
      ) {
        catalogHit = { item, score: 85 };
      }
    }
  } else {
    const found = findBestPcMatchWithScore(cleanTarget, {
      excludeFolders: true,
    });
    if (found && found.score >= 78) {
      catalogHit = found;
    }
  }

  if (catalogHit) {
    displayName = catalogHit.item.name;
    const normCatalogName = normalizeCloseText(catalogHit.item.name);

    // Verifica se o nome oficial do catálogo tem alias exato
    if (SMART_CLOSE_PROCESS_ALIASES[normCatalogName]) {
      for (const proc of SMART_CLOSE_PROCESS_ALIASES[normCatalogName]) {
        exactProcessNames.add(proc.toLowerCase());
      }
    }

    const rawPath = String(catalogHit.item.targetPath || '')
      .trim()
      .replace(/^["']|["']$/g, '');
    const isExePath = /\.exe$/i.test(rawPath);
    if (isExePath) {
      const exeBase = path.basename(rawPath, path.extname(rawPath)).toLowerCase();
      if (
        exeBase.length >= 3 &&
        !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(exeBase) &&
        !SMART_CLOSE_PROTECTED_PROCESSES.has(exeBase)
      ) {
        exactProcessNames.add(exeBase);
      }
    }

    // Jogos Steam/Epic (protocolo URI sem .exe direto): usa nome completo compactado + frase de título inequívoca
    const isStoreGameProtocol =
      /^(steam|com\.epicgames\.launcher):/i.test(rawPath);
    const compactCatalog = normCatalogName.replace(/[^a-z0-9]/g, '');
    if (
      compactCatalog.length >= 4 &&
      !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(compactCatalog)
    ) {
      compactProcessNames.add(compactCatalog);
    }
    if (
      (isStoreGameProtocol || exactProcessNames.size === 0) &&
      normCatalogName.length >= 4 &&
      !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(normCatalogName)
    ) {
      strictTitlePhrases.add(normCatalogName);
    }
  }

  // Tier 3 & 4: Nome completo normalizado (NUNCA partir em palavras genéricas soltas!)
  const compactQuery = cleanTarget.replace(/[^a-z0-9]/g, '');
  if (
    exactProcessNames.size === 0 &&
    compactQuery.length >= 4 &&
    !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(compactQuery) &&
    !SMART_CLOSE_PROTECTED_PROCESSES.has(compactQuery)
  ) {
    exactProcessNames.add(compactQuery);
    compactProcessNames.add(compactQuery);
  }

  if (
    exactProcessNames.size === 0 &&
    cleanTarget.length >= 4 &&
    !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(cleanTarget)
  ) {
    strictTitlePhrases.add(cleanTarget);
  } else if (
    catalogHit &&
    strictTitlePhrases.size === 0 &&
    exactProcessNames.size === 0 &&
    cleanTarget.length >= 4
  ) {
    strictTitlePhrases.add(cleanTarget);
  }

  return {
    scope: parsed.scope,
    displayName,
    allowBrowsers: false,
    exactProcessNames: Array.from(exactProcessNames),
    compactProcessNames: Array.from(compactProcessNames),
    conditionalProcessRules,
    strictTitlePhrases: Array.from(strictTitlePhrases),
    excludeTitleMatchForEditorsAndBrowsers: true,
    allowMultipleDistinctApps: false,
  };
}

/**
 * V3.2 — Função pura e testável que calcula o conjunto completo de PIDs protegidos do Jarvis
 * (backend Node.js, HUD Edge com perfil JarvisStarkOS_App, todos os filhos/descendentes e processos msedge incertos).
 */
export function computeProtectedJarvisPids(
  processes: ProcessInspectionRecord[],
  ownPids: number[]
): Set<number> {
  const protectedSet = new Set<number>();
  for (const pid of ownPids) {
    if (Number.isInteger(pid) && pid > 4) protectedSet.add(pid);
  }

  const byPid = new Map<number, ProcessInspectionRecord>();
  const childrenMap = new Map<number, number[]>();

  for (const p of processes) {
    byPid.set(p.pid, p);
    const list = childrenMap.get(p.parentPid) || [];
    list.push(p.pid);
    childrenMap.set(p.parentPid, list);

    const cmd = String(p.commandLine || '');
    const pName = String(p.processName || '')
      .toLowerCase()
      .replace(/\.exe$/i, '');
    const title = String(p.mainWindowTitle || '').toLowerCase();

    if (
      /JarvisStarkOS_App/i.test(cmd) ||
      /JARVIS_CORE_ENGINE/i.test(cmd) ||
      /Iniciar-Jarvis\.bat/i.test(cmd) ||
      /globalPttEngine/i.test(cmd) ||
      (/server\.ts/i.test(cmd) && (pName === 'node' || pName === 'tsx'))
    ) {
      protectedSet.add(p.pid);
    }

    if (/openjarvis|j\.a\.r\.v\.i\.s|stark industries os/i.test(title)) {
      protectedSet.add(p.pid);
      if (p.parentPid > 4) {
        const parent = byPid.get(p.parentPid);
        const parentName = String(parent?.processName || '')
          .toLowerCase()
          .replace(/\.exe$/i, '');
        if (parentName === 'msedge') {
          protectedSet.add(p.parentPid);
        }
      }
    }
  }

  // Segunda passagem para o caso de o processo pai aparecer depois do filho na lista
  for (const p of processes) {
    const title = String(p.mainWindowTitle || '').toLowerCase();
    if (/openjarvis|j\.a\.r\.v\.i\.s|stark industries os/i.test(title)) {
      if (p.parentPid > 4) {
        const parent = byPid.get(p.parentPid);
        const parentName = String(parent?.processName || '')
          .toLowerCase()
          .replace(/\.exe$/i, '');
        if (parentName === 'msedge') {
          protectedSet.add(p.parentPid);
        }
      }
    }
  }

  // Propagação BFS para toda a árvore de filhos/subprocessos (inclui renderers/GPU/áudio sem título!)
  const queue = Array.from(protectedSet);
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const kids = childrenMap.get(curr) || [];
    for (const kid of kids) {
      if (!protectedSet.has(kid)) {
        protectedSet.add(kid);
        queue.push(kid);
      }
    }
  }

  // Fail-closed: qualquer msedge sem CommandLine legível tem pertença incerta -> protegido!
  for (const p of processes) {
    const pName = String(p.processName || '')
      .toLowerCase()
      .replace(/\.exe$/i, '');
    if (pName === 'msedge' && !String(p.commandLine || '').trim()) {
      protectedSet.add(p.pid);
    }
  }

  return protectedSet;
}

/**
 * V3.1 — Revalida identidade exata (PID + ProcessName + CreationDate) antes de qualquer fecho forçado,
 * prevenindo reutilização de PID e encerramento do processo errado ou de processos do Jarvis.
 */
export function verifyForceCloseTargetIdentity(
  target: ForceCloseProcessTarget,
  liveRecord: ProcessInspectionRecord | undefined,
  protectedJarvisPids: Set<number>
): boolean {
  if (!liveRecord) return false;
  if (protectedJarvisPids.has(liveRecord.pid)) return false;
  const liveName = String(liveRecord.processName || '')
    .toLowerCase()
    .replace(/\.exe$/i, '');
  const expectedName = String(target.processName || '')
    .toLowerCase()
    .replace(/\.exe$/i, '');
  if (!liveName || liveName !== expectedName) return false;
  if (SMART_CLOSE_PROTECTED_PROCESSES.has(liveName)) return false;
  if (target.creationDate) {
    if (String(liveRecord.creationDate || '').trim() !== target.creationDate) {
      return false;
    }
  }
  if (liveName === 'msedge') {
    const cmd = String(liveRecord.commandLine || '').trim();
    if (!cmd || /JarvisStarkOS_App/i.test(cmd)) return false;
  }
  return true;
}

function getOwnProtectedPids(): number[] {
  const pids = [process.pid];
  if (typeof process.ppid === 'number' && process.ppid > 4) {
    pids.push(process.ppid);
  }
  return pids;
}

function buildJarvisProtectionPsHeader(): string {
  return `
$jarvisProtectedPids = New-Object 'System.Collections.Generic.HashSet[int]'
[void]$jarvisProtectedPids.Add([int]$PID)
foreach ($opid in @($cfg.ownPids)) {
  if ([int]$opid -gt 4) { [void]$jarvisProtectedPids.Add([int]$opid) }
}
try {
  $allCimProcs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
} catch {
  Write-Output "INSPECTION_FAILED"
  exit 0
}
$cimByPid = @{}
$childrenByParent = @{}
foreach ($cp in $allCimProcs) {
  $cid = [int]$cp.ProcessId
  $ppid = [int]$cp.ParentProcessId
  $cimByPid[$cid] = $cp
  if (-not $childrenByParent.ContainsKey($ppid)) {
    $childrenByParent[$ppid] = New-Object 'System.Collections.ArrayList'
  }
  [void]$childrenByParent[$ppid].Add($cid)
  $cmdLine = [string]$cp.CommandLine
  $cName = ([string]$cp.Name).ToLower()
  if ($cmdLine -and (
    $cmdLine -match 'JarvisStarkOS_App' -or
    $cmdLine -match 'JARVIS_CORE_ENGINE' -or
    $cmdLine -match 'Iniciar-Jarvis\\.bat' -or
    $cmdLine -match 'globalPttEngine' -or
    ($cmdLine -match 'server\\.ts' -and ($cName -eq 'node.exe' -or $cName -eq 'tsx.exe'))
  )) {
    [void]$jarvisProtectedPids.Add($cid)
  }
}
foreach ($gp in @(Get-Process -ErrorAction SilentlyContinue)) {
  $wt = ([string]$gp.MainWindowTitle).ToLower()
  if ($wt -match 'openjarvis|j\\.a\\.r\\.v\\.i\\.s|stark industries os') {
    [void]$jarvisProtectedPids.Add([int]$gp.Id)
    if ($cimByPid.ContainsKey([int]$gp.Id)) {
      $pParent = [int]$cimByPid[[int]$gp.Id].ParentProcessId
      if ($pParent -gt 4 -and $cimByPid.ContainsKey($pParent)) {
        $parentName = ([string]$cimByPid[$pParent].Name).ToLower()
        if ($parentName -eq 'msedge.exe') {
          [void]$jarvisProtectedPids.Add($pParent)
        }
      }
    }
  }
}
$queue = New-Object 'System.Collections.Queue'
foreach ($seedPid in @($jarvisProtectedPids)) { $queue.Enqueue([int]$seedPid) }
while ($queue.Count -gt 0) {
  $currPid = [int]$queue.Dequeue()
  if ($childrenByParent.ContainsKey($currPid)) {
    foreach ($childId in $childrenByParent[$currPid]) {
      if ($jarvisProtectedPids.Add([int]$childId)) {
        $queue.Enqueue([int]$childId)
      }
    }
  }
}
$protected = @(
  'explorer', 'node', 'tsx', 'cmd', 'powershell', 'pwsh', 'conhost',
  'windowsterminal', 'svchost', 'dwm', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'lsass', 'csrss', 'winlogon', 'services', 'system',
  'audiodg', 'ctfmon', 'runtimebroker'
)
`.trim();
}

/**
 * ETAPA B (V3.1) — Executa encerramento forçado APENAS após confirmação explícita do utilizador,
 * revalidando PID, ProcessName, CreationDate e proteção da árvore do Jarvis antes de cada Stop-Process -Force.
 */
export function executeConfirmedForceCloseOnWindows(
  targets: ForceCloseProcessTarget[],
  displayName: string,
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void
): void {
  if (process.platform !== 'win32') {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: `SMART_CLOSE.FORCE_CONFIRM("${displayName}")`,
      spokenReply: sanitizeFn(
        'O encerramento forçado nativo só está disponível no Windows local.'
      ),
    });
    return;
  }

  if (!Array.isArray(targets) || targets.length === 0) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: `SMART_CLOSE.FORCE_EMPTY("${displayName}")`,
      spokenReply: sanitizeFn(
        `Não existem processos pendentes de ${displayName} para forçar o encerramento.`
      ),
    });
    return;
  }

  const payloadB64 = Buffer.from(
    JSON.stringify({
      ownPids: getOwnProtectedPids(),
      targets: targets.map((t) => ({
        pid: Math.trunc(Number(t.pid)),
        processName: String(t.processName || '').toLowerCase(),
        creationDate: String(t.creationDate || ''),
      })),
    }),
    'utf8'
  ).toString('base64');

  const psForceScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$forced = @()
$skipped = 0
$alreadyGone = 0
foreach ($t in @($cfg.targets)) {
  $tPid = [int]$t.pid
  $tName = ([string]$t.processName).ToLower()
  $tCreated = [string]$t.creationDate
  if ($tPid -le 4 -or $jarvisProtectedPids.Contains($tPid)) { $skipped++; continue }
  if (-not $cimByPid.ContainsKey($tPid)) { $alreadyGone++; continue }
  $cimRec = $cimByPid[$tPid]
  $liveName = ([System.IO.Path]::GetFileNameWithoutExtension([string]$cimRec.Name)).ToLower()
  if ($liveName -ne $tName) { $skipped++; continue }
  if ($liveName -in $protected) { $skipped++; continue }
  if ($tCreated -ne '' -and ([string]$cimRec.CreationDate) -ne $tCreated) { $skipped++; continue }
  if ($liveName -eq 'msedge') {
    $edgeCmd = [string]$cimRec.CommandLine
    if ([string]::IsNullOrWhiteSpace($edgeCmd) -or $edgeCmd -match 'JarvisStarkOS_App') { $skipped++; continue }
  }
  try {
    Stop-Process -Id $tPid -Force -ErrorAction Stop
    $forced += $liveName
  } catch {
    $skipped++
  }
}
if ($forced.Count -gt 0) {
  Write-Output ("FORCED_OK:" + (($forced | Select-Object -Unique) -join ', '))
} elseif ($alreadyGone -gt 0 -and $skipped -eq 0) {
  Write-Output "ALREADY_CLOSED"
} else {
  Write-Output "IDENTITY_MISMATCH"
}
`.trim();

  runPowerShellEncoded(psForceScript, { timeout: 6000 }, (_err, stdout) => {
    const out = String(stdout || '').trim();
    if (out.includes('INSPECTION_FAILED')) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: `SMART_CLOSE.FORCE_ABORTED("${displayName}")`,
        spokenReply: sanitizeFn(
          'Por segurança, cancelei o encerramento forçado porque o Windows não permitiu verificar os processos do J.A.R.V.I.S.'
        ),
      });
      return;
    }
    if (out.includes('FORCED_OK:')) {
      const closedList = out.split('FORCED_OK:')[1]?.trim() || displayName;
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        closedCount: targets.length,
        closedName: closedList,
        command: `SMART_CLOSE.FORCE_CONFIRMED("${displayName}")`,
        spokenReply: sanitizeFn(
          `Confirmado, chefe. Encerrei ${displayName} à força conforme autorizado.`
        ),
      });
      return;
    }
    if (out.includes('ALREADY_CLOSED')) {
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        closedCount: 0,
        closedName: displayName,
        command: `SMART_CLOSE.ALREADY_CLOSED("${displayName}")`,
        spokenReply: sanitizeFn(`${displayName} já tinha sido encerrado, chefe.`),
      });
      return;
    }
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: `SMART_CLOSE.FORCE_SKIPPED("${displayName}")`,
      spokenReply: sanitizeFn(
        `Por segurança, não forcei o encerramento porque os processos de ${displayName} já mudaram ou pertencem a processos protegidos.`
      ),
    });
  });
}

export function executeSmartCloseOnWindows(
  rawQuery: string,
  onDone: (result: SmartCloseResult) => void,
  sanitizeFn: (text: string) => string = (t) => t
) {
  if (isRejectedDirectCloseQuery(rawQuery)) {
    onDone({
      ok: false,
      nativeExecuted: false,
      closedCount: 0,
      query: String(rawQuery || '').trim(),
      command: 'SMART_CLOSE.BLOCKED_INTENT()',
      spokenReply: sanitizeFn(
        'Não encerrei nada, chefe. O pedido parece ser uma pergunta ou uma negação.'
      ),
    });
    return;
  }

  const parsed = parseSmartCloseIntent(rawQuery);

  if (process.platform !== 'win32') {
    onDone({
      ok: false,
      nativeExecuted: false,
      query: parsed.cleanTarget,
      spokenReply:
        'Para fechar programas diretamente no Windows, ative a Ponte Local no seu PC.',
    });
    return;
  }

  // 1. Fecho seletivo de pastas no Explorador de Ficheiros
  if (parsed.scope === 'folder') {
    const filterJsonB64 = Buffer.from(
      JSON.stringify(parsed.folderFilterTokens),
      'utf8'
    ).toString('base64');

    const psCloseFolders = `
$filters = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${filterJsonB64}')) | ConvertFrom-Json
$shell = New-Object -ComObject Shell.Application
$wins = @($shell.Windows())
if ($filters.Count -eq 0 -and $wins.Count -gt 1) {
  Write-Output ("AMBIGUOUS_FOLDERS:" + $wins.Count)
  exit 0
}
$count = 0
foreach ($w in $wins) {
  try {
    $locName = [string]$w.LocationName
    $locUrl = [string]$w.LocationURL
    if ($filters.Count -gt 0) {
      $matched = $false
      foreach ($f in $filters) {
        if ($locName.ToLower().Contains($f.ToLower()) -or $locUrl.ToLower().Contains($f.ToLower())) {
          $matched = $true
          break
        }
      }
      if (-not $matched) { continue }
    }
    $w.Quit()
    $count++
  } catch {}
}
Write-Output ("CLOSED_FOLDERS:" + $count)
`.trim();

    runPowerShellEncoded(psCloseFolders, { timeout: 4500 }, (_err, stdout) => {
      const out = String(stdout || '').trim();
      if (out.includes('AMBIGUOUS_FOLDERS:')) {
        const total = Number(out.split('AMBIGUOUS_FOLDERS:')[1]?.trim() || '0');
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: 'SMART_CLOSE.AMBIGUOUS_FOLDERS()',
          spokenReply: sanitizeFn(
            `Existem ${total} janelas de pastas abertas no Explorador, chefe. Diga qual pasta quer fechar, como Transferências ou Documentos.`
          ),
        });
        return;
      }
      const closedCount = out.includes('CLOSED_FOLDERS:')
        ? Number(out.split('CLOSED_FOLDERS:')[1]?.trim() || '0') || 0
        : 0;
      onDone({
        ok: closedCount > 0,
        nativeExecuted: closedCount > 0,
        closedCount,
        closedName: 'Janela do Explorador de Ficheiros',
        query: parsed.cleanTarget || 'pasta',
        command: `SMART_CLOSE.FOLDER("${parsed.cleanTarget || 'pasta'}")`,
        spokenReply: sanitizeFn(
          closedCount > 0
            ? 'Feito, chefe! Já fechei a pasta no seu Windows Explorer.'
            : 'Não encontrei essa pasta aberta no Explorador de Ficheiros, chefe.'
        ),
      });
    });
    return;
  }

  // 2. Fecho seguro de ABA atual ("fecha esta aba") ou ABA nomeada ("fecha a aba do YouTube / WhatsApp / Edge")
  // NUNCA fecha o browser inteiro e NUNCA envia Ctrl+W sem AppActivate() == $true e proteção total do HUD!
  if (parsed.scope === 'current_tab' || parsed.scope === 'named_tab') {
    const browserFilter = parsed.browserTarget
      ? SMART_CLOSE_BROWSER_SPOKEN_MAP[parsed.browserTarget] || []
      : Array.from(SMART_CLOSE_BROWSER_NAMES);
    const tabPayloadB64 = Buffer.from(
      JSON.stringify({
        ownPids: getOwnProtectedPids(),
        scope: parsed.scope,
        tabKeyword: (parsed.tabKeyword || '').toLowerCase(),
        browserFilter,
      }),
      'utf8'
    ).toString('base64');

    const psCloseTab = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${tabPayloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$allowedBrowsers = @($cfg.browserFilter)
$wsh = New-Object -ComObject WScript.Shell
$targetProc = $null

if ($cfg.scope -eq 'current_tab') {
  $fgCode = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisFgWin {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
  Add-Type -TypeDefinition $fgCode -ErrorAction SilentlyContinue
  $hWnd = [JarvisFgWin]::GetForegroundWindow()
  [uint32]$fgPid = 0
  if ($hWnd -ne [IntPtr]::Zero) {
    $null = [JarvisFgWin]::GetWindowThreadProcessId($hWnd, [ref]$fgPid)
  }
  if ($fgPid -le 4 -or $jarvisProtectedPids.Contains([int]$fgPid)) {
    Write-Output "NO_SAFE_BROWSER_FOREGROUND"
    exit 0
  }
  $cand = Get-Process -Id ([int]$fgPid) -ErrorAction SilentlyContinue
  if (-not $cand) { Write-Output "NOT_FOUND"; exit 0 }
  $pLower = ($cand.ProcessName).ToLower()
  if ($pLower -notin $allowedBrowsers) {
    Write-Output "NO_SAFE_BROWSER_FOREGROUND"
    exit 0
  }
  if ($pLower -eq 'msedge') {
    if (-not $cimByPid.ContainsKey([int]$cand.Id)) { Write-Output "NO_SAFE_BROWSER_FOREGROUND"; exit 0 }
    $edgeCmd = [string]$cimByPid[[int]$cand.Id].CommandLine
    if ([string]::IsNullOrWhiteSpace($edgeCmd) -or $edgeCmd -match 'JarvisStarkOS_App') {
      Write-Output "NO_SAFE_BROWSER_FOREGROUND"
      exit 0
    }
  }
  $targetProc = $cand
} else {
  $kw = ([string]$cfg.tabKeyword).ToLower()
  $candidates = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $pLower = ($_.ProcessName).ToLower()
    $wTitle = ([string]$_.MainWindowTitle).ToLower()
    if ($jarvisProtectedPids.Contains([int]$_.Id)) { return $false }
    if ($pLower -notin $allowedBrowsers) { return $false }
    if ($_.MainWindowHandle -eq 0 -or $wTitle -eq '') { return $false }
    if ($wTitle -match 'openjarvis|j\\.a\\.r\\.v\\.i\\.s|stark industries os') { return $false }
    if ($pLower -eq 'msedge') {
      if (-not $cimByPid.ContainsKey([int]$_.Id)) { return $false }
      $edgeCmd = [string]$cimByPid[[int]$_.Id].CommandLine
      if ([string]::IsNullOrWhiteSpace($edgeCmd) -or $edgeCmd -match 'JarvisStarkOS_App') { return $false }
    }
    if ($kw -ne '') {
      return $wTitle.Contains($kw)
    }
    return $true
  })
  if ($candidates.Count -gt 0) {
    $targetProc = $candidates[0]
  }
}

if (-not $targetProc) {
  Write-Output "NOT_FOUND"
  exit 0
}

$activated = $false
try {
  $activated = [bool]$wsh.AppActivate([int]$targetProc.Id)
} catch {
  $activated = $false
}
if (-not $activated) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
Start-Sleep -Milliseconds 160
$wsh.SendKeys('^w')
Write-Output ("CLOSED_OK:Aba " + $targetProc.MainWindowTitle)
`.trim();

    runPowerShellEncoded(psCloseTab, { timeout: 5000 }, (_err, stdout) => {
      const out = String(stdout || '').trim();
      if (out.includes('INSPECTION_FAILED')) {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: 'SMART_CLOSE.TAB_INSPECTION_FAILED()',
          spokenReply: sanitizeFn(
            'Por segurança, não fechei a aba porque não consegui verificar os processos protegidos do J.A.R.V.I.S.'
          ),
        });
        return;
      }
      if (out.includes('FOCUS_FAILED')) {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: 'SMART_CLOSE.TAB_FOCUS_FAILED()',
          spokenReply: sanitizeFn(
            'Não consegui confirmar o foco na janela do navegador, chefe. Cancelei o fecho da aba para evitar fechar a janela errada.'
          ),
        });
        return;
      }
      if (out.includes('NO_SAFE_BROWSER_FOREGROUND')) {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: 'SMART_CLOSE.TAB_NO_BROWSER_FOREGROUND()',
          spokenReply: sanitizeFn(
            'A janela ativa em primeiro plano não é um navegador externo, chefe. Clique na aba do navegador que pretende fechar ou indique o nome da aba.'
          ),
        });
        return;
      }
      if (out.includes('CLOSED_OK:')) {
        const closedTitle = out.split('CLOSED_OK:')[1]?.trim() || parsed.cleanTarget;
        onDone({
          ok: true,
          nativeExecuted: true,
          closedCount: 1,
          closedName: closedTitle,
          query: parsed.cleanTarget,
          command: `SMART_CLOSE.TAB("${parsed.cleanTarget}")`,
          spokenReply: sanitizeFn(
            parsed.scope === 'current_tab'
              ? 'Pronto, chefe! Fechei a aba atual mantendo o restante navegador intacto.'
              : `Pronto, chefe! Fechei a aba de ${parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget} mantendo o resto do navegador intacto.`
          ),
        });
      } else {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: `SMART_CLOSE.TAB_NOT_FOUND("${parsed.cleanTarget}")`,
          spokenReply: sanitizeFn(
            parsed.scope === 'current_tab'
              ? 'Não encontrei nenhuma aba de navegador ativa para fechar, chefe.'
              : `Não encontrei nenhuma aba ativa de ${parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget}, chefe.`
          ),
        });
      }
    });
    return;
  }

  // 3. Resolução segura de alvo para aplicações, jogos, janelas de browser e browsers completos (V3.3)
  const plan = resolveSmartCloseTarget(parsed);
  if (
    plan.ambiguousReason ||
    (plan.exactProcessNames.length === 0 &&
      plan.compactProcessNames.length === 0 &&
      plan.conditionalProcessRules.length === 0 &&
      plan.strictTitlePhrases.length === 0)
  ) {
    onDone({
      ok: false,
      nativeExecuted: false,
      closedCount: 0,
      query: parsed.cleanTarget,
      command: `SMART_CLOSE.AMBIGUOUS_QUERY("${parsed.cleanTarget}")`,
      spokenReply: sanitizeFn(
        plan.ambiguousReason ||
          'Por segurança, diga o nome completo do programa ou jogo que quer fechar, chefe.'
      ),
    });
    return;
  }

  const payloadB64 = Buffer.from(
    JSON.stringify({
      ownPids: getOwnProtectedPids(),
      scope: plan.scope,
      allowBrowsers: plan.allowBrowsers,
      exact: plan.exactProcessNames,
      compact: plan.compactProcessNames,
      conditional: plan.conditionalProcessRules,
      strictTitlePhrases: plan.strictTitlePhrases,
      excludeTitleForEditors: plan.excludeTitleMatchForEditorsAndBrowsers,
      allowMultipleDistinctApps: plan.allowMultipleDistinctApps,
    }),
    'utf8'
  ).toString('base64');

  // ETAPA A (V3.1 + V3.2 + V3.3):
  // - Protege 100% da árvore Jarvis (backend Node + perfil Edge JarvisStarkOS_App + descendentes + msedge incertos)
  // - Envia CloseMainWindow() em paralelo e aguarda até 3500ms
  // - NUNCA executa Stop-Process -Force automaticamente! Se continuar aberto, devolve PIDs + CreationDate para Etapa B.
  const psGracefulCloseScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$browsers = @('msedge', 'chrome', 'brave', 'opera', 'firefox')
$editorsAndBrowsers = @(
  'msedge', 'chrome', 'brave', 'opera', 'firefox',
  'winword', 'excel', 'powerpnt', 'notepad', 'notepad++',
  'code', 'devenv', 'notion', 'obsidian', 'onenote', 'acrobat', 'acrord32'
)
$exact = @($cfg.exact)
$compact = @($cfg.compact)
$conditional = @($cfg.conditional)
$titlePhrases = @($cfg.strictTitlePhrases)
$allowBrowsers = [bool]$cfg.allowBrowsers
$excludeTitleForEditors = [bool]$cfg.excludeTitleForEditors
$allowMultipleDistinctApps = [bool]$cfg.allowMultipleDistinctApps
$isWindowOnly = ([string]$cfg.scope -eq 'browser_window')

$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $pLower = ($_.ProcessName).ToLower()
  if ($jarvisProtectedPids.Contains([int]$_.Id)) { return $false }
  if ($pLower -in $protected) { return $false }
  if (-not $allowBrowsers -and ($pLower -in $browsers)) { return $false }
  $wTitle = ([string]$_.MainWindowTitle).ToLower()
  if ($wTitle -match 'openjarvis|j\\.a\\.r\\.v\\.i\\.s|stark industries os') { return $false }
  if ($pLower -eq 'msedge') {
    if (-not $cimByPid.ContainsKey([int]$_.Id)) { return $false }
    $edgeCmd = [string]$cimByPid[[int]$_.Id].CommandLine
    if ([string]::IsNullOrWhiteSpace($edgeCmd) -or $edgeCmd -match 'JarvisStarkOS_App') { return $false }
  }
  if ($isWindowOnly -and $_.MainWindowHandle -eq 0) { return $false }
  return $true
})

$exactMatches = @()
$fallbackMatches = @()

foreach ($p in $procs) {
  $pName = ($p.ProcessName).ToLower()
  $pCompact = ($pName -replace '[^a-z0-9]', '')
  $wTitle = ([string]$p.MainWindowTitle).ToLower()
  $isMatchedExact = $false

  foreach ($ex in $exact) {
    if ($pName -eq $ex) { $isMatchedExact = $true; break }
  }
  if (-not $isMatchedExact) {
    foreach ($cp in $compact) {
      if ($pCompact -eq $cp) { $isMatchedExact = $true; break }
    }
  }
  if (-not $isMatchedExact) {
    foreach ($rule in $conditional) {
      $rProc = ([string]$rule.processName).ToLower()
      $rTitle = ([string]$rule.requiredTitleSubstring).ToLower()
      if ($pName -eq $rProc -and $wTitle -ne '' -and $wTitle.Contains($rTitle)) {
        $isMatchedExact = $true
        break
      }
    }
  }

  if ($isMatchedExact) {
    $exactMatches += $p
    continue
  }

  if ($titlePhrases.Count -gt 0 -and $p.MainWindowHandle -ne 0 -and $wTitle -ne '') {
    if ($excludeTitleForEditors -and ($pName -in $editorsAndBrowsers)) { continue }
    foreach ($tp in $titlePhrases) {
      $escaped = [regex]::Escape([string]$tp)
      if ($wTitle -match ("(?<![a-z0-9])" + $escaped + "(?![a-z0-9])")) {
        $fallbackMatches += $p
        break
      }
    }
  }
}

$matchedProcs = if ($exactMatches.Count -gt 0) { $exactMatches } else { $fallbackMatches }

if ($matchedProcs.Count -eq 0) {
  Write-Output "NOT_FOUND"
  exit 0
}

# V3.3: Se múltiplos candidatos distintos corresponderem (fora "fechar navegador"), não encerrar automaticamente!
$uniqueApps = @($matchedProcs | ForEach-Object { ($_.ProcessName).ToLower() } | Select-Object -Unique)
if (-not $allowMultipleDistinctApps -and $uniqueApps.Count -gt 1) {
  Write-Output ("AMBIGUOUS:" + ($uniqueApps -join ', '))
  exit 0
}

# V3.4: Em "fecha a janela do Edge", atua apenas na primeira janela principal do navegador externo
if ($isWindowOnly -and $matchedProcs.Count -gt 1) {
  $matchedProcs = @($matchedProcs | Select-Object -First 1)
}

# ETAPA A: Envia CloseMainWindow() em paralelo a todas as janelas correspondentes
$windowTargets = @($matchedProcs | Where-Object { $_.MainWindowHandle -ne 0 })
$hadMainWindow = ($windowTargets.Count -gt 0)

foreach ($wp in $windowTargets) {
  try { $null = $wp.CloseMainWindow() } catch {}
}

if ($hadMainWindow) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds(3500)
  while ([DateTime]::UtcNow -lt $deadline) {
    $anyAlive = $false
    foreach ($tp in $matchedProcs) {
      try {
        if (-not $tp.HasExited) { $anyAlive = $true; break }
      } catch {}
    }
    if (-not $anyAlive) { break }
    Start-Sleep -Milliseconds 200
  }
}

# Verifica quais processos continuam vivos — ZERO Stop-Process -Force automático!
$stillAlive = @()
foreach ($tp in $matchedProcs) {
  try {
    if (-not $tp.HasExited) {
      $liveProc = Get-Process -Id $tp.Id -ErrorAction SilentlyContinue
      if ($liveProc) {
        $cimRec = $cimByPid[[int]$tp.Id]
        $cDate = if ($cimRec -and $cimRec.CreationDate) { [string]$cimRec.CreationDate } else { '' }
        $stillAlive += [PSCustomObject]@{
          pid = [int]$tp.Id
          processName = [string]$tp.ProcessName
          creationDate = $cDate
          windowTitle = [string]$liveProc.MainWindowTitle
        }
      }
    }
  } catch {}
}

if ($stillAlive.Count -eq 0) {
  Write-Output ("CLOSED_OK:" + ($uniqueApps -join ', '))
} else {
  $resultObj = [PSCustomObject]@{
    hadMainWindow = $hadMainWindow
    targets = $stillAlive
  }
  $jsonStr = $resultObj | ConvertTo-Json -Depth 4 -Compress
  $b64Out = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jsonStr))
  Write-Output ("NEEDS_FORCE_B64:" + $b64Out)
}
`.trim();

  runPowerShellEncoded(
    psGracefulCloseScript,
    { timeout: 10000 },
    (_error, stdout) => {
      const out = String(stdout || '').trim();
      if (out.includes('INSPECTION_FAILED')) {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: `SMART_CLOSE.INSPECTION_FAILED("${plan.displayName}")`,
          spokenReply: sanitizeFn(
            'Por segurança, cancelei o encerramento porque não consegui verificar os processos protegidos do J.A.R.V.I.S.'
          ),
        });
        return;
      }

      if (out.includes('AMBIGUOUS:')) {
        const candidates = out
          .split('AMBIGUOUS:')[1]
          ?.split(',')
          .map((s) => s.trim())
          .filter(Boolean) || [];
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          ambiguousCandidates: candidates,
          command: `SMART_CLOSE.AMBIGUOUS("${parsed.cleanTarget}")`,
          spokenReply: sanitizeFn(
            `Encontrei vários programas diferentes parecidos com "${parsed.cleanTarget}" (${candidates.join(', ')}). Por segurança, não fechei nenhum — diga o nome exato do programa que pretende fechar, chefe.`
          ),
        });
        return;
      }

      if (out.includes('CLOSED_OK:')) {
        const closedList = out.split('CLOSED_OK:')[1]?.trim() || plan.displayName;
        onDone({
          ok: true,
          nativeExecuted: true,
          closedCount: 1,
          closedName: closedList,
          query: parsed.cleanTarget,
          command: `SMART_CLOSE.GRACEFUL_OK("${plan.displayName}")`,
          spokenReply: sanitizeFn(
            `Pronto, chefe! Fechei ${plan.displayName} normalmente no seu PC.`
          ),
        });
        return;
      }

      if (out.includes('NEEDS_FORCE_B64:')) {
        try {
          const b64Part = out.split('NEEDS_FORCE_B64:')[1]?.trim() || '';
          const parsedNeeds = JSON.parse(
            Buffer.from(b64Part, 'base64').toString('utf8')
          ) as {
            hadMainWindow?: boolean;
            targets?: ForceCloseProcessTarget[] | ForceCloseProcessTarget;
          };
          const rawTargets = Array.isArray(parsedNeeds.targets)
            ? parsedNeeds.targets
            : parsedNeeds.targets
            ? [parsedNeeds.targets]
            : [];
          const validTargets = rawTargets.filter(
            (t) => Number.isInteger(Number(t.pid)) && Number(t.pid) > 4 && t.processName
          );

          if (validTargets.length > 0) {
            const conf = createForceCloseConfirmation(
              plan.displayName,
              validTargets
            );
            const reasonMsg = parsedNeeds.hadMainWindow
              ? `${plan.displayName} não encerrou normalmente após o pedido de fecho — pode estar a pedir para guardar alterações ou sem resposta.`
              : `${plan.displayName} está em execução em segundo plano sem janela principal e não pode ser encerrado normalmente.`;

            onDone({
              ok: false,
              nativeExecuted: Boolean(parsedNeeds.hadMainWindow),
              closedCount: 0,
              query: parsed.cleanTarget,
              requiresConfirmation: true,
              confirmationKind: 'force_close_process',
              confirmToken: conf.token,
              pendingAction: {
                operation: 'forcar_fechar_programa',
                param: plan.displayName,
                label: conf.label,
                expiresAt: conf.expiresAt,
                targetPids: validTargets.map((t) => Number(t.pid)),
              },
              command: `SMART_CLOSE.AWAIT_FORCE_CONFIRM("${plan.displayName}")`,
              spokenReply: sanitizeFn(
                `${reasonMsg} Atenção: forçar o encerramento pode causar perda de trabalho não guardado. Deseja confirmar o fecho forçado? Diga "sim, confirmar" ou clique em Confirmar no ecrã.`
              ),
            });
            return;
          }
        } catch {
          // fallback seguro abaixo sem forçar
        }

        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          command: `SMART_CLOSE.STILL_OPEN("${plan.displayName}")`,
          spokenReply: sanitizeFn(
            `${plan.displayName} não encerrou normalmente e não foi forçado por segurança, chefe.`
          ),
        });
        return;
      }

      onDone({
        ok: false,
        nativeExecuted: false,
        closedCount: 0,
        query: parsed.cleanTarget,
        command: `SMART_CLOSE.NOT_FOUND("${plan.displayName}")`,
        spokenReply: sanitizeFn(
          `Chefe, procurei por "${plan.displayName}" nos programas abertos do Windows, mas ele já está fechado ou não está em execução.`
        ),
      });
    }
  );
}

function buildVkTapScript(vkHex: number, repeat = 1): string {
  const safeRepeat = Math.max(1, Math.min(60, Math.round(repeat)));
  const safeVk = Math.max(1, Math.min(254, Math.round(vkHex)));
  return `
$code = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisKeyTap {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
for ($i = 0; $i -lt ${safeRepeat}; $i++) {
  [JarvisKeyTap]::keybd_event(${safeVk}, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 15
  [JarvisKeyTap]::keybd_event(${safeVk}, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 20
}
`.trim();
}

function buildVkComboScript(modVkHex: number, keyVkHex: number): string {
  const safeMod = Math.max(1, Math.min(254, Math.round(modVkHex)));
  const safeKey = Math.max(1, Math.min(254, Math.round(keyVkHex)));
  return `
$code = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisKeyCombo {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
[JarvisKeyCombo]::keybd_event(${safeMod}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 25
[JarvisKeyCombo]::keybd_event(${safeKey}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 35
[JarvisKeyCombo]::keybd_event(${safeKey}, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 25
[JarvisKeyCombo]::keybd_event(${safeMod}, 0, 2, [UIntPtr]::Zero)
`.trim();
}

function describeDestructiveOperation(op: string, param: string): string {
  if (op === 'desligar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const secs = delayMatch ? Math.max(5, Math.min(3600, Number(delayMatch[1]))) : 10;
    return `desligar o computador em ${secs} segundos`;
  }
  if (op === 'reiniciar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const secs = delayMatch ? Math.max(5, Math.min(3600, Number(delayMatch[1]))) : 10;
    return `reiniciar o computador em ${secs} segundos`;
  }
  if (op === 'hibernar_pc') return 'hibernar o computador';
  if (op === 'suspender_pc') return 'colocar o computador em suspensão';
  if (op === 'organizar_downloads')
    return 'mover e organizar os ficheiros da pasta Transferências em subpastas';
  return op.replace(/_/g, ' ');
}

export function executeWindowsSystemOperation(
  operationRaw: string,
  paramRaw: string,
  fileContentRaw: string,
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void,
  confirmedByUser = false
) {
  const op = String(operationRaw || '')
    .trim()
    .toLowerCase();
  const param = String(paramRaw || '').trim();
  const fileContent = String(fileContentRaw || '').trim();
  const isWin = process.platform === 'win32';

  // PORTÃO DE SEGURANÇA INDEPENDENTE DO MODELO:
  // Operações destrutivas ou de energia exigem confirmação explícita em 2 passos!
  if (DESTRUCTIVE_WINDOWS_OPERATIONS.has(op) && !confirmedByUser) {
    pruneExpiredConfirmations();
    const token = crypto.randomBytes(16).toString('hex');
    const label = describeDestructiveOperation(op, param);
    const expiresAt = Date.now() + 45_000;
    pendingDestructiveConfirmations.set(token, {
      token,
      kind: 'system_operation',
      operation: op,
      param,
      fileContent,
      label,
      expiresAt,
    });
    if (pendingDestructiveConfirmations.size > 10) {
      const oldestKey = pendingDestructiveConfirmations.keys().next().value;
      if (oldestKey) pendingDestructiveConfirmations.delete(oldestKey);
    }
    sendResponse(200, {
      ok: true,
      nativeExecuted: false,
      requiresConfirmation: true,
      confirmToken: token,
      pendingAction: {
        operation: op,
        param,
        label,
        expiresAt,
      },
      command: `POLICY.AWAIT_CONFIRMATION("${op}")`,
      spokenReply: sanitizeFn(
        `Confirma que quer mesmo ${label}, chefe? Diga "sim, confirmar" ou clique em Confirmar no ecrã.`
      ),
    });
    return;
  }

  const finishWithSpec = (
    spec: WindowsExecSpec,
    spokenOk: string,
    extraPayload: Record<string, unknown> = {}
  ) => {
    if (!isWin) {
      sendResponse(200, {
        ok: true,
        nativeExecuted: false,
        platform: process.platform,
        command: spec.displayCommand,
        spokenReply: sanitizeFn(spokenOk),
        ...extraPayload,
      });
      return;
    }

    runWindowsExecSpec(spec, (error) => {
      if (error) {
        console.warn(`[STARK OS] Falha ao executar ${op}:`, error.message);
        sendResponse(200, {
          ok: false,
          nativeExecuted: false,
          command: spec.displayCommand,
          spokenReply: sanitizeFn(
            `Chefe, o Windows não conseguiu concluir ${op.replace(/_/g, ' ')} neste momento.`
          ),
          ...extraPayload,
        });
        return;
      }
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        command: spec.displayCommand,
        spokenReply: sanitizeFn(spokenOk),
        ...extraPayload,
      });
    });
  };

  // 1. Fechar programa redireciona para Smart Close
  if (op === 'fechar_programa') {
    executeSmartCloseOnWindows(
      param || 'programa',
      (result) => {
        sendResponse(200, result as unknown as Record<string, unknown>);
      },
      sanitizeFn
    );
    return;
  }

  // 2. Relatório de sistema em tempo real (sem expor hostname completo)
  if (op === 'relatorio_sistema') {
    const totalMemGb = (os.totalmem() / 1024 ** 3).toFixed(1);
    const freeMemGb = (os.freemem() / 1024 ** 3).toFixed(1);
    const usedMemPct = Math.round(
      ((os.totalmem() - os.freemem()) / os.totalmem()) * 100
    );
    const cpuPct = getCpuDeltaPct();
    const uptimeMin = Math.floor(os.uptime() / 60);
    const uptimeH = Math.floor(uptimeMin / 60);
    const uptimeRemM = uptimeMin % 60;
    const cpuModel = os.cpus()[0]?.model || 'Processador Windows';
    const panelMarkdown = [
      `### TELEMETRIA DO SISTEMA`,
      `- **Ambiente:** ${os.platform()} (${os.arch()})`,
      `- **CPU:** ${cpuModel} — **${cpuPct}% em uso**`,
      `- **Memória RAM:** **${usedMemPct}%** (${freeMemGb} GB livres de ${totalMemGb} GB)`,
      `- **Tempo Ligado:** ${uptimeH}h ${uptimeRemM}min`,
    ].join('\n');

    sendResponse(200, {
      ok: true,
      nativeExecuted: isWin,
      command: 'OS.TELEMETRY_REPORT()',
      panelMarkdown,
      spokenReply: sanitizeFn(
        `Chefe, o processador está a ${cpuPct} por cento e a memória RAM está a ${usedMemPct} por cento, com ${freeMemGb} gigas livres.`
      ),
    });
    return;
  }

  // 3. Engenheiro de Pista F1 25
  if (op === 'f1_engenheiro_pista') {
    const wantsOff =
      /\b(desativar|desligar|parar|off|falso|false|nao|não|silenciar)\b/i.test(
        param
      );
    const wantsOn = /\b(ativar|ligar|on|verdadeiro|true|sim)\b/i.test(param);
    const nextState = wantsOff
      ? false
      : wantsOn
      ? true
      : !f1TelemetryState.raceEngineerMode;
    f1TelemetryState.raceEngineerMode = nextState;
    sendResponse(200, {
      ok: true,
      nativeExecuted: true,
      command: `F1.RACE_ENGINEER(${nextState ? 'ON' : 'OFF'})`,
      spokenReply: sanitizeFn(
        nextState
          ? 'Modo Engenheiro de Pista F1 25 ativado, chefe. Rádio de corrida pronto.'
          : 'Modo Engenheiro de Pista F1 25 desativado, chefe.'
      ),
    });
    return;
  }

  // 4. Operações de Energia e Sessão do Windows (sem shell, via execFile direto)
  if (op === 'desligar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const delaySec = delayMatch
      ? Math.max(5, Math.min(3600, Number(delayMatch[1])))
      : 10;
    finishWithSpec(
      {
        file: 'shutdown.exe',
        args: ['/s', '/t', String(delaySec)],
        displayCommand: `shutdown.exe /s /t ${delaySec}`,
      },
      `A encerrar o computador em ${delaySec} segundos, chefe. Se mudar de ideias, diga cancelar desligamento.`
    );
    return;
  }

  if (op === 'reiniciar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const delaySec = delayMatch
      ? Math.max(5, Math.min(3600, Number(delayMatch[1])))
      : 10;
    finishWithSpec(
      {
        file: 'shutdown.exe',
        args: ['/r', '/t', String(delaySec)],
        displayCommand: `shutdown.exe /r /t ${delaySec}`,
      },
      `A reiniciar o computador em ${delaySec} segundos, chefe.`
    );
    return;
  }

  if (op === 'cancelar_desligamento') {
    finishWithSpec(
      {
        file: 'shutdown.exe',
        args: ['/a'],
        displayCommand: 'shutdown.exe /a',
      },
      'Desligamento cancelado, chefe. O computador vai continuar ligado.'
    );
    return;
  }

  if (op === 'suspender_pc') {
    finishWithSpec(
      buildPowerShellExecSpec(
        `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)`,
        'POWER.SUSPEND()'
      ),
      'A colocar o computador em suspensão, chefe.'
    );
    return;
  }

  if (op === 'hibernar_pc') {
    finishWithSpec(
      {
        file: 'shutdown.exe',
        args: ['/h'],
        displayCommand: 'shutdown.exe /h',
      },
      'A hibernar o computador, chefe.'
    );
    return;
  }

  if (op === 'bloquear_pc') {
    finishWithSpec(
      {
        file: 'rundll32.exe',
        args: ['user32.dll,LockWorkStation'],
        displayCommand: 'LOCK_WORKSTATION()',
      },
      'Ecrã bloqueado, chefe.'
    );
    return;
  }

  // 5. Controlos Multimédia e Volume
  if (op === 'play_pause') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xb3, 1), 'MEDIA.PLAY_PAUSE'),
      'Pronto, chefe.'
    );
    return;
  }
  if (op === 'proximo') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xb0, 1), 'MEDIA.NEXT'),
      'Avançado para a próxima faixa, chefe.'
    );
    return;
  }
  if (op === 'anterior') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xb1, 1), 'MEDIA.PREVIOUS'),
      'Voltei para a faixa anterior, chefe.'
    );
    return;
  }
  if (op === 'aumentar_volume') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xaf, 5), 'VOLUME.UP'),
      'Volume aumentado, chefe.'
    );
    return;
  }
  if (op === 'diminuir_volume') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xae, 5), 'VOLUME.DOWN'),
      'Volume reduzido, chefe.'
    );
    return;
  }
  if (op === 'mudo' || op === 'mutar_volume') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkTapScript(0xad, 1), 'VOLUME.MUTE'),
      'Som alternado para silêncio, chefe.'
    );
    return;
  }
  if (op === 'ajustar_volume_nivel') {
    const pctMatch = param.match(/\b(\d{1,3})\b/);
    const targetPct = pctMatch
      ? Math.max(0, Math.min(100, Number(pctMatch[1])))
      : 50;
    const upSteps = Math.round(targetPct / 2);
    const script = `
$code = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisVolSet {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 50; $i++) {
  [JarvisVolSet]::keybd_event(0xAE, 0, 0, [UIntPtr]::Zero)
  [JarvisVolSet]::keybd_event(0xAE, 0, 2, [UIntPtr]::Zero)
}
Start-Sleep -Milliseconds 40
for ($i = 0; $i -lt ${upSteps}; $i++) {
  [JarvisVolSet]::keybd_event(0xAF, 0, 0, [UIntPtr]::Zero)
  [JarvisVolSet]::keybd_event(0xAF, 0, 2, [UIntPtr]::Zero)
}
`.trim();
    finishWithSpec(
      buildPowerShellExecSpec(script, `VOLUME.SET(${targetPct}%)`),
      `Volume ajustado para ${targetPct} por cento, chefe.`
    );
    return;
  }

  // 6. Controlo de Janelas do Windows
  if (op === 'minimizar_tudo') {
    finishWithSpec(
      buildPowerShellExecSpec(
        buildVkComboScript(0x5b, 0x44),
        'WINDOW.MINIMIZE_ALL'
      ),
      'Todas as janelas minimizadas, chefe.'
    );
    return;
  }
  if (op === 'alternar_janela') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkComboScript(0x12, 0x09), 'WINDOW.ALT_TAB'),
      'Alternei para a janela anterior, chefe.'
    );
    return;
  }
  if (op === 'maximizar_janela') {
    finishWithSpec(
      buildPowerShellExecSpec(
        buildVkComboScript(0x5b, 0x26),
        'WINDOW.MAXIMIZE'
      ),
      'Janela maximizada, chefe.'
    );
    return;
  }
  if (op === 'dividir_tela_esquerda') {
    finishWithSpec(
      buildPowerShellExecSpec(
        buildVkComboScript(0x5b, 0x25),
        'WINDOW.SNAP_LEFT'
      ),
      'Janela encaixada à esquerda, chefe.'
    );
    return;
  }
  if (op === 'dividir_tela_direita') {
    finishWithSpec(
      buildPowerShellExecSpec(
        buildVkComboScript(0x5b, 0x27),
        'WINDOW.SNAP_RIGHT'
      ),
      'Janela encaixada à direita, chefe.'
    );
    return;
  }

  // 7. Atalhos NVIDIA Overlay
  if (op === 'nvidia_fps') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkComboScript(0x12, 0x52), 'NVIDIA.FPS'),
      'Contador de FPS da NVIDIA alternado, chefe.'
    );
    return;
  }
  if (op === 'nvidia_overlay') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkComboScript(0x12, 0x5a), 'NVIDIA.OVERLAY'),
      'Painel NVIDIA alternado, chefe.'
    );
    return;
  }
  if (op === 'nvidia_record') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkComboScript(0x12, 0x78), 'NVIDIA.RECORD'),
      'Gravação NVIDIA alternada, chefe.'
    );
    return;
  }
  if (op === 'nvidia_replay') {
    finishWithSpec(
      buildPowerShellExecSpec(buildVkComboScript(0x12, 0x79), 'NVIDIA.REPLAY'),
      'Repetição instantânea NVIDIA guardada, chefe.'
    );
    return;
  }

  // 8. Criar ficheiro seguro na Área de Trabalho (APENAS texto seguro + nunca sobrescreve ficheiro existente)
  if (op === 'criar_arquivo_desktop') {
    const rawBase =
      (param || 'nota-jarvis.txt')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/^\.+/, '')
        .trim()
        .slice(0, 80) || 'nota-jarvis.txt';

    const parsedExt = path.extname(rawBase).toLowerCase();
    const stem = parsedExt ? rawBase.slice(0, -parsedExt.length) : rawBase;
    const safeExt = SAFE_DESKTOP_FILE_EXTENSIONS.has(parsedExt)
      ? parsedExt
      : '.txt';
    const desktopDir = resolveStandardUserFolders().desktopPath;
    let finalName = `${stem || 'nota-jarvis'}${safeExt}`;
    let fullPath = path.join(desktopDir, finalName);

    if (!isWin) {
      sendResponse(200, {
        ok: true,
        nativeExecuted: false,
        command: `WRITE_FILE("${finalName}")`,
        spokenReply: sanitizeFn(
          `Ficheiro ${finalName} preparado para o Ambiente de Trabalho, chefe.`
        ),
      });
      return;
    }

    try {
      if (!fs.existsSync(desktopDir)) {
        fs.mkdirSync(desktopDir, { recursive: true });
      }
      // Nunca sobrescreve ficheiros existentes silenciosamente
      let counter = 2;
      while (fs.existsSync(fullPath) && counter < 100) {
        finalName = `${stem || 'nota-jarvis'}-${counter}${safeExt}`;
        fullPath = path.join(desktopDir, finalName);
        counter += 1;
      }
      fs.writeFileSync(fullPath, (fileContent || '').slice(0, 200_000), {
        encoding: 'utf8',
        flag: 'wx',
      });
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        command: `WRITE_FILE("${finalName}")`,
        spokenReply: sanitizeFn(
          `Pronto, chefe! Criei o ficheiro ${finalName} no Ambiente de Trabalho.`
        ),
      });
    } catch {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: `WRITE_FILE("${finalName}")`,
        spokenReply: sanitizeFn(
          `Chefe, não consegui gravar o ficheiro ${finalName} no Ambiente de Trabalho.`
        ),
      });
    }
    return;
  }

  // 9. Digitar/colar texto na janela ativa onde está o cursor (via Base64 seguro)
  if (op === 'digitar_texto_janela_ativa') {
    const textToType = (fileContent || param).slice(0, 8000);
    if (!textToType) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'TYPE_ACTIVE_WINDOW("")',
        spokenReply: sanitizeFn(
          'Chefe, diga-me o texto que quer que eu escreva.'
        ),
      });
      return;
    }
    const textB64 = Buffer.from(textToType, 'utf8').toString('base64');
    const script = `
$txt = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textB64}'))
Set-Clipboard -Value $txt
Start-Sleep -Milliseconds 80
${buildVkComboScript(0x11, 0x56)}
`.trim();
    finishWithSpec(
      buildPowerShellExecSpec(script, 'TYPE_ACTIVE_WINDOW()'),
      'Texto escrito na janela ativa, chefe.'
    );
    return;
  }

  // 10. Abrir último ficheiro descarregado em Transferências / Downloads (BLOQUEIA execução de executáveis/scripts!)
  if (op === 'abrir_ultimo_download') {
    const downloadsDir = resolveStandardUserFolders().downloadsPath;
    if (!isWin || !fs.existsSync(downloadsDir)) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'OPEN_LATEST_DOWNLOAD()',
        spokenReply: sanitizeFn(
          'Chefe, não encontrei a pasta de Transferências neste ambiente.'
        ),
      });
      return;
    }
    try {
      const files = fs
        .readdirSync(downloadsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && !e.name.startsWith('.'))
        .map((e) => {
          const fp = path.join(downloadsDir, e.name);
          const stat = fs.statSync(fp);
          return { name: e.name, path: fp, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (files.length === 0) {
        sendResponse(200, {
          ok: false,
          nativeExecuted: true,
          command: 'OPEN_LATEST_DOWNLOAD(EMPTY)',
          spokenReply: sanitizeFn(
            'A pasta de Transferências está vazia, chefe.'
          ),
        });
        return;
      }

      const latest = files[0];
      const latestExt = path.extname(latest.name).toLowerCase();
      if (
        DANGEROUS_EXECUTABLE_EXTENSIONS.has(latestExt) ||
        latestExt === '.lnk'
      ) {
        // Por segurança, nunca executa instaladores/scripts automaticamente: apenas revela na pasta Transferências!
        finishWithSpec(
          buildSafeExplorerSpec(latest.path, true),
          `Por segurança, o último ficheiro transferido (${latest.name}) é executável ou script. Abri a pasta com ele selecionado para o verificar antes de abrir, chefe.`
        );
        return;
      }

      finishWithSpec(
        buildSafeStartProcessSpec(
          latest.path,
          `OPEN_LATEST_DOWNLOAD("${latest.name}")`
        ),
        `A abrir o último ficheiro transferido: ${latest.name}, chefe.`
      );
    } catch {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'OPEN_LATEST_DOWNLOAD(ERROR)',
        spokenReply: sanitizeFn(
          'Chefe, não consegui ler o último ficheiro de Transferências.'
        ),
      });
    }
    return;
  }

  // 11. Organizar pasta Transferências / Downloads em subpastas por tipo (exige confirmação 2-step acima)
  if (op === 'organizar_downloads') {
    const downloadsDir = resolveStandardUserFolders().downloadsPath;
    if (!isWin || !fs.existsSync(downloadsDir)) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'ORGANIZE_DOWNLOADS()',
        spokenReply: sanitizeFn(
          'Chefe, a organização da pasta Transferências corre localmente no teu Windows.'
        ),
      });
      return;
    }

    const extMap: Record<string, string> = {
      '.jpg': 'Imagens',
      '.jpeg': 'Imagens',
      '.png': 'Imagens',
      '.webp': 'Imagens',
      '.gif': 'Imagens',
      '.svg': 'Imagens',
      '.pdf': 'Documentos',
      '.doc': 'Documentos',
      '.docx': 'Documentos',
      '.xls': 'Documentos',
      '.xlsx': 'Documentos',
      '.ppt': 'Documentos',
      '.pptx': 'Documentos',
      '.txt': 'Documentos',
      '.csv': 'Documentos',
      '.exe': 'Instaladores',
      '.msi': 'Instaladores',
      '.zip': 'Compactados',
      '.rar': 'Compactados',
      '.7z': 'Compactados',
      '.mp4': 'Videos',
      '.mkv': 'Videos',
      '.mov': 'Videos',
      '.avi': 'Videos',
      '.mp3': 'Musicas',
      '.wav': 'Musicas',
      '.flac': 'Musicas',
    };

    let movedCount = 0;
    try {
      const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        const folderName = extMap[ext];
        if (!folderName) continue;
        const destDir = path.join(downloadsDir, folderName);
        if (!fs.existsSync(destDir)) {
          fs.mkdirSync(destDir, { recursive: true });
        }
        const srcPath = path.join(downloadsDir, entry.name);
        const destPath = path.join(destDir, entry.name);
        if (!fs.existsSync(destPath)) {
          fs.renameSync(srcPath, destPath);
          movedCount += 1;
        }
      }
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        command: `ORGANIZE_DOWNLOADS(moved=${movedCount})`,
        spokenReply: sanitizeFn(
          movedCount > 0
            ? `Pronto, chefe! Organizei ${movedCount} ficheiros em subpastas dentro de Transferências.`
            : 'A pasta de Transferências já está organizada, chefe.'
        ),
      });
    } catch {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'ORGANIZE_DOWNLOADS(ERROR)',
        spokenReply: sanitizeFn(
          'Chefe, alguns ficheiros em Transferências estavam em uso e não puderam ser movidos.'
        ),
      });
    }
    return;
  }

  // Operação desconhecida: nunca cai no fallback "start ''"
  sendResponse(200, {
    ok: false,
    nativeExecuted: false,
    command: `WINDOWS.UNKNOWN_OP("${op}")`,
    spokenReply: sanitizeFn(
      `Chefe, a operação ${op.replace(/_/g, ' ')} não está mapeada no executor do Windows.`
    ),
  });
}

export function executeOnWindows(
  body: {
    confirmToken?: string;
    cancelToken?: string;
    operation?: string;
    operacao?: string;
    param?: string;
    parametro?: string;
    fileContent?: string;
    conteudoArquivo?: string;
    action?: string;
    acao?: string;
    target?: string;
    name?: string;
    alvo?: string;
    targetType?: string;
    category?: string;
    tipo?: string;
    targetPath?: string;
    caminho?: string;
  },
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void,
  authorizedCustomItems: ScannedPcItem[] = []
) {
  // 0a. Cancelamento explícito de operação pendente
  const cancelToken = String(body?.cancelToken || '').trim();
  if (cancelToken) {
    pendingDestructiveConfirmations.delete(cancelToken);
    sendResponse(200, {
      ok: true,
      cancelled: true,
      nativeExecuted: false,
      command: 'POLICY.CANCELLED()',
      spokenReply: sanitizeFn('Operação cancelada, chefe.'),
    });
    return;
  }

  // 0b. Execução de operação destrutiva previamente confirmada via token único
  const confirmToken = String(body?.confirmToken || '').trim();
  if (confirmToken) {
    pruneExpiredConfirmations();
    const pending = pendingDestructiveConfirmations.get(confirmToken);
    if (!pending) {
      sendResponse(400, {
        ok: false,
        nativeExecuted: false,
        error: 'Confirmação expirada ou inválida. Peça novamente o comando.',
        spokenReply: sanitizeFn(
          'A confirmação expirou, chefe. Peça o comando novamente se ainda quiser executá-lo.'
        ),
      });
      return;
    }
    pendingDestructiveConfirmations.delete(confirmToken);
    if (pending.kind === 'force_close_process') {
      executeConfirmedForceCloseOnWindows(
        pending.forceCloseTargets || [],
        pending.displayName || pending.param || 'a aplicação',
        sanitizeFn,
        sendResponse
      );
      return;
    }
    executeWindowsSystemOperation(
      pending.operation,
      pending.param,
      pending.fileContent,
      sanitizeFn,
      sendResponse,
      true
    );
    return;
  }

  // 0c. Se for uma operação de sistema / energia / multimédia / janelas / NVIDIA,
  // encaminha diretamente para o executor dedicado
  const systemOp = String(body?.operation || body?.operacao || '').trim();
  if (systemOp) {
    executeWindowsSystemOperation(
      systemOp,
      String(body?.param || body?.parametro || ''),
      String(body?.fileContent || body?.conteudoArquivo || ''),
      sanitizeFn,
      sendResponse,
      false
    );
    return;
  }

  const action = String(body?.action || body?.acao || 'abrir').trim();
  const target = String(
    body?.target || body?.name || body?.alvo || ''
  ).trim();
  const targetType = String(
    body?.targetType || body?.category || body?.tipo || 'app'
  ).trim();
  const targetPath = String(body?.targetPath || body?.caminho || '').trim();

  // Se a ação for "fechar" ou "encerrar", redireciona automaticamente para o Smart Close
  if (/^(fechar|encerrar|sair|matar|desligar)$/i.test(action)) {
    executeSmartCloseOnWindows(
      target || targetPath,
      (result) => {
        sendResponse(200, result as unknown as Record<string, unknown>);
      },
      sanitizeFn
    );
    return;
  }

  if (!target && !targetPath) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error: 'Nenhum alvo ou operação de Windows foi especificado.',
    });
    return;
  }

  const isExplicitDirectProtocol =
    /^(steam|com\.epicgames\.launcher|spotify|discord|ms-settings|xbox|https?|nvidia|system):/i.test(
      targetPath
    );

  // V2.1: Rejeita caminhos UNC / traversal / prefixos perigosos ANTES de qualquer acesso ao disco ou catálogo!
  const discordLegacyDirect = extractDiscordSquirrelLaunch(targetPath);
  if (
    targetPath &&
    !isExplicitDirectProtocol &&
    !discordLegacyDirect &&
    isDangerousOrUncWindowsPath(targetPath).dangerous
  ) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error:
        'Caminho de rede, UNC ou prefixo de dispositivo bloqueado pela política de segurança.',
      spokenReply: sanitizeFn(
        'Por segurança, bloqueei a abertura desse caminho porque envolve rede ou localização não autorizada.'
      ),
    });
    return;
  }

  const matchedItem = isExplicitDirectProtocol
    ? findBestPcMatch(target, targetType)
    : findBestPcMatch(target, targetType) ||
      findBestPcMatch(targetPath, targetType);

  const resolvedTargetPath = isExplicitDirectProtocol
    ? targetPath
    : matchedItem?.targetPath &&
      /^(steam:\/\/rungameid\/|com\.epicgames\.launcher:\/\/)/i.test(
        matchedItem.targetPath
      )
    ? matchedItem.targetPath
    : targetPath || matchedItem?.targetPath || '';

  const resolvedCategory = isExplicitDirectProtocol
    ? targetType || matchedItem?.category || 'game'
    : matchedItem?.category || targetType;

  const spec = buildWindowsNativeSpec({
    target,
    targetType: resolvedCategory,
    targetPath: resolvedTargetPath,
    authorizedCustomItems,
  });

  if (!spec) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error:
        'Alvo não autorizado ou bloqueado pela política de segurança do Windows.',
      spokenReply: sanitizeFn(
        `Por segurança, "${target || resolvedTargetPath}" não está autorizado para abertura automática no catálogo do J.A.R.V.I.S. Se quiser autorizá-lo, adicione-o no gestor de atalhos do PC.`
      ),
    });
    return;
  }

  const isWin = process.platform === 'win32';
  if (!isWin) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      platform: process.platform,
      command: spec.displayCommand,
      resolvedPath: resolvedTargetPath,
      matchedItem,
      message:
        'Servidor atual está rodando em container Linux (Cloud Preview). Para abrir programas direto no seu Windows, execute localmente no seu PC.',
    });
    return;
  }

  runWindowsExecSpec(spec, (error) => {
    if (error) {
      console.warn('[STARK OS] Erro ao abrir alvo no Windows:', error.message);
      sendResponse(500, {
        ok: false,
        nativeExecuted: false,
        command: spec.displayCommand,
        error: 'Não foi possível abrir o recurso solicitado no Windows.',
      });
      return;
    }
    sendResponse(200, {
      ok: true,
      nativeExecuted: true,
      command: spec.displayCommand,
      matchedItem,
    });
  });
}
