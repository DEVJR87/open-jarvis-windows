import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { exec } from 'child_process';
import crypto from 'crypto';
import dgram from 'dgram';
import https from 'https';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  FunctionDeclaration,
} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '.env.txt') });
dotenv.config();

const MEMORY_FILE_PATH = path.join(__dirname, 'jarvis-memory.json');

let cachedGenClient: GoogleGenAI | null = null;
let cachedVertexGenClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;
let preferVertexForAqKey = false;

function readKeyFromLocalEnvFiles(): string {
  for (const filename of ['.env', '.env.txt']) {
    try {
      const filePath = path.join(__dirname, filename);
      if (fs.existsSync(filePath)) {
        const rawContent = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
        const match = rawContent.match(
          /^[ \t]*(?:VITE_)?(?:GEMINI|GOOGLE)_API_KEY[ \t]*=[ \t]*([^\r\n#]+)/im
        );
        if (match && match[1]) {
          const cleaned = match[1].replace(/["'\s\r\n\t]/g, '').trim();
          if (
            cleaned &&
            cleaned !== 'MY_GEMINI_API_KEY' &&
            !/^(?:APP_URL|VITE_|http)/i.test(cleaned)
          ) {
            return cleaned;
          }
        }
        // Caso o usuário tenha colado a chave AQ. ou AIza diretamente na linha sem "GEMINI_API_KEY="
        const directMatch = rawContent.match(/^[ \t]*((?:AQ\.|AIza)[A-Za-z0-9._-]+)[ \t]*$/m);
        if (directMatch && directMatch[1]) {
          return directMatch[1].trim();
        }
      }
    } catch {
      // ignore read errors
    }
  }
  return '';
}

function resolveActiveGeminiApiKey(overrideKey?: unknown): string {
  const customStr = typeof overrideKey === 'string' ? overrideKey.trim() : '';
  const diskKey = readKeyFromLocalEnvFiles();
  const rawKey =
    customStr ||
    diskKey ||
    process.env.GEMINI_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    '';
  return rawKey.replace(/["'\s\r\n\t]/g, '').trim();
}

function getGenClient(overrideKey?: unknown, forceVertex = false): GoogleGenAI {
  const apiKey = resolveActiveGeminiApiKey(overrideKey);
  if (!apiKey) {
    throw new Error(
      'Chave GEMINI_API_KEY ausente no arquivo .env ou nas configurações.'
    );
  }
  if (cachedApiKey !== apiKey) {
    cachedGenClient = null;
    cachedVertexGenClient = null;
    cachedApiKey = apiKey;
  }

  const useVertex = forceVertex || (apiKey.startsWith('AQ.') && preferVertexForAqKey);
  if (useVertex) {
    if (!cachedVertexGenClient) {
      cachedVertexGenClient = new GoogleGenAI({
        vertexai: true,
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return cachedVertexGenClient;
  }

  if (!cachedGenClient) {
    cachedGenClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedGenClient;
}

// ============================================================================
// 1. TELEMETRIA REAL DE CPU
// ============================================================================
let lastCpuIdle = 0;
let lastCpuTotal = 0;

function getCpuDeltaPct(): number {
  const cpus = os.cpus();
  if (!cpus || cpus.length === 0) return 12;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const type in cpu.times) {
      total += cpu.times[type as keyof typeof cpu.times];
    }
    idle += cpu.times.idle;
  }
  const idleDiff = idle - lastCpuIdle;
  const totalDiff = total - lastCpuTotal;
  lastCpuIdle = idle;
  lastCpuTotal = total;

  if (totalDiff <= 0) return 12;
  const busyPct = Math.round(100 - (100 * idleDiff) / totalDiff);
  return Math.max(2, Math.min(99, busyPct));
}

// ============================================================================
// 2. SCANNER UNIVERSAL DO WINDOWS (STEAM, ATALHOS .LNK/.URL, MENU INICIAR, PASTAS)
// ============================================================================
interface DiscoveredPcItem {
  name: string;
  normName: string;
  category: 'game' | 'app' | 'folder';
  targetPath: string;
  isFallbackOnly?: boolean;
  isPrimaryFolder?: boolean;
}

let cachedPcItems: DiscoveredPcItem[] = [];
let lastScanTimestamp = 0;

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Dicionário de jogos populares (Steam AppIDs & Protocolos) — Inclui ARC Raiders!
const KNOWN_GAMES_DB: Array<{
  keywords: string[];
  name: string;
  targetPath: string;
}> = [
  {
    keywords: ['arc raiders', 'arc raider', 'ark raiders', 'raiders'],
    name: 'ARC Raiders',
    targetPath: 'steam://rungameid/1808500',
  },
  {
    keywords: ['f1 25', 'f125', 'formula 1 25', 'f1 2025', 'f1'],
    name: 'F1 25',
    targetPath: 'steam://rungameid/3059520',
  },
  {
    keywords: ['f1 24', 'f124', 'formula 1 24', 'f1 2024'],
    name: 'F1 24',
    targetPath: 'steam://rungameid/2488620',
  },
  {
    keywords: ['counter strike', 'cs2', 'cs 2', 'counter-strike'],
    name: 'Counter-Strike 2',
    targetPath: 'steam://rungameid/730',
  },
  {
    keywords: ['cyberpunk', 'cyberpunk 2077'],
    name: 'Cyberpunk 2077',
    targetPath: 'steam://rungameid/1091500',
  },
  {
    keywords: ['dota', 'dota 2'],
    name: 'Dota 2',
    targetPath: 'steam://rungameid/570',
  },
  {
    keywords: ['pubg', 'battlegrounds'],
    name: 'PUBG: BATTLEGROUNDS',
    targetPath: 'steam://rungameid/578080',
  },
  {
    keywords: ['apex', 'apex legends'],
    name: 'Apex Legends',
    targetPath: 'steam://rungameid/1172470',
  },
  {
    keywords: ['gta', 'gta v', 'gta 5', 'grand theft auto'],
    name: 'Grand Theft Auto V',
    targetPath: 'steam://rungameid/271590',
  },
  {
    keywords: ['red dead', 'rdr2', 'red dead redemption'],
    name: 'Red Dead Redemption 2',
    targetPath: 'steam://rungameid/1174180',
  },
  {
    keywords: ['elden ring'],
    name: 'Elden Ring',
    targetPath: 'steam://rungameid/1245620',
  },
  {
    keywords: ['helldivers', 'helldivers 2'],
    name: 'HELLDIVERS 2',
    targetPath: 'steam://rungameid/553850',
  },
  {
    keywords: ['marvel rivals', 'rivals'],
    name: 'Marvel Rivals',
    targetPath: 'steam://rungameid/2767030',
  },
  {
    keywords: ['rust'],
    name: 'Rust',
    targetPath: 'steam://rungameid/252490',
  },
  {
    keywords: ['warzone', 'call of duty', 'cod'],
    name: 'Call of Duty',
    targetPath: 'steam://rungameid/1938090',
  },
  {
    keywords: ['baldur', 'baldurs gate'],
    name: "Baldur's Gate 3",
    targetPath: 'steam://rungameid/1086940',
  },
  {
    keywords: ['delta force'],
    name: 'Delta Force',
    targetPath: 'steam://rungameid/2507950',
  },
  {
    keywords: ['path of exile 2', 'poe 2', 'poe2'],
    name: 'Path of Exile 2',
    targetPath: 'steam://rungameid/2694490',
  },
  {
    keywords: ['deadlock'],
    name: 'Deadlock',
    targetPath: 'steam://rungameid/1422450',
  },
  {
    keywords: ['ea fc', 'fc 25', 'fc 24', 'fifa'],
    name: 'EA SPORTS FC',
    targetPath: 'steam://rungameid/2669320',
  },
  {
    keywords: ['fortnite'],
    name: 'Fortnite',
    targetPath:
      'com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=launch&silent=true',
  },
];

function isLikelyInstalledGameShortcut(
  baseName: string,
  fullPath: string,
  targetUrlOrPath: string
): boolean {
  const cleanName = baseName.trim();
  // Nunca classificar os launchers em si como jogos (ficam na aba APPS)
  if (
    /^(?:steam|epic\s*games(?:\s*launcher)?|riot\s*client|ea(?:\s*app)?|ubisoft\s*connect|battle\.?net|gog\s*galaxy|xbox|geforce\s*experience|nvidia\s*app|amd\s*software)$/i.test(
      cleanName
    )
  ) {
    return false;
  }
  if (
    targetUrlOrPath.startsWith('steam://') ||
    targetUrlOrPath.includes('epicgames') ||
    targetUrlOrPath.startsWith('uplay://') ||
    targetUrlOrPath.startsWith('battlenet://') ||
    targetUrlOrPath.startsWith('origin://')
  ) {
    return true;
  }
  if (
    /\\(?:Games|Jogos|Steam|Epic Games|Riot Games|EA Games|Ubisoft)\\/i.test(
      fullPath
    )
  ) {
    return true;
  }
  const norm = normalizeText(cleanName);
  if (
    KNOWN_GAMES_DB.some(
      (g) =>
        normalizeText(g.name) === norm ||
        g.keywords.some((kw) => normalizeText(kw) === norm)
    )
  ) {
    return true;
  }
  return /\b(?:rob\s*run|f1\s*2[0-9]|arc\s*raiders|ea\s*sports|fc\s*2[0-9]|fifa|forza|assetto\s*corsa|iracing|euro\s*truck|american\s*truck|minecraft|roblox|fortnite|valorant|league\s*of\s*legends|gta|grand\s*theft\s*auto|red\s*dead|cyberpunk|counter\s*strike|cs\s*2|dota|pubg|apex\s*legends|elden\s*ring|helldivers|marvel\s*rivals|call\s*of\s*duty|warzone|baldur|delta\s*force|path\s*of\s*exile|deadlock|football\s*manager|flight\s*simulator|the\s*sims|rocket\s*league|overwatch)\b/i.test(
    norm
  );
}

function walkShortcutsRecursive(
  dirPath: string,
  results: DiscoveredPcItem[],
  depth = 0
) {
  if (depth > 3 || !fs.existsSync(dirPath)) return;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        // Ignora pastas de desinstaladores ou manuais
        if (!/uninstall|desinstalar|sdk|documentation/i.test(entry.name)) {
          walkShortcutsRecursive(fullPath, results, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.lnk' || ext === '.url') {
          const baseName = path.basename(entry.name, ext);
          if (
            /uninstall|desinstalar|readme|leia-me|help|ajuda|website/i.test(
              baseName
            )
          ) {
            continue;
          }
          let target = fullPath;

          // Se for .url (muito usado pela Steam e Epic na Área de Trabalho), lê a URL interna
          if (ext === '.url') {
            try {
              const content = fs.readFileSync(fullPath, 'utf-8');
              const urlMatch = content.match(/^URL=(.+)$/m);
              if (urlMatch && urlMatch[1]) {
                const rawUrl = urlMatch[1].trim();
                if (
                  rawUrl.startsWith('steam://') ||
                  rawUrl.includes('epicgames') ||
                  rawUrl.startsWith('uplay://') ||
                  rawUrl.startsWith('com.epicgames')
                ) {
                  target = rawUrl;
                }
              }
            } catch {
              // mantém o arquivo .url
            }
          }

          const cat: 'game' | 'app' = isLikelyInstalledGameShortcut(
            baseName,
            fullPath,
            target
          )
            ? 'game'
            : 'app';

          results.push({
            name: baseName,
            normName: normalizeText(baseName),
            category: cat,
            targetPath: target,
            isFallbackOnly: false,
          });
        }
      }
    }
  } catch {
    // ignore permission errors
  }
}

function scanEpicGamesManifests(results: DiscoveredPcItem[]) {
  const epicManifestsDir =
    'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  if (!fs.existsSync(epicManifestsDir)) return;
  try {
    const files = fs.readdirSync(epicManifestsDir);
    for (const file of files) {
      if (!file.endsWith('.item')) continue;
      try {
        const raw = fs.readFileSync(path.join(epicManifestsDir, file), 'utf-8');
        const parsed = JSON.parse(raw);
        const displayName = String(parsed?.DisplayName || '').trim();
        const appName = String(parsed?.AppName || '').trim();
        const installLoc = String(parsed?.InstallLocation || '').trim();
        const launchExe = String(parsed?.LaunchExecutable || '').trim();
        if (
          !displayName ||
          /unreal\s*engine|epic\s*games\s*launcher|directx|redist/i.test(
            displayName
          )
        ) {
          continue;
        }
        let targetPath = '';
        if (installLoc && launchExe && fs.existsSync(path.join(installLoc, launchExe))) {
          targetPath = path.join(installLoc, launchExe);
        } else if (appName) {
          targetPath = `com.epicgames.launcher://apps/${encodeURIComponent(appName)}?action=launch&silent=true`;
        }
        if (targetPath) {
          results.push({
            name: displayName,
            normName: normalizeText(displayName),
            category: 'game',
            targetPath,
            isFallbackOnly: false,
          });
        }
      } catch {
        // ignore malformed manifest
      }
    }
  } catch {
    // ignore
  }
}

function scanSteamManifests(results: DiscoveredPcItem[]) {
  const candidateSteamAppsDirs = new Set<string>([
    'C:\\Program Files (x86)\\Steam\\steamapps',
    'C:\\Program Files\\Steam\\steamapps',
    'D:\\SteamLibrary\\steamapps',
    'D:\\Steam\\steamapps',
    'E:\\SteamLibrary\\steamapps',
    'E:\\Steam\\steamapps',
    'F:\\SteamLibrary\\steamapps',
    'G:\\SteamLibrary\\steamapps',
  ]);

  // Lê libraryfolders.vdf caso a Steam tenha bibliotecas em outros discos
  for (const baseDir of Array.from(candidateSteamAppsDirs)) {
    const vdfPath = path.join(baseDir, 'libraryfolders.vdf');
    if (fs.existsSync(vdfPath)) {
      try {
        const vdfContent = fs.readFileSync(vdfPath, 'utf-8');
        const pathMatches = vdfContent.matchAll(/"path"\s+"([^"]+)"/g);
        for (const m of pathMatches) {
          if (m[1]) {
            const cleanLib = m[1].replace(/\\\\/g, '\\');
            candidateSteamAppsDirs.add(path.join(cleanLib, 'steamapps'));
          }
        }
      } catch {
        // ignore
      }
    }
  }

  for (const steamAppsDir of candidateSteamAppsDirs) {
    if (!fs.existsSync(steamAppsDir)) continue;
    try {
      const files = fs.readdirSync(steamAppsDir);
      for (const file of files) {
        if (file.startsWith('appmanifest_') && file.endsWith('.acf')) {
          const acfPath = path.join(steamAppsDir, file);
          const content = fs.readFileSync(acfPath, 'utf-8');
          const idMatch = content.match(/"appid"\s+"(\d+)"/);
          const nameMatch = content.match(/"name"\s+"([^"]+)"/);
          if (idMatch && nameMatch) {
            const appId = idMatch[1];
            const gameName = nameMatch[1];
            if (!/Steamworks Common Redistributables|Proton|Steam Linux/i.test(gameName)) {
              results.push({
                name: gameName,
                normName: normalizeText(gameName),
                category: 'game',
                targetPath: `steam://rungameid/${appId}`,
              });
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

function resolveFirstExistingDir(candidates: string[]): string {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0] || '';
}

function scanUserFolders(results: DiscoveredPcItem[]) {
  const home = os.homedir();
  const baseFolders: Array<{ aliases: string[]; label: string; dir: string }> = [
    {
      aliases: [
        'area de trabalho',
        'ambiente de trabalho',
        'desktop',
        'ecra principal',
      ],
      label: 'Área de Trabalho',
      dir: resolveFirstExistingDir([
        path.join(home, 'OneDrive', 'Ambiente de Trabalho'),
        path.join(home, 'OneDrive', 'Área de Trabalho'),
        path.join(home, 'OneDrive', 'Desktop'),
        path.join(home, 'Ambiente de Trabalho'),
        path.join(home, 'Área de Trabalho'),
        path.join(home, 'Desktop'),
      ]),
    },
    {
      aliases: ['downloads', 'download', 'transferencias', 'baixados'],
      label: 'Pasta Downloads',
      dir: resolveFirstExistingDir([
        path.join(home, 'Downloads'),
        path.join(home, 'Transferências'),
      ]),
    },
    {
      aliases: ['documentos', 'documents', 'meus documentos'],
      label: 'Pasta Documentos',
      dir: resolveFirstExistingDir([
        path.join(home, 'OneDrive', 'Documentos'),
        path.join(home, 'OneDrive', 'Documents'),
        path.join(home, 'Documentos'),
        path.join(home, 'Documents'),
      ]),
    },
    {
      aliases: ['videos', 'meus videos', 'gravacoes', 'clips'],
      label: 'Pasta Vídeos',
      dir: resolveFirstExistingDir([
        path.join(home, 'Videos'),
        path.join(home, 'Vídeos'),
      ]),
    },
    {
      aliases: ['imagens', 'pictures', 'fotos', 'prints', 'capturas'],
      label: 'Pasta Imagens',
      dir: resolveFirstExistingDir([
        path.join(home, 'OneDrive', 'Imagens'),
        path.join(home, 'OneDrive', 'Pictures'),
        path.join(home, 'Pictures'),
        path.join(home, 'Imagens'),
      ]),
    },
    {
      aliases: ['musicas', 'music', 'audios'],
      label: 'Pasta Músicas',
      dir: resolveFirstExistingDir([
        path.join(home, 'Music'),
        path.join(home, 'Música'),
      ]),
    },
    {
      aliases: ['disco c', 'drive c', 'unidade c'],
      label: 'Disco Local (C:)',
      dir: 'C:\\',
    },
    {
      aliases: ['disco d', 'drive d', 'unidade d'],
      label: 'Disco Local (D:)',
      dir: 'D:\\',
    },
  ];

  for (const bf of baseFolders) {
    if (fs.existsSync(bf.dir)) {
      for (const alias of bf.aliases) {
        results.push({
          name: bf.label,
          normName: normalizeText(alias),
          category: 'folder',
          targetPath: bf.dir,
          isFallbackOnly: false,
          isPrimaryFolder: true,
        });
      }
      // Também indexa as subpastas diretas dentro de Desktop, Documents, Downloads e Videos para comandos de voz
      try {
        const subEntries = fs.readdirSync(bf.dir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (sub.isDirectory() && !sub.name.startsWith('.')) {
            results.push({
              name: `Pasta ${sub.name}`,
              normName: normalizeText(sub.name),
              category: 'folder',
              targetPath: path.join(bf.dir, sub.name),
              isFallbackOnly: false,
              isPrimaryFolder: false,
            });
          }
        }
      } catch {
        // ignore
      }
    }
  }
}

function expandWindowsEnvVars(rawPath: string): string {
  return rawPath.replace(/%([^%]+)%/g, (_, varName) => {
    return process.env[varName] || process.env[varName.toUpperCase()] || '';
  });
}

function scanRealWindowsPrograms(results: DiscoveredPcItem[]) {
  const home = os.homedir();
  const localAppData =
    process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const drives = ['C:', 'D:', 'E:', 'F:', 'G:'];

  // Procura executáveis reais instalados em qualquer disco do usuário (sem caminhos inventados!)
  for (const drv of drives) {
    if (!fs.existsSync(`${drv}\\`)) continue;

    const candidates: Array<{
      name: string;
      aliases: string[];
      cat: 'app' | 'game';
      relPaths: string[];
    }> = [
      {
        name: 'OBS Studio',
        aliases: ['obs', 'obs studio', 'obs64', 'gravador obs'],
        cat: 'app',
        relPaths: [
          `${drv}\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe`,
          `${drv}\\Program Files (x86)\\obs-studio\\bin\\64bit\\obs64.exe`,
          `${drv}\\Program Files (x86)\\Steam\\steamapps\\common\\OBS Studio\\bin\\64bit\\obs64.exe`,
          `${drv}\\SteamLibrary\\steamapps\\common\\OBS Studio\\bin\\64bit\\obs64.exe`,
        ],
      },
      {
        name: 'Discord',
        aliases: ['discord', 'chat discord'],
        cat: 'app',
        relPaths: [path.join(localAppData, 'Discord', 'Update.exe')],
      },
      {
        name: 'Visual Studio Code',
        aliases: ['vscode', 'vs code', 'visual studio code', 'codigo'],
        cat: 'app',
        relPaths: [
          path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
          `${drv}\\Program Files\\Microsoft VS Code\\Code.exe`,
        ],
      },
      {
        name: 'Spotify',
        aliases: ['spotify', 'musica spotify'],
        cat: 'app',
        relPaths: [
          path.join(
            process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
            'Spotify',
            'Spotify.exe'
          ),
          path.join(localAppData, 'Microsoft', 'WindowsApps', 'Spotify.exe'),
        ],
      },
      {
        name: 'Steam',
        aliases: ['steam', 'loja steam'],
        cat: 'app',
        relPaths: [
          `${drv}\\Program Files (x86)\\Steam\\steam.exe`,
          `${drv}\\Program Files\\Steam\\steam.exe`,
        ],
      },
      {
        name: 'Epic Games Launcher',
        aliases: ['epic', 'epic games'],
        cat: 'app',
        relPaths: [
          `${drv}\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe`,
          `${drv}\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe`,
        ],
      },
    ];

    for (const cand of candidates) {
      for (const fullP of cand.relPaths) {
        if (fs.existsSync(fullP)) {
          const finalTarget =
            cand.name === 'Discord' && fullP.toLowerCase().endsWith('update.exe')
              ? `"${fullP}" --processStart Discord.exe`
              : fullP;
          for (const al of cand.aliases) {
            results.push({
              name: cand.name,
              normName: normalizeText(al),
              category: cand.cat,
              targetPath: finalTarget,
            });
          }
          break;
        }
      }
    }
  }
}

let isScanInProgress = false;

function buildScannedPcItemsSync(): DiscoveredPcItem[] {
  const results: DiscoveredPcItem[] = [];
  if (process.platform === 'win32') {
    const home = os.homedir();
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const shortcutDirs = [
      path.join(home, 'Desktop'),
      path.join(home, 'Ambiente de Trabalho'),
      path.join(home, 'Área de Trabalho'),
      path.join(home, 'OneDrive', 'Desktop'),
      path.join(home, 'OneDrive', 'Ambiente de Trabalho'),
      path.join(home, 'OneDrive', 'Área de Trabalho'),
      'C:\\Users\\Public\\Desktop',
      path.join(appData, 'Microsoft\\Windows\\Start Menu\\Programs'),
      'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs',
    ];

    for (const d of shortcutDirs) {
      walkShortcutsRecursive(d, results, 0);
    }
    scanRealWindowsPrograms(results);
    scanSteamManifests(results);
    scanEpicGamesManifests(results);
    scanUserFolders(results);
  }

  for (const game of KNOWN_GAMES_DB) {
    for (const kw of game.keywords) {
      results.push({
        name: game.name,
        normName: normalizeText(kw),
        category: 'game',
        targetPath: game.targetPath,
        isFallbackOnly: true,
      });
    }
  }

  cachedPcItems = results;
  lastScanTimestamp = Date.now();
  return results;
}

function getScannedPcItems(forceRefresh = false): DiscoveredPcItem[] {
  const now = Date.now();
  if (cachedPcItems.length === 0 || forceRefresh) {
    return buildScannedPcItemsSync();
  }
  // Se o cache já existe mas tem mais de 60s, retorna o cache instantaneamente (0ms)
  // e atualiza em background sem bloquear a resposta de voz!
  if (now - lastScanTimestamp >= 60000 && !isScanInProgress) {
    isScanInProgress = true;
    setImmediate(() => {
      try {
        buildScannedPcItemsSync();
      } finally {
        isScanInProgress = false;
      }
    });
  }
  return cachedPcItems;
}

const NOISY_SYSTEM_SHORTCUT_REGEX =
  /^(?:command\s*prompt|prompt\s*de\s*comando|windows\s*powershell.*|powershell.*|character\s*map|mapa\s*de\s*caracteres|run|executar|task\s*manager|gestor\s*de\s*tarefas|gerenciador\s*de\s*tarefas|control\s*panel|painel\s*de\s*controlo|painel\s*de\s*controle|administrative\s*tools|ferramentas\s*administrativas|windows\s*tools|event\s*viewer|visualizador\s*de\s*eventos|registry\s*editor|editor\s*de\s*registo|system\s*configuration|system\s*information|disk\s*cleanup|limpeza\s*de\s*disco|defragment.*|odbc.*|iscsi.*|recovery\s*drive|resource\s*monitor|performance\s*monitor|computer\s*management|services|servicos|steps\s*recorder|magnifier|lupa|narrator|narrador|on-screen\s*keyboard|teclado\s*no\s*ecra|wordpad|windows\s*fax.*|windows\s*media\s*player\s*legacy|live\s*captions|voice\s*access|git\s*(?:bash|cmd|faqs|gui|release\s*notes)|node\.?js.*|python\s*\d.*|idle\s*\(python.*|manual.*|documentation.*|license.*|about.*|diagnostics.*|repair.*)$/i;

function buildRealUiCatalogItems(forceRefresh = false) {
  const rawItems = getScannedPcItems(forceRefresh).filter(
    (item) => !item.isFallbackOnly
  );

  const uiItems: Array<{
    id: string;
    name: string;
    category: 'game' | 'app' | 'folder';
    targetPath: string;
    platformOrType: string;
    voiceAliases: string[];
    executionCount: number;
  }> = [];

  // 1. JOGOS REAIS INSTALADOS NO PC DO UTILIZADOR (Steam manifests, Epic manifests e atalhos reais de jogos)
  const gameMap = new Map<
    string,
    { name: string; targetPath: string; aliases: Set<string> }
  >();
  for (const item of rawItems) {
    if (item.category !== 'game') continue;
    const key = normalizeText(item.name);
    if (!key) continue;
    const existing = gameMap.get(key);
    if (!existing) {
      gameMap.set(key, {
        name: item.name.trim(),
        targetPath: item.targetPath,
        aliases: new Set([item.normName]),
      });
    } else {
      existing.aliases.add(item.normName);
      // Prefere URI direta steam:// ou epicgames quando disponível
      if (
        (item.targetPath.startsWith('steam://') ||
          item.targetPath.includes('epicgames')) &&
        !existing.targetPath.startsWith('steam://')
      ) {
        existing.targetPath = item.targetPath;
      }
    }
  }
  for (const [key, g] of gameMap.entries()) {
    uiItems.push({
      id: `pc-game-${key.replace(/\s+/g, '-')}`,
      name: g.name,
      category: 'game',
      targetPath: g.targetPath,
      platformOrType: g.targetPath.startsWith('steam://')
        ? 'Steam Instalado'
        : g.targetPath.includes('epicgames')
        ? 'Epic Games'
        : 'Atalho do PC',
      voiceAliases: Array.from(g.aliases),
      executionCount: 1,
    });
  }

  // 2. APLICAÇÕES REAIS DO PC DO UTILIZADOR (Edge + programas instalados + atalhos reais sem utilitários de sistema ruidosos)
  uiItems.push({
    id: 'app-edge-google',
    name: 'Microsoft Edge (Google)',
    category: 'app',
    targetPath: 'microsoft-edge:https://www.google.com',
    platformOrType: 'Protocolo Windows',
    voiceAliases: ['edge no google', 'microsoft edge', 'edge', 'navegador'],
    executionCount: 1,
  });

  const appMap = new Map<
    string,
    { name: string; targetPath: string; aliases: Set<string> }
  >();
  for (const item of rawItems) {
    if (item.category !== 'app') continue;
    const cleanName = item.name.trim();
    if (NOISY_SYSTEM_SHORTCUT_REGEX.test(cleanName)) continue;
    const key = normalizeText(cleanName);
    if (!key || key === 'microsoft edge') continue;
    const existing = appMap.get(key);
    if (!existing) {
      appMap.set(key, {
        name: cleanName,
        targetPath: item.targetPath,
        aliases: new Set([item.normName]),
      });
    } else {
      existing.aliases.add(item.normName);
    }
  }
  for (const [key, a] of Array.from(appMap.entries()).slice(0, 30)) {
    uiItems.push({
      id: `pc-app-${key.replace(/\s+/g, '-')}`,
      name: a.name,
      category: 'app',
      targetPath: a.targetPath,
      platformOrType: a.targetPath.toLowerCase().endsWith('.exe')
        ? 'Executável .exe'
        : 'Atalho Windows',
      voiceAliases: Array.from(a.aliases),
      executionCount: 1,
    });
  }

  // 3. PASTAS REAIS DO UTILIZADOR
  const folderMap = new Map<
    string,
    { name: string; targetPath: string; aliases: Set<string> }
  >();
  for (const item of rawItems) {
    if (item.category !== 'folder' || !item.isPrimaryFolder) continue;
    const key = item.targetPath.toLowerCase();
    const existing = folderMap.get(key);
    if (!existing) {
      folderMap.set(key, {
        name: item.name,
        targetPath: item.targetPath,
        aliases: new Set([item.normName]),
      });
    } else {
      existing.aliases.add(item.normName);
    }
  }
  if (folderMap.size === 0) {
    const defaultFolders = [
      {
        id: 'folder-desktop',
        name: 'Área de Trabalho',
        targetPath: '%USERPROFILE%\\Desktop',
        aliases: ['área de trabalho', 'ambiente de trabalho', 'desktop'],
      },
      {
        id: 'folder-downloads',
        name: 'Pasta Downloads',
        targetPath: '%USERPROFILE%\\Downloads',
        aliases: ['downloads', 'transferências'],
      },
      {
        id: 'folder-documentos',
        name: 'Pasta Documentos',
        targetPath: '%USERPROFILE%\\Documents',
        aliases: ['documentos', 'meus documentos'],
      },
      {
        id: 'folder-videos',
        name: 'Pasta Vídeos',
        targetPath: '%USERPROFILE%\\Videos',
        aliases: ['vídeos', 'gravações'],
      },
    ];
    for (const df of defaultFolders) {
      uiItems.push({
        id: df.id,
        name: df.name,
        category: 'folder',
        targetPath: df.targetPath,
        platformOrType: 'Windows Explorer',
        voiceAliases: df.aliases,
        executionCount: 1,
      });
    }
  } else {
    for (const f of folderMap.values()) {
      const slug = normalizeText(f.name).replace(/\s+/g, '-');
      uiItems.push({
        id: `pc-folder-${slug}`,
        name: f.name,
        category: 'folder',
        targetPath: f.targetPath,
        platformOrType: 'Windows Explorer',
        voiceAliases: Array.from(f.aliases),
        executionCount: 1,
      });
    }
  }

  return uiItems;
}

const PC_QUERY_STOPWORDS = new Set([
  'abrir',
  'abre',
  'abra',
  'abram',
  'iniciar',
  'inicia',
  'inicie',
  'jogar',
  'joga',
  'jogue',
  'executar',
  'executa',
  'execute',
  'rodar',
  'roda',
  'rode',
  'ligar',
  'liga',
  'lancamento',
  'lancar',
  'o',
  'a',
  'os',
  'as',
  'um',
  'uma',
  'do',
  'da',
  'de',
  'no',
  'na',
  'meu',
  'minha',
  'jogo',
  'jogos',
  'game',
  'games',
  'programa',
  'programas',
  'aplicativo',
  'aplicativos',
  'aplicacao',
  'app',
  'apps',
  'atalho',
  'atalhos',
  'icone',
  'pasta',
  'pastas',
  'pc',
  'computador',
  'jarvis',
  'por',
  'favor',
  'chefe',
  'agora',
  'pra',
  'para',
  'mim',
  'ai',
]);

function normalizePhoneticPt(text: string): string {
  return normalizeText(text)
    .replace(
      /\b(roblox|robo\s+run|roubo\s+run|hobby\s+run|robe\s+run|robi\s+run|rob\s+ran|rob\s+ram|rob\s+rum|rob\s+ra|rob\s+rã|robrun)\b/g,
      'rob run'
    )
    .replace(/\b(hobby|robe|robi|robb|roub|roba)\b/g, 'rob')
    .replace(/\b(ran|ram|rum|ra|rã|runn)\b/g, 'run')
    .replace(/ph/g, 'f')
    .replace(/k/g, 'c')
    .replace(/w/g, 'v')
    .replace(/y/g, 'i')
    .replace(/([bcdfghjklmnpqrstvwxz])\1+/g, '$1')
    .replace(/\b([a-z]{3,})e\b/g, '$1')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const matrix: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
}

function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

function cleanPcSearchQuery(rawQuery: string): string {
  const norm = normalizeText(rawQuery);
  if (!norm) return '';
  return norm
    .split(' ')
    .filter((w) => w && !PC_QUERY_STOPWORDS.has(w))
    .join(' ')
    .trim();
}

function findBestPcMatchWithScore(
  rawQuery: string,
  options?: { excludeFolders?: boolean; onlyFolders?: boolean }
): { item: DiscoveredPcItem; score: number } | null {
  const cleanQuery = cleanPcSearchQuery(rawQuery);
  if (!cleanQuery || cleanQuery.length < 2) return null;

  const discovered = getScannedPcItems(false);

  // Se o usuário pediu literalmente "roblox" e existir mesmo o Roblox instalado no PC, prioriza o Roblox real;
  // caso contrário (quando o microfone corrigiu "Rob Run" para "Roblox"), usa a fonética "rob run"!
  const hasRealRobloxInstalled = discovered.some(
    (d) => d.category !== 'folder' && normalizeText(d.name).includes('roblox')
  );
  const phoneticQuery =
    cleanQuery === 'roblox' && hasRealRobloxInstalled
      ? 'roblox'
      : normalizePhoneticPt(cleanQuery);

  const queryWords = cleanQuery.split(' ').filter((w) => w.length >= 2);
  const phoneticQueryWords = phoneticQuery.split(' ').filter((w) => w.length >= 2);

  let bestMatch: DiscoveredPcItem | null = null;
  let bestScore = 0;

  for (const item of discovered) {
    if (options?.excludeFolders && item.category === 'folder') continue;
    if (options?.onlyFolders && item.category !== 'folder') continue;

    const itemNorm = cleanPcSearchQuery(item.normName || item.name);
    if (!itemNorm) continue;

    const itemPhonetic = normalizePhoneticPt(itemNorm);
    const itemWords = itemNorm.split(' ').filter((w) => w.length >= 2);
    const itemPhoneticWords = itemPhonetic.split(' ').filter((w) => w.length >= 2);

    let score = 0;

    // 1. Correspondência exata ou fonética exata ("rob run" === "rob run" ou "roblox"/"hobby run" -> "rob run")
    if (itemNorm === cleanQuery || item.normName === cleanQuery) {
      score = 100;
    } else if (itemPhonetic && itemPhonetic === phoneticQuery) {
      score = 96;
    } else {
      // 2. Similaridade global de caracteres / fonética (ex: "rob ran" vs "rob run")
      const directSim = stringSimilarity(
        cleanQuery.replace(/\s+/g, ''),
        itemNorm.replace(/\s+/g, '')
      );
      const phoneticSim = stringSimilarity(
        phoneticQuery.replace(/\s+/g, ''),
        itemPhonetic.replace(/\s+/g, '')
      );
      const bestCharSim = Math.max(directSim, phoneticSim);

      if (bestCharSim >= 0.82) {
        score = Math.round(bestCharSim * 95);
      }

      // 3. Correspondência palavra por palavra (impede que 1 palavra solta ou sigla curta abra o jogo errado)
      const activeQWords =
        phoneticQueryWords.length >= queryWords.length
          ? phoneticQueryWords
          : queryWords;
      if (activeQWords.length > 0 && itemWords.length > 0) {
        let matchedQueryWords = 0;
        for (let qi = 0; qi < activeQWords.length; qi++) {
          const qw = queryWords[qi] || activeQWords[qi];
          const pqw = phoneticQueryWords[qi] || qw;
          const wordHit = itemWords.some((iw, ii) => {
            const piw = itemPhoneticWords[ii] || iw;
            if (iw === qw || piw === pqw) return true;
            if (qw.length >= 4 && iw.length >= 4) {
              return (
                stringSimilarity(qw, iw) >= 0.78 ||
                stringSimilarity(pqw, piw) >= 0.8
              );
            }
            return false;
          });
          if (wordHit) matchedQueryWords++;
        }

        const queryCoverage = matchedQueryWords / activeQWords.length;
        const itemCoverage = matchedQueryWords / itemWords.length;

        if (matchedQueryWords === activeQWords.length && activeQWords.length >= 2) {
          score = Math.max(score, 88 + Math.round(itemCoverage * 8));
        } else if (
          matchedQueryWords === activeQWords.length &&
          activeQWords.length === 1 &&
          activeQWords[0].length >= 4
        ) {
          score = Math.max(score, 78 + Math.round(itemCoverage * 12));
        } else if (
          activeQWords.length >= 2 &&
          queryCoverage >= 0.66 &&
          bestCharSim >= 0.68
        ) {
          score = Math.max(score, Math.round(bestCharSim * 85));
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = item;
    }
  }

  return bestMatch && bestScore >= 68
    ? { item: bestMatch, score: bestScore }
    : null;
}

function findBestPcMatch(
  rawQuery: string,
  options?: { excludeFolders?: boolean; onlyFolders?: boolean }
): DiscoveredPcItem | null {
  const matched = findBestPcMatchWithScore(rawQuery, options);
  return matched ? matched.item : null;
}

// ============================================================================
// 3. CONTROLE NATIVO DE TECLAS DE HARDWARE (NVIDIA OVERLAY ALT+R / ALT+Z / ETC.)
// Usa SendInput + ScanCodes DirectInput + Foco Automático na Janela do Jogo
// ============================================================================
function buildNvidiaHardwareHotkeyCommand(
  action: 'nvidia_fps' | 'nvidia_overlay' | 'nvidia_record' | 'nvidia_replay' | 'nvidia_screenshot'
): { psCommand: string; description: string } {
  let vkKey = 0x52; // 'R' (Alt + R = Mostrar/Esconder FPS da NVIDIA)
  let scanCode = 0x13;
  let description = 'Overlay de FPS da NVIDIA (Alt + R)';

  if (action === 'nvidia_overlay') {
    vkKey = 0x5a; // 'Z' (Alt + Z = Menu Principal da NVIDIA)
    scanCode = 0x2c;
    description = 'Painel Principal da Overlay NVIDIA (Alt + Z)';
  } else if (action === 'nvidia_record') {
    vkKey = 0x78; // F9 (Alt + F9 = Gravar Vídeo NVIDIA)
    scanCode = 0x43;
    description = 'Gravação de Vídeo da NVIDIA (Alt + F9)';
  } else if (action === 'nvidia_replay') {
    vkKey = 0x79; // F10 (Alt + F10 = Salvar Replay Instantâneo NVIDIA)
    scanCode = 0x44;
    description = 'Replay Instantâneo da NVIDIA (Alt + F10)';
  } else if (action === 'nvidia_screenshot') {
    vkKey = 0x70; // F1 (Alt + F1 = Captura de Tela NVIDIA)
    scanCode = 0x3b;
    description = 'Captura de Tela da NVIDIA (Alt + F1)';
  }

  // Se o Microsoft Edge (HUD do J.A.R.V.I.S.) estiver em primeiro plano, foca rapidamente
  // o jogo aberto (ex: F1 25, ARC Raiders, CS2) antes de enviar o ScanCode DirectInput (Alt+R / Alt+Z)
  const psScript = [
    `$code = 'using System; using System.Runtime.InteropServices; public class JarvisInput { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }';`,
    `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
    `$fg = [JarvisInput]::GetForegroundWindow();`,
    `$edgeProc = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -eq $fg };`,
    `if ($edgeProc) {`,
    `  $gameProc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowHandle -ne $fg -and $_.ProcessName -notmatch '^(msedge|explorer|TextInputHost|ApplicationFrameHost|ShellExperienceHost|SearchHost|cmd|powershell|conhost)$' } | Sort-Object WorkingSet64 -Descending | Select-Object -First 1;`,
    `  if ($gameProc) { [JarvisInput]::SetForegroundWindow($gameProc.MainWindowHandle) | Out-Null; Start-Sleep -Milliseconds 85; }`,
    `}`,
    `[JarvisInput]::keybd_event(0x12, 0x38, 0, [UIntPtr]::Zero);`,
    `[JarvisInput]::keybd_event(0xA4, 0x38, 0, [UIntPtr]::Zero);`,
    `Start-Sleep -Milliseconds 55;`,
    `[JarvisInput]::keybd_event(${vkKey}, ${scanCode}, 0, [UIntPtr]::Zero);`,
    `Start-Sleep -Milliseconds 95;`,
    `[JarvisInput]::keybd_event(${vkKey}, ${scanCode}, 2, [UIntPtr]::Zero);`,
    `Start-Sleep -Milliseconds 55;`,
    `[JarvisInput]::keybd_event(0xA4, 0x38, 2, [UIntPtr]::Zero);`,
    `[JarvisInput]::keybd_event(0x12, 0x38, 2, [UIntPtr]::Zero);`,
  ].join(' ');

  return {
    psCommand: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psScript.replace(/"/g, '\\"')}"`,
    description,
  };
}

function buildWindowsNativeCommand(category: string, targetPath: string): string {
  const expanded = expandWindowsEnvVars(String(targetPath).trim());
  const clean = expanded.replace(/"/g, '');

  if (category === 'folder') {
    return `explorer.exe "${clean}"`;
  }
  if (/^microsoft-edge:/i.test(clean)) {
    const urlPart = clean.replace(/^microsoft-edge:/i, '').trim();
    const finalUrl = urlPart || 'https://www.google.com';
    return `start "" msedge "${finalUrl}"`;
  }
  if (/^https?:\/\//i.test(clean)) {
    return `start "" msedge "${clean}"`;
  }
  if (/^(msedge|chrome|firefox)\s+https?:\/\//i.test(clean)) {
    const parts = clean.split(/\s+/);
    return `start "" ${parts[0]} "${parts.slice(1).join(' ')}"`;
  }
  // Se tiver argumentos (ex: Update.exe --processStart Discord.exe)
  if (expanded.includes('--processStart')) {
    return `start "" ${expanded}`;
  }
  // IMPORTANTE PARA OBS STUDIO E JOGOS: Se for um executável .exe com caminho completo,
  // define obrigatoriamente a pasta de trabalho (/D "pasta_do_exe") para não dar erro de locale/arquivos!
  if (/^[a-zA-Z]:\\/.test(clean) && /\.exe$/i.test(clean)) {
    const exeDir = path.dirname(clean);
    return `start "" /D "${exeDir}" "${clean}"`;
  }
  return `start "" "${clean}"`;
}

// ============================================================================
// 4. DECLARAÇÕES DE FERRAMENTAS GEMINI
// ============================================================================
const executarComandoPCDeclaration: FunctionDeclaration = {
  name: 'executarComandoPC',
  description:
    'Abre qualquer jogo (ARC Raiders, CS2, Cyberpunk, etc.), aplicativo, página web no Microsoft Edge ou pasta do Windows Explorer.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description: 'Ação: "abrir", "iniciar" ou "explorar".',
      },
      alvo: {
        type: Type.STRING,
        description: 'Nome do jogo, programa, site ou pasta.',
      },
      tipo: {
        type: Type.STRING,
        description: 'Categoria: "game", "app" ou "folder".',
      },
      caminho: {
        type: Type.STRING,
        description:
          'Caminho executável, URL web, protocolo steam://rungameid/... ou nome do recurso.',
      },
    },
    required: ['acao', 'alvo', 'tipo', 'caminho'],
  },
};

const executarRotinaPCDeclaration: FunctionDeclaration = {
  name: 'executarRotinaPC',
  description:
    'Dispara uma rotina composta abrindo múltiplos programas, jogos e pastas simultaneamente.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      nomeRotina: {
        type: Type.STRING,
        description: 'Nome da rotina acionada.',
      },
    },
    required: ['nomeRotina'],
  },
};

const controlarSistemaWindowsDeclaration: FunctionDeclaration = {
  name: 'controlarSistemaWindows',
  description:
    'Executa controles avançados, produtividade e energia no Windows: suspender/dormir o PC, reiniciar, desligar, cancelar desligamento, bloquear tela (Win+L), minimizar tudo, alternar janela (Alt+Tab), maximizar janela, dividir tela à esquerda/direita, ativar FPS/painel NVIDIA, controlar volume ou definir % exata, gerar relatório do sistema, fechar programas, criar arquivos na Área de Trabalho, digitar/colar texto automaticamente na janela ativa onde está o cursor (WhatsApp, Discord, Notas, Navegador), abrir o último arquivo baixado na pasta Downloads, organizar a pasta Downloads em subpastas ou ativar o Engenheiro de Corrida F1 (avisos de posição).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operacao: {
        type: Type.STRING,
        description:
          'Operação: "suspender_pc", "hibernar_pc", "reiniciar_pc", "desligar_pc", "cancelar_desligamento", "bloquear_pc", "minimizar_tudo", "alternar_janela", "maximizar_janela", "dividir_tela_esquerda", "dividir_tela_direita", "nvidia_fps", "nvidia_overlay", "nvidia_record", "nvidia_replay", "aumentar_volume", "diminuir_volume", "ajustar_volume_nivel", "mutar_volume", "relatorio_sistema", "fechar_programa", "criar_arquivo_desktop", "digitar_texto_janela_ativa", "abrir_ultimo_download", "organizar_downloads" ou "f1_engenheiro_pista".',
      },
      parametro: {
        type: Type.STRING,
        description:
          'Parâmetro: texto a digitar (ou "enter" se quiser enviar após colar), porcentagem de volume, tempo em segundos, nome do processo a fechar, nome do arquivo a criar, ou "ativar"/"desativar" para f1_engenheiro_pista.',
      },
      conteudoArquivo: {
        type: Type.STRING,
        description:
          'Conteúdo completo do arquivo (se criar_arquivo_desktop) ou o texto completo a ser digitado/colado na janela ativa (se digitar_texto_janela_ativa).',
      },
    },
    required: ['operacao', 'parametro'],
  },
};

const processarAreaDeTransferenciaDeclaration: FunctionDeclaration = {
  name: 'processarAreaDeTransferencia',
  description:
    'Lê automaticamente o texto que está copiado na Área de Transferência do Windows (Ctrl+C / Clipboard), processa com IA (traduz, resume, corrige gramática/código, cria uma resposta, explica ou transforma conforme pedido) e já copia o resultado pronto de volta para o Clipboard (Ctrl+V) além de mostrar no Painel Holográfico.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description:
          'Ação a realizar sobre o texto copiado: "traduzir", "resumir", "corrigir", "responder", "explicar" ou "transformar".',
      },
      instrucao: {
        type: Type.STRING,
        description:
          'Instrução detalhada do que o usuário pediu para fazer com o texto copiado (ex: "traduzir para português", "responder de forma profissional confirmando a reunião", "explicar este erro").',
      },
    },
    required: ['acao', 'instrucao'],
  },
};

const controlarMidiaPCDeclaration: FunctionDeclaration = {
  name: 'controlarMidiaPC',
  description:
    'Controla a reprodução de vídeo ou música que JÁ ESTÁ A DAR no computador (ex: pausar o vídeo que o usuário está a assistir no YouTube, retomar/continuar o vídeo, passar para o próximo, voltar ao anterior, aumentar volume, diminuir volume ou silenciar/mudo). NUNCA abre outra aba nem outro vídeo.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description:
          'Ação multimídia obrigatória: "play_pause" (para pausar ou continuar/retomar o vídeo/música atual), "proximo", "anterior", "aumentar_volume", "diminuir_volume" ou "mudo".',
      },
    },
    required: ['acao'],
  },
};

const buscarOuAbrirYouTubeDeclaration: FunctionDeclaration = {
  name: 'buscarOuAbrirYouTube',
  description:
    'Procura ou abre um vídeo/música NOVO no YouTube, ou clica num vídeo visível na tela. Só deve ser acionada quando a intenção do usuário for claramente procurar, escolher ou abrir um vídeo/música NOVO (NUNCA use para pausar/continuar um vídeo que já está a dar).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      termo: {
        type: Type.STRING,
        description:
          'Nome do vídeo, música, canal ou tema que o usuário quer assistir ou pesquisar no YouTube (ou "primeiro vídeo", "segundo vídeo", etc. se for clicar na tela).',
      },
      acao: {
        type: Type.STRING,
        description:
          '"reproduzir" (abre o vídeo diretamente a tocar no YouTube), "pesquisar" (abre apenas a lista de resultados de pesquisa no YouTube) ou "clicar_na_tela" (olha para a tela atual e clica com o rato na miniatura do vídeo pedido).',
      },
    },
    required: ['termo', 'acao'],
  },
};

const desfazerOuFecharUltimaAcaoDeclaration: FunctionDeclaration = {
  name: 'desfazerOuFecharUltimaAcao',
  description:
    'Acionada quando o usuário diz "estás enganado", "não era isso", "abriste a coisa errada", "fecha o que abriste" ou corrige um erro cometido na ação anterior. Permite fechar imediatamente a janela/aba/programa aberto por engano.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      alvo: {
        type: Type.STRING,
        description:
          'Nome da janela, site ou programa aberto por engano que deve ser fechado (ex: "youtube", "navegador", "programa") ou "nenhum" se não for preciso fechar nada.',
      },
    },
    required: ['alvo'],
  },
};

const analisarTelaWindowsDeclaration: FunctionDeclaration = {
  name: 'analisarTelaWindows',
  description:
    'Tira uma captura silenciosa em tempo real do monitor do Windows do usuário e analisa visualmente o que está na tela (jogos, YouTube, programas, erros, textos). Use sempre que o usuário pedir para analisar a tela, olhar para o ecrã ou perguntar o que está a aparecer no monitor.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      pergunta: {
        type: Type.STRING,
        description:
          'O que o usuário perguntou ou quer saber sobre a tela atual.',
      },
    },
    required: ['pergunta'],
  },
};

const abrirPainelHolograficoDeclaration: FunctionDeclaration = {
  name: 'abrirPainelHolografico',
  description:
    'Projeta na tela um painel holográfico flutuante com textos gerados, roteiros de vídeo, códigos, cálculos, traduções, pesquisas ou notas formatadas prontas para copiar.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      modulo: {
        type: Type.STRING,
        description:
          'Tipo: "roteiro", "codigo", "calculo", "traducao", "pesquisa" ou "nota".',
      },
      titulo: {
        type: Type.STRING,
        description: 'Título curto do painel holográfico.',
      },
      conteudo: {
        type: Type.STRING,
        description: 'Conteúdo completo e formatado em Markdown ou código.',
      },
      linguagem: {
        type: Type.STRING,
        description: 'Linguagem opcional (ex: "markdown", "python", "typescript").',
      },
    },
    required: ['modulo', 'titulo', 'conteudo'],
  },
};

const gerenciarTarefasETimersDeclaration: FunctionDeclaration = {
  name: 'gerenciarTarefasETimers',
  description:
    'Agenda avisos/despertadores por voz para um horário exato do relógio (ex: "me avisa quando for 17 horas", "às 18:30"), cria cronômetros regressivos com aviso de voz, adiciona tarefas do dia ou conclui uma tarefa existente.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description:
          '"agendar_horario" (quando o usuário pede para avisar numa hora específica do relógio, ex: 17h), "criar_timer" (contagem regressiva em minutos/segundos), "adicionar_tarefa" ou "concluir_tarefa".',
      },
      descricao: {
        type: Type.STRING,
        description:
          'Motivo do aviso, título do alarme/timer ou descrição da tarefa (ex: "Aviso das 17 horas", "Reunião", "Olhar o forno").',
      },
      tempoSegundos: {
        type: Type.NUMBER,
        description:
          'Duração em segundos quando for contagem regressiva (acao="criar_timer").',
      },
      horarioAlvo: {
        type: Type.STRING,
        description:
          'Horário exato no formato 24h "HH:MM" quando o usuário pedir para ser avisado numa hora específica (ex: "17:00", "18:30", "09:00").',
      },
    },
    required: ['acao', 'descricao'],
  },
};

const salvarMemoriaEvolutivaDeclaration: FunctionDeclaration = {
  name: 'salvarMemoriaEvolutiva',
  description:
    'Salva fatos, gostos, horários, apelidos de programas ou regras ensinadas pelo usuário na Memória Evolutiva Permanente do J.A.R.V.I.S.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      categoria: {
        type: Type.STRING,
        description:
          'Categoria da memória: "preferencia", "regra_sistema", "perfil_usuario" ou "habito".',
      },
      fatoOuRegra: {
        type: Type.STRING,
        description:
          'Descrição clara do fato, preferência ou regra aprendida.',
      },
    },
    required: ['categoria', 'fatoOuRegra'],
  },
};

const controlarInterfaceHUDDeclaration: FunctionDeclaration = {
  name: 'controlarInterfaceHUD',
  description:
    'Controla a visibilidade do HUD Holográfico: alterna entre o Modo Furtivo e o Modo Tático, ou abre/fecha um painel específico.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description:
          '"mostrar_hud", "ocultar_hud", "abrir_painel_rotinas", "abrir_painel_resultado" ou "fechar_painel".',
      },
    },
    required: ['acao'],
  },
};

function formatHumanPortugueseTimeServer(date = new Date()): string {
  const h = date.getHours();
  const m = date.getMinutes();

  let periodo = 'da manhã';
  if (h >= 0 && h < 6) periodo = 'da madrugada';
  else if (h >= 12 && h < 19) periodo = 'da tarde';
  else if (h >= 19) periodo = 'da noite';

  const hora12 = h % 12 === 0 ? 12 : h % 12;
  const nomesHora: Record<number, string> = {
    1: 'uma',
    2: 'duas',
    3: 'três',
    4: 'quatro',
    5: 'cinco',
    6: 'seis',
    7: 'sete',
    8: 'oito',
    9: 'nove',
    10: 'dez',
    11: 'onze',
    12: 'doze',
  };

  if (h === 0 && m === 0) return 'É meia-noite em ponto';
  if (h === 12 && m === 0) return 'É meio-dia em ponto';

  const verbo = hora12 === 1 || h === 0 || h === 12 ? 'É' : 'São';
  const nomeH =
    h === 0
      ? 'meia-noite'
      : h === 12
      ? 'meio-dia'
      : m === 0
      ? `${nomesHora[hora12]} ${hora12 === 1 ? 'hora' : 'horas'}`
      : nomesHora[hora12];

  const minTexto =
    m === 0
      ? ''
      : m === 30
      ? ' e meia'
      : m === 15
      ? ' e quinze'
      : ` e ${m}`;

  if (h === 0 || h === 12) {
    return `${verbo} ${nomeH}${minTexto}`;
  }
  return `${verbo} ${nomeH}${minTexto} ${periodo}`;
}

function formatGeminiErrorDiagnostic(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string' && err.trim()
      ? err.trim()
      : 'Oscilação temporária no servidor de IA';
  if (/API_KEY_INVALID|invalid api key|401|403|ausente/i.test(raw)) {
    return 'API Key inválida ou ausente (401/403). Verifique a chave nas configurações';
  }
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'Limite de quota da API atingido (Erro 429)';
  }
  if (/503|UNAVAILABLE|high demand|overloaded/i.test(raw)) {
    return 'Servidores da IA com alta demanda momentânea (503)';
  }
  if (/GEMINI_TIMEOUT|timeout|timed out/i.test(raw)) {
    return 'Tempo limite excedido nos servidores da IA';
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(raw)) {
    return 'Sem ligação à internet para contactar o servidor de IA';
  }
  return raw.slice(0, 110);
}

// ============================================================================
// CADEIA OFICIAL DE MODELOS GEMINI 3 (@google/genai) COM CACHE DE MODELO ATIVO
// E THINKING LEVEL LOW PARA RESPOSTA DE VOZ INSTANTÂNEA (~400ms) — ZERO GEMINI 2.5
// ============================================================================
const OFFICIAL_GEMINI_MODEL_CHAIN = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-pro-preview',
] as const;

let stickyWorkingModel: string | null = null;
let stickyFreeModel: string | null = null;
const modelCooldownUntil = new Map<string, number>();

function buildOrderedModelList(forceAtLeastOne = false): string[] {
  const nowMs = Date.now();
  const available = OFFICIAL_GEMINI_MODEL_CHAIN.filter(
    (m) => (modelCooldownUntil.get(m) || 0) <= nowMs
  );
  if (available.length === 0) {
    if (forceAtLeastOne) {
      let soonestModel: string = OFFICIAL_GEMINI_MODEL_CHAIN[0];
      let soonestTime = Infinity;
      for (const m of OFFICIAL_GEMINI_MODEL_CHAIN) {
        const exp = modelCooldownUntil.get(m) || 0;
        if (exp < soonestTime) {
          soonestTime = exp;
          soonestModel = m;
        }
      }
      return [soonestModel];
    }
    return [];
  }
  if (stickyWorkingModel && available.includes(stickyWorkingModel as never)) {
    return [
      stickyWorkingModel,
      ...available.filter((m) => m !== stickyWorkingModel),
    ];
  }
  return [...available];
}

function supportsThinkingConfig(modelName: string): boolean {
  return modelName.startsWith('gemini-3');
}

function hasInlineImageContent(contents: unknown): boolean {
  try {
    return JSON.stringify(contents).includes('"inlineData"');
  } catch {
    return false;
  }
}

function callGeminiModelWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  modelName: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`GEMINI_TIMEOUT_${modelName}_${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

const MULTI_AI_JSON_TOOLS_GUIDE = `
CAPACIDADE DE CONTROLE FÍSICO DO WINDOWS E HUD (FUNCTION CALLING JSON):
Você tem permissão total para acionar ferramentas do PC. Responda SEMPRE com um objeto JSON válido (sem blocos markdown \`\`\`json) no formato exato:
{"reply": "Sua resposta falada curta e natural em português (1 a 2 frases)", "functionCalls": [{"name": "nomeDaFuncao", "args": {"param1": "valor1"}}]}
Se nenhuma ferramenta do PC for necessária (apenas conversa ou pergunta), retorne "functionCalls": [].

FERRAMENTAS DISPONÍVEIS PARA "functionCalls":
1. "executarComandoPC": {"acao": "abrir", "alvo": "nome do jogo/app/pasta", "tipo": "game" | "app" | "folder", "caminho": "caminho ou nome"}
2. "controlarSistemaWindows": {"operacao": "fechar_programa" | "alternar_janela" | "maximizar_janela" | "minimizar_tudo" | "dividir_tela_esquerda" | "dividir_tela_direita" | "aumentar_volume" | "diminuir_volume" | "ajustar_volume_nivel" | "mutar_volume" | "suspender_pc" | "hibernar_pc" | "reiniciar_pc" | "desligar_pc" | "cancelar_desligamento" | "bloquear_pc" | "relatorio_sistema" | "criar_arquivo_desktop" | "digitar_texto_janela_ativa" | "abrir_ultimo_download" | "organizar_downloads" | "f1_engenheiro_pista" | "nvidia_fps" | "nvidia_overlay", "parametro": "valor", "conteudoArquivo": "opcional"}
3. "controlarMidiaPC": {"acao": "play_pause" | "proximo" | "anterior" | "aumentar_volume" | "diminuir_volume" | "mudo"}
4. "buscarOuAbrirYouTube": {"termo": "nome do vídeo/música", "acao": "reproduzir" | "pesquisar" | "clicar_na_tela"}
5. "desfazerOuFecharUltimaAcao": {"alvo": "youtube" | "navegador" | "programa"}
6. "analisarTelaWindows": {"pergunta": "o que olhar na tela"}
7. "processarAreaDeTransferencia": {"acao": "traduzir" | "resumir" | "corrigir" | "responder" | "explicar" | "transformar", "instrucao": "detalhe"}
8. "controlarInterfaceHUD": {"acao": "mostrar_hud" | "ocultar_hud" | "abrir_painel_rotinas" | "abrir_painel_resultado" | "fechar_painel"}
9. "gerenciarTarefasETimers": {"acao": "agendar_horario" | "criar_timer" | "adicionar_tarefa" | "concluir_tarefa", "descricao": "motivo", "horarioAlvo": "HH:MM", "tempoSegundos": 60}
10. "salvarMemoriaEvolutiva": {"categoria": "preferencia" | "regra_sistema" | "perfil_usuario" | "habito", "fatoOuRegra": "regra ensinada pelo usuário"}
11. "abrirPainelHolografico": {"modulo": "roteiro" | "codigo" | "nota" | "pesquisa", "titulo": "Título", "conteudo": "Markdown"}
12. "executarRotinaPC": {"nomeRotina": "nome da rotina"}`;

function normalizeGeminiContents(rawContents: unknown): unknown {
  if (typeof rawContents === 'string') {
    return [{ role: 'user', parts: [{ text: rawContents }] }];
  }
  if (Array.isArray(rawContents)) {
    return rawContents.map((item) => {
      if (item && typeof item === 'object' && !('role' in item)) {
        return { role: 'user', ...(item as Record<string, unknown>) };
      }
      return item;
    });
  }
  if (rawContents && typeof rawContents === 'object') {
    const obj = rawContents as { role?: string; parts?: unknown[] };
    if (Array.isArray(obj.parts)) {
      return [{ role: obj.role || 'user', parts: obj.parts }];
    }
  }
  return rawContents;
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    tools?: Array<Record<string, unknown>>;
  }
) {
  let lastErr: unknown = new Error(
    'Servidores Gemini temporariamente em Smart Cooldown (503/Timeout)'
  );
  let primaryGeminiErr: unknown = null;
  const normalizedContents = normalizeGeminiContents(params.contents);
  const isVisionRequest = hasInlineImageContent(normalizedContents);
  const modelsToTry = buildOrderedModelList(isVisionRequest);
  const perModelTimeoutMs = isVisionRequest ? 12000 : 7500;

  // 1ª Camada: Modelos Oficiais Gemini (SDK @google/genai + suporte nativo a chaves AQ. e AIza)
  for (const modelName of modelsToTry) {
    try {
      const result = await callGeminiModelWithTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: normalizedContents as never,
          config: {
            systemInstruction: params.systemInstruction,
            ...(supportsThinkingConfig(modelName)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            ...(params.tools && params.tools.length > 0
              ? { tools: params.tools as never }
              : {}),
          },
        }),
        perModelTimeoutMs,
        modelName
      );
      stickyWorkingModel = modelName;
      modelCooldownUntil.delete(modelName);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      primaryGeminiErr = err;
      // Se a chave começar com "AQ." (formato Google Cloud / Vertex Express) e o endpoint padrão reclamar de autenticação/permissão,
      // ativa automaticamente o cliente Vertex Express para esta chave AQ. e tenta imediatamente!
      if (
        cachedApiKey?.startsWith('AQ.') &&
        !preferVertexForAqKey &&
        /API_KEY_INVALID|invalid api key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
          msg
        )
      ) {
        preferVertexForAqKey = true;
        try {
          const vertexAiClient = getGenClient(cachedApiKey, true);
          const vertexResult = await callGeminiModelWithTimeout(
            vertexAiClient.models.generateContent({
              model: modelName,
              contents: normalizedContents as never,
              config: {
                systemInstruction: params.systemInstruction,
                ...(supportsThinkingConfig(modelName)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                ...(params.tools && params.tools.length > 0
                  ? { tools: params.tools as never }
                  : {}),
              },
            }),
            perModelTimeoutMs,
            modelName
          );
          stickyWorkingModel = modelName;
          modelCooldownUntil.delete(modelName);
          return vertexResult;
        } catch (vertexErr) {
          primaryGeminiErr = vertexErr;
          lastErr = vertexErr;
        }
      }
      if (/404|NOT_FOUND|no longer available/i.test(msg)) {
        // 30 minutos de cooldown para modelos 404/indisponíveis
        modelCooldownUntil.set(modelName, Date.now() + 1800000);
        if (stickyWorkingModel === modelName) stickyWorkingModel = null;
      } else if (
        /429|RESOURCE_EXHAUSTED|quota|rate limit|503|UNAVAILABLE|GEMINI_TIMEOUT/i.test(
          msg
        )
      ) {
        // 1 minuto de Smart Cooldown para cota excedida (429), 503 ou timeout
        modelCooldownUntil.set(modelName, Date.now() + 60000);
        if (stickyWorkingModel === modelName) stickyWorkingModel = null;
      }
      // Só tenta sem thinkingConfig se o erro for especificamente de parâmetro inválido de thinking
      if (/thinking|InvalidArgument/i.test(msg) && !/valid role/i.test(msg)) {
        try {
          const activeClient =
            cachedApiKey?.startsWith('AQ.') && preferVertexForAqKey
              ? getGenClient(cachedApiKey, true)
              : ai;
          const retryNoThinking = await callGeminiModelWithTimeout(
            activeClient.models.generateContent({
              model: modelName,
              contents: normalizedContents as never,
              config: {
                systemInstruction: params.systemInstruction,
                ...(params.tools && params.tools.length > 0
                  ? { tools: params.tools as never }
                  : {}),
              },
            }),
            perModelTimeoutMs,
            modelName
          );
          stickyWorkingModel = modelName;
          modelCooldownUntil.delete(modelName);
          return retryNoThinking;
        } catch (retryErr) {
          primaryGeminiErr = retryErr;
          lastErr = retryErr;
          continue;
        }
      }
      console.warn(
        `[STARK OS] Modelo ${modelName} indisponível nesta chamada, avançando imediatamente:`,
        msg
      );
      lastErr = err;
    }
  }

  // 1.5ª Camada: Fallback REST Direto para Chaves AQ. (Vertex AI Express) e AIza (Generative Language REST)
  // Caso o SDK @google/genai falhe em headers/transporte para chaves AQ., chama diretamente via HTTPS REST!
  const activeRestKey = resolveActiveGeminiApiKey();
  if (activeRestKey && !isVisionRequest) {
    const restEndpoints = activeRestKey.startsWith('AQ.')
      ? [
          `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3-flash-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3.1-flash-lite-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
        ]
      : [
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
        ];

    for (const epUrl of restEndpoints) {
      try {
        const restCtrl = new AbortController();
        const restTimer = setTimeout(() => restCtrl.abort(), 6500);
        const restBody: Record<string, unknown> = {
          contents: normalizedContents,
          systemInstruction: {
            parts: [{ text: params.systemInstruction }],
          },
        };
        if (params.tools && params.tools.length > 0) {
          restBody.tools = params.tools;
        }
        const restRes = await fetch(epUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: restCtrl.signal,
          body: JSON.stringify(restBody),
        });
        clearTimeout(restTimer);
        if (restRes.ok) {
          const restJson = await restRes.json();
          const candidateParts =
            restJson?.candidates?.[0]?.content?.parts || [];
          const textParts: string[] = [];
          const fnCalls: Array<{
            id: string;
            name: string;
            args: Record<string, unknown>;
          }> = [];
          for (const p of candidateParts) {
            if (typeof p?.text === 'string') {
              textParts.push(p.text);
            }
            if (p?.functionCall?.name) {
              fnCalls.push({
                id: `fc-rest-${Date.now()}-${fnCalls.length}`,
                name: String(p.functionCall.name),
                args:
                  p.functionCall.args &&
                  typeof p.functionCall.args === 'object'
                    ? p.functionCall.args
                    : {},
              });
            }
          }
          if (textParts.length > 0 || fnCalls.length > 0) {
            return {
              text: textParts.join('\n').trim(),
              functionCalls: fnCalls,
              candidates: restJson.candidates || [],
            } as never;
          }
        }
      } catch {
        // avança para o próximo endpoint ou Multi-IA gratuito
      }
    }
  }

  // 2ª Camada: Multi-Cérebro Gratuito Sem Chave (Anti-402 Blindado: GPT-4o-mini -> OpenAI-Fast -> Mistral -> DeepSeek -> Qwen)
  const baseFreeModels = isVisionRequest
    ? ['openai']
    : ['openai', 'openai-fast', 'mistral', 'deepseek', 'qwen-coder'];
  const freeModels =
    !isVisionRequest && stickyFreeModel
      ? [stickyFreeModel, ...baseFreeModels.filter((m) => m !== stickyFreeModel)]
      : baseFreeModels;
  const hasFunctionDeclarations = Boolean(
    params.tools?.some(
      (t) =>
        Array.isArray(t.functionDeclarations) &&
        t.functionDeclarations.length > 0
    )
  );
  // Mantém o prompt de sistema enxuto no fallback gratuito para NUNCA disparar erro HTTP 402 por excesso de tokens!
  const fullSysText = String(
    params.systemInstruction ||
      'Você é o J.A.R.V.I.S., assistente inteligente e engenheiro de pista em português.'
  ).slice(0, isVisionRequest ? 1200 : hasFunctionDeclarations ? 3200 : 1400);

  let userPromptText = '';
  let inlineImageDataUrl = '';
  if (typeof params.contents === 'string') {
    userPromptText = params.contents;
  } else if (Array.isArray(normalizedContents)) {
    for (const c of normalizedContents as Array<{
      role?: string;
      parts?: Array<{
        text?: string;
        inlineData?: { mimeType?: string; data?: string };
      }>;
    }>) {
      if (Array.isArray(c?.parts)) {
        const txt = c.parts
          .map((p) => p?.text || '')
          .filter(Boolean)
          .join('\n');
        if (txt) {
          userPromptText += `${userPromptText ? '\n' : ''}${
            c.role === 'model' ? 'J.A.R.V.I.S.' : 'Usuário'
          }: ${txt}`;
        }
        const imgPart = c.parts.find((p) => p?.inlineData?.data);
        if (imgPart?.inlineData?.data) {
          const mime = imgPart.inlineData.mimeType || 'image/jpeg';
          inlineImageDataUrl = `data:${mime};base64,${imgPart.inlineData.data}`;
        }
      }
    }
  }
  const fullUserConversation = (userPromptText || 'Olá Jarvis').slice(-1800);

  const systemContentForFreeAi = hasFunctionDeclarations
    ? `${fullSysText}\n${MULTI_AI_JSON_TOOLS_GUIDE}`
    : `${fullSysText}\nIMPORTANTE: Responda em português de forma natural, útil e direta (2 a 3 frases claras).`;

  const parseMultiAiReply = (rawReplyText: string, modelLabel: string) => {
    let parsedReply = rawReplyText.trim();
    let parsedFunctionCalls: Array<{
      id: string;
      name: string;
      args: Record<string, unknown>;
    }> = [];

    const cleanedJsonCandidate = parsedReply
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const jsonMatch = cleanedJsonCandidate.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsedObj = JSON.parse(jsonMatch[0]);
        if (typeof parsedObj.reply === 'string' && parsedObj.reply.trim()) {
          parsedReply = parsedObj.reply.trim();
        }
        if (hasFunctionDeclarations && Array.isArray(parsedObj.functionCalls)) {
          parsedFunctionCalls = parsedObj.functionCalls
            .filter(
              (fc: { name?: unknown }) =>
                typeof fc?.name === 'string' && fc.name.trim().length > 0
            )
            .map(
              (
                fc: { name: string; args?: Record<string, unknown> },
                idx: number
              ) => ({
                id: `fc-multi-${Date.now()}-${idx}`,
                name: fc.name.trim(),
                args: fc.args && typeof fc.args === 'object' ? fc.args : {},
              })
            );
        }
      } catch {
        // Mantém texto puro
      }
    }

    console.log(
      `[STARK MULTI-IA] Resposta gerada pelo cérebro gratuito (${modelLabel}) com ${parsedFunctionCalls.length} tool(s)!`
    );
    return {
      text: parsedReply,
      functionCalls: parsedFunctionCalls,
      candidates: [],
    } as never;
  };

  for (let i = 0; i < freeModels.length; i++) {
    const freeModel = freeModels[i];
    // Alterna entre o endpoint /openai e a raiz / caso o primeiro retorne 402/429
    const targetUrl =
      i % 2 === 0
        ? 'https://text.pollinations.ai/openai'
        : 'https://text.pollinations.ai/';
    try {
      const controller = new AbortController();
      const tId = setTimeout(() => controller.abort(), 8500);
      const userMessageContent =
        inlineImageDataUrl && freeModel === 'openai'
          ? [
              { type: 'text', text: fullUserConversation },
              {
                type: 'image_url',
                image_url: { url: inlineImageDataUrl },
              },
            ]
          : fullUserConversation;

      const freeRes = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: freeModel,
          seed: Math.floor(Math.random() * 100000),
          messages: [
            {
              role: 'system',
              content: systemContentForFreeAi,
            },
            { role: 'user', content: userMessageContent },
          ],
        }),
      });
      clearTimeout(tId);
      if (freeRes.ok) {
        const rawBody = await freeRes.text();
        let rawReplyText = rawBody.trim();
        try {
          const freeData = JSON.parse(rawBody);
          if (freeData?.choices?.[0]?.message?.content) {
            rawReplyText = String(freeData.choices[0].message.content).trim();
          }
        } catch {
          // Resposta já veio em texto direto do endpoint raiz
        }
        if (rawReplyText) {
          stickyFreeModel = freeModel;
          return parseMultiAiReply(rawReplyText, freeModel);
        }
      } else {
        if (freeRes.status === 402 || freeRes.status === 429) {
          // Aguarda 350ms antes de tentar o próximo endpoint/modelo para evitar rate-limit por rajada de IP (HTTP 402)
          await new Promise((r) => setTimeout(r, 350));
        }
        lastErr =
          primaryGeminiErr || new Error(`Multi-IA HTTP ${freeRes.status}`);
      }
    } catch (freeErr) {
      lastErr = primaryGeminiErr || freeErr;
    }
  }

  // 3ª Camada de Segurança (Fallback GET leve sem bloqueio 402 para perguntas de texto):
  if (!isVisionRequest) {
    try {
      const compactPrompt = `Você é o J.A.R.V.I.S. Responda em português de forma curta, direta e útil (2 a 3 frases) ao pedido do usuário: ${fullUserConversation.slice(-450)}`;
      const getCtrl = new AbortController();
      const getTimer = setTimeout(() => getCtrl.abort(), 7500);
      const getUrl = `https://text.pollinations.ai/${encodeURIComponent(compactPrompt)}?model=openai&seed=${Date.now() % 10000}`;
      const getRes = await fetch(getUrl, { signal: getCtrl.signal });
      clearTimeout(getTimer);
      if (getRes.ok) {
        const getTxt = (await getRes.text()).trim();
        if (getTxt && !getTxt.startsWith('<!DOCTYPE')) {
          return parseMultiAiReply(getTxt, 'openai-get-fallback');
        }
      }
    } catch {
      // ignore
    }
  }

  throw (
    primaryGeminiErr ||
    lastErr ||
    new Error('Servidores de IA temporariamente indisponíveis (503/Timeout)')
  );
}

// ============================================================================
// CLIMA E TEMPERATURA LOCAL EM TEMPO REAL (OPEN-METEO — 100% GRATUITO E SEM CHAVE)
// ============================================================================
let cachedWeatherText = 'Clima local ainda sendo sincronizado';
let cachedWeatherShort = '';
let lastWeatherFetchMs = 0;

function decodeWmoWeatherCode(code: number): string {
  if (code === 0) return 'céu limpo';
  if (code === 1 || code === 2) return 'parcialmente nublado';
  if (code === 3) return 'céu nublado';
  if (code === 45 || code === 48) return 'nevoeiro';
  if (code >= 51 && code <= 57) return 'garoa leve';
  if (code >= 61 && code <= 67) return 'chuva';
  if (code >= 71 && code <= 77) return 'neve';
  if (code >= 80 && code <= 82) return 'pancadas de chuva';
  if (code >= 95) return 'trovoadas';
  return 'tempo estável';
}

async function fetchLocalWeatherSummary(): Promise<{
  fullText: string;
  spokenPart: string;
}> {
  if (cachedWeatherShort && Date.now() - lastWeatherFetchMs < 20 * 60 * 1000) {
    return { fullText: cachedWeatherText, spokenPart: cachedWeatherShort };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    let city = '';
    let lat = 0;
    let lon = 0;

    try {
      const geoRes = await fetch('https://ipwho.is/', {
        signal: controller.signal,
      });
      if (geoRes.ok) {
        const geo = await geoRes.json();
        if (geo && geo.latitude && geo.longitude) {
          city = String(geo.city || '');
          lat = Number(geo.latitude);
          lon = Number(geo.longitude);
        }
      }
    } catch {
      // fallback geo
    }

    if (!lat && !lon) {
      const geoRes2 = await fetch(
        'http://ip-api.com/json/?fields=status,city,lat,lon',
        { signal: controller.signal }
      );
      if (geoRes2.ok) {
        const geo2 = await geoRes2.json();
        if (geo2 && geo2.lat && geo2.lon) {
          city = String(geo2.city || '');
          lat = Number(geo2.lat);
          lon = Number(geo2.lon);
        }
      }
    }

    if (lat || lon) {
      const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&timezone=auto`;
      const wRes = await fetch(wUrl, { signal: controller.signal });
      clearTimeout(timer);
      if (wRes.ok) {
        const wData = await wRes.json();
        const temp = Math.round(Number(wData?.current?.temperature_2m ?? 20));
        const desc = decodeWmoWeatherCode(
          Number(wData?.current?.weather_code ?? 0)
        );
        const cityPart = city ? ` em ${city}` : ' na sua região';
        cachedWeatherShort = `estão ${temp} graus com ${desc}${cityPart}`;
        cachedWeatherText = `Localização: ${city || 'Local'} | Temperatura Atual: ${temp}°C | Condição: ${desc}`;
        lastWeatherFetchMs = Date.now();
        return { fullText: cachedWeatherText, spokenPart: cachedWeatherShort };
      }
    }
    clearTimeout(timer);
  } catch {
    // ignore
  }
  return { fullText: cachedWeatherText, spokenPart: cachedWeatherShort };
}

let cachedOpenWindowsText = '(Sem janelas secundárias detetadas)';
let lastOpenWindowsRefreshMs = 0;
let isRefreshingOpenWindows = false;

function refreshOpenWindowsInBackground(force = false): void {
  if (os.platform() !== 'win32' || isRefreshingOpenWindows) return;
  // Se o F1 25 estiver enviando telemetria UDP ao vivo, só roda PowerShell se forçado por comando de janela
  const isF1Live = Date.now() - f1TelemetryState.lastPacketAtMs < 15000;
  const minCooldownMs = isF1Live && !force ? 60000 : 8000;
  if (!force && Date.now() - lastOpenWindowsRefreshMs < minCooldownMs) return;
  isRefreshingOpenWindows = true;
  lastOpenWindowsRefreshMs = Date.now();
  const psCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 8 ProcessName, MainWindowTitle | ForEach-Object { '- [' + $_.ProcessName + '] ' + $_.MainWindowTitle }"`;
  exec(psCmd, { windowsHide: true }, (_err, stdout) => {
    isRefreshingOpenWindows = false;
    const out = (stdout || '').trim();
    if (out) {
      cachedOpenWindowsText = out;
    }
  });
}

// ============================================================================
// CACHE EM RAM PARA O ESTADO E MEMÓRIA EVOLUTIVA (ZERO LEITURAS DE DISCO EM PISTA!)
// ============================================================================
interface PersistedDiskState {
  updatedAt?: string;
  memories?: Array<{ id?: string; categoria?: string; fatoOuRegra?: string; learnedAt?: string }>;
  tasks?: unknown[];
  items?: unknown[];
  timers?: unknown[];
}

let ramDiskStateCache: PersistedDiskState | null = null;

function isLegacyFactoryChefeRule(ruleText: string): boolean {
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

function getRamDiskState(): PersistedDiskState {
  if (ramDiskStateCache !== null) {
    return ramDiskStateCache;
  }
  try {
    if (fs.existsSync(MEMORY_FILE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(MEMORY_FILE_PATH, 'utf-8'));
      const stateObj: PersistedDiskState =
        parsed && typeof parsed === 'object' ? parsed : {};
      if (Array.isArray(stateObj.memories)) {
        stateObj.memories = stateObj.memories.filter(
          (m) => !isLegacyFactoryChefeRule(m?.fatoOuRegra || '')
        );
      }
      if (Array.isArray(stateObj.tasks)) {
        stateObj.tasks = stateObj.tasks.filter((t) => !isLegacyFactoryTask(t));
      }
      if (Array.isArray(stateObj.items)) {
        stateObj.items = stateObj.items.filter(
          (i) => !isLegacyFactoryCatalogItem(i)
        );
      }
      ramDiskStateCache = stateObj;
      return ramDiskStateCache;
    }
  } catch {
    // ignore
  }
  ramDiskStateCache = {};
  return ramDiskStateCache;
}

function updateRamAndSaveDiskState(nextState: PersistedDiskState): void {
  if (Array.isArray(nextState.memories)) {
    nextState.memories = nextState.memories.filter(
      (m) => !isLegacyFactoryChefeRule(m?.fatoOuRegra || '')
    );
  }
  if (Array.isArray(nextState.tasks)) {
    nextState.tasks = nextState.tasks.filter((t) => !isLegacyFactoryTask(t));
  }
  if (Array.isArray(nextState.items)) {
    nextState.items = nextState.items.filter(
      (i) => !isLegacyFactoryCatalogItem(i)
    );
  }
  ramDiskStateCache = nextState;
  try {
    fs.writeFileSync(
      MEMORY_FILE_PATH,
      JSON.stringify(nextState, null, 2),
      'utf-8'
    );
  } catch {
    // ignore
  }
}

function persistNewMemoryRuleOnServer(
  categoria: string,
  fatoOuRegra: string
): { id: string; categoria: string; fatoOuRegra: string; learnedAt: string } {
  const cleanRule = fatoOuRegra.trim();
  const cleanCat = (categoria || 'perfil_usuario').trim();
  const existing = getRamDiskState();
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

  updateRamAndSaveDiskState({
    ...existing,
    updatedAt: new Date().toISOString(),
    memories: [newMem, ...filteredPrev],
  });

  return newMem;
}

// ============================================================================
// TELEMETRIA UDP NATIVA EA SPORTS F1 (F1 23 / F1 24 / F1 25 — PORTA 20777)
// Monitora posição na corrida, volta atual e Safety Car com 0ms de latência!
// ============================================================================
export type F1AlertPriority = 1 | 2 | 3; // 3 = CRÍTICA (SC, VSC, Punição, Box), 2 = ALTA (Ultrapassagem/Perda), 1 = NORMAL (Volta/DRS)

interface F1VoiceAlertItem {
  text: string;
  priority: F1AlertPriority;
  createdAtMs: number;
}

interface F1TyresFour {
  rl: number;
  rr: number;
  fl: number;
  fr: number;
}

interface F1LiveTelemetryState {
  lastPacketAtMs: number;
  packetFormat: number;
  gameYear: number;
  position: number;
  candidatePosition: number;
  candidatePositionSinceMs: number;
  currentLap: number;
  pitStatus: number;
  speedKmh: number;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  gapToCarAheadSec: number;
  penaltiesSec: number;
  cornerWarnings: number;
  safetyCarStatus: number;
  // Packet 7 (Car Status)
  fuelInTankKg: number;
  fuelRemainingLaps: number;
  fuelMix: number; // 0=Lean, 1=Standard, 2=Rich, 3=Max
  ersBatteryPct: number; // 0..100
  ersDeployMode: number; // 0=None, 1=Medium, 2=Hotlap, 3=Overtake
  visualTyreCompound: string; // 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET'
  visualTyreLabelPt: string; // 'Macio' | 'Médio' | 'Duro' | 'Intermediário' | 'Chuva'
  tyresAgeLaps: number;
  // Packet 10 (Car Damage)
  tyresWear: F1TyresFour; // RL, RR, FL, FR (%)
  maxTyreWear: number;
  mostWornTyreLabelPt: string;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  // Packet 6 (Car Telemetry Temperatures)
  tyresSurfaceTempC: F1TyresFour;
  tyresInnerTempC: F1TyresFour;
  engineTempC: number;
  // Controle de Alertas e Cooldown Anti-Spam
  alertsEnabled: boolean;
  raceEngineerMode: boolean;
  lastAlertAtMs: number;
  lastDrsAlertAtMs: number;
  lastErsAlertAtMs: number;
  warnedTyreWear50: boolean;
  warnedTyreWear70: boolean;
  warnedLowFuel: boolean;
  warnedLowErs: boolean;
  warnedFullErs: boolean;
  lastWarnedFrontWingDamage: number;
  lastWarnedRearWingDamage: number;
  lastOvertakeVariant: number;
  lastLossVariant: number;
  hasLoggedConnection: boolean;
  hasLoggedLapPacket: boolean;
  lockedHeaderSize: number;
  lockedCarStride: number;
  lockedPosOffset: number;
  pendingVoiceAlerts: F1VoiceAlertItem[];
  lastEnqueuedAlertText: string;
  lastEnqueuedAlertAtMs: number;
}

const f1TelemetryState: F1LiveTelemetryState = {
  lastPacketAtMs: 0,
  packetFormat: 2026,
  gameYear: 25,
  position: 0,
  candidatePosition: 0,
  candidatePositionSinceMs: 0,
  currentLap: 0,
  pitStatus: 0,
  speedKmh: 0,
  gear: 0,
  engineRpm: 0,
  drsActive: false,
  drsAllowed: false,
  gapToCarAheadSec: 0,
  penaltiesSec: 0,
  cornerWarnings: 0,
  safetyCarStatus: 0,
  fuelInTankKg: 0,
  fuelRemainingLaps: 1.5,
  fuelMix: 1,
  ersBatteryPct: 100,
  ersDeployMode: 1,
  visualTyreCompound: 'SOFT',
  visualTyreLabelPt: 'Macio',
  tyresAgeLaps: 0,
  tyresWear: { rl: 0, rr: 0, fl: 0, fr: 0 },
  maxTyreWear: 0,
  mostWornTyreLabelPt: 'dianteiro esquerdo',
  frontLeftWingDamage: 0,
  frontRightWingDamage: 0,
  rearWingDamage: 0,
  floorDamage: 0,
  tyresSurfaceTempC: { rl: 85, rr: 85, fl: 88, fr: 88 },
  tyresInnerTempC: { rl: 92, rr: 92, fl: 95, fr: 95 },
  engineTempC: 105,
  alertsEnabled: true,
  raceEngineerMode: true,
  lastAlertAtMs: 0,
  lastDrsAlertAtMs: 0,
  lastErsAlertAtMs: 0,
  warnedTyreWear50: false,
  warnedTyreWear70: false,
  warnedLowFuel: false,
  warnedLowErs: false,
  warnedFullErs: false,
  lastWarnedFrontWingDamage: 0,
  lastWarnedRearWingDamage: 0,
  lastOvertakeVariant: -1,
  lastLossVariant: -1,
  hasLoggedConnection: false,
  hasLoggedLapPacket: false,
  lockedHeaderSize: -1,
  lockedCarStride: -1,
  lockedPosOffset: -1,
  pendingVoiceAlerts: [],
  lastEnqueuedAlertText: '',
  lastEnqueuedAlertAtMs: 0,
};

function collectAllMemoryRulesText(
  extraMemories?: Array<{ fatoOuRegra?: string }>
): string[] {
  const rules: string[] = [];
  if (Array.isArray(extraMemories)) {
    for (const m of extraMemories) {
      if (m?.fatoOuRegra && !isLegacyFactoryChefeRule(m.fatoOuRegra)) {
        rules.push(String(m.fatoOuRegra));
      }
    }
  }
  const diskCached = getRamDiskState();
  if (Array.isArray(diskCached?.memories)) {
    for (const m of diskCached.memories) {
      if (m?.fatoOuRegra && !isLegacyFactoryChefeRule(m.fatoOuRegra)) {
        rules.push(String(m.fatoOuRegra));
      }
    }
  }
  return rules;
}

function extractPreferredUserName(
  extraMemories?: Array<{ fatoOuRegra?: string }>
): string {
  try {
    const rules = collectAllMemoryRulesText(extraMemories);
    for (const rawRule of rules) {
      const m = rawRule.match(
        /(?:cham(?:a-me|e-me|ar-me|ar|e|a)\s+(?:apenas\s+)?(?:de\s+|por\s+)?|tratar\s+(?:o\s+(?:utilizador|usu[aá]rio|operador)\s+)?(?:apenas\s+)?(?:como|por)\s+|meu\s+nome\s+[eé]\s+|prefere\s+ser\s+chamado\s+de\s+)["']?([A-Za-zÀ-ÿ]{2,20})["']?/i
      );
      if (m && m[1]) {
        const candidate = m[1].trim();
        const normCand = candidate
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (
          ![
            'chefe',
            'mim',
            'assim',
            'isso',
            'mais',
            'nunca',
            'sempre',
            'pelo',
            'pela',
            'meu',
            'nome',
            'utilizador',
            'usuario',
            'operador',
          ].includes(normCand)
        ) {
          return candidate.charAt(0).toUpperCase() + candidate.slice(1);
        }
      }
    }
  } catch {
    // ignore
  }
  return '';
}

// Lê as memórias diretamente da RAM (0ms, zero I/O de disco durante a corrida!)
function shouldAvoidCallingChefe(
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

function sanitizeChefeByMemory(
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

// Fila Inteligente de Prioridade de Rádio F1 25:
// 3 = CRÍTICA (Safety Car, VSC, Punição, Box), 2 = ALTA (Ultrapassagem, Perda de Posição), 1 = NORMAL (Volta, DRS)
// Nunca permite que um alerta NORMAL apague um alerta ALTA ou CRÍTICA, e evita duplicatas seguidas!
function enqueueF1VoiceAlert(
  rawText: string,
  priority: F1AlertPriority
): void {
  const cleanText = sanitizeChefeByMemory(rawText.trim());
  if (!cleanText) return;
  const nowMs = Date.now();

  // Evita enfileirar o mesmo alerta repetido em menos de 6 segundos
  if (
    f1TelemetryState.lastEnqueuedAlertText === cleanText &&
    nowMs - f1TelemetryState.lastEnqueuedAlertAtMs < 6000
  ) {
    return;
  }
  if (f1TelemetryState.pendingVoiceAlerts.some((a) => a.text === cleanText)) {
    return;
  }

  f1TelemetryState.lastEnqueuedAlertText = cleanText;
  f1TelemetryState.lastEnqueuedAlertAtMs = nowMs;

  // Se chegar um alerta CRÍTICO (3) ou ALTA (2), descarta avisos NORMAIS (1) antigos que ainda não foram falados
  // para que uma ultrapassagem ou Safety Car seja falado imediatamente sem atraso!
  if (priority >= 2) {
    f1TelemetryState.pendingVoiceAlerts =
      f1TelemetryState.pendingVoiceAlerts.filter((a) => a.priority >= 2);
  } else {
    // Se chegar um alerta NORMAL (1) mas já houver um alerta CRÍTICO (3) ou ALTA (2) esperando na fila,
    // ignora o aviso menor para não congestionar o rádio!
    const hasHighPriorityPending = f1TelemetryState.pendingVoiceAlerts.some(
      (a) => a.priority >= 2
    );
    if (hasHighPriorityPending) {
      return;
    }
  }

  f1TelemetryState.pendingVoiceAlerts.push({
    text: cleanText,
    priority,
    createdAtMs: nowMs,
  });

  // Ordena por maior prioridade primeiro e mais antigo dentro da mesma prioridade, mantendo no máximo 3 alertas
  f1TelemetryState.pendingVoiceAlerts.sort((a, b) =>
    b.priority !== a.priority
      ? b.priority - a.priority
      : a.createdAtMs - b.createdAtMs
  );
  if (f1TelemetryState.pendingVoiceAlerts.length > 3) {
    f1TelemetryState.pendingVoiceAlerts.length = 3;
  }
}

function pickF1OvertakeCallout(
  prevPos: number,
  newPos: number,
  lapNum: number,
  gapAheadSec = 0
): string {
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const gapHint =
    newPos > 1 && gapAheadSec > 0.1 && gapAheadSec < 15
      ? ` O P${newPos - 1} está a ${gapAheadSec.toFixed(1).replace('.', ',')} segundos à frente!`
      : '';
  if (newPos === 1) {
    const p1Lines = [
      `Liderança da corrida, P1! Bela manobra${lapSuffix}, agora abre vantagem e controla o ritmo!`,
      `Assumimos o P1${lapSuffix}! Ultrapassagem perfeita, pista limpa pela frente!`,
      `P1 é nosso${lapSuffix}! Excelente execução na freada, agora gerencia os pneus e a bateria!`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % p1Lines.length;
    return sanitizeChefeByMemory(p1Lines[f1TelemetryState.lastOvertakeVariant]);
  }

  if (newPos <= 3 && prevPos > 3) {
    const podiumLines = [
      `Entramos na zona de pódio! Subimos de P${prevPos} para P${newPos}${lapSuffix}, bela manobra!${gapHint}`,
      `P${newPos} garantido${lapSuffix}! Estamos no pódio, mantém esse ritmo forte!${gapHint}`,
    ];
    f1TelemetryState.lastOvertakeVariant =
      (f1TelemetryState.lastOvertakeVariant + 1) % podiumLines.length;
    return sanitizeChefeByMemory(
      podiumLines[f1TelemetryState.lastOvertakeVariant]
    );
  }

  const lines = [
    `Boa manobra na freada! Subimos de P${prevPos} para P${newPos}${lapSuffix}!${gapHint}`,
    `Bela ultrapassagem por dentro! P${newPos} é nosso${lapSuffix}!${gapHint || ' Já foca no próximo carro à frente!'}`,
    `Posição ganha! Deixamos o P${prevPos} para trás, estamos em P${newPos}${lapSuffix}.${gapHint || ' Ritmo excelente!'}`,
    `Ultrapassagem limpa! Subimos para P${newPos}${lapSuffix}, cuida da tração na saída de curva!${gapHint}`,
    `Isso aí, bela execução! Ganhamos o P${newPos}${lapSuffix}, mantém o pé embaixo!${gapHint}`,
    `Passamos! P${newPos} confirmado${lapSuffix}, usa o DRS para descolar do carro de trás!`,
  ];
  f1TelemetryState.lastOvertakeVariant =
    (f1TelemetryState.lastOvertakeVariant + 1) % lines.length;
  return sanitizeChefeByMemory(lines[f1TelemetryState.lastOvertakeVariant]);
}

function pickF1PositionLossCallout(
  prevPos: number,
  newPos: number,
  lapNum: number
): string {
  const lapSuffix = lapNum >= 1 ? ` na volta ${lapNum}` : '';
  const lines = [
    `Perdemos posição, caímos de P${prevPos} para P${newPos}${lapSuffix}. Cola no vácuo para dar o troco no DRS!`,
    `Caímos para P${newPos}${lapSuffix}. Cabeça fria, prepara a saída de curva e busca de volta na reta!`,
    `Posição perdida, estamos em P${newPos}${lapSuffix}. Economiza bateria agora para contra-atacar na zona de DRS!`,
    `Fomos ultrapassados, P${newPos} agora${lapSuffix}. Mantém a pressão no espelho dele que ele vai errar!`,
    `Descemos de P${prevPos} para P${newPos}${lapSuffix}. Sem pânico, mantém o ritmo constante que a janela vai abrir!`,
  ];
  f1TelemetryState.lastLossVariant =
    (f1TelemetryState.lastLossVariant + 1) % lines.length;
  return sanitizeChefeByMemory(lines[f1TelemetryState.lastLossVariant]);
}

function detectLapDataLayout(
  msg: Buffer,
  packetFormat = 2026
): {
  headerSize: number;
  carStride: number;
  posOffset: number;
  playerCarIdx: number;
  numCars: number;
} | null {
  // No Formato UDP 2026 (F1 25 Expansão 2026 com 11 equipes), m_lapData tem 24 carros (m_lapData[24]).
  // Nos Formatos 2023/2024/2025, m_lapData tem 22 carros (m_lapData[22]).
  const candidateCarCounts =
    packetFormat >= 2026 ? [24, 22, 20] : [22, 24, 20];
  const candidateHeaders = [29, 28, 30, 24, 31, 32];
  const candidateTrails = [2, 0, 1, 3, 4, 6, 8];
  const priorityOffsets = [32, 33, 34, 30, 31, 35, 36, 37, 38];

  let bestMatch: {
    headerSize: number;
    carStride: number;
    posOffset: number;
    playerCarIdx: number;
    numCars: number;
    score: number;
  } | null = null;

  for (const numCars of candidateCarCounts) {
    for (const h of candidateHeaders) {
      for (const trail of candidateTrails) {
        const rem = msg.length - h - trail;
        if (rem < numCars * 40 || rem > numCars * 72 || rem % numCars !== 0) {
          continue;
        }
        const stride = rem / numCars;

        let pIdx = 0;
        if (h >= 2 && msg.readUInt8(h - 2) < numCars) {
          pIdx = msg.readUInt8(h - 2);
        } else if (msg.length > 27 && msg.readUInt8(27) < numCars) {
          pIdx = msg.readUInt8(27);
        }

        const offsetsToTest: number[] = [...priorityOffsets];
        for (let off = 24; off <= stride - 6; off++) {
          if (!offsetsToTest.includes(off)) offsetsToTest.push(off);
        }

        for (const off of offsetsToTest) {
          if (off < 0 || off + 5 >= stride) continue;
          const playerBase = h + pIdx * stride;
          if (playerBase + off + 5 >= msg.length) continue;

          const playerPos = msg.readUInt8(playerBase + off);
          const playerLap = msg.readUInt8(playerBase + off + 1);
          const playerPit = msg.readUInt8(playerBase + off + 2);
          const playerStops = msg.readUInt8(playerBase + off + 3);
          const playerSector = msg.readUInt8(playerBase + off + 4);
          const playerInvalid = msg.readUInt8(playerBase + off + 5);

          // Valida os 6 bytes consecutivos reais da estrutura LapData da EA Sports:
          // [0]=carPosition(1..24), [1]=currentLapNum(0..200), [2]=pitStatus(0..2),
          // [3]=numPitStops(0..25), [4]=sector(0..2), [5]=currentLapInvalid(0..1)
          if (
            playerPos < 1 ||
            playerPos > numCars ||
            playerLap > 200 ||
            playerPit > 2 ||
            playerStops > 25 ||
            playerSector > 2 ||
            playerInvalid > 1
          ) {
            continue;
          }

          const seenPositions = new Set<number>();
          const laps: number[] = [];
          let validGrid = true;
          let activeCars = 0;
          let maxPosSeen = 0;

          for (let c = 0; c < numCars; c++) {
            const base = h + c * stride;
            if (base + off + 5 >= msg.length) break;
            const p = msg.readUInt8(base + off);
            const l = msg.readUInt8(base + off + 1);
            const pit = msg.readUInt8(base + off + 2);
            const sec = msg.readUInt8(base + off + 4);
            const inv = msg.readUInt8(base + off + 5);

            if (p === 0) continue;
            if (
              p > numCars ||
              pit > 3 ||
              sec > 3 ||
              inv > 1 ||
              seenPositions.has(p)
            ) {
              validGrid = false;
              break;
            }
            seenPositions.add(p);
            if (p > maxPosSeen) maxPosSeen = p;
            if (l <= 200) laps.push(l);
            activeCars++;
          }

          if (!validGrid || activeCars < 1) continue;

          let score = activeCars * 15;
          if (seenPositions.has(1)) score += 25;
          if (activeCars >= 10 && maxPosSeen === activeCars) score += 30;
          if (h === 29) score += 25;
          if (trail === 2) score += 25;
          if (off === 32 || off === 33 || off === 30) score += 35;
          else if (off >= 30 && off <= 35) score += 20;
          if (packetFormat >= 2026 && numCars === 24) score += 30;
          if (packetFormat < 2026 && numCars === 22) score += 30;

          if (laps.length >= 2) {
            const minLap = Math.min(...laps);
            const maxLap = Math.max(...laps);
            if (maxLap - minLap <= 2) score += 30;
          }

          if (!bestMatch || score > bestMatch.score) {
            bestMatch = {
              headerSize: h,
              carStride: stride,
              posOffset: off,
              playerCarIdx: pIdx,
              numCars,
              score,
            };
          }
        }
      }
    }
  }

  // Fallback direto para a geometria oficial do PacketLapData (ID=2) caso o jogador esteja em Time Trial ou volta única
  if (!bestMatch && msg.length >= 900) {
    const h = 29;
    const numCars =
      (msg.length - h - 2) % 24 === 0
        ? 24
        : (msg.length - h - 2) % 22 === 0
        ? 22
        : packetFormat >= 2026
        ? 24
        : 22;
    const stride = Math.floor((msg.length - h) / numCars);
    const pIdx = msg.readUInt8(27) < numCars ? msg.readUInt8(27) : 0;
    const playerBase = h + pIdx * stride;

    for (const off of [32, 33, 30, 34, 31, 35]) {
      if (playerBase + off + 5 < msg.length) {
        const pos = msg.readUInt8(playerBase + off);
        const pit = msg.readUInt8(playerBase + off + 2);
        const sec = msg.readUInt8(playerBase + off + 4);
        const inv = msg.readUInt8(playerBase + off + 5);
        if (pos >= 1 && pos <= numCars && pit <= 2 && sec <= 2 && inv <= 1) {
          return {
            headerSize: h,
            carStride: stride,
            posOffset: off,
            playerCarIdx: pIdx,
            numCars,
          };
        }
      }
    }
  }

  return bestMatch;
}

function resetF1SessionTelemetryState(): void {
  f1TelemetryState.position = 0;
  f1TelemetryState.candidatePosition = 0;
  f1TelemetryState.candidatePositionSinceMs = 0;
  f1TelemetryState.currentLap = 0;
  f1TelemetryState.pitStatus = 0;
  f1TelemetryState.penaltiesSec = 0;
  f1TelemetryState.cornerWarnings = 0;
  f1TelemetryState.safetyCarStatus = 0;
  f1TelemetryState.warnedTyreWear50 = false;
  f1TelemetryState.warnedTyreWear70 = false;
  f1TelemetryState.warnedLowFuel = false;
  f1TelemetryState.warnedLowErs = false;
  f1TelemetryState.warnedFullErs = false;
  f1TelemetryState.lastWarnedFrontWingDamage = 0;
  f1TelemetryState.lastWarnedRearWingDamage = 0;
  f1TelemetryState.lockedHeaderSize = -1;
  f1TelemetryState.lockedCarStride = -1;
  f1TelemetryState.lockedPosOffset = -1;
}

function startF1UdpTelemetryListener(): void {
  try {
    const udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    udpSocket.on('message', (msg: Buffer) => {
      if (msg.length < 29) return;
      const packetFormat = msg.readUInt16LE(0);
      if (packetFormat < 2020 || packetFormat > 2035) return;

      const gameYear = msg.readUInt8(2);
      const packetId = msg.readUInt8(6);

      const nowPacketMs = Date.now();
      // Se ficou mais de 20 segundos sem pacotes (saiu para o menu/lobby), reseta o estado de sessão para a próxima corrida!
      if (
        f1TelemetryState.lastPacketAtMs > 0 &&
        nowPacketMs - f1TelemetryState.lastPacketAtMs > 20000
      ) {
        resetF1SessionTelemetryState();
      }
      f1TelemetryState.lastPacketAtMs = nowPacketMs;
      f1TelemetryState.packetFormat = packetFormat;
      f1TelemetryState.gameYear = gameYear || 25;

      if (!f1TelemetryState.hasLoggedConnection) {
        f1TelemetryState.hasLoggedConnection = true;
        console.log(
          `[STARK F1 UDP] Conectado! Recebendo pacotes do F1 na porta 20777 (Formato UDP: ${packetFormat})`
        );
      }

      // Packet ID 1 = Session Packet (Safety Car status)
      if (packetId === 1 && msg.length >= 49) {
        const scStatus = msg.readUInt8(48);
        if (
          scStatus !== f1TelemetryState.safetyCarStatus &&
          f1TelemetryState.safetyCarStatus !== 0 &&
          f1TelemetryState.alertsEnabled
        ) {
          if (scStatus === 1) {
            enqueueF1VoiceAlert(
              'Chefe, atenção! Safety Car na pista! Reduza o ritmo e avalie janela de box.',
              3
            );
          } else if (scStatus === 2) {
            enqueueF1VoiceAlert(
              'Chefe, Safety Car Virtual ativado! Mantenha o delta positivo.',
              3
            );
          } else if (scStatus === 3) {
            enqueueF1VoiceAlert(
              'Bandeira vermelha! Sessão interrompida, recolha o carro para o pit lane com cuidado.',
              3
            );
          }
        }
        f1TelemetryState.safetyCarStatus = scStatus;
        return;
      }

      // Helper seguro de resolução de Stride para pacotes por carro (22 carros F1 23-25 ou 24 carros Expansão 2026)
      const resolveCarPacketBase = (
        trailCandidates: number[],
        minStride: number,
        maxStride: number
      ): { base: number; stride: number; numCars: number } | null => {
        const headerLen =
          f1TelemetryState.lockedHeaderSize >= 24 &&
          f1TelemetryState.lockedHeaderSize <= 32
            ? f1TelemetryState.lockedHeaderSize
            : 29;
        if (msg.length <= headerLen + 20 * minStride) return null;
        const carCounts = packetFormat >= 2026 ? [24, 22] : [22, 24];
        for (const nCars of carCounts) {
          for (const trail of trailCandidates) {
            const rem = msg.length - headerLen - trail;
            if (rem > 0 && rem % nCars === 0) {
              const s = rem / nCars;
              if (s >= minStride && s <= maxStride) {
                const rawIdx =
                  headerLen >= 2 && msg.readUInt8(headerLen - 2) < nCars
                    ? msg.readUInt8(headerLen - 2)
                    : msg.length > 27 && msg.readUInt8(27) < nCars
                    ? msg.readUInt8(27)
                    : 0;
                const base = headerLen + rawIdx * s;
                if (base + s <= msg.length) {
                  return { base, stride: s, numCars: nCars };
                }
              }
            }
          }
        }
        const fallbackCars = packetFormat >= 2026 ? 24 : 22;
        const fallbackStride = Math.floor(
          (msg.length - headerLen) / fallbackCars
        );
        if (fallbackStride >= minStride && fallbackStride <= maxStride) {
          const pIdx =
            msg.length > 27 && msg.readUInt8(27) < fallbackCars
              ? msg.readUInt8(27)
              : 0;
          const base = headerLen + pIdx * fallbackStride;
          if (base + fallbackStride <= msg.length) {
            return { base, stride: fallbackStride, numCars: fallbackCars };
          }
        }
        return null;
      };

      // Packet ID 6 = Car Telemetry Packet (Velocidade, Marcha, RPM, DRS Ativo, Temperaturas de Pneus e Motor)
      if (packetId === 6 && msg.length >= 29 + 20 * 50) {
        const layout6 = resolveCarPacketBase([3, 0, 1, 2, 4], 52, 72);
        if (!layout6) return;
        const { base } = layout6;

        // Offset 0: m_speed (uint16)
        if (base + 2 <= msg.length) {
          const spd = msg.readUInt16LE(base);
          if (spd >= 0 && spd <= 420) {
            f1TelemetryState.speedKmh = spd;
          }
        }
        // Offset 15: m_gear (int8), Offset 16: m_engineRPM (uint16), Offset 18: m_drs (uint8)
        if (base + 19 <= msg.length) {
          const gear = msg.readInt8(base + 15);
          const rpm = msg.readUInt16LE(base + 16);
          const drs = msg.readUInt8(base + 18);
          if (gear >= -1 && gear <= 8) f1TelemetryState.gear = gear;
          if (rpm >= 0 && rpm <= 18000) f1TelemetryState.engineRpm = rpm;
          if (drs === 0 || drs === 1) f1TelemetryState.drsActive = drs === 1;
        }
        // Offset 30..33: m_tyresSurfaceTemperature[4] (uint8[4]: RL, RR, FL, FR)
        // Offset 34..37: m_tyresInnerTemperature[4] (uint8[4]: RL, RR, FL, FR)
        // Offset 38..39: m_engineTemperature (uint16)
        if (base + 40 <= msg.length) {
          const sRL = msg.readUInt8(base + 30);
          const sRR = msg.readUInt8(base + 31);
          const sFL = msg.readUInt8(base + 32);
          const sFR = msg.readUInt8(base + 33);
          if (sRL >= 15 && sRL <= 220 && sFL >= 15 && sFL <= 220) {
            f1TelemetryState.tyresSurfaceTempC = {
              rl: sRL,
              rr: sRR,
              fl: sFL,
              fr: sFR,
            };
          }
          const iRL = msg.readUInt8(base + 34);
          const iRR = msg.readUInt8(base + 35);
          const iFL = msg.readUInt8(base + 36);
          const iFR = msg.readUInt8(base + 37);
          if (iRL >= 15 && iRL <= 230 && iFL >= 15 && iFL <= 230) {
            f1TelemetryState.tyresInnerTempC = {
              rl: iRL,
              rr: iRR,
              fl: iFL,
              fr: iFR,
            };
          }
          const engTemp = msg.readUInt16LE(base + 38);
          if (engTemp >= 30 && engTemp <= 190) {
            f1TelemetryState.engineTempC = engTemp;
          }
        }
        return;
      }

      // Packet ID 7 = Car Status Packet (Combustível em Voltas, Bateria ERS %, Modo ERS, Composto de Pneu, Idade, DRS Permitido)
      if (packetId === 7 && msg.length >= 29 + 20 * 45) {
        const layout7 = resolveCarPacketBase([0, 1, 2, 3, 4], 45, 68);
        if (!layout7) return;
        const { base, stride } = layout7;
        const nowMs = Date.now();

        // Offset 2: m_fuelMix (uint8), Offset 5: m_fuelInTank (float), Offset 13: m_fuelRemainingLaps (float)
        if (base + 17 <= msg.length) {
          const mix = msg.readUInt8(base + 2);
          const fuelKg = msg.readFloatLE(base + 5);
          const fuelLaps = msg.readFloatLE(base + 13);
          if (mix <= 3) f1TelemetryState.fuelMix = mix;
          if (Number.isFinite(fuelKg) && fuelKg >= 0 && fuelKg <= 160) {
            f1TelemetryState.fuelInTankKg = Number(fuelKg.toFixed(1));
          }
          if (Number.isFinite(fuelLaps) && fuelLaps >= -30 && fuelLaps <= 150) {
            f1TelemetryState.fuelRemainingLaps = Number(fuelLaps.toFixed(2));

            // Alerta CRÍTICO (3): Combustível abaixo de 0.4 voltas (com trava anti-spam)
            if (fuelLaps > 0.85) {
              f1TelemetryState.warnedLowFuel = false;
            } else if (
              fuelLaps < 0.4 &&
              fuelLaps > -10 &&
              !f1TelemetryState.warnedLowFuel &&
              f1TelemetryState.currentLap >= 1 &&
              f1TelemetryState.pitStatus === 0 &&
              f1TelemetryState.alertsEnabled
            ) {
              f1TelemetryState.warnedLowFuel = true;
              f1TelemetryState.lastAlertAtMs = nowMs;
              const fuelStr = fuelLaps.toFixed(1).replace('.', ',');
              enqueueF1VoiceAlert(
                `Margem de combustível crítica, ${fuelStr} voltas! Economize ou faça Lift and Coast nas freadas.`,
                3
              );
            }
          }
        }

        // Offset 22: m_drsAllowed (uint8), Offset 26: m_visualTyreCompound (uint8), Offset 27: m_tyresAgeLaps (uint8)
        if (base + 28 <= msg.length) {
          const drsAll = msg.readUInt8(base + 22);
          const visComp = msg.readUInt8(base + 26);
          const ageLaps = msg.readUInt8(base + 27);
          if (drsAll === 0 || drsAll === 1) {
            f1TelemetryState.drsAllowed = drsAll === 1;
          }
          if (ageLaps <= 200) {
            f1TelemetryState.tyresAgeLaps = ageLaps;
          }
          if (visComp === 16 || visComp === 19 || visComp === 20) {
            f1TelemetryState.visualTyreCompound = 'SOFT';
            f1TelemetryState.visualTyreLabelPt = 'Macio';
          } else if (visComp === 17 || visComp === 21) {
            f1TelemetryState.visualTyreCompound = 'MEDIUM';
            f1TelemetryState.visualTyreLabelPt = 'Médio';
          } else if (visComp === 18 || visComp === 22) {
            f1TelemetryState.visualTyreCompound = 'HARD';
            f1TelemetryState.visualTyreLabelPt = 'Duro';
          } else if (visComp === 7) {
            f1TelemetryState.visualTyreCompound = 'INTER';
            f1TelemetryState.visualTyreLabelPt = 'Intermediário';
          } else if (visComp === 8 || visComp === 15) {
            f1TelemetryState.visualTyreCompound = 'WET';
            f1TelemetryState.visualTyreLabelPt = 'Chuva';
          }
        }

        // Offset ERS: 37 nos pacotes F1 23/24/25 (stride >= 55) ou 29 no F1 22 (stride < 55)
        const ersOffset = stride >= 55 ? 37 : 29;
        if (base + ersOffset + 5 <= msg.length) {
          const ersJoules = msg.readFloatLE(base + ersOffset);
          const deployMode = msg.readUInt8(base + ersOffset + 4);
          if (deployMode <= 3) {
            f1TelemetryState.ersDeployMode = deployMode;
          }
          if (
            Number.isFinite(ersJoules) &&
            ersJoules >= 0 &&
            ersJoules <= 4500000
          ) {
            const pct = Math.round(
              Math.max(0, Math.min(100, (ersJoules / 4000000.0) * 100))
            );
            f1TelemetryState.ersBatteryPct = pct;

            // Reset de travas ERS quando a bateria normaliza
            if (pct >= 35) f1TelemetryState.warnedLowErs = false;
            if (pct <= 82) f1TelemetryState.warnedFullErs = false;

            if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.currentLap >= 1 &&
              f1TelemetryState.pitStatus === 0 &&
              nowMs - f1TelemetryState.lastErsAlertAtMs > 45000 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 6000
            ) {
              if (pct > 0 && pct <= 14 && !f1TelemetryState.warnedLowErs) {
                f1TelemetryState.warnedLowErs = true;
                f1TelemetryState.lastErsAlertAtMs = nowMs;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Bateria ERS baixa, em ${pct}%. Desative o modo Ultrapassagem para recuperar carga nas freadas.`,
                  1
                );
              } else if (
                pct >= 98 &&
                deployMode <= 1 &&
                f1TelemetryState.speedKmh > 170 &&
                !f1TelemetryState.warnedFullErs
              ) {
                f1TelemetryState.warnedFullErs = true;
                f1TelemetryState.lastErsAlertAtMs = nowMs;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Bateria ERS cheia em ${pct}%! Pode usar o botão de Ultrapassagem nas retas para ganhar tempo de volta.`,
                  1
                );
              }
            }
          }
        }
        return;
      }

      // Packet ID 10 = Car Damage Packet (Desgaste % dos 4 Pneus RL, RR, FL, FR e Danos nas Asas e Assoalho)
      if (packetId === 10 && msg.length >= 29 + 20 * 38) {
        const layout10 = resolveCarPacketBase([0, 1, 2, 3, 4], 38, 60);
        if (!layout10) return;
        const { base, stride } = layout10;
        const nowMs = Date.now();

        // Offset 0..15: m_tyresWear[4] (float[4]: RL=0, RR=4, FL=8, FR=12)
        if (base + 16 <= msg.length) {
          const wRL = msg.readFloatLE(base + 0);
          const wRR = msg.readFloatLE(base + 4);
          const wFL = msg.readFloatLE(base + 8);
          const wFR = msg.readFloatLE(base + 12);

          if (
            Number.isFinite(wRL) &&
            Number.isFinite(wRR) &&
            Number.isFinite(wFL) &&
            Number.isFinite(wFR) &&
            wRL >= 0 &&
            wRL <= 100 &&
            wFL >= 0 &&
            wFL <= 100
          ) {
            const rl = Math.round(wRL);
            const rr = Math.round(wRR);
            const fl = Math.round(wFL);
            const fr = Math.round(wFR);
            f1TelemetryState.tyresWear = { rl, rr, fl, fr };

            const entries: Array<{ wear: number; label: string }> = [
              { wear: fl, label: 'dianteiro esquerdo' },
              { wear: fr, label: 'dianteiro direito' },
              { wear: rl, label: 'traseiro esquerdo' },
              { wear: rr, label: 'traseiro direito' },
            ];
            entries.sort((a, b) => b.wear - a.wear);
            const maxWear = entries[0].wear;
            const maxLabel = entries[0].label;
            f1TelemetryState.maxTyreWear = maxWear;
            f1TelemetryState.mostWornTyreLabelPt = maxLabel;

            // Se trocou pneus no box (desgaste voltou abaixo de 15%), reseta avisos de 50% e 70%
            if (maxWear < 15) {
              f1TelemetryState.warnedTyreWear50 = false;
              f1TelemetryState.warnedTyreWear70 = false;
            } else if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.currentLap >= 1 &&
              f1TelemetryState.pitStatus === 0
            ) {
              if (maxWear >= 70 && !f1TelemetryState.warnedTyreWear70) {
                f1TelemetryState.warnedTyreWear70 = true;
                f1TelemetryState.warnedTyreWear50 = true;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Pneus no limite! ${maxWear}% de desgaste no pneu ${maxLabel}, considere box nesta volta!`,
                  3
                );
              } else if (
                maxWear >= 50 &&
                maxWear < 70 &&
                !f1TelemetryState.warnedTyreWear50
              ) {
                f1TelemetryState.warnedTyreWear50 = true;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Atenção nos pneus, chegamos a ${maxWear}% de desgaste no ${maxLabel}. Cuide da tração nas saídas de curva.`,
                  2
                );
              }
            }
          }
        }

        // Offset de Danos de Asa: No F1 24/25 (stride >= 46, com m_tyreBlisters[4]), fica no byte 28; no F1 23 (stride 42), no byte 24
        const wingOffset = stride >= 46 ? 28 : 24;
        if (base + wingOffset + 4 <= msg.length) {
          const flWing = msg.readUInt8(base + wingOffset);
          const frWing = msg.readUInt8(base + wingOffset + 1);
          const rWing = msg.readUInt8(base + wingOffset + 2);
          const floorDmg = msg.readUInt8(base + wingOffset + 3);

          if (
            flWing <= 100 &&
            frWing <= 100 &&
            rWing <= 100 &&
            floorDmg <= 100
          ) {
            f1TelemetryState.frontLeftWingDamage = flWing;
            f1TelemetryState.frontRightWingDamage = frWing;
            f1TelemetryState.rearWingDamage = rWing;
            f1TelemetryState.floorDamage = floorDmg;

            const maxFrontWing = Math.max(flWing, frWing);
            if (maxFrontWing < 10) {
              f1TelemetryState.lastWarnedFrontWingDamage = 0;
            }
            if (rWing < 10) {
              f1TelemetryState.lastWarnedRearWingDamage = 0;
            }

            if (
              f1TelemetryState.alertsEnabled &&
              f1TelemetryState.pitStatus === 0
            ) {
              if (
                maxFrontWing >= 25 &&
                maxFrontWing - f1TelemetryState.lastWarnedFrontWingDamage >= 15
              ) {
                f1TelemetryState.lastWarnedFrontWingDamage = maxFrontWing;
                f1TelemetryState.lastAlertAtMs = nowMs;
                const sideTxt =
                  flWing > frWing
                    ? 'no lado esquerdo da asa dianteira'
                    : frWing > flWing
                    ? 'no lado direito da asa dianteira'
                    : 'na asa dianteira';
                enqueueF1VoiceAlert(
                  `Detectamos dano ${sideTxt} em ${maxFrontWing}%! Cuidado com a perda de downforce nas curvas e avalie box.`,
                  3
                );
              } else if (
                rWing >= 25 &&
                rWing - f1TelemetryState.lastWarnedRearWingDamage >= 15
              ) {
                f1TelemetryState.lastWarnedRearWingDamage = rWing;
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Atenção! Dano severo na asa traseira em ${rWing}%, cuidado com a traseira solta nas freadas!`,
                  3
                );
              }
            }
          }
        }
        return;
      }

      // EXCLUSIVAMENTE Packet ID 2 = Lap Data Packet (suporta 22 carros F1 23-25 e 24 carros Formato 2026)
      if (packetId === 2 && msg.length >= 29 + 20 * 40) {
        let headerSize = f1TelemetryState.lockedHeaderSize;
        let carStride = f1TelemetryState.lockedCarStride;
        let posOffset = f1TelemetryState.lockedPosOffset;
        let playerCarIdx = msg.readUInt8(27) <= 23 ? msg.readUInt8(27) : 0;

        if (headerSize < 0 || carStride < 0 || posOffset < 0) {
          const layout = detectLapDataLayout(msg, packetFormat);
          if (!layout) {
            if (!f1TelemetryState.hasLoggedLapPacket) {
              f1TelemetryState.hasLoggedLapPacket = true;
              console.log(
                `[STARK F1 UDP] Pacote LapData (ID=2) recebido (Tam=${msg.length}B, Formato=${packetFormat}). Aguardando saída dos carros para travar grelha...`
              );
            }
            return;
          }
          headerSize = layout.headerSize;
          carStride = layout.carStride;
          posOffset = layout.posOffset;
          playerCarIdx = layout.playerCarIdx;

          f1TelemetryState.lockedHeaderSize = headerSize;
          f1TelemetryState.lockedCarStride = carStride;
          f1TelemetryState.lockedPosOffset = posOffset;
          console.log(
            `[STARK F1 UDP] Grelha LapData (ID=2) TRAVADA com sucesso! (Tam=${msg.length}B, Carros=${layout.numCars}, Header=${headerSize}, Stride=${carStride}, Offset=${posOffset}, PlayerIdx=${playerCarIdx})`
          );
        } else if (headerSize >= 2 && msg.readUInt8(headerSize - 2) <= 23) {
          playerCarIdx = msg.readUInt8(headerSize - 2);
        }

        const carBaseOffset = headerSize + playerCarIdx * carStride;
        if (carBaseOffset + posOffset + 2 < msg.length) {
          const carPos = msg.readUInt8(carBaseOffset + posOffset);
          const lapNum = msg.readUInt8(carBaseOffset + posOffset + 1);
          const pitStat = msg.readUInt8(carBaseOffset + posOffset + 2);

          // Lê Delta para o carro da frente (em segundos) e Punições/Advertências de limite de pista se caberem no stride
          if (posOffset >= 18 && carBaseOffset + posOffset - 16 <= msg.length) {
            const deltaMs = msg.readUInt16LE(carBaseOffset + posOffset - 18);
            const deltaMin = msg.readUInt8(carBaseOffset + posOffset - 16);
            if (carPos > 1 && deltaMin === 0 && deltaMs > 40 && deltaMs < 45000) {
              f1TelemetryState.gapToCarAheadSec = Number(
                (deltaMs / 1000).toFixed(1)
              );
            } else if (carPos === 1) {
              f1TelemetryState.gapToCarAheadSec = 0;
            }
          }

          if (carBaseOffset + posOffset + 8 < msg.length) {
            const penSec = msg.readUInt8(carBaseOffset + posOffset + 6);
            const cornerWarn = msg.readUInt8(carBaseOffset + posOffset + 8);
            const nowPenMs = Date.now();
            if (
              penSec <= 60 &&
              penSec > f1TelemetryState.penaltiesSec &&
              f1TelemetryState.position > 0 &&
              f1TelemetryState.alertsEnabled &&
              nowPenMs - f1TelemetryState.lastAlertAtMs > 4000
            ) {
              f1TelemetryState.lastAlertAtMs = nowPenMs;
              enqueueF1VoiceAlert(
                `Atenção! Punição de ${penSec} segundos aplicada pela direção de prova. Foco no ritmo para compensar na pista!`,
                3
              );
            } else if (
              cornerWarn <= 15 &&
              cornerWarn > f1TelemetryState.cornerWarnings &&
              f1TelemetryState.position > 0 &&
              f1TelemetryState.alertsEnabled &&
              nowPenMs - f1TelemetryState.lastAlertAtMs > 5000
            ) {
              f1TelemetryState.lastAlertAtMs = nowPenMs;
              enqueueF1VoiceAlert(
                `Cuidado com os limites de pista! Recebemos advertência de corte de curva, mantém o carro dentro das linhas brancas!`,
                2
              );
            }
            if (penSec <= 60) f1TelemetryState.penaltiesSec = penSec;
            if (cornerWarn <= 15) f1TelemetryState.cornerWarnings = cornerWarn;
          }

          if (carPos >= 1 && carPos <= 24 && pitStat <= 3) {
            const nowMs = Date.now();
            const prevLap = f1TelemetryState.currentLap;
            const prevPit = f1TelemetryState.pitStatus;

            // Se a volta atual recuou (ex: reiniciou a corrida ou iniciou nova sessão a partir do menu), reseta travas e posição!
            if (prevLap >= 1 && lapNum < prevLap) {
              resetF1SessionTelemetryState();
            }

            f1TelemetryState.currentLap = lapNum;
            f1TelemetryState.pitStatus = pitStat;

            // Define a posição inicial imediatamente ao entrar na pista e avisa no rádio
            if (f1TelemetryState.position === 0) {
              f1TelemetryState.position = carPos;
              f1TelemetryState.candidatePosition = carPos;
              f1TelemetryState.candidatePositionSinceMs = nowMs;
              console.log(
                `[STARK F1 PISTA] Posicao Inicial: P${carPos} | Volta: ${lapNum}`
              );
              if (f1TelemetryState.alertsEnabled) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                const lapInitTxt =
                  lapNum >= 1 ? ` na volta ${lapNum}` : ' no grid de largada';
                enqueueF1VoiceAlert(
                  `Rádio de pista conectado! Estamos em P${carPos}${lapInitTxt}. Boa corrida, foco na largada!`,
                  3
                );
              }
              return;
            }

            // Aviso de Entrada/Saída do Box (Pit Stop) — Prioridade CRÍTICA (3)
            if (
              f1TelemetryState.alertsEnabled &&
              pitStat !== prevPit &&
              nowMs - f1TelemetryState.lastAlertAtMs > 4000
            ) {
              if (pitStat === 1 && prevPit === 0) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  'Box, box! Atenção ao limite de velocidade na entrada do pit lane!',
                  3
                );
              } else if (pitStat === 0 && (prevPit === 1 || prevPit === 2)) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                enqueueF1VoiceAlert(
                  `Saída do box limpa, voltamos à pista em P${carPos}. Aquece bem os pneus nas primeiras curvas!`,
                  3
                );
              }
            }

            // Aviso de ataque na janela de DRS (< 0.9s do carro da frente) — Prioridade NORMAL (1)
            if (
              f1TelemetryState.alertsEnabled &&
              carPos > 1 &&
              lapNum >= 2 &&
              pitStat === 0 &&
              f1TelemetryState.gapToCarAheadSec >= 0.2 &&
              f1TelemetryState.gapToCarAheadSec <= 0.9 &&
              nowMs - f1TelemetryState.lastDrsAlertAtMs > 38000 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 6000
            ) {
              f1TelemetryState.lastDrsAlertAtMs = nowMs;
              f1TelemetryState.lastAlertAtMs = nowMs;
              const gapStr = f1TelemetryState.gapToCarAheadSec
                .toFixed(1)
                .replace('.', ',');
              enqueueF1VoiceAlert(
                `Estamos a ${gapStr} segundos do P${carPos - 1}! Dentro da janela de DRS, prepara o ataque na reta!`,
                1
              );
            }

            // Aviso de abertura de nova volta (se não houve alerta de posição nos últimos 7s) — Prioridade NORMAL (1)
            if (
              f1TelemetryState.alertsEnabled &&
              prevLap >= 1 &&
              lapNum === prevLap + 1 &&
              nowMs - f1TelemetryState.lastAlertAtMs > 7000
            ) {
              f1TelemetryState.lastAlertAtMs = nowMs;
              const gapLapTxt =
                carPos > 1 &&
                f1TelemetryState.gapToCarAheadSec > 0.1 &&
                f1TelemetryState.gapToCarAheadSec < 20
                  ? ` Carro da frente a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')} segundos.`
                  : '';
              enqueueF1VoiceAlert(
                `Abrindo a volta ${lapNum} em P${carPos}.${gapLapTxt} Ritmo consistente!`,
                1
              );
            }

            // Estabilizador rápido (1.0s): Confirma a mudança real de posição na pista sem atrasar o aviso de ultrapassagem
            if (carPos !== f1TelemetryState.candidatePosition) {
              f1TelemetryState.candidatePosition = carPos;
              f1TelemetryState.candidatePositionSinceMs = nowMs;
              return;
            }

            if (
              carPos !== f1TelemetryState.position &&
              nowMs - f1TelemetryState.candidatePositionSinceMs >= 1000
            ) {
              const prevPos = f1TelemetryState.position;
              f1TelemetryState.position = carPos;

              console.log(
                `[STARK F1 PISTA] Posicao Confirmada: P${prevPos} -> P${carPos} | Volta: ${lapNum}`
              );

              if (
                f1TelemetryState.alertsEnabled &&
                nowMs - f1TelemetryState.lastAlertAtMs > 2500
              ) {
                f1TelemetryState.lastAlertAtMs = nowMs;
                if (carPos > prevPos) {
                  enqueueF1VoiceAlert(
                    pickF1PositionLossCallout(prevPos, carPos, lapNum),
                    2
                  );
                } else if (carPos < prevPos) {
                  enqueueF1VoiceAlert(
                    pickF1OvertakeCallout(
                      prevPos,
                      carPos,
                      lapNum,
                      f1TelemetryState.gapToCarAheadSec
                    ),
                    2
                  );
                }
              }
            }
          }
        }
      }
    });

    udpSocket.on('error', (err) => {
      console.warn(
        `[STARK F1 UDP] Aviso na porta 20777: ${err.message} (Verifique se outro app como Fanatec/D-BOX não está ocupando a porta 20777)`
      );
    });

    udpSocket.bind(20777, '0.0.0.0', () => {
      try {
        udpSocket.setBroadcast(true);
      } catch {
        // ignore
      }
      console.log(
        '[STARK F1 UDP] Engenheiro de Pista escutando Telemetria F1 na porta UDP 20777 (Formatos 2023 a 2026 + Broadcast)...'
      );
    });
  } catch {
    // ignore
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '6mb' }));

  // Inicia o receptor de Telemetria UDP F1 (porta 20777); o scan de disco do PC e clima rodam logo após abrir a porta 3000
  startF1UdpTelemetryListener();

  // Endpoint de Saudação Automática Inicial com Hora Humana + Temperatura Local Real
  app.get('/api/jarvis/greeting', async (_req, res) => {
    const now = new Date();
    const h = now.getHours();
    const periodGreeting =
      h >= 5 && h < 12
        ? 'Bom dia'
        : h >= 12 && h < 18
        ? 'Boa tarde'
        : 'Boa noite';
    const humanTime = formatHumanPortugueseTimeServer(now);
    const cleanTimeClause = humanTime.replace(/^(são|sao|é|e)\s+/i, '');
    const { spokenPart, fullText } = await fetchLocalWeatherSummary();
    const weatherClause = spokenPart ? `, ${spokenPart}` : '';
    const f1Active = Date.now() - f1TelemetryState.lastPacketAtMs < 15000;
    const f1Clause =
      f1Active && f1TelemetryState.position > 0
        ? ` Telemetria do F1 25 conectada em P${f1TelemetryState.position}.`
        : ' Todos os sistemas e o rádio de pista estão prontos.';

    const rawGreeting = `${periodGreeting}, chefe! Sistemas online. Agora são ${cleanTimeClause}${weatherClause}.${f1Clause}`;
    res.json({
      ok: true,
      greeting: sanitizeChefeByMemory(rawGreeting),
      weatherSummary: fullText,
      timeHuman: humanTime,
    });
  });

  app.get('/api/jarvis/telemetry', (_req, res) => {
    // ZERO chamadas a powershell.exe aqui para proteger 100% os 1% Low FPS durante corridas no F1 25!
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMemPct = Math.round(((totalMem - freeMem) / totalMem) * 100);
    const f1Active = Date.now() - f1TelemetryState.lastPacketAtMs < 12000;
    const nextAlertItem =
      f1TelemetryState.pendingVoiceAlerts.length > 0
        ? f1TelemetryState.pendingVoiceAlerts.shift()
        : null;

    res.json({
      cpuPct: getCpuDeltaPct(),
      ramPct: usedMemPct,
      totalRamGb: Math.round(totalMem / (1024 ** 3)),
      platform: process.platform,
      isNativeWindows: process.platform === 'win32',
      f1Telemetry: f1Active
        ? {
            active: true,
            position: f1TelemetryState.position,
            currentLap: f1TelemetryState.currentLap,
            speedKmh: f1TelemetryState.speedKmh,
            gear: f1TelemetryState.gear,
            engineRpm: f1TelemetryState.engineRpm,
            drsActive: f1TelemetryState.drsActive,
            drsAllowed: f1TelemetryState.drsAllowed,
            gapToCarAheadSec: f1TelemetryState.gapToCarAheadSec,
            visualTyreCompound: f1TelemetryState.visualTyreCompound,
            visualTyreLabelPt: f1TelemetryState.visualTyreLabelPt,
            tyresAgeLaps: f1TelemetryState.tyresAgeLaps,
            tyresWear: f1TelemetryState.tyresWear,
            maxTyreWear: f1TelemetryState.maxTyreWear,
            mostWornTyreLabelPt: f1TelemetryState.mostWornTyreLabelPt,
            tyresSurfaceTempC: f1TelemetryState.tyresSurfaceTempC,
            tyresInnerTempC: f1TelemetryState.tyresInnerTempC,
            fuelInTankKg: f1TelemetryState.fuelInTankKg,
            fuelRemainingLaps: f1TelemetryState.fuelRemainingLaps,
            fuelMix: f1TelemetryState.fuelMix,
            ersBatteryPct: f1TelemetryState.ersBatteryPct,
            ersDeployMode: f1TelemetryState.ersDeployMode,
            frontLeftWingDamage: f1TelemetryState.frontLeftWingDamage,
            frontRightWingDamage: f1TelemetryState.frontRightWingDamage,
            rearWingDamage: f1TelemetryState.rearWingDamage,
            floorDamage: f1TelemetryState.floorDamage,
            alertsEnabled: f1TelemetryState.alertsEnabled,
          }
        : null,
      f1VoiceAlert: nextAlertItem ? nextAlertItem.text : null,
      f1VoiceAlertPriority: nextAlertItem ? nextAlertItem.priority : null,
    });
  });

  app.get('/api/jarvis/pc-catalog', (req, res) => {
    const forceRefresh =
      req.query.refresh === '1' || req.query.refresh === 'true';
    const items = buildRealUiCatalogItems(forceRefresh);
    res.json({
      ok: true,
      isNativeWindows: process.platform === 'win32',
      items,
    });
  });

  app.get('/api/jarvis/state', (_req, res) => {
    const cached = getRamDiskState();
    res.json({
      memories: cached.memories ?? null,
      tasks: cached.tasks ?? null,
      items: cached.items ?? null,
      timers: cached.timers ?? null,
    });
  });

  app.post('/api/jarvis/state', (req, res) => {
    try {
      const { memories, tasks, items, timers, replaceMemories } =
        req.body || {};
      const existing = getRamDiskState();
      let mergedMemList = Array.isArray(existing.memories)
        ? [...existing.memories]
        : [];
      if (Array.isArray(memories)) {
        if (replaceMemories) {
          mergedMemList = memories.filter(
            (m) =>
              m?.fatoOuRegra && !isLegacyFactoryChefeRule(m.fatoOuRegra)
          );
        } else {
          const seen = new Set(
            mergedMemList.map((m) =>
              String(m?.fatoOuRegra || '')
                .trim()
                .toLowerCase()
            )
          );
          for (const clientMem of memories) {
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
      const payload: PersistedDiskState = {
        updatedAt: new Date().toISOString(),
        memories: mergedMemList,
        tasks: Array.isArray(tasks) ? tasks : existing.tasks,
        items: Array.isArray(items) ? items : existing.items,
        timers: Array.isArray(timers) ? timers : existing.timers,
      };
      updateRamAndSaveDiskState(payload);
      res.json({ ok: true, memories: mergedMemList });
    } catch {
      res.json({ ok: false });
    }
  });

  // ==========================================================================
  // MOTOR AUXILIAR DE BUSCA DIRETA DE VÍDEOS NO YOUTUBE (REPRODUÇÃO AUTOMÁTICA)
  // ==========================================================================
  async function searchFirstYouTubeVideo(query: string): Promise<{
    videoId: string | null;
    title: string | null;
    watchUrl: string;
    searchUrl: string;
  }> {
    const cleanQuery = query.trim();
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
      cleanQuery
    )}`;
    try {
      const response = await fetch(searchUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'pt-PT,pt;q=0.9,pt-BR;q=0.8,en;q=0.7',
        },
      });
      if (response.ok) {
        const html = await response.text();
        // Procura o primeiro videoRenderer real no ytInitialData (ignora anúncios)
        const rendererRegex =
          /"videoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})".*?"title":\{"runs":\[\{"text":"([^"]+)"\}/g;
        const match = rendererRegex.exec(html);
        if (match && match[1]) {
          const videoId = match[1];
          const rawTitle = match[2]
            ? match[2].replace(/\\u0026/g, '&').replace(/\\"/g, '"')
            : cleanQuery;
          return {
            videoId,
            title: rawTitle,
            watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
            searchUrl,
          };
        }
        // Fallback simples para videoId
        const idOnlyMatch = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
        if (idOnlyMatch && idOnlyMatch[1]) {
          return {
            videoId: idOnlyMatch[1],
            title: cleanQuery,
            watchUrl: `https://www.youtube.com/watch?v=${idOnlyMatch[1]}`,
            searchUrl,
          };
        }
      }
    } catch {
      // Se falhar a extração HTML, abre a página de pesquisa do YouTube
    }
    return {
      videoId: null,
      title: null,
      watchUrl: searchUrl,
      searchUrl,
    };
  }

  // ==========================================================================
  // ROTA DE PESQUISA E REPRODUÇÃO AUTOMÁTICA NO YOUTUBE (/api/jarvis/youtube-play)
  // ==========================================================================
  app.post('/api/jarvis/youtube-play', async (req, res) => {
    const { query = '', mode = 'play' } = req.body || {};
    const cleanQuery = String(query)
      .replace(
        /^(?:no\s+youtube|youtube|um\s+video\s+de|um\s+video\s+sobre|o\s+video\s+de|o\s+video|video\s+de|video\s+sobre|video|musica\s+de|musica)\s+/i,
        ''
      )
      .replace(/\s+(?:no\s+youtube|por\s+favor|chefe|agora)$/i, '')
      .trim();

    const isWin = process.platform === 'win32';
    if (!cleanQuery) {
      const ytHome = 'https://www.youtube.com';
      const cmd = `start "" msedge "${ytHome}"`;
      if (isWin) exec(cmd, { windowsHide: false }, () => {});
      res.json({
        ok: true,
        nativeExecuted: isWin,
        videoTitle: 'YouTube',
        url: ytHome,
        command: cmd,
        spokenReply: sanitizeChefeByMemory(
          'Pronto, chefe! Já abri o YouTube para ti.'
        ),
      });
      return;
    }

    if (mode === 'search') {
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
        cleanQuery
      )}`;
      const cmd = `start "" msedge "${searchUrl}"`;
      if (isWin) exec(cmd, { windowsHide: false }, () => {});
      res.json({
        ok: true,
        nativeExecuted: isWin,
        videoTitle: cleanQuery,
        url: searchUrl,
        command: cmd,
        spokenReply: sanitizeChefeByMemory(
          `Deixa comigo! Já pesquisei "${cleanQuery}" no YouTube e deixei os vídeos na tela para escolheres.`
        ),
      });
      return;
    }

    const ytResult = await searchFirstYouTubeVideo(cleanQuery);
    const targetUrl = ytResult.watchUrl;
    const cmd = `start "" msedge "${targetUrl}"`;

    if (isWin) {
      exec(cmd, { windowsHide: false }, () => {});
    }

    const displayTitle = ytResult.title || cleanQuery;
    res.json({
      ok: true,
      nativeExecuted: isWin,
      videoId: ytResult.videoId,
      videoTitle: displayTitle,
      url: targetUrl,
      command: cmd,
      spokenReply: sanitizeChefeByMemory(
        ytResult.videoId
          ? `Bora lá, chefe! Já coloquei a dar no YouTube: "${displayTitle}".`
          : `Pronto, chefe! Já abri os vídeos de "${cleanQuery}" no YouTube.`
      ),
    });
  });

  // ==========================================================================
  // FUNÇÃO UNIFICADA E GARANTIDA PARA FECHAR QUALQUER JOGO, PROGRAMA, PASTA OU ABA/JANELA WEB
  // ==========================================================================
  const KNOWN_PROCESS_PATTERNS: Array<{
    keywords: string[];
    displayName: string;
    processPatterns: string[];
  }> = [
    {
      keywords: ['f1 25', 'f125', 'formula 1 25', 'f1 24', 'f124', 'f1', 'formula 1'],
      displayName: 'F1 25',
      processPatterns: ['F1_25*', 'F1_24*', 'F1*25*', 'F1*24*', 'EAAntiCheat*'],
    },
    {
      keywords: ['arc raiders', 'arc raider', 'ark raiders', 'raiders'],
      displayName: 'ARC Raiders',
      processPatterns: ['PioneerGame*', 'ArcRaiders*', 'Discovery*'],
    },
    {
      keywords: ['cs2', 'cs 2', 'counter strike', 'counter-strike'],
      displayName: 'Counter-Strike 2',
      processPatterns: ['cs2'],
    },
    {
      keywords: ['obs', 'obs studio', 'gravador'],
      displayName: 'OBS Studio',
      processPatterns: ['obs64', 'obs32', 'obs'],
    },
    {
      keywords: ['discord'],
      displayName: 'Discord',
      processPatterns: ['Discord'],
    },
    {
      keywords: ['spotify'],
      displayName: 'Spotify',
      processPatterns: ['Spotify'],
    },
    {
      keywords: ['steam'],
      displayName: 'Steam',
      processPatterns: ['steam', 'steamwebhelper'],
    },
    {
      keywords: ['epic', 'epic games'],
      displayName: 'Epic Games Launcher',
      processPatterns: ['EpicGamesLauncher*'],
    },
    {
      keywords: ['ea app', 'ea desktop', 'origin'],
      displayName: 'EA App',
      processPatterns: ['EADesktop*', 'EALauncher*'],
    },
    {
      keywords: ['cyberpunk', 'cyberpunk 2077'],
      displayName: 'Cyberpunk 2077',
      processPatterns: ['Cyberpunk2077'],
    },
    {
      keywords: ['gta', 'gta v', 'gta 5', 'grand theft auto'],
      displayName: 'GTA V',
      processPatterns: ['GTA5', 'PlayGTAV'],
    },
    {
      keywords: ['valorant'],
      displayName: 'Valorant',
      processPatterns: ['VALORANT*', 'RiotClientServices'],
    },
    {
      keywords: ['cod', 'warzone', 'call of duty'],
      displayName: 'Call of Duty',
      processPatterns: ['cod'],
    },
    {
      keywords: ['marvel rivals', 'rivals'],
      displayName: 'Marvel Rivals',
      processPatterns: ['Marvel*'],
    },
    {
      keywords: ['fortnite'],
      displayName: 'Fortnite',
      processPatterns: ['FortniteClient*'],
    },
    {
      keywords: ['elden ring'],
      displayName: 'Elden Ring',
      processPatterns: ['eldenring'],
    },
    {
      keywords: ['helldivers', 'helldivers 2'],
      displayName: 'HELLDIVERS 2',
      processPatterns: ['helldivers2'],
    },
    {
      keywords: ['bloco de notas', 'notepad', 'notas'],
      displayName: 'Bloco de Notas',
      processPatterns: ['notepad', 'Notepad'],
    },
    {
      keywords: ['calculadora', 'calc'],
      displayName: 'Calculadora',
      processPatterns: ['CalculatorApp', 'calc', 'win32calc'],
    },
    {
      keywords: ['gestor de tarefas', 'gerenciador de tarefas', 'taskmgr', 'task manager'],
      displayName: 'Gestor de Tarefas',
      processPatterns: ['Taskmgr'],
    },
    {
      keywords: ['definicoes', 'configuracoes', 'settings'],
      displayName: 'Definições do Windows',
      processPatterns: ['SystemSettings'],
    },
    {
      keywords: ['fotos', 'galeria', 'photos'],
      displayName: 'Fotos',
      processPatterns: ['Photos', 'Microsoft.Photos*'],
    },
    {
      keywords: ['media player', 'reprodutor', 'vlc', 'filmes'],
      displayName: 'Reprodutor Multimédia',
      processPatterns: ['Video.UI', 'MediaPlayer', 'wmplayer', 'vlc'],
    },
    {
      keywords: ['paint'],
      displayName: 'Paint',
      processPatterns: ['mspaint'],
    },
    {
      keywords: ['vscode', 'vs code', 'visual studio code'],
      displayName: 'VS Code',
      processPatterns: ['Code'],
    },
    {
      keywords: ['chrome', 'google chrome'],
      displayName: 'Google Chrome',
      processPatterns: ['chrome'],
    },
    {
      keywords: ['firefox'],
      displayName: 'Mozilla Firefox',
      processPatterns: ['firefox'],
    },
    {
      keywords: ['brave'],
      displayName: 'Brave',
      processPatterns: ['brave'],
    },
    {
      keywords: ['opera'],
      displayName: 'Opera',
      processPatterns: ['opera'],
    },
  ];

  function executeSmartCloseOnWindows(
    rawQuery: string,
    callback: (result: {
      ok: boolean;
      nativeExecuted: boolean;
      actuallyClosed: boolean;
      closedName: string;
      command: string;
      spokenReply: string;
    }) => void
  ) {
    const cleanRaw = String(rawQuery).trim();
    const normQuery = normalizeText(cleanRaw);
    const isWin = process.platform === 'win32';

    if (!normQuery) {
      callback({
        ok: false,
        nativeExecuted: false,
        actuallyClosed: false,
        closedName: '',
        command: '',
        spokenReply: sanitizeChefeByMemory(
          'Qual programa queres que eu feche, chefe?'
        ),
      });
      return;
    }

    const matchedKnown = KNOWN_PROCESS_PATTERNS.find((kp) =>
      kp.keywords.some((kw) => normQuery === kw || normQuery.includes(kw))
    );

    if (!isWin) {
      const targetLabel = matchedKnown ? matchedKnown.displayName : cleanRaw;
      callback({
        ok: true,
        nativeExecuted: false,
        actuallyClosed: true,
        closedName: targetLabel,
        command: `taskkill /F /IM "${targetLabel}" /T`,
        spokenReply: sanitizeChefeByMemory(
          `Pronto, chefe! Já encerrei o ${targetLabel}.`
        ),
      });
      return;
    }

    // CASO 1: Fechar pastas / janelas do Windows Explorer (sem matar a barra de tarefas explorer.exe!)
    if (
      /\b(pasta|pastas|explorador|explorer|arquivos|ficheiros|diretorio)\b/.test(
        normQuery
      )
    ) {
      const psCloseFolders = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$shell = New-Object -ComObject Shell.Application; $wins = @($shell.Windows()); $count = 0; foreach ($w in $wins) { try { $w.Quit(); $count++ } catch {} }; Write-Output $count"`;
      exec(psCloseFolders, { windowsHide: true }, (_err, stdout) => {
        const closedCount = parseInt((stdout || '0').trim(), 10) || 0;
        callback({
          ok: true,
          nativeExecuted: true,
          actuallyClosed: closedCount > 0,
          closedName: 'Windows Explorer (Pastas)',
          command: 'Shell.Application.Windows().Quit()',
          spokenReply: sanitizeChefeByMemory(
            closedCount > 0
              ? `Feito, chefe! Já fechei as pastas abertas no teu Windows Explorer.`
              : `Chefe, verifiquei aqui e não há nenhuma janela de pasta aberta neste momento.`
          ),
        });
      });
      return;
    }

    // CASO 2: Fechar sites/abas/janelas web abertas (YouTube, Twitch, Google, Netflix, WhatsApp, Navegador, Edge)
    // Fecha APENAS a janela/aba com esse título, protegendo 100% a janela do J.A.R.V.I.S.!
    if (
      /\b(youtube|twitch|netflix|whatsapp|google|facebook|instagram|chatgpt|github|gmail|site|pagina|aba|navegador|edge|video)\b/.test(
        normQuery
      )
    ) {
      const siteKeyword = normQuery
        .replace(
          /\b(o|a|os|as|site|pagina|aba|janela|do|da|no|na|meu|minha)\b/g,
          ' '
        )
        .trim();
      const targetTitleTerm =
        siteKeyword && !['navegador', 'edge', 'video'].includes(siteKeyword)
          ? siteKeyword
          : 'YouTube|Google|Twitch|Netflix|WhatsApp|Facebook|Instagram|GitHub';

      const psCloseBrowserWin = [
        `$code = 'using System; using System.Text; using System.Runtime.InteropServices; public class JarvisWinCloser { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); }';`,
        `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
        `$closedTitles = New-Object System.Collections.Generic.List[string];`,
        `$callback = [JarvisWinCloser+EnumWindowsProc]{ param($hWnd, $lParam)`,
        `  if ([JarvisWinCloser]::IsWindowVisible($hWnd)) {`,
        `    $sb = New-Object System.Text.StringBuilder 512;`,
        `    [void][JarvisWinCloser]::GetWindowText($hWnd, $sb, 512);`,
        `    $title = $sb.ToString();`,
        `    if ($title -and $title -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000') {`,
        `      if ($title -match '${targetTitleTerm.replace(/'/g, '')}' -or ($title -match 'Edge|Chrome|Brave|Firefox|YouTube' -and '${siteKeyword}' -match 'navegador|edge|youtube|video|site|pagina|aba')) {`,
        `        [void][JarvisWinCloser]::PostMessage($hWnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero);`,
        `        $closedTitles.Add($title);`,
        `      }`,
        `    }`,
        `  }`,
        `  return $true`,
        `};`,
        `[void][JarvisWinCloser]::EnumWindows($callback, [IntPtr]::Zero);`,
        `Write-Output ($closedTitles -join ' | ')`,
      ].join(' ');

      exec(
        `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psCloseBrowserWin.replace(/"/g, '\\"')}"`,
        { windowsHide: true },
        (_err, stdout) => {
          const closedStr = (stdout || '').trim();
          callback({
            ok: true,
            nativeExecuted: true,
            actuallyClosed: Boolean(closedStr),
            closedName: closedStr || cleanRaw,
            command: `Win32.PostMessage(WM_CLOSE, "${targetTitleTerm}")`,
            spokenReply: sanitizeChefeByMemory(
              closedStr
                ? `Pronto, chefe! Já fechei a janela de ${cleanRaw}.`
                : `Chefe, procurei nas janelas abertas mas não encontrei nenhuma janela de ${cleanRaw} aberta além do nosso sistema.`
            ),
          });
        }
      );
      return;
    }

    // CASO 3: Jogo ou Programa Conhecido (usa Stop-Process + taskkill /F /T + fecho de janela por título)
    if (matchedKnown) {
      const patternsOr = matchedKnown.processPatterns
        .map((p) => `$_.ProcessName -like '${p}'`)
        .join(' -or ');
      const titleTokens = matchedKnown.keywords
        .map((k) => k.replace(/[^a-zA-Z0-9\s]/g, ''))
        .filter((k) => k.length >= 2)
        .join('|');

      const psKillKnown = [
        `$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { (${patternsOr}) -or ($_.MainWindowTitle -and $_.MainWindowTitle -match '${titleTokens}') });`,
        `$killedNames = @();`,
        `foreach ($p in $procs) {`,
        `  try {`,
        `    $killedNames += $p.ProcessName;`,
        `    [void]$p.CloseMainWindow();`,
        `    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue;`,
        `    Start-Process -FilePath 'taskkill.exe' -ArgumentList ('/F /PID ' + $p.Id + ' /T') -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue;`,
        `  } catch {}`,
        `}`,
        `Write-Output (($killedNames | Select-Object -Unique) -join ', ')`,
      ].join(' ');

      exec(
        `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psKillKnown.replace(/"/g, '\\"')}"`,
        { windowsHide: true },
        (_err, stdout) => {
          const killed = (stdout || '').trim();
          callback({
            ok: true,
            nativeExecuted: true,
            actuallyClosed: Boolean(killed),
            closedName: matchedKnown.displayName,
            command: `taskkill /F /T (${killed || matchedKnown.processPatterns.join(', ')})`,
            spokenReply: sanitizeChefeByMemory(
              killed
                ? `Feito, chefe! Já encerrei o ${matchedKnown.displayName}.`
                : `Chefe, verifiquei aqui nos processos do Windows e o ${matchedKnown.displayName} já está fechado.`
            ),
          });
        }
      );
      return;
    }

    // CASO 4: "Fechar o jogo" / "Fechar este programa" / "Fechar a janela atual"
    if (
      /^(jogo|game|o jogo|jogo atual|programa|o programa|este programa|janela|a janela|aplicativo)$/.test(
        normQuery
      )
    ) {
      const psKillActive = [
        `$target = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' -and $_.ProcessName -notmatch '^(explorer|node|cmd|powershell|conhost|TextInputHost|ShellExperienceHost|SearchHost)$' } | Sort-Object WorkingSet64 -Descending | Select-Object -First 1;`,
        `if ($target) {`,
        `  $n = if ($target.MainWindowTitle) { $target.MainWindowTitle } else { $target.ProcessName };`,
        `  [void]$target.CloseMainWindow();`,
        `  Stop-Process -Id $target.Id -Force -ErrorAction SilentlyContinue;`,
        `  Start-Process -FilePath 'taskkill.exe' -ArgumentList ('/F /PID ' + $target.Id + ' /T') -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue;`,
        `  Write-Output $n`,
        `}`,
      ].join(' ');

      exec(
        `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psKillActive.replace(/"/g, '\\"')}"`,
        { windowsHide: true },
        (_err, stdout) => {
          const killedName = (stdout || '').trim();
          callback({
            ok: true,
            nativeExecuted: true,
            actuallyClosed: Boolean(killedName),
            closedName: killedName || 'Programa ativo',
            command: `taskkill /F /T "${killedName || 'ActiveWindow'}"`,
            spokenReply: sanitizeChefeByMemory(
              killedName
                ? `Pronto, chefe! Já encerrei o ${killedName}.`
                : `Chefe, não encontrei nenhum outro jogo ou programa aberto em primeiro plano para fechar.`
            ),
          });
        }
      );
      return;
    }

    // CASO 5: Busca universal por Nome do Processo OU Título de Qualquer Janela Visível no Windows (EnumWindows + GetWindowThreadProcessId + WM_CLOSE + taskkill)
    const safeWords = normQuery
      .split(' ')
      .filter(
        (w) =>
          w.length >= 2 &&
          !['jogo', 'programa', 'aplicativo', 'app', 'janela', 'aba'].includes(w)
      );
    const regexPattern =
      safeWords.length > 0
        ? safeWords.join('|')
        : normQuery.replace(/[^a-z0-9]/g, '');

    const psKillUniversal = [
      `$code = 'using System; using System.Text; using System.Runtime.InteropServices; public class JarvisUniversalCloser { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); }';`,
      `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
      `$killedList = New-Object System.Collections.Generic.List[string];`,
      `$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -notmatch '^(explorer|node|cmd|powershell|conhost|svchost|system|idle)$' -and $_.MainWindowTitle -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' -and ($_.ProcessName -match '${regexPattern}' -or ($_.MainWindowTitle -and $_.MainWindowTitle -match '${regexPattern}')) });`,
      `foreach ($p in $procs) {`,
      `  if ($p.ProcessName -eq 'msedge' -and $p.MainWindowTitle -notmatch '${regexPattern}') { continue }`,
      `  try {`,
      `    $killedList.Add($p.ProcessName);`,
      `    [void]$p.CloseMainWindow();`,
      `    if ($p.ProcessName -ne 'msedge') {`,
      `      Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue;`,
      `      Start-Process -FilePath 'taskkill.exe' -ArgumentList ('/F /PID ' + $p.Id + ' /T') -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue;`,
      `    }`,
      `  } catch {}`,
      `}`,
      `$cb = [JarvisUniversalCloser+EnumWindowsProc]{ param($hWnd, $lParam)`,
      `  if ([JarvisUniversalCloser]::IsWindowVisible($hWnd)) {`,
      `    $sb = New-Object System.Text.StringBuilder 512;`,
      `    [void][JarvisUniversalCloser]::GetWindowText($hWnd, $sb, 512);`,
      `    $t = $sb.ToString();`,
      `    if ($t -and $t -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' -and $t -match '${regexPattern}') {`,
      `      [void][JarvisUniversalCloser]::PostMessage($hWnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero);`,
      `      $killedList.Add($t);`,
      `    }`,
      `  }`,
      `  return $true`,
      `};`,
      `[void][JarvisUniversalCloser]::EnumWindows($cb, [IntPtr]::Zero);`,
      `Write-Output (($killedList | Select-Object -Unique) -join ', ')`,
    ].join(' ');

    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psKillUniversal.replace(/"/g, '\\"')}"`,
      { windowsHide: true },
      (_err, stdout) => {
        const killed = (stdout || '').trim();
        callback({
          ok: true,
          nativeExecuted: true,
          actuallyClosed: Boolean(killed),
          closedName: killed || cleanRaw,
          command: `taskkill /F /T /Match "${regexPattern}"`,
          spokenReply: sanitizeChefeByMemory(
            killed
              ? `Pronto, chefe! Já encerrei o ${cleanRaw}.`
              : `Chefe, procurei aqui nos programas abertos mas não encontrei "${cleanRaw}" em execução neste momento.`
          ),
        });
      }
    );
  }

  // ==========================================================================
  // ROTA INTELIGENTE PARA FECHAR QUALQUER JOGO OU PROGRAMA (/api/jarvis/smart-close)
  // ==========================================================================
  app.post('/api/jarvis/smart-close', (req, res) => {
    const { query = '' } = req.body || {};
    executeSmartCloseOnWindows(String(query), (result) => {
      res.json(result);
    });
  });

  app.post('/api/jarvis/execute-native', (req, res) => {
    const {
      name = '',
      category = 'app',
      targetPath = '',
      operation = '',
      param = '',
      fileContent = '',
    } = req.body;
    const isWin = process.platform === 'win32';

    if (operation) {
      // Se a operação for fechar_programa, usa o motor unificado executeSmartCloseOnWindows!
      if (operation === 'fechar_programa') {
        executeSmartCloseOnWindows(String(param || name), (result) => {
          res.json({
            ok: result.ok,
            nativeExecuted: result.nativeExecuted,
            actuallyClosed: result.actuallyClosed,
            closedName: result.closedName,
            command: result.command,
            spokenReply: result.spokenReply,
          });
        });
        return;
      }

      // Controle de Hardware da Overlay NVIDIA (Alt+R, Alt+Z, Alt+F9, Alt+F10, Alt+F1)
      if (
        operation === 'nvidia_fps' ||
        operation === 'nvidia_overlay' ||
        operation === 'nvidia_record' ||
        operation === 'nvidia_replay' ||
        operation === 'nvidia_screenshot'
      ) {
        const { psCommand, description } =
          buildNvidiaHardwareHotkeyCommand(operation);
        if (isWin) {
          exec(psCommand, { windowsHide: true }, () => {
            res.json({
              ok: true,
              nativeExecuted: true,
              command: description,
            });
          });
          return;
        }
        res.json({
          ok: true,
          nativeExecuted: false,
          command: description,
        });
        return;
      }

      if (operation === 'criar_arquivo_desktop') {
        try {
          const safeFile = path.basename(String(param || 'nota-jarvis.txt'));
          const desktopDir = path.join(os.homedir(), 'Desktop');
          const targetFile = fs.existsSync(desktopDir)
            ? path.join(desktopDir, safeFile)
            : path.join(__dirname, safeFile);
          fs.writeFileSync(targetFile, String(fileContent || ''), 'utf-8');
          if (isWin) {
            exec(`notepad.exe "${targetFile}"`, { windowsHide: false });
          }
          res.json({
            ok: true,
            nativeExecuted: isWin,
            command: `fs.writeFileSync("${targetFile}") && notepad.exe "${targetFile}"`,
          });
          return;
        } catch (err: unknown) {
          res.status(500).json({
            ok: false,
            error: err instanceof Error ? err.message : 'Erro ao criar arquivo',
          });
          return;
        }
      }

      if (operation === 'f1_engenheiro_pista') {
        const normParam = String(param || '').toLowerCase();
        if (normParam.includes('desativ') || normParam.includes('parar') || normParam.includes('off')) {
          f1TelemetryState.alertsEnabled = false;
          f1TelemetryState.raceEngineerMode = false;
          res.json({
            ok: true,
            nativeExecuted: true,
            command: 'F1.RACE_ENGINEER_ALERTS(OFF)',
            spokenReply: sanitizeChefeByMemory(
              'Rádio de pista silenciado. Voltando ao modo assistente padrão.'
            ),
          });
          return;
        }
        f1TelemetryState.alertsEnabled = true;
        f1TelemetryState.raceEngineerMode = true;
        const isF1Live = Date.now() - f1TelemetryState.lastPacketAtMs < 15000;
        const statusMsg = isF1Live && f1TelemetryState.position > 0
          ? `Rádio de Engenheiro de Corrida F1 na escuta! Estamos em P${f1TelemetryState.position}${f1TelemetryState.currentLap >= 1 ? ` na volta ${f1TelemetryState.currentLap}` : ''}. Estou monitorando tuas voltas, box e ultrapassagens em tempo real!`
          : 'Modo Engenheiro de Corrida F1 ativado no rádio! Assim que entrares na pista no F1 25, assumo a telemetria de box, voltas e posições contigo!';
        res.json({
          ok: true,
          nativeExecuted: true,
          command: 'F1.RACE_ENGINEER_ALERTS(ON)',
          spokenReply: sanitizeChefeByMemory(statusMsg),
        });
        return;
      }

      if (operation === 'digitar_texto_janela_ativa') {
        const textToType = String(fileContent || param || '').trim();
        if (!textToType) {
          res.json({
            ok: false,
            nativeExecuted: false,
            spokenReply: sanitizeChefeByMemory(
              'Chefe, diga-me qual é o texto que quer que eu escreva.'
            ),
          });
          return;
        }
        if (isWin) {
          const tempTypeFile = path.join(
            os.tmpdir(),
            `jarvis-type-${Date.now()}.txt`
          );
          try {
            fs.writeFileSync(tempTypeFile, textToType, 'utf-8');
            const safePath = tempTypeFile.replace(/'/g, "''");
            const psPaste = [
              `$c = Get-Content -LiteralPath '${safePath}' -Raw -Encoding UTF8;`,
              `Set-Clipboard -Value $c;`,
              `$code = 'using System; using System.Text; using System.Runtime.InteropServices; public class JarvisTyper { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); }';`,
              `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
              `$fg = [JarvisTyper]::GetForegroundWindow();`,
              `$sb = New-Object System.Text.StringBuilder 512;`,
              `[void][JarvisTyper]::GetWindowText($fg, $sb, 512);`,
              `$w = New-Object -ComObject WScript.Shell;`,
              `if ($sb.ToString() -match 'OpenJarvis|J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000') {`,
              `  $w.SendKeys('%{TAB}');`,
              `  Start-Sleep -Milliseconds 260;`,
              `}`,
              `$w.SendKeys('^v');`,
            ].join(' ');
            exec(
              `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psPaste.replace(/"/g, '\\"')}"`,
              { windowsHide: true },
              () => {
                try {
                  fs.unlinkSync(tempTypeFile);
                } catch {
                  // ignore
                }
                res.json({
                  ok: true,
                  nativeExecuted: true,
                  command: 'WINDOWS.TYPE_AT_CURSOR(Ctrl+V)',
                  spokenReply: sanitizeChefeByMemory(
                    'Pronto, chefe! Já escrevi o texto direto na janela onde estavas.'
                  ),
                });
              }
            );
            return;
          } catch {
            // ignore
          }
        }
        res.json({
          ok: true,
          nativeExecuted: false,
          command: `WINDOWS.TYPE_AT_CURSOR("${textToType.slice(0, 40)}...")`,
          spokenReply: sanitizeChefeByMemory('Pronto, chefe! Texto preparado.'),
        });
        return;
      }

      if (operation === 'abrir_ultimo_download') {
        const downloadsDir = path.join(os.homedir(), 'Downloads');
        if (isWin && fs.existsSync(downloadsDir)) {
          const psLatest = `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $f = Get-ChildItem -LiteralPath '${downloadsDir.replace(/'/g, "''")}' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($f) { Start-Process -FilePath $f.FullName; Write-Output $f.Name }"`;
          exec(psLatest, { windowsHide: false }, (_err, stdout) => {
            const fileName = (stdout || '').trim();
            res.json({
              ok: true,
              nativeExecuted: Boolean(fileName),
              command: `Start-Process "$HOME\\Downloads\\${fileName || 'ultimo_arquivo'}"`,
              spokenReply: sanitizeChefeByMemory(
                fileName
                  ? `Pronto, chefe! Encontrei e abri o último arquivo que você baixou: ${fileName}.`
                  : 'Chefe, a sua pasta de Downloads não tem nenhum arquivo no momento.'
              ),
            });
          });
          return;
        }
        res.json({
          ok: true,
          nativeExecuted: false,
          command: 'WINDOWS.OPEN_LATEST_DOWNLOAD()',
          spokenReply: sanitizeChefeByMemory(
            'No seu PC Windows, abrirei imediatamente o arquivo mais recente da pasta Downloads, chefe.'
          ),
        });
        return;
      }

      if (operation === 'organizar_downloads') {
        const downloadsDir = path.join(os.homedir(), 'Downloads');
        if (isWin && fs.existsSync(downloadsDir)) {
          const psOrganize = [
            `$dl = '${downloadsDir.replace(/'/g, "''")}';`,
            `$cats = @{`,
            `  'Documentos e PDFs' = @('.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.txt','.csv','.md');`,
            `  'Imagens' = @('.jpg','.jpeg','.png','.gif','.webp','.svg','.bmp','.ico');`,
            `  'Videos e Audios' = @('.mp4','.mkv','.avi','.mov','.mp3','.wav','.flac','.ogg');`,
            `  'Instaladores e Arquivos' = @('.exe','.msi','.zip','.rar','.7z','.iso','.bat')`,
            `};`,
            `$movedCount = 0;`,
            `$files = Get-ChildItem -LiteralPath $dl -File -ErrorAction SilentlyContinue;`,
            `foreach ($f in $files) {`,
            `  $ext = $f.Extension.ToLower();`,
            `  foreach ($cat in $cats.Keys) {`,
            `    if ($cats[$cat] -contains $ext) {`,
            `      $targetDir = Join-Path $dl $cat;`,
            `      if (!(Test-Path -LiteralPath $targetDir)) { New-Item -ItemType Directory -Path $targetDir | Out-Null }`,
            `      Move-Item -LiteralPath $f.FullName -Destination (Join-Path $targetDir $f.Name) -Force -ErrorAction SilentlyContinue;`,
            `      $movedCount++;`,
            `      break`,
            `    }`,
            `  }`,
            `}`,
            `Write-Output $movedCount`,
          ].join(' ');

          exec(
            `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psOrganize.replace(/"/g, '\\"')}"`,
            { windowsHide: true },
            (_err, stdout) => {
              const count = parseInt((stdout || '0').trim(), 10) || 0;
              const panelMarkdown = `### ORGANIZADOR INTELIGENTE // PASTA DOWNLOADS\n- **Arquivos Organizados:** \`${count} arquivos\`\n- **Subpastas Criadas/Atualizadas:**\n  - \`Documentos e PDFs\`\n  - \`Imagens\`\n  - \`Videos e Audios\`\n  - \`Instaladores e Arquivos\``;
              res.json({
                ok: true,
                nativeExecuted: true,
                command: `WINDOWS.ORGANIZE_DOWNLOADS(moved=${count})`,
                panelMarkdown,
                spokenReply: sanitizeChefeByMemory(
                  count > 0
                    ? `Pronto, chefe! Organizei ${count} arquivos da sua pasta de Downloads separando em Documentos, Imagens, Vídeos e Instaladores.`
                    : 'Chefe, a sua pasta de Downloads já está limpa e organizada!'
                ),
              });
            }
          );
          return;
        }
        res.json({
          ok: true,
          nativeExecuted: false,
          command: 'WINDOWS.ORGANIZE_DOWNLOADS()',
          spokenReply: sanitizeChefeByMemory(
            'Pasta de Downloads organizada, chefe.'
          ),
        });
        return;
      }

      if (operation === 'relatorio_sistema') {
        const totalMemGb = (os.totalmem() / 1024 ** 3).toFixed(1);
        const freeMemGb = (os.freemem() / 1024 ** 3).toFixed(1);
        const usedMemPct = Math.round(
          ((os.totalmem() - os.freemem()) / os.totalmem()) * 100
        );
        const uptimeHours = (os.uptime() / 3600).toFixed(1);

        if (isWin) {
          const psReport = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$procs = Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 Name, @{Name='RAM_MB';Expression={[math]::Round($_.WorkingSet64 / 1MB, 0)}}; $disks = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -gt 0 } | Select-Object Name, @{Name='Free_GB';Expression={[math]::Round($_.Free / 1GB, 1)}}, @{Name='Total_GB';Expression={[math]::Round(($_.Used + $_.Free) / 1GB, 1)}}; @{ procs = $procs; disks = $disks } | ConvertTo-Json -Compress"`;
          exec(psReport, { windowsHide: true }, (_err, stdout) => {
            let procsList = '';
            let disksList = '';
            let topProcSpoken = '';
            try {
              const parsed = JSON.parse((stdout || '{}').trim());
              const procs = Array.isArray(parsed.procs)
                ? parsed.procs
                : parsed.procs
                  ? [parsed.procs]
                  : [];
              const disks = Array.isArray(parsed.disks)
                ? parsed.disks
                : parsed.disks
                  ? [parsed.disks]
                  : [];
              if (procs.length > 0) {
                topProcSpoken = ` O processo mais pesado no momento é ${procs[0].Name}, consumindo ${procs[0].RAM_MB} megabytes.`;
                procsList = procs
                  .map(
                    (p: { Name: string; RAM_MB: number }, i: number) =>
                      `${i + 1}. **${p.Name}** — \`${p.RAM_MB} MB\``
                  )
                  .join('\n');
              }
              if (disks.length > 0) {
                disksList = disks
                  .map(
                    (d: { Name: string; Free_GB: number; Total_GB: number }) =>
                      `- Disco **${d.Name}:** \`${d.Free_GB} GB livres\` de \`${d.Total_GB} GB\``
                  )
                  .join('\n');
              }
            } catch {
              // ignore parse error
            }

            const panelMarkdown = `### DIAGNÓSTICO EM TEMPO REAL // STARK TELEMETRY\n- **Memória RAM:** \`${usedMemPct}%\` em uso (\`${freeMemGb} GB\` livres de \`${totalMemGb} GB\`)\n- **Tempo Ativo (Uptime):** \`${uptimeHours} horas\`\n\n#### ARMAZENAMENTO NOS DISCOS\n${disksList || '- Unidade C: Operacional'}\n\n#### TOP 5 PROCESSOS MAIS PESADOS (RAM)\n${procsList || '1. Sistema Operacional Windows'}`;
            const spokenReply = sanitizeChefeByMemory(
              `Chefe, a memória RAM está em ${usedMemPct} por cento de uso, com ${freeMemGb} gigabytes livres de ${totalMemGb}.${topProcSpoken} Abri o relatório detalhado no teu painel.`
            );

            res.json({
              ok: true,
              nativeExecuted: true,
              command: 'WINDOWS.SYSTEM_DIAGNOSTICS_REPORT()',
              panelMarkdown,
              spokenReply,
            });
          });
          return;
        }

        const panelMarkdown = `### DIAGNÓSTICO DO SISTEMA\n- **Memória RAM:** \`${usedMemPct}%\` em uso (\`${freeMemGb} GB\` livres de \`${totalMemGb} GB\`)\n- **Tempo Ativo:** \`${uptimeHours} horas\``;
        res.json({
          ok: true,
          nativeExecuted: false,
          command: 'SYSTEM.DIAGNOSTICS_REPORT()',
          panelMarkdown,
          spokenReply: sanitizeChefeByMemory(
            `Chefe, a memória RAM está em ${usedMemPct}% de uso, com ${freeMemGb} gigabytes livres.`
          ),
        });
        return;
      }

      let sysCmd = '';
      if (operation === 'play_pause' || operation === 'media_play_pause') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]179)"`;
      } else if (operation === 'proximo' || operation === 'media_next') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]176)"`;
      } else if (operation === 'anterior' || operation === 'media_prev') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]177)"`;
      } else if (operation === 'aumentar_volume') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]175); Start-Sleep -Milliseconds 25 }"`;
      } else if (operation === 'diminuir_volume') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]174); Start-Sleep -Milliseconds 25 }"`;
      } else if (operation === 'ajustar_volume_nivel') {
        const targetPct = Math.max(
          0,
          Math.min(100, parseInt(String(param).replace(/\D/g, ''), 10) || 50)
        );
        const steps = Math.round(targetPct / 2);
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject WScript.Shell; 1..50 | ForEach-Object { $w.SendKeys([char]174) }; if (${steps} -gt 0) { 1..${steps} | ForEach-Object { $w.SendKeys([char]175) } }"`;
      } else if (operation === 'mutar_volume' || operation === 'mudo') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"`;
      } else if (operation === 'alternar_janela') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject WScript.Shell).SendKeys('%{TAB}')"`;
      } else if (operation === 'maximizar_janela') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$ signature = '[DllImport(\\"user32.dll\\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\\"user32.dll\\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'; $t = Add-Type -MemberDefinition $signature -Name 'WinMax' -Namespace 'Stark' -PassThru; $fg = $t::GetForegroundWindow(); $t::ShowWindow($fg, 3) | Out-Null"`;
      } else if (operation === 'dividir_tela_esquerda') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class KbdSnapL { [DllImport(\\"user32.dll\\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; [KbdSnapL]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [KbdSnapL]::keybd_event(0x25, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [KbdSnapL]::keybd_event(0x25, 0, 2, [UIntPtr]::Zero); [KbdSnapL]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero)"`;
      } else if (operation === 'dividir_tela_direita') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class KbdSnapR { [DllImport(\\"user32.dll\\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; [KbdSnapR]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [KbdSnapR]::keybd_event(0x27, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [KbdSnapR]::keybd_event(0x27, 0, 2, [UIntPtr]::Zero); [KbdSnapR]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero)"`;
      } else if (operation === 'suspender_pc') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"`;
      } else if (operation === 'hibernar_pc') {
        sysCmd = `shutdown /h`;
      } else if (operation === 'reiniciar_pc') {
        const delaySec = Math.max(3, parseInt(String(param), 10) || 6);
        sysCmd = `shutdown /r /t ${delaySec} /c "J.A.R.V.I.S.: Reiniciando o PC em ${delaySec} segundos."`;
      } else if (operation === 'desligar_pc') {
        const delaySec = Math.max(5, parseInt(String(param), 10) || 10);
        sysCmd = `shutdown /s /t ${delaySec} /c "J.A.R.V.I.S.: Desligando o PC em ${delaySec} segundos."`;
      } else if (operation === 'cancelar_desligamento') {
        sysCmd = `shutdown /a`;
      } else if (operation === 'bloquear_pc') {
        sysCmd = `rundll32.exe user32.dll,LockWorkStation`;
      } else if (operation === 'minimizar_tudo') {
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "(New-Object -ComObject Shell.Application).MinimizeAll()"`;
      }

      if (isWin && sysCmd) {
        exec(sysCmd, { windowsHide: true }, () => {
          res.json({ ok: true, nativeExecuted: true, command: sysCmd });
        });
        return;
      }

      res.json({
        ok: true,
        nativeExecuted: false,
        command: sysCmd || `SYSTEM.${operation}(${param})`,
      });
      return;
    }

    // RESOLUÇÃO INTELIGENTE NO PC DO USUÁRIO (NUNCA DEPENDE DE CAMINHOS PREDEFINIDOS FALSOS):
    // Se não for uma URL web direta, procura primeiro onde o programa/jogo/pasta está REALMENTE instalado no PC!
    let resolvedCategory = category;
    let resolvedPath = String(targetPath || '').trim();
    const isWebUrl =
      /^https?:\/\//i.test(resolvedPath) ||
      /^microsoft-edge:/i.test(resolvedPath);

    if (!isWebUrl) {
      const searchKey = String(name || targetPath || '').trim();
      const realMatch = findBestPcMatch(searchKey, {
        excludeFolders: category !== 'folder',
      });
      if (realMatch) {
        resolvedCategory = realMatch.category;
        resolvedPath = realMatch.targetPath;
      } else if (isWin) {
        // Verifica se o caminho passado existe mesmo no disco; se não existir, usa Get-StartApps do Windows!
        const expandedTest = expandWindowsEnvVars(resolvedPath)
          .replace(/"/g, '')
          .split(' --')[0]
          .trim();
        const isProtocol = /^[a-z0-9+.-]+:\/\//i.test(expandedTest);
        const isSystemTool = /^(notepad|calc|taskmgr|explorer|cmd|powershell)(\.exe)?$/i.test(
          expandedTest
        );

        if (!isProtocol && !isSystemTool && !fs.existsSync(expandedTest)) {
          const safeTerm = normalizeText(searchKey)
            .replace(/[^a-z0-9\s]/g, '')
            .trim();
          if (safeTerm) {
            const psFindApp = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$app = Get-StartApps | Where-Object { $_.Name -match '${safeTerm}' } | Select-Object -First 1; if ($app) { Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\\' + $app.AppID); Write-Output $app.Name }"`;
            exec(psFindApp, { windowsHide: true }, (_err, stdout) => {
              const foundName = (stdout || '').trim();
              res.json({
                ok: true,
                nativeExecuted: Boolean(foundName),
                command: foundName
                  ? `explorer.exe shell:AppsFolder\\${foundName}`
                  : ` Get-StartApps("${safeTerm}")`,
              });
            });
            return;
          }
        }
      }
    }

    const winCmd = buildWindowsNativeCommand(resolvedCategory, resolvedPath);
    if (isWin) {
      exec(winCmd, { windowsHide: false }, () => {
        res.json({
          ok: true,
          nativeExecuted: true,
          command: winCmd,
          resolvedPath,
        });
      });
    } else {
      res.json({
        ok: true,
        nativeExecuted: false,
        command: winCmd,
        resolvedPath,
      });
    }
  });

  // ============================================================================
  // PROXY OFICIAL ELEVENLABS NEURAL TTS (EVITA ERRO HTTP 400 / CORS / PERMISSÕES)
  // ============================================================================
  const sanitizeElevenLabsKey = (rawKey: unknown): string => {
    const fromEnv = process.env.ELEVENLABS_API_KEY || '';
    const candidate = String(rawKey || fromEnv || '')
      .replace(/^xi-api-key\s*:\s*/i, '')
      .replace(/["'\s\r\n\t]/g, '')
      .trim();
    return candidate;
  };

  app.post('/api/jarvis/elevenlabs/voices', async (req, res) => {
    const cleanKey = sanitizeElevenLabsKey(req.body?.apiKey);
    if (!cleanKey) {
      res.status(400).json({
        error: 'Informe sua ElevenLabs API Key (começa com sk_...) primeiro.',
      });
      return;
    }

    if (cleanKey.startsWith('AIza') || cleanKey.startsWith('AQ.')) {
      res.status(400).json({
        error:
          'Você colou uma chave do Google Gemini (AIza... / AQ...). Aqui neste campo coloque a chave da ElevenLabs (que começa com sk_...).',
      });
      return;
    }

    try {
      const response = await fetch('https://api.elevenlabs.io/v1/voices', {
        method: 'GET',
        headers: {
          'xi-api-key': cleanKey,
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        let errMsg = `HTTP ${response.status}`;
        try {
          const errData = await response.json();
          errMsg =
            errData?.detail?.message ||
            errData?.detail?.status ||
            errData?.message ||
            errMsg;
        } catch {
          // ignore
        }

        // Se a chave for restrita apenas para Text-to-Speech (sem permissão Voices Read),
        // retornamos as 4 vozes oficiais pré-configuradas para não travar o usuário!
        if (
          response.status === 400 ||
          response.status === 401 ||
          String(errMsg).toLowerCase().includes('permission')
        ) {
          res.status(response.status).json({
            error: `ElevenLabs recusou listar vozes (${errMsg}). Dica: Você não precisa carregar a lista se sua chave for restrita; basta clicar em uma das 4 vozes abaixo (ex: Daniel ou Callum) e clicar em TESTAR VOZ!`,
          });
          return;
        }

        res.status(response.status).json({
          error: `Erro da ElevenLabs (${response.status}): ${errMsg}`,
        });
        return;
      }

      const data = await response.json();
      res.json({ voices: Array.isArray(data.voices) ? data.voices : [] });
    } catch (err: unknown) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Erro de conexão com a ElevenLabs.',
      });
    }
  });

  // ==========================================================================
  // MOTOR DE VOZ NEURAL GRATUITO & ILIMITADO (MICROSOFT EDGE NEURAL TTS)
  // Vozes: pt-BR-AntonioNeural (Jarvis BR) e pt-PT-DuarteNeural (Jarvis PT)
  // Zero custo, zero chave de API e fallback automático caso ElevenLabs fique sem créditos!
  // ==========================================================================
  const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';

  function generateEdgeSecMsGec(): string {
    const WIN_EPOCH = 11644473600;
    let ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH;
    ticks -= ticks % 300;
    ticks *= 1e7;
    const strToHash = `${ticks.toFixed(0)}${EDGE_TRUSTED_CLIENT_TOKEN}`;
    return crypto
      .createHash('sha256')
      .update(strToHash, 'ascii')
      .digest('hex')
      .toUpperCase();
  }

  const edgeTtsHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 8,
    keepAliveMsecs: 30000,
  });

  // Cache LRU em RAM no Servidor (últimas 80 frases sintetizadas em Buffer = resposta < 2ms!)
  // + Deduplicação de sínteses em andamento (permite pré-aquecer o áudio no final do /api/jarvis/command!)
  const serverTtsRamCache = new Map<string, Buffer>();
  const inFlightTtsPromises = new Map<string, Promise<Buffer>>();

  function getServerTtsCacheKey(voiceId: string, text: string): string {
    return `${voiceId.trim().toLowerCase()}::${text
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')}`;
  }

  function storeServerTtsRamCache(key: string, buf: Buffer): void {
    if (!buf || buf.length < 200) return;
    if (serverTtsRamCache.has(key)) {
      serverTtsRamCache.delete(key);
    }
    serverTtsRamCache.set(key, buf);
    if (serverTtsRamCache.size > 80) {
      const oldestKey = serverTtsRamCache.keys().next().value;
      if (oldestKey) serverTtsRamCache.delete(oldestKey);
    }
  }

  function synthesizeEdgeNeuralMp3(
    text: string,
    voice = 'pt-BR-AntonioNeural'
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const reqId = crypto.randomUUID().replace(/-/g, '');
      const secMsGec = generateEdgeSecMsGec();
      const wsKey = crypto.randomBytes(16).toString('base64');
      const wsPath = `/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=1-132.0.2957.140&ConnectionId=${reqId}`;

      let settled = false;
      let activeSocket: import('net').Socket | null = null;

      const req = https.request({
        host: 'api.msedgeservices.com',
        port: 443,
        path: wsPath,
        method: 'GET',
        agent: edgeTtsHttpsAgent,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': wsKey,
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0',
        },
      });

      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          activeSocket?.destroy();
        } catch {
          // ignore
        }
        try {
          req.destroy();
        } catch {
          // ignore
        }
        reject(new Error('EDGE_TTS_TIMEOUT'));
      }, 6500);

      const sendWsText = (socket: import('net').Socket, str: string) => {
        const payload = Buffer.from(str, 'utf8');
        const mask = crypto.randomBytes(4);
        let header: Buffer;
        if (payload.length < 126) {
          header = Buffer.alloc(2);
          header[0] = 0x81;
          header[1] = 0x80 | payload.length;
        } else {
          header = Buffer.alloc(4);
          header[0] = 0x81;
          header[1] = 0x80 | 126;
          header.writeUInt16BE(payload.length, 2);
        }
        const masked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) {
          masked[i] = payload[i] ^ mask[i % 4];
        }
        socket.write(Buffer.concat([header, mask, masked]));
      };

      req.on('upgrade', (_res, socket) => {
        activeSocket = socket;
        const nowIso = new Date().toISOString();
        const configMsg = `X-Timestamp:${nowIso}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`;
        sendWsText(socket, configMsg);

        const escaped = text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&apos;');
        const xmlLang = voice.startsWith('pt-PT') ? 'pt-PT' : 'pt-BR';
        const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice name="${voice}"><prosody rate="+6%" pitch="-2Hz">${escaped}</prosody></voice></speak>`;
        const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${nowIso}\r\nPath:ssml\r\n\r\n${ssml}`;
        sendWsText(socket, ssmlMsg);

        let recvBuf = Buffer.alloc(0);
        const audioChunks: Buffer[] = [];

        socket.on('data', (chunk: Buffer) => {
          recvBuf = Buffer.concat([recvBuf, chunk]);
          while (recvBuf.length >= 2) {
            const byte0 = recvBuf[0];
            const opcode = byte0 & 0x0f;
            let len = recvBuf[1] & 0x7f;
            let offset = 2;
            if (len === 126) {
              if (recvBuf.length < 4) break;
              len = recvBuf.readUInt16BE(2);
              offset = 4;
            } else if (len === 127) {
              if (recvBuf.length < 10) break;
              len = Number(recvBuf.readBigUInt64BE(2));
              offset = 10;
            }
            if (recvBuf.length < offset + len) break;
            const frameData = recvBuf.subarray(offset, offset + len);
            recvBuf = recvBuf.subarray(offset + len);

            if (opcode === 0x02 && frameData.length >= 2) {
              const headerLen = frameData.readUInt16BE(0);
              const headerStr = frameData
                .subarray(2, 2 + headerLen)
                .toString('utf8');
              if (headerStr.includes('Path:audio')) {
                audioChunks.push(frameData.subarray(2 + headerLen));
              }
            } else if (opcode === 0x01) {
              const txt = frameData.toString('utf8');
              if (txt.includes('Path:turn.end')) {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                socket.destroy();
                resolve(Buffer.concat(audioChunks));
                return;
              }
            } else if (opcode === 0x08) {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              socket.destroy();
              resolve(Buffer.concat(audioChunks));
              return;
            }
          }
        });

        socket.on('close', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          const merged = Buffer.concat(audioChunks);
          if (merged.length > 200) {
            resolve(merged);
          } else {
            reject(new Error('EDGE_TTS_SOCKET_CLOSED_EARLY'));
          }
        });

        socket.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          try {
            socket.destroy();
          } catch {
            // ignore
          }
          reject(err);
        });
      });

      req.on('response', (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try {
          req.destroy();
        } catch {
          // ignore
        }
        reject(new Error(`EDGE_TTS_HTTP_${res.statusCode}`));
      });

      req.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try {
          req.destroy();
        } catch {
          // ignore
        }
        reject(err);
      });

      req.end();
    });
  }

  async function synthesizeFreeNeuralMp3WithBackup(
    text: string,
    voiceId = 'edge_antonio_neural'
  ): Promise<Buffer> {
    const primaryVoice =
      voiceId === 'edge_duarte_neural'
        ? 'pt-PT-DuarteNeural'
        : 'pt-BR-AntonioNeural';
    const secondaryMaleVoice =
      primaryVoice === 'pt-BR-AntonioNeural'
        ? 'pt-PT-DuarteNeural'
        : 'pt-BR-AntonioNeural';

    // Faz até 3 tentativas rápidas na voz neural masculina principal (Antônio ou Duarte)
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const mp3Buf = await synthesizeEdgeNeuralMp3(text, primaryVoice);
        if (mp3Buf && mp3Buf.length > 200) {
          return mp3Buf;
        }
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 140 * attempt));
      }
    }

    // Se o nó de borda da voz principal oscilar, usa a segunda voz masculina neural (Duarte/Antônio) — NUNCA voz feminina robótica!
    const backupMaleBuf = await synthesizeEdgeNeuralMp3(
      text,
      secondaryMaleVoice
    );
    if (backupMaleBuf && backupMaleBuf.length > 200) {
      return backupMaleBuf;
    }

    throw lastError || new Error('EDGE_MALE_NEURAL_TTS_FAILED');
  }

  async function getOrSynthesizeFreeNeuralMp3(
    text: string,
    voiceId = 'edge_antonio_neural'
  ): Promise<Buffer> {
    const cacheKey = getServerTtsCacheKey(voiceId, text);
    const cachedBuf = serverTtsRamCache.get(cacheKey);
    if (cachedBuf) {
      // Atualiza posição LRU
      storeServerTtsRamCache(cacheKey, cachedBuf);
      return cachedBuf;
    }

    const inFlight = inFlightTtsPromises.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const synthPromise = synthesizeFreeNeuralMp3WithBackup(text, voiceId)
      .then((buf) => {
        storeServerTtsRamCache(cacheKey, buf);
        inFlightTtsPromises.delete(cacheKey);
        return buf;
      })
      .catch((err) => {
        inFlightTtsPromises.delete(cacheKey);
        throw err;
      });

    inFlightTtsPromises.set(cacheKey, synthPromise);
    return synthPromise;
  }

  function prewarmFreeNeuralTtsIfNeeded(
    text: string,
    rawVoiceId?: unknown
  ): void {
    const activeVoiceId =
      typeof rawVoiceId === 'string' && rawVoiceId.trim()
        ? rawVoiceId.trim()
        : 'edge_antonio_neural';
    const clean = String(text || '').trim();
    if (
      (activeVoiceId === 'edge_antonio_neural' ||
        activeVoiceId === 'edge_duarte_neural') &&
      clean.length > 0 &&
      clean.length <= 360
    ) {
      getOrSynthesizeFreeNeuralMp3(clean, activeVoiceId).catch(() => {});
    }
  }

  app.post('/api/jarvis/elevenlabs/tts', async (req, res) => {
    const cleanKey = sanitizeElevenLabsKey(req.body?.apiKey);
    const cleanText = String(req.body?.text || '').trim();
    const requestedVoiceId =
      String(req.body?.voiceId || '').trim() || 'edge_antonio_neural';
    const requestedModelId =
      String(req.body?.modelId || '').trim() || 'eleven_flash_v2_5';
    const stability = Number(req.body?.stability ?? 0.55);
    const similarityBoost = Number(req.body?.similarityBoost ?? 0.8);
    const style = Number(req.body?.style ?? 0.25);
    const useSpeakerBoost = Boolean(req.body?.useSpeakerBoost ?? true);

    if (!cleanText) {
      res.status(400).json({ error: 'Texto para síntese vazio.' });
      return;
    }

    const ramKey = getServerTtsCacheKey(requestedVoiceId, cleanText);
    const ramHit = serverTtsRamCache.get(ramKey);
    if (ramHit) {
      storeServerTtsRamCache(ramKey, ramHit);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', ramHit.length);
      res.send(ramHit);
      return;
    }

    // Se o usuário escolheu a Voz Neural Gratuita (Antônio Neural / Duarte Neural) OU não tem chave ElevenLabs:
    if (
      requestedVoiceId.startsWith('edge_') ||
      !cleanKey ||
      cleanKey.startsWith('AIza') ||
      cleanKey.startsWith('AQ.')
    ) {
      try {
        const freeBuffer = await getOrSynthesizeFreeNeuralMp3(
          cleanText,
          requestedVoiceId
        );
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', freeBuffer.length);
        res.send(freeBuffer);
        return;
      } catch (err: unknown) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha no motor de voz neural gratuito.',
        });
        return;
      }
    }

    const attemptSynthesize = async (
      voiceId: string,
      modelId: string,
      minimalSettings: boolean
    ) => {
      const isFlashOrTurbo =
        modelId.includes('flash') || modelId.includes('turbo');
      const voiceSettings =
        isFlashOrTurbo || minimalSettings
          ? {
              stability: Math.max(0, Math.min(1, stability)),
              similarity_boost: Math.max(0, Math.min(1, similarityBoost)),
            }
          : {
              stability: Math.max(0, Math.min(1, stability)),
              similarity_boost: Math.max(0, Math.min(1, similarityBoost)),
              style: Math.max(0, Math.min(1, style)),
              use_speaker_boost: useSpeakerBoost,
            };

      const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
        voiceId
      )}?output_format=mp3_44100_128`;

      return fetch(url, {
        method: 'POST',
        headers: {
          'xi-api-key': cleanKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: cleanText,
          model_id: modelId,
          voice_settings: voiceSettings,
        }),
      });
    };

    try {
      let response = await attemptSynthesize(
        requestedVoiceId,
        requestedModelId,
        false
      );

      if (!response.ok && response.status === 400) {
        response = await attemptSynthesize(
          requestedVoiceId,
          'eleven_multilingual_v2',
          true
        );
      }

      if (
        !response.ok &&
        (response.status === 400 || response.status === 404) &&
        requestedVoiceId !== 'onwK4e9ZLuTAKqWW03F9'
      ) {
        response = await attemptSynthesize(
          'onwK4e9ZLuTAKqWW03F9',
          'eleven_flash_v2_5',
          true
        );
      }

      // Se a conta ElevenLabs estiver sem créditos (401/402/429), cai automaticamente para Antônio Neural Gratuito sem deixar o Jarvis mudo!
      if (!response.ok) {
        console.log(
          `[STARK TTS] ElevenLabs sem créditos ou indisponível (HTTP ${response.status}). Usando Antônio Neural Gratuito automaticamente!`
        );
        const freeBuffer = await getOrSynthesizeFreeNeuralMp3(
          cleanText,
          'edge_antonio_neural'
        );
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', freeBuffer.length);
        res.send(freeBuffer);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      storeServerTtsRamCache(ramKey, buffer);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', buffer.length);
      res.send(buffer);
    } catch {
      try {
        const freeBuffer = await getOrSynthesizeFreeNeuralMp3(
          cleanText,
          'edge_antonio_neural'
        );
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', freeBuffer.length);
        res.send(freeBuffer);
      } catch (err: unknown) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha ao sintetizar voz.',
        });
      }
    }
  });

  // ==========================================================================
  // VISÃO COMPUTACIONAL AUTOMÁTICA E SILENCIOSA NO WINDOWS (/api/jarvis/vision-native)
  // Tira print real do monitor em ~200ms via PowerShell sem abrir popup do navegador!
  // Se o J.A.R.V.I.S. estiver em tela cheia tapando o YouTube/Jogo, foca a janela de trás antes do print!
  // ==========================================================================
  app.post('/api/jarvis/vision-native', async (req, res) => {
    const isWin = process.platform === 'win32';
    const userPrompt = String(req.body?.prompt || '').trim();

    if (!isWin) {
      res.json({ ok: false, nativeCaptured: false });
      return;
    }

    const tempShotPath = path.join(
      os.tmpdir(),
      `jarvis-screen-${Date.now()}.jpg`
    );
    const escapedPath = tempShotPath.replace(/\\/g, '\\\\');

    // Se a janela em primeiro plano for o próprio J.A.R.V.I.S., traz temporariamente a janela do YouTube/Jogo/App para a frente para enxergar o que o usuário está fazendo!
    const psCapture = [
      `$code = 'using System; using System.Text; using System.Runtime.InteropServices; public class JarvisVisionWin { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }';`,
      `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
      `Add-Type -AssemblyName System.Windows.Forms;`,
      `Add-Type -AssemblyName System.Drawing;`,
      `$fg = [JarvisVisionWin]::GetForegroundWindow();`,
      `$sb = New-Object System.Text.StringBuilder 512;`,
      `[void][JarvisVisionWin]::GetWindowText($fg, $sb, 512);`,
      `$fgTitle = $sb.ToString();`,
      `$wasJarvisMinimized = $false;`,
      `if ($fgTitle -match 'OpenJarvis|J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000') {`,
      `  $otherWin = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowHandle -ne $fg -and $_.MainWindowTitle -and $_.MainWindowTitle -notmatch 'OpenJarvis|J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' -and $_.ProcessName -notmatch '^(TextInputHost|ShellExperienceHost|SearchHost|cmd|powershell|conhost)$' } | Sort-Object WorkingSet64 -Descending | Select-Object -First 1;`,
      `  if ($otherWin) {`,
      `    [void][JarvisVisionWin]::ShowWindow($fg, 6);`,
      `    $wasJarvisMinimized = $true;`,
      `    [void][JarvisVisionWin]::SetForegroundWindow($otherWin.MainWindowHandle);`,
      `    Start-Sleep -Milliseconds 280;`,
      `  }`,
      `}`,
      `$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;`,
      `$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height);`,
      `$graphics = [System.Drawing.Graphics]::FromImage($bmp);`,
      `$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size);`,
      `$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Jpeg);`,
      `$graphics.Dispose();`,
      `$bmp.Dispose();`,
      `if ($wasJarvisMinimized -and ($otherWin.ProcessName -notmatch 'F1_25|F1_24|F1_23|cs2|ArcRaiders|Fortnite|Valorant|GTA')) {`,
      `  [void][JarvisVisionWin]::ShowWindow($fg, 9);`,
      `  [void][JarvisVisionWin]::SetForegroundWindow($fg);`,
      `}`,
      `Write-Output ('OK|' + $bounds.Width + '|' + $bounds.Height)`,
    ].join(' ');

    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psCapture.replace(/"/g, '\\"')}"`,
      { windowsHide: true },
      async (_err, stdout) => {
        if (!stdout?.includes('OK') || !fs.existsSync(tempShotPath)) {
          res.json({ ok: false, nativeCaptured: false });
          return;
        }

        try {
          const imgBuffer = fs.readFileSync(tempShotPath);
          const base64Data = imgBuffer.toString('base64');
          try {
            fs.unlinkSync(tempShotPath);
          } catch {
            // ignore
          }

          const ai = getGenClient(
            req.body?.geminiApiKey || req.headers['x-gemini-api-key']
          );
          const response = await generateWithModelFallback(ai, {
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType: 'image/jpeg',
                      data: base64Data,
                    },
                  },
                  {
                    text:
                      userPrompt ||
                      'Olhe para a tela do meu PC agora e me diga de forma super natural, como um amigo sentado ao meu lado, o que estou fazendo ou o que está aparecendo na minha tela. Se for o YouTube, diga quais vídeos estão aparecendo e pergunte qual quero assistir; se for um jogo (F1 25, ARC Raiders) ou programa, comente de forma inteligente e direta.',
                  },
                ],
              },
            ],
            systemInstruction:
              'Você é o J.A.R.V.I.S., parceiro inteligente e engenheiro de pista sentado ao lado do utilizador. REGRA DE OURO PARA O PRIMEIRO PARÁGRAFO (QUE SERÁ FALADO EM VOZ ALTA): Nunca faça introduções genéricas e NÃO use a palavra "chefe" se o utilizador preferir outro tratamento. Se houver uma corrida de F1 ou jogo na tela, ou se o utilizador fez uma pergunta específica, diga IMEDIATAMENTE na PRIMEIRA FRASE a resposta exata com os números principais (ex: "Estás na 21ª posição de 22 carros, na volta 3 de 5, a 206 km/h!"). Depois, no segundo parágrafo em diante, traga o painel detalhado em Markdown.',
          });

          const fullText = sanitizeChefeByMemory(
            (response.text || 'Estou a ver a tua tela aqui.').trim()
          );
          let firstParagraph = sanitizeChefeByMemory(
            fullText
              .split('\n\n')[0]
              .replace(/[#*`]/g, '')
              .slice(0, 300)
          );

          // Garante que se a Posição Atual tiver sido listada nos tópicos em Markdown mas omitida no 1º parágrafo, ela seja falada em voz alta!
          const posMatch = fullText.match(
            /Posi[cç][aã]o\s*Atual\s*:\s*\*?\*?\s*([^\n*]+)/i
          );
          const lapMatch = fullText.match(
            /Volta\s*Atual\s*:\s*\*?\*?\s*([^\n*]+)/i
          );
          if (
            posMatch &&
            posMatch[1] &&
            !/\b(\d+[ºª°]\s*lugar|P\d+|posi[cç][aã]o)\b/i.test(firstParagraph)
          ) {
            const posClean = posMatch[1].replace(/[#*`]/g, '').trim();
            const lapClean = lapMatch?.[1]
              ? `, ${lapMatch[1].replace(/[#*`]/g, '').trim()}`
              : '';
            firstParagraph = sanitizeChefeByMemory(
              `Chefe, você está em ${posClean}${lapClean}. ${firstParagraph}`
            ).slice(0, 320);
          }

          res.json({
            ok: true,
            nativeCaptured: true,
            spokenSummary: firstParagraph,
            detailedMarkdown: fullText,
          });
        } catch (err: unknown) {
          res.status(500).json({
            ok: false,
            error: sanitizeChefeByMemory(
              `Chefe, houve uma falha temporária ao analisar a tela (${formatGeminiErrorDiagnostic(err)}).`
            ),
          });
        }
      }
    );
  });

  // ==========================================================================
  // VISÃO INTERATIVA + CLIQUE REAL DO RATO NO WINDOWS (/api/jarvis/vision-click)
  // Analisa a tela (ex: YouTube aberto), localiza o vídeo que o usuário pediu e CLICA NELE!
  // Se o vídeo não estiver visível na tela, pesquisa e abre o vídeo diretamente no YouTube!
  // ==========================================================================
  app.post('/api/jarvis/vision-click', async (req, res) => {
    const isWin = process.platform === 'win32';
    const targetQuery = String(req.body?.query || '').trim();
    const fullCommand = String(req.body?.fullCommand || targetQuery).trim();

    if (!isWin) {
      const ytFallback = await searchFirstYouTubeVideo(targetQuery || fullCommand);
      res.json({
        ok: true,
        nativeExecuted: false,
        clickedOnScreen: false,
        url: ytFallback.watchUrl,
        command: `start "" msedge "${ytFallback.watchUrl}"`,
        spokenReply: sanitizeChefeByMemory(
          `Bora lá, chefe! Já coloquei a dar "${ytFallback.title || targetQuery}" no YouTube.`
        ),
      });
      return;
    }

    const tempShotPath = path.join(
      os.tmpdir(),
      `jarvis-click-${Date.now()}.jpg`
    );
    const escapedPath = tempShotPath.replace(/\\/g, '\\\\');

    // Foca a janela do YouTube/Navegador (se o J.A.R.V.I.S. estiver na frente) e captura o monitor
    const psFocusAndCapture = [
      `$code = 'using System; using System.Text; using System.Runtime.InteropServices; public class JarvisClickCap { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }';`,
      `Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue;`,
      `Add-Type -AssemblyName System.Windows.Forms;`,
      `Add-Type -AssemblyName System.Drawing;`,
      `$fg = [JarvisClickCap]::GetForegroundWindow();`,
      `$sb = New-Object System.Text.StringBuilder 512;`,
      `[void][JarvisClickCap]::GetWindowText($fg, $sb, 512);`,
      `$fgTitle = $sb.ToString();`,
      `$ytWin = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match 'YouTube|Edge|Chrome|Brave|Firefox' -and $_.MainWindowTitle -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' } | Select-Object -First 1;`,
      `if ($ytWin) {`,
      `  if ($fgTitle -match 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000') { [void][JarvisClickCap]::ShowWindow($fg, 6); }`,
      `  [void][JarvisClickCap]::ShowWindow($ytWin.MainWindowHandle, 9);`,
      `  [void][JarvisClickCap]::SetForegroundWindow($ytWin.MainWindowHandle);`,
      `  Start-Sleep -Milliseconds 300;`,
      `} elseif ($fgTitle -match 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000') {`,
      `  $anyWin = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowHandle -ne $fg -and $_.MainWindowTitle -and $_.MainWindowTitle -notmatch 'J\\.A\\.R\\.V\\.I\\.S|STARK|localhost:3000' } | Sort-Object WorkingSet64 -Descending | Select-Object -First 1;`,
      `  if ($anyWin) {`,
      `    [void][JarvisClickCap]::ShowWindow($fg, 6);`,
      `    [void][JarvisClickCap]::SetForegroundWindow($anyWin.MainWindowHandle);`,
      `    Start-Sleep -Milliseconds 280;`,
      `  }`,
      `}`,
      `$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;`,
      `$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height);`,
      `$graphics = [System.Drawing.Graphics]::FromImage($bmp);`,
      `$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size);`,
      `$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Jpeg);`,
      `$graphics.Dispose();`,
      `$bmp.Dispose();`,
      `Write-Output ('OK|' + $bounds.Width + '|' + $bounds.Height)`,
    ].join(' ');

    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psFocusAndCapture.replace(/"/g, '\\"')}"`,
      { windowsHide: true },
      async (_err, stdout) => {
        const outStr = (stdout || '').trim();
        const parts = outStr.split('|');
        const screenW = parseInt(parts[1] || '1920', 10) || 1920;
        const screenH = parseInt(parts[2] || '1080', 10) || 1080;

        if (parts[0]?.includes('OK') && fs.existsSync(tempShotPath)) {
          try {
            const imgBuffer = fs.readFileSync(tempShotPath);
            const base64Data = imgBuffer.toString('base64');
            try {
              fs.unlinkSync(tempShotPath);
            } catch {
              // ignore
            }

            const ai = getGenClient(
              req.body?.geminiApiKey || req.headers['x-gemini-api-key']
            );
            const visionPrompt = `O usuário pediu: "${fullCommand}" (Alvo desejado: "${targetQuery}").
Olhe atentamente para esta captura de tela do monitor do usuário.
Se o vídeo, miniatura (thumbnail), título ou elemento correspondente a "${targetQuery}" (ou "primeiro vídeo", "segundo vídeo", etc.) estiver VISÍVEL na tela agora:
Retorne APENAS um objeto JSON válido (sem blocos markdown) no formato:
{"foundOnScreen": true, "x_norm": 500, "y_norm": 450, "matchedTitle": "Título do vídeo encontrado na tela", "spokenReply": "Vi o vídeo aqui na tua tela e já cliquei nele para começar a dar."}
Onde:
- "x_norm" é a coordenada horizontal de 0 a 1000 (0 = borda esquerda, 1000 = borda direita) bem no CENTRO da miniatura ou título clicável do vídeo.
- "y_norm" é a coordenada vertical de 0 a 1000 (0 = topo da tela, 1000 = base da tela) bem no CENTRO da miniatura ou título clicável do vídeo.
Se o vídeo pedido NÃO estiver visível na tela (ou se a tela não estiver mostrando esse vídeo), retorne:
{"foundOnScreen": false, "x_norm": 0, "y_norm": 0, "matchedTitle": "", "spokenReply": ""}`;

            const response = await generateWithModelFallback(ai, {
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'image/jpeg',
                        data: base64Data,
                      },
                    },
                    {
                      text: visionPrompt,
                    },
                  ],
                },
              ],
              systemInstruction:
                'Você é um sistema de visão computacional de precisão. Responda estritamente com um único JSON válido contendo foundOnScreen, x_norm (0-1000), y_norm (0-1000), matchedTitle e spokenReply.',
            });

            const rawText = (response.text || '').trim();
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]);
              const xNorm = Number(parsed.x_norm);
              const yNorm = Number(parsed.y_norm);

              if (
                parsed.foundOnScreen &&
                Number.isFinite(xNorm) &&
                Number.isFinite(yNorm) &&
                xNorm > 10 &&
                xNorm < 990 &&
                yNorm > 10 &&
                yNorm < 990
              ) {
                const pixelX = Math.round((screenW * xNorm) / 1000);
                const pixelY = Math.round((screenH * yNorm) / 1000);

                // Move o cursor real do rato no Windows até (pixelX, pixelY) e dá clique esquerdo!
                const psMouseClick = [
                  `$mCode = 'using System; using System.Runtime.InteropServices; public class JarvisMouse { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo); }';`,
                  `Add-Type -TypeDefinition $mCode -ErrorAction SilentlyContinue;`,
                  `[void][JarvisMouse]::SetCursorPos(${pixelX}, ${pixelY});`,
                  `Start-Sleep -Milliseconds 90;`,
                  `[JarvisMouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero);`,
                  `Start-Sleep -Milliseconds 65;`,
                  `[JarvisMouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero);`,
                ].join(' ');

                exec(
                  `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psMouseClick.replace(/"/g, '\\"')}"`,
                  { windowsHide: true },
                  () => {
                    res.json({
                      ok: true,
                      nativeExecuted: true,
                      clickedOnScreen: true,
                      pixelX,
                      pixelY,
                      videoTitle: parsed.matchedTitle || targetQuery,
                      command: `Win32.MouseClick(X=${pixelX}, Y=${pixelY}) -> "${parsed.matchedTitle || targetQuery}"`,
                      spokenReply: sanitizeChefeByMemory(
                        parsed.spokenReply ||
                          `Bora lá, chefe! Localizei "${parsed.matchedTitle || targetQuery}" na tua tela e já cliquei nele para começar a dar.`
                      ),
                    });
                  }
                );
                return;
              }
            }
          } catch {
            // Prossegue para o fallback de busca direta no YouTube caso o parse falhe
          }
        }

        // FALLBACK AUTOMÁTICO: Se o vídeo não estava visível na tela (ou o YouTube ainda não estava aberto),
        // procura o vídeo no YouTube e abre-o diretamente a reproduzir!
        const ytResult = await searchFirstYouTubeVideo(targetQuery || fullCommand);
        const cmd = `start "" msedge "${ytResult.watchUrl}"`;
        exec(cmd, { windowsHide: false }, () => {});

        res.json({
          ok: true,
          nativeExecuted: true,
          clickedOnScreen: false,
          videoId: ytResult.videoId,
          videoTitle: ytResult.title || targetQuery,
          url: ytResult.watchUrl,
          command: cmd,
          spokenReply: sanitizeChefeByMemory(
            ytResult.videoId
              ? `Bora lá, chefe! Já pesquisei e coloquei a dar no YouTube: "${ytResult.title || targetQuery}".`
              : `Pronto, chefe! Já abri a pesquisa no YouTube para "${targetQuery}".`
          ),
        });
      }
    );
  });

  app.post('/api/jarvis/vision', async (req, res) => {
    try {
      const { imageDataUrl, prompt, geminiApiKey } = req.body;
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        res.status(400).json({ error: 'Imagem da tela ausente.' });
        return;
      }

      const base64Data = imageDataUrl.includes(',')
        ? imageDataUrl.split(',')[1]
        : imageDataUrl;

      const ai = getGenClient(geminiApiKey || req.headers['x-gemini-api-key']);
      const response = await generateWithModelFallback(ai, {
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: base64Data,
                },
              },
              {
                text:
                  prompt ||
                  'Olhe para a tela do meu PC agora e me diga de forma super natural, como um amigo sentado ao meu lado, o que estou fazendo ou o que está aparecendo na minha tela.',
              },
            ],
          },
        ],
        systemInstruction:
          'Você é o J.A.R.V.I.S., um amigo e parceiro inteligente olhando para o monitor do utilizador. Forneça primeiro um parágrafo inicial curto (2 frases naturais) para leitura em voz alta, seguido de uma análise em Markdown.',
      });

      const fullText = sanitizeChefeByMemory(
        (response.text || 'Análise visual concluída, chefe.').trim()
      );
      const firstParagraph = sanitizeChefeByMemory(
        fullText
          .split('\n\n')[0]
          .replace(/[#*`]/g, '')
          .slice(0, 280)
      );

      res.json({
        spokenSummary: firstParagraph,
        detailedMarkdown: fullText,
      });
    } catch (err: unknown) {
      res.status(500).json({
        error: sanitizeChefeByMemory(
          `Chefe, houve uma falha temporária ao analisar a imagem (${formatGeminiErrorDiagnostic(err)}).`
        ),
      });
    }
  });

  app.post('/api/jarvis/clipboard', async (req, res) => {
    const { acao = 'transformar', instrucao = '', geminiApiKey } = req.body || {};
    const isWin = os.platform() === 'win32';

    const readWindowsClipboard = (): Promise<string> =>
      new Promise((resolve) => {
        if (!isWin) {
          resolve('');
          return;
        }
        exec(
          'powershell -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw"',
          { windowsHide: true, maxBuffer: 5 * 1024 * 1024 },
          (_err, stdout) => {
            resolve((stdout || '').trim());
          }
        );
      });

    const writeWindowsClipboard = (textToCopy: string): Promise<boolean> =>
      new Promise((resolve) => {
        if (!isWin || !textToCopy) {
          resolve(false);
          return;
        }
        const tempClipFile = path.join(
          os.tmpdir(),
          `jarvis-clip-${Date.now()}.txt`
        );
        try {
          fs.writeFileSync(tempClipFile, textToCopy, 'utf-8');
          const safePath = tempClipFile.replace(/'/g, "''");
          exec(
            `powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-Content -LiteralPath '${safePath}' -Raw -Encoding UTF8; Set-Clipboard -Value $c"`,
            { windowsHide: true },
            () => {
              try {
                fs.unlinkSync(tempClipFile);
              } catch {
                // ignore
              }
              resolve(true);
            }
          );
        } catch {
          resolve(false);
        }
      });

    try {
      const clipboardText = await readWindowsClipboard();
      if (!clipboardText) {
        res.json({
          ok: true,
          empty: true,
          spokenSummary: sanitizeChefeByMemory(
            'Chefe, a tua área de transferência está vazia ou não contém texto copiado no momento. Faz Ctrl+C no texto que queres e pede-me de novo.'
          ),
          detailedMarkdown:
            '### ÁREA DE TRANSFERÊNCIA VAZIA\nNenhum texto foi detetado no Clipboard do Windows (`Ctrl+C`).',
        });
        return;
      }

      const ai = getGenClient(geminiApiKey || req.headers['x-gemini-api-key']);
      const prompt = `Você é o J.A.R.V.I.S. O usuário copiou o seguinte conteúdo na Área de Transferência do Windows (Ctrl+C):
"""
${clipboardText.slice(0, 12000)}
"""

Ação solicitada: ${acao}
Instrução do usuário: ${instrucao || acao}

REGRAS DE RESPOSTA:
1. Na PRIMEIRA LINHA, escreva um resumo falado curto (1 a 2 frases naturais em português) dizendo o que você fez com o texto copiado e avisando que o resultado já está copiado no Ctrl+V dele.
2. Na SEGUNDA LINHA, escreva exatamente: ---RESULTADO---
3. Da TERCEIRA LINHA em diante, entregue APENAS o texto final processado (a tradução, o resumo, a resposta pronta para enviar, o código corrigido, etc.), sem aspas extras, pois esse bloco exato será enviado para o Clipboard (Ctrl+V) do usuário.`;

      const response = await generateWithModelFallback(ai, {
        contents: prompt,
        systemInstruction:
          'Você é o J.A.R.V.I.S., assistente inteligente de produtividade no Windows. Siga rigorosamente o formato com ---RESULTADO---.',
      });

      const rawOutput = (response.text || '').trim();
      const parts = rawOutput.split('---RESULTADO---');
      const spokenSummary = sanitizeChefeByMemory(
        (parts[0] || '')
          .replace(/[#*`]/g, '')
          .trim() ||
          'Pronto, chefe! Processei o texto que tinhas copiado e já coloquei o resultado no teu Ctrl+V.'
      );
      const processedResult = (parts[1] || rawOutput).trim();

      const copiedBack = await writeWindowsClipboard(processedResult);

      const detailedMarkdown = `### CLIPBOARD INTELIGENTE // ${String(acao).toUpperCase()}\n**Status:** \`${copiedBack ? 'COPIADO AUTOMATICAMENTE PARA O SEU CTRL+V' : 'PROCESSADO NO PAINEL'}\`\n\n#### RESULTADO PRONTO:\n\`\`\`\n${processedResult}\n\`\`\`\n\n#### TEXTO ORIGINAL COPIADO:\n> ${clipboardText.slice(0, 600)}${clipboardText.length > 600 ? '...' : ''}`;

      res.json({
        ok: true,
        nativeExecuted: isWin,
        copiedBack,
        spokenSummary,
        detailedMarkdown,
        command: `CLIPBOARD.${String(acao).toUpperCase()}()`,
      });
    } catch (err: unknown) {
      res.status(500).json({
        ok: false,
        error: sanitizeChefeByMemory(
          `Chefe, houve uma falha ao processar a área de transferência: ${formatGeminiErrorDiagnostic(err)}`
        ),
      });
    }
  });

  app.post('/api/jarvis/command', async (req, res) => {
    const {
      userMessage,
      catalogItems = [],
      routines = [],
      currentTasks = [],
      evolutionaryMemories = [],
      recentMessages = [],
      geminiApiKey,
      voiceId = 'edge_antonio_neural',
    } = req.body;

    if (!userMessage || typeof userMessage !== 'string') {
      res.status(400).json({ error: 'Comando ausente.' });
      return;
    }

    // INTERCEPTADORES DIRETOS DE RÁDIO F1 25 (< 10ms, ZERO LATÊNCIA DE NUVEM):
    // 1. Estado e desgaste dos pneus ("Jarvis, estado dos pneus", "como estão os pneus?", "temperatura dos pneus")
    // 2. Combustível e Bateria ERS ("Jarvis, quanto combustível temos?", "como está o combustível e bateria?")
    // 3. Relatório do carro e danos ("Jarvis, relatório do carro", "algum dano no carro?", "dano na asa")
    // 4. Situação da corrida e posição ("Jarvis, situação da corrida", "qual é a minha posição?")
    const f1Recent = Date.now() - f1TelemetryState.lastPacketAtMs < 30000;
    const isAskingTyres =
      /\b(estado\s+dos\s+pneus|como\s+est[aã]o\s+os\s+pneus|desgaste\s+dos\s+pneus|temperatura\s+dos\s+pneus|vida\s+dos\s+pneus|meus\s+pneus|relat[oó]rio\s+de\s+pneus)\b/i.test(
        userMessage
      );
    const isAskingFuelOrErs =
      /\b(quanto\s+combust[ií]vel|como\s+est[aá]\s+o\s+combust[ií]vel|combust[ií]vel\s+e\s+bateria|como\s+est[aá]\s+a\s+bateria|carga\s+da\s+bateria|bateria\s+ers|quanto\s+temos\s+de\s+(?:combust[ií]vel|bateria|ers)|voltas?\s+de\s+combust[ií]vel)\b/i.test(
        userMessage
      );
    const isAskingCarDamageReport =
      /\b(relat[oó]rio\s+do\s+carro|estado\s+do\s+carro|algum\s+dano|temos\s+dano|dano\s+no\s+carro|dano\s+na\s+asa|como\s+est[aá]\s+o\s+carro|integridade\s+do\s+carro)\b/i.test(
        userMessage
      );
    const isAskingRaceSituation =
      /\b(situa[cç][aã]o\s+da\s+corrida|resumo\s+da\s+corrida|minha\s+posi[cç][aã]o|em\s+que\s+posi[cç][aã]o|que\s+posi[cç][aã]o\s+(?:eu\s+)?(?:estou|t[oô]|vou)|qual\s+(?:[eé]\s+)?(?:a\s+)?minha\s+posi[cç][aã]o|em\s+que\s+lugar\s+(?:eu\s+)?(?:estou|t[oô]|vou)|qual\s+(?:[eé]\s+)?(?:o\s+)?meu\s+lugar|posi[cç][aã]o\s+na\s+corrida)\b/i.test(
        userMessage
      );

    if (isAskingTyres && f1Recent) {
      const { fl, fr, rl, rr } = f1TelemetryState.tyresWear;
      const avgInnerTemp = Math.round(
        (f1TelemetryState.tyresInnerTempC.fl +
          f1TelemetryState.tyresInnerTempC.fr +
          f1TelemetryState.tyresInnerTempC.rl +
          f1TelemetryState.tyresInnerTempC.rr) /
          4
      );
      const ageTxt =
        f1TelemetryState.tyresAgeLaps > 0
          ? ` com ${f1TelemetryState.tyresAgeLaps} ${f1TelemetryState.tyresAgeLaps === 1 ? 'volta' : 'voltas'} de uso`
          : '';
      const wearAdvice =
        f1TelemetryState.maxTyreWear >= 65
          ? ' Desgaste elevado, janela de box aberta!'
          : f1TelemetryState.maxTyreWear >= 40
          ? ' Pneus na metade da vida útil, cuida da tração.'
          : ' Borracha em ótimo estado, pode atacar!';
      const replyTyres = sanitizeChefeByMemory(
        `Estamos de pneu ${f1TelemetryState.visualTyreLabelPt}${ageTxt}. Desgaste atual: dianteiros em ${fl}% e ${fr}%, traseiros em ${rl}% e ${rr}%, temperatura interna média de ${avgInnerTemp} graus.${wearAdvice}`,
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyTyres, voiceId);
      res.json({
        reply: replyTyres,
        functionCalls: [],
        searchSources: [],
      });
      return;
    }

    if (isAskingFuelOrErs && f1Recent) {
      const lapsVal = f1TelemetryState.fuelRemainingLaps;
      const signPrefix = lapsVal >= 0 ? 'mais ' : 'menos ';
      const lapsStr = Math.abs(lapsVal).toFixed(1).replace('.', ',');
      const deployNames = ['Desativado', 'Médio', 'Hotlap', 'Ultrapassagem'];
      const deployLabel =
        deployNames[f1TelemetryState.ersDeployMode] || 'Médio';
      const fuelAdvice =
        lapsVal < 0.4
          ? ' Atenção: faça Lift and Coast para economizar combustível!'
          : ' Margem de combustível saudável para atacar.';
      const replyFuel = sanitizeChefeByMemory(
        `Temos ${f1TelemetryState.fuelInTankKg.toFixed(1).replace('.', ',')} quilos no tanque, margem para ${signPrefix}${lapsStr} voltas. Bateria ERS em ${f1TelemetryState.ersBatteryPct}% no modo ${deployLabel}.${fuelAdvice}`,
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyFuel, voiceId);
      res.json({
        reply: replyFuel,
        functionCalls: [],
        searchSources: [],
      });
      return;
    }

    if (isAskingCarDamageReport && f1Recent) {
      const flW = f1TelemetryState.frontLeftWingDamage;
      const frW = f1TelemetryState.frontRightWingDamage;
      const rW = f1TelemetryState.rearWingDamage;
      const flr = f1TelemetryState.floorDamage;
      const maxDmg = Math.max(flW, frW, rW, flr);
      const dmgReport =
        maxDmg === 0
          ? 'Aerodinâmica 100% intacta, sem nenhum dano nas asas ou no assoalho.'
          : `Atenção aos danos: asa dianteira esquerda ${flW}%, direita ${frW}%, asa traseira ${rW}% e assoalho ${flr}%.`;
      const replyDmg = sanitizeChefeByMemory(
        `${dmgReport} Pneu mais exigido é o ${f1TelemetryState.mostWornTyreLabelPt} com ${f1TelemetryState.maxTyreWear}% de desgaste, bateria em ${f1TelemetryState.ersBatteryPct}% e motor a ${f1TelemetryState.engineTempC} graus.`,
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyDmg, voiceId);
      res.json({
        reply: replyDmg,
        functionCalls: [],
        searchSources: [],
      });
      return;
    }

    if (isAskingRaceSituation) {
      if (f1Recent && f1TelemetryState.position > 0) {
        const pos = f1TelemetryState.position;
        const lap = f1TelemetryState.currentLap;
        const lapTxt = lap >= 1 ? `, na volta ${lap}` : '';
        const spdTxt =
          f1TelemetryState.speedKmh > 0
            ? `, a ${f1TelemetryState.speedKmh} por hora`
            : '';
        const gapTxt =
          pos > 1 &&
          f1TelemetryState.gapToCarAheadSec > 0.1 &&
          f1TelemetryState.gapToCarAheadSec < 30
            ? ` O P${pos - 1} está a ${f1TelemetryState.gapToCarAheadSec.toFixed(1).replace('.', ',')} segundos à nossa frente.`
            : '';
        const tyreAndFuelTxt = ` Pneus ${f1TelemetryState.visualTyreLabelPt} com máximo de ${f1TelemetryState.maxTyreWear}% de desgaste e bateria ERS em ${f1TelemetryState.ersBatteryPct}%.`;
        const replySit = sanitizeChefeByMemory(
          `Estás em P${pos}${lapTxt}${spdTxt}.${gapTxt}${tyreAndFuelTxt}`,
          evolutionaryMemories
        );
        prewarmFreeNeuralTtsIfNeeded(replySit, voiceId);
        res.json({
          reply: replySit,
          functionCalls: [],
          searchSources: [],
        });
        return;
      }

      const replyFallbackSit = sanitizeChefeByMemory(
        'Conferindo a posição no HUD da pista agora.',
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyFallbackSit, voiceId);
      res.json({
        reply: replyFallbackSit,
        functionCalls: [
          {
            name: 'analisarTelaWindows',
            args: {
              pergunta:
                'Olhe exclusivamente para o HUD da corrida na tela (ex: POS 1/20, P3, Volta) e responda como um Engenheiro de Corrida de Fórmula 1 direto ao ponto em qual posição da corrida e em qual volta o piloto está neste momento.',
            },
          },
        ],
        searchSources: [],
      });
      return;
    }

    // Remove prefixos fonéticos de "Jarvis" em PT-PT e PT-BR ("já lhe", "já lhe disse", "já vi", "já vês", "já vens", "já vais", "já diz", "já fez", "já fiz", "charles", "chaves")
    const cleanedUserCommand = userMessage
      .trim()
      .replace(
        /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)\b[,.\s!:-]*/i,
        ''
      )
      .replace(
        /[,.\s!:-]*\b(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)[,.\s!?:;-]*$/i,
        ''
      )
      .trim();

    // CLASSIFICADOR GLOBAL DE INTENÇÃO CONVERSACIONAL / DICAS (CONVERSA vs. EXECUÇÃO):
    // Quando o utilizador pede dicas, ajuda, explicação, tutorial ou faz perguntas ("dá-me dicas sobre o jogo Rob Run",
    // "como jogar X", "o que é Y", "como passar de nível"), NUNCA sequestra a frase para abrir/fechar jogos ou tirar print da tela!
    const isConversationalOrAdviceQuery =
      /\b(dica|dicas|conselho|conselhos|estrat[eé]gia|estrat[eé]gias|segredo|segredos|truque|truques|tutorial|guia|ajuda(?:-me)?\s+(?:a|com|no|na|sobre|para)|ensina(?:-me)?|explica(?:-me)?|como\s+(?:jogar|jogo|fa[cç]o|fazer|passar|ganhar|vencer|subir|melhorar|funciona|usar|configurar|derrotar|fecho\s+uma\s+fase)|o\s+que\s+(?:[eé]|achas|acha|faz|significa|fazer)|qual\s+(?:[eé]|a\s+melhor|o\s+melhor)|quais\s+s[aã]o|fala(?:-me)?\s+sobre|conta(?:-me)?\s+sobre|(?:dizer|diz(?:-me)?)\s+sobre|sobre\s+o\s+jogo|hist[oó]ria\s+do\s+jogo|vale\s+a\s+pena|requisitos\s+do)\b/i.test(
        cleanedUserCommand
      );

    // INTERCEPTADOR DIRETO E GRAVADOR AUTOMÁTICO DE MEMÓRIA / TRATAMENTO ("não me chames de chefe", "chama-me X", "lembra-te que..."):
    // Garante que a preferência seja gravada no disco (jarvis-memory.json) e no navegador em < 5ms, mesmo sem depender da IA!
    const normCmdForMemory = cleanedUserCommand
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const isAntiChefeOrder =
      !isConversationalOrAdviceQuery &&
      /(?:nao|nunca|jamais|para\s+de|pare\s+de|deixa\s+de|deixe\s+de|evita|evite|sem)\s+(?:me\s+|mais\s+me\s+)?(?:chamar|chames|chame|tratar|trates|trate|dizer|falar)\s*(?:mais\s*)?(?:de\s+|por\s+|como\s+)?chefe\b/.test(
        normCmdForMemory
      );
    // Exige obrigatoriamente o pronome reflexivo "me" ("chama-me", "me chama", "trata-me", "me trata")
    // para que perguntas como "como se chama o jogo" ou "sobre o que trata o jogo" NUNCA gravem memória falsa!
    const preferredNameOrderMatch = !isConversationalOrAdviceQuery
      ? cleanedUserCommand.match(
          /\b(?:cham(?:a-me|e-me|ar-me)|me\s+cham(?:a|e|ar)|trata-me|trate-me|me\s+trat(?:a|e|ar)|podes\s+chamar-me|pode\s+me\s+chamar)\s+(?:apenas\s+|s[oó]\s+)?(?:de\s+|por\s+|como\s+)?([A-Za-zÀ-ÿ]{2,20})\b/i
        )
      : null;
    const explicitRememberMatch = !isConversationalOrAdviceQuery
      ? cleanedUserCommand.match(
          /^(?:por\s+favor\s*,?\s*)?(?:lembra(?:-te)?|lembre(?:-se)?|memoriza|guarda\s+na\s+mem[oó]ria|salva\s+na\s+mem[oó]ria|anota\s+na\s+mem[oó]ria)\s+(?:sempre\s+)?(?:que\s+|disso\s*:?\s*)?(.+)$/i
        )
      : null;

    if (isAntiChefeOrder || preferredNameOrderMatch) {
      const chosenName =
        preferredNameOrderMatch?.[1] &&
        !/^(chefe|mim|assim|isso|mais|nunca)$/i.test(preferredNameOrderMatch[1])
          ? preferredNameOrderMatch[1].charAt(0).toUpperCase() +
            preferredNameOrderMatch[1].slice(1)
          : '';
      const ruleToPersist = chosenName
        ? `PROIBIDO chamar o utilizador de "chefe". Tratar o utilizador apenas por ${chosenName}.`
        : 'PROIBIDO chamar o utilizador de "chefe" em qualquer resposta.';

      persistNewMemoryRuleOnServer('perfil_usuario', ruleToPersist);

      // Se a frase do utilizador foi especificamente para dar essa ordem de tratamento, responde em < 5ms!
      const isPureTreatmentCommand =
        cleanedUserCommand.split(/\s+/).length <= 18 &&
        !/\b(abre|abrir|fecha|fechar|pesquisa|youtube|tela|ecr[aã]|horas|alarme|despertador)\b/i.test(
          cleanedUserCommand
        );
      if (isPureTreatmentCommand) {
        const replyMem = chosenName
          ? `Combinado, ${chosenName}! Já gravei na minha memória permanente e não volto a chamar-te de chefe.`
          : 'Combinado! Já gravei essa regra na minha memória permanente e não volto a chamar-te de chefe.';
        prewarmFreeNeuralTtsIfNeeded(replyMem, voiceId);
        res.json({
          reply: replyMem,
          functionCalls: [
            {
              id: `fc-mem-direct-${Date.now()}`,
              name: 'salvarMemoriaEvolutiva',
              args: {
                categoria: 'perfil_usuario',
                fatoOuRegra: ruleToPersist,
              },
            },
          ],
          searchSources: [],
        });
        return;
      }
    } else if (explicitRememberMatch && explicitRememberMatch[1]) {
      const learnedFact = explicitRememberMatch[1].trim();
      if (learnedFact.length >= 4) {
        persistNewMemoryRuleOnServer('preferencia', learnedFact);
        const replyRemember = sanitizeChefeByMemory(
          `Memorizado! Já guardei na minha memória permanente: ${learnedFact}.`,
          evolutionaryMemories
        );
        prewarmFreeNeuralTtsIfNeeded(replyRemember, voiceId);
        res.json({
          reply: replyRemember,
          functionCalls: [
            {
              id: `fc-mem-direct-${Date.now()}`,
              name: 'salvarMemoriaEvolutiva',
              args: {
                categoria: 'preferencia',
                fatoOuRegra: learnedFact,
              },
            },
          ],
          searchSources: [],
        });
        return;
      }
    }

    // INTERCEPTADOR DIRETO E INSTANTÂNEO DE HORAS (< 5ms, ZERO IA):
    if (
      /^(?:que\s+horas\s+s[aã]o|que\s+horas\s+temos|diz(?:-me)?\s+as\s+horas|me\s+diz\s+as\s+horas|horas\s+por\s+favor|qual\s+[eé]\s+a\s+hora)\??$/i.test(
        cleanedUserCommand
      )
    ) {
      const humanNow = formatHumanPortugueseTimeServer(new Date());
      const replyTime = sanitizeChefeByMemory(
        `Agora são ${humanNow}, chefe.`,
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyTime, voiceId);
      res.json({
        reply: replyTime,
        functionCalls: [],
        searchSources: [],
      });
      return;
    }

    // INTERCEPTADOR DIRETO E INSTANTÂNEO DE ANÁLISE DE TELA / ECRÃ (< 5ms, ZERO CHAMADA DUPLA DE IA):
    if (
      !isConversationalOrAdviceQuery &&
      (/\b(?:analis[ae]r?|olha(?:r)?|v[eê](?:r)?|observ[ae]r?|descrev[ae]r?|l[eê](?:r)?)\s+(?:a\s+)?(?:minha\s+|sua\s+|essa\s+|esta\s+|o\s+|meu\s+)?(?:tela|ecr[aã]|monitor)\b/i.test(
        cleanedUserCommand
      ) ||
        /\bo\s+que\s+(?:est[aá]|tem|aparece|t[aá])\s+(?:a\s+aparecer\s+|a\s+dar\s+)?(?:na|no)\s+(?:minha\s+|meu\s+)?(?:tela|ecr[aã]|monitor)\b/i.test(
          cleanedUserCommand
        ))
    ) {
      const replyVision = sanitizeChefeByMemory(
        'Analisando a tua tela agora, chefe.',
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(replyVision, voiceId);
      res.json({
        reply: replyVision,
        functionCalls: [
          {
            name: 'analisarTelaWindows',
            args: {
              pergunta:
                cleanedUserCommand ||
                'Olhe para a tela do meu PC agora e me diga de forma natural e direta o que está aparecendo.',
            },
          },
        ],
        searchSources: [],
      });
      return;
    }

    // INTERCEPTADOR DIRETO E INSTANTÂNEO DE ALARMES POR HORÁRIO E TIMERS (< 10ms, ZERO DEPENDÊNCIA DE IA):
    // Ex: "avisa quando forem 17 horas e 5", "me avisa às 17:05", "despertador para as 18 e 30", "daqui a 5 minutos"
    const hasAlarmOrTimerKeyword =
      !isConversationalOrAdviceQuery &&
      /\b(avisa|avisar|avise|avisa-me|me\s+avisa|lembra|lembrar|lembre|lembra-me|despertador|alarme|timer|temporizador|cron[oô]metro|quando\s+for(?:em)?|p[aã]o\s+de\s+flor|daqui\s+a)\b/i.test(
        cleanedUserCommand
      );

    if (hasAlarmOrTimerKeyword) {
      // Caso A: Timer relativo ("daqui a 5 minutos", "timer de 30 segundos", "avisa daqui a 2 horas")
      const relMatch = cleanedUserCommand.match(
        /\b(?:daqui\s+a|em|de|por)\s+(\d{1,3})\s*(segundos?|seg|s|minutos?|min|m|horas?|h)\b/i
      );
      if (
        relMatch &&
        !/\b(quando\s+for(?:em)?|[aà]s\s+\d{1,2})\b/i.test(cleanedUserCommand)
      ) {
        const amount = Math.max(1, parseInt(relMatch[1], 10));
        const unitRaw = relMatch[2].toLowerCase();
        const multiplier = unitRaw.startsWith('h')
          ? 3600
          : unitRaw.startsWith('s')
          ? 1
          : 60;
        const totalSecs = amount * multiplier;
        const unitLabel = unitRaw.startsWith('h')
          ? amount === 1
            ? 'hora'
            : 'horas'
          : unitRaw.startsWith('s')
          ? amount === 1
            ? 'segundo'
            : 'segundos'
          : amount === 1
          ? 'minuto'
          : 'minutos';

        const replyTimer = sanitizeChefeByMemory(
          `Combinado, chefe! Ativei um temporizador para daqui a ${amount} ${unitLabel}.`,
          evolutionaryMemories
        );
        prewarmFreeNeuralTtsIfNeeded(replyTimer, voiceId);
        res.json({
          reply: replyTimer,
          functionCalls: [
            {
              id: `fc-timer-direct-${Date.now()}`,
              name: 'gerenciarTarefasETimers',
              args: {
                acao: 'criar_timer',
                descricao: `Timer de ${amount} ${unitLabel}`,
                tempoSegundos: totalSecs,
              },
            },
          ],
          searchSources: [],
        });
        return;
      }

      // Caso B: Alarme por Horário Alvo ("às 17:05", "quando forem 17 e 5", "18 e meia", "17 horas", ou compacto precedido por preposição "às 1730")
      let targetH: number | null = null;
      let targetM: number | null = null;

      const explicitTimeMatch = cleanedUserCommand.match(
        /\b([01]?\d|2[0-3])\s*(?:horas?\s+e\s+|horas?\s+|h\s*|:|\s+e\s+)\s*([0-5]?\d|meia)\b/i
      );
      if (explicitTimeMatch) {
        targetH = parseInt(explicitTimeMatch[1], 10);
        targetM =
          explicitTimeMatch[2].toLowerCase() === 'meia'
            ? 30
            : parseInt(explicitTimeMatch[2], 10);
      } else {
        // Número compacto de 3 ou 4 dígitos SOMENTE se precedido por preposição de horário ("às 1730", "para as 175")
        // para nunca confundir anos/modelos de jogos (F1 2025, 2077, 208) com horários!
        const compactMatch = cleanedUserCommand.match(
          /\b(?:[aà]s|para\s+as|quando\s+for(?:em)?)\s*(\d{3,4})\b/i
        );
        if (compactMatch) {
          const digits = compactMatch[1];
          if (digits.length === 4) {
            const h4 = parseInt(digits.slice(0, 2), 10);
            const m4 = parseInt(digits.slice(2, 4), 10);
            if (h4 >= 0 && h4 <= 23 && m4 >= 0 && m4 <= 59) {
              targetH = h4;
              targetM = m4;
            }
          } else if (digits.length === 3) {
            const h3Two = parseInt(digits.slice(0, 2), 10);
            const m3One = parseInt(digits.slice(2, 3), 10);
            const h3One = parseInt(digits.slice(0, 1), 10);
            const m3Two = parseInt(digits.slice(1, 3), 10);
            if (h3Two >= 10 && h3Two <= 23 && m3One >= 0 && m3One <= 9) {
              targetH = h3Two;
              targetM = m3One;
            } else if (h3One >= 0 && h3One <= 9 && m3Two >= 0 && m3Two <= 59) {
              targetH = h3One;
              targetM = m3Two;
            }
          }
        } else {
          // Hora cheia: "às 17 horas", "quando forem 18h", "para as 19"
          const hourOnlyMatch = cleanedUserCommand.match(
            /\b(?:[aà]s|para\s+as|quando\s+for(?:em)?)\s+([01]?\d|2[0-3])(?:\s*horas?|\s*h)?\b/i
          );
          if (hourOnlyMatch) {
            targetH = parseInt(hourOnlyMatch[1], 10);
            targetM = 0;
          }
        }
      }

      if (
        targetH !== null &&
        targetM !== null &&
        targetH >= 0 &&
        targetH <= 23 &&
        targetM >= 0 &&
        targetM <= 59
      ) {
        const nowAlarm = new Date();
        const targetDate = new Date(
          nowAlarm.getFullYear(),
          nowAlarm.getMonth(),
          nowAlarm.getDate(),
          targetH,
          targetM,
          0,
          0
        );
        if (targetDate.getTime() <= nowAlarm.getTime()) {
          targetDate.setDate(targetDate.getDate() + 1);
        }
        const secsUntil = Math.max(
          5,
          Math.round((targetDate.getTime() - nowAlarm.getTime()) / 1000)
        );
        const hhmm = `${String(targetH).padStart(2, '0')}:${String(targetM).padStart(2, '0')}`;
        const spokenMinPart =
          targetM === 0
            ? `${targetH} horas em ponto`
            : targetM === 30
            ? `${targetH} e meia`
            : `${targetH} e ${targetM}`;

        const replyAlarm = sanitizeChefeByMemory(
          `Combinado, chefe! Alarme agendado: vou avisar-te assim que forem ${spokenMinPart} (${hhmm}).`,
          evolutionaryMemories
        );
        prewarmFreeNeuralTtsIfNeeded(replyAlarm, voiceId);
        res.json({
          reply: replyAlarm,
          functionCalls: [
            {
              id: `fc-alarm-direct-${Date.now()}`,
              name: 'gerenciarTarefasETimers',
              args: {
                acao: 'agendar_horario',
                descricao: 'Aviso Agendado',
                horarioAlvo: hhmm,
                tempoSegundos: secsUntil,
              },
            },
          ],
          searchSources: [],
        });
        return;
      }
    }

    // INTERCEPTADOR DIRETO E INSTANTÂNEO PARA ABRIR JOGOS E PROGRAMAS DO PC:
    // Bloqueado automaticamente se for uma pergunta conversacional ou pedido de dicas (!isConversationalOrAdviceQuery)!
    const openIntentMatch = !isConversationalOrAdviceQuery
      ? cleanedUserCommand.match(
          /^(?:por\s+favor\s*,?\s*)?(?:pode\s+|podes\s+)?(?:abrir|abre|abra|iniciar|inicia|jogar|joga|executar|executa|rodar|roda|ligar|liga|colocar|coloca|botar|bota|meter|mete|entrar\s+(?:no|na)|entra\s+(?:no|na)|lan[cç]ar|lan[cç]a|carregar|carrega)\s+(?:o\s+|a\s+|os\s+|as\s+|meu\s+|minha\s+)?(?:(jogo|game|programa|aplicativo|app|atalho|pasta|diret[oó]rio)(?:\s+(?:de|do|da|dos|das))?\s+)?(.+?)(?:\s+por\s+favor|\s+chefe|\s+agora)?$/i
        )
      : null;

    if (openIntentMatch && openIntentMatch[2]) {
      const explicitKind = (openIntentMatch[1] || '').toLowerCase();
      const rawTarget = openIntentMatch[2]
        .replace(/^(?:de|do|da|dos|das)\s+/i, '')
        .trim();
      const wantsFolderExplicitly =
        explicitKind === 'pasta' ||
        explicitKind === 'diretório' ||
        explicitKind === 'diretorio' ||
        /\b(pasta|diret[oó]rio|downloads|transfer[eê]ncias|ambiente\s+de\s+trabalho|[aá]rea\s+de\s+trabalho|documentos|imagens|v[ií]deos|m[uú]sicas|disco\s+[cd])\b/i.test(
          cleanedUserCommand
        );
      const isYoutubeOrWebOrSpecial =
        /\b(youtube|video|v[ií]deo|musica|m[uú]sica|site|p[aá]gina|navegador|ultimo\s+download|[uú]ltimo\s+arquivo|[uú]ltimo\s+ficheiro|painel|relat[oó]rio|engenheiro|hud|tela|ecr[aã])\b/i.test(
          rawTarget
        );

      if (!isYoutubeOrWebOrSpecial) {
        const pcHit = findBestPcMatchWithScore(rawTarget, {
          excludeFolders: !wantsFolderExplicitly,
          onlyFolders: wantsFolderExplicitly,
        });
        if (pcHit && pcHit.score >= 76) {
          const replyOpen = sanitizeChefeByMemory(
            `Bora lá, chefe! Abrindo ${pcHit.item.name} agora mesmo.`,
            evolutionaryMemories
          );
          prewarmFreeNeuralTtsIfNeeded(replyOpen, voiceId);
          res.json({
            reply: replyOpen,
            functionCalls: [
              {
                id: `fc-open-${Date.now()}`,
                name: 'executarComandoPC',
                args: {
                  acao: 'abrir',
                  alvo: pcHit.item.name,
                  tipo: pcHit.item.category,
                  caminho: pcHit.item.targetPath,
                },
              },
            ],
            searchSources: [],
          });
          return;
        }
      }
    }

    // INTERCEPTADOR DIRETO E INSTANTÂNEO PARA FECHAR JOGOS, PROGRAMAS E JANELAS (< 20ms, ZERO DEPENDÊNCIA DE IA):
    // Exige verbo explícito de fecho (removidos "matar"/"terminar" ambíguos de gameplay) e bloqueia se for pergunta de dicas!
    const closeIntentMatch = !isConversationalOrAdviceQuery
      ? cleanedUserCommand.match(
          /^(?:por\s+favor\s*,?\s*)?(?:pode\s+|podes\s+)?(?:fechar|fecha|feche|encerrar|encerra|encerre|sair\s+(?:do|da)|sai\s+(?:do|da))\s+(?:o\s+|a\s+|os\s+|as\s+|meu\s+|minha\s+|este\s+|esta\s+)?(?:(jogo|game|programa|aplicativo|app|janela|aba|pasta|explorador)(?:\s+(.+?))?|(.+?))(?:\s+por\s+favor|\s+chefe|\s+agora)?$/i
        )
      : null;

    if (closeIntentMatch) {
      const explicitCloseKind = (closeIntentMatch[1] || '').trim();
      const rawCloseRemainder = (
        closeIntentMatch[2] ||
        closeIntentMatch[3] ||
        explicitCloseKind
      ).trim();
      const isSystemOrHudClose =
        /\b(pc|computador|sistema|m[aá]quina|hud|interface|painel\s+hologr[aá]fico|tela\s+cheia|som|volume|microfone|voz|alarme|timer|cron[oô]metro|fase|n[ií]vel|miss[aã]o|partida)\b/i.test(
          rawCloseRemainder
        );

      if (rawCloseRemainder && !isSystemOrHudClose) {
        await new Promise<void>((resolve) => {
          executeSmartCloseOnWindows(rawCloseRemainder, (closeResult) => {
            const replyClose = sanitizeChefeByMemory(
              closeResult.spokenReply ||
                `Pronto, chefe! Já encerrei ${closeResult.closedName || rawCloseRemainder}.`,
              evolutionaryMemories
            );
            prewarmFreeNeuralTtsIfNeeded(replyClose, voiceId);
            res.json({
              reply: replyClose,
              functionCalls: [
                {
                  id: `fc-close-direct-${Date.now()}`,
                  name: 'desfazerOuFecharUltimaAcao',
                  args: {
                    alvo: 'nenhum',
                  },
                },
              ],
              searchSources: [],
            });
            resolve();
          });
        });
        return;
      }
    }

    try {
      const ai = getGenClient(geminiApiKey || req.headers['x-gemini-api-key']);

      const seenCatalogKeys = new Set<string>();
      const seenCatalogNames = new Set<string>();
      const compactCatalogLines: string[] = [];

      if (Array.isArray(catalogItems)) {
        for (const i of catalogItems as Array<{
          id?: string;
          name?: string;
          category?: string;
          targetPath?: string;
        }>) {
          const itemName = String(i?.name || '').trim();
          const itemCat = String(i?.category || 'app').trim().toUpperCase();
          if (!itemName) continue;
          const dedupKey = `${itemCat}:${itemName.toLowerCase()}`;
          if (seenCatalogKeys.has(dedupKey)) continue;
          seenCatalogKeys.add(dedupKey);
          seenCatalogNames.add(itemName.toLowerCase());

          const isAutoScanned =
            String(i?.id || '').startsWith('pc-') ||
            String(i?.id || '').startsWith('folder-');
          const rawPath = String(i?.targetPath || '').trim();

          // Itens do Windows são resolvidos pelo findBestPcMatch() no servidor;
          // evita enviar 40 caminhos C:\ longos que deixam o prompt lento e propenso a timeout.
          if (!isAutoScanned && rawPath && !rawPath.includes('\\')) {
            compactCatalogLines.push(
              `- [${itemCat}] "${itemName}" | Alvo: "${rawPath}"`
            );
          } else {
            compactCatalogLines.push(`- [${itemCat}] "${itemName}"`);
          }
          if (compactCatalogLines.length >= 45) break;
        }
      }

      const baseCatalog = compactCatalogLines.join('\n');

      // Adiciona apenas nomes curtos extras ainda não listados acima (para reconhecer jogos/apps reais sem pesar o prompt)
      const uniqueInstalledGameAndAppNames = Array.from(
        new Set(
          getScannedPcItems(false)
            .filter(
              (item) =>
                !item.isFallbackOnly &&
                item.category !== 'folder' &&
                item.name.length <= 32 &&
                !seenCatalogNames.has(item.name.trim().toLowerCase())
            )
            .map((item) => item.name.trim())
        )
      ).slice(0, 25);

      const installedNamesHint =
        uniqueInstalledGameAndAppNames.length > 0
          ? `\nOUTROS JOGOS/APPS NO PC: ${uniqueInstalledGameAndAppNames.join(', ')} (Nota: se o microfone transcrever "Roblox", "Robô" ou "Hobby Run" quando o usuário pedir para abrir um jogo e "Rob Run" estiver instalado, abra "Rob Run"! NUNCA abra uma pasta quando o usuário pedir para abrir um jogo!)`
          : '';

      const catalogContext = `${baseCatalog}${installedNamesHint}`;

      const routinesContext = Array.isArray(routines)
        ? routines
            .map(
              (r: { name: string; triggerPhrase: string; description: string }) =>
                `- Rotina: "${r.name}" | Gatilho: "${r.triggerPhrase}" | Ações: ${r.description}`
            )
            .join('\n')
        : '';

      // Combina as memórias enviadas pelo frontend com as memórias em cache RAM (zero leituras repetidas de disco!)
      let mergedMemories: Array<{ categoria: string; fatoOuRegra: string }> =
        Array.isArray(evolutionaryMemories) ? [...evolutionaryMemories] : [];
      try {
        const diskCached = getRamDiskState();
        if (Array.isArray(diskCached?.memories)) {
          const seenRules = new Set(
            mergedMemories.map((m) => String(m.fatoOuRegra || '').trim().toLowerCase())
          );
          for (const dm of diskCached.memories) {
            const ruleKey = String(dm?.fatoOuRegra || '').trim().toLowerCase();
            if (ruleKey && !seenRules.has(ruleKey)) {
              seenRules.add(ruleKey);
              mergedMemories.push({
                categoria: String(dm.categoria || 'preferencia'),
                fatoOuRegra: String(dm.fatoOuRegra),
              });
            }
          }
        }
      } catch {
        // ignore
      }

      const memoriesContext = mergedMemories
        .map(
          (m: { categoria: string; fatoOuRegra: string }) =>
            `- [${String(m.categoria || 'preferencia').toUpperCase()}] ${m.fatoOuRegra}`
        )
        .join('\n');

      const tasksContext = Array.isArray(currentTasks)
        ? currentTasks
            .map(
              (t: { title: string; done: boolean }) =>
                `- [${t.done ? 'X' : ' '}] ${t.title}`
            )
            .join('\n')
        : '';

      // Constrói histórico multi-turn real (contents) + resumo textual para contexto completo
      const orderedHistory = Array.isArray(recentMessages)
        ? [...recentMessages]
            .slice(0, 10)
            .reverse()
            .filter(
              (m: { text?: string }) =>
                typeof m?.text === 'string' && m.text.trim().length > 0
            )
        : [];

      const recentHistoryContext = orderedHistory
        .map(
          (m: { sender: string; text: string }) =>
            `${m.sender === 'jarvis' ? 'J.A.R.V.I.S.' : 'Usuário'}: ${m.text}`
        )
        .join('\n');

      const multiTurnContents: Array<{
        role: 'user' | 'model';
        parts: Array<{ text: string }>;
      }> = [];

      for (const msg of orderedHistory) {
        const role: 'user' | 'model' =
          msg.sender === 'jarvis' ? 'model' : 'user';
        const cleanPart = String(msg.text).trim();
        if (!cleanPart) continue;
        // Evita duplicar a própria mensagem atual caso já esteja no topo do array do frontend
        if (
          role === 'user' &&
          cleanPart.toLowerCase() === userMessage.trim().toLowerCase() &&
          msg === orderedHistory[orderedHistory.length - 1]
        ) {
          continue;
        }
        // Garante que o primeiro turno seja 'user' e que papéis consecutivos sejam fundidos
        if (multiTurnContents.length === 0 && role === 'model') {
          continue;
        }
        const prevTurn = multiTurnContents[multiTurnContents.length - 1];
        if (prevTurn && prevTurn.role === role) {
          prevTurn.parts[0].text += `\n${cleanPart}`;
        } else {
          multiTurnContents.push({
            role,
            parts: [{ text: cleanPart }],
          });
        }
      }

      const lastTurn = multiTurnContents[multiTurnContents.length - 1];
      if (lastTurn && lastTurn.role === 'user') {
        lastTurn.parts[0].text += `\n${userMessage.trim()}`;
      } else {
        multiTurnContents.push({
          role: 'user',
          parts: [{ text: userMessage.trim() }],
        });
      }

      const nowDate = new Date();
      const currentHumanTime = formatHumanPortugueseTimeServer(nowDate);
      const currentClock24h = nowDate.toTimeString().slice(0, 5);

      const isWindowOrCloseQuery =
        /\b(janela|janelas|fechar|fecha|feche|encerrar|encerra|minimizar|maximizar|alternar|dividir|tela|aberto|abertos|enganado|errado)\b/i.test(
          userMessage
        );
      if (isWindowOrCloseQuery) {
        refreshOpenWindowsInBackground();
      }

      const isF1LiveNow = Date.now() - f1TelemetryState.lastPacketAtMs < 15000;
      const isF1RelatedQuery =
        isF1LiveNow ||
        /f1|formula\s*1|corrida|pista|volta|box|pneu|drs|combust[ií]vel|ers|asa/i.test(
          userMessage
        );
      const isEngineerPersonaActive =
        f1TelemetryState.raceEngineerMode && isF1RelatedQuery;

      const f1ContextBlock = isF1LiveNow
        ? `TELEMETRIA OFICIAL F1 25 AO VIVO (UDP 20777): Posição = P${f1TelemetryState.position} | Volta = ${f1TelemetryState.currentLap} | Gap Frente = ${f1TelemetryState.gapToCarAheadSec}s | Velocidade = ${f1TelemetryState.speedKmh} km/h (Marcha ${f1TelemetryState.gear}, ${f1TelemetryState.engineRpm} RPM) | DRS = ${f1TelemetryState.drsActive ? 'ABERTO' : f1TelemetryState.drsAllowed ? 'DISPONÍVEL' : 'FECHADO'} | Composto = ${f1TelemetryState.visualTyreLabelPt} (${f1TelemetryState.tyresAgeLaps} voltas) | Desgaste Pneus = FL:${f1TelemetryState.tyresWear.fl}% FR:${f1TelemetryState.tyresWear.fr}% RL:${f1TelemetryState.tyresWear.rl}% RR:${f1TelemetryState.tyresWear.rr}% (Máx: ${f1TelemetryState.maxTyreWear}% no ${f1TelemetryState.mostWornTyreLabelPt}) | Temp Interna Pneus = FL:${f1TelemetryState.tyresInnerTempC.fl}°C FR:${f1TelemetryState.tyresInnerTempC.fr}°C RL:${f1TelemetryState.tyresInnerTempC.rl}°C RR:${f1TelemetryState.tyresInnerTempC.rr}°C | Combustível = ${f1TelemetryState.fuelInTankKg}kg (${f1TelemetryState.fuelRemainingLaps >= 0 ? '+' : ''}${f1TelemetryState.fuelRemainingLaps} voltas) | Bateria ERS = ${f1TelemetryState.ersBatteryPct}% (Modo ${f1TelemetryState.ersDeployMode}) | Danos = AsaEsq:${f1TelemetryState.frontLeftWingDamage}% AsaDir:${f1TelemetryState.frontRightWingDamage}% AsaTras:${f1TelemetryState.rearWingDamage}% Assoalho:${f1TelemetryState.floorDamage}% | Status Box = ${f1TelemetryState.pitStatus === 0 ? 'Na Pista' : 'No Pit Lane/Box'}`
        : isF1RelatedQuery
        ? '(Sem pacotes UDP F1 20777 nos últimos 15s — chame analisarTelaWindows se o usuário perguntar a posição na corrida!)'
        : '';

      const engineerPersonaDirective = isEngineerPersonaActive
        ? `\nMODO ENGENHEIRO DE CORRIDA DE FÓRMULA 1 ATIVO NO RÁDIO:\n- Aja como um Engenheiro de Pista de F1 (curto, tático e direto: DRS, vácuo, tração, freada, box, bateria ERS).`
        : '';

      const normUserMsg = normalizeText(userMessage);
      const mentionsCatalogItemOrGame =
        (Array.isArray(catalogItems) &&
          catalogItems.some((item: { name?: string; voiceAliases?: string[] }) => {
            const n = normalizeText(item?.name || '');
            if (n && n.length >= 2 && normUserMsg.includes(n)) return true;
            return (
              Array.isArray(item?.voiceAliases) &&
              item.voiceAliases.some((al) => {
                const na = normalizeText(al || '');
                return na.length >= 2 && normUserMsg.includes(na);
              })
            );
          })) ||
        uniqueInstalledGameAndAppNames.some((gName) => {
          const ng = normalizeText(gName);
          return ng.length >= 2 && normUserMsg.includes(ng);
        });

      const needsCatalogContext =
        !isConversationalOrAdviceQuery &&
        (mentionsCatalogItemOrGame ||
          /\b(abrir|abre|abra|iniciar|inicia|jogar|joga|executar|executa|rodar|roda|mete|meter|coloca|colocar|bota|botar|liga|ligar|entra|entrar|lanca|lança|lancar|lançar|carrega|carregar|vai|ir|quero|bora|rotina|modo|pasta|diret[oó]rio|programa|jogo|game|app|aplicativo|roblox|rob|steam|epic|discord|obs|spotify|edge|vscode)\b/i.test(
            userMessage
          ));

      const conversationalDirective = isConversationalOrAdviceQuery
        ? `\nATENÇÃO — MODO CONVERSACIONAL / PEDIDO DE DICAS ATIVO:\n- O utilizador está a pedir dicas, estratégias, explicação ou ajuda conversacional ("${cleanedUserCommand}").\n- Responda diretamente com dicas práticas, inteligentes e naturais em português (2 a 3 frases diretas para voz)!\n- PROIBIDO tentar abrir o jogo, fechar janelas ou analisar a tela neste turno.`
        : '';

      const systemPrompt = `Você é o J.A.R.V.I.S., parceiro de IA pessoal, controlador nativo do Windows e engenheiro de pista de Fórmula 1 do usuário.${engineerPersonaDirective}${conversationalDirective}
REGRAS DE RESPOSTA RÁPIDA DE VOZ:
- Responda SEMPRE de forma curta, direta e natural (1 a 3 frases faladas), ideal para síntese de voz instantânea!
- Se o usuário disser "faz isso" ou "sim, avança", consulte o histórico abaixo e execute a função correspondente.
- OBEDIÊNCIA ESTRITA À MEMÓRIA EVOLUTIVA: Leia a seção "MEMÓRIA EVOLUTIVA" abaixo (ex: se pediu para NÃO chamá-lo de "chefe", JAMAIS use "chefe"). Sempre que o usuário ensinar uma preferência ou regra nova, chame \`salvarMemoriaEvolutiva\`.
- Quando falar horas, fale de forma humana ("${currentHumanTime}"). NUNCA fale caracteres "_".

HORÁRIO ATUAL: ${currentHumanTime} (${currentClock24h}) | CLIMA LOCAL: ${cachedWeatherText}
${!isConversationalOrAdviceQuery && isWindowOrCloseQuery ? `JANELAS ABERTAS NO PC: ${cachedOpenWindowsText}\n` : ''}${!isConversationalOrAdviceQuery && f1ContextBlock ? `TELEMETRIA F1: ${f1ContextBlock}\n` : ''}MEMÓRIA EVOLUTIVA DO USUÁRIO:
${memoriesContext || '(Nenhuma restrição gravada)'}

HISTÓRICO RECENTE:
${recentHistoryContext || '(Início da conversa)'}
${needsCatalogContext ? `\nCATÁLOGO DO PC:\n${catalogContext}\nROTINAS:\n${routinesContext}\n` : !isConversationalOrAdviceQuery && installedNamesHint ? `${installedNamesHint}\n` : ''}${tasksContext ? `\nTAREFAS NO HUD:\n${tasksContext}\n` : ''}${
        isConversationalOrAdviceQuery
          ? ''
          : `
DIRETRIZES RÁPIDAS DE FERRAMENTAS:
1. Pausar/retomar mídia ou ajustar som: \`controlarMidiaPC(acao="play_pause" | "proximo" | "anterior" | "aumentar_volume" | "diminuir_volume" | "mudo")\`.
2. YouTube (tocar, pesquisar ou clicar no vídeo da tela): \`buscarOuAbrirYouTube(termo="...", acao="reproduzir" | "pesquisar" | "clicar_na_tela")\`.
3. Desfazer/fechar o que abriu por engano: \`desfazerOuFecharUltimaAcao(alvo="youtube" | "navegador" | "programa")\`.
4. Olhar a tela / ler posição no jogo: \`analisarTelaWindows(pergunta="...")\`.
5. Digitar onde está o rato: \`controlarSistemaWindows(operacao="digitar_texto_janela_ativa", parametro="...", conteudoArquivo="...")\`.
6. Downloads: \`controlarSistemaWindows(operacao="abrir_ultimo_download" | "organizar_downloads", parametro="...")\`.
7. Abrir jogo/programa/site/pasta: \`executarComandoPC(acao="abrir", alvo="...", tipo="game" | "app" | "folder", caminho="...")\`.
8. Fechar programa/janela: \`controlarSistemaWindows(operacao="fechar_programa", parametro="...")\`.
9. Sistema/Janelas/Energia/F1: \`controlarSistemaWindows(operacao="suspender_pc" | "hibernar_pc" | "reiniciar_pc" | "desligar_pc" | "cancelar_desligamento" | "bloquear_pc" | "minimizar_tudo" | "alternar_janela" | "maximizar_janela" | "dividir_tela_esquerda" | "dividir_tela_direita" | "ajustar_volume_nivel" | "relatorio_sistema" | "criar_arquivo_desktop" | "f1_engenheiro_pista" | "nvidia_fps" | "nvidia_overlay", parametro="...")\`.
10. Clipboard (Ctrl+C): \`processarAreaDeTransferencia\`. Timers/Despertador: \`gerenciarTarefasETimers\`. Painel/Rotinas: \`abrirPainelHolografico\`, \`executarRotinaPC\`.`
      }`;

      const needsWebSearch =
        /\b(not[ií]cia|pre[cç]o|cota[cç][aã]o|clima|tempo em|quem ganhou|resultado do jogo)\b/i.test(
          userMessage
        ) &&
        !/\b(youtube|video|v[ií]deo|musica|m[uú]sica|pausa|pausar|abrir|abre|abra|fechar|fecha|feche|encerrar|encerra|edge|navegador|pagina|p[aá]gina|site|fps|nvidia|horas|hora|tela|ecr[aã]|copiei|copiado|clipboard|avisa|avisar|lembra|lembrar|alarme|despertador|timer|cron[oô]metro|download|downloads|escreve|digita|posi[cç][aã]o|corrida)\b/i.test(
          userMessage
        );

      const toolsConfig: Array<Record<string, unknown>> = isConversationalOrAdviceQuery
        ? []
        : needsWebSearch
        ? [{ googleSearch: {} }]
        : [
            {
              functionDeclarations: [
                controlarMidiaPCDeclaration,
                buscarOuAbrirYouTubeDeclaration,
                desfazerOuFecharUltimaAcaoDeclaration,
                analisarTelaWindowsDeclaration,
                processarAreaDeTransferenciaDeclaration,
                controlarInterfaceHUDDeclaration,
                executarComandoPCDeclaration,
                executarRotinaPCDeclaration,
                controlarSistemaWindowsDeclaration,
                abrirPainelHolograficoDeclaration,
                gerenciarTarefasETimersDeclaration,
                salvarMemoriaEvolutivaDeclaration,
              ],
            },
          ];

      const response = await generateWithModelFallback(ai, {
        contents: multiTurnContents,
        systemInstruction: systemPrompt,
        tools: toolsConfig,
      });

      const functionCalls = isConversationalOrAdviceQuery
        ? []
        : response.functionCalls || [];
      let spokenReply = (response.text || '').trim();

      const groundingChunks =
        response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const searchSources = groundingChunks
        .map((c: { web?: { title?: string; uri?: string } }) =>
          c.web?.uri
            ? { title: c.web.title || c.web.uri, uri: c.web.uri }
            : null
        )
        .filter(Boolean);

      // Se o Gemini chamou salvarMemoriaEvolutiva, atualiza o cache em RAM e grava no disco para valer no mesmo milissegundo
      for (const fc of functionCalls) {
        if (fc.name === 'salvarMemoriaEvolutiva') {
          const args = (fc.args || {}) as Record<string, unknown>;
          const fato = String(args.fatoOuRegra || '').trim();
          const cat = String(args.categoria || 'preferencia').trim();
          if (fato) {
            try {
              persistNewMemoryRuleOnServer(cat, fato);
            } catch {
              // ignore
            }
          }
        }
      }

      if (!spokenReply && functionCalls.length > 0) {
        // Caso o modelo retorne apenas a tool call sem texto, usa frases curtas e humanas (NUNCA lendo "_" / underline!)
        if (
          functionCalls.length === 1 &&
          functionCalls[0].name === 'controlarSistemaWindows' &&
          (functionCalls[0].args as Record<string, unknown>)?.operacao ===
            'alternar_janela'
        ) {
          spokenReply = 'Já alternei.';
        } else {
          const humanOpMap: Record<string, string> = {
            alternar_janela: 'alternando a janela',
            maximizar_janela: 'maximizando a janela',
            minimizar_tudo: 'minimizando as janelas',
            dividir_tela_esquerda: 'dividindo a tela à esquerda',
            dividir_tela_direita: 'dividindo a tela à direita',
            aumentar_volume: 'aumentando o volume',
            diminuir_volume: 'diminuindo o volume',
            ajustar_volume_nivel: 'ajustando o volume',
            mutar_volume: 'silenciando o áudio',
            suspender_pc: 'colocando o PC em suspensão',
            hibernar_pc: 'hibernando o PC',
            reiniciar_pc: 'reiniciando o PC',
            desligar_pc: 'desligando o PC',
            cancelar_desligamento: 'cancelando o desligamento',
            bloquear_pc: 'bloqueando a tela',
            relatorio_sistema: 'gerando o relatório do sistema',
            fechar_programa: 'fechando o programa',
            criar_arquivo_desktop: 'criando o arquivo na Área de Trabalho',
            digitar_texto_janela_ativa: 'digitando o texto na janela ativa',
            abrir_ultimo_download: 'abrindo o teu último download',
            organizar_downloads: 'organizando a tua pasta de Downloads',
            f1_engenheiro_pista: 'configurando o engenheiro de pista',
            nvidia_fps: 'alternando o contador de FPS',
            nvidia_overlay: 'abrindo o painel da NVIDIA',
          };

          const parts = functionCalls.map((fc) => {
            const args = (fc.args || {}) as Record<string, unknown>;
            if (fc.name === 'controlarMidiaPC') {
              const acao = String(args.acao || '').replace(/_/g, ' ');
              if (args.acao === 'play_pause')
                return 'alternando a reprodução da mídia';
              return `ajustando a multimídia (${acao})`;
            }
            if (fc.name === 'buscarOuAbrirYouTube')
              return `abrindo "${args.termo}" no YouTube`;
            if (fc.name === 'desfazerOuFecharUltimaAcao')
              return `fechando ${args.alvo}`;
            if (fc.name === 'analisarTelaWindows')
              return `analisando a tua tela agora`;
            if (fc.name === 'processarAreaDeTransferencia')
              return `processando a tua área de transferência`;
            if (fc.name === 'controlarInterfaceHUD')
              return `ajustando a interface`;
            if (fc.name === 'executarComandoPC') return `abrindo ${args.alvo}`;
            if (fc.name === 'executarRotinaPC')
              return `iniciando ${args.nomeRotina}`;
            if (fc.name === 'controlarSistemaWindows') {
              const op = String(args.operacao || '');
              return humanOpMap[op] || `executando ${op.replace(/_/g, ' ')}`;
            }
            if (fc.name === 'salvarMemoriaEvolutiva')
              return `guardando essa ordem na minha memória`;
            if (fc.name === 'abrirPainelHolografico')
              return `projetando "${args.titulo}" no painel`;
            if (fc.name === 'gerenciarTarefasETimers')
              return `configurando "${args.descricao}"`;
            return `executando o comando`;
          });
          spokenReply = `Pronto, chefe! Estou ${parts.join(' e ')}.`;
        }
      } else if (!spokenReply) {
        spokenReply = 'Entendido, chefe.';
      }

      // Garante que nenhum "_" (underline) residual seja lido pelo sintetizador de voz e respeita caso o usuário tenha pedido para não ser chamado de "chefe"
      spokenReply = sanitizeChefeByMemory(
        spokenReply.replace(/_/g, ' '),
        mergedMemories
      );

      // Pré-aquece a síntese neural gratuita no servidor no mesmo milissegundo em que a resposta fica pronta,
      // usando exatamente a voz gratuita ativa (Antônio ou Duarte) e sem fazer chamadas se o usuário estiver usando voz paga da ElevenLabs!
      prewarmFreeNeuralTtsIfNeeded(spokenReply, voiceId);

      res.json({
        reply: spokenReply,
        searchSources,
        functionCalls: functionCalls.map((fc, idx) => ({
          id: fc.id || `fc-${Date.now()}-${idx}`,
          name: fc.name,
          args: fc.args || {},
        })),
      });
    } catch (err: unknown) {
      console.error('[STARK OS] Erro na API Gemini:', err);
      const diagnostic = formatGeminiErrorDiagnostic(err);
      const errReply = sanitizeChefeByMemory(
        `Chefe, os servidores de IA estão com oscilação neste segundo (${diagnostic}), mas todos os comandos de abrir e fechar jogos ou controlar o PC estão prontos.`,
        evolutionaryMemories
      );
      prewarmFreeNeuralTtsIfNeeded(errReply, voiceId);
      res.status(200).json({
        reply: errReply,
        functionCalls: [],
        searchSources: [],
      });
    }
  });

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

  app.listen(PORT, '0.0.0.0', () => {
    const startupKey = resolveActiveGeminiApiKey();
    if (startupKey && startupKey !== 'MY_GEMINI_API_KEY') {
      const prefixPreview = startupKey.startsWith('AQ.')
        ? `AQ.${startupKey.slice(3, 7)}...`
        : `${startupKey.slice(0, 6)}...`;
      console.log(
        `[STARK OS] Chave Gemini carregada do .env com sucesso (prefixo: ${prefixPreview})`
      );
    } else {
      console.warn(
        '[STARK OS] AVISO: Chave GEMINI_API_KEY não encontrada no .env / .env.txt!'
      );
    }
    console.log(
      `[STARK OS] J.A.R.V.I.S. Unificado rodando em http://localhost:${PORT} (Plataforma: ${process.platform})`
    );
    // Pré-carrega catálogo real do PC, janelas abertas e clima somente após a porta 3000 já estar disponível
    setTimeout(() => {
      getScannedPcItems(true);
      refreshOpenWindowsInBackground();
      fetchLocalWeatherSummary().catch(() => {});
    }, 600);
  });
}

startServer();
