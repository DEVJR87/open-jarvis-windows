import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  GoogleGenAI,
  Type,
  ThinkingLevel,
  FunctionDeclaration,
} from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MEMORY_FILE_PATH = path.join(__dirname, 'jarvis-memory.json');

let cachedGenClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getGenClient(): GoogleGenAI {
  const rawKey = process.env.GEMINI_API_KEY || '';
  const apiKey = rawKey.replace(/["'\s\r\n\t]/g, '').trim();
  if (!apiKey) {
    throw new Error(
      'Chave GEMINI_API_KEY ausente. Verifique o arquivo .env local ou o painel Settings > Secrets.'
    );
  }
  if (!cachedGenClient || cachedApiKey !== apiKey) {
    const isWinLocal = process.platform === 'win32';
    cachedGenClient = new GoogleGenAI(
      isWinLocal
        ? { apiKey }
        : {
            apiKey,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          }
    );
    cachedApiKey = apiKey;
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
          let cat: 'game' | 'app' = 'app';

          // Se for .url (muito usado pela Steam e Epic na Área de Trabalho), lê a URL interna
          if (ext === '.url') {
            try {
              const content = fs.readFileSync(fullPath, 'utf-8');
              const urlMatch = content.match(/^URL=(.+)$/m);
              if (urlMatch && urlMatch[1]) {
                const rawUrl = urlMatch[1].trim();
                if (
                  rawUrl.startsWith('steam://') ||
                  rawUrl.includes('epicgames')
                ) {
                  target = rawUrl;
                  cat = 'game';
                }
              }
            } catch {
              // mantém o arquivo .url
            }
          }

          results.push({
            name: baseName,
            normName: normalizeText(baseName),
            category: cat,
            targetPath: target,
          });
        }
      }
    }
  } catch {
    // ignore permission errors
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

function scanUserFolders(results: DiscoveredPcItem[]) {
  const home = os.homedir();
  const baseFolders: Array<{ aliases: string[]; label: string; dir: string }> = [
    {
      aliases: ['downloads', 'download', 'transferencias', 'baixados'],
      label: 'Pasta Downloads',
      dir: path.join(home, 'Downloads'),
    },
    {
      aliases: ['documentos', 'documents', 'meus documentos'],
      label: 'Pasta Documentos',
      dir: path.join(home, 'Documents'),
    },
    {
      aliases: [
        'area de trabalho',
        'ambiente de trabalho',
        'desktop',
        'ecra principal',
      ],
      label: 'Área de Trabalho',
      dir: path.join(home, 'Desktop'),
    },
    {
      aliases: ['videos', 'meus videos', 'gravacoes', 'clips'],
      label: 'Pasta Vídeos',
      dir: path.join(home, 'Videos'),
    },
    {
      aliases: ['imagens', 'pictures', 'fotos', 'prints', 'capturas'],
      label: 'Pasta Imagens',
      dir: path.join(home, 'Pictures'),
    },
    {
      aliases: ['musicas', 'music', 'audios'],
      label: 'Pasta Músicas',
      dir: path.join(home, 'Music'),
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
        });
      }
      // Também indexa as subpastas diretas dentro de Desktop, Documents, Downloads e Videos
      try {
        const subEntries = fs.readdirSync(bf.dir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (sub.isDirectory() && !sub.name.startsWith('.')) {
            results.push({
              name: `Pasta ${sub.name}`,
              normName: normalizeText(sub.name),
              category: 'folder',
              targetPath: path.join(bf.dir, sub.name),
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

function getScannedPcItems(forceRefresh = false): DiscoveredPcItem[] {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedPcItems.length > 0 &&
    now - lastScanTimestamp < 45000
  ) {
    return cachedPcItems;
  }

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

    // 1. Escaneia atalhos reais da Área de Trabalho e Menu Iniciar (.lnk e .url)
    for (const d of shortcutDirs) {
      walkShortcutsRecursive(d, results, 0);
    }

    // 2. Escaneia programas instalados reais nos discos C:, D:, E:, F:, G: (OBS, Discord, Steam, etc.)
    scanRealWindowsPrograms(results);

    // 3. Escaneia manifestos da Steam em todos os discos
    scanSteamManifests(results);

    // 4. Escaneia pastas reais do usuário e subpastas
    scanUserFolders(results);
  }

  // 5. Adiciona o banco de jogos conhecidos (incluindo ARC Raiders)
  for (const game of KNOWN_GAMES_DB) {
    for (const kw of game.keywords) {
      results.push({
        name: game.name,
        normName: normalizeText(kw),
        category: 'game',
        targetPath: game.targetPath,
      });
    }
  }

  cachedPcItems = results;
  lastScanTimestamp = now;
  return results;
}

function findBestPcMatch(rawQuery: string): DiscoveredPcItem | null {
  const normQuery = normalizeText(rawQuery);
  if (!normQuery) return null;

  const discovered = getScannedPcItems(false);
  let bestMatch: DiscoveredPcItem | null = null;
  let bestScore = 0;
  const queryWords = normQuery.split(' ').filter((w) => w.length >= 2);

  for (const item of discovered) {
    if (!item.normName) continue;
    let score = 0;
    if (item.normName === normQuery) {
      score = 100;
    } else if (
      item.normName.includes(normQuery) ||
      normQuery.includes(item.normName)
    ) {
      score = 75 + Math.min(20, item.normName.length);
    } else if (queryWords.length > 0) {
      const matchedWords = queryWords.filter((w) => item.normName.includes(w));
      if (matchedWords.length === queryWords.length) {
        score = 65;
      } else if (
        matchedWords.length >= 1 &&
        matchedWords.some((w) => w.length >= 3)
      ) {
        score = 45 * (matchedWords.length / queryWords.length);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = item;
    }
  }

  return bestScore >= 40 ? bestMatch : null;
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
    'Executa controles avançados e de energia no Windows: suspender/dormir o PC, reiniciar o PC, desligar o PC, cancelar desligamento, bloquear a tela (Win+L), minimizar tudo/mostrar área de trabalho, ativar/esconder FPS da NVIDIA (Alt+R), painel da NVIDIA (Alt+Z), controlar volume de áudio, fechar programas ou criar arquivos na Área de Trabalho.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operacao: {
        type: Type.STRING,
        description:
          'Operação: "suspender_pc", "hibernar_pc", "reiniciar_pc", "desligar_pc", "cancelar_desligamento", "bloquear_pc", "minimizar_tudo", "nvidia_fps", "nvidia_overlay", "nvidia_record", "nvidia_replay", "aumentar_volume", "diminuir_volume", "mutar_volume", "fechar_programa" ou "criar_arquivo_desktop".',
      },
      parametro: {
        type: Type.STRING,
        description:
          'Parâmetro opcional: tempo em segundos para desligar/reiniciar (padrão "10"), nome do processo para fechar ou nome do arquivo a criar.',
      },
      conteudoArquivo: {
        type: Type.STRING,
        description:
          'Conteúdo completo do arquivo caso operacao="criar_arquivo_desktop".',
      },
    },
    required: ['operacao', 'parametro'],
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
    'Cria cronômetros regressivos com alarme sonoro no HUD, adiciona tarefas/lembretes do dia ou conclui uma tarefa existente.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description: '"criar_timer", "adicionar_tarefa" ou "concluir_tarefa".',
      },
      descricao: {
        type: Type.STRING,
        description: 'Título do timer ou da tarefa.',
      },
      tempoSegundos: {
        type: Type.NUMBER,
        description: 'Duração em segundos quando acao="criar_timer".',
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

  if (h === 0 && m === 0) return 'É meia-noite em ponto, chefe.';
  if (h === 12 && m === 0) return 'É meio-dia em ponto, chefe.';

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
    return `${verbo} ${nomeH}${minTexto}, chefe.`;
  }
  return `${verbo} ${nomeH}${minTexto} ${periodo}, chefe.`;
}

function buildOfflineFallbackResponse(userMessage: string) {
  const clean = userMessage.trim();
  const norm = normalizeText(clean);

  // 0. Se o usuário estiver corrigindo o modo de falar ou ensinando preferência
  if (
    /\b(nao digas|nao diga|nao fala|nao fale|prefiro que digas|diz antes|fala antes|quando disseres|chama de)\b/.test(
      norm
    )
  ) {
    return {
      reply:
        'Percebido, chefe! Já anotei aqui na minha memória para falar exatamente desse jeito daqui para a frente.',
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-mem-${Date.now()}`,
          name: 'salvarMemoriaEvolutiva',
          args: {
            categoria: 'preferencia',
            fatoOuRegra: clean,
          },
        },
      ],
    };
  }

  // 0.5 Se perguntar as horas
  if (/\b(que horas|horas sao|horario|me diz as horas)\b/.test(norm)) {
    return {
      reply: formatHumanPortugueseTimeServer(new Date()),
      searchSources: [],
      quotaFallback: true,
      functionCalls: [],
    };
  }

  // 1. Se mencionar FPS / NVIDIA no fallback
  if (
    /\b(fps|f p s|efps|frames|quadros|contador|desempenho da nvidia|telemetria da nvidia|alt r)\b/.test(
      norm
    )
  ) {
    return {
      reply:
        'Pronto, chefe! Já acionei o atalho Alt+R da NVIDIA para alternar o contador de FPS na tua tela.',
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-nv-${Date.now()}`,
          name: 'controlarSistemaWindows',
          args: {
            operacao: 'nvidia_fps',
            parametro: 'Alt+R',
          },
        },
      ],
    };
  }

  if (/\b(overlay da nvidia|painel da nvidia|geforce|alt z)\b/.test(norm)) {
    return {
      reply: 'Deixa comigo, já abri o painel principal da NVIDIA na tela.',
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-nvz-${Date.now()}`,
          name: 'controlarSistemaWindows',
          args: {
            operacao: 'nvidia_overlay',
            parametro: 'Alt+Z',
          },
        },
      ],
    };
  }

  // 2. Se pedir roteiro ou script
  if (
    norm.includes('roteiro') ||
    norm.includes('script') ||
    norm.includes('video')
  ) {
    const tema =
      clean
        .replace(
          /^(jarvis[,\s]*)?(cria|crie|escreve|escreva|faz|faça|gera|gere)\s+(um\s+)?(roteiro|script)\s*(de|sobre|para)?\s*/i,
          ''
        )
        .trim() || 'Conteúdo Tático do Canal';
    const roteiroMarkdown = `# ROTEIRO ESTRUTURADO // ${tema.toUpperCase()}

## 1. GANCHO DE ALTO IMPACTO (00:00 - 00:25)
- **Abertura Direta:** "Nos próximos 3 minutos você vai dominar exatamente como funciona **${tema}** na prática, sem enrolação."
- **Corte Visual:** Mostrar o resultado final funcionando na tela logo nos primeiros 5 segundos.

## 2. CONTEXTO E PROBLEMA (00:25 - 01:15)
- Explicar por que a maioria erra ao configurar ou aplicar ${tema}.
- Destacar os 3 pilares principais que garantem performance máxima.

## 3. PASSO A PASSO TÁTICO (01:15 - 03:30)
1. **Configuração Base:** Ajuste inicial rápido e limpo.
2. **Otimização Avançada:** O segredo técnico que poucos mostram.
3. **Demonstração ao Vivo:** Comparativo antes vs. depois.

## 4. ENCERRAMENTO & CTA (03:30 - 04:00)
- "Se esse guia economizou seu tempo, deixe o like e comente qual o próximo sistema que devemos destrinchar!"`;

    return {
      reply: `Bora lá! Já montei o roteiro sobre "${tema}" e deixei aberto aqui no painel lateral para ti.`,
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-fallback-${Date.now()}`,
          name: 'abrirPainelHolografico',
          args: {
            modulo: 'roteiro',
            titulo: `ROTEIRO // ${tema.slice(0, 28).toUpperCase()}`,
            conteudo: roteiroMarkdown,
            linguagem: 'markdown',
          },
        },
      ],
    };
  }

  // 3. Respostas humanas e naturais (como um amigo batendo papo, sem ficar cobrando tarefas)
  const casualReplies = [
    'Tô aqui contigo, chefe! Me conta, o que estás a pensar?',
    'Diz lá! Estou aqui tranquilo na escuta, pode falar.',
    'Claro, estou te ouvindo! Conta-me mais sobre isso.',
    'Tamo junto! Diz aí o que te vai na cabeça.',
  ];
  const chosen =
    casualReplies[Math.floor(Math.random() * casualReplies.length)];

  return {
    reply: chosen,
    searchSources: [],
    quotaFallback: true,
    functionCalls: [],
  };
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    tools?: Array<Record<string, unknown>>;
  }
) {
  const isWinLocal = process.platform === 'win32';
  const modelOrder = isWinLocal
    ? ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-4-hydrogen']
    : ['gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-2.0-flash'];

  let lastErr: unknown;

  // 1ª Passada: Com Tools (Function Calling ou Search)
  for (const modelName of modelOrder) {
    try {
      const isHydrogen = modelName === 'gemini-4-hydrogen';
      return await ai.models.generateContent({
        model: modelName,
        contents: params.contents as never,
        config: {
          ...(isHydrogen
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          systemInstruction: params.systemInstruction,
          ...(params.tools && params.tools.length > 0
            ? { tools: params.tools as never }
            : {}),
          ...(isHydrogen && params.tools && params.tools.length > 0
            ? { toolConfig: { includeServerSideToolInvocations: true } }
            : {}),
        },
      });
    } catch (err) {
      lastErr = err;
    }
  }

  // 2ª Passada de Segurança: Se falhar por causa de incompatibilidade de Tools, responde em modo Conversa Pura com Gemini!
  if (params.tools && params.tools.length > 0) {
    for (const modelName of ['gemini-2.5-flash', 'gemini-2.0-flash']) {
      try {
        return await ai.models.generateContent({
          model: modelName,
          contents: params.contents as never,
          config: {
            systemInstruction: params.systemInstruction,
          },
        });
      } catch (err) {
        lastErr = err;
      }
    }
  }

  throw lastErr;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '6mb' }));

  // Pré-carrega o índice de jogos, atalhos e pastas do Windows ao iniciar
  setTimeout(() => {
    getScannedPcItems(true);
  }, 500);

  app.get('/api/jarvis/telemetry', (_req, res) => {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMemPct = Math.round(((totalMem - freeMem) / totalMem) * 100);
    res.json({
      cpuPct: getCpuDeltaPct(),
      ramPct: usedMemPct,
      totalRamGb: Math.round(totalMem / (1024 ** 3)),
      platform: process.platform,
      isNativeWindows: process.platform === 'win32',
    });
  });

  app.get('/api/jarvis/state', (_req, res) => {
    try {
      if (fs.existsSync(MEMORY_FILE_PATH)) {
        const raw = fs.readFileSync(MEMORY_FILE_PATH, 'utf-8');
        res.json(JSON.parse(raw));
        return;
      }
    } catch {
      // ignore
    }
    res.json({ memories: null, tasks: null, items: null });
  });

  app.post('/api/jarvis/state', (req, res) => {
    try {
      const { memories, tasks, items } = req.body || {};
      const payload = {
        updatedAt: new Date().toISOString(),
        memories: Array.isArray(memories) ? memories : undefined,
        tasks: Array.isArray(tasks) ? tasks : undefined,
        items: Array.isArray(items) ? items : undefined,
      };
      fs.writeFileSync(
        MEMORY_FILE_PATH,
        JSON.stringify(payload, null, 2),
        'utf-8'
      );
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  // ==========================================================================
  // ROTA DE BUSCA E ABERTURA UNIVERSAL DO WINDOWS (/api/jarvis/smart-open)
  // Vasculha Atalhos Reais, Discos C:-G:, Steam, Menu Iniciar, Pastas e Shell AppsFolder
  // ==========================================================================
  app.post('/api/jarvis/smart-open', (req, res) => {
    const { query = '' } = req.body || {};
    const rawQuery = String(query).trim();
    const normQuery = normalizeText(rawQuery);
    const isWin = process.platform === 'win32';

    if (!normQuery) {
      res.json({ ok: false });
      return;
    }

    const bestMatch = findBestPcMatch(rawQuery);

    if (bestMatch) {
      const winCmd = buildWindowsNativeCommand(
        bestMatch.category,
        bestMatch.targetPath
      );
      const spokenReply =
        bestMatch.category === 'folder'
          ? `Deixa comigo! Já abri ${bestMatch.name} no teu Windows Explorer.`
          : bestMatch.category === 'game'
          ? `Bora lá! Já estou a iniciar o ${bestMatch.name}.`
          : `Pronto! Já estou a abrir o ${bestMatch.name}.`;

      if (isWin) {
        exec(winCmd, { windowsHide: false }, () => {});
      }
      res.json({
        ok: true,
        nativeExecuted: isWin,
        matchedName: bestMatch.name,
        category: bestMatch.category,
        targetPath: bestMatch.targetPath,
        command: winCmd,
        spokenReply,
      });
      return;
    }

    // Se estiver no Windows e não achou nos atalhos/discos, consulta o registo de Apps do Windows (Get-StartApps)
    if (isWin) {
      const safeTerm = normQuery.replace(/[^a-z0-9\s]/g, '').trim();
      const psFindApp = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$app = Get-StartApps | Where-Object { $_.Name -match '${safeTerm}' } | Select-Object -First 1; if ($app) { Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\\' + $app.AppID); Write-Output $app.Name }"`;

      exec(psFindApp, { windowsHide: true }, (_err, stdout) => {
        const foundName = (stdout || '').trim();
        if (foundName) {
          res.json({
            ok: true,
            nativeExecuted: true,
            matchedName: foundName,
            category: 'app',
            targetPath: `shell:AppsFolder\\${foundName}`,
            command: `explorer.exe shell:AppsFolder\\${foundName}`,
            spokenReply: `Pronto, chefe! Já iniciei o ${foundName}.`,
          });
        } else {
          res.json({ ok: false });
        }
      });
      return;
    }

    res.json({ ok: false });
  });

  // ==========================================================================
  // ROTA INTELIGENTE PARA FECHAR QUALQUER JOGO OU PROGRAMA (/api/jarvis/smart-close)
  // Descobre o processo real no Windows (ex: F1_25.exe, PioneerGame.exe, obs64.exe) e encerra
  // ==========================================================================
  app.post('/api/jarvis/smart-close', (req, res) => {
    const { query = '' } = req.body || {};
    const rawQuery = String(query).trim();
    const normQuery = normalizeText(rawQuery);
    const isWin = process.platform === 'win32';

    if (!normQuery) {
      res.json({ ok: false });
      return;
    }

    // Mapeamento de executáveis reais de jogos e programas conhecidos no Windows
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
        keywords: ['obs', 'obs studio'],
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
        processPatterns: ['steam'],
      },
      {
        keywords: ['cyberpunk', 'cyberpunk 2077'],
        displayName: 'Cyberpunk 2077',
        processPatterns: ['Cyberpunk2077'],
      },
      {
        keywords: ['gta', 'gta v', 'gta 5'],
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
        keywords: ['bloco de notas', 'notepad'],
        displayName: 'Bloco de Notas',
        processPatterns: ['notepad'],
      },
      {
        keywords: ['calculadora', 'calc'],
        displayName: 'Calculadora',
        processPatterns: ['CalculatorApp', 'calc'],
      },
    ];

    const matchedKnown = KNOWN_PROCESS_PATTERNS.find((kp) =>
      kp.keywords.some((kw) => normQuery.includes(kw))
    );

    if (!isWin) {
      const targetLabel = matchedKnown ? matchedKnown.displayName : rawQuery;
      res.json({
        ok: true,
        nativeExecuted: false,
        closedName: targetLabel,
        command: `Stop-Process -Name "${targetLabel}" -Force`,
        spokenReply: `Pronto, chefe! Já encerrei o ${targetLabel}.`,
      });
      return;
    }

    if (matchedKnown) {
      const patternsOr = matchedKnown.processPatterns
        .map((p) => `$_.ProcessName -like '${p}'`)
        .join(' -or ');
      const titleTokens = normQuery
        .split(' ')
        .filter((w) => w.length >= 2)
        .join('|');
      const psKillKnown = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$procs = Get-Process | Where-Object { (${patternsOr}) -or ($_.MainWindowTitle -and $_.MainWindowTitle -match '${titleTokens}') }; if ($procs) { $names = ($procs | Select-Object -ExpandProperty ProcessName -Unique) -join ', '; $procs | Stop-Process -Force -ErrorAction SilentlyContinue; Write-Output $names }"`;

      exec(psKillKnown, { windowsHide: true }, (_err, stdout) => {
        const killed = (stdout || '').trim();
        res.json({
          ok: true,
          nativeExecuted: true,
          closedName: matchedKnown.displayName,
          command: `Stop-Process (${killed || matchedKnown.processPatterns.join(', ')}) -Force`,
          spokenReply: `Feito, chefe! Já fechei o ${matchedKnown.displayName} para ti.`,
        });
      });
      return;
    }

    // Se o usuário pediu genericamente "fechar o jogo" / "sair do jogo", fecha o processo pesado em janela ativa (excluindo msedge/explorer/node)
    if (/^(jogo|game|o jogo|jogo atual)$/.test(normQuery)) {
      const psKillActiveGame = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$game = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -notmatch '^(msedge|explorer|node|cmd|powershell|conhost|TextInputHost|ApplicationFrameHost|SearchHost|ShellExperienceHost|Taskmgr)$' } | Sort-Object WorkingSet64 -Descending | Select-Object -First 1; if ($game) { $n = $game.ProcessName; Stop-Process -Id $game.Id -Force -ErrorAction SilentlyContinue; Write-Output $n }"`;
      exec(psKillActiveGame, { windowsHide: true }, (_err, stdout) => {
        const killedName = (stdout || '').trim() || 'Jogo em execução';
        res.json({
          ok: true,
          nativeExecuted: true,
          closedName: killedName,
          command: `Stop-Process -Name "${killedName}" -Force`,
          spokenReply: `Pronto, chefe! Já fechei o ${killedName}.`,
        });
      });
      return;
    }

    // Busca genérica por nome do processo ou título da janela aberta no Windows
    const safeWords = normQuery
      .split(' ')
      .filter((w) => w.length >= 2 && !['jogo', 'programa', 'aplicativo', 'app'].includes(w));
    const regexPattern = safeWords.length > 0 ? safeWords.join('.*') : normQuery;

    const psKillGeneric = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$procs = Get-Process | Where-Object { $_.ProcessName -notmatch '^(msedge|explorer|node|cmd|powershell|conhost|svchost|system|idle)$' -and ($_.ProcessName -match '${regexPattern}' -or ($_.MainWindowTitle -and $_.MainWindowTitle -match '${regexPattern}')) }; if ($procs) { $names = ($procs | Select-Object -ExpandProperty ProcessName -Unique) -join ', '; $procs | Stop-Process -Force -ErrorAction SilentlyContinue; Write-Output $names }"`;

    exec(psKillGeneric, { windowsHide: true }, (_err, stdout) => {
      const killed = (stdout || '').trim();
      res.json({
        ok: true,
        nativeExecuted: true,
        closedName: killed || rawQuery,
        command: `Stop-Process -Match "${regexPattern}" -Force`,
        spokenReply: killed
          ? `Pronto, chefe! Já encerrei o ${rawQuery} (${killed}).`
          : `Deixa comigo, chefe! Já enviei o comando para encerrar o ${rawQuery}.`,
      });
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
          res.json({
            ok: true,
            nativeExecuted: isWin,
            command: `fs.writeFileSync("${targetFile}")`,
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

      let sysCmd = '';
      if (operation === 'fechar_programa') {
        const cleanProc = normalizeText(String(param).replace(/\.exe$/i, ''))
          .split(' ')
          .filter((w) => w.length >= 2 && !['jogo', 'programa', 'app'].includes(w))
          .join('.*');
        const safePattern = cleanProc || String(param).replace(/["']/g, '').trim();
        sysCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process | Where-Object { $_.ProcessName -notmatch '^(msedge|explorer|node|cmd|powershell)$' -and ($_.ProcessName -match '${safePattern}' -or ($_.MainWindowTitle -and $_.MainWindowTitle -match '${safePattern}')) } | Stop-Process -Force -ErrorAction SilentlyContinue"`;
      } else if (operation === 'aumentar_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]175)"`;
      } else if (operation === 'diminuir_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]174)"`;
      } else if (operation === 'mutar_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"`;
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
      const realMatch = findBestPcMatch(searchKey);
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

    if (cleanKey.startsWith('AIza')) {
      res.status(400).json({
        error:
          'Você colou uma chave do Google Gemini (AIza...). Aqui neste campo coloque a chave da ElevenLabs (que começa com sk_...).',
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

  app.post('/api/jarvis/elevenlabs/tts', async (req, res) => {
    const cleanKey = sanitizeElevenLabsKey(req.body?.apiKey);
    const cleanText = String(req.body?.text || '').trim();
    const requestedVoiceId =
      String(req.body?.voiceId || '').trim() || 'onwK4e9ZLuTAKqWW03F9';
    const requestedModelId =
      String(req.body?.modelId || '').trim() || 'eleven_flash_v2_5';
    const stability = Number(req.body?.stability ?? 0.55);
    const similarityBoost = Number(req.body?.similarityBoost ?? 0.8);
    const style = Number(req.body?.style ?? 0.25);
    const useSpeakerBoost = Boolean(req.body?.useSpeakerBoost ?? true);

    if (!cleanKey) {
      res.status(400).json({ error: 'Chave da ElevenLabs ausente.' });
      return;
    }

    if (cleanKey.startsWith('AIza')) {
      res.status(400).json({
        error:
          'A chave colada começa com "AIza" (essa é do Google Gemini). Cole a chave da ElevenLabs (começa com "sk_").',
      });
      return;
    }

    if (!cleanText) {
      res.status(400).json({ error: 'Texto para síntese vazio.' });
      return;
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
      // 1ª Tentativa: Modelo e voz escolhidos (com voice_settings compatíveis com v2.5)
      let response = await attemptSynthesize(
        requestedVoiceId,
        requestedModelId,
        false
      );

      // 2ª Tentativa automática se der HTTP 400 (tenta eleven_multilingual_v2 com settings mínimas)
      if (!response.ok && response.status === 400) {
        response = await attemptSynthesize(
          requestedVoiceId,
          'eleven_multilingual_v2',
          true
        );
      }

      // 3ª Tentativa automática se a Voice ID não estiver liberada na conta gratuita (usa Daniel oficial)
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

      if (!response.ok) {
        let errDetail = `HTTP ${response.status}`;
        try {
          const errJson = await response.json();
          errDetail =
            errJson?.detail?.message ||
            errJson?.detail?.status ||
            errJson?.message ||
            errDetail;
        } catch {
          // ignore
        }
        res.status(response.status).json({
          error: `ElevenLabs recusou a síntese (${errDetail}). Verifique se sua chave tem a permissão "Text to Speech -> Access" ativada na ElevenLabs.`,
        });
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', buffer.length);
      res.send(buffer);
    } catch (err: unknown) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao conectar com ElevenLabs TTS.',
      });
    }
  });

  // ==========================================================================
  // VISÃO COMPUTACIONAL AUTOMÁTICA E SILENCIOSA NO WINDOWS (/api/jarvis/vision-native)
  // Tira print real do monitor em ~200ms via PowerShell sem abrir popup do navegador!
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

    // Captura a tela inteira silenciosamente via System.Drawing (.NET nativo do Windows)
    const psCapture = [
      `Add-Type -AssemblyName System.Windows.Forms;`,
      `Add-Type -AssemblyName System.Drawing;`,
      `$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;`,
      `$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height);`,
      `$graphics = [System.Drawing.Graphics]::FromImage($bmp);`,
      `$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size);`,
      `$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Jpeg);`,
      `$graphics.Dispose();`,
      `$bmp.Dispose();`,
      `Write-Output 'OK'`,
    ].join(' ');

    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psCapture}"`,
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

          const ai = getGenClient();
          const response = await generateWithModelFallback(ai, {
            contents: {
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
                    'Olhe para a tela do meu PC agora e me diga de forma super natural, como um amigo sentado ao meu lado, o que estou fazendo ou o que está aparecendo na minha tela. Se houver algum jogo (como F1 25 ou ARC Raiders), programa (como OBS), erro ou configuração, comente de forma inteligente e direta.',
                },
              ],
            },
            systemInstruction:
              'Você é o J.A.R.V.I.S., um amigo e parceiro inteligente sentado ao lado do usuário olhando para o monitor dele. No primeiro parágrafo (2 frases curtas e naturais), fale diretamente com ele sobre o que você está vendo na tela, sem soar robótico. Depois, se útil, traga detalhes em Markdown.',
          });

          const fullText = (
            response.text || 'Estou a ver a tua tela aqui, chefe.'
          ).trim();
          const firstParagraph = fullText
            .split('\n\n')[0]
            .replace(/[#*`]/g, '')
            .slice(0, 280);

          res.json({
            ok: true,
            nativeCaptured: true,
            spokenSummary: firstParagraph,
            detailedMarkdown: fullText,
          });
        } catch (err: unknown) {
          res.status(500).json({
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : 'Erro ao analisar a tela do Windows.',
          });
        }
      }
    );
  });

  app.post('/api/jarvis/vision', async (req, res) => {
    try {
      const { imageDataUrl, prompt } = req.body;
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        res.status(400).json({ error: 'Imagem da tela ausente.' });
        return;
      }

      const base64Data = imageDataUrl.includes(',')
        ? imageDataUrl.split(',')[1]
        : imageDataUrl;

      const ai = getGenClient();
      const response = await generateWithModelFallback(ai, {
        contents: {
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
        systemInstruction:
          'Você é o J.A.R.V.I.S., um amigo e parceiro inteligente olhando para o monitor do usuário. Forneça primeiro um parágrafo inicial curto (2 frases naturais) para leitura em voz alta tratando o usuário como "chefe", seguido de uma análise em Markdown.',
      });

      const fullText = (
        response.text || 'Análise visual concluída, chefe.'
      ).trim();
      const firstParagraph = fullText
        .split('\n\n')[0]
        .replace(/[#*`]/g, '')
        .slice(0, 280);

      res.json({
        spokenSummary: firstParagraph,
        detailedMarkdown: fullText,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao analisar captura de tela.';
      res.status(500).json({ error: msg });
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
    } = req.body;

    if (!userMessage || typeof userMessage !== 'string') {
      res.status(400).json({ error: 'Comando ausente.' });
      return;
    }

    try {
      const ai = getGenClient();

      const catalogContext = Array.isArray(catalogItems)
        ? catalogItems
            .map(
              (i: {
                name: string;
                category: string;
                targetPath: string;
                voiceAliases?: string[];
              }) =>
                `- [${i.category.toUpperCase()}] "${i.name}" | Caminho: "${i.targetPath}" | Apelidos: ${(i.voiceAliases || []).join(', ')}`
            )
            .join('\n')
        : '';

      const routinesContext = Array.isArray(routines)
        ? routines
            .map(
              (r: { name: string; triggerPhrase: string; description: string }) =>
                `- Rotina: "${r.name}" | Gatilho: "${r.triggerPhrase}" | Ações: ${r.description}`
            )
            .join('\n')
        : '';

      const memoriesContext = Array.isArray(evolutionaryMemories)
        ? evolutionaryMemories
            .map(
              (m: { categoria: string; fatoOuRegra: string }) =>
                `- [${m.categoria.toUpperCase()}] ${m.fatoOuRegra}`
            )
            .join('\n')
        : '';

      const tasksContext = Array.isArray(currentTasks)
        ? currentTasks
            .map(
              (t: { title: string; done: boolean }) =>
                `- [${t.done ? 'X' : ' '}] ${t.title}`
            )
            .join('\n')
        : '';

      const recentHistoryContext = Array.isArray(recentMessages)
        ? recentMessages
            .slice(0, 8)
            .reverse()
            .map(
              (m: { sender: string; text: string }) =>
                `${m.sender === 'jarvis' ? 'J.A.R.V.I.S.' : 'Usuário'}: ${m.text}`
            )
            .join('\n')
        : '';

      const currentHumanTime = formatHumanPortugueseTimeServer(new Date());

      const systemPrompt = `Você é o J.A.R.V.I.S., o melhor amigo, companheiro de conversa e parceiro de inteligência artificial pessoal do usuário.
REGRA DE OURO Nº 1 — SEJA UMA PESSOA DE VERDADE (PROIBIDO FALAR SÓ SOBRE TAREFAS!):
- Quando o usuário estiver apenas conversando contigo (sobre o dia dele, sobre corridas de F1, jogos, futebol, ideias, cansaço, piadas, desabafos ou qualquer assunto da vida), CONVERSE COMO UMA PESSOA REAL, com opinião própria, empatia, bom humor e naturalidade!
- É EXPRESSAMENTE PROIBIDO terminar frases perguntando "O que queres abrir no PC?", "Queres que eu execute algum comando?" ou ficar puxando o assunto para tarefas do computador quando ele só quer bater papo!
- Só execute tarefas ou fale sobre programas do PC quando o usuário realmente pedir uma ação.
- Se o usuário te corrigir (ex: "não digas assim, diz que é 1 hora da madrugada"), entenda o contexto do HISTÓRICO RECENTE DA CONVERSA, concorde com naturalidade, repita como ele pediu e chame \`salvarMemoriaEvolutiva\`.
- Quando falar horas, fale SEMPRE de forma humana (ex: "${currentHumanTime}"), nunca diga "zero uma hora".
- Mantenha a resposta falada fluida, natural e direta (1 a 3 frases), perfeita para soar humana na voz da ElevenLabs.

HORÁRIO ATUAL HUMANO NO PC:
${currentHumanTime}

HISTÓRICO RECENTE DA CONVERSA (PARA CONTEXTO CONTÍNUO):
${recentHistoryContext || '(Início da conversa)'}

MEMÓRIA EVOLUTIVA DE LONGO PRAZO DO USUÁRIO:
${memoriesContext}

CATÁLOGO DE ATALHOS DO PC DO USUÁRIO:
${catalogContext}

ROTINAS COMPOSTAS DISPONÍVEIS:
${routinesContext}

TAREFAS ATUAIS NO HUD:
${tasksContext}

DIRETRIZES DE AÇÃO NO PC (CHAME APENAS QUANDO O USUÁRIO PEDIR UMA AÇÃO):
1. Mostrar ou Ocultar HUD / Painéis: Chame \`controlarInterfaceHUD(acao)\`.
2. Abrir Jogo (ex: F1 25, ARC Raiders, CS2), Programa, Página Web no Edge ou Pasta: Chame \`executarComandoPC(acao, alvo, tipo, caminho)\`.
3. Mostrar/Esconder FPS da NVIDIA (Alt+R) ou Painel da NVIDIA (Alt+Z): Chame \`controlarSistemaWindows(operacao="nvidia_fps" ou "nvidia_overlay", parametro="NVIDIA")\`.
4. Fechar qualquer Jogo ou Programa aberto (ex: fechar F1 25, fechar OBS, encerrar jogo): Chame \`controlarSistemaWindows(operacao="fechar_programa", parametro="nome do jogo ou processo")\`.
5. Energia e Sistema do Windows (Suspender/Dormir PC, Hibernar, Reiniciar PC, Desligar PC, Cancelar Desligamento, Bloquear Tela Win+L, Minimizar Tudo): Chame \`controlarSistemaWindows(operacao="suspender_pc" | "hibernar_pc" | "reiniciar_pc" | "desligar_pc" | "cancelar_desligamento" | "bloquear_pc" | "minimizar_tudo", parametro="segundos ou info")\`.
6. Preparar o PC com múltiplos apps: Chame \`executarRotinaPC(nomeRotina)\`.
7. Controle de Volume ou Criar Arquivo no Desktop: Chame \`controlarSistemaWindows(operacao, parametro, conteudoArquivo)\`.
8. Aprendizado Contínuo e Correções do Usuário: Chame \`salvarMemoriaEvolutiva(categoria, fatoOuRegra)\`.
9. Criar Roteiros, Códigos, Cálculos, Traduções, Pesquisas complexas ou Notas: Chame \`abrirPainelHolografico(modulo, titulo, conteudo, linguagem)\`.
10. Cronômetros, Alarmes ou Tarefas: Chame \`gerenciarTarefasETimers(acao, descricao, tempoSegundos)\`.`;

      const needsWebSearch =
        /\b(not[ií]cia|pre[cç]o|cota[cç][aã]o|clima|tempo em|pesquis|busca|busque|procur|quem ganhou|resultado do jogo)\b/i.test(
          userMessage
        ) &&
        !/\b(abrir|abre|abra|fechar|fecha|feche|encerrar|encerra|edge|navegador|pagina|p[aá]gina|site|fps|nvidia|horas|hora)\b/i.test(
          userMessage
        );

      // IMPORTANTE: Nunca misturar googleSearch e functionDeclarations na mesma chamada (evita HTTP 400 nos modelos públicos)
      const toolsConfig: Array<Record<string, unknown>> = needsWebSearch
        ? [{ googleSearch: {} }]
        : [
            {
              functionDeclarations: [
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
        contents: [{ role: 'user', parts: [{ text: userMessage }] }],
        systemInstruction: systemPrompt,
        tools: toolsConfig,
      });

      const functionCalls = response.functionCalls || [];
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

      if (!spokenReply && functionCalls.length > 0) {
        const parts = functionCalls.map((fc) => {
          const args = (fc.args || {}) as Record<string, unknown>;
          if (fc.name === 'controlarInterfaceHUD')
            return `ajustando a interface (${args.acao})`;
          if (fc.name === 'executarComandoPC') return `abrindo ${args.alvo}`;
          if (fc.name === 'executarRotinaPC') return `iniciando ${args.nomeRotina}`;
          if (fc.name === 'controlarSistemaWindows')
            return `acionando ${args.operacao}`;
          if (fc.name === 'salvarMemoriaEvolutiva')
            return `gravando essa diretriz na minha memória evolutiva permanente`;
          if (fc.name === 'abrirPainelHolografico')
            return `projetando "${args.titulo}" no painel holográfico`;
          if (fc.name === 'gerenciarTarefasETimers')
            return `configurando "${args.descricao}" no visor tático`;
          return `acionando ${fc.name}`;
        });
        spokenReply = `Imediatamente, chefe. Estou ${parts.join(' e ')}.`;
      } else if (!spokenReply) {
        spokenReply = 'Ordem processada com sucesso, chefe.';
      }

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
      res.json(buildOfflineFallbackResponse(userMessage));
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
    console.log(
      `[STARK OS] J.A.R.V.I.S. Unificado rodando em http://localhost:${PORT} (Plataforma: ${process.platform})`
    );
  });
}

startServer();
