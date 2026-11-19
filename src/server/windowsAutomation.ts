import fs from 'fs';
import os from 'os';
import path from 'path';
import { exec } from 'child_process';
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

function scanWindowsUserFolders(): ScannedPcItem[] {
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

    const itemTokens = itemNorm.split(' ').filter((t) => t.length >= 2);
    for (const qt of queryTokens) {
      if (itemTokens.includes(qt)) {
        score += 22;
      } else if (itemTokens.some((it) => it.startsWith(qt) || qt.startsWith(it))) {
        score += 10;
      }
    }

    // Bônus fonético PT-BR/PT-PT (ex: "Robô", "Roblox", "Hobby Run" -> "Rob Run")
    const itemPhoneticTokens = itemPhonetic
      .split(' ')
      .filter((t) => t.length >= 2);
    for (const pqt of phoneticQueryTokens) {
      if (itemPhoneticTokens.includes(pqt)) {
        score += 24;
      } else if (
        itemPhoneticTokens.some(
          (ipt) => ipt.startsWith(pqt) || pqt.startsWith(ipt)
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
// 6. EXECUÇÃO FÍSICA NO WINDOWS 10/11 (Sem abrir aba extra quando é programa)
// ============================================================================
export function buildNvidiaHardwareHotkeyCommand(vkCode: number, useAlt = true): string {
  // Simula scanCode físico real via user32.dll keybd_event com try/finally para NUNCA deixar a tecla ALT presa no Windows
  const psScript = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class JarvisNvidiaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType); }'; $altScan = [byte][JarvisNvidiaKey]::MapVirtualKey(0x12, 0); $keyScan = [byte][JarvisNvidiaKey]::MapVirtualKey(${vkCode}, 0); try { ${
    useAlt
      ? '[JarvisNvidiaKey]::keybd_event(0x12, $altScan, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 75; '
      : ''
  }[JarvisNvidiaKey]::keybd_event(${vkCode}, $keyScan, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 95; } finally { [JarvisNvidiaKey]::keybd_event(${vkCode}, $keyScan, 2, [UIntPtr]::Zero); ${
    useAlt
      ? 'Start-Sleep -Milliseconds 55; [JarvisNvidiaKey]::keybd_event(0x12, $altScan, 2, [UIntPtr]::Zero);'
      : ''
  } }`;
  return `powershell -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "${psScript}"`;
}

export function buildWindowsNativeCommand(params: {
  target: string;
  targetType?: string;
  targetPath?: string;
}): string {
  const { target = '', targetType = 'app', targetPath = '' } = params;
  const rawPath = String(targetPath || target).trim();
  const lowerPath = rawPath.toLowerCase();
  const lowerTarget = String(target || '').toLowerCase();

  // 0. Comandos especiais de sistema e atalhos NVIDIA ShadowPlay / Windows
  if (lowerPath === 'nvidia:instant-replay-save' || lowerPath === 'nvidia:clip') {
    return buildNvidiaHardwareHotkeyCommand(0x79, true); // Alt + F10
  }
  if (lowerPath === 'nvidia:record-toggle') {
    return buildNvidiaHardwareHotkeyCommand(0x78, true); // Alt + F9
  }
  if (lowerPath === 'nvidia:screenshot') {
    return buildNvidiaHardwareHotkeyCommand(0x70, true); // Alt + F1
  }
  if (lowerPath === 'nvidia:overlay') {
    return buildNvidiaHardwareHotkeyCommand(0x5a, true); // Alt + Z
  }
  if (lowerPath === 'system:volume-up') {
    return 'powershell -NoProfile -WindowStyle Hidden -Command "$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]175) }"';
  }
  if (lowerPath === 'system:volume-down') {
    return 'powershell -NoProfile -WindowStyle Hidden -Command "$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]174) }"';
  }
  if (lowerPath === 'system:volume-mute') {
    return 'powershell -NoProfile -WindowStyle Hidden -Command "$w = New-Object -ComObject WScript.Shell; $w.SendKeys([char]173)"';
  }
  if (lowerPath === 'system:minimize-all') {
    return 'powershell -NoProfile -WindowStyle Hidden -Command "(New-Object -ComObject Shell.Application).MinimizeAll()"';
  }

  // 1. Protocolos diretos de jogos ou apps (steam://rungameid/..., com.epicgames.launcher://, spotify:, discord:)
  // Têm prioridade MÁXIMA para nunca serem substituídos por atalhos .lnk do Menu Iniciar!
  const unquoted = rawPath.replace(/^"|"$/g, '').trim();
  if (
    /^(steam|com\.epicgames\.launcher|spotify|discord|ms-settings|xbox):/i.test(
      unquoted
    )
  ) {
    return `cmd /c start "" "${unquoted}"`;
  }

  // 2. Se o caminho já é um arquivo/pasta real existente no disco (.lnk, .url, .exe ou diretório)
  if (fs.existsSync(unquoted)) {
    const stat = fs.statSync(unquoted);
    if (stat.isDirectory() || targetType === 'folder') {
      return `explorer.exe "${unquoted}"`;
    }
    if (unquoted.toLowerCase().endsWith('.url')) {
      try {
        const urlContent = fs.readFileSync(unquoted, 'utf8');
        const protoMatch = urlContent.match(
          /^[ \t]*URL[ \t]*=[ \t]*((?:steam:\/\/rungameid\/\d+|com\.epicgames\.launcher:\/\/[^\r\n]+))/im
        );
        if (protoMatch && protoMatch[1]) {
          return `cmd /c start "" "${protoMatch[1].trim()}"`;
        }
      } catch {
        // fallback para abrir o .url diretamente
      }
    }
    return `cmd /c start "" "${unquoted}"`;
  }

  // 3. Se for URL web explícita (https://...), abre no navegador padrão ou Edge sem quebrar "&"
  if (/^https?:\/\//i.test(unquoted)) {
    return `powershell -NoProfile -WindowStyle Hidden -Command "Start-Process '${unquoted.replace(/'/g, "''")}'"`;
  }

  // 4. Tenta encontrar automaticamente no Scanner do PC pelo nome do alvo ou caminho
  const matched =
    findBestPcMatch(target, targetType) ||
    findBestPcMatch(rawPath, targetType);

  if (matched) {
    if (matched.category === 'folder') {
      return `explorer.exe "${matched.targetPath}"`;
    }
    return `cmd /c start "" "${matched.targetPath}"`;
  }

  // 5. Pastas clássicas do Windows por palavra-chave
  if (targetType === 'folder' || /\b(pasta|diretorio)\b/i.test(lowerTarget)) {
    const folderMatch = findBestPcMatch(target, 'folder');
    if (folderMatch) {
      return `explorer.exe "${folderMatch.targetPath}"`;
    }
    if (lowerPath.includes('download') || lowerTarget.includes('download')) {
      return `explorer.exe "${path.join(os.homedir(), 'Downloads')}"`;
    }
    if (lowerPath.includes('document') || lowerTarget.includes('document')) {
      return `explorer.exe "${path.join(os.homedir(), 'Documents')}"`;
    }
    if (
      lowerPath.includes('desktop') ||
      lowerTarget.includes('trabalho') ||
      lowerTarget.includes('desktop')
    ) {
      return `explorer.exe "${path.join(os.homedir(), 'Desktop')}"`;
    }
    return `explorer.exe "${os.homedir()}"`;
  }

  // 6. Se o usuário pediu explicitamente uma pesquisa web
  if (lowerTarget.startsWith('pesquisar ')) {
    const query = encodeURIComponent(
      target.replace(/^pesquisar\s+/i, '').trim()
    );
    return `cmd /c start "" "https://www.google.com/search?q=${query}"`;
  }

  // 7. Último recurso: nunca executa start "" "" vazio (que abriria a pasta do projeto no Explorer)
  if (!unquoted) {
    return '';
  }
  return `cmd /c start "" "${unquoted}"`;
}

// ============================================================================
// CACHE DE JANELAS ABERTAS EM BACKGROUND (ZERO LATÊNCIA NO PROMPT DE VOZ)
// ============================================================================
let cachedOpenWindowsText = '';
let isPollingWindows = false;

export function getCachedOpenWindowsText(): string {
  return cachedOpenWindowsText;
}

export function refreshOpenWindowsInBackground() {
  if (process.platform !== 'win32' || isPollingWindows) return;
  isPollingWindows = true;
  const psListCmd = `powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -Property ProcessName, MainWindowTitle | ConvertTo-Json -Compress"`;
  exec(
    psListCmd,
    { timeout: 1800, windowsHide: true },
    (err, stdout) => {
      isPollingWindows = false;
      if (err || !stdout || !stdout.trim()) return;
      try {
        const parsed = JSON.parse(stdout.trim());
        const list = Array.isArray(parsed) ? parsed : [parsed];
        cachedOpenWindowsText = list
          .slice(0, 12)
          .map(
            (p: { ProcessName?: string; MainWindowTitle?: string }) =>
              `${p.ProcessName}: "${p.MainWindowTitle}"`
          )
          .join(' | ');
      } catch {
        // ignore parse errors
      }
    }
  );
}

// Atualiza lista de janelas a cada 8s em background sem bloquear requisições de voz
setInterval(refreshOpenWindowsInBackground, 8000);
refreshOpenWindowsInBackground();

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

  // Se o usuário pediu para fechar uma pasta / explorador de arquivos
  if (
    /\b(pasta|pastas|transferencias|downloads|documentos|ambiente de trabalho|area de trabalho|desktop|imagens|videos|musicas|explorador|explorer)\b/i.test(
      rawQuery
    )
  ) {
    const psCloseFolders = `powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command "$shell = New-Object -ComObject Shell.Application; $wins = @($shell.Windows()); $count = 0; foreach ($w in $wins) { try { $w.Quit(); $count++ } catch {} }; Write-Output ('CLOSED_FOLDERS:' + $count)"`;
    exec(psCloseFolders, { timeout: 4500, windowsHide: true }, (_err, stdout) => {
      const out = String(stdout || '').trim();
      const closedCount = out.includes('CLOSED_FOLDERS:')
        ? Number(out.split('CLOSED_FOLDERS:')[1]?.trim() || '1') || 1
        : 1;
      onDone({
        ok: true,
        closedCount,
        closedName: 'Janelas do Explorador de Ficheiros',
        query: cleanTarget || 'pasta',
        spokenReply: sanitizeFn(
          'Feito, chefe! Já fechei a pasta no seu Windows Explorer.'
        ),
      });
    });
    return;
  }

  // Mapeamento inteligente de nomes falados -> nomes de processos e títulos de janela reais do Windows
  const processAliasMap: Record<string, string[]> = {
    youtube: ['youtube', 'msedge', 'chrome', 'brave', 'opera', 'firefox'],
    navegador: ['msedge', 'chrome', 'brave', 'opera', 'firefox'],
    edge: ['msedge', 'edge'],
    chrome: ['chrome', 'google chrome'],
    brave: ['brave'],
    opera: ['opera'],
    firefox: ['firefox'],
    discord: ['discord'],
    spotify: ['spotify'],
    steam: ['steam', 'steamwebhelper'],
    epic: ['epicgameslauncher'],
    'arc raiders': ['pioneer', 'arcraiders', 'arc raiders', 'discovery'],
    arc: ['pioneer', 'arcraiders', 'arc raiders'],
    'rob run': ['robrun', 'rob run', 'unreal'],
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
    whatsapp: ['whatsapp'],
  };

  const matchedItem = findBestPcMatch(cleanTarget);
  const candidateTokens = new Set<string>();
  if (cleanTarget) {
    candidateTokens.add(cleanTarget);
    for (const part of cleanTarget.split(' ')) {
      if (part.length >= 2) candidateTokens.add(part);
    }
  }
  if (matchedItem) {
    const normItem = normalizeText(matchedItem.name);
    candidateTokens.add(normItem);
    for (const part of normItem.split(' ')) {
      if (part.length >= 3) candidateTokens.add(part);
    }
    const baseTarget = path
      .basename(
        matchedItem.targetPath,
        path.extname(matchedItem.targetPath)
      )
      .toLowerCase();
    if (baseTarget && baseTarget.length >= 2 && !baseTarget.startsWith('rungameid')) {
      candidateTokens.add(baseTarget);
    }
  }

  for (const [key, aliases] of Object.entries(processAliasMap)) {
    if (cleanTarget.includes(key) || key.includes(cleanTarget)) {
      for (const a of aliases) candidateTokens.add(a.toLowerCase());
    }
  }

  const tokensArray = Array.from(candidateTokens)
    .map((t) => t.replace(/[^a-z0-9._ -]/gi, '').trim())
    .filter((t) => t.length >= 2);

  // Script PowerShell que procura processos com janela aberta cujo ProcessName ou MainWindowTitle bate com o pedido (ou fecha a janela ativa em segundo plano se for pedido genérico)
  const psTokensJson = JSON.stringify(
    tokensArray.length > 0 ? tokensArray : ['__active__']
  ).replace(/"/g, "'");

  const psCloseScript = `
$tokens = @(${psTokensJson.slice(1, -1)});
$ownPids = @($PID);
$closed = @();

$procs = Get-Process | Where-Object {
  $_.Id -notin $ownPids -and
  $_.ProcessName -notin @('explorer', 'node', 'tsx', 'cmd', 'powershell', 'pwsh', 'conhost', 'WindowsTerminal', 'svchost', 'dwm', 'SearchHost', 'StartMenuExperienceHost', 'ShellExperienceHost', 'TextInputHost')
};

foreach ($p in $procs) {
  $pName = ($p.ProcessName).ToLower();
  $wTitle = ($p.MainWindowTitle).ToLower();
  foreach ($tk in $tokens) {
    if ($tk -ne '__active__' -and ($pName -like "*$tk*" -or ($wTitle -ne '' -and $wTitle -like "*$tk*"))) {
      try {
        $null = $p.CloseMainWindow();
        Start-Sleep -Milliseconds 150;
        if (-not $p.HasExited) {
          Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue;
        }
        $closed += "$($p.ProcessName) ($($p.MainWindowTitle))";
      } catch {}
      break;
    }
  }
}

if ($closed.Count -eq 0 -and ($tokens -contains 'youtube' -or $tokens -contains 'whatsapp')) {
  $wsh = New-Object -ComObject WScript.Shell;
  $browser = Get-Process | Where-Object { $_.ProcessName -in @('msedge','chrome','brave','opera','firefox') -and $_.MainWindowTitle -ne '' } | Select-Object -First 1;
  if ($browser) {
    $null = $wsh.AppActivate($browser.Id);
    Start-Sleep -Milliseconds 120;
    $wsh.SendKeys('^w');
    $closed += "Aba do navegador ($($browser.MainWindowTitle))";
  }
}

if ($closed.Count -gt 0) {
  Write-Output ("CLOSED_OK:" + ($closed -join ', '));
} else {
  Write-Output "NOT_FOUND";
}
`
    .replace(/\r?\n/g, ' ')
    .replace(/"/g, '\\"');

  exec(
    `powershell -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "${psCloseScript}"`,
    { timeout: 5500, windowsHide: true },
    (_error, stdout) => {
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
    }
  );
}

function encodePowerShellCommand(script: string): string {
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${b64}`;
}

function buildVkTapScript(vkHex: number, repeat = 1): string {
  const safeRepeat = Math.max(1, Math.min(60, Math.round(repeat)));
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
  [JarvisKeyTap]::keybd_event(${vkHex}, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 15
  [JarvisKeyTap]::keybd_event(${vkHex}, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 20
}
`.trim();
}

function buildVkComboScript(modVkHex: number, keyVkHex: number): string {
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
[JarvisKeyCombo]::keybd_event(${modVkHex}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 25
[JarvisKeyCombo]::keybd_event(${keyVkHex}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 35
[JarvisKeyCombo]::keybd_event(${keyVkHex}, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 25
[JarvisKeyCombo]::keybd_event(${modVkHex}, 0, 2, [UIntPtr]::Zero)
`.trim();
}

export function executeWindowsSystemOperation(
  operationRaw: string,
  paramRaw: string,
  fileContentRaw: string,
  sanitizeFn: (text: string) => string,
  sendResponse: (statusCode: number, payload: Record<string, unknown>) => void
) {
  const op = String(operationRaw || '')
    .trim()
    .toLowerCase();
  const param = String(paramRaw || '').trim();
  const fileContent = String(fileContentRaw || '').trim();
  const isWin = process.platform === 'win32';

  const finishWithExec = (
    cmd: string,
    spokenOk: string,
    extraPayload: Record<string, unknown> = {}
  ) => {
    if (!isWin) {
      sendResponse(200, {
        ok: true,
        nativeExecuted: false,
        platform: process.platform,
        command: cmd,
        spokenReply: sanitizeFn(spokenOk),
        ...extraPayload,
      });
      return;
    }

    exec(cmd, { windowsHide: true, timeout: 12000 }, (error) => {
      if (error) {
        sendResponse(200, {
          ok: false,
          nativeExecuted: false,
          command: cmd,
          error: error.message,
          spokenReply: sanitizeFn(
            `Chefe, o Windows devolveu um erro ao executar ${op.replace(/_/g, ' ')}: ${error.message}`
          ),
          ...extraPayload,
        });
        return;
      }
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        command: cmd,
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

  // 2. Relatório de sistema em tempo real (funciona em Windows e Preview)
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
      `- **Máquina:** ${os.hostname()} (${os.platform()} ${os.arch()})`,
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
    const wantsOff = /\b(desativar|desligar|parar|off|falso|false|nao|não|silenciar)\b/i.test(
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

  // 4. Operações de Energia e Sessão do Windows
  if (op === 'desligar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const delaySec = delayMatch
      ? Math.max(0, Math.min(3600, Number(delayMatch[1])))
      : 5;
    const cmd = `shutdown.exe /s /t ${delaySec}`;
    finishWithExec(
      cmd,
      delaySec > 0
        ? `A encerrar o computador em ${delaySec} segundos, chefe. Se mudar de ideias, diga cancelar desligamento.`
        : 'A encerrar o computador agora, chefe.'
    );
    return;
  }

  if (op === 'reiniciar_pc') {
    const delayMatch = param.match(/\b(\d{1,4})\b/);
    const delaySec = delayMatch
      ? Math.max(0, Math.min(3600, Number(delayMatch[1])))
      : 5;
    const cmd = `shutdown.exe /r /t ${delaySec}`;
    finishWithExec(
      cmd,
      delaySec > 0
        ? `A reiniciar o computador em ${delaySec} segundos, chefe.`
        : 'A reiniciar o computador agora, chefe.'
    );
    return;
  }

  if (op === 'cancelar_desligamento') {
    finishWithExec(
      'shutdown.exe /a',
      'Desligamento cancelado, chefe. O computador vai continuar ligado.'
    );
    return;
  }

  if (op === 'suspender_pc') {
    const cmd = encodePowerShellCommand(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)`
    );
    finishWithExec(cmd, 'A colocar o computador em suspensão, chefe.');
    return;
  }

  if (op === 'hibernar_pc') {
    finishWithExec('shutdown.exe /h', 'A hibernar o computador, chefe.');
    return;
  }

  if (op === 'bloquear_pc') {
    finishWithExec(
      'rundll32.exe user32.dll,LockWorkStation',
      'Ecrã bloqueado, chefe.'
    );
    return;
  }

  // 5. Controlos Multimédia e Volume
  if (op === 'play_pause') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xb3, 1)),
      'Pronto, chefe.'
    );
    return;
  }
  if (op === 'proximo') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xb0, 1)),
      'Avançado para a próxima faixa, chefe.'
    );
    return;
  }
  if (op === 'anterior') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xb1, 1)),
      'Voltei para a faixa anterior, chefe.'
    );
    return;
  }
  if (op === 'aumentar_volume') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xaf, 5)),
      'Volume aumentado, chefe.'
    );
    return;
  }
  if (op === 'diminuir_volume') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xae, 5)),
      'Volume reduzido, chefe.'
    );
    return;
  }
  if (op === 'mudo' || op === 'mutar_volume') {
    finishWithExec(
      encodePowerShellCommand(buildVkTapScript(0xad, 1)),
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
    finishWithExec(
      encodePowerShellCommand(script),
      `Volume ajustado para ${targetPct} por cento, chefe.`
    );
    return;
  }

  // 6. Controlo de Janelas do Windows
  if (op === 'minimizar_tudo') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x5b, 0x44)),
      'Todas as janelas minimizadas, chefe.'
    );
    return;
  }
  if (op === 'alternar_janela') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x12, 0x09)),
      'Alternei para a janela anterior, chefe.'
    );
    return;
  }
  if (op === 'maximizar_janela') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x5b, 0x26)),
      'Janela maximizada, chefe.'
    );
    return;
  }
  if (op === 'dividir_tela_esquerda') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x5b, 0x25)),
      'Janela encaixada à esquerda, chefe.'
    );
    return;
  }
  if (op === 'dividir_tela_direita') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x5b, 0x27)),
      'Janela encaixada à direita, chefe.'
    );
    return;
  }

  // 7. Atalhos NVIDIA Overlay
  if (op === 'nvidia_fps') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x12, 0x52)),
      'Contador de FPS da NVIDIA alternado, chefe.'
    );
    return;
  }
  if (op === 'nvidia_overlay') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x12, 0x5a)),
      'Painel NVIDIA alternado, chefe.'
    );
    return;
  }
  if (op === 'nvidia_record') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x12, 0x78)),
      'Gravação NVIDIA alternada, chefe.'
    );
    return;
  }
  if (op === 'nvidia_replay') {
    finishWithExec(
      encodePowerShellCommand(buildVkComboScript(0x12, 0x79)),
      'Repetição instantânea NVIDIA guardada, chefe.'
    );
    return;
  }

  // 8. Criar ficheiro na Área de Trabalho (Desktop)
  if (op === 'criar_arquivo_desktop') {
    const safeFileName =
      (param || 'nota-jarvis.txt')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/^\.+/, '')
        .trim() || 'nota-jarvis.txt';
    const finalName = /\.[a-z0-9]{1,6}$/i.test(safeFileName)
      ? safeFileName
      : `${safeFileName}.txt`;
    const desktopDir = path.join(os.homedir(), 'Desktop');
    const fullPath = path.join(desktopDir, finalName);

    if (!isWin) {
      sendResponse(200, {
        ok: true,
        nativeExecuted: false,
        command: `WRITE_FILE("${fullPath}")`,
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
      fs.writeFileSync(fullPath, fileContent || '', 'utf8');
      sendResponse(200, {
        ok: true,
        nativeExecuted: true,
        command: `WRITE_FILE("${fullPath}")`,
        spokenReply: sanitizeFn(
          `Pronto, chefe! Criei o ficheiro ${finalName} no Ambiente de Trabalho.`
        ),
      });
    } catch (err: unknown) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: `WRITE_FILE("${fullPath}")`,
        error: err instanceof Error ? err.message : String(err),
        spokenReply: sanitizeFn(
          `Chefe, não consegui gravar o ficheiro ${finalName} no Ambiente de Trabalho.`
        ),
      });
    }
    return;
  }

  // 9. Digitar/colar texto na janela ativa onde está o cursor
  if (op === 'digitar_texto_janela_ativa') {
    const textToType = fileContent || param;
    if (!textToType) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: 'TYPE_ACTIVE_WINDOW("")',
        spokenReply: sanitizeFn('Chefe, diga-me o texto que quer que eu escreva.'),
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
    finishWithExec(
      encodePowerShellCommand(script),
      'Texto escrito na janela ativa, chefe.'
    );
    return;
  }

  // 10. Abrir último ficheiro descarregado em Transferências / Downloads
  if (op === 'abrir_ultimo_download') {
    const downloadsDir = path.join(os.homedir(), 'Downloads');
    if (!isWin || !fs.existsSync(downloadsDir)) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: `OPEN_LATEST_DOWNLOAD("${downloadsDir}")`,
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
      finishWithExec(
        `cmd /c start "" "${latest.path}"`,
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

  // 11. Organizar pasta Transferências / Downloads em subpastas por tipo
  if (op === 'organizar_downloads') {
    const downloadsDir = path.join(os.homedir(), 'Downloads');
    if (!isWin || !fs.existsSync(downloadsDir)) {
      sendResponse(200, {
        ok: false,
        nativeExecuted: false,
        command: `ORGANIZE_DOWNLOADS("${downloadsDir}")`,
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
  // 0. Se for uma operação de sistema / energia / multimédia / janelas / NVIDIA,
  // encaminha diretamente para o executor dedicado (impede abrir a pasta do projeto com start "" "")!
  const systemOp = String(body?.operation || body?.operacao || '').trim();
  if (systemOp) {
    executeWindowsSystemOperation(
      systemOp,
      String(body?.param || body?.parametro || ''),
      String(body?.fileContent || body?.conteudoArquivo || ''),
      sanitizeFn,
      sendResponse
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

  // Se o targetPath já for um protocolo direto (ex: steam://rungameid/...), NUNCA o substitui por um atalho .lnk do Menu Iniciar!
  // E se o utilizador pediu por voz (sem targetPath de protocolo), usa o matchedItem (que dá prioridade a steam://rungameid/...).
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

  // Trava de segurança: nunca executa start "" "" vazio (que abriria a pasta do projeto no Explorer)
  if (!target && !resolvedTargetPath) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error: 'Nenhum alvo ou operação de Windows foi especificado.',
    });
    return;
  }

  const cmd = buildWindowsNativeCommand({
    target,
    targetType: resolvedCategory,
    targetPath: resolvedTargetPath,
  });

  if (!cmd) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      command: '',
      error: 'Comando vazio bloqueado por segurança.',
    });
    return;
  }

  const isWin = process.platform === 'win32';
  if (!isWin) {
    sendResponse(200, {
      ok: false,
      nativeExecuted: false,
      platform: process.platform,
      command: cmd,
      resolvedPath: resolvedTargetPath,
      matchedItem,
      message:
        'Servidor atual está rodando em container Linux (Cloud Preview). Para abrir programas direto no seu Windows sem a Ponte Local, rode "npm run dev" no terminal do seu PC.',
    });
    return;
  }

  exec(cmd, { windowsHide: true }, (error) => {
    if (error) {
      sendResponse(500, {
        ok: false,
        nativeExecuted: false,
        command: cmd,
        resolvedPath: resolvedTargetPath,
        matchedItem,
        error: error.message,
      });
      return;
    }
    sendResponse(200, {
      ok: true,
      nativeExecuted: true,
      command: cmd,
      resolvedPath: resolvedTargetPath,
      matchedItem,
    });
  });
}
