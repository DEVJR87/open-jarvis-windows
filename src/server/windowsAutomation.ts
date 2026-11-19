import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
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
          targetPath:
            candidate.name === 'Discord'
              ? `"${p}" --processStart Discord.exe`
              : p,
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
  '.dll',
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
  'rundll32',
  'rundll32.exe',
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
  'certutil',
  'certutil.exe',
  'bitsadmin',
  'bitsadmin.exe',
  'wmic',
  'wmic.exe',
  'schtasks',
  'schtasks.exe',
  'diskpart',
  'diskpart.exe',
  'format',
  'format.com',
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

interface PendingDestructiveAction {
  token: string;
  operation: string;
  param: string;
  fileContent: string;
  label: string;
  expiresAt: number;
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
  displayLabel?: string
): WindowsExecSpec {
  const b64Target = Buffer.from(target, 'utf8').toString('base64');
  const script = `
$target = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Target}'))
Start-Process -FilePath $target
`.trim();
  return {
    file: 'powershell.exe',
    args: encodePowerShellArgs(script),
    displayCommand: displayLabel || `Start-Process "${target}"`,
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

function isBlockedRawInterpreterOrScript(targetPath: string): boolean {
  const clean = String(targetPath || '')
    .replace(/^"|"$/g, '')
    .trim();
  if (!clean || hasUnsafeControlChars(clean)) return true;
  const base = path.basename(clean).toLowerCase();
  if (BLOCKED_INTERPRETER_BASENAMES.has(base)) return true;
  const ext = path.extname(clean).toLowerCase();
  if (ext && BLOCKED_SCRIPT_EXTENSIONS_FOR_LAUNCH.has(ext)) return true;
  return false;
}

function isApprovedGameOrAppProtocol(raw: string): boolean {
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

function parseValidatedHttpUrl(raw: string): string | null {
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

export function buildWindowsNativeSpec(params: {
  target: string;
  targetType?: string;
  targetPath?: string;
}): WindowsExecSpec | null {
  const { target = '', targetType = 'app', targetPath = '' } = params;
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

  const unquoted = rawPath.replace(/^"|"$/g, '').trim();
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

  // 3. Se o caminho já é um arquivo/pasta real existente no disco
  if (fs.existsSync(unquoted)) {
    const stat = fs.statSync(unquoted);
    if (stat.isDirectory() || targetType === 'folder') {
      return buildSafeExplorerSpec(unquoted);
    }
    if (isBlockedRawInterpreterOrScript(unquoted)) {
      return null;
    }
    if (unquoted.toLowerCase().endsWith('.url')) {
      try {
        const urlContent = fs.readFileSync(unquoted, 'utf8');
        const protoMatch = urlContent.match(
          /^[ \t]*URL[ \t]*=[ \t]*((?:steam:\/\/rungameid\/\d+|com\.epicgames\.launcher:\/\/[^\r\n]+))/im
        );
        if (protoMatch && protoMatch[1]) {
          const extracted = protoMatch[1].trim();
          if (isApprovedGameOrAppProtocol(extracted)) {
            return buildSafeStartProcessSpec(
              extracted,
              `LAUNCH_PROTOCOL("${extracted}")`
            );
          }
        }
      } catch {
        // fallback para abrir o .url diretamente via Start-Process seguro
      }
    }
    return buildSafeStartProcessSpec(unquoted, `OPEN_PATH("${unquoted}")`);
  }

  // 4. Tenta encontrar automaticamente no Scanner do PC pelo nome do alvo ou caminho
  const matched =
    findBestPcMatch(target, targetType) ||
    findBestPcMatch(rawPath, targetType);

  if (matched) {
    if (matched.category === 'folder') {
      return buildSafeExplorerSpec(matched.targetPath);
    }
    if (
      isApprovedGameOrAppProtocol(matched.targetPath) ||
      !isBlockedRawInterpreterOrScript(matched.targetPath)
    ) {
      return buildSafeStartProcessSpec(
        matched.targetPath,
        `LAUNCH_CATALOG("${matched.name}")`
      );
    }
    return null;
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
    spotify: 'spotify',
    discord: 'discord',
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

  // 7. Segurança: bloqueia strings arbitrárias não reconhecidas (elimina execução arbitrária via start "")
  return null;
}

export function buildWindowsNativeCommand(params: {
  target: string;
  targetType?: string;
  targetPath?: string;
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

export interface SmartCloseResult {
  ok: boolean;
  closedCount?: number;
  closedName?: string;
  query: string;
  spokenReply: string;
}

export function executeSmartCloseOnWindows(
  rawQuery: string,
  onDone: (result: SmartCloseResult) => void,
  sanitizeFn: (text: string) => string = (t) => t
) {
  const cleanTarget = String(rawQuery || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(
      /\b(jarvis|por favor|chefe|fechar|fecha|feche|encerrar|encerra|encerre|sair|sai|matar|mata|desligar|desliga|parar|para|pare|o|a|os|as|do|da|de|no|na|meu|minha|jogo|aplicativo|app|programa|janela|aba)\b/g,
      ' '
    )
    .replace(/[^a-z0-9\s._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (process.platform !== 'win32') {
    onDone({
      ok: false,
      query: cleanTarget,
      spokenReply:
        'Para fechar programas diretamente no Windows, ative a Ponte Local no seu PC.',
    });
    return;
  }

  // 1. Fecho seletivo de pastas no Explorador de Ficheiros (evita fechar todas as pastas quando o utilizador indica uma específica)
  const normRaw = normalizeText(rawQuery);
  if (
    /\b(pasta|pastas|transferencias|downloads|documentos|ambiente de trabalho|area de trabalho|desktop|imagens|videos|musicas|explorador|explorer)\b/i.test(
      normRaw
    )
  ) {
    const folderFilterTokens: string[] = [];
    if (normRaw.includes('download') || normRaw.includes('transferencia')) {
      folderFilterTokens.push('downloads', 'transferencias', 'transferências');
    } else if (normRaw.includes('document')) {
      folderFilterTokens.push('documents', 'documentos');
    } else if (normRaw.includes('desktop') || normRaw.includes('trabalho')) {
      folderFilterTokens.push(
        'desktop',
        'ambiente de trabalho',
        'area de trabalho'
      );
    } else if (normRaw.includes('imagen') || normRaw.includes('picture')) {
      folderFilterTokens.push('pictures', 'imagens');
    } else if (normRaw.includes('video')) {
      folderFilterTokens.push('videos', 'vídeos');
    } else if (normRaw.includes('music')) {
      folderFilterTokens.push('music', 'musicas', 'músicas');
    }

    const filterJsonB64 = Buffer.from(
      JSON.stringify(folderFilterTokens),
      'utf8'
    ).toString('base64');

    const psCloseFolders = `
$filters = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${filterJsonB64}')) | ConvertFrom-Json
$shell = New-Object -ComObject Shell.Application
$wins = @($shell.Windows())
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
      const closedCount = out.includes('CLOSED_FOLDERS:')
        ? Number(out.split('CLOSED_FOLDERS:')[1]?.trim() || '0') || 0
        : 0;
      onDone({
        ok: closedCount > 0,
        closedCount,
        closedName: 'Janela do Explorador de Ficheiros',
        query: cleanTarget || 'pasta',
        spokenReply: sanitizeFn(
          closedCount > 0
            ? 'Feito, chefe! Já fechei a pasta no seu Windows Explorer.'
            : 'Não encontrei essa pasta aberta no Explorador de Ficheiros, chefe.'
        ),
      });
    });
    return;
  }

  // 2. Fecho seguro de abas web (YouTube / WhatsApp Web): fecha APENAS a aba (Ctrl+W), NUNCA mata o browser inteiro!
  const isTabOnlyTarget = /\b(youtube|whatsapp)\b/i.test(cleanTarget);
  if (isTabOnlyTarget) {
    const tabKeyword = cleanTarget.includes('whatsapp')
      ? 'whatsapp'
      : 'youtube';
    const psCloseTab = `
$wsh = New-Object -ComObject WScript.Shell
$browsers = Get-Process | Where-Object {
  $_.ProcessName -in @('msedge','chrome','brave','opera','firefox') -and
  $_.MainWindowTitle -ne '' -and
  $_.MainWindowTitle.ToLower().Contains('${tabKeyword}')
} | Select-Object -First 1
if ($browsers) {
  $null = $wsh.AppActivate($browsers.Id)
  Start-Sleep -Milliseconds 150
  $wsh.SendKeys('^w')
  Write-Output ("CLOSED_OK:Aba " + $browsers.MainWindowTitle)
} else {
  Write-Output "NOT_FOUND"
}
`.trim();

    runPowerShellEncoded(psCloseTab, { timeout: 4500 }, (_err, stdout) => {
      const out = String(stdout || '').trim();
      if (out.includes('CLOSED_OK:')) {
        onDone({
          ok: true,
          closedCount: 1,
          closedName: `Aba ${tabKeyword}`,
          query: cleanTarget,
          spokenReply: sanitizeFn(
            `Pronto, chefe! Fechei a aba do ${tabKeyword} mantendo o resto do navegador intacto.`
          ),
        });
      } else {
        onDone({
          ok: false,
          closedCount: 0,
          query: cleanTarget,
          spokenReply: sanitizeFn(
            `Não encontrei nenhuma aba ativa do ${tabKeyword} em primeiro plano, chefe.`
          ),
        });
      }
    });
    return;
  }

  // 3. Mapeamento seguro de nomes falados -> processos reais (sem incluir browsers em "youtube")
  const explicitBrowserNames = new Set([
    'navegador',
    'browser',
    'edge',
    'chrome',
    'brave',
    'opera',
    'firefox',
  ]);
  const wantsBrowserClose = explicitBrowserNames.has(cleanTarget) ||
    Array.from(explicitBrowserNames).some((b) => cleanTarget.includes(b));

  const processAliasMap: Record<string, string[]> = {
    navegador: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
    edge: ['msedge'],
    chrome: ['chrome'],
    brave: ['brave'],
    opera: ['opera'],
    firefox: ['firefox'],
    discord: ['discord'],
    spotify: ['spotify'],
    steam: ['steam'],
    epic: ['epicgameslauncher'],
    'arc raiders': ['pioneer', 'arcraiders', 'arc raiders', 'discovery'],
    arc: ['pioneer', 'arcraiders', 'arc raiders'],
    'rob run': ['robrun', 'rob run'],
    roblox: ['robloxplayerbeta', 'robrun', 'rob run'],
    cs2: ['cs2', 'counter-strike'],
    'counter strike': ['cs2', 'counter-strike'],
    f1: ['f1_25', 'f1_24', 'f1 25', 'f1 24'],
    'f1 25': ['f1_25', 'f1 25'],
    valorant: ['valorant', 'valorant-win64-shipping'],
    fortnite: ['fortniteclient-win64-shipping', 'fortnite'],
    gta: ['gta5', 'playgtav'],
    cyberpunk: ['cyberpunk2077'],
    minecraft: ['javaw', 'minecraft'],
    vscode: ['code'],
    'visual studio code': ['code'],
    obs: ['obs64', 'obs32'],
    calculadora: ['calculatorapp', 'calc'],
    'bloco de notas': ['notepad'],
    notepad: ['notepad'],
  };

  const matchedItem = findBestPcMatch(cleanTarget);
  const exactProcessNames = new Set<string>();
  const substringTokens = new Set<string>();

  if (cleanTarget) {
    if (cleanTarget.length >= 3) {
      substringTokens.add(cleanTarget);
    } else if (cleanTarget === 'f1' || cleanTarget === 'cs') {
      exactProcessNames.add(cleanTarget);
    }
    for (const part of cleanTarget.split(' ')) {
      if (part.length >= 3) substringTokens.add(part);
    }
  }
  if (matchedItem) {
    const normItem = normalizeText(matchedItem.name);
    if (normItem.length >= 3) substringTokens.add(normItem);
    for (const part of normItem.split(' ')) {
      if (part.length >= 3) substringTokens.add(part);
    }
    const baseTarget = path
      .basename(
        matchedItem.targetPath,
        path.extname(matchedItem.targetPath)
      )
      .toLowerCase();
    if (
      baseTarget &&
      baseTarget.length >= 3 &&
      !baseTarget.startsWith('rungameid')
    ) {
      substringTokens.add(baseTarget);
    }
  }

  for (const [key, aliases] of Object.entries(processAliasMap)) {
    if (cleanTarget === key || (key.length >= 3 && cleanTarget.includes(key))) {
      for (const a of aliases) {
        const lowerA = a.toLowerCase();
        if (lowerA.length >= 3) {
          substringTokens.add(lowerA);
        } else {
          exactProcessNames.add(lowerA);
        }
      }
    }
  }

  const tokensArray = Array.from(substringTokens)
    .map((t) => t.replace(/[^a-z0-9._ -]/gi, '').trim())
    .filter((t) => t.length >= 3);
  const exactArray = Array.from(exactProcessNames)
    .map((t) => t.replace(/[^a-z0-9._-]/gi, '').trim())
    .filter((t) => t.length >= 2);

  if (tokensArray.length === 0 && exactArray.length === 0) {
    onDone({
      ok: false,
      closedCount: 0,
      query: cleanTarget,
      spokenReply: sanitizeFn(
        'Por segurança, diga o nome completo do programa ou jogo que quer fechar, chefe.'
      ),
    });
    return;
  }

  const payloadB64 = Buffer.from(
    JSON.stringify({
      tokens: tokensArray,
      exact: exactArray,
      allowBrowsers: wantsBrowserClose,
    }),
    'utf8'
  ).toString('base64');

  // Encerramento gracioso (1500ms de espera antes de forçar) e lista alargada de processos protegidos!
  const psCloseScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}')) | ConvertFrom-Json
$tokens = @($cfg.tokens)
$exact = @($cfg.exact)
$allowBrowsers = [bool]$cfg.allowBrowsers
$ownPids = @($PID)
$protected = @(
  'explorer', 'node', 'tsx', 'cmd', 'powershell', 'pwsh', 'conhost',
  'windowsterminal', 'svchost', 'dwm', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'lsass', 'csrss', 'winlogon', 'services', 'system'
)
$browsers = @('msedge', 'chrome', 'brave', 'opera', 'firefox')
$closed = @()

$procs = Get-Process | Where-Object {
  $pLower = ($_.ProcessName).ToLower()
  $_.Id -notin $ownPids -and
  $pLower -notin $protected -and
  ($allowBrowsers -or ($pLower -notin $browsers))
}

foreach ($p in $procs) {
  $pName = ($p.ProcessName).ToLower()
  $wTitle = ([string]$p.MainWindowTitle).ToLower()
  if ($wTitle -match 'openjarvis|j\\.a\\.r\\.v\\.i\\.s|stark industries os') { continue }

  $matched = $false
  foreach ($ex in $exact) {
    if ($pName -eq $ex) { $matched = $true; break }
  }
  if (-not $matched) {
    foreach ($tk in $tokens) {
      if ($pName -eq $tk -or $pName -like "*$tk*" -or ($wTitle -ne '' -and $wTitle -like "*$tk*")) {
        $matched = $true
        break
      }
    }
  }

  if ($matched) {
    try {
      $null = $p.CloseMainWindow()
      $waited = $false
      try { $waited = $p.WaitForExit(1500) } catch {}
      if (-not $waited -and -not $p.HasExited) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
      }
      $closed += "$($p.ProcessName)"
    } catch {}
  }
}

if ($closed.Count -gt 0) {
  Write-Output ("CLOSED_OK:" + (($closed | Select-Object -Unique) -join ', '))
} else {
  Write-Output "NOT_FOUND"
}
`.trim();

  runPowerShellEncoded(psCloseScript, { timeout: 8000 }, (_error, stdout) => {
    const out = String(stdout || '').trim();
    if (out.includes('CLOSED_OK:')) {
      const closedList = out.split('CLOSED_OK:')[1]?.trim() || cleanTarget;
      onDone({
        ok: true,
        closedCount: 1,
        closedName: closedList,
        query: cleanTarget,
        spokenReply: sanitizeFn(
          `Pronto, chefe! Já fechei ${matchedItem?.name || cleanTarget || 'o aplicativo'} no seu PC.`
        ),
      });
    } else {
      onDone({
        ok: false,
        closedCount: 0,
        query: cleanTarget,
        spokenReply: sanitizeFn(
          `Chefe, procurei por "${cleanTarget || 'esse programa'}" nas janelas abertas do Windows, mas ele já está fechado ou não está em execução.`
        ),
      });
    }
  });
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
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void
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

  const isExplicitDirectProtocol =
    /^(steam|com\.epicgames\.launcher|spotify|discord|ms-settings|xbox|https?|nvidia|system):/i.test(
      targetPath
    );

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
    : targetPath && fs.existsSync(targetPath.replace(/^"|"$/g, ''))
    ? targetPath
    : matchedItem?.targetPath || targetPath;

  const resolvedCategory = isExplicitDirectProtocol
    ? targetType || matchedItem?.category || 'game'
    : matchedItem?.category || targetType;

  if (!target && !resolvedTargetPath) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error: 'Nenhum alvo ou operação de Windows foi especificado.',
    });
    return;
  }

  const spec = buildWindowsNativeSpec({
    target,
    targetType: resolvedCategory,
    targetPath: resolvedTargetPath,
  });

  if (!spec) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error:
        'Alvo não reconhecido ou bloqueado pela política de segurança do Windows.',
      spokenReply: sanitizeFn(
        `Chefe, não encontrei "${target || resolvedTargetPath}" autorizado no catálogo do PC.`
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
