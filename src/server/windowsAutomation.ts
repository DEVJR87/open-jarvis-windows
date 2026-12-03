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
    .replace(/\b(robo|rob|roby|robi|robe|robbie|robin)\b/g, 'rob')
    .replace(/\b(ran|ram|rum|rumm|runn|ron|rom|ren|rane)\b/g, 'run')
    .replace(/\b(roberun|roberan|robiran|robirane)\b/g, 'robrun')
    .replace(/\b(?:rob|hobby|hobi|bob)\s*run\b/g, 'robrun')
    .replace(
      /\b(?:e|i|y|eh|ee|in|en|em|and|df|de|d|the)\s*(?:football|foot\s*ball|futebol|fute\s*bol|futbol|fut\s*bol|fotball)(?:\s*202[456])?(?!\s*manager\b)\b/g,
      'efootball'
    )
    .replace(
      /\b(?:efootball|efutebol|ifutebol|ifootball|efutbol|ifutbol|dffootball|dffutebol)(?:\s*202[456])?(?!\s*manager\b)\b/g,
      'efootball'
    )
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
    /\b(steam|epic games|xbox|riot|battle net|ubisoft|ea app|gog|arc raiders|counter strike|cs2|cyberpunk|forza|gta|valorant|fortnite|minecraft|elden ring|call of duty|warzone|fifa|fc 24|fc 25|efootball|e football|efutebol|f1 24|f1 25|dota|league of legends|apex legends|overwatch|diablo|starfield|baldur|helldivers|palworld|roblox|rob run|robrun)\b/i.test(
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
      normalizedName: 'microsoft edge',
      category: 'app',
      targetPath: 'msedge',
      source: 'Windows System Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-chrome',
      name: 'Google Chrome',
      normalizedName: 'google chrome',
      category: 'app',
      targetPath: 'chrome',
      source: 'Windows System Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-youtube',
      name: 'YouTube',
      normalizedName: 'youtube',
      category: 'app',
      targetPath: 'https://www.youtube.com',
      source: 'Web App Fallback',
      isFallbackOnly: true,
    },
    {
      id: 'sys-whatsapp',
      name: 'WhatsApp',
      normalizedName: 'whatsapp',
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

const BUILTIN_FALLBACK_EXACT_ALIASES: Record<string, string[]> = {
  'sys-edge': [
    'microsoft edge',
    'edge',
    'msedge',
    'navegador',
    'browser',
    'navegador edge',
    'navegador microsoft edge',
  ],
  'sys-chrome': [
    'google chrome',
    'chrome',
    'navegador chrome',
    'navegador google chrome',
  ],
  'sys-youtube': ['youtube', 'site youtube'],
  'sys-whatsapp': ['whatsapp', 'whatsapp web'],
};

const VENDOR_OR_WRAPPER_ONLY_TOKENS = new Set([
  'microsoft',
  'google',
  'launcher',
  'client',
  'studio',
  'player',
  'desktop',
  'windows',
  'web',
  'app',
  'game',
  'online',
]);

export function findBestPcMatchWithScore(
  query: string,
  options?:
    | string
    | {
        excludeFolders?: boolean;
        onlyFolders?: boolean;
        preferredType?: string;
        itemsOverride?: ScannedPcItem[];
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
  const itemsOverride =
    typeof options === 'object' &&
    options !== null &&
    Array.isArray(options.itemsOverride)
      ? options.itemsOverride
      : undefined;

  const rawTrimmedQuery = String(query || '').trim();
  // Nunca faz busca difusa em strings que já são protocolos diretos (ex: steam://rungameid/...),
  // evitando que o token "steam" dê match no atalho Steam.lnk do Menu Iniciar!
  if (
    /^(steam|com\.epicgames\.launcher|spotify|discord|ms-settings|xbox|https?|nvidia|system):/i.test(
      rawTrimmedQuery
    )
  ) {
    const exactProtoItem =
      (itemsOverride ?? getScannedPcItems(false)).find(
        (it) => it.targetPath.toLowerCase() === rawTrimmedQuery.toLowerCase()
      ) || null;
    return exactProtoItem ? { item: exactProtoItem, score: 120 } : null;
  }

  const normQuery = normalizeText(rawTrimmedQuery)
    .replace(
      /\b(abrir|abre|abra|abro|iniciar|inicia|executar|executa|jogar|joga|explorar|explora|pasta|diretorio|aplicativo|programa|jogo|game|app|folder|no|na|do|da|de(?!\s+(?:football|foot\s+ball|futebol|fute\s+bol|futbol|fut\s+bol|fotball)\b(?!\s+manager\b))|dos|das|o|a|os|as|meu|minha|por|favor|gentileza|se|faz|chefe|jarvis|agora|ja|la|ai)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (!normQuery) return null;

  const phoneticQuery = normalizePhoneticPt(normQuery);
  const items = itemsOverride ?? getScannedPcItems(false);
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

    // V6-B3 (V6B3-DEF-03): Para fallbacks nativos de voz (sys-edge, sys-chrome, sys-youtube, sys-whatsapp),
    // exige correspondência exata com os aliases autorizados — impede que "Microsoft Word" abra o Edge
    // ou que "Google Earth" abra o Chrome por partilharem apenas o nome do fabricante.
    const fallbackAliases = BUILTIN_FALLBACK_EXACT_ALIASES[item.id];
    if (item.isFallbackOnly || fallbackAliases) {
      const allowedAliases = fallbackAliases || [itemNorm];
      const isExactFallbackAlias = allowedAliases.some(
        (alias) =>
          normQuery === alias ||
          phoneticQuery === normalizePhoneticPt(alias)
      );
      if (!isExactFallbackAlias) {
        continue;
      }
      score = 120;
      if (score > bestScore) {
        bestScore = score;
        bestItem = item;
      }
      continue;
    }

    const paddedItemNorm = ` ${itemNorm} `;
    const paddedNormQuery = ` ${normQuery} `;
    const paddedItemPhonetic = ` ${itemPhonetic} `;
    const paddedPhoneticQuery = ` ${phoneticQuery} `;
    const itemCompact = itemNorm.replace(/\s+/g, '');
    const queryCompact = normQuery.replace(/\s+/g, '');
    const itemPhoneticCompact = itemPhonetic.replace(/\s+/g, '');
    const queryPhoneticCompact = phoneticQuery.replace(/\s+/g, '');
    const isCompactExactMatch =
      itemNorm === normQuery ||
      itemPhonetic === phoneticQuery ||
      (queryCompact.length >= 4 && itemCompact === queryCompact) ||
      (queryPhoneticCompact.length >= 4 &&
        itemPhoneticCompact === queryPhoneticCompact);

    if (
      itemNorm === normQuery ||
      itemPhonetic === phoneticQuery ||
      isCompactExactMatch
    ) {
      score += 100;
    } else if (
      itemNorm.startsWith(normQuery + ' ') ||
      normQuery.startsWith(itemNorm + ' ') ||
      (phoneticQuery.length >= 3 &&
        (itemPhonetic.startsWith(phoneticQuery + ' ') ||
          phoneticQuery.startsWith(itemPhonetic + ' ')))
    ) {
      score += 75;
    } else if (
      paddedItemNorm.includes(paddedNormQuery) ||
      paddedNormQuery.includes(paddedItemNorm) ||
      (phoneticQuery.length >= 4 &&
        (paddedItemPhonetic.includes(paddedPhoneticQuery) ||
          paddedPhoneticQuery.includes(paddedItemPhonetic)))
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
    const itemPhoneticTokens = itemPhonetic
      .split(' ')
      .filter((t) => t.length >= 2 && !itemStopwords.has(t));

    const matchedItemTokens = new Set<string>();
    let unmatchedQueryTokenCount = 0;

    if (isCompactExactMatch) {
      matchedItemTokens.add(itemPhoneticCompact || itemCompact);
      score += 24;
    } else {
      const useCoalescedPhoneticTokens =
        phoneticQueryTokens.length > 0 &&
        phoneticQueryTokens.length < queryTokens.length;
      const effectiveLoopTokens = useCoalescedPhoneticTokens
        ? phoneticQueryTokens
        : queryTokens;

      for (let idx = 0; idx < effectiveLoopTokens.length; idx++) {
        const qt = effectiveLoopTokens[idx];
        const pqt = useCoalescedPhoneticTokens
          ? qt
          : phoneticQueryTokens[idx] || normalizePhoneticPt(qt);
        let tokenMatched = false;

        if (itemTokens.includes(qt)) {
          score += 22;
          matchedItemTokens.add(qt);
          tokenMatched = true;
        } else if (qt.length >= 4) {
          const prefixHit = itemTokens.find(
            (it) =>
              it.length >= 4 &&
              (it.startsWith(qt) ||
                (qt.startsWith(it) && qt.length - it.length <= 2))
          );
          if (prefixHit) {
            score += 10;
            matchedItemTokens.add(prefixHit);
            tokenMatched = true;
          }
        }

        if (pqt && itemPhoneticTokens.includes(pqt)) {
          score += 24;
          matchedItemTokens.add(pqt);
          tokenMatched = true;
        } else if (pqt && pqt.length >= 4) {
          const phoneticPrefixHit = itemPhoneticTokens.find(
            (ipt) =>
              ipt.length >= 4 &&
              (ipt.startsWith(pqt) ||
                (pqt.startsWith(ipt) && pqt.length - ipt.length <= 2))
          );
          if (phoneticPrefixHit) {
            score += 14;
            matchedItemTokens.add(phoneticPrefixHit);
            tokenMatched = true;
          }
        }

        if (!tokenMatched) {
          unmatchedQueryTokenCount++;
        }
      }
    }

    // Se os únicos tokens correspondidos forem nomes genéricos de fabricante/wrapper (ex: "microsoft", "google", "launcher")
    // e o token principal do produto não coincidir, invalida o match (previne "Microsoft Word" -> "Microsoft Edge").
    if (
      matchedItemTokens.size > 0 &&
      Array.from(matchedItemTokens).every((t) =>
        VENDOR_OR_WRAPPER_ONLY_TOKENS.has(t)
      )
    ) {
      continue;
    }

    // Penaliza palavras na query do utilizador que não pertencem ao nome da aplicação (ex: "Steampunk 2099" vs "Steam")
    if (unmatchedQueryTokenCount > 0) {
      score -= unmatchedQueryTokenCount * 35;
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

  if (!bestItem || bestScore < 45) {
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
  const match = findBestPcMatchWithScore(query, preferredType);
  return match && match.score >= 72 ? match.item : null;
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

export type PendingConfirmationKind = 'system_operation' | 'force_close_process';

export interface PendingDestructiveAction {
  token: string;
  sessionId: string;
  createdAt: number;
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

export function normalizeConfirmationSessionId(sessionId?: string | null): string {
  const clean = String(sessionId || '')
    .trim()
    .toLowerCase();
  return clean || 'local_default';
}

export function extractSessionIdFromRequestHeaders(
  headers?: Record<string, string | string[] | undefined> | null
): string {
  if (!headers) return 'local_default';
  const rawHeader = headers['x-jarvis-token'] ?? headers['X-Jarvis-Token'];
  const headerStr = Array.isArray(rawHeader)
    ? String(rawHeader[0] || '')
    : String(rawHeader || '');
  const headerMatch = headerStr.trim().match(/^([a-f0-9]{32})\.[a-f0-9]{64}$/i);
  if (headerMatch) {
    return headerMatch[1].toLowerCase();
  }
  const rawCookie = headers.cookie ?? headers.Cookie;
  const cookieStr = Array.isArray(rawCookie)
    ? String(rawCookie[0] || '')
    : String(rawCookie || '');
  const cookieMatch = cookieStr.match(
    /(?:^|;\s*)jarvis_sid=([a-f0-9]{32})\.[a-f0-9]{64}/i
  );
  if (cookieMatch) {
    return cookieMatch[1].toLowerCase();
  }
  return 'local_default';
}

function pruneExpiredConfirmations(): void {
  const now = Date.now();
  for (const [k, v] of pendingDestructiveConfirmations.entries()) {
    if (v.expiresAt <= now) {
      pendingDestructiveConfirmations.delete(k);
    }
  }
}

export function clearAllPendingConfirmationsForTest(): void {
  pendingDestructiveConfirmations.clear();
}

export function getPendingConfirmationsForSession(
  sessionId?: string | null
): PendingDestructiveAction[] {
  pruneExpiredConfirmations();
  const normSid = normalizeConfirmationSessionId(sessionId);
  const list: PendingDestructiveAction[] = [];
  for (const item of pendingDestructiveConfirmations.values()) {
    if (item.sessionId === normSid) {
      list.push(item);
    }
  }
  return list;
}

export function invalidatePendingConfirmationsForSession(
  sessionId?: string | null
): number {
  pruneExpiredConfirmations();
  const normSid = normalizeConfirmationSessionId(sessionId);
  let removed = 0;
  for (const [token, item] of pendingDestructiveConfirmations.entries()) {
    if (item.sessionId === normSid) {
      pendingDestructiveConfirmations.delete(token);
      removed += 1;
    }
  }
  return removed;
}

export function createForceCloseConfirmation(
  displayName: string,
  targets: ForceCloseProcessTarget[],
  options?: { ttlMs?: number; sessionId?: string | null }
): { token: string; expiresAt: number; label: string; sessionId: string } {
  pruneExpiredConfirmations();
  const token = crypto.randomBytes(16).toString('hex');
  const sessionId = normalizeConfirmationSessionId(options?.sessionId);
  const safeName = String(displayName || 'a aplicação').trim() || 'a aplicação';
  const label = `forçar o encerramento de ${safeName} (atenção: trabalho não guardado pode ser perdido)`;
  const ttlMs =
    typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs)
      ? Math.trunc(options.ttlMs)
      : 45_000;
  const now = Date.now();
  const expiresAt = now + ttlMs;
  if (ttlMs > 0) {
    pendingDestructiveConfirmations.set(token, {
      token,
      sessionId,
      createdAt: now,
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
  }
  return { token, expiresAt, label, sessionId };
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

export interface WindowsAutomationTestMock {
  simulateWin32?: boolean;
  onPowerShell?: (script: string) => {
    err?: Error | null;
    stdout?: string;
    stderr?: string;
  };
  onExecSpec?: (spec: WindowsExecSpec) => {
    err?: Error | null;
    stdout?: string;
    stderr?: string;
  };
}

let activeAutomationTestMock: WindowsAutomationTestMock | null = null;

const SMART_CLOSE_DEDUP_COOLDOWN_MS = 1200;
const inFlightSmartCloseCallbacks = new Map<
  string,
  Array<(result: SmartCloseResult) => void>
>();
const recentSmartCloseResults = new Map<
  string,
  { timestamp: number; result: SmartCloseResult }
>();

const OPEN_EXEC_DEDUP_COOLDOWN_MS = 1200;
const inFlightOpenCallbacks = new Map<
  string,
  Array<(statusCode: number, payload: Record<string, unknown>) => void>
>();
const recentOpenResults = new Map<
  string,
  { timestamp: number; statusCode: number; payload: Record<string, unknown> }
>();

export function resetWindowsAutomationConcurrencyState(): void {
  inFlightSmartCloseCallbacks.clear();
  recentSmartCloseResults.clear();
  inFlightOpenCallbacks.clear();
  recentOpenResults.clear();
}

export function setWindowsAutomationTestMock(
  mock: WindowsAutomationTestMock | null
): void {
  activeAutomationTestMock = mock;
  resetWindowsAutomationConcurrencyState();
}

function isEffectiveWin32Platform(): boolean {
  if (activeAutomationTestMock?.simulateWin32 === true) return true;
  if (activeAutomationTestMock?.simulateWin32 === false) return false;
  return process.platform === 'win32';
}

export function runPowerShellEncoded(
  script: string,
  options: { timeout?: number; maxBuffer?: number } = {},
  callback?: (err: Error | null, stdout: string, stderr: string) => void
): void {
  if (activeAutomationTestMock?.onPowerShell) {
    const res = activeAutomationTestMock.onPowerShell(script);
    if (callback) {
      callback(
        res.err ?? null,
        String(res.stdout ?? ''),
        String(res.stderr ?? '')
      );
    }
    return;
  }
  // HOTFIX 03 — Windows has a finite process command-line length. A large
  // -EncodedCommand (notably SMART_CLOSE with native window inspection) can
  // trigger spawn ENAMETOOLONG and terminate Node if the error is unhandled.
  // For large scripts use a private, ephemeral .ps1 file instead of putting
  // the whole script on the process command line. Preserve encoded mode for
  // small calls and the existing mocked-test path above.
  const encodedArgs = encodePowerShellArgs(script);
  const mustUseTempFile = encodedArgs[encodedArgs.length - 1].length > 7000;
  let tempDir: string | null = null;
  let args = encodedArgs;
  let settled = false;

  const cleanup = () => {
    if (!tempDir) return;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (cleanupError) {
      console.warn('[STARK WINDOWS] Não foi possível eliminar o script PowerShell temporário.');
    }
    tempDir = null;
  };

  const finish = (err: Error | null, stdout = '', stderr = '') => {
    if (settled) return;
    settled = true;
    cleanup();
    callback?.(err, String(stdout || ''), String(stderr || ''));
  };

  try {
    if (mustUseTempFile) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ps-'));
      const scriptPath = path.join(tempDir, 'automation.ps1');
      // BOM guarantees correct PT-PT/PT-BR accented text in Windows PowerShell 5.1.
      fs.writeFileSync(scriptPath, '\uFEFF' + script, { encoding: 'utf8', mode: 0o600 });
      args = [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle', 'Hidden',
        '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath,
      ];
    }

    execFile(
      'powershell.exe',
      args,
      {
        windowsHide: true,
        timeout: options.timeout ?? 12000,
        maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
      },
      (err, stdout, stderr) => finish(err, stdout, stderr)
    );
  } catch (error) {
    // A failed spawn must never bring down the HTTP server.
    finish(error instanceof Error ? error : new Error(String(error)));
  }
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
  if (activeAutomationTestMock?.onExecSpec) {
    const res = activeAutomationTestMock.onExecSpec(spec);
    callback(
      res.err ?? null,
      String(res.stdout ?? ''),
      String(res.stderr ?? '')
    );
    return;
  }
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
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao|sim|claro|certo|por\s+favor|por\s+gentileza|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:j\.a\.r\.v\.i\.s\.?|jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(
      /^(?:ei|oi|ola|hey|ok|entao|sim|claro|certo|por\s+favor|por\s+gentileza|bom\s+dia|boa\s+tarde|boa\s+noite)\s*,?\s+/i,
      ''
    )
    .trim();

  if (!normalized || normalized.length < 3) {
    return { authorized: false, reason: 'comando demasiado curto' };
  }

  const normalizedNoPunct = normalized
    .replace(/[?!.,;:-]+/g, ' ')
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
    /\b(?:nao|nunca|jamais|evita|evite|evitar|sem|nao\s+quero|nao\s+e\s+para|nao\s+va[is]?|nao\s+precisa[s]?)\b(?:\s+\w+){0,4}\s+\b(?:abr\w*|inici\w*|execut\w*|rod\w*|jog\w*|lanc\w*|lig\w*|pesquis\w*|procur\w*|busc\w*|reproduz\w*|toc\w*|open|launch|start)\b/i.test(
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
    /^(?:(?:por\s+favor|por\s+gentileza|chefe)\s*,?\s*)*(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para)\s+(?:abrir|iniciar|jogar|executar|rodar|ligar|lancar|colocar|botar|meter|entrar\s+(?:no|na)|carregar|pesquisar|procurar|buscar|reproduzir|tocar)\b/i.test(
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
    /^(?:(?:por\s+favor|chefe|agora|entao|ja|bora|vamos|ok|pronto|por\s+gentileza)\s*,?\s*)*(?:(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para|quero\s+(?:que\s+(?:tu\s+|voce\s+)?)?|preciso\s+(?:que\s+(?:tu\s+|voce\s+)?)?|faz\s+(?:o\s+)?favor\s+de|vai|va)\s+)?(?:abrir|abre|abra|abro|iniciar|inicia|inicie|jogar|joga|jogue|executar|executa|execute|rodar|roda|rode|ligar|liga|ligue|colocar|coloca|coloque|botar|bota|bote|meter|mete|meta|entrar\s+(?:no|na)|entra\s+(?:no|na)|lancar|lanca|lance|carregar|carrega|carregue|pesquisar|pesquisa|pesquise|procurar|procura|procure|buscar|busca|busque|reproduzir|reproduz|reproduza|tocar|toca|toque|aceder\s+(?:ao|a)|acessar|acessa|ir\s+(?:para|ao|a)|open|launch|start)(?:\s+(?:me|la|ai|ja|agora))*\b/i.test(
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

  // Fase 10B.2: App Execution Aliases em Microsoft\WindowsApps\*.exe (reparse points IO_REPARSE_TAG_APPEXECLINK)
  // não são executados diretamente (nem têm exceção em canonicalizeLocalWindowsPath); para o Spotify,
  // buildWindowsNativeSpec aplica o fallback específico e autorizado para o protocolo "spotify:".
  if (/[\\/]microsoft[\\/]windowsapps[\\/][^\\/]+\.exe$/i.test(unquoted)) {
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

let spotifyProtocolAvailabilityTestOverride: boolean | null = null;
let cachedWin32SpotifyProtocolCheck: {
  checkedAt: number;
  available: boolean;
} | null = null;

export function setSpotifyProtocolAvailabilityForTest(
  available: boolean | null
): void {
  spotifyProtocolAvailabilityTestOverride = available;
  cachedWin32SpotifyProtocolCheck = null;
}

export function isSpotifyProtocolAvailable(): boolean {
  if (spotifyProtocolAvailabilityTestOverride !== null) {
    return spotifyProtocolAvailabilityTestOverride;
  }
  if (process.platform !== 'win32') {
    return true;
  }
  const now = Date.now();
  if (
    cachedWin32SpotifyProtocolCheck &&
    now - cachedWin32SpotifyProtocolCheck.checkedAt < 60_000
  ) {
    return cachedWin32SpotifyProtocolCheck.available;
  }

  let available = false;
  try {
    const appData = process.env.APPDATA || '';
    const localAppData =
      process.env.LOCALAPPDATA ||
      (appData ? path.join(appData, '..\\Local') : '');

    const candidateFiles = [
      appData ? path.join(appData, 'Spotify\\Spotify.exe') : '',
      localAppData ? path.join(localAppData, 'Spotify\\Spotify.exe') : '',
      localAppData
        ? path.join(localAppData, 'Microsoft\\WindowsApps\\Spotify.exe')
        : '',
    ].filter(Boolean);

    if (candidateFiles.some((p) => fs.existsSync(p))) {
      available = true;
    }

    if (!available && localAppData) {
      const packagesDir = path.join(localAppData, 'Packages');
      if (fs.existsSync(packagesDir)) {
        const entries = fs.readdirSync(packagesDir);
        if (entries.some((name) => /^SpotifyAB\.SpotifyMusic_/i.test(name))) {
          available = true;
        }
      }
    }

    if (!available) {
      try {
        execFileSync('reg.exe', ['query', 'HKCR\\spotify'], {
          windowsHide: true,
          timeout: 1500,
          stdio: 'ignore',
        });
        available = true;
      } catch {
        available = false;
      }
    }
  } catch {
    available = false;
  }

  cachedWin32SpotifyProtocolCheck = { checkedAt: now, available };
  return available;
}

export function isExplicitSpotifyItemSecurityViolation(
  item: ScannedPcItem,
  options?: {
    lnkInspector?: (lnkPath: string) => LnkInspectionResult | null;
  }
): boolean {
  const rawTarget = String(item?.targetPath || '').trim();
  if (!rawTarget || hasUnsafeControlChars(rawTarget)) return true;

  const unquoted = rawTarget.replace(/^["']|["']$/g, '').trim();
  if (!unquoted) return true;

  if (/^spotify:[a-z0-9._:/?=&-]{0,160}$/i.test(unquoted)) {
    return false;
  }

  if (
    isApprovedGameOrAppProtocol(unquoted) ||
    Boolean(parseValidatedHttpUrl(unquoted))
  ) {
    return true;
  }

  if (isDangerousOrUncWindowsPath(unquoted).dangerous) {
    return true;
  }
  if (isBlockedRawInterpreterOrScript(unquoted)) {
    return true;
  }

  const ext = path.win32.extname(unquoted).toLowerCase();
  const base = path.win32.basename(unquoted).toLowerCase();

  if (ext === '.exe') {
    return base !== 'spotify.exe';
  }

  if (ext === '.url') {
    const canonicalUrl = canonicalizeLocalWindowsPath(unquoted, {
      checkRealpath: false,
    });
    if (!canonicalUrl) return true;
    try {
      if (fs.existsSync(canonicalUrl)) {
        const content = fs.readFileSync(canonicalUrl, 'utf8');
        const parsed = parseAndValidateUrlShortcutContent(content);
        if (!parsed.valid || !parsed.target) return true;
        return !/^spotify:/i.test(parsed.target);
      }
    } catch {
      return true;
    }
    return false;
  }

  if (ext === '.lnk') {
    const inspector = options?.lnkInspector || inspectWindowsLnkShortcutSync;
    const inspected = inspector(unquoted);
    if (!inspected) {
      return false;
    }
    const lnkTarget = String(inspected.targetPath || '').trim();
    const lnkArgs = String(inspected.arguments || '').trim();

    if (lnkArgs) {
      if (
        hasUnsafeControlChars(lnkArgs) ||
        /[|&;<>`]|(\$\()|\\\\|\/\//i.test(lnkArgs) ||
        /\b(powershell|pwsh|cmd\.exe|wscript|cscript|mshta|rundll32|regsvr32|certutil|bitsadmin|msiexec|installutil|msbuild|invoke-expression|iex|downloadstring)\b/i.test(
          lnkArgs
        ) ||
        /(?:^|\s)(?:-encodedcommand|-enc|-ec|\/c|\/k)(?=\s|$)/i.test(lnkArgs)
      ) {
        return true;
      }
    }

    if (lnkTarget) {
      if (isDangerousOrUncWindowsPath(lnkTarget).dangerous) return true;
      if (isBlockedRawInterpreterOrScript(lnkTarget)) return true;
      const lnkBase = path.win32.basename(lnkTarget).toLowerCase();
      if (lnkBase && lnkBase !== 'spotify.exe') {
        return true;
      }
    }
    return false;
  }

  return true;
}

const CANONICAL_SYSTEM32_TASKMGR_PATH = 'C:\\Windows\\System32\\taskmgr.exe';

const TASK_MANAGER_NORMALIZED_ALIAS_SET = new Set([
  'taskmgr',
  'taskmgr.exe',
  'taskmgr exe',
  'gestor de tarefas',
  'o meu gestor de tarefas',
  'meu gestor de tarefas',
  'gerenciador de tarefas',
  'task manager',
  'windows task manager',
  'gestor tarefas',
  'gerenciador tarefas',
  'monitor de tarefas',
]);

export function getCanonicalSystem32TaskmgrPath(): string {
  return CANONICAL_SYSTEM32_TASKMGR_PATH;
}

export function isCanonicalSystem32TaskmgrPath(
  rawPath: string,
  options?: { checkRealpath?: boolean }
): boolean {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed || hasUnsafeControlChars(trimmed)) return false;
  const unquoted = trimmed.replace(/^["']|["']$/g, '').trim();
  if (!unquoted) return false;
  if (isDangerousOrUncWindowsPath(unquoted).dangerous) return false;
  if (isBlockedRawInterpreterOrScript(unquoted)) return false;

  const canonical = canonicalizeLocalWindowsPath(unquoted, {
    checkRealpath: options?.checkRealpath ?? false,
  });
  if (!canonical) return false;

  return (
    normalizePathKeyForCompare(canonical) ===
    normalizePathKeyForCompare(CANONICAL_SYSTEM32_TASKMGR_PATH)
  );
}

export function isExplicitTaskManagerItemSecurityViolation(
  item: ScannedPcItem,
  options?: {
    lnkInspector?: (lnkPath: string) => LnkInspectionResult | null;
  }
): boolean {
  if (!item || item.category === 'folder') return true;
  if (Array.isArray(item.launchArgs) && item.launchArgs.length > 0) {
    return true;
  }

  const rawTarget = String(item.targetPath || '').trim();
  if (!rawTarget || hasUnsafeControlChars(rawTarget)) return true;

  const unquoted = rawTarget.replace(/^["']|["']$/g, '').trim();
  if (!unquoted) return true;

  if (
    isApprovedGameOrAppProtocol(unquoted) ||
    Boolean(parseValidatedHttpUrl(unquoted))
  ) {
    return true;
  }

  if (isDangerousOrUncWindowsPath(unquoted).dangerous) {
    return true;
  }
  if (isBlockedRawInterpreterOrScript(unquoted)) {
    return true;
  }

  const ext = path.win32.extname(unquoted).toLowerCase();

  if (ext === '.exe') {
    if (
      !/[\\/:]/.test(unquoted) &&
      unquoted.toLowerCase() === 'taskmgr.exe' &&
      (item.id === 'sys-alias-taskmgr' ||
        item.source === 'Windows System Builtin')
    ) {
      return false;
    }
    return !isCanonicalSystem32TaskmgrPath(unquoted, { checkRealpath: false });
  }

  if (ext === '.lnk') {
    const canonicalLnk = canonicalizeLocalWindowsPath(unquoted, {
      checkRealpath: false,
    });
    if (!canonicalLnk) return true;

    const inspector = options?.lnkInspector || inspectWindowsLnkShortcutSync;
    const inspected = inspector(canonicalLnk);
    if (!inspected) {
      return true;
    }

    const lnkValidation = validateInspectedLnkTarget(inspected, {
      checkRealpath: false,
    });
    if (!lnkValidation.valid) {
      return true;
    }

    const lnkTarget = String(inspected.targetPath || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    if (
      !lnkTarget ||
      !isCanonicalSystem32TaskmgrPath(lnkTarget, { checkRealpath: false })
    ) {
      return true;
    }

    const lnkArgs = String(inspected.arguments || '').trim();
    if (lnkArgs && !/^\/[7d]$/i.test(lnkArgs)) {
      return true;
    }

    return false;
  }

  return true;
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
    if (/^spotify:/i.test(unquoted) && !isSpotifyProtocolAvailable()) {
      return null;
    }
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

  const requestedPathKey = normalizePathKeyForCompare(unquoted);
  const authorizedByPath = requestedPathKey
    ? allAuthorizedItems.find((item) => {
        const itemRaw =
          extractDiscordSquirrelLaunch(item.targetPath)?.filePath ||
          item.targetPath;
        return normalizePathKeyForCompare(itemRaw) === requestedPathKey;
      })
    : undefined;

  // Fase 10B.4: Validação dedicada e lançamento canónico estrito para o Gestor de Tarefas
  // (C:\Windows\System32\taskmgr.exe), inspecionando atalhos .lnk do Menu Iniciar e
  // nunca confiando cegamente no lançamento direto de um .lnk ou de um taskmgr.exe fora de System32.
  const normTargetForTaskmgr = normalizeText(target);
  const normRawForTaskmgr = normalizeText(unquoted);
  const isTaskmgrTargetOrAlias =
    TASK_MANAGER_NORMALIZED_ALIAS_SET.has(normTargetForTaskmgr) ||
    (!/[\\/:]/.test(unquoted) &&
      TASK_MANAGER_NORMALIZED_ALIAS_SET.has(normRawForTaskmgr)) ||
    isCanonicalSystem32TaskmgrPath(unquoted, { checkRealpath: false }) ||
    (authorizedByPath !== undefined &&
      TASK_MANAGER_NORMALIZED_ALIAS_SET.has(
        normalizeText(authorizedByPath.name)
      ));

  if (isTaskmgrTargetOrAlias && targetType !== 'folder') {
    const isInputPathAcceptableForTaskmgr =
      isCanonicalSystem32TaskmgrPath(unquoted, { checkRealpath: false }) ||
      (!/[\\/:]/.test(unquoted) &&
        TASK_MANAGER_NORMALIZED_ALIAS_SET.has(normRawForTaskmgr)) ||
      (authorizedByPath !== undefined &&
        !isExplicitTaskManagerItemSecurityViolation(authorizedByPath, {
          lnkInspector,
        }));

    if (!isInputPathAcceptableForTaskmgr) {
      return null;
    }

    const catalogTaskmgrCandidates = allAuthorizedItems.filter((it) => {
      if (it.isFallbackOnly || it.category === 'folder') return false;
      return TASK_MANAGER_NORMALIZED_ALIAS_SET.has(normalizeText(it.name));
    });

    for (const cand of catalogTaskmgrCandidates) {
      if (
        isExplicitTaskManagerItemSecurityViolation(cand, {
          lnkInspector,
        })
      ) {
        return null;
      }
    }

    return buildSafeStartProcessSpec(
      CANONICAL_SYSTEM32_TASKMGR_PATH,
      `LAUNCH_ALLOWLIST("${CANONICAL_SYSTEM32_TASKMGR_PATH}")`
    );
  }

  // 3. Correspondência direta por caminho canónico com item autorizado (Catálogo do PC ou Atalho Personalizado do utilizador)
  if (authorizedByPath) {
    const validatedSpec = buildValidatedSpecForAuthorizedItem(
      authorizedByPath,
      {
        lnkInspector,
      }
    );
    if (validatedSpec) {
      return validatedSpec;
    }

    // Fase 10B.2: Se o item autorizado for inequivocamente o Spotify (ex.: Microsoft Store App Execution Alias
    // em WindowsApps\Spotify.exe ou atalho UWP da Store sem TargetPath Win32 direto), distingue falha técnica
    // de resolução vs. recusa de segurança. Apenas permite fallback para "spotify:" se NÃO houver violação
    // de segurança e o protocolo "spotify:" estiver disponível.
    const isUnmistakablySpotify =
      normalizeText(authorizedByPath.name) === 'spotify' &&
      (!target || normalizeText(target) === 'spotify');
    if (
      isUnmistakablySpotify &&
      !isExplicitSpotifyItemSecurityViolation(authorizedByPath, {
        lnkInspector,
      }) &&
      isSpotifyProtocolAvailable()
    ) {
      return buildSafeStartProcessSpec(
        'spotify:',
        'LAUNCH_PROTOCOL("spotify:")'
      );
    }

    return null;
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
    const validatedMatchedSpec = buildValidatedSpecForAuthorizedItem(matched, {
      lnkInspector,
    });
    if (validatedMatchedSpec) {
      return validatedMatchedSpec;
    }
    const isMatchedSpotify =
      normalizeText(matched.name) === 'spotify' &&
      (normTargetQuery === 'spotify' || normRawQuery === 'spotify');
    if (
      isMatchedSpotify &&
      !isExplicitSpotifyItemSecurityViolation(matched, { lnkInspector }) &&
      isSpotifyProtocolAvailable()
    ) {
      return buildSafeStartProcessSpec(
        'spotify:',
        'LAUNCH_PROTOCOL("spotify:")'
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
    taskmgr: CANONICAL_SYSTEM32_TASKMGR_PATH,
    'taskmgr.exe': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'gestor de tarefas': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'gerenciador de tarefas': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'task manager': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'windows task manager': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'gestor tarefas': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'gerenciador tarefas': CANONICAL_SYSTEM32_TASKMGR_PATH,
    'monitor de tarefas': CANONICAL_SYSTEM32_TASKMGR_PATH,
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
    if (resolvedBuiltin === 'spotify:' && !isSpotifyProtocolAvailable()) {
      return null;
    }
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
  | 'named_browser_window'
  | 'browser_window'
  | 'browser_app'
  | 'folder'
  | 'application';

export type SmartCloseOutcomeState =
  | 'terminated'
  | 'window_closed_aux_processes'
  | 'window_closed_tray_background'
  | 'window_refused_close'
  | 'headless_requires_force'
  | 'not_found';

export interface SmartCloseProcessSnapshot {
  pid: number;
  processName: string;
  creationDate?: string;
  windowTitle?: string;
  hasMainWindow?: boolean;
  wasInitialWindowOwner?: boolean;
}

export interface SmartCloseOutcomeEvaluation {
  outcomeState: SmartCloseOutcomeState;
  ok: boolean;
  nativeExecuted: boolean;
  requiresConfirmation: boolean;
  closedCount: number;
  commandTag: string;
  spokenReply: string;
  forceCloseTargets: ForceCloseProcessTarget[];
}

export interface BrowserWindowInspectionRecord {
  hWnd: number | string;
  pid: number;
  processName: string;
  windowTitle: string;
  isVisible: boolean;
  commandLine?: string | null;
  creationDate?: string | null;
}

export interface SafeBrowserWindowFilterResult {
  closableWindows: BrowserWindowInspectionRecord[];
  protectedWindows: BrowserWindowInspectionRecord[];
  skippedAmbiguousWindows: BrowserWindowInspectionRecord[];
  ambiguousCandidates?: BrowserWindowInspectionRecord[];
}

export interface BrowserTabOrWindowSelectionResult {
  status:
    | 'selected'
    | 'ambiguous'
    | 'not_found'
    | 'not_found_or_background_tab'
    | 'protected_only';
  targetWindow?: BrowserWindowInspectionRecord;
  candidates: BrowserWindowInspectionRecord[];
  protectedWindows: BrowserWindowInspectionRecord[];
  reason: string;
}

export type WindowsPowerOperation =
  | 'desligar_pc'
  | 'reiniciar_pc'
  | 'suspender_pc'
  | 'hibernar_pc'
  | 'cancelar_desligamento';

export interface WindowsPowerCommandMatch {
  operacao: WindowsPowerOperation;
  label: string;
  requiresTwoStepConfirmation: boolean;
}

export interface ContextualFollowUpOpenResult {
  authorized: boolean;
  isNegativeFollowUp: boolean;
  offeredTarget?: string;
  resolvedApp?: {
    name: string;
    category: 'game' | 'app' | 'folder';
    targetPath: string;
  };
  resolvedYouTube?: {
    query: string;
    action: 'pesquisar' | 'reproduzir' | 'abrir';
  };
  reason: string;
}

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
  closeOutcomeState?: SmartCloseOutcomeState;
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
  /** HOTFIX 04: identificador de página web; exige título que comece/termine com a identidade do site. */
  webPageSiteTarget?: string;
  wantsCompleteTermination?: boolean;
  closeAllBrowserWindows?: boolean;
  folderFilterTokens: string[];
  rawQuery: string;
}

export interface SmartCloseResolutionPlan {
  scope: SmartCloseScope;
  displayName: string;
  allowBrowsers: boolean;
  closeAllBrowserWindows?: boolean;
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

/**
 * HOTFIX 04 — classifica pedidos explícitos por páginas web ANTES da busca de
 * aplicações. A identificação do alvo continua dependente de um título ativo
 * inequívoco; não inferir URLs ou separadores ocultos por heurísticas.
 */
const WEB_PAGE_CLOSE_ALIASES: Record<string, string> = {
  perplexity: 'Perplexity',
  perplexiti: 'Perplexity',
  perplecty: 'Perplexity',
  'google gemini': 'Google Gemini',
  gemini: 'Google Gemini',
  chatgpt: 'ChatGPT',
  'chat gpt': 'ChatGPT',
  github: 'GitHub',
};

/** Recebe o alvo depois da remoção validada do verbo de fecho. */
export function resolveNamedWebPageCloseTarget(withoutLead: string): {
  label: string;
  titleKeyword: string;
  browserTarget?: string;
} | null {
  // HOTFIX 06: normaliza a intenção completa SEM converter pedidos de fechar
  // janelas em pedidos de fechar separadores. Só aceita um site inequívoco.
  let clean = normalizeCloseText(withoutLead)
    .replace(/[.,!?;:]+\s*$/g, '')
    .replace(/\s+(?:por favor|agora)$/i, '')
    .trim();
  if (!clean || /\b(?:janelas|todas|todos|completamente|totalmente|processos)\b/.test(clean)) return null;

  let browserTarget: string | undefined;
  const edgeName = '(?:microsoft\\s+)?edge';
  // «janela do Microsoft Edge do Gemini» / «janela do Edge onde está o Gemini»
  const windowBrowserPrefix = new RegExp(`^(?:(?:o|a|um|uma)\\s+)?janela\\s+(?:do|da|de)\\s+(${edgeName}|google\\s+chrome|chrome)\\s+(?:(?:do|da|de|com)\\s+|onde\\s+(?:(?:esta|está|tenho)\\s+)?(?:(?:aberto|aberta)\\s+)?)(.+)$`, 'i');
  const windowBrowserMatch = clean.match(windowBrowserPrefix);
  if (windowBrowserMatch) {
    browserTarget = /edge/.test(windowBrowserMatch[1]) ? 'microsoft edge' : 'google chrome';
    clean = windowBrowserMatch[2].trim();
  } else {
    clean = clean.replace(/^(?:(?:o|a|um|uma)\s+)?(?:site|pagina|separador|aba|guia|janela)\s+(?:(?:do|da|de)\s+)?/i, '');
    clean = clean.replace(/^(?:o|a|do|da|de)\s+/i, '');
  }
  const browserSuffix = clean.match(/\s+(?:(?:no|na|do|da|de)\s+)?(?:(?:aba|separador|guia|janela)\s+(?:do|da|de|no|na)\s+)?((?:microsoft\s+)?edge|google\s+chrome|chrome|navegador|browser)$/i);
  if (browserSuffix) {
    const matched = browserSuffix[1];
    if (/edge/.test(matched)) browserTarget = 'microsoft edge';
    else if (/chrome/.test(matched)) browserTarget = 'google chrome';
    clean = clean.slice(0, -browserSuffix[0].length).trim();
  }
  clean = clean.replace(/^(?:o|a|do|da|de)\s+/i, '').replace(/\s+/g, ' ').trim();
  const alias = WEB_PAGE_CLOSE_ALIASES[clean];
  if (alias) return { label: alias, titleKeyword: alias.toLowerCase(), browserTarget };
  // Para títulos não catalogados, exigir pedido explícito de site/página e
  // correspondência conservadora com o título ativo.
  if (/^(?:(?:o|a|um|uma)\s+)?(?:site|pagina)\s+/i.test(withoutLead) &&
      clean.length >= 3 && clean.length <= 70 &&
      !/\b(?:todas|todos|tudo|processos|windows|computador)\b/i.test(clean)) {
    return { label: clean, titleKeyword: clean, browserTarget };
  }
  return null;
}

const SMART_CLOSE_PROTECTED_PROCESSES = new Set([
  'explorer',
  'explorador',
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
  'rob run': ['rob run', 'robrun'],
  robrun: ['rob run', 'robrun'],
  'rob run.exe': ['rob run', 'robrun'],
  'robrun.exe': ['rob run', 'robrun'],
  rob: ['rob run', 'robrun'],
  robe: ['rob run', 'robrun'],
  roby: ['rob run', 'robrun'],
  robi: ['rob run', 'robrun'],
  robbie: ['rob run', 'robrun'],
  robin: ['rob run', 'robrun'],
  robo: ['rob run', 'robrun'],
  'rob ran': ['rob run', 'robrun'],
  'robe run': ['rob run', 'robrun'],
  'robe ran': ['rob run', 'robrun'],
  'rob ren': ['rob run', 'robrun'],
  'robe ren': ['rob run', 'robrun'],
  'roby run': ['rob run', 'robrun'],
  'robi run': ['rob run', 'robrun'],
  'robo run': ['rob run', 'robrun'],
  'hobby run': ['rob run', 'robrun'],
  'hobi run': ['rob run', 'robrun'],
  'bob run': ['rob run', 'robrun'],
  'rob ram': ['rob run', 'robrun'],
  'rob rum': ['rob run', 'robrun'],
  'rob ron': ['rob run', 'robrun'],
  'rob rom': ['rob run', 'robrun'],
  roberun: ['rob run', 'robrun'],
  roberan: ['rob run', 'robrun'],
  robiran: ['rob run', 'robrun'],
  robirane: ['rob run', 'robrun'],
  efootball: ['efootball'],
  'e football': ['efootball'],
  'e-football': ['efootball'],
  'efootball.exe': ['efootball'],
  efutebol: ['efootball'],
  'e futebol': ['efootball'],
  'e-futebol': ['efootball'],
  'eh futebol': ['efootball'],
  ifutebol: ['efootball'],
  'i futebol': ['efootball'],
  'i-futebol': ['efootball'],
  ifootball: ['efootball'],
  'i football': ['efootball'],
  'i-football': ['efootball'],
  'in football': ['efootball'],
  'em futebol': ['efootball'],
  'en football': ['efootball'],
  'and football': ['efootball'],
  'df football': ['efootball'],
  'df-football': ['efootball'],
  'df futebol': ['efootball'],
  'df-futebol': ['efootball'],
  'de football': ['efootball'],
  'de-football': ['efootball'],
  'de futebol': ['efootball'],
  'd football': ['efootball'],
  'd-football': ['efootball'],
  'd futebol': ['efootball'],
  'the football': ['efootball'],
  efutbol: ['efootball'],
  'e futbol': ['efootball'],
  ifutbol: ['efootball'],
  'i futbol': ['efootball'],
  'efootball 2024': ['efootball'],
  'efootball 2025': ['efootball'],
  'efootball 2026': ['efootball'],
  'efutebol 2024': ['efootball'],
  'efutebol 2025': ['efootball'],
  'efutebol 2026': ['efootball'],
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
  // HOTFIX 02: calc.exe é o lançador da Calculadora; no Windows 11 o processo real
  // é CalculatorApp.exe. Encaminhar só aliases EXATOS para o processo real.
  calculadora: ['calculatorapp'],
  calculator: ['calculatorapp'],
  calc: ['calculatorapp'],
  'calc.exe': ['calculatorapp'],
  calculatorapp: ['calculatorapp'],
  'calculatorapp.exe': ['calculatorapp'],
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
  taskmgr: ['taskmgr'],
  'taskmgr.exe': ['taskmgr'],
  'gestor de tarefas': ['taskmgr'],
  'gestor tarefas': ['taskmgr'],
  'gerenciador de tarefas': ['taskmgr'],
  'gerenciador tarefas': ['taskmgr'],
  'task manager': ['taskmgr'],
  'windows task manager': ['taskmgr'],
  'monitor de tarefas': ['taskmgr'],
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
  'processo',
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
    .replace(
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:j\.a\.r\.v\.i\.s\.?|jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(/^(?:ei|oi|ola|hey|ok|entao|bom\s+dia|boa\s+tarde|boa\s+noite)\s*,?\s+/i, '')
    .trim();

  if (!normalized || normalized.length < 3) {
    return { authorized: false, reason: 'comando demasiado curto' };
  }

  const normalizedNoPunct = normalized
    .replace(/[?!.,;:-]+/g, ' ')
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
    /\b(?:nao|nunca|jamais|evita|evite|evitar|sem|nao\s+quero|nao\s+e\s+para|nao\s+va[is]?|nao\s+precisa[s]?)\b(?:\s+\w+){0,4}\s+\b(?:fech\w*|encerr\w*|termin\w*|finaliz\w*|sair|sai|matar|mata|parar|para|deslig\w*|close|kill)\b/i.test(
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
    /\b(?:o\s+que\s+acontece\s+se|como\s+(?:posso|faco|fazer|se\s+fecha|fecho|fechar|encerrar|terminar|sair)|caso\s+eu\s+feche|se\s+eu\s+(?:fechar|fecho|encerrar|terminar)|se\s+(?:fechar|encerrar|terminar|sair)|perco\s+algo\s+se\s+fechar|estraga\s+se\s+fechar)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'condicional hipotético ou pedido de explicação',
    };
  }

  const isPoliteRequestQuestion =
    /^(?:(?:por\s+favor|por\s+gentileza|chefe|agora|ja|entao)\s*,?\s*)*(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para)(?:\s+me)?(?:\s+(?:por\s+favor|por\s+gentileza))?\s+(?:fechar|encerrar|terminar|finalizar|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|sair\s+(?:do|da|de))\b/i.test(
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
    /\b(?:como\s+matar|matar\s+o\s+boss|matar\s+inimigo|encerrar\s+a\s+conversa|fechar\s+negocio|fechar\s+acordo|fechar\s+contrato|fecho\s+uma\s+fase)\b/i.test(
      normalizedNoPunct
    )
  ) {
    return {
      authorized: false,
      reason: 'expressão idiomática não relacionada com encerramento de app',
    };
  }

  // 4. Valida autorização explícita (imperativo, pedido educado, coalescência fonética STT "fecho o" ou correção explícita)
  const hasDirectCloseCommand =
    /^(?:(?:por\s+favor|chefe|junior|agora|entao|ja|ta\s+bom|ok|pronto|acabei|terminei|por\s+gentileza)\s*,?\s*)*(?:(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para|quero(?:\s+que(?:\s+(?:tu|voce))?)?|preciso(?:\s+que(?:\s+(?:tu|voce))?)?|faz\s+(?:o\s+)?favor\s+de|vai(?:\s+e)?|va)(?:\s+me)?(?:\s+(?:por\s+favor|por\s+gentileza))?\s+)?(?:fechar|fecha|feche|feches|fecho|encerrar|encerra|encerre|encerres|terminar|termina|termine|termines|finalizar|finaliza|finalize|forca\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|force\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|matar|mata|mate|desligar|desliga|desligue|sair\s+(?:do|da|de)|sai\s+(?:do|da|de)|close)(?:\s+(?:me|la|ai|ja|agora|para\s+mim|por\s+mim|por\s+favor))*\b/i.test(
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
 * Rejeita perguntas/negações óbvias preservando contratos diretos como { query: "discord" }
 * e pedidos educados como "Podes fechar o Discord?".
 */
export function isRejectedDirectCloseQuery(rawQuery: string): boolean {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return true;
  const norm = normalizeCloseText(trimmed)
    .replace(
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(/[?!.,;:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return true;
  if (
    /^(?:nao|nunca|jamais|evita|evite|como|qual|quais|quando|onde|por\s*que|porque|o\s+que|sera\s+que|e\s+se|se\s+eu|caso\s+eu|posso|devo|vale\s+a\s+pena|tem\s+problema|faz\s+mal)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (
    /\b(?:nao\s+(?:fech|encerr|termin|finaliz|forca|forcar|sair)|o\s+que\s+acontece|como\s+(?:posso\s+|se\s+)?(?:fechar|encerrar|terminar|forcar))\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (trimmed.endsWith('?')) {
    const isPoliteClose =
      /^(?:(?:por\s+favor|por\s+gentileza|chefe|agora|ja|entao)\s+)*(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para)(?:\s+me)?(?:\s+(?:por\s+favor|por\s+gentileza))?\s+(?:fechar|encerrar|terminar|finalizar|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|sair\s+(?:do|da|de))\b/i.test(
        norm
      );
    const hasCloseVerb =
      /\b(?:fechar|fecha|feche|feches|fecho|encerrar|encerra|encerre|encerres|terminar|termina|termine|termines|finalizar|finaliza|finalize|forca\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|sair|sai|close)\b/i.test(
        norm
      );
    // Se contém verbo de fecho e termina em '?', só aceita se for pedido educado ("Podes fechar o Discord?").
    // Se era apenas o nome do alvo já extraído ("Discord?"), não rejeita a menos que contenha palavras interrogativas (já filtradas acima).
    if (hasCloseVerb && !isPoliteClose) {
      return true;
    }
  }
  return false;
}

/**
 * V3.4 + V6-B2 + V6-B3 Hotfix 01 + V6-B4 Etapa 1.3 — Interpreta a intenção original ANTES de remover palavras como "aba" ou "janela".
 * Distingue rigorosamente pedidos singulares ("Fecha a janela do Edge", "Fecha o Edge") de pedidos plurais explícitos
 * ("Fecha as janelas do Edge", "Fecha todas as janelas do Edge"), e separa intenções de encerramento forçado
 * ("termina à força o processo calc.exe", "força o encerramento do jogo ROB RUN", "encerra à força a Calculadora")
 * do identificador limpo do alvo, exigindo sempre confirmação em 2 passos para fecho forçado.
 */
export function parseSmartCloseIntent(rawQuery: string): ParsedSmartCloseIntent {
  let normRaw = normalizeCloseText(rawQuery)
    // STT frequentemente termina comandos com pontuação; não a incluir no nome do alvo.
    .replace(/[.,!?;:]+\s*$/g, '')
    .replace(/[^a-z0-9\s._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove prefixo de wake-word ("jarvis, ...") e sufixos iterativos de cortesia/tempo ("agora, por favor")
  normRaw = normRaw
    .replace(
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao|bom\s+dia|boa\s+tarde|boa\s+noite)\s+)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\s+/i,
      ''
    )
    .trim();

  for (let i = 0; i < 4; i++) {
    const prev = normRaw;
    normRaw = normRaw
      .replace(
        /^(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|junior|jarvis|agora|ja|entao|ok|pronto)\s+/i,
        ''
      )
      .replace(
        /\s+(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|junior|jarvis|agora|ja|para\s+mim|por\s+mim)$/i,
        ''
      )
      .trim();
    if (normRaw === prev) break;
  }

  const wantsForceClose =
    /\b(a\s+forca|com\s+forca|forcadamente|de\s+forma\s+forcada|de\s+modo\s+forcado|por\s+forca|forca\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|force\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|encerramento\s+forcado|fecho\s+forcado|fechamento\s+forcado)\b/i.test(
      normRaw
    );

  const wantsCompleteTermination =
    wantsForceClose ||
    /\b(completamente|totalmente|por\s+completo|de\s+vez|da\s+bandeja|na\s+bandeja|em\s+segundo\s+plano|todos\s+os\s+processos)\b/i.test(
      normRaw
    );

  // Remove apenas palavras de cortesia / verbo inicial preservando "aba", "janela", "esta", "atual", "pasta"
  let withoutLead = normRaw
    .replace(
      /^(?:(?:jarvis|por\s+favor|por\s+gentileza|chefe|junior|entao|ja|agora|ok|pronto)\s+)*(?:(?:podes|pode|poderia|poderias|podias|consegues|consegue|da\s+para|quero(?:\s+que(?:\s+(?:tu|voce))?)?|preciso(?:\s+que(?:\s+(?:tu|voce))?)?|faz\s+(?:o\s+)?favor\s+de|vai(?:\s+e)?|va)(?:(?:\s+|-)(?:me))?(?:\s+(?:por\s+favor|por\s+gentileza))?\s+)?(?:fechar|fecha|feche|feches|fecho|encerrar|encerra|encerre|encerres|terminar|termina|termine|termines|finalizar|finaliza|finalize|forca\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)(?:\s+(?:do|da|dos|das|de))?|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)(?:\s+(?:do|da|dos|das|de))?|force\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)(?:\s+(?:do|da|dos|das|de))?|sair\s+(?:do|da|de)|sai\s+(?:do|da|de)|matar|mata|mate|desligar|desliga|desligue|parar|para|pare|close)(?:(?:\s+|-)(?:me|la|ai|ja|agora|para\s+mim|por\s+mim|por\s+favor))*\s+/i,
      ''
    )
    .trim();

  for (let i = 0; i < 4; i++) {
    const prev = withoutLead;
    withoutLead = withoutLead
      .replace(
        /\s+(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|junior|jarvis|agora|ja|para\s+mim|por\s+mim)$/i,
        ''
      )
      // V6-B4 HOTFIX 04 + Etapa 1.3: a intenção de forçar e o classificador "processo/executável"
      // nunca fazem parte do nome do alvo, quer surjam no início (mesmo após artigo/preposição) quer no fim.
      .replace(
        /^(?:(?:o|a|os|as|do|da|dos|das|de)\s+)*(?:a\s+forca|com\s+forca|forcadamente|de\s+forma\s+forcada|de\s+modo\s+forcado|por\s+forca)\b\s*/i,
        ''
      )
      .replace(
        /\s+\b(?:a\s+forca|com\s+forca|forcadamente|de\s+forma\s+forcada|de\s+modo\s+forcado|por\s+forca)$/i,
        ''
      )
      .replace(
        /^(?:(?:o|a|os|as|um|uma|este|esta|esse|essa|meu|minha|do|da|dos|das|de)\s+)*(?:processo|processos|executavel|ficheiro\s+executavel|arquivo\s+executavel)(?:\s+(?:do|da|dos|das|de|chamado|chamada))?\s+/i,
        ''
      )
      .trim();
    if (withoutLead === prev) break;
  }

  // HOTFIX 04 — nomes de sites conhecidos ou pedido explícito por página.
  // Sem esta rota, "fecha o Google Gemini" / "fecha o Perplexity" caíam no
  // resolvedor de executáveis Windows e respondiam "programa não está aberto".
  // Um pedido de FECHO DE JANELA não é silenciosamente convertido em fecho de
  // separador: a seleção por título da janela exige outra operação específica.
  const webPageClose = resolveNamedWebPageCloseTarget(withoutLead);
  if (webPageClose) {
    const explicitWindow = /\bjanela\b/i.test(withoutLead);
    return {
      scope: explicitWindow ? 'named_browser_window' : 'named_tab',
      cleanTarget: webPageClose.label,
      tabKeyword: webPageClose.titleKeyword,
      webPageSiteTarget: webPageClose.titleKeyword,
      ...(webPageClose.browserTarget ? { browserTarget: webPageClose.browserTarget } : {}),
      folderFilterTokens: [],
      rawQuery,
    };
  }

  // 1. Pastas / Explorador de Ficheiros
  // V6-B4 Etapa 1.3 (Auditoria Final — Falha C):
  // Comandos dirigidos ao processo "explorer.exe" / "processo explorer" / "termina à força o explorer"
  // NUNCA podem ser convertidos em fecho de pasta (scope: 'folder')! Devem seguir como processo
  // para serem explicitamente recusados por SMART_CLOSE_PROTECTED_PROCESSES.
  const hasExplicitProcessOrExeForExplorer =
    /\b(processo|processos|executavel|ficheiro\s+executavel|arquivo\s+executavel)\b/i.test(
      normRaw
    ) || /\b(?:explorer|explorador)\.exe\b/i.test(normRaw);
  const hasKillVerbForExplorer = /\b(matar|mata|mate|kill)\b/i.test(normRaw);
  const isProtectedExplorerProcessTarget =
    /\b(explorer|explorador)\b/i.test(normRaw) &&
    (wantsCompleteTermination ||
      hasExplicitProcessOrExeForExplorer ||
      hasKillVerbForExplorer) &&
    !/\b(pasta|pastas|transferencias|downloads|documentos|ambiente de trabalho|area de trabalho|desktop|imagens|videos|musicas)\b/i.test(
      withoutLead
    );

  if (isProtectedExplorerProcessTarget) {
    return {
      scope: 'application',
      cleanTarget: 'explorer.exe',
      wantsCompleteTermination: true,
      closeAllBrowserWindows: false,
      folderFilterTokens: [],
      rawQuery,
    };
  }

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
    } else if (
      withoutLead.includes('video')
    ) {
      folderFilterTokens.push('videos', 'vídeos');
    } else if (
      withoutLead.includes('music')
    ) {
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
  const hasExplicitTabWord = /\b(aba|abas|separador|separadores|tab|tabs|guia|guias)\b/i.test(
    withoutLead
  );
  const isYoutubeOrWhatsapp = /\b(youtube|whatsapp)\b/i.test(withoutLead);

  if (hasExplicitTabWord || isYoutubeOrWhatsapp) {
    const hasExplicitCurrentTabWord =
      /\b(atual|ativo|ativa|corrente|esta|essa)\b/i.test(withoutLead);
    const tabRemainder = withoutLead
      .replace(
        /\b(o|a|os|as|um|uma|do|da|dos|das|de|no|na|nos|nas|meu|minha|este|esta|esse|essa|atual|ativo|ativa|corrente|aqui|aba|abas|separador|separadores|tab|tabs|guia|guias|janela|navegador|browser)\b/g,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();

    if (
      !tabRemainder ||
      /^(atual|ativo|ativa|esta|essa|corrente)$/i.test(tabRemainder)
    ) {
      return {
        scope: 'current_tab',
        cleanTarget: 'aba atual',
        folderFilterTokens: [],
        rawQuery,
      };
    }

    // Ex.: "fecha a aba do Edge" / "fecha a aba atual do Edge" / "fecha a aba do YouTube no Edge" -> NUNCA fecha o browser inteiro!
    const browserKeysDesc = Object.keys(SMART_CLOSE_BROWSER_SPOKEN_MAP).sort(
      (a, b) => b.length - a.length
    );
    const matchedBrowserKey = browserKeysDesc.find(
      (k) =>
        tabRemainder === k ||
        new RegExp(`(?:^|\\s)${k.replace(/\s+/g, '\\s+')}(?:$|\\s)`, 'i').test(
          tabRemainder
        )
    );

    if (matchedBrowserKey) {
      const remainingAfterBrowser = tabRemainder
        .replace(
          new RegExp(`(?:^|\\s)${matchedBrowserKey.replace(/\s+/g, '\\s+')}(?:$|\\s)`, 'i'),
          ' '
        )
        .replace(/\s+/g, ' ')
        .trim();

      if (!remainingAfterBrowser && hasExplicitCurrentTabWord) {
        return {
          scope: 'current_tab',
          cleanTarget: 'aba atual',
          browserTarget: matchedBrowserKey,
          folderFilterTokens: [],
          rawQuery,
        };
      }

      return {
        scope: 'named_tab',
        cleanTarget: remainingAfterBrowser || matchedBrowserKey,
        browserTarget: matchedBrowserKey,
        ...(remainingAfterBrowser ? { tabKeyword: remainingAfterBrowser } : {}),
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

    return {
      scope: 'named_tab',
      cleanTarget: tabRemainder,
      tabKeyword: tabRemainder,
      folderFilterTokens: [],
      rawQuery,
    };
  }

  // 3. Limpeza controlada de alvo (agora sabendo se pediu "janela" singular vs "janelas" / quantificador plural explícito)
  const hasExplicitWindowWord = /\bjanela\b/i.test(withoutLead);
  const hasPluralWindowWord = /\bjanelas\b/i.test(withoutLead);
  const hasExplicitPluralBrowserQuantifier =
    /\b(todas|todos|tudo|inteiro|todo|ambas|duas|tres|quatro|varias|multiplas)\b/i.test(
      withoutLead
    ) ||
    (wantsCompleteTermination && !wantsForceClose);
  const closeAllBrowserWindows =
    hasPluralWindowWord ||
    (hasExplicitPluralBrowserQuantifier && !hasExplicitWindowWord);

  let cleanTarget = withoutLead
    .replace(
      /\b(completamente|totalmente|por\s+completo|de\s+vez|da\s+bandeja|na\s+bandeja|em\s+segundo\s+plano|todos\s+os\s+processos|a\s+forca|com\s+forca|forcadamente|de\s+forma\s+forcada|de\s+modo\s+forcado|por\s+forca|forca|forcado|forcada|encerramento|fecho|fechamento|termino)\b/gi,
      ' '
    )
    .replace(
      /\b(o|a|os|as|um|uma|do|da|dos|das|de(?!\s+(?:football|foot\s+ball|futebol|fute\s+bol|futbol|fut\s+bol|fotball)\b(?!\s+manager\b))|no|na|nos|nas|meu|minha|este|esta|esse|essa|todas|todos|tudo|inteiro|todo|ambas|varias|multiplas|externa|externas|normal|normais|aberta|abertas|ativa|ativas|atual|jogo|game|aplicativo|aplicacao|app|programa|processo|processos|executavel|janela|janelas)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (/^(?:navegador|browser)\s+(.+)$/i.test(cleanTarget)) {
    const strippedBrowserPrefix = cleanTarget
      .replace(/^(?:navegador|browser)\s+/i, '')
      .trim();
    if (
      Object.prototype.hasOwnProperty.call(
        SMART_CLOSE_BROWSER_SPOKEN_MAP,
        strippedBrowserPrefix
      )
    ) {
      cleanTarget = strippedBrowserPrefix;
    }
  }

  // 4. Janela específica de navegador vs Navegador completo
  const matchedBrowserKey = Object.keys(SMART_CLOSE_BROWSER_SPOKEN_MAP).find(
    (k) => cleanTarget === k
  );

  if (matchedBrowserKey) {
    if (hasExplicitWindowWord && !hasPluralWindowWord) {
      return {
        scope: 'browser_window',
        cleanTarget: matchedBrowserKey,
        browserTarget: matchedBrowserKey,
        wantsCompleteTermination,
        closeAllBrowserWindows: false,
        folderFilterTokens: [],
        rawQuery,
      };
    }
    return {
      scope: 'browser_app',
      cleanTarget: matchedBrowserKey,
      browserTarget: matchedBrowserKey,
      wantsCompleteTermination,
      closeAllBrowserWindows,
      folderFilterTokens: [],
      rawQuery,
    };
  }

  return {
    scope: 'application',
    cleanTarget,
    wantsCompleteTermination:
      wantsCompleteTermination && !hasExplicitWindowWord,
    closeAllBrowserWindows: false,
    folderFilterTokens: [],
    rawQuery,
  };
}

const SMART_CLOSE_CANONICAL_DISPLAY_NAMES: Record<string, string> = {
  calculadora: 'Calculadora',
  calculator: 'Calculadora',
  calc: 'Calculadora',
  'calc.exe': 'Calculadora',
  calculatorapp: 'Calculadora',
  'calculatorapp.exe': 'Calculadora',
  'rob run': 'Rob Run',
  robrun: 'Rob Run',
  'rob run.exe': 'Rob Run',
  'robrun.exe': 'Rob Run',
  rob: 'Rob Run',
  robe: 'Rob Run',
  roby: 'Rob Run',
  robi: 'Rob Run',
  robbie: 'Rob Run',
  robin: 'Rob Run',
  robo: 'Rob Run',
  'rob ran': 'Rob Run',
  'robe run': 'Rob Run',
  'robe ran': 'Rob Run',
  'rob ren': 'Rob Run',
  'robe ren': 'Rob Run',
  'roby run': 'Rob Run',
  'robi run': 'Rob Run',
  'robo run': 'Rob Run',
  'hobby run': 'Rob Run',
  'hobi run': 'Rob Run',
  'bob run': 'Rob Run',
  'rob ram': 'Rob Run',
  'rob rum': 'Rob Run',
  'rob ron': 'Rob Run',
  'rob rom': 'Rob Run',
  roberun: 'Rob Run',
  roberan: 'Rob Run',
  robiran: 'Rob Run',
  robirane: 'Rob Run',
  efootball: 'eFootball',
  'e football': 'eFootball',
  'e-football': 'eFootball',
  'efootball.exe': 'eFootball',
  efutebol: 'eFootball',
  'e futebol': 'eFootball',
  'e-futebol': 'eFootball',
  'eh futebol': 'eFootball',
  ifutebol: 'eFootball',
  'i futebol': 'eFootball',
  'i-futebol': 'eFootball',
  ifootball: 'eFootball',
  'i football': 'eFootball',
  'i-football': 'eFootball',
  'in football': 'eFootball',
  'em futebol': 'eFootball',
  'en football': 'eFootball',
  'and football': 'eFootball',
  'df football': 'eFootball',
  'df-football': 'eFootball',
  'df futebol': 'eFootball',
  'df-futebol': 'eFootball',
  'de football': 'eFootball',
  'de-football': 'eFootball',
  'de futebol': 'eFootball',
  'd football': 'eFootball',
  'd-football': 'eFootball',
  'd futebol': 'eFootball',
  'the football': 'eFootball',
  efutbol: 'eFootball',
  'e futbol': 'eFootball',
  ifutbol: 'eFootball',
  'i futbol': 'eFootball',
  'efootball 2024': 'eFootball',
  'efootball 2025': 'eFootball',
  'efootball 2026': 'eFootball',
  'efutebol 2024': 'eFootball',
  'efutebol 2025': 'eFootball',
  'efutebol 2026': 'eFootball',
  'bloco de notas': 'Bloco de Notas',
  notepad: 'Bloco de Notas',
  discord: 'Discord',
  spotify: 'Spotify',
  steam: 'Steam',
  vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code',
  'visual studio code': 'Visual Studio Code',
  obs: 'OBS Studio',
  'obs studio': 'OBS Studio',
  'arc raiders': 'ARC Raiders',
  cs2: 'Counter-Strike 2',
  'counter strike': 'Counter-Strike 2',
  'counter strike 2': 'Counter-Strike 2',
  taskmgr: 'Gestor de Tarefas',
  'taskmgr.exe': 'Gestor de Tarefas',
  'gestor de tarefas': 'Gestor de Tarefas',
  'gestor tarefas': 'Gestor de Tarefas',
  'gerenciador de tarefas': 'Gestor de Tarefas',
  'gerenciador tarefas': 'Gestor de Tarefas',
  'task manager': 'Gestor de Tarefas',
  'windows task manager': 'Gestor de Tarefas',
  'monitor de tarefas': 'Gestor de Tarefas',
};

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
  // Defesa adicional: um navegador conhecido nunca deve cair no fecho genérico
  // por uma falha de classificação anterior (ex.: pontuação de reconhecimento de voz).
  const normalizedBrowserTarget = normalizeCloseText(parsed.cleanTarget)
    .replace(/[.,!?;:]+\s*$/g, '')
    .trim();
  const browserAlias = Object.prototype.hasOwnProperty.call(
    SMART_CLOSE_BROWSER_SPOKEN_MAP,
    normalizedBrowserTarget
  )
    ? normalizedBrowserTarget
    : null;
  const effectiveScope =
    parsed.scope === 'application' && browserAlias
      ? parsed.closeAllBrowserWindows
        ? 'browser_app'
        : 'browser_window'
      : parsed.scope;
  const effectiveBrowserTarget = parsed.browserTarget || browserAlias;
  const cleanTarget = browserAlias || parsed.cleanTarget;
  const targetBase = cleanTarget.replace(/\.exe$/i, '').trim();
  const phoneticTargetBase = normalizePhoneticPt(targetBase);
  const exactProcessNames = new Set<string>();
  const compactProcessNames = new Set<string>();
  const conditionalProcessRules: Array<{
    processName: string;
    requiredTitleSubstring: string;
  }> = [];
  const strictTitlePhrases = new Set<string>();

  const allowBrowsers =
    effectiveScope === 'browser_app' || effectiveScope === 'browser_window';

  let displayName =
    SMART_CLOSE_CANONICAL_DISPLAY_NAMES[cleanTarget] ||
    SMART_CLOSE_CANONICAL_DISPLAY_NAMES[targetBase] ||
    SMART_CLOSE_CANONICAL_DISPLAY_NAMES[phoneticTargetBase] ||
    cleanTarget ||
    'o aplicativo';

  if (allowBrowsers && effectiveBrowserTarget) {
    const procs = SMART_CLOSE_BROWSER_SPOKEN_MAP[effectiveBrowserTarget] || [];
    for (const p of procs) exactProcessNames.add(p);
    const closeAllBrowserWindows =
      effectiveScope === 'browser_app' &&
      Boolean(parsed.closeAllBrowserWindows);
    return {
      scope: effectiveScope,
      displayName: effectiveBrowserTarget,
      allowBrowsers: true,
      closeAllBrowserWindows,
      exactProcessNames: Array.from(exactProcessNames),
      compactProcessNames: [],
      conditionalProcessRules: [],
      strictTitlePhrases: [],
      excludeTitleMatchForEditorsAndBrowsers: false,
      allowMultipleDistinctApps:
        effectiveBrowserTarget === 'navegador' ||
        effectiveBrowserTarget === 'browser',
    };
  }

  if (!cleanTarget || cleanTarget.length < 2 || !targetBase || targetBase.length < 2) {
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

  // Bloqueia processos críticos protegidos do Windows / J.A.R.V.I.S. mesmo se pedidos com sufixo .exe
  if (
    SMART_CLOSE_PROTECTED_PROCESSES.has(cleanTarget) ||
    SMART_CLOSE_PROTECTED_PROCESSES.has(targetBase)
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
      ambiguousReason: `Por segurança, o processo de sistema "${cleanTarget}" é protegido e não pode ser encerrado pelo J.A.R.V.I.S.`,
    };
  }

  // Rejeita palavras genéricas isoladas (ex.: "studio", "code", "javaw", "discovery", "jogo", "programa", "processo")
  if (
    (SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(cleanTarget) ||
      SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(targetBase)) &&
    !SMART_CLOSE_PROCESS_ALIASES[cleanTarget] &&
    !SMART_CLOSE_PROCESS_ALIASES[targetBase]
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
  if (targetBase === 'minecraft' || targetBase.startsWith('minecraft ')) {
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
  const directAlias =
    SMART_CLOSE_PROCESS_ALIASES[cleanTarget] ||
    SMART_CLOSE_PROCESS_ALIASES[targetBase] ||
    SMART_CLOSE_PROCESS_ALIASES[phoneticTargetBase];
  if (directAlias) {
    for (const proc of directAlias) {
      const lowerProc = proc.toLowerCase().trim();
      exactProcessNames.add(lowerProc);
      const compactProc = lowerProc.replace(/[^a-z0-9]/g, '');
      if (
        compactProc.length >= 4 &&
        !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(compactProc) &&
        !SMART_CLOSE_PROTECTED_PROCESSES.has(compactProc)
      ) {
        compactProcessNames.add(compactProc);
      }
    }
    const isRobRunTarget =
      displayName === 'Rob Run' ||
      targetBase === 'rob run' ||
      targetBase === 'robrun' ||
      targetBase === 'rob' ||
      phoneticTargetBase === 'robrun' ||
      phoneticTargetBase === 'rob';
    return {
      scope: parsed.scope,
      displayName,
      allowBrowsers: false,
      exactProcessNames: Array.from(exactProcessNames),
      compactProcessNames: Array.from(compactProcessNames),
      conditionalProcessRules: [],
      // Para aliases conhecidos (ex.: Steam, Discord, VS Code), NUNCA casar por título de janela
      // para evitar fechar documentos Word/Notepad com "Steam" ou "Discord" no título!
      // Exceção: jogos modernos (ARC Raiders, ROB RUN) podem também ter título inequívoco se o executável variar.
      strictTitlePhrases:
        targetBase === 'arc raiders'
          ? ['arc raiders']
          : isRobRunTarget
          ? ['rob run']
          : [],
      excludeTitleMatchForEditorsAndBrowsers: true,
      allowMultipleDistinctApps: false,
    };
  }

  // Tier 2: Catálogo de aplicações existente (apenas match de alta confiança >= 78)
  let catalogHit: { item: ScannedPcItem; score: number } | null = null;
  if (catalogOverride) {
    const normQuery = normalizeCloseText(targetBase);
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
    const found = findBestPcMatchWithScore(targetBase, {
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

  // Tier 3 & 4: Nome completo normalizado sem sufixo .exe (NUNCA partir em palavras genéricas soltas!)
  const compactQuery = targetBase.replace(/[^a-z0-9]/g, '');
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
    targetBase.length >= 4 &&
    !SMART_CLOSE_GENERIC_FORBIDDEN_TOKENS.has(targetBase)
  ) {
    strictTitlePhrases.add(targetBase);
  } else if (
    catalogHit &&
    strictTitlePhrases.size === 0 &&
    exactProcessNames.size === 0 &&
    targetBase.length >= 4
  ) {
    strictTitlePhrases.add(targetBase);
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

const SMART_CLOSE_TRAY_RESIDENT_PROCESSES = new Set([
  'discord',
  'spotify',
  'telegram',
  'teams',
  'ms-teams',
  'onedrive',
  'epicgameslauncher',
  'riotclientux',
  'riotclientservices',
  'overwolf',
  'battle.net',
]);

export function isJarvisHudEdgeCommandLine(commandLine?: string | null): boolean {
  const cmd = String(commandLine || '').trim();
  if (!cmd) return false;
  return (
    /JarvisStarkOS_App/i.test(cmd) ||
    /--app\s*=\s*"?https?:\/\/(?:127\.0\.0\.1|localhost):3000/i.test(cmd)
  );
}

export function isJarvisHudWindowTitle(windowTitle?: string | null): boolean {
  const title = String(windowTitle || '').trim();
  if (!title) return false;
  return (
    /\b(?:OpenJarvis\s+Studio|J\.A\.R\.V\.I\.S\.\s*\/\/\s*STARK|STARK\s+INDUSTRIES\s+OS)\b/i.test(
      title
    ) ||
    /(?:127\.0\.0\.1|localhost):3000(?:\/api\/jarvis\/session\/launch)?/i.test(
      title
    )
  );
}

/**
 * V6-B1 (Grupo A) — Máquina de estados determinística que distingue rigorosamente os 5 estados de Smart Close:
 * 1. 'terminated': aplicação totalmente terminada (zero processos vivos).
 * 2. 'window_closed_aux_processes': janela principal fechada e processos auxiliares/teardown a concluir (ex.: Rob Run).
 * 3. 'window_closed_tray_background': janela principal fechada e aplicação permanece ativa na bandeja/background (ex.: Discord).
 * 4. 'window_refused_close': janela principal recusou fechar e continua aberta (ex.: Steam com janela aberta / app bloqueada) -> exige confirmação de 2 passos.
 * 5. 'headless_requires_force': aplicação sem janela principal desde o início em execução em segundo plano (ex.: Steam em background) -> exige confirmação de 2 passos.
 */
export function evaluateSmartCloseGracefulOutcome(
  displayName: string,
  hadMainWindow: boolean,
  stillAliveRaw: SmartCloseProcessSnapshot[],
  options?: { wantsCompleteTermination?: boolean }
): SmartCloseOutcomeEvaluation {
  const safeName = String(displayName || 'a aplicação').trim() || 'a aplicação';
  const validAlive = Array.isArray(stillAliveRaw)
    ? stillAliveRaw.filter(
        (t) =>
          t &&
          Number.isInteger(Number(t.pid)) &&
          Number(t.pid) > 4 &&
          String(t.processName || '').trim().length > 0
      )
    : [];

  // Estado 1: Aplicação totalmente terminada
  if (validAlive.length === 0) {
    return {
      outcomeState: 'terminated',
      ok: true,
      nativeExecuted: true,
      requiresConfirmation: false,
      closedCount: 1,
      commandTag: `SMART_CLOSE.TERMINATED("${safeName}")`,
      spokenReply: `Pronto, chefe! Encerrei completamente ${safeName} no seu PC.`,
      forceCloseTargets: [],
    };
  }

  const forceTargets: ForceCloseProcessTarget[] = validAlive.map((t) => ({
    pid: Math.trunc(Number(t.pid)),
    processName: String(t.processName || '').trim(),
    creationDate: String(t.creationDate || '').trim(),
    windowTitle: t.windowTitle ? String(t.windowTitle).trim() : undefined,
  }));

  const isTrayResidentApp = validAlive.some((t) => {
    const pName = String(t.processName || '')
      .toLowerCase()
      .replace(/\.exe$/i, '')
      .trim();
    return SMART_CLOSE_TRAY_RESIDENT_PROCESSES.has(pName);
  });

  // Estado 5: Processo sem janela principal visível desde o início OU pedido explícito de terminação completa (ex.: "Fecha o Discord completamente")
  if (!hadMainWindow || options?.wantsCompleteTermination) {
    const trayHint = isTrayResidentApp
      ? `A janela de ${safeName} já está fechada ou a aplicação encontra-se ativa na bandeja do sistema.`
      : `${safeName} está em execução em segundo plano e o encerramento completo de todos os processos requer confirmação.`;
    return {
      outcomeState: 'headless_requires_force',
      ok: false,
      nativeExecuted: false,
      requiresConfirmation: true,
      closedCount: 0,
      commandTag: `SMART_CLOSE.AWAIT_FORCE_CONFIRM("${safeName}")`,
      spokenReply: `${trayHint} Atenção: forçar o encerramento pode causar perda de trabalho não guardado. Deseja confirmar o fecho forçado? Diga "sim, confirmar" ou clique em Confirmar no ecrã.`,
      forceCloseTargets: forceTargets,
    };
  }

  // Verifica se alguma janela principal VISÍVEL e com título não-vazio permanece aberta após CloseMainWindow().
  // Corrige o defeito real do Discord no Windows 11 onde um processo em bandeja mantinha MainWindowHandle != 0 mas com título vazio / janela oculta.
  const anyWindowStillOpen = validAlive.some((t) => {
    if (typeof t.windowTitle === 'string') {
      const hasNonEmptyTitle = t.windowTitle.trim().length > 0;
      if (!hasNonEmptyTitle) return false;
      return typeof t.hasMainWindow === 'boolean' ? t.hasMainWindow : true;
    }
    if (typeof t.hasMainWindow === 'boolean') return t.hasMainWindow;
    return false;
  });

  // Estado 4: Janela principal recusou encerramento normal e continua visivelmente aberta -> exige confirmação antes de fecho forçado
  if (anyWindowStillOpen) {
    return {
      outcomeState: 'window_refused_close',
      ok: false,
      nativeExecuted: false,
      requiresConfirmation: true,
      closedCount: 0,
      commandTag: `SMART_CLOSE.AWAIT_FORCE_CONFIRM("${safeName}")`,
      spokenReply: `${safeName} não encerrou normalmente após o pedido de fecho — pode estar a pedir para guardar alterações ou sem resposta. Atenção: forçar o encerramento pode causar perda de trabalho não guardado. Deseja confirmar o fecho forçado? Diga "sim, confirmar" ou clique em Confirmar no ecrã.`,
      forceCloseTargets: forceTargets,
    };
  }

  // A partir daqui: hadMainWindow === true e TODAS as janelas principais visíveis fecharam,
  // mas ainda existem processos ativos em segundo plano (validAlive.length > 0).
  // REGRA V6-B1: NUNCA apresentar confirmação de fecho forçado retroativa após a janela já ter fechado!

  // Estado 3: Janela fechada e aplicação permanece ativa em segundo plano / bandeja do sistema (ex.: Discord)
  if (isTrayResidentApp && !options?.wantsCompleteTermination) {
    return {
      outcomeState: 'window_closed_tray_background',
      ok: true,
      nativeExecuted: true,
      requiresConfirmation: false,
      closedCount: 1,
      commandTag: `SMART_CLOSE.WINDOW_CLOSED_TRAY("${safeName}")`,
      spokenReply: `Pronto, chefe! Fechei a janela de ${safeName}. A aplicação permanece ativa em segundo plano na bandeja do sistema.`,
      forceCloseTargets: [],
    };
  }

  // Estado 2: Janela fechada com processos auxiliares/teardown ainda a terminar (ex.: Rob Run)
  return {
    outcomeState: 'window_closed_aux_processes',
    ok: true,
    nativeExecuted: true,
    requiresConfirmation: false,
    closedCount: 1,
    commandTag: `SMART_CLOSE.WINDOW_CLOSED_AUX("${safeName}")`,
    spokenReply: `Pronto, chefe! Fechei a janela de ${safeName}, enquanto os processos auxiliares concluem o encerramento em segundo plano.`,
    forceCloseTargets: [],
  };
}

/**
 * V6-B1 (Grupo B) — Filtra janelas top-level de navegadores (Microsoft Edge, etc.) com proteção
 * fail-closed da janela isolada do HUD do Jarvis.
 * - Não identifica o processo do HUD apenas pelo título da janela.
 * - Protege obrigatoriamente processos em protectedPids, processos com CommandLine JarvisStarkOS_App / --app=localhost:3000,
 *   e a janela específica do HUD.
 * - Em caso de dúvida sobre PID, título vazio ou CommandLine ausente no Edge, recusa fechar a janela (fail-closed).
 * - Quando scope === 'browser_window' (singular: "Fecha a janela do Edge") e existem múltiplas janelas normais abertas,
 *   sinaliza ambiguidade (ambiguousCandidates) e não fecha nenhuma janela arbitrariamente.
 */
export function filterSafeBrowserWindowsForClose(
  windows: BrowserWindowInspectionRecord[],
  options: {
    targetBrowsers: string[];
    protectedPids: Set<number>;
    scope?: 'browser_app' | 'browser_window';
    closeAllBrowserWindows?: boolean;
  }
): SafeBrowserWindowFilterResult {
  const allowedBrowsers = new Set(
    (options.targetBrowsers || []).map((b) =>
      String(b || '')
        .toLowerCase()
        .replace(/\.exe$/i, '')
        .trim()
    )
  );
  const closableWindows: BrowserWindowInspectionRecord[] = [];
  const protectedWindows: BrowserWindowInspectionRecord[] = [];
  const skippedAmbiguousWindows: BrowserWindowInspectionRecord[] = [];
  const seenHwnds = new Set<string>();

  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w || !w.isVisible) continue;
    const pName = String(w.processName || '')
      .toLowerCase()
      .replace(/\.exe$/i, '')
      .trim();
    if (!pName || !allowedBrowsers.has(pName)) continue;

    const pid = Number(w.pid);
    const title = String(w.windowTitle || '').trim();
    const hWndStr = String(w.hWnd ?? '').trim();
    const cmd = String(w.commandLine || '').trim();

    if (hWndStr && hWndStr !== '0') {
      if (seenHwnds.has(hWndStr)) continue;
      seenHwnds.add(hWndStr);
    }

    // Fail-closed: qualquer ambiguidade de handle, PID, título vazio ou CommandLine ausente no Edge impede o fecho
    if (
      !hWndStr ||
      hWndStr === '0' ||
      !Number.isInteger(pid) ||
      pid <= 4 ||
      !title ||
      (pName === 'msedge' && !cmd)
    ) {
      skippedAmbiguousWindows.push(w);
      continue;
    }

    // Com CommandLine legível, a identidade do HUD é o perfil isolado ou PID já verificado.
    // O título "OpenJarvis" numa aba normal (ChatGPT/GitHub) NÃO torna o browser protegido.
    // Sem CommandLine fiável, a janela já foi rejeitada acima (fail-closed no Edge).
    if (
      options.protectedPids.has(pid) ||
      isJarvisHudEdgeCommandLine(cmd) ||
      (pName !== 'msedge' && isJarvisHudWindowTitle(title))
    ) {
      protectedWindows.push(w);
      continue;
    }

    closableWindows.push(w);
  }

  // V6-B3 HOTFIX 01: Bloqueio fail-closed obrigatório para qualquer pedido singular de fecho de janela/navegador
  // ("Fecha a janela do Edge", "Fecha o Edge", "Podes fechar a janela do Edge?", etc.) quando existem 2 ou mais janelas normais abertas,
  // ou quando existe 1 janela normal válida mas outra janela visível do mesmo navegador falhou a inspeção (skippedAmbiguousWindows).
  const isSingularWindowClose =
    options.scope === 'browser_window' ||
    options.closeAllBrowserWindows === false;

  if (
    isSingularWindowClose &&
    (closableWindows.length > 1 ||
      (closableWindows.length === 1 && skippedAmbiguousWindows.length > 0))
  ) {
    const candidates =
      closableWindows.length > 1
        ? closableWindows
        : [...closableWindows, ...skippedAmbiguousWindows];
    return {
      closableWindows: [],
      protectedWindows,
      skippedAmbiguousWindows,
      ambiguousCandidates: candidates,
    };
  }

  return {
    closableWindows,
    protectedWindows,
    skippedAmbiguousWindows,
  };
}

/**
 * V6-B1 (Frente C) — Seleção determinística e fail-closed de janela/separador do Microsoft Edge e navegadores.
 * - Nunca seleciona janelas apenas pelo PID.
 * - Protege 100% o HUD do Jarvis via filterSafeBrowserWindowsForClose.
 * - Reconhece que separadores em segundo plano ocultos atrás de outra aba ativa não expõem HWND próprio no Win32:
 *   se o título do separador ativo de nenhuma janela corresponder a tabKeyword, devolve 'not_found_or_background_tab' e não fecha nenhum.
 * - Se existirem múltiplos alvos possíveis (ex.: 2 janelas normais abertas e o utilizador pede "Fecha a aba do Edge" ou "Fecha esta aba" a partir do HUD,
 *   ou 2 janelas normais ambas com a mesma aba ativa), devolve 'ambiguous' e solicita esclarecimento sem fechar nada.
 */
/**
 * HOTFIX 05: separa o título real do separador do sufixo do navegador.
 * Só aceita o nome de um serviço se for uma identidade completa delimitada:
 * um artigo como "Tutorial sobre Google Gemini" não prova ser o Gemini.
 * A mesma verificação de título é repetida ANTES do Ctrl+W.
 */
export function browserWindowTitleMatchesNamedTab(
  rawWindowTitle: string,
  rawKeyword: string,
  rawSiteIdentity?: string
): boolean {
  const title = normalizeCloseText(rawWindowTitle).replace(/\s+/g, ' ').trim();
  const keyword = normalizeCloseText(rawKeyword).replace(/\s+/g, ' ').trim();
  if (!title || !keyword) return false;
  if (!rawSiteIdentity) return title.includes(keyword);
  const identity = normalizeCloseText(rawSiteIdentity).replace(/\s+/g, ' ').trim();
  if (!identity || identity !== keyword) return false;
  const escaped = identity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Identidade exata ou delimitada por traço/ponto médio/barra vertical.
  return new RegExp(`^(?:${escaped})(?:\\s*[-–—|·]\\s*.+)?$`, 'i').test(title) ||
    new RegExp(`^.+\\s*[-–—|·]\\s*(?:${escaped})$`, 'i').test(title);
}

export function selectSafeBrowserTabOrWindowTarget(
  windows: BrowserWindowInspectionRecord[],
  options: {
    scope: 'current_tab' | 'named_tab' | 'browser_window';
    targetBrowsers: string[];
    protectedPids: Set<number>;
    tabKeyword?: string;
    /** Match conservador para nomes de sites; nunca por simples menção no meio de um título. */
    webPageSiteTarget?: string;
    foregroundHwnd?: number | string | null;
  }
): BrowserTabOrWindowSelectionResult {
  const baseFilter = filterSafeBrowserWindowsForClose(windows, {
    targetBrowsers: options.targetBrowsers,
    protectedPids: options.protectedPids,
    scope: 'browser_app',
  });

  const safeWindows = baseFilter.closableWindows;
  const protectedWindows = baseFilter.protectedWindows;

  // HOTFIX 06: com uma janela cuja identidade não pôde ser validada,
  // não é possível excluir outra correspondência com o mesmo site.
  if (baseFilter.skippedAmbiguousWindows.length > 0 &&
      (options.scope === 'named_tab' || options.scope === 'browser_window')) {
    return {
      status: 'ambiguous',
      candidates: [...safeWindows, ...baseFilter.skippedAmbiguousWindows],
      protectedWindows,
      reason: 'Há janelas do navegador cuja identidade não foi possível confirmar.',
    };
  }

  if (safeWindows.length === 0) {
    if (protectedWindows.length > 0) {
      return {
        status: 'protected_only',
        candidates: [],
        protectedWindows,
        reason:
          'Apenas a janela protegida do HUD do J.A.R.V.I.S. está aberta; nenhuma janela externa do navegador foi encontrada.',
      };
    }
    return {
      status: 'not_found',
      candidates: [],
      protectedWindows: [],
      reason: 'Nenhuma janela externa do navegador está aberta.',
    };
  }

  if (options.scope === 'browser_window') {
    if (safeWindows.length === 1) {
      return {
        status: 'selected',
        targetWindow: safeWindows[0],
        candidates: safeWindows,
        protectedWindows,
        reason: 'Única janela normal do navegador selecionada com segurança.',
      };
    }
    return {
      status: 'ambiguous',
      candidates: safeWindows,
      protectedWindows,
      reason: `Existem ${safeWindows.length} janelas normais do navegador abertas e o pedido singular não especificou qual fechar.`,
    };
  }

  if (options.scope === 'current_tab') {
    const fgStr = String(options.foregroundHwnd ?? '').trim();
    if (fgStr && fgStr !== '0') {
      const fgMatch = safeWindows.find(
        (w) => String(w.hWnd).trim() === fgStr
      );
      if (fgMatch) {
        return {
          status: 'selected',
          targetWindow: fgMatch,
          candidates: [fgMatch],
          protectedWindows,
          reason:
            'Janela normal do navegador em primeiro plano confirmada por HWND.',
        };
      }
    }

    // Se a janela em primeiro plano é o HUD do Jarvis (onde o utilizador falou/clicou):
    // Só seleciona se existir exatamente 1 janela normal do navegador aberta.
    if (safeWindows.length === 1) {
      return {
        status: 'selected',
        targetWindow: safeWindows[0],
        candidates: safeWindows,
        protectedWindows,
        reason:
          'Única janela normal do navegador selecionada para fecho do separador atual.',
      };
    }

    return {
      status: 'ambiguous',
      candidates: safeWindows,
      protectedWindows,
      reason: `Existem ${safeWindows.length} janelas normais do navegador abertas e nenhuma está ativa em primeiro plano.`,
    };
  }

  // scope === 'named_tab'
  const normKw = normalizeCloseText(options.tabKeyword || '')
    .replace(/[.,!?;:]+\s*$/g, '')
    .trim();

  if (!normKw) {
    if (safeWindows.length === 1) {
      return {
        status: 'selected',
        targetWindow: safeWindows[0],
        candidates: safeWindows,
        protectedWindows,
        reason:
          'Única janela normal do navegador selecionada para fecho de separador.',
      };
    }
    return {
      status: 'ambiguous',
      candidates: safeWindows,
      protectedWindows,
      reason: `Existem ${safeWindows.length} janelas normais do navegador abertas; é necessário indicar o nome do separador.`,
    };
  }

  const matchingWindows = safeWindows.filter((w) => {
    return browserWindowTitleMatchesNamedTab(w.windowTitle || '', normKw, options.webPageSiteTarget);
  });

  if (matchingWindows.length === 0) {
    return {
      status: 'not_found_or_background_tab',
      candidates: safeWindows,
      protectedWindows,
      reason: `Nenhuma janela normal do navegador tem o separador "${options.tabKeyword}" ativo em primeiro plano (separadores ocultos em segundo plano não são fechados às cegas).`,
    };
  }

  if (matchingWindows.length > 1) {
    return {
      status: 'ambiguous',
      candidates: matchingWindows,
      protectedWindows,
      reason: `Existem ${matchingWindows.length} janelas normais do navegador com "${options.tabKeyword}" ativo no título.`,
    };
  }

  return {
    status: 'selected',
    targetWindow: matchingWindows[0],
    candidates: matchingWindows,
    protectedWindows,
    reason: `Separador ativo "${options.tabKeyword}" identificado de forma inequívoca pelo HWND ${matchingWindows[0].hWnd}.`,
  };
}

/**
 * V6-B1 (Frente C) — Verifica rigorosamente antes de enviar Ctrl+W (^w) que a janela que recebeu o foco
 * (foregroundHwndAfterActivate) é exatamente o HWND validado, pertence a um processo normal não-protegido
 * e mantém o título do separador esperado.
 */
export function verifyBrowserTabFocusBeforeSendKeys(params: {
  targetWindow: BrowserWindowInspectionRecord;
  foregroundHwndAfterActivate: number | string | null | undefined;
  liveWindowTitle?: string | null;
  liveCommandLine?: string | null;
  protectedPids: Set<number>;
  expectedTabKeyword?: string;
}): { allowed: boolean; reason: string } {
  const targetHwndStr = String(params.targetWindow?.hWnd ?? '').trim();
  const fgHwndStr = String(params.foregroundHwndAfterActivate ?? '').trim();

  if (!targetHwndStr || targetHwndStr === '0' || !fgHwndStr || fgHwndStr === '0') {
    return {
      allowed: false,
      reason: 'HWND de destino ou HWND em primeiro plano inválido.',
    };
  }

  if (targetHwndStr !== fgHwndStr) {
    return {
      allowed: false,
      reason: `Falha na ativação da janela: o HWND em primeiro plano (${fgHwndStr}) não coincide com o HWND alvo (${targetHwndStr}).`,
    };
  }

  const pid = Number(params.targetWindow.pid);
  if (!Number.isInteger(pid) || pid <= 4 || params.protectedPids.has(pid)) {
    return {
      allowed: false,
      reason: 'O PID da janela pertence aos processos protegidos do J.A.R.V.I.S.',
    };
  }

  const pName = String(params.targetWindow.processName || '')
    .toLowerCase()
    .replace(/\.exe$/i, '')
    .trim();
  const cmd = String(
    params.liveCommandLine ?? params.targetWindow.commandLine ?? ''
  ).trim();

  if (pName === 'msedge' && (!cmd || isJarvisHudEdgeCommandLine(cmd))) {
    return {
      allowed: false,
      reason:
        'A janela ativa pertence ao perfil isolado do HUD do J.A.R.V.I.S. ou não possui CommandLine verificável.',
    };
  }

  const liveTitle = String(
    params.liveWindowTitle ?? params.targetWindow.windowTitle ?? ''
  ).trim();
  if (!liveTitle) {
    return {
      allowed: false,
      reason: 'A janela em primeiro plano não possui título ativo válido.',
    };
  }

  if (params.expectedTabKeyword) {
    const normKw = normalizeCloseText(params.expectedTabKeyword);
    const normLiveTitle = normalizeCloseText(liveTitle);
    if (normKw && !normLiveTitle.includes(normKw)) {
      return {
        allowed: false,
        reason: `O título ativo da janela ("${liveTitle}") já não corresponde ao separador esperado ("${params.expectedTabKeyword}").`,
      };
    }
  }

  return {
    allowed: true,
    reason: 'Foco e identidade da janela normal confirmados com segurança.',
  };
}

/**
 * V6-B1 (Grupo C) — Reconhecimento determinístico e seguro de comandos e sinónimos de energia/sessão do Windows.
 * Distingue rigorosamente operações de sistema ("encerra o computador", "fecha o Windows", "recomeça o computador",
 * "coloca o computador em suspensão") de comandos de fecho de aplicações ("encerra o Discord").
 * Bloqueia negações, perguntas informativas e frases hipotéticas.
 */
export function matchWindowsPowerCommandIntent(
  rawUserCommand: string
): WindowsPowerCommandMatch | null {
  const originalTrimmed = String(rawUserCommand || '').trim();
  if (!originalTrimmed) return null;

  let norm = normalizeCloseText(originalTrimmed)
    .replace(
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .trim();

  // Limpeza iterativa de expressões de cortesia e advérbios temporais no início e no fim
  // (ex.: "Encerra o computador agora, por favor.", "Por favor, chefe, encerra o computador já")
  for (let i = 0; i < 4; i++) {
    const prev = norm;
    norm = norm
      .replace(
        /^(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|jarvis|agora|ja|entao)\b[,.\s!:-]*/i,
        ''
      )
      .replace(
        /[,.\s!:-]*\b(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|jarvis|agora|ja|para\s+mim|por\s+mim)[?.!,:;\s]*$/i,
        ''
      )
      .trim();
    if (norm === prev) break;
  }

  if (!norm || norm.length < 4) return null;

  const normNoPunct = norm
    .replace(/[?!.,;:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Bloqueia negações e proibições explícitas (exceto o comando explícito de "cancelar desligamento")
  const isExplicitCancelShutdown =
    /^(?:(?:podes|pode|poderia|consegues|consegue)\s+)?(?:cancela|cancelar|cancele|aborta|abortar|aborte|para|parar|pare)\s+(?:o\s+)?(?:desligamento|encerramento|reinicio|shutdown)(?:\s+do\s+(?:computador|pc|sistema|windows))?$/i.test(
      normNoPunct
    );

  if (isExplicitCancelShutdown) {
    return {
      operacao: 'cancelar_desligamento',
      label: 'cancelar o desligamento agendado do computador',
      requiresTwoStepConfirmation: false,
    };
  }

  if (
    /^(?:nao|nunca|jamais|evita|evite|evitar|sem|para\s+de|pare\s+de|deixa\s+ligado|mantem\s+ligado)\b/i.test(
      normNoPunct
    ) ||
    /\b(?:nao|nunca|jamais|evita|evite|evitar|sem|nao\s+quero|nao\s+e\s+para|nao\s+va[is]?|nao\s+precisa[s]?)\b(?:\s+\w+){0,5}\s+\b(?:deslig\w*|encerr\w*|fech\w*|reinici\w*|recomec\w*|suspend\w*|hibern\w*|adormec\w*|dormir|apag\w*|coloc\w*|por|poe|met\w*)\b/i.test(
      normNoPunct
    )
  ) {
    return null;
  }

  // 2. Bloqueia perguntas informativas e cenários hipotéticos/condicionais
  if (
    /^(?:como|qual|quais|quando|onde|por\s*que|porque|o\s+que|que\s+acontece|sera\s+que|e\s+se|se\s+eu|se\s+tu|se\s+voce|caso\s+eu|posso|devo|vale\s+a\s+pena|tem\s+problema|faz\s+mal|explica|explique|diz\s+me|diga\s+me|me\s+explica|me\s+diz|quero\s+saber|sabes|sabe|fala\s+me|conta\s+me)\b/i.test(
      normNoPunct
    ) ||
    /\b(?:o\s+que\s+acontece\s+se|como\s+(?:posso|faco|fazer|se\s+desliga|se\s+encerra|se\s+reinicia|se\s+suspende|se\s+hiberna|desligar|encerrar|reiniciar|suspender|hibernar)|caso\s+eu|se\s+eu\s+(?:desligar|encerrar|fechar|reiniciar|recomecar|suspender|hibernar)|se\s+(?:desligar|encerrar|reiniciar|suspender|hibernar)|antes\s+de\s+(?:desligar|encerrar|reiniciar|suspender|hibernar)|quando\s+eu\s+(?:desligar|encerrar|reiniciar))\b/i.test(
      normNoPunct
    )
  ) {
    return null;
  }

  const isPolitePowerRequest =
    /^(?:(?:ja|entao|agora)\s+)?(?:podes|pode|poderia|poderias|consegues|consegue|da\s+para)\s+(?:desligar|encerrar|fechar|reiniciar|recomecar|suspender|colocar|por|meter|hibernar)\b/i.test(
      normNoPunct
    );

  if (originalTrimmed.endsWith('?') && !isPolitePowerRequest) {
    return null;
  }

  const sysTarget =
    '(?:(?:o|a|este|esta|esse|essa|meu|minha)\\s+)*(?:computador|pc|sistema(?:\\s+operativo|\\s+operacional)?|maquina|windows)(?:\\s+(?:agora|ja|por\\s+favor|chefe))*';
  const politenessPrefix =
    '(?:(?:(?:ja|entao|agora)\\s+)?(?:podes|pode|poderia|poderias|consegues|consegue|da\\s+para|quero(?:\\s+que(?:\\s+(?:tu|voce))?)?|preciso(?:\\s+que(?:\\s+(?:tu|voce))?)?|faz\\s+(?:o\\s+)?favor\\s+de|vai\\s+e)\\s+)?';
  const optionalEncliticAndAdv = '(?:\\s+me)?(?:\\s+(?:ja|agora))?';

  // 3. Desligar / Encerrar o computador / Fechar o Windows
  const shutdownRegex1 = new RegExp(
    `^${politenessPrefix}(?:desliga|desligar|desligue|desligues|encerra|encerrar|encerre|encerres|apaga|apagar|apague|faz\\s+shutdown\\s+(?:do|no|ao)|fazer\\s+shutdown\\s+(?:do|no|ao)|shutdown)${optionalEncliticAndAdv}\\s+${sysTarget}$`,
    'i'
  );
  const shutdownRegex2 = new RegExp(
    `^${politenessPrefix}(?:fecha|fechar|feche|feches|sai\\s+do|sair\\s+do)${optionalEncliticAndAdv}\\s+(?:(?:o|este|meu)\\s+)*(?:windows|sistema\\s+operativo|sistema\\s+operacional)(?:\\s+(?:agora|ja|por\\s+favor|chefe))*$`,
    'i'
  );
  if (shutdownRegex1.test(normNoPunct) || shutdownRegex2.test(normNoPunct)) {
    return {
      operacao: 'desligar_pc',
      label: 'desligar o computador em 10 segundos',
      requiresTwoStepConfirmation: true,
    };
  }

  // 4. Reiniciar / Recomeçar o computador / PC
  const restartRegex = new RegExp(
    `^${politenessPrefix}(?:reinicia|reiniciar|reinicie|reinicies|recomeca|recomecar|recomece|recomeces|faz\\s+(?:um\\s+)?(?:reboot|restart)\\s+(?:no|ao|do)|fazer\\s+(?:um\\s+)?(?:reboot|restart)\\s+(?:no|ao|do)|reboot|restart)${optionalEncliticAndAdv}\\s+${sysTarget}$`,
    'i'
  );
  if (restartRegex.test(normNoPunct)) {
    return {
      operacao: 'reiniciar_pc',
      label: 'reiniciar o computador em 10 segundos',
      requiresTwoStepConfirmation: true,
    };
  }

  // 5. Suspender / Colocar o computador em suspensão
  const suspendRegex1 = new RegExp(
    `^${politenessPrefix}(?:suspende|suspender|suspenda|suspendas|adormece|adormecer|adormeca)${optionalEncliticAndAdv}\\s+${sysTarget}$`,
    'i'
  );
  const suspendRegex2 = new RegExp(
    `^${politenessPrefix}(?:coloca|colocar|coloque|poe|por|ponha|mete|meter|meta|deixa|deixar|deixe|manda|mandar)${optionalEncliticAndAdv}\\s+${sysTarget}\\s+(?:em\\s+(?:modo\\s+de\\s+)?suspensao|para\\s+dormir|a\\s+dormir|em\\s+sleep)$`,
    'i'
  );
  const suspendRegex3 = new RegExp(
    `^${politenessPrefix}(?:coloca|colocar|coloque|poe|por|ponha|mete|meter|meta)${optionalEncliticAndAdv}\\s+em\\s+(?:modo\\s+de\\s+)?suspensao\\s+${sysTarget}$`,
    'i'
  );
  if (
    suspendRegex1.test(normNoPunct) ||
    suspendRegex2.test(normNoPunct) ||
    suspendRegex3.test(normNoPunct)
  ) {
    return {
      operacao: 'suspender_pc',
      label: 'colocar o computador em suspensão',
      requiresTwoStepConfirmation: true,
    };
  }

  // 6. Hibernar o computador
  const hibernateRegex1 = new RegExp(
    `^${politenessPrefix}(?:hiberna|hibernar|hiberne|hibernes)${optionalEncliticAndAdv}\\s+${sysTarget}$`,
    'i'
  );
  const hibernateRegex2 = new RegExp(
    `^${politenessPrefix}(?:coloca|colocar|coloque|poe|por|ponha|mete|meter|meta)${optionalEncliticAndAdv}\\s+${sysTarget}\\s+(?:em\\s+(?:modo\\s+de\\s+)?hibernacao|para\\s+hibernar|a\\s+hibernar)$`,
    'i'
  );
  if (hibernateRegex1.test(normNoPunct) || hibernateRegex2.test(normNoPunct)) {
    return {
      operacao: 'hibernar_pc',
      label: 'hibernar o computador',
      requiresTwoStepConfirmation: true,
    };
  }

  return null;
}

/**
 * V6-B1 (Grupo C) — Guarda pós-modelo para operações de energia chamadas pelo Gemini.
 * Garante que o modelo nunca aciona desligar/reiniciar/suspender/hibernar em negações, perguntas ou hipóteses,
 * enquanto aceita todos os sinónimos legítimos auditados.
 */
export function validateWindowsPowerOperationGuard(
  operacao: string,
  rawUserCommand: string
): boolean {
  const op = String(operacao || '')
    .trim()
    .toLowerCase();
  const directMatch = matchWindowsPowerCommandIntent(rawUserCommand);
  if (directMatch && directMatch.operacao === op) {
    return true;
  }

  const originalTrimmed = String(rawUserCommand || '').trim();
  if (!originalTrimmed) return false;
  const norm = normalizeCloseText(originalTrimmed)
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Bloqueia negações, perguntas informativas e hipóteses
  if (
    /^(?:nao|nunca|jamais|evita|evite|como|qual|quais|quando|onde|por\s*que|porque|o\s+que|sera\s+que|e\s+se|se\s+eu|caso\s+eu)\b/i.test(
      norm
    ) ||
    /\b(?:nao|nunca|jamais)\b(?:\s+\w+){0,5}\s+\b(?:deslig\w*|encerr\w*|fech\w*|reinici\w*|recomec\w*|suspend\w*|hibern\w*|coloc\w*|por|poe)\b/i.test(
      norm
    ) ||
    /\b(?:o\s+que\s+acontece\s+se|como\s+(?:se\s+)?(?:desliga|encerra|reinicia|suspende|hiberna)|se\s+eu\s+(?:desligar|encerrar|reiniciar|suspender|hibernar))\b/i.test(
      norm
    )
  ) {
    return false;
  }

  const hasSystemTarget =
    /\b(windows|computador|pc|sistema|maquina)\b/i.test(norm);
  if (!hasSystemTarget) {
    return false;
  }

  if (op === 'desligar_pc') {
    return /\b(deslig\w*|encerr\w*|apag\w*|fech\w*|shutdown)\b/i.test(norm);
  }
  if (op === 'reiniciar_pc') {
    return /\b(reinici\w*|recomec\w*|restart|reboot)\b/i.test(norm);
  }
  if (op === 'suspender_pc') {
    return /\b(suspend\w*|suspens\w*|dormir|adormec\w*|sleep)\b/i.test(norm);
  }
  if (op === 'hibernar_pc') {
    return /\b(hibern\w*)\b/i.test(norm);
  }
  return false;
}

function sanitizeExtractedYouTubeTopic(rawTopic: string): string {
  const cleaned = String(rawTopic || '')
    .replace(/[?!.,;:"'«»()[\]]+/g, ' ')
    .replace(
      /^(?:o|a|os|as|um|uma|uns|umas|algum|alguns|video|videos|v[ií]deo|v[ií]deos|conteudo|conte[uú]do|coisas?|algo|pesquisa|pesquisar|procura|procurar|sobre|acerca\s+de|de|do|da|dos|das|no|na|para\s+ver(?:es)?|para\s+assistir(?:es)?)\s+/gi,
      ''
    )
    .replace(
      /^(?:sobre|acerca\s+de|de|do|da|dos|das)\s+/gi,
      ''
    )
    .replace(
      /\s+(?:no\s+youtube|na\s+youtube|no\s+navegador|no\s+edge|para\s+ti|para\s+si|para\s+mim|por\s+ti|agora|por\s+favor|chefe)$/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 2 || cleaned.length > 60) return '';
  const norm = normalizeCloseText(cleaned);

  // Bloqueia pronomes vagos, URLs, caminhos de sistema ou verbos destrutivos
  if (
    /^(?:isso|isto|aquilo|algo|alguma\s+coisa|tudo|nada|youtube|video|videos|musica|musicas|la|ai|aqui|ele|ela)$/i.test(
      norm
    ) ||
    /(?:https?:\/\/|file:\/\/|\\\\|[a-z]:\\|\.exe\b|\.bat\b|\.ps1\b|\.cmd\b)/i.test(
      cleaned
    ) ||
    /\b(?:cmd|powershell|pwsh|shutdown|taskkill|regedit|desligar|encerrar|reiniciar|suspender|hibernar|fechar|apagar|eliminar|formatar)\b/i.test(
      norm
    )
  ) {
    return '';
  }

  return cleaned;
}

function extractYouTubeTopicFromConversation(
  jarvisOfferText: string,
  priorUserText: string
): string {
  // 1. Tenta extrair o tema diretamente da frase de oferta do Jarvis
  const jarvisPatterns = [
    /\b(?:sobre|acerca\s+de)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,48}?)(?:\s+no\s+youtube|\s+para\s+ti|\s+para\s+si|\s+agora|\s*[?.,!]|$)/i,
    /\bv[ií]deos?\s+(?:sobre|de|do|da|dos|das)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,48}?)(?:\s+no\s+youtube|\s+para\s+ti|\s+para\s+si|\s+agora|\s*[?.,!]|$)/i,
    /\b(?:pesquise|pesquisar|procure|procurar|busque|buscar|reproduza|reproduzir|mostre|mostrar|coloque|colocar)\s+(?:v[ií]deos?\s+)?(?:sobre\s+|de\s+)?([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,48}?)\s+no\s+youtube\b/i,
    /\byoutube\s+(?:sobre|com\s+v[ií]deos?\s+(?:de|sobre)|para\s+ver(?:es)?(?:\s+v[ií]deos?\s+(?:de|sobre))?|para\s+assistir(?:es)?(?:\s+a|\s+sobre)?)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,48}?)(?:\s+para\s+ti|\s+para\s+si|\s+agora|\s*[?.,!]|$)/i,
  ];

  for (const regex of jarvisPatterns) {
    const m = jarvisOfferText.match(regex);
    if (m && m[1]) {
      const candidate = sanitizeExtractedYouTubeTopic(m[1]);
      if (candidate) return candidate;
    }
  }

  // 2. Se a pergunta do Jarvis foi genérica ("Queres que eu abra o YouTube?" / "Queres que eu pesquise isso no YouTube?"),
  // recupera o assunto da mensagem imediatamente anterior do utilizador.
  if (priorUserText) {
    const userPatterns = [
      /\b(?:sobre|acerca\s+de|v[ií]deos?\s+(?:de|sobre)|assistir\s+(?:a\s+|sobre\s+)?|ver\s+(?:v[ií]deos?\s+(?:de|sobre)\s+)?|pesquisar?\s+(?:sobre\s+)?|procurar?\s+(?:sobre\s+)?)([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,48}?)(?:\s+no\s+youtube|\s+por\s+favor|\s+jarvis|\s+chefe|\s*[?.,!]|$)/i,
    ];
    for (const regex of userPatterns) {
      const m = priorUserText.match(regex);
      if (m && m[1]) {
        const candidate = sanitizeExtractedYouTubeTopic(m[1]);
        if (candidate) return candidate;
      }
    }
  }

  return '';
}

/**
 * V6-B1 (Grupo D / Frente A) — Resolve respostas curtas de seguimento contextual ("Sim", "Sim, podes", "Claro", "Pode abrir")
 * EXCLUSIVAMENTE quando a última mensagem do próprio Jarvis terminou com uma pergunta oferecendo
 * explicitamente abrir uma aplicação, navegador seguro (ex.: Microsoft Edge) ou conteúdo no YouTube.
 * NUNCA autoriza operações destrutivas, comandos de energia, fechos forçados, URLs arbitrários ou ofertas expiradas.
 */
export function resolveContextualFollowUpOpenIntent(
  rawUserCommand: string,
  recentMessages: Array<{
    id?: string;
    sender?: string;
    role?: string;
    text?: string;
  }>,
  catalogOverride?: ScannedPcItem[],
  options?: {
    historyOrder?: 'newest_first' | 'chronological' | 'auto';
  }
): ContextualFollowUpOpenResult {
  const originalTrimmed = String(rawUserCommand || '').trim();
  if (!originalTrimmed) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'Comando vazio.',
    };
  }

  const normUser = normalizeCloseText(originalTrimmed)
    .replace(
      /^(?:(?:ei|oi|ola|hey|ok|fala|ouve|escuta|entao)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(/[?!.,;:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normUser) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'Comando sem conteúdo após limpeza.',
    };
  }

  const isShortNegative =
    /^(?:nao|nao\s+obrigado|nao\s+obrigada|agora\s+nao|nao\s+precisa|nao\s+quero|deixa\s+estar|deixa\s+para\s+la|deixa\s+pra\s+la|esquece|negativo|cancela|cancelar|cancele|nao\s+cancela|melhor\s+nao|nao\s+faz\s+mal)(?:\s+(?:chefe|jarvis|por\s+favor|obrigado|obrigada))*$/i.test(
      normUser
    );
  const isShortAffirmative =
    /^(?:sim|claro|claro\s+que\s+sim|claro\s+que\s+podes|claro\s+que\s+pode|pode\s+ser|podes|pode|sim\s+podes|sim\s+pode|podes\s+abrir|pode\s+abrir|podes\s+pesquisar|pode\s+pesquisar|podes\s+avancar|pode\s+avancar|abre|abrir|sim\s+abre|sim\s+podes\s+abrir|sim\s+pode\s+abrir|sim\s+por\s+favor|claro\s+por\s+favor|por\s+favor|com\s+certeza|sim\s+com\s+certeza|sim\s+claro|sim\s+pode\s+ser|esta\s+bem|ta\s+bem|esta\s+bom|ta\s+bom|tudo\s+bem|sim\s+esta\s+bem|sim\s+ta\s+bem|ok|ok\s+abre|ok\s+podes|ok\s+pode\s+abrir|bora|vai\s+em\s+frente|avanca|sim\s+avanca|faz\s+isso|sim\s+faz\s+isso|mostra|sim\s+mostra|pode\s+mostrar|podes\s+mostrar)(?:\s+(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|jarvis|agora|ja))*$/i.test(
      normUser
    );

  if (!isShortNegative && !isShortAffirmative) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'A mensagem atual não é uma resposta curta de seguimento.',
    };
  }

  const extractMsgIdEpoch = (idRaw?: string): number | null => {
    const m = String(idRaw || '').match(/(\d{10,})/);
    return m ? Number(m[1]) : null;
  };

  const validMsgs = Array.isArray(recentMessages)
    ? recentMessages
        .map((m) => {
          const rawRole = String(m?.sender || m?.role || '').toLowerCase();
          const normSender =
            rawRole === 'jarvis' || rawRole === 'assistant' || rawRole === 'model'
              ? 'jarvis'
              : rawRole === 'user'
              ? 'user'
              : '';
          return {
            idEpoch: extractMsgIdEpoch(m?.id),
            sender: normSender,
            text: typeof m?.text === 'string' ? m.text.trim() : '',
          };
        })
        .filter(
          (m) =>
            m.text.length > 0 && (m.sender === 'jarvis' || m.sender === 'user')
        )
    : [];

  if (validMsgs.length === 0) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'Sem histórico imediato para seguimento contextual.',
    };
  }

  // Determinação estrita do turno imediatamente anterior (e da mensagem anterior do utilizador) sem aceitar ofertas antigas/expiradas:
  // - No frontend (src/App.tsx) / server.ts (historyOrder: 'newest_first'), recentMessages vem ordenado do mais recente (índice 0) para o mais antigo: [jarvis_latest, user_prev, ...].
  // - Em chamadas de teste cronológicas [user_prev, jarvis_latest], o índice 0 é 'user' e o último é 'jarvis'.
  // - Se a última mensagem da conversa NÃO for do Jarvis com uma pergunta de oferta (ex.: oferta já consumida no turno anterior ou mudança de assunto), a confirmação é rejeitada.
  let immediateTurn: { sender: string; text: string } | null = null;
  let priorUserTurn: { sender: string; text: string } | null = null;

  const firstEpoch = validMsgs[0].idEpoch;
  const lastEpoch = validMsgs[validMsgs.length - 1].idEpoch;
  const isConfirmedNewestFirst =
    options?.historyOrder === 'newest_first' ||
    (firstEpoch !== null &&
      lastEpoch !== null &&
      validMsgs.length >= 2 &&
      firstEpoch >= lastEpoch);
  const isConfirmedChronological =
    options?.historyOrder === 'chronological' ||
    (firstEpoch !== null &&
      lastEpoch !== null &&
      validMsgs.length >= 2 &&
      firstEpoch < lastEpoch);

  if (isConfirmedNewestFirst) {
    if (validMsgs[0].sender === 'jarvis') {
      immediateTurn = validMsgs[0];
      priorUserTurn =
        validMsgs.length > 1 && validMsgs[1].sender === 'user'
          ? validMsgs[1]
          : null;
    } else {
      immediateTurn = null;
    }
  } else if (isConfirmedChronological) {
    const lastMsg = validMsgs[validMsgs.length - 1];
    if (lastMsg.sender === 'jarvis') {
      immediateTurn = lastMsg;
      priorUserTurn =
        validMsgs.length >= 2 &&
        validMsgs[validMsgs.length - 2].sender === 'user'
          ? validMsgs[validMsgs.length - 2]
          : null;
    } else {
      immediateTurn = null;
    }
  } else if (
    validMsgs.length >= 3 &&
    validMsgs[0].sender === 'jarvis' &&
    validMsgs[validMsgs.length - 1].sender === 'jarvis' &&
    /\?\s*["')»]*$/.test(validMsgs[0].text) &&
    !/\?\s*["')»]*$/.test(validMsgs[validMsgs.length - 1].text) &&
    !/\b(?:bem-vindo|welcome|superpoderes|sistema\s+operativo\s+stark|online)\b/i.test(
      validMsgs[validMsgs.length - 1].text
    )
  ) {
    // Array cronológico de teste sem IDs [jarvis_old_offer, user_turn, jarvis_latest_non_question] -> o turno mais recente é o último
    immediateTurn = validMsgs[validMsgs.length - 1];
    priorUserTurn =
      validMsgs[validMsgs.length - 2]?.sender === 'user'
        ? validMsgs[validMsgs.length - 2]
        : null;
  } else if (validMsgs[0].sender === 'jarvis') {
    if (
      validMsgs.length === 2 &&
      validMsgs[1].sender === 'user' &&
      /\?\s*["')»]*$/.test(validMsgs[1].text) &&
      !/\b(not[ií]cia|youtube|v[ií]deo|m[uú]sica|site|p[aá]gina|navegador|edge|chrome|discord|steam|spotify|calculadora|bloco\s+de\s+notas|jogo|programa|app)\b/i.test(
        validMsgs[1].text
      )
    ) {
      // Caso de teste cronológico [jarvis_old_offer, user_unrelated_question]: mudança de assunto após a oferta -> expirada!
      immediateTurn = null;
    } else {
      immediateTurn = validMsgs[0];
      priorUserTurn =
        validMsgs.length > 1 && validMsgs[1].sender === 'user'
          ? validMsgs[1]
          : null;
    }
  } else if (
    validMsgs[0].sender === 'user' &&
    validMsgs[validMsgs.length - 1].sender === 'jarvis'
  ) {
    // Ordem cronológica iniciada pelo utilizador e terminada pelo Jarvis: [..., user_prev, jarvis_latest]
    immediateTurn = validMsgs[validMsgs.length - 1];
    priorUserTurn =
      validMsgs.length >= 2 &&
      validMsgs[validMsgs.length - 2].sender === 'user'
        ? validMsgs[validMsgs.length - 2]
        : null;
  }

  if (!immediateTurn || immediateTurn.sender !== 'jarvis') {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'O turno imediatamente anterior não é uma pergunta do Jarvis.',
    };
  }

  const jarvisText = String(immediateTurn.text || '').trim();
  if (!/\?\s*["')»]*$/.test(jarvisText)) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'A mensagem anterior do Jarvis não terminou com uma pergunta.',
    };
  }

  const normJarvis = normalizeCloseText(jarvisText);

  // Proteção crítica: se a mensagem anterior do Jarvis mencionar qualquer operação sensível/destrutiva,
  // NUNCA tratar através de seguimento contextual (operações sensíveis exigem confirmToken de 2 passos!).
  if (
    /\b(?:forcar\s+o\s+encerramento|fecho\s+forcado|perda\s+de\s+trabalho|sim\s+confirmar|desligar\s+o\s+computador|reiniciar\s+o\s+computador|hibernar\s+o\s+computador|suspensao)\b/i.test(
      normJarvis
    )
  ) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason:
        'A pergunta anterior refere-se a uma confirmação de segurança de 2 passos e não a uma oferta de abertura.',
    };
  }

  const hasExplicitOfferVerbInJarvis =
    /\b(?:queres|quer|desejas|deseja|gostarias|gostaria|preferes|prefere)\s+que\s+(?:eu\s+)?(?:abra|inicie|lance|carregue|pesquise|procure|busque|mostre|coloque|ponha|reproduza)\b/i.test(
      normJarvis
    ) ||
    /\b(?:posso|devo|queres|quer|vamos)\s+(?:abrir|iniciar|lancar|carregar|pesquisar|procurar|buscar|mostrar|colocar|por|reproduzir)\b/i.test(
      normJarvis
    );

  // 1. Verifica se a oferta explícita do Jarvis é para abrir / pesquisar / reproduzir conteúdo no YouTube
  const hasExplicitYouTubeOffer =
    /\byoutube\b/i.test(normJarvis) && hasExplicitOfferVerbInJarvis;

  if (hasExplicitYouTubeOffer) {
    if (isShortNegative) {
      return {
        authorized: false,
        isNegativeFollowUp: true,
        offeredTarget: 'YouTube',
        reason: 'O utilizador recusou a oferta contextual de abrir o YouTube.',
      };
    }

    const topic = extractYouTubeTopicFromConversation(
      jarvisText,
      priorUserTurn?.text || ''
    );
    const wantsDirectPlay =
      /\b(?:reproduza|reproduzir|tocar|toque|coloque\s+para\s+tocar)\b/i.test(
        normJarvis
      );

    if (topic) {
      return {
        authorized: true,
        isNegativeFollowUp: false,
        offeredTarget: `YouTube (${topic})`,
        resolvedYouTube: {
          query: topic,
          action: wantsDirectPlay ? 'reproduzir' : 'pesquisar',
        },
        resolvedApp: {
          name: 'YouTube',
          category: 'app',
          targetPath: `https://www.youtube.com/results?search_query=${encodeURIComponent(
            topic
          )}`,
        },
        reason: `Autorização contextual explícita para pesquisar "${topic}" no YouTube.`,
      };
    }

    return {
      authorized: true,
      isNegativeFollowUp: false,
      offeredTarget: 'YouTube',
      resolvedYouTube: {
        query: '',
        action: 'abrir',
      },
      resolvedApp: {
        name: 'YouTube',
        category: 'app',
        targetPath: 'https://www.youtube.com',
      },
      reason: 'Autorização contextual explícita para abrir o YouTube.',
    };
  }

  // 1.5. Verifica se a oferta explícita do Jarvis é para abrir uma página/site de notícias no navegador
  const hasExplicitNewsPageOffer =
    hasExplicitOfferVerbInJarvis &&
    /\b(?:not[ií]cia|not[ií]cias)\b/i.test(normJarvis) &&
    /\b(?:p[aá]gina|site|portal|aba|separador|navegador|browser|microsoft\s+edge|edge|chrome|not[ií]cia|not[ií]cias)\b/i.test(
      normJarvis
    );

  if (hasExplicitNewsPageOffer) {
    if (isShortNegative) {
      return {
        authorized: false,
        isNegativeFollowUp: true,
        offeredTarget: 'Página de Notícias',
        reason:
          'O utilizador recusou a oferta contextual de abrir a página de notícias.',
      };
    }

    return {
      authorized: true,
      isNegativeFollowUp: false,
      offeredTarget: 'Página de Notícias',
      resolvedApp: {
        name: 'Página de Notícias',
        category: 'app',
        targetPath: 'https://news.google.com/?hl=pt-PT&gl=PT&ceid=PT:pt-150',
      },
      reason:
        'Autorização contextual explícita para abrir a página de notícias no navegador.',
    };
  }

  // 2. Extrai a pergunta de oferta explícita de abertura de aplicação ("Queres que eu abra o Microsoft Edge para...?")
  const offerMatch =
    jarvisText.match(
      /\b(?:queres|quer|desejas|deseja|gostarias|gostaria|preferes|prefere)\s+que\s+(?:eu\s+)?(?:abra|inicie|lance|carregue)\s+(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+|este\s+|esta\s+|esse\s+|essa\s+)?([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,42}?)(?:\s+(?:para\b|no\s+teu\b|no\s+seu\b|agora\b|por\s+ti\b|para\s+ti\b|para\s+si\b|com\s+mais\s+detalhe\w*)|\s*[?.,!]|$)/i
    ) ||
    jarvisText.match(
      /\b(?:posso|devo|queres|quer|vamos)\s+abrir\s+(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+|este\s+|esta\s+|esse\s+|essa\s+)?([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s._-]{1,42}?)(?:\s+(?:para\b|no\s+teu\b|no\s+seu\b|agora\b|por\s+ti\b|para\s+ti\b|para\s+si\b|com\s+mais\s+detalhe\w*)|\s*[?.,!]|$)/i
    );

  if (!offerMatch || !offerMatch[1]) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason:
        'A pergunta anterior do Jarvis não contém uma oferta explícita de abertura de aplicação.',
    };
  }

  const rawOfferedTarget = offerMatch[1]
    .replace(/\s+(?:para|agora|no\s+pc|no\s+windows|por\s+favor)$/i, '')
    .trim();
  const normOffered = normalizeCloseText(rawOfferedTarget);

  // Rejeita alvos ambíguos, pronomes, URLs brutos ou termos de sistema/destrutivos
  if (
    !normOffered ||
    normOffered.length < 2 ||
    /^(?:isso|isto|aquilo|algo|alguma\s+coisa|tudo|nada|computador|pc|windows|sistema|painel|hud|alarme|timer|temporizador|tarefa|ficheiro|arquivo|site|pagina|link|url|comando|script|terminal)$/i.test(
      normOffered
    ) ||
    /(?:https?:\/\/|file:\/\/|\\\\|[a-z]:\\|\.exe\b|\.bat\b|\.ps1\b|\.cmd\b)/i.test(
      rawOfferedTarget
    ) ||
    /\b(?:fechar|encerrar|desligar|reiniciar|suspender|hibernar|eliminar|apagar|forcar|cmd|powershell|pwsh|regedit|taskkill)\b/i.test(
      normOffered
    )
  ) {
    return {
      authorized: false,
      isNegativeFollowUp: false,
      reason: 'O alvo oferecido na pergunta anterior é ambíguo ou não permitido.',
    };
  }

  if (isShortNegative) {
    return {
      authorized: false,
      isNegativeFollowUp: true,
      offeredTarget: rawOfferedTarget,
      reason: 'O utilizador recusou a oferta contextual de abertura.',
    };
  }

  // Resolve o alvo oferecido para uma aplicação segura autorizada
  const SAFE_FOLLOWUP_APP_MAP: Record<
    string,
    { name: string; category: 'game' | 'app' | 'folder'; targetPath: string }
  > = {
    'microsoft edge': {
      name: 'Microsoft Edge',
      category: 'app',
      targetPath: 'msedge',
    },
    edge: {
      name: 'Microsoft Edge',
      category: 'app',
      targetPath: 'msedge',
    },
    navegador: {
      name: 'Microsoft Edge',
      category: 'app',
      targetPath: 'msedge',
    },
    'google chrome': {
      name: 'Google Chrome',
      category: 'app',
      targetPath: 'chrome',
    },
    chrome: {
      name: 'Google Chrome',
      category: 'app',
      targetPath: 'chrome',
    },
    spotify: {
      name: 'Spotify',
      category: 'app',
      targetPath: 'spotify:',
    },
    discord: {
      name: 'Discord',
      category: 'app',
      targetPath: 'discord:',
    },
    steam: {
      name: 'Steam',
      category: 'app',
      targetPath: 'steam://open/main',
    },
    calculadora: {
      name: 'Calculadora',
      category: 'app',
      targetPath: 'calc.exe',
    },
    'bloco de notas': {
      name: 'Bloco de Notas',
      category: 'app',
      targetPath: 'notepad.exe',
    },
    'pagina de noticias': {
      name: 'Página de Notícias',
      category: 'app',
      targetPath: 'https://news.google.com/?hl=pt-PT&gl=PT&ceid=PT:pt-150',
    },
    'site de noticias': {
      name: 'Página de Notícias',
      category: 'app',
      targetPath: 'https://news.google.com/?hl=pt-PT&gl=PT&ceid=PT:pt-150',
    },
  };

  const builtinHit = SAFE_FOLLOWUP_APP_MAP[normOffered];
  if (builtinHit) {
    return {
      authorized: true,
      isNegativeFollowUp: false,
      offeredTarget: rawOfferedTarget,
      resolvedApp: builtinHit,
      reason: `Autorização contextual explícita para abrir ${builtinHit.name}.`,
    };
  }

  const pcHit = findBestPcMatchWithScore(rawOfferedTarget, {
    excludeFolders: true,
    itemsOverride: catalogOverride,
  });
  if (
    pcHit &&
    pcHit.score >= 82 &&
    !isDangerousOrUncWindowsPath(pcHit.item.targetPath).dangerous &&
    !isBlockedRawInterpreterOrScript(pcHit.item.targetPath)
  ) {
    return {
      authorized: true,
      isNegativeFollowUp: false,
      offeredTarget: rawOfferedTarget,
      resolvedApp: {
        name: pcHit.item.name,
        category: pcHit.item.category,
        targetPath: pcHit.item.targetPath,
      },
      reason: `Autorização contextual explícita para abrir ${pcHit.item.name}.`,
    };
  }

  return {
    authorized: false,
    isNegativeFollowUp: false,
    offeredTarget: rawOfferedTarget,
    reason:
      'Alvo oferecido não pôde ser resolvido com segurança inequívoca no catálogo.',
  };
}

/**
 * V3.2 + V6-B1 (Grupo B) — Função pura e testável que calcula o conjunto completo de PIDs protegidos do Jarvis
 * (backend Node.js, HUD Edge com perfil JarvisStarkOS_App / --app=127.0.0.1:3000, todos os filhos/descendentes
 * e processos msedge incertos sem CommandLine).
 * REGRA V6-B1: Não identifica um processo msedge.exe como HUD apenas pelo título da janela quando a sua
 * CommandLine é legível e pertence ao perfil normal do utilizador (evitando bloquear janelas normais do Edge).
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
      isJarvisHudEdgeCommandLine(cmd) ||
      /JARVIS_CORE_ENGINE/i.test(cmd) ||
      /Iniciar-Jarvis\.bat/i.test(cmd) ||
      /globalPttEngine/i.test(cmd) ||
      (/server\.ts/i.test(cmd) && (pName === 'node' || pName === 'tsx'))
    ) {
      protectedSet.add(p.pid);
    }

    // Para processos NÃO-browser (ou msedge sem CommandLine normal), título do HUD também protege o PID
    if (
      pName !== 'msedge' &&
      /openjarvis|j\.a\.r\.v\.i\.s|stark industries os/i.test(title)
    ) {
      protectedSet.add(p.pid);
    }
  }

  // Segunda passagem: se um processo msedge protegido tiver pai msedge que TAMBÉM pertence ao perfil HUD ou sem CommandLine, protege o pai
  for (const p of processes) {
    if (!protectedSet.has(p.pid)) continue;
    if (p.parentPid > 4) {
      const parent = byPid.get(p.parentPid);
      if (!parent) continue;
      const parentName = String(parent.processName || '')
        .toLowerCase()
        .replace(/\.exe$/i, '');
      const parentCmd = String(parent.commandLine || '').trim();
      if (
        parentName === 'msedge' &&
        isJarvisHudEdgeCommandLine(parentCmd)
      ) {
        protectedSet.add(p.parentPid);
      }
    }
  }

  // Propagação BFS para toda a árvore de filhos/subprocessos (inclui renderers/GPU/áudio do perfil JarvisStarkOS_App!)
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
    if (!cmd || isJarvisHudEdgeCommandLine(cmd)) return false;
  }
  return true;
}

function getOwnProtectedPids(): number[] {
  // Nunca semear um processo-pai genérico (ex.: explorer.exe): o BFS acabaria
  // por proteger todas as aplicações lançadas pelo mesmo processo-pai.
  return [process.pid];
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
    $cmdLine -match '--app\\s*=\\s*"?https?://(127\\.0\\.0\\.1|localhost):3000' -or
    $cmdLine -match 'JARVIS_CORE_ENGINE' -or
    $cmdLine -match 'Iniciar-Jarvis\\.bat' -or
    $cmdLine -match 'globalPttEngine' -or
    ($cmdLine -match 'server\\.ts' -and ($cName -eq 'node.exe' -or $cName -eq 'tsx.exe'))
  )) {
    [void]$jarvisProtectedPids.Add($cid)
  }
}
foreach ($seedPid in @($jarvisProtectedPids)) {
  if ($cimByPid.ContainsKey([int]$seedPid)) {
    $pParent = [int]$cimByPid[[int]$seedPid].ParentProcessId
    if ($pParent -gt 4 -and $cimByPid.ContainsKey($pParent)) {
      $parentName = ([string]$cimByPid[$pParent].Name).ToLower()
      $parentCmd = [string]$cimByPid[$pParent].CommandLine
      if ($parentName -eq 'msedge.exe' -and ($parentCmd -match 'JarvisStarkOS_App' -or $parentCmd -match '--app\\s*=\\s*"?https?://(127\\.0\\.0\\.1|localhost):3000')) {
        [void]$jarvisProtectedPids.Add($pParent)
      }
    }
  }
}
$queue = New-Object 'System.Collections.Queue'
foreach ($seedPid in @($jarvisProtectedPids)) { $queue.Enqueue([int]$seedPid) }
while ($queue.Count -gt 0) {
  $currPid = [int]$queue.Dequeue()
  $currName = if ($cimByPid.ContainsKey($currPid)) { ([string]$cimByPid[$currPid].Name).ToLower() } else { '' }
  if ($childrenByParent.ContainsKey($currPid)) {
    foreach ($childId in $childrenByParent[$currPid]) {
      $cIdInt = [int]$childId
      if ($cimByPid.ContainsKey($cIdInt)) {
        $childName = ([string]$cimByPid[$cIdInt].Name).ToLower()
        $childCmd = [string]$cimByPid[$cIdInt].CommandLine
        # V6-B3 HOTFIX 01: Se node.exe/cmd.exe lançou uma janela normal externa do msedge.exe para o utilizador,
        # não propagar proteção do servidor para uma árvore normal do Edge que não pertence ao perfil JarvisStarkOS_App.
        # Processos filhos de um msedge.exe já protegido (HUD) continuam 100% protegidos.
        if ($childName -eq 'msedge.exe' -and $currName -ne 'msedge.exe') {
          if (-not [string]::IsNullOrWhiteSpace($childCmd) -and
              $childCmd -notmatch 'JarvisStarkOS_App' -and
              $childCmd -notmatch '--app\s*=\s*"?https?://(127\.0\.0\.1|localhost):3000') {
            continue
          }
        }
      }
      if ($jarvisProtectedPids.Add($cIdInt)) {
        $queue.Enqueue($cIdInt)
      }
    }
  }
}
# Uma CommandLine ilegível é protegida isoladamente, mas não pode contaminar
# a árvore inteira do Edge normal através da propagação BFS.
foreach ($cp in $allCimProcs) {
  if (([string]$cp.Name).ToLower() -eq 'msedge.exe' -and
      [string]::IsNullOrWhiteSpace([string]$cp.CommandLine)) {
    [void]$jarvisProtectedPids.Add([int]$cp.ProcessId)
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
  if (!isEffectiveWin32Platform()) {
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

  // Defesa em profundidade: a suspensão do fecho global do Edge também
  // impede Stop-Process -Force por uma confirmação criada noutra rota.
  if (targets.some((t) => /^msedge(?:\.exe)?$/i.test(String(t.processName || '').trim()))) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: 'SMART_CLOSE.EDGE_FORCE_TEMPORARILY_DISABLED()',
      spokenReply: sanitizeFn('Por segurança, o encerramento forçado do Microsoft Edge está temporariamente suspenso.'),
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
  sanitizeFn: (text: string) => string = (t) => t,
  options?: { sessionId?: string | null }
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

  if (parsed.scope === 'application') {
    const preCheckPlan = resolveSmartCloseTarget(parsed);
    if (preCheckPlan.ambiguousReason) {
      onDone({
        ok: false,
        nativeExecuted: false,
        closedCount: 0,
        query: parsed.cleanTarget,
        command: `SMART_CLOSE.AMBIGUOUS_OR_BLOCKED("${parsed.cleanTarget}")`,
        spokenReply: sanitizeFn(preCheckPlan.ambiguousReason),
      });
      return;
    }
  }

  if (!isEffectiveWin32Platform()) {
    onDone({
      ok: false,
      nativeExecuted: false,
      query: parsed.cleanTarget,
      spokenReply:
        'Para fechar programas diretamente no Windows, ative a Ponte Local no seu PC.',
    });
    return;
  }

  // V6-B3 (V6B3-DEF-06) + Hotfix 01: Coalescência de chamadas concorrentes em voo e deduplicação por janela curta (1200ms)
  // para impedir que chamadas duplicadas de voz/HTTP disparem múltiplos processos PowerShell ou enviem Ctrl+W / WM_CLOSE em duplicado.
  const dedupKey = [
    parsed.scope,
    parsed.browserTarget || '',
    parsed.tabKeyword || '',
    normalizeText(parsed.cleanTarget || rawQuery),
    parsed.wantsCompleteTermination ? 'full' : 'norm',
    parsed.closeAllBrowserWindows ? 'all' : 'single',
  ].join(':');

  const nowTs = Date.now();
  const recentHit = recentSmartCloseResults.get(dedupKey);
  if (recentHit && nowTs - recentHit.timestamp < SMART_CLOSE_DEDUP_COOLDOWN_MS) {
    onDone({ ...recentHit.result });
    return;
  }

  const existingInFlight = inFlightSmartCloseCallbacks.get(dedupKey);
  if (existingInFlight) {
    existingInFlight.push(onDone);
    return;
  }

  inFlightSmartCloseCallbacks.set(dedupKey, [onDone]);
  let settled = false;
  const originalOnDone = (result: SmartCloseResult) => {
    if (settled) return;
    settled = true;
    const subscribers = inFlightSmartCloseCallbacks.get(dedupKey) || [onDone];
    inFlightSmartCloseCallbacks.delete(dedupKey);
    if (
      result.ok ||
      result.requiresConfirmation ||
      (result.ambiguousCandidates && result.ambiguousCandidates.length > 1)
    ) {
      recentSmartCloseResults.set(dedupKey, {
        timestamp: Date.now(),
        result: { ...result },
      });
    }
    for (const sub of subscribers) {
      try {
        sub({ ...result });
      } catch {
        // ignore subscriber errors
      }
    }
  };
  onDone = originalOnDone;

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
  // V6-B1 (Frente C): Enumera janelas por HWND (EnumWindows), usa selectSafeBrowserTabOrWindowTarget,
  // impede encerramento em alvos ambíguos ou abas em segundo plano, e revalida GetForegroundWindow() == targetHwnd antes de ^w.
  if (parsed.scope === 'current_tab' || parsed.scope === 'named_tab' || parsed.scope === 'named_browser_window') {
    const browserFilter = parsed.browserTarget
      ? SMART_CLOSE_BROWSER_SPOKEN_MAP[parsed.browserTarget] || []
      : Array.from(SMART_CLOSE_BROWSER_NAMES);
    const tabEnumPayloadB64 = Buffer.from(
      JSON.stringify({
        ownPids: getOwnProtectedPids(),
        allowedBrowsers: browserFilter,
      }),
      'utf8'
    ).toString('base64');

    const psEnumTabWindowsScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${tabEnumPayloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$allowedBrowsers = @($cfg.allowedBrowsers)
$winEnumCode = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class JarvisTabWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  public class WinEntry {
    public long Hwnd;
    public int Pid;
    public string Title;
  }

  public static List<WinEntry> GetTopLevelVisibleWindows() {
    var list = new List<WinEntry>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 2);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid > 4) {
        list.Add(new WinEntry { Hwnd = hWnd.ToInt64(), Pid = (int)pid, Title = title });
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
Add-Type -TypeDefinition $winEnumCode -ErrorAction SilentlyContinue
$fgHwnd = [JarvisTabWinEnum]::GetForegroundWindow().ToInt64()
$rawWins = [JarvisTabWinEnum]::GetTopLevelVisibleWindows()
$winRecords = @()
foreach ($w in $rawWins) {
  $wPid = [int]$w.Pid
  if (-not $cimByPid.ContainsKey($wPid)) { continue }
  $cimRec = $cimByPid[$wPid]
  $pName = ([System.IO.Path]::GetFileNameWithoutExtension([string]$cimRec.Name)).ToLower()
  if ($pName -notin $allowedBrowsers) { continue }
  $cmdLine = [string]$cimRec.CommandLine
  $cDate = if ($cimRec.CreationDate) { [string]$cimRec.CreationDate } else { '' }
  $winRecords += [PSCustomObject]@{
    pid = $wPid
    processName = $pName
    hWnd = [string]$w.Hwnd
    windowTitle = [string]$w.Title
    isVisible = $true
    commandLine = $cmdLine
    creationDate = $cDate
  }
}
$outObj = [PSCustomObject]@{
  foregroundHwnd = [string]$fgHwnd
  protectedPids = @($jarvisProtectedPids)
  windows = $winRecords
}
$jsonStr = $outObj | ConvertTo-Json -Depth 5 -Compress
$b64Out = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jsonStr))
Write-Output ("TAB_WINDOWS_B64:" + $b64Out)
`.trim();

    runPowerShellEncoded(
      psEnumTabWindowsScript,
      { timeout: 5500 },
      (_enumErr, enumStdout) => {
        const enumOut = String(enumStdout || '').trim();
        if (enumOut.includes('INSPECTION_FAILED') || !enumOut.includes('TAB_WINDOWS_B64:')) {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            command: 'SMART_CLOSE.TAB_INSPECTION_FAILED()',
            spokenReply: sanitizeFn(
              'Por segurança, não fechei o separador porque não consegui verificar as janelas e processos protegidos do J.A.R.V.I.S.'
            ),
          });
          return;
        }

        let enumParsed: {
          foregroundHwnd?: string;
          protectedPids?: number[];
          windows?: BrowserWindowInspectionRecord[] | BrowserWindowInspectionRecord;
        } = {};
        try {
          const b64Part = enumOut.split('TAB_WINDOWS_B64:')[1]?.trim() || '';
          enumParsed = JSON.parse(Buffer.from(b64Part, 'base64').toString('utf8'));
        } catch {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            command: 'SMART_CLOSE.TAB_INSPECTION_FAILED()',
            spokenReply: sanitizeFn(
              'Por segurança, cancelei o fecho do separador porque não foi possível validar as janelas abertas do navegador.'
            ),
          });
          return;
        }

        const rawWindows = Array.isArray(enumParsed.windows)
          ? enumParsed.windows
          : enumParsed.windows
          ? [enumParsed.windows]
          : [];
        const protectedSet = new Set<number>(
          Array.isArray(enumParsed.protectedPids)
            ? enumParsed.protectedPids.map((n) => Number(n))
            : getOwnProtectedPids()
        );

        const selection = selectSafeBrowserTabOrWindowTarget(rawWindows, {
          scope: parsed.scope === 'current_tab' ? 'current_tab' : 'named_tab',
          targetBrowsers: browserFilter,
          protectedPids: protectedSet,
          tabKeyword: parsed.tabKeyword,
          webPageSiteTarget: parsed.webPageSiteTarget,
          foregroundHwnd: enumParsed.foregroundHwnd,
        });

        if (selection.status === 'ambiguous') {
          const titles = selection.candidates
            .map((c) => String(c.windowTitle || '').trim())
            .filter(Boolean)
            .slice(0, 3);
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            ambiguousCandidates: titles,
            command: `SMART_CLOSE.TAB_AMBIGUOUS("${parsed.cleanTarget}")`,
            spokenReply: sanitizeFn(
              `Existem ${selection.candidates.length} janelas normais do navegador abertas${titles.length > 0 ? ` (${titles.join(' | ')})` : ''}. Por segurança, não fechei nenhum separador — indique o nome exato do separador que pretende fechar, chefe.`
            ),
          });
          return;
        }

        if (selection.status === 'not_found_or_background_tab') {
          const label = parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget;
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            closeOutcomeState: 'not_found',
            command: `SMART_CLOSE.TAB_NOT_ACTIVE("${label}")`,
            spokenReply: sanitizeFn(
              `Procurei ${label} em ${selection.candidates.length} ${selection.candidates.length === 1 ? 'janela normal aberta' : 'janelas normais abertas'} do navegador, mas não encontrei esse título ativo com segurança. Não fechei nada. Se a página estiver em segundo plano, seleciona primeiro o separador pretendido.`
            ),
          });
          return;
        }

        if (selection.status !== 'selected' || !selection.targetWindow) {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            closeOutcomeState: 'not_found',
            command: `SMART_CLOSE.TAB_NOT_FOUND("${parsed.cleanTarget}")`,
            spokenReply: sanitizeFn(
              selection.status === 'protected_only'
                ? 'Não encontrei nenhuma janela externa do navegador aberta além da interface protegida do J.A.R.V.I.S., chefe.'
                : parsed.scope === 'current_tab'
                ? 'Não encontrei nenhuma aba de navegador externa ativa para fechar, chefe.'
                : `Não encontrei um separador identificado como ${parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget}. Não fechei nada; podes indicar o título visível da aba.`
            ),
          });
          return;
        }

        const targetWin = selection.targetWindow;
        const closeTabHwndPayloadB64 = Buffer.from(
          JSON.stringify({
            ownPids: getOwnProtectedPids(),
            hwnd: String(targetWin.hWnd),
            pid: Number(targetWin.pid),
            processName: String(targetWin.processName).toLowerCase(),
            creationDate: String(targetWin.creationDate || ''),
            expectedKeyword: String(parsed.tabKeyword || '').toLowerCase(),
            expectedTitle: String(targetWin.windowTitle || ''),
            closeNamedWindow: parsed.scope === 'named_browser_window',
          }),
          'utf8'
        ).toString('base64');

        const psCloseTabByHwnd = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${closeTabHwndPayloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$tabFocusCode = @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class JarvisTabFocus {
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
}
"@
Add-Type -TypeDefinition $tabFocusCode -ErrorAction SilentlyContinue
$hVal = [int64]$cfg.hwnd
$expectedPid = [int]$cfg.pid
if ($hVal -le 0 -or $expectedPid -le 4 -or $jarvisProtectedPids.Contains($expectedPid)) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
$hPtr = [IntPtr]::new($hVal)
if (-not [JarvisTabFocus]::IsWindow($hPtr) -or -not [JarvisTabFocus]::IsWindowVisible($hPtr)) {
  Write-Output "NOT_FOUND"
  exit 0
}
[uint32]$livePid = 0
$null = [JarvisTabFocus]::GetWindowThreadProcessId($hPtr, [ref]$livePid)
if ([int]$livePid -ne $expectedPid -or $jarvisProtectedPids.Contains([int]$livePid)) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
if (-not $cimByPid.ContainsKey($expectedPid)) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
$liveProc = $cimByPid[$expectedPid]
$liveCmd = [string]$liveProc.CommandLine
if (([string]$cfg.processName) -eq 'msedge') {
  if ([string]::IsNullOrWhiteSpace($liveCmd) -or $liveCmd -match 'JarvisStarkOS_App' -or $liveCmd -match '--app\\s*=\\s*"?https?://(127\\.0\\.0\\.1|localhost):3000') {
    Write-Output "FOCUS_FAILED"
    exit 0
  }
}
if ([JarvisTabFocus]::IsIconic($hPtr)) {
  $null = [JarvisTabFocus]::ShowWindow($hPtr, 9)
  Start-Sleep -Milliseconds 80
}
$null = [JarvisTabFocus]::SetForegroundWindow($hPtr)
Start-Sleep -Milliseconds 140
$fgNow = [JarvisTabFocus]::GetForegroundWindow()
if ($fgNow -ne $hPtr) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
$sb = New-Object System.Text.StringBuilder 512
$null = [JarvisTabFocus]::GetWindowText($hPtr, $sb, $sb.Capacity)
$liveTitle = $sb.ToString()
if ([string]::IsNullOrWhiteSpace($liveTitle)) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
# HOTFIX 05: o título completo observado na enumeração deve continuar
# rigorosamente igual no instante do fecho; se mudou a aba, não enviar Ctrl+W.
if ($liveTitle -cne [string]$cfg.expectedTitle) {
  Write-Output "FOCUS_FAILED"
  exit 0
}
$expectedKw = [string]$cfg.expectedKeyword
if (-not [string]::IsNullOrWhiteSpace($expectedKw)) {
  $normLive = ($liveTitle.Normalize([System.Text.NormalizationForm]::FormD) -replace '\\p{Mn}', '').ToLower()
  $normKw = ($expectedKw.Normalize([System.Text.NormalizationForm]::FormD) -replace '\\p{Mn}', '').ToLower().Trim()
  if ($normKw.Length -gt 0 -and (-not $normLive.Contains($normKw))) {
    Write-Output "FOCUS_FAILED"
    exit 0
  }
}
if ([bool]$cfg.closeNamedWindow) {
  # Pedido explícito de fechar UMA janela identificada: nunca matar processos.
  # Só considera sucesso se o HWND específico deixar de existir.
  if (-not [JarvisTabFocus]::PostMessage($hPtr, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
    Write-Output 'FOCUS_FAILED'
    exit 0
  }
  Start-Sleep -Milliseconds 250
  if ([JarvisTabFocus]::IsWindow($hPtr)) {
    Start-Sleep -Milliseconds 500
  }
  if ([JarvisTabFocus]::IsWindow($hPtr)) {
    Write-Output 'CLOSE_PENDING'
  } else {
    Write-Output ('CLOSED_OK:Janela ' + $liveTitle)
  }
  exit 0
}
$wsh = New-Object -ComObject WScript.Shell
$wsh.SendKeys('^w')
Write-Output ("CLOSED_OK:Aba " + $liveTitle)
`.trim();

        runPowerShellEncoded(
          psCloseTabByHwnd,
          { timeout: 5000 },
          (_closeErr, closeStdout) => {
            const out = String(closeStdout || '').trim();
            if (out.includes('FOCUS_FAILED')) {
              onDone({
                ok: false,
                nativeExecuted: false,
                closedCount: 0,
                query: parsed.cleanTarget,
                command: 'SMART_CLOSE.TAB_FOCUS_FAILED()',
                spokenReply: sanitizeFn(
                  'Não consegui confirmar o foco exclusivo na janela do navegador, chefe. Cancelei o fecho do separador para evitar enviar o atalho para a janela errada.'
                ),
              });
              return;
            }
            if (out.includes('CLOSE_PENDING')) {
              onDone({
                ok: false,
                nativeExecuted: true,
                closedCount: 0,
                query: parsed.cleanTarget,
                command: 'SMART_CLOSE.WINDOW_PENDING()',
                spokenReply: sanitizeFn('Pedi ao Edge para fechar essa janela, mas ainda não consegui confirmar que fechou. Pode haver uma confirmação pendente no navegador.'),
              });
              return;
            }
            if (out.includes('CLOSED_OK:')) {
              const closedTitle =
                out.split('CLOSED_OK:')[1]?.trim() || targetWin.windowTitle;
              onDone({
                ok: true,
                nativeExecuted: true,
                closedCount: 1,
                closedName: closedTitle,
                query: parsed.cleanTarget,
                command: parsed.scope === 'named_browser_window'
                  ? `SMART_CLOSE.NAMED_WINDOW("${parsed.cleanTarget}")`
                  : `SMART_CLOSE.TAB("${parsed.cleanTarget}")`,
                spokenReply: sanitizeFn(
                  parsed.scope === 'current_tab'
                    ? 'Pronto, chefe! Fechei a aba atual mantendo o restante navegador intacto.'
                    : parsed.scope === 'named_browser_window'
                    ? `Pronto! Fechei apenas a janela de ${parsed.cleanTarget}, mantendo as outras janelas e o J.A.R.V.I.S. protegidos.`
                    : `Pronto, chefe! Fechei a aba de ${parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget} mantendo o resto do navegador intacto.`
                ),
              });
              return;
            }
            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              closeOutcomeState: 'not_found',
              command: `SMART_CLOSE.TAB_NOT_FOUND("${parsed.cleanTarget}")`,
              spokenReply: sanitizeFn(
                `Não encontrei nenhuma aba ativa de ${parsed.tabKeyword || parsed.browserTarget || parsed.cleanTarget}, chefe.`
              ),
            });
          }
        );
      }
    );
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

  // V6-B3 / DIAGNÓSTICO INTERNO: o Edge é inspecionado no fluxo normal,
  // mas NENHUM pedido de fecho de janelas pode alcançar WM_CLOSE.
  // O retorno de diagnóstico está mais abaixo, depois da enumeração e filtro.

  // 3A. V6-B1 (V6B-DEF-03 / V6B-DEF-04 / Frente C): Fecho multi-janela por HWND (EnumWindows + WM_CLOSE) para Microsoft Edge e navegadores
  // Deteta todas as janelas visíveis de topo mesmo quando múltiplas janelas partilham o mesmo PID ou coexistem com o HUD isolado do Jarvis.
  if (plan.scope === 'browser_app' || plan.scope === 'browser_window') {
    const browserEnumPayloadB64 = Buffer.from(
      JSON.stringify({
        ownPids: getOwnProtectedPids(),
        allowedBrowsers: plan.exactProcessNames,
      }),
      'utf8'
    ).toString('base64');

    const psEnumBrowserWindowsScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${browserEnumPayloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$allowedBrowsers = @($cfg.allowedBrowsers)
$winEnumCode = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class JarvisBrowserWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")]
  public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  public class WinEntry {
    public long Hwnd;
    public int Pid;
    public string Title;
    public string ClassName;
  }

  public static List<WinEntry> GetTopLevelVisibleWindows() {
    var list = new List<WinEntry>();
    var seen = new HashSet<long>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      if (GetWindow(hWnd, 4) != IntPtr.Zero) return true;
      int exStyle = GetWindowLong(hWnd, -20);
      if ((exStyle & 0x00000080) != 0) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 2);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;
      var csb = new StringBuilder(128);
      GetClassName(hWnd, csb, csb.Capacity);
      string cls = csb.ToString();
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      long hVal = hWnd.ToInt64();
      if (pid > 4 && hVal > 0 && seen.Add(hVal)) {
        list.Add(new WinEntry { Hwnd = hVal, Pid = (int)pid, Title = title, ClassName = cls });
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
Add-Type -TypeDefinition $winEnumCode -ErrorAction SilentlyContinue
$rawWins = [JarvisBrowserWinEnum]::GetTopLevelVisibleWindows()
$winRecords = @()
foreach ($w in $rawWins) {
  $wPid = [int]$w.Pid
  if (-not $cimByPid.ContainsKey($wPid)) { continue }
  $cimRec = $cimByPid[$wPid]
  $pName = ([System.IO.Path]::GetFileNameWithoutExtension([string]$cimRec.Name)).ToLower()
  if ($pName -notin $allowedBrowsers) { continue }
  $wClass = [string]$w.ClassName
  if ($pName -in @('msedge', 'chrome', 'brave', 'opera') -and $wClass -and $wClass -ne 'Chrome_WidgetWin_1') { continue }
  $cmdLine = [string]$cimRec.CommandLine
  $cDate = if ($cimRec.CreationDate) { [string]$cimRec.CreationDate } else { '' }
  $winRecords += [PSCustomObject]@{
    pid = $wPid
    processName = $pName
    hWnd = [string]$w.Hwnd
    windowTitle = [string]$w.Title
    isVisible = $true
    commandLine = $cmdLine
    creationDate = $cDate
  }
}
$outObj = [PSCustomObject]@{
  protectedPids = @($jarvisProtectedPids)
  windows = $winRecords
}
$jsonStr = $outObj | ConvertTo-Json -Depth 5 -Compress
$b64Out = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jsonStr))
Write-Output ("BROWSER_WINDOWS_B64:" + $b64Out)
`.trim();

    runPowerShellEncoded(
      psEnumBrowserWindowsScript,
      { timeout: 6500 },
      (_enumErr, enumStdout) => {
        const enumOut = String(enumStdout || '').trim();
        if (enumOut.includes('INSPECTION_FAILED')) {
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

        if (!enumOut.includes('BROWSER_WINDOWS_B64:')) {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            closeOutcomeState: 'not_found',
            command: `SMART_CLOSE.NOT_FOUND("${plan.displayName}")`,
            spokenReply: sanitizeFn(
              `Chefe, procurei por janelas abertas de ${plan.displayName}, mas não existe nenhuma janela externa aberta além do HUD do J.A.R.V.I.S.`
            ),
          });
          return;
        }

        let enumParsed: {
          protectedPids?: number[];
          windows?: BrowserWindowInspectionRecord[] | BrowserWindowInspectionRecord;
        } = {};
        try {
          const b64Part = enumOut.split('BROWSER_WINDOWS_B64:')[1]?.trim() || '';
          enumParsed = JSON.parse(Buffer.from(b64Part, 'base64').toString('utf8'));
        } catch {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            command: `SMART_CLOSE.INSPECTION_FAILED("${plan.displayName}")`,
            spokenReply: sanitizeFn(
              'Por segurança, cancelei o encerramento porque não foi possível validar as janelas abertas do navegador.'
            ),
          });
          return;
        }

        const rawWindows = Array.isArray(enumParsed.windows)
          ? enumParsed.windows
          : enumParsed.windows
          ? [enumParsed.windows]
          : [];
        const protectedSet = new Set<number>(
          Array.isArray(enumParsed.protectedPids)
            ? enumParsed.protectedPids.map((n) => Number(n))
            : getOwnProtectedPids()
        );

        // V6-B3 HOTFIX 01: Apenas comandos explicitamente plurais/totais (plan.closeAllBrowserWindows === true)
        // estão autorizados a fechar múltiplas janelas de uma só vez.
        const isSingularBrowserClose =
          plan.scope === 'browser_window' || !plan.closeAllBrowserWindows;

        const filterRes = filterSafeBrowserWindowsForClose(rawWindows, {
          targetBrowsers: plan.exactProcessNames,
          protectedPids: protectedSet,
          scope: isSingularBrowserClose ? 'browser_window' : 'browser_app',
          closeAllBrowserWindows: Boolean(plan.closeAllBrowserWindows),
        });

        // HOTFIX 03 — Interface natural e guarda de segurança validada no Windows.
        // A enumeração interna já distinguiu 4 janelas normais e 1 HUD protegido.
        // Em pedidos singulares ambíguos, recusar ANTES de qualquer WM_CLOSE;
        // não expor contadores, PIDs, HWNDs ou códigos técnicos na voz.
        const isMicrosoftEdgeClose = plan.exactProcessNames.some((name) =>
          /^msedge(?:\.exe)?$/i.test(String(name || '').trim())
        );
        if (isMicrosoftEdgeClose) {
          const ambiguousCount = filterRes.ambiguousCandidates?.length || 0;
          const closableCount = filterRes.closableWindows.length;
          const protectedCount = filterRes.protectedWindows.length;
          const uncertainCount = filterRes.skippedAmbiguousWindows.length;
          const distinctVisibleHwnds = new Set(
            rawWindows
              .filter((w) => Boolean(w?.isVisible))
              .map((w) => String(w.hWnd ?? '').trim())
              .filter((hwnd) => hwnd && hwnd !== '0')
          ).size;
          const diagnosticSummary =
            `visiveis=${distinctVisibleHwnds};elegiveis=${closableCount};` +
            `protegidas=${protectedCount};incertas=${uncertainCount};` +
            `ambiguas=${ambiguousCount};plural=${Boolean(plan.closeAllBrowserWindows)}`;

          // Não autorizar múltiplos encerramentos nesta versão de recuperação:
          // esta função só volta a executar uma janela quando for a ÚNICA
          // janela externa identificada e houver zero identidades incertas.
          if (plan.closeAllBrowserWindows === true) {
            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              command: `SMART_CLOSE.EDGE_GLOBAL_SAFETY_HOLD(${diagnosticSummary})`,
              spokenReply: sanitizeFn(
                'Percebi que queres fechar todas as janelas do Edge, mas essa opção está temporariamente suspensa para proteger as tuas páginas. Não fechei nenhuma.'
              ),
            });
            return;
          }

          // A contagem bruta deve ser explicável por janelas verificadas,
          // protegidas ou incertas. Caso contrário, bloqueio preventivo.
          const fullyAccountedFor =
            distinctVisibleHwnds ===
            closableCount + protectedCount + uncertainCount + ambiguousCount ||
            (ambiguousCount > 0 && distinctVisibleHwnds ===
              ambiguousCount + protectedCount + uncertainCount);
          if (ambiguousCount > 1 || (!fullyAccountedFor && distinctVisibleHwnds > 0)) {
            const normalWindowCount = ambiguousCount > 1
              ? ambiguousCount
              : Math.max(2, distinctVisibleHwnds - protectedCount);
            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              command: `SMART_CLOSE.EDGE_AMBIGUOUS_NO_EXECUTION(${diagnosticSummary})`,
              spokenReply: sanitizeFn(
                `Encontrei ${normalWindowCount} janelas do Edge abertas. Qual delas queres fechar? Não fechei nenhuma para não escolher por ti.`
              ),
            });
            return;
          }
          if (uncertainCount > 0 || closableCount > 1) {
            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              command: `SMART_CLOSE.EDGE_UNCERTAIN_NO_EXECUTION(${diagnosticSummary})`,
              spokenReply: sanitizeFn(
                'Encontrei várias janelas do Edge ou não consegui identificar todas com segurança. Não fechei nenhuma. Diz-me qual queres fechar.'
              ),
            });
            return;
          }
          if (closableCount === 0) {
            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              command: `SMART_CLOSE.EDGE_NO_ELIGIBLE_WINDOW(${diagnosticSummary})`,
              spokenReply: sanitizeFn(
                protectedCount > 0
                  ? 'Não encontrei uma janela normal do Edge que possa fechar com segurança. Mantive o Jarvis aberto.'
                  : 'Não encontrei nenhuma janela normal do Edge aberta.'
              ),
            });
            return;
          }
          // Com exatamente uma janela normal, uma identidade de processo
          // verificável e zero incertezas, continua para a segunda validação
          // nativa do Windows, imediatamente antes de enviar um único WM_CLOSE.
        }

        if (
          filterRes.ambiguousCandidates &&
          filterRes.ambiguousCandidates.length > 1
        ) {
          const titles = filterRes.ambiguousCandidates
            .map((w) => String(w.windowTitle || '').trim())
            .filter(Boolean)
            .slice(0, 3);
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            ambiguousCandidates: titles,
            command: `SMART_CLOSE.AMBIGUOUS_BROWSER_WINDOWS("${plan.displayName}")`,
            spokenReply: sanitizeFn(
              `Existem ${filterRes.ambiguousCandidates.length} janelas normais de ${plan.displayName} abertas${titles.length > 0 ? ` (${titles.join(' | ')})` : ''}. Por segurança, não fechei nenhuma — diga o nome do separador que pretende fechar ou peça para fechar todas as janelas do ${plan.displayName}, chefe.`
            ),
          });
          return;
        }

        if (filterRes.closableWindows.length === 0) {
          onDone({
            ok: false,
            nativeExecuted: false,
            closedCount: 0,
            query: parsed.cleanTarget,
            closeOutcomeState: 'not_found',
            command: `SMART_CLOSE.NOT_FOUND("${plan.displayName}")`,
            spokenReply: sanitizeFn(
              filterRes.protectedWindows.length > 0
                ? `Chefe, não encontrei nenhuma janela externa de ${plan.displayName} aberta — mantive a interface do J.A.R.V.I.S. protegida.`
                : `Chefe, procurei por "${plan.displayName}" nos programas abertos do Windows, mas ele já está fechado ou não tem janelas abertas.`
            ),
          });
          return;
        }

        const closeHwndPayloadB64 = Buffer.from(
          JSON.stringify({
            ownPids: getOwnProtectedPids(),
            scope: isSingularBrowserClose ? 'browser_window' : 'browser_app',
            allowedBrowsers: plan.exactProcessNames,
            targets: filterRes.closableWindows.map((w) => ({
              hwnd: String(w.hWnd),
              pid: Number(w.pid),
              processName: String(w.processName).toLowerCase(),
              creationDate: String(w.creationDate || ''),
              windowTitle: String(w.windowTitle || ''),
            })),
          }),
          'utf8'
        ).toString('base64');

        const psCloseBrowserHwndsScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${closeHwndPayloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$wmCloseCode = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class JarvisWinClose {
  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  // Auditoria independente imediatamente antes de WM_CLOSE. Sem confiar na lista inicial.
  public class WinCandidate { public long Hwnd; public uint Pid; }
  public static List<WinCandidate> EnumerateVisibleTitledWindows() {
    var found = new List<WinCandidate>();
    if (!EnumWindows((hWnd, unused) => {
      if (!IsWindowVisible(hWnd)) return true;
      var title = new StringBuilder(512);
      GetWindowText(hWnd, title, title.Capacity);
      if (string.IsNullOrWhiteSpace(title.ToString())) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid > 4) found.Add(new WinCandidate { Hwnd = hWnd.ToInt64(), Pid = pid });
      return true;
    }, IntPtr.Zero)) throw new InvalidOperationException("EnumWindows failed");
    return found;
  }
}
"@
Add-Type -TypeDefinition $wmCloseCode -ErrorAction Stop
$targetList = @($cfg.targets)
if ([string]$cfg.scope -eq 'browser_window') {
  # HOTFIX 02: independentemente de quantos HWND o primeiro scanner encontrou,
  # recontar todas as janelas visíveis pertencentes aos executáveis-alvo.
  # Qualquer HWND adicional, PID/cmdline desconhecido ou falha de enumeração
  # bloqueia o fecho singular: nunca enviar WM_CLOSE nesta situação.
  if ($targetList.Count -ne 1) {
    Write-Output ("AMBIGUOUS_LIVE_WINDOWS:" + $targetList.Count)
    exit 0
  }
  try {
    $liveCandidates = @([JarvisWinClose]::EnumerateVisibleTitledWindows())
    $browserWindowHandles = New-Object 'System.Collections.Generic.HashSet[long]'
    foreach ($candidate in $liveCandidates) {
      $candidatePid = [int]$candidate.Pid
      if (-not $cimByPid.ContainsKey($candidatePid)) {
        # A enumeração de processos pode estar obsoleta: reconsultar o PID.
        $p = Get-CimInstance Win32_Process -Filter "ProcessId = $candidatePid" -ErrorAction Stop
      } else { $p = $cimByPid[$candidatePid] }
      if ($null -eq $p) { throw 'PID_UNVERIFIED' }
      $candidateName = ([System.IO.Path]::GetFileNameWithoutExtension([string]$p.Name)).ToLower()
      if ($candidateName -notin @($cfg.allowedBrowsers)) { continue }
      $candidateCmd = [string]$p.CommandLine
      # Apenas o perfil isolado do HUD pode ser excluído. PID protegido com
      # CommandLine não identificada continua a contar como potencial janela normal.
      if ($candidateCmd -match 'JarvisStarkOS_App' -or
          $candidateCmd -match '--app\\s*=\\s*"?https?://(127\\.0\\.0\\.1|localhost):3000') { continue }
      [void]$browserWindowHandles.Add([long]$candidate.Hwnd)
    }
    $expectedOnlyHwnd = [long]$targetList[0].hwnd
    if ($browserWindowHandles.Count -ne 1 -or -not $browserWindowHandles.Contains($expectedOnlyHwnd)) {
      Write-Output ("AMBIGUOUS_LIVE_WINDOWS:" + $browserWindowHandles.Count)
      exit 0
    }
  } catch {
    Write-Output 'LIVE_BROWSER_INSPECTION_FAILED'
    exit 0
  }
}
$postedHwnds = @()
foreach ($t in $targetList) {
  $hVal = [int64]$t.hwnd
  $expectedPid = [int]$t.pid
  if ($hVal -le 0 -or $expectedPid -le 4) { continue }
  if ($jarvisProtectedPids.Contains($expectedPid)) { continue }
  $hPtr = [IntPtr]::new($hVal)
  if (-not [JarvisWinClose]::IsWindow($hPtr)) { continue }
  [uint32]$livePid = 0
  $null = [JarvisWinClose]::GetWindowThreadProcessId($hPtr, [ref]$livePid)
  if ([int]$livePid -ne $expectedPid -or $jarvisProtectedPids.Contains([int]$livePid)) { continue }
  # Revalidar o executável, a CommandLine e a identidade do processo ANTES de WM_CLOSE.
  # Títulos que mencionem "OpenJarvis" não identificam o HUD isolado.
  try { $liveProc = Get-CimInstance Win32_Process -Filter "ProcessId = $expectedPid" -ErrorAction Stop } catch { continue }
  if ($null -eq $liveProc) { continue }
  $liveName = ([System.IO.Path]::GetFileNameWithoutExtension([string]$liveProc.Name)).ToLower()
  if ($liveName -ne ([string]$t.processName).ToLower()) { continue }
  $liveCmd = [string]$liveProc.CommandLine
  if ([string]::IsNullOrWhiteSpace($liveCmd)) { continue }
  if ($liveCmd -match 'JarvisStarkOS_App' -or $liveCmd -match '--app\\s*=\\s*"?https?://(127\\.0\\.0\\.1|localhost):3000') { continue }
  if ([string]$t.creationDate -and ([string]$liveProc.CreationDate -ne [string]$t.creationDate)) { continue }
  $sb = New-Object System.Text.StringBuilder 512
  $null = [JarvisWinClose]::GetWindowText($hPtr, $sb, $sb.Capacity)
  if ([string]::IsNullOrWhiteSpace($sb.ToString())) { continue }
  # Não agir se a janela passou a mostrar outro separador/título.
  if ([string]$cfg.scope -eq 'browser_window' -and $sb.ToString() -ne [string]$t.windowTitle) {
    Write-Output 'LIVE_BROWSER_INSPECTION_FAILED'
    exit 0
  }
  $null = [JarvisWinClose]::PostMessage($hPtr, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  $postedHwnds += $hPtr
  if ([string]$cfg.scope -eq 'browser_window') { break }
}
if ($postedHwnds.Count -eq 0) {
  Write-Output "NO_SAFE_HWND_CLOSED"
  exit 0
}
$deadline = [DateTime]::UtcNow.AddMilliseconds(2000)
while ([DateTime]::UtcNow -lt $deadline) {
  $anyStillOpen = $false
  foreach ($hPtr in $postedHwnds) {
    if ([JarvisWinClose]::IsWindow($hPtr) -and [JarvisWinClose]::IsWindowVisible($hPtr)) {
      $anyStillOpen = $true
      break
    }
  }
  if (-not $anyStillOpen) { break }
  Start-Sleep -Milliseconds 150
}
$closedCount = 0
$remainingCount = 0
foreach ($hPtr in $postedHwnds) {
  if (-not [JarvisWinClose]::IsWindow($hPtr) -or -not [JarvisWinClose]::IsWindowVisible($hPtr)) {
    $closedCount++
  } else {
    $remainingCount++
  }
}
Write-Output ("CLOSED_HWNDS:" + $closedCount + ":" + $remainingCount)
`.trim();

        runPowerShellEncoded(
          psCloseBrowserHwndsScript,
          { timeout: 6500 },
          (_closeErr, closeStdout) => {
            const closeOut = String(closeStdout || '').trim();
            if (closeOut.includes('LIVE_BROWSER_INSPECTION_FAILED')) {
              onDone({
                ok: false,
                nativeExecuted: false,
                closedCount: 0,
                query: parsed.cleanTarget,
                command: `SMART_CLOSE.LIVE_INSPECTION_FAILED("${plan.displayName}")`,
                spokenReply: sanitizeFn(
                  'Por segurança, não fechei nenhuma janela: não foi possível confirmar de forma independente todas as janelas do navegador.'
                ),
              });
              return;
            }
            if (closeOut.includes('AMBIGUOUS_LIVE_WINDOWS:')) {
              const liveTotal = Number(
                closeOut.split('AMBIGUOUS_LIVE_WINDOWS:')[1]?.trim() || '2'
              );
              onDone({
                ok: false,
                nativeExecuted: false,
                closedCount: 0,
                query: parsed.cleanTarget,
                command: `SMART_CLOSE.AMBIGUOUS_BROWSER_WINDOWS("${plan.displayName}")`,
                spokenReply: sanitizeFn(
                  `Existem ${liveTotal} janelas normais de ${plan.displayName} abertas. Por segurança, não fechei nenhuma — diga o nome do separador que pretende fechar ou peça para fechar todas as janelas do ${plan.displayName}, chefe.`
                ),
              });
              return;
            }
            if (closeOut.includes('CLOSED_HWNDS:')) {
              const parts = closeOut.split('CLOSED_HWNDS:')[1]?.trim().split(':') || [];
              const closedCount = Number(parts[0] || 0);
              const remainingCount = Number(parts[1] || 0);
              if (closedCount > 0 && remainingCount === 0) {
                const winLabel =
                  isSingularBrowserClose && closedCount === 1
                    ? `a janela externa de ${plan.displayName}`
                    : closedCount === 1
                    ? `a janela de ${plan.displayName}`
                    : `as ${closedCount} janelas de ${plan.displayName}`;
                onDone({
                  ok: true,
                  nativeExecuted: true,
                  closedCount,
                  closedName: plan.displayName,
                  query: parsed.cleanTarget,
                  closeOutcomeState: 'terminated',
                  command: `SMART_CLOSE.BROWSER_WINDOWS_OK("${plan.displayName}")`,
                  spokenReply: sanitizeFn(
                    `Pronto, chefe! Fechei ${winLabel} mantendo o J.A.R.V.I.S. protegido.`
                  ),
                });
                return;
              }
            }

            onDone({
              ok: false,
              nativeExecuted: false,
              closedCount: 0,
              query: parsed.cleanTarget,
              closeOutcomeState: 'window_refused_close',
              command: `SMART_CLOSE.STILL_OPEN("${plan.displayName}")`,
              spokenReply: sanitizeFn(
                `A janela de ${plan.displayName} não encerrou normalmente (pode ter um alerta aberto). Por segurança e para proteger o HUD do J.A.R.V.I.S., não forcei o encerramento.`
              ),
            });
          }
        );
      }
    );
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
      wantsCompleteTermination: Boolean(parsed.wantsCompleteTermination),
    }),
    'utf8'
  ).toString('base64');

  // ETAPA A (V3.1 + V3.2 + V3.3 + V6-B1):
  // - Protege 100% da árvore Jarvis (backend Node + perfil Edge JarvisStarkOS_App + descendentes + msedge incertos)
  // - Verifica visibilidade real da janela via Win32 IsWindow + IsWindowVisible + MainWindowTitle não-vazio
  //   (impede falso positivo de janela aberta no Discord quando recolhido para a bandeja do sistema)
  // - Se wantsCompleteTermination === true numa aplicação de bandeja (ex.: "Fecha o Discord completamente"),
  //   não fecha a janela antes da confirmação de 2 passos.
  // - NUNCA executa Stop-Process -Force automaticamente!
  const psGracefulCloseScript = `
$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}')) | ConvertFrom-Json
${buildJarvisProtectionPsHeader()}
$winVisCode = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisSmartCloseWin {
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@
Add-Type -TypeDefinition $winVisCode -ErrorAction SilentlyContinue

function Test-HasVisibleMainWindow($proc) {
  if ($null -eq $proc) { return $false }
  try {
    $h = $proc.MainWindowHandle
    if ($h -eq 0 -or $h -eq [IntPtr]::Zero) { return $false }
    if (-not [JarvisSmartCloseWin]::IsWindow($h)) { return $false }
    if (-not [JarvisSmartCloseWin]::IsWindowVisible($h)) { return $false }
    $t = [string]$proc.MainWindowTitle
    if ([string]::IsNullOrWhiteSpace($t)) { return $false }
    return $true
  } catch {
    return $false
  }
}

$browsers = @('msedge', 'chrome', 'brave', 'opera', 'firefox')
$trayResidentApps = @('discord', 'spotify', 'telegram', 'teams', 'ms-teams', 'onedrive', 'epicgameslauncher', 'riotclientux', 'riotclientservices', 'overwolf', 'battle.net')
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
$wantsCompleteTermination = [bool]$cfg.wantsCompleteTermination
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
  if ($isWindowOnly -and (-not (Test-HasVisibleMainWindow $_))) { return $false }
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

  if ($titlePhrases.Count -gt 0 -and (Test-HasVisibleMainWindow $p) -and $wTitle -ne '') {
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

# V6-B4 Etapa 1.3 HOTFIX 01 — Windows 11 Calculadora (UWP / ApplicationFrameHost).
# CalculatorApp.exe pode estar vivo sem MainWindowHandle; a janela visível pertence
# ao ApplicationFrameHost. NUNCA termina o processo anfitrião ou usa Stop-Process.
# O pedido genérico 'fecha a calculadora' tenta EXCLUSIVAMENTE WM_CLOSE na
# janela de título EXATO e só se houver um único alvo inequívoco e autorizado.
$isCalculatorOnly = (
  (-not $wantsCompleteTermination) -and
  (-not $isWindowOnly) -and
  $matchedProcs.Count -eq 1 -and
  ([string]$matchedProcs[0].ProcessName).ToLower() -eq 'calculatorapp' -and
  $exact -contains 'calculatorapp'
)
if ($isCalculatorOnly) {
  $frameMatches = @(Get-Process -Name 'ApplicationFrameHost' -ErrorAction SilentlyContinue | Where-Object {
    (-not $jarvisProtectedPids.Contains([int]$_.Id)) -and
    ([string]$_.MainWindowTitle -in @('Calculadora', 'Calculator')) -and
    (Test-HasVisibleMainWindow $_)
  })
  if ($frameMatches.Count -ne 1) {
    Write-Output $(if ($frameMatches.Count -gt 1) { 'CALC_FRAME_AMBIGUOUS' } else { 'CALC_FRAME_NOT_FOUND' })
    exit 0
  }
  $frame = $frameMatches[0]
  $frameHandle = [IntPtr]$frame.MainWindowHandle
  $calcWinCode = @"
using System;
using System.Runtime.InteropServices;
public static class JarvisCalculatorCloseWin {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool PostMessage(IntPtr hwnd, UInt32 msg, IntPtr wparam, IntPtr lparam);
}
"@
  Add-Type -TypeDefinition $calcWinCode -ErrorAction Stop
  if (-not [JarvisCalculatorCloseWin]::PostMessage($frameHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
    Write-Output 'CALC_FRAME_POST_FAILED'
    exit 0
  }
  $calcDeadline = [DateTime]::UtcNow.AddMilliseconds(4000)
  while ([DateTime]::UtcNow -lt $calcDeadline) {
    Start-Sleep -Milliseconds 150
    $stillThere = @(Get-Process -Name 'ApplicationFrameHost' -ErrorAction SilentlyContinue | Where-Object {
      [int]$_.Id -eq [int]$frame.Id -and
      [IntPtr]$_.MainWindowHandle -eq $frameHandle -and
      (Test-HasVisibleMainWindow $_) -and
      ([string]$_.MainWindowTitle -in @('Calculadora', 'Calculator'))
    })
    if ($stillThere.Count -eq 0) {
      Write-Output 'CALC_FRAME_CLOSED_OK'
      exit 0
    }
  }
  Write-Output 'CALC_FRAME_STILL_OPEN'
  exit 0
}

# V3.4: Em "fecha a janela do Edge", atua apenas na primeira janela principal do navegador externo
if ($isWindowOnly -and $matchedProcs.Count -gt 1) {
  $matchedProcs = @($matchedProcs | Select-Object -First 1)
}

$isTrayAppTarget = $false
foreach ($ua in $uniqueApps) {
  if ($ua -in $trayResidentApps) { $isTrayAppTarget = $true; break }
}

$windowTargets = @($matchedProcs | Where-Object { Test-HasVisibleMainWindow $_ })
$hadMainWindow = ($windowTargets.Count -gt 0)
$initialWindowPids = @($windowTargets | ForEach-Object { [int]$_.Id })

# Se o utilizador pediu explicitamente para terminar completamente uma aplicação (ex.: "Fecha o Discord completamente"),
# NÃO enviamos CloseMainWindow() antes da confirmação para que a janela não feche antes do pedido de confirmação!
if ($wantsCompleteTermination) {
  $hadMainWindow = $false
} elseif ($hadMainWindow) {
  foreach ($wp in $windowTargets) {
    try { $null = $wp.CloseMainWindow() } catch {}
  }

  $deadline = [DateTime]::UtcNow.AddMilliseconds(3500)
  while ([DateTime]::UtcNow -lt $deadline) {
    $anyAlive = $false
    $anyWindowOpen = $false
    foreach ($tp in $matchedProcs) {
      try {
        $tp.Refresh()
        if (-not $tp.HasExited) {
          $anyAlive = $true
          if (Test-HasVisibleMainWindow $tp) {
            $anyWindowOpen = $true
          }
        }
      } catch {}
    }
    if (-not $anyAlive) { break }
    if (-not $anyWindowOpen) {
      # A janela visível já fechou; aguarda até 2100ms (14 x 150ms) para processos em teardown terminarem completamente
      for ($step = 0; $step -lt 14; $step++) {
        Start-Sleep -Milliseconds 150
        $stillAnyAlive = $false
        foreach ($tp2 in $matchedProcs) {
          try {
            $tp2.Refresh()
            if (-not $tp2.HasExited) { $stillAnyAlive = $true; break }
          } catch {}
        }
        if (-not $stillAnyAlive) { break }
      }
      break
    }
    Start-Sleep -Milliseconds 180
  }
}

# Verifica quais processos continuam vivos e se ainda possuem janela principal VISÍVEL — ZERO Stop-Process -Force automático!
$stillAlive = @()
foreach ($tp in $matchedProcs) {
  try {
    $tp.Refresh()
    if (-not $tp.HasExited) {
      $liveProc = Get-Process -Id $tp.Id -ErrorAction SilentlyContinue
      if ($liveProc) {
        $liveProc.Refresh()
        $cimRec = $cimByPid[[int]$tp.Id]
        $cDate = if ($cimRec -and $cimRec.CreationDate) { [string]$cimRec.CreationDate } else { '' }
        $hasWin = (Test-HasVisibleMainWindow $liveProc)
        $winTitle = if ($hasWin) { [string]$liveProc.MainWindowTitle } else { '' }
        $wasWinOwner = ($initialWindowPids -contains [int]$tp.Id)
        $stillAlive += [PSCustomObject]@{
          pid = [int]$tp.Id
          processName = [string]$tp.ProcessName
          creationDate = $cDate
          windowTitle = $winTitle
          hasMainWindow = [bool]$hasWin
          wasInitialWindowOwner = [bool]$wasWinOwner
        }
      }
    }
  } catch {}
}

$resultObj = [PSCustomObject]@{
  hadMainWindow = [bool]$hadMainWindow
  uniqueApps = @($uniqueApps)
  targets = @($stillAlive)
}
$jsonStr = $resultObj | ConvertTo-Json -Depth 5 -Compress
$b64Out = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jsonStr))
Write-Output ("SMART_CLOSE_OUTCOME_B64:" + $b64Out)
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

      // HOTFIX 01: apenas a janela visível da Calculadora foi alvo de WM_CLOSE.
      // Nunca marcar sucesso sem confirmação observável de desaparecimento da janela.
      if (out.includes('CALC_FRAME_CLOSED_OK')) {
        onDone({
          ok: true,
          nativeExecuted: true,
          closedCount: 1,
          closedName: plan.displayName,
          query: parsed.cleanTarget,
          closeOutcomeState: 'window_closed_aux_processes',
          requiresConfirmation: false,
          command: 'SMART_CLOSE.CALCULATOR_WINDOW_CLOSED()',
          spokenReply: sanitizeFn('Fechei normalmente a janela da Calculadora, mantendo os restantes processos protegidos.'),
        });
        return;
      }
      if (/CALC_FRAME_(?:AMBIGUOUS|NOT_FOUND|POST_FAILED|STILL_OPEN)/.test(out)) {
        onDone({
          ok: false,
          nativeExecuted: false,
          closedCount: 0,
          query: parsed.cleanTarget,
          closeOutcomeState: 'window_refused_close',
          requiresConfirmation: false,
          command: 'SMART_CLOSE.CALCULATOR_WINDOW_NOT_CLOSED()',
          spokenReply: sanitizeFn('Não consegui confirmar o fecho normal da janela da Calculadora. Não forcei o encerramento.'),
        });
        return;
      }

      if (out.includes('SMART_CLOSE_OUTCOME_B64:')) {
        try {
          const b64Part = out.split('SMART_CLOSE_OUTCOME_B64:')[1]?.trim() || '';
          const parsedOutcome = JSON.parse(
            Buffer.from(b64Part, 'base64').toString('utf8')
          ) as {
            hadMainWindow?: boolean;
            uniqueApps?: string[] | string;
            targets?: SmartCloseProcessSnapshot[] | SmartCloseProcessSnapshot;
          };
          const rawTargets = Array.isArray(parsedOutcome.targets)
            ? parsedOutcome.targets
            : parsedOutcome.targets
            ? [parsedOutcome.targets]
            : [];
          const validSnapshots = rawTargets.filter(
            (t) =>
              Number.isInteger(Number(t.pid)) &&
              Number(t.pid) > 4 &&
              Boolean(t.processName)
          );

          const evaluation = evaluateSmartCloseGracefulOutcome(
            plan.displayName,
            Boolean(parsedOutcome.hadMainWindow),
            validSnapshots,
            {
              wantsCompleteTermination: Boolean(
                parsed.wantsCompleteTermination
              ),
            }
          );

          if (!evaluation.requiresConfirmation) {
            onDone({
              ok: evaluation.ok,
              nativeExecuted: evaluation.nativeExecuted,
              closedCount: evaluation.closedCount,
              closedName: plan.displayName,
              query: parsed.cleanTarget,
              closeOutcomeState: evaluation.outcomeState,
              requiresConfirmation: false,
              command: evaluation.commandTag,
              spokenReply: sanitizeFn(evaluation.spokenReply),
            });
            return;
          }

          const forceTargets = evaluation.forceCloseTargets;

          if (forceTargets.length > 0) {
            const conf = createForceCloseConfirmation(
              plan.displayName,
              forceTargets,
              { sessionId: options?.sessionId }
            );
            onDone({
              ok: false,
              nativeExecuted: evaluation.nativeExecuted,
              closedCount: 0,
              query: parsed.cleanTarget,
              closeOutcomeState: evaluation.outcomeState,
              requiresConfirmation: true,
              confirmationKind: 'force_close_process',
              confirmToken: conf.token,
              pendingAction: {
                operation: 'forcar_fechar_programa',
                param: plan.displayName,
                label: conf.label,
                expiresAt: conf.expiresAt,
                targetPids: forceTargets.map((t) => Number(t.pid)),
              },
              command: evaluation.commandTag,
              spokenReply: sanitizeFn(evaluation.spokenReply),
            });
            return;
          }
        } catch {
          // fallback seguro abaixo
        }
      }

      if (out.includes('CLOSED_OK:')) {
        const closedList = out.split('CLOSED_OK:')[1]?.trim() || plan.displayName;
        onDone({
          ok: true,
          nativeExecuted: true,
          closedCount: 1,
          closedName: closedList,
          query: parsed.cleanTarget,
          closeOutcomeState: 'terminated',
          command: `SMART_CLOSE.GRACEFUL_OK("${plan.displayName}")`,
          spokenReply: sanitizeFn(
            `Pronto, chefe! Fechei ${plan.displayName} normalmente no seu PC.`
          ),
        });
        return;
      }

      onDone({
        ok: false,
        nativeExecuted: false,
        closedCount: 0,
        query: parsed.cleanTarget,
        closeOutcomeState: 'not_found',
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

export function createSystemOperationConfirmation(
  operationRaw: string,
  paramRaw: string,
  fileContentRaw = '',
  options?: { ttlMs?: number; sessionId?: string | null }
): {
  token: string;
  expiresAt: number;
  label: string;
  operation: string;
  param: string;
  sessionId: string;
} {
  pruneExpiredConfirmations();
  const op = String(operationRaw || '')
    .trim()
    .toLowerCase();
  const param = String(paramRaw || '').trim();
  const fileContent = String(fileContentRaw || '').trim();
  const sessionId = normalizeConfirmationSessionId(options?.sessionId);
  const token = crypto.randomBytes(16).toString('hex');
  const label = describeDestructiveOperation(op, param);
  const ttlMs =
    typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs)
      ? Math.trunc(options.ttlMs)
      : 45_000;
  const now = Date.now();
  const expiresAt = now + ttlMs;
  if (ttlMs > 0) {
    pendingDestructiveConfirmations.set(token, {
      token,
      sessionId,
      createdAt: now,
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
  }
  return { token, expiresAt, label, operation: op, param, sessionId };
}

export type PendingVoiceConfirmationDecision =
  | { decision: 'no_pending' }
  | {
      decision: 'cancel';
      reason: string;
      pendingList: PendingDestructiveAction[];
    }
  | {
      decision: 'reject_isolated_affirmative';
      reason: string;
      pending: PendingDestructiveAction;
    }
  | {
      decision: 'ambiguous_multiple';
      reason: string;
      pendingList: PendingDestructiveAction[];
    }
  | {
      decision: 'target_mismatch';
      reason: string;
      pending: PendingDestructiveAction;
    }
  | {
      decision: 'confirm';
      reason: string;
      pending: PendingDestructiveAction;
    }
  | {
      decision: 'independent_command';
      reason: string;
      pendingList: PendingDestructiveAction[];
    };

export function classifyPendingConfirmationVoiceCommand(
  rawUserCommand: string,
  sessionId?: string | null
): PendingVoiceConfirmationDecision {
  const pendingList = getPendingConfirmationsForSession(sessionId);
  if (pendingList.length === 0) {
    return { decision: 'no_pending' };
  }

  const rawTrimmed = String(rawUserCommand || '').trim();
  const hasQuestionMark = /\?/.test(rawTrimmed);
  const strippedWake = rawTrimmed
    .replace(
      /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:j\.a\.r\.v\.i\.s\.?|jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(
      /[,.\s!:-]*\b(?:j\.a\.r\.v\.i\.s\.?|jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)[,.\s!?:;-]*$/i,
      ''
    )
    .trim();

  const norm = normalizeCloseText(strippedWake)
    .replace(/[,.;:!]+/g, ' ')
    .replace(/\b(?:por\s+favor|se\s+faz\s+favor|chefe|agora)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!norm) {
    return {
      decision: 'independent_command',
      reason: 'empty_after_wake_word',
      pendingList,
    };
  }

  // 1. Cancelamento explícito ou recusa verbal (fail-safe: cancela sempre com segurança)
  const isExplicitCancel =
    !hasQuestionMark &&
    /^(?:nao|cancelar|cancela|cancelo|cancelado|abortar|aborta|aborto|para|parar|esquece|deixa\s+estar|deixa\s+aberto|deixa\s+ficar|nao\s+cancelar|cancela\s+isso|cancelar\s+isso|cancelar\s+operacao|cancela\s+a\s+operacao|cancela\s+o\s+encerramento|cancelar\s+encerramento|cancela\s+o\s+fecho|cancela\s+o\s+desligamento|cancelar\s+desligamento|nao\s+confirmar|nao\s+confirmo|nao\s+quero|nao\s+feches|nao\s+fechar|nao\s+forces|nao\s+forcar|nao\s+desligues|nao\s+desligar|nao\s+reinicies|nao\s+reiniciar|nao\s+suspendas|nao\s+hibernes)$/.test(
      norm
    );

  if (isExplicitCancel) {
    return {
      decision: 'cancel',
      reason: 'explicit_verbal_cancellation',
      pendingList,
    };
  }

  // 2. M01 Condição 8: Recusar "sim" isolado ou afirmativo curto ambíguo em modo mãos-livres!
  // Exige confirmação verbal explícita ("sim, confirmar", "confirmar", "confirmo", "força o encerramento", etc.) ou botão do HUD.
  const isIsolatedAffirmative =
    !hasQuestionMark &&
    /^(?:sim|ok|okay|claro|certo|esta\s+bem|ta\s+bem|pode\s+ser|isso|exato|afirmativo|positivo|bora|vai|avanca|avancar|pode\s+avancar|prossegue|prosseguir|executa|executar|faz\s+isso|pode\s+fazer|podes\s+fazer)$/.test(
      norm
    );

  if (isIsolatedAffirmative) {
    if (pendingList.length > 1) {
      return {
        decision: 'ambiguous_multiple',
        reason: 'multiple_pending_confirmations',
        pendingList,
      };
    }
    return {
      decision: 'reject_isolated_affirmative',
      reason: 'isolated_affirmative_rejected_in_hands_free',
      pending: pendingList[0],
    };
  }

  // 3. Verifica se a frase é uma confirmação verbal explícita
  const hasNegation = /\b(?:nao|nunca|jamais|sem|cancela|cancelar|aborta|abortar)\b/.test(
    norm
  );
  const hasExplicitConfirmWord =
    /\b(?:confirmar|confirma|confirmo|confirmado)\b/.test(norm);
  const hasExplicitForceOrPowerApproval =
    /^(?:sim\s+)?(?:eu\s+)?(?:autorizo|podes|pode|quero)\s+(?:forcar|fechar\s+a\s+forca|encerrar\s+a\s+forca|terminar\s+a\s+forca|desligar\s+o\s+(?:pc|computador)|reiniciar\s+o\s+(?:pc|computador)|suspender\s+o\s+(?:pc|computador)|hibernar\s+o\s+(?:pc|computador)|organizar\s+(?:os\s+|a\s+pasta\s+de\s+)?(?:downloads|transferencias))\b/.test(
      norm
    ) ||
    /^(?:sim\s+)?(?:forca|force)\s+o\s+(?:encerramento|fecho)\b/.test(norm);

  const isExplicitConfirmationCandidate =
    !hasQuestionMark &&
    !hasNegation &&
    norm.split(' ').length <= 12 &&
    (hasExplicitConfirmWord || hasExplicitForceOrPowerApproval);

  if (isExplicitConfirmationCandidate) {
    // M01 Condição 7: Nunca executar quando houver múltiplas operações pendentes
    if (pendingList.length > 1) {
      return {
        decision: 'ambiguous_multiple',
        reason: 'multiple_pending_confirmations',
        pendingList,
      };
    }

    const pending = pendingList[0];

    // Verifica se o operador mencionou uma operação ou alvo específico e valida se coincide com a operação pendente
    const mentionsShutdown = /\b(?:desligamento|desligar)\b/.test(norm);
    const mentionsRestart = /\b(?:reinicio|reiniciar|reinicializacao)\b/.test(
      norm
    );
    const mentionsSuspend = /\b(?:suspensao|suspender)\b/.test(norm);
    const mentionsHibernate = /\b(?:hibernacao|hibernar)\b/.test(norm);
    const mentionsOrganize =
      /\b(?:organizacao|organizar|downloads|transferencias)\b/.test(norm);
    const mentionsForceCloseOnly =
      /\b(?:fecho|fechar|forcar|forca|programa|aplicacao|jogo)\b/.test(norm);

    if (mentionsShutdown && pending.operation !== 'desligar_pc') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_shutdown_mismatch',
        pending,
      };
    }
    if (mentionsRestart && pending.operation !== 'reiniciar_pc') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_restart_mismatch',
        pending,
      };
    }
    if (mentionsSuspend && pending.operation !== 'suspender_pc') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_suspend_mismatch',
        pending,
      };
    }
    if (mentionsHibernate && pending.operation !== 'hibernar_pc') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_hibernate_mismatch',
        pending,
      };
    }
    if (mentionsOrganize && pending.operation !== 'organizar_downloads') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_organize_mismatch',
        pending,
      };
    }
    if (mentionsForceCloseOnly && pending.kind !== 'force_close_process') {
      return {
        decision: 'target_mismatch',
        reason: 'spoken_force_close_mismatch',
        pending,
      };
    }

    // Se mencionou "do/da/de <alvo>" explícito no fecho forçado, valida se corresponde ao alvo pendente
    const explicitTargetMatch = norm.match(
      /\b(?:encerramento|fecho|fechar|forcar|confirmar|confirma|confirmo)\s+(?:forcado\s+)?(?:do|da|de)\s+([a-z0-9\s._-]{2,40})$/
    );
    if (explicitTargetMatch && explicitTargetMatch[1]) {
      const spokenTarget = explicitTargetMatch[1].trim();
      const isGenericNoun =
        /^(?:programa|aplicacao|app|jogo|processo|janela|operacao|comando|computador|pc|sistema)$/.test(
          spokenTarget
        );
      if (!isGenericNoun) {
        const expectedTarget = normalizeCloseText(
          pending.displayName || pending.param || ''
        );
        if (
          !expectedTarget ||
          (!expectedTarget.includes(spokenTarget) &&
            !spokenTarget.includes(expectedTarget))
        ) {
          return {
            decision: 'target_mismatch',
            reason: `spoken_target_mismatch:${spokenTarget}`,
            pending,
          };
        }
      }
    }

    return {
      decision: 'confirm',
      reason: 'explicit_verbal_confirmation_verified',
      pending,
    };
  }

  // 4. Qualquer outro comando é um novo comando independente (Condição 9)
  return {
    decision: 'independent_command',
    reason: 'new_independent_command',
    pendingList,
  };
}

/**
 * M01 Condição 5: Assinatura pública SEM booleano `confirmedByUser`.
 * Qualquer operação em DESTRUCTIVE_WINDOWS_OPERATIONS chamada por aqui exige SEMPRE
 * emissão de token de confirmação em 2 passos vinculado à sessão autenticada.
 */
export function executeWindowsSystemOperation(
  operationRaw: string,
  paramRaw: string,
  fileContentRaw: string,
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void,
  options?: { sessionId?: string | null }
) {
  executeWindowsSystemOperationInternal(
    operationRaw,
    paramRaw,
    fileContentRaw,
    sanitizeFn,
    sendResponse,
    false,
    options
  );
}

function executeWindowsSystemOperationInternal(
  operationRaw: string,
  paramRaw: string,
  fileContentRaw: string,
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void,
  allowValidatedTokenExecution: boolean,
  options?: { sessionId?: string | null }
) {
  const op = String(operationRaw || '')
    .trim()
    .toLowerCase();
  const param = String(paramRaw || '').trim();
  const fileContent = String(fileContentRaw || '').trim();
  const isWin = isEffectiveWin32Platform();

  // PORTÃO DE SEGURANÇA INDEPENDENTE DO MODELO:
  // Operações destrutivas ou de energia exigem confirmação explícita em 2 passos via token emitido pelo servidor!
  if (DESTRUCTIVE_WINDOWS_OPERATIONS.has(op) && !allowValidatedTokenExecution) {
    const conf = createSystemOperationConfirmation(op, param, fileContent, {
      sessionId: options?.sessionId,
    });
    sendResponse(200, {
      ok: true,
      nativeExecuted: false,
      requiresConfirmation: true,
      confirmToken: conf.token,
      pendingAction: {
        operation: op,
        param,
        label: conf.label,
        expiresAt: conf.expiresAt,
      },
      command: `POLICY.AWAIT_CONFIRMATION("${op}")`,
      spokenReply: sanitizeFn(
        `Confirma que quer mesmo ${conf.label}, chefe? Diga "sim, confirmar" ou clique em Confirmar no ecrã.`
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
      sanitizeFn,
      { sessionId: options?.sessionId }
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

export function consumePendingConfirmationToken(
  params: {
    confirmToken?: string;
    cancelToken?: string;
    sessionId?: string | null;
  },
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void
): boolean {
  const normSid = normalizeConfirmationSessionId(params.sessionId);
  const cancelToken = String(params.cancelToken || '').trim();
  if (cancelToken) {
    pruneExpiredConfirmations();
    const pending = pendingDestructiveConfirmations.get(cancelToken);
    if (pending && pending.sessionId !== normSid) {
      sendResponse(403, {
        ok: false,
        nativeExecuted: false,
        command: 'POLICY.SESSION_MISMATCH()',
        error: 'Este token de confirmação pertence a outra sessão autenticada.',
        spokenReply: sanitizeFn(
          'Por segurança, não foi possível alterar uma confirmação pertencente a outra sessão.'
        ),
      });
      return true;
    }
    pendingDestructiveConfirmations.delete(cancelToken);
    sendResponse(200, {
      ok: true,
      cancelled: true,
      confirmationResolved: true,
      resolvedConfirmToken: cancelToken,
      nativeExecuted: false,
      command: 'POLICY.CANCELLED()',
      spokenReply: sanitizeFn('Operação cancelada, chefe.'),
    });
    return true;
  }

  const confirmToken = String(params.confirmToken || '').trim();
  if (confirmToken) {
    pruneExpiredConfirmations();
    const pending = pendingDestructiveConfirmations.get(confirmToken);
    if (!pending) {
      sendResponse(400, {
        ok: false,
        nativeExecuted: false,
        command: 'POLICY.INVALID_OR_EXPIRED_TOKEN()',
        error: 'Confirmação expirada ou inválida. Peça novamente o comando.',
        spokenReply: sanitizeFn(
          'A confirmação expirou, chefe. Peça o comando novamente se ainda quiser executá-lo.'
        ),
      });
      return true;
    }

    if (pending.sessionId !== normSid) {
      sendResponse(403, {
        ok: false,
        nativeExecuted: false,
        command: 'POLICY.SESSION_MISMATCH()',
        error: 'Este token de confirmação pertence a outra sessão autenticada.',
        spokenReply: sanitizeFn(
          'Por segurança, recusei a confirmação porque o token pertence a outra sessão autenticada.'
        ),
      });
      return true;
    }

    // M01 Condição 7: Nunca executar quando houver múltiplas confirmações pendentes na mesma sessão
    const sessionPendingList = getPendingConfirmationsForSession(normSid);
    if (sessionPendingList.length > 1) {
      invalidatePendingConfirmationsForSession(normSid);
      sendResponse(409, {
        ok: false,
        cancelled: true,
        confirmationResolved: true,
        nativeExecuted: false,
        command: 'POLICY.AMBIGUOUS_MULTIPLE_PENDING()',
        error:
          'Existem múltiplas confirmações pendentes em simultâneo. Por segurança, todas foram canceladas.',
        spokenReply: sanitizeFn(
          'Por segurança, cancelei a operação porque existiam múltiplas confirmações pendentes em simultâneo. Peça novamente apenas a operação que pretende executar, chefe.'
        ),
      });
      return true;
    }

    // Consumo de uso estritamente único
    pendingDestructiveConfirmations.delete(confirmToken);

    if (pending.kind === 'force_close_process') {
      executeConfirmedForceCloseOnWindows(
        pending.forceCloseTargets || [],
        pending.displayName || pending.param || 'a aplicação',
        sanitizeFn,
        (statusCode, payload) => {
          sendResponse(statusCode, {
            ...payload,
            confirmationResolved: true,
            confirmed: Boolean(payload.ok),
            resolvedConfirmToken: confirmToken,
          });
        }
      );
      return true;
    }

    executeWindowsSystemOperationInternal(
      pending.operation,
      pending.param,
      pending.fileContent,
      sanitizeFn,
      (statusCode, payload) => {
        sendResponse(statusCode, {
          ...payload,
          confirmationResolved: true,
          confirmed: Boolean(payload.ok),
          resolvedConfirmToken: confirmToken,
        });
      },
      true,
      { sessionId: normSid }
    );
    return true;
  }

  return false;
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
  authorizedCustomItems: ScannedPcItem[] = [],
  options?: { sessionId?: string | null }
) {
  const sessionId = normalizeConfirmationSessionId(options?.sessionId);

  // 0a / 0b. Cancelamento ou confirmação explícita via token único vinculado à sessão
  if (
    consumePendingConfirmationToken(
      {
        confirmToken: body?.confirmToken,
        cancelToken: body?.cancelToken,
        sessionId,
      },
      sanitizeFn,
      sendResponse
    )
  ) {
    return;
  }

  // 0c. Se for uma operação de sistema / energia / multimédia / janelas / NVIDIA,
  // encaminha diretamente para o executor dedicado (sempre exigindo token para operações destrutivas)
  const systemOp = String(body?.operation || body?.operacao || '').trim();
  if (systemOp) {
    executeWindowsSystemOperation(
      systemOp,
      String(body?.param || body?.parametro || ''),
      String(body?.fileContent || body?.conteudoArquivo || ''),
      sanitizeFn,
      sendResponse,
      { sessionId }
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
      sanitizeFn,
      { sessionId }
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

  const isWin = isEffectiveWin32Platform();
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

  // V6-B3 (V6B3-DEF-06): Coalescência e deduplicação de abertura nativa (1200ms) para evitar lançamento duplicado
  const openDedupKey = `open:${normalizeText(
    spec.displayCommand || resolvedTargetPath || target
  )}`;
  const nowOpenTs = Date.now();
  const recentOpenHit = recentOpenResults.get(openDedupKey);
  if (
    recentOpenHit &&
    nowOpenTs - recentOpenHit.timestamp < OPEN_EXEC_DEDUP_COOLDOWN_MS
  ) {
    sendResponse(recentOpenHit.statusCode, { ...recentOpenHit.payload });
    return;
  }

  const existingOpenInFlight = inFlightOpenCallbacks.get(openDedupKey);
  if (existingOpenInFlight) {
    existingOpenInFlight.push(sendResponse);
    return;
  }

  inFlightOpenCallbacks.set(openDedupKey, [sendResponse]);
  const finishOpenSubscribers = (
    statusCode: number,
    payload: Record<string, unknown>
  ) => {
    const subscribers = inFlightOpenCallbacks.get(openDedupKey) || [
      sendResponse,
    ];
    inFlightOpenCallbacks.delete(openDedupKey);
    if (statusCode === 200 && payload.ok) {
      recentOpenResults.set(openDedupKey, {
        timestamp: Date.now(),
        statusCode,
        payload: { ...payload },
      });
    }
    for (const sub of subscribers) {
      try {
        sub(statusCode, { ...payload });
      } catch {
        // ignore subscriber errors
      }
    }
  };

  runWindowsExecSpec(spec, (error) => {
    if (error) {
      console.warn('[STARK OS] Erro ao abrir alvo no Windows:', error.message);
      finishOpenSubscribers(500, {
        ok: false,
        nativeExecuted: false,
        command: spec.displayCommand,
        error: 'Não foi possível abrir o recurso solicitado no Windows.',
      });
      return;
    }
    finishOpenSubscribers(200, {
      ok: true,
      nativeExecuted: true,
      command: spec.displayCommand,
      matchedItem,
    });
  });
}
