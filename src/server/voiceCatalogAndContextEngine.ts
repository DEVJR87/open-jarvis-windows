import path from 'path';
import {
  type ScannedPcItem,
  type LnkInspectionResult,
  normalizeText,
  getScannedPcItems,
  findBestPcMatchWithScore,
  buildWindowsNativeSpec,
  isSpotifyProtocolAvailable,
  isExplicitSpotifyItemSecurityViolation,
  getCanonicalSystem32TaskmgrPath,
  isExplicitTaskManagerItemSecurityViolation,
  isDangerousOrUncWindowsPath,
  isBlockedRawInterpreterOrScript,
} from './windowsAutomation';
import { validateHolographicPanelIntent } from './hardwareTelemetryEngine';
import {
  type AuthorizedAudioAppAllowlistEntry,
  type WindowsAudioSessionQueryResult,
  type WindowsAudioSessionControlResult,
  resolveAuthorizedAudioAppTarget,
  validateRequestedAudioVolumePercent,
} from './windowsAudioSessionEngine';

export type VoiceCatalogSpokenReplySanitizer = (
  text: string,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
) => string;

let activeVoiceCatalogSpokenReplySanitizer: VoiceCatalogSpokenReplySanitizer | null =
  null;

export function registerVoiceCatalogSpokenReplySanitizer(
  fn: VoiceCatalogSpokenReplySanitizer
): void {
  activeVoiceCatalogSpokenReplySanitizer = fn;
}

export function isVoiceCatalogSpokenReplySanitizerRegistered(): boolean {
  return activeVoiceCatalogSpokenReplySanitizer !== null;
}

/**
 * Fallback defensivo utilizado exclusivamente quando `voiceCatalogAndContextEngine.ts`
 * é importado isoladamente em testes unitários sem carregar `server.ts`.
 * NOTA: Não substitui `sanitizeChefeByMemory` do servidor (que também consulta o estado
 * persistido em disco); aplica apenas as regras explícitas recebidas em `evolutionaryMemories`.
 */
function fallbackSanitizeVoiceCatalogSpokenReply(
  text: string,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
): string {
  if (!Array.isArray(evolutionaryMemories) || evolutionaryMemories.length === 0) {
    return text;
  }
  const rules = evolutionaryMemories
    .map((m) => String(m?.fatoOuRegra || '').trim())
    .filter(Boolean);
  if (rules.length === 0) return text;
  const combinedRaw = rules.join(' | ');
  const combinedNorm = combinedRaw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const preferredMatch = combinedRaw.match(
    /\b(?:chamar(?:-me)?|chame(?:-me)?|tratar(?:-me)?|trate(?:-me)?|tratado)\s+(?:o\s+(?:utilizador|usu[aá]rio|operador)\s+)?(?:sempre\s+|apenas\s+|s[oó]\s+)?(?:de|por|como)\s+["']?([A-ZÀ-Ý][a-zà-ÿ]{1,20})["']?/i
  );
  const preferredName =
    preferredMatch?.[1] && !/^chefe$/i.test(preferredMatch[1])
      ? preferredMatch[1]
      : '';

  const avoidsChefe =
    Boolean(preferredName) ||
    /(?:nao|nunca|jamais|evit(?:e|ar|ando)|par(?:e|ar|ou)|deix(?:e|ar)\s+de|sem|proibid[oa])[^|.;]{0,45}\bchefe\b/.test(
      combinedNorm
    ) ||
    /\bchefe\b[^|.;]{0,35}(?:proibid[oa]|banid[oa]|nunca|nao\s+usar|evitar)/.test(
      combinedNorm
    );

  if (!avoidsChefe) return text;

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

function sanitizeVoiceCatalogReply(
  text: string,
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>
): string {
  return activeVoiceCatalogSpokenReplySanitizer
    ? activeVoiceCatalogSpokenReplySanitizer(text, evolutionaryMemories)
    : fallbackSanitizeVoiceCatalogSpokenReply(text, evolutionaryMemories);
}

export type AuthorizedCustomCatalogProvider = () => ScannedPcItem[];

let activeAuthorizedCustomCatalogProvider: AuthorizedCustomCatalogProvider | null =
  null;

export function registerAuthorizedCustomCatalogProvider(
  fn: AuthorizedCustomCatalogProvider
): void {
  activeAuthorizedCustomCatalogProvider = fn;
}

export function isAuthorizedCustomCatalogProviderRegistered(): boolean {
  return activeAuthorizedCustomCatalogProvider !== null;
}

function invokeAuthorizedCustomCatalogItems(): ScannedPcItem[] {
  if (!activeAuthorizedCustomCatalogProvider) {
    return [];
  }
  return activeAuthorizedCustomCatalogProvider();
}

// ============================================================================
// V6-B4 — ETAPA 1.3: VOCABULÁRIO INTELIGENTE, RESOLUÇÃO DETERMINÍSTICA DE
// JOGOS/APLICAÇÕES (INCLUINDO ROB RUN), COMPREENSÃO CONTEXTUAL E DIAGNÓSTICO
// ============================================================================

export type VoiceRecognitionFailureKind =
  | 'NONE'
  | 'FALHA_A_TRANSCRICAO_SUSPEITA'
  | 'FALHA_B_INTENCAO'
  | 'FALHA_C_ALVO';

export interface VoiceRecognitionDiagnostic {
  failureKind: VoiceRecognitionFailureKind;
  speechLang: 'pt-PT' | 'pt-BR';
  recognizedText: string;
  normalizedText: string;
  identifiedIntent: string;
  identifiedTarget: string;
  rejectionOrAmbiguityReason: string;
}

export function createVoiceDiagnostic(params: {
  speechLang?: string;
  recognizedText: string;
  normalizedText: string;
  identifiedIntent?: string;
  identifiedTarget?: string;
  failureKind?: VoiceRecognitionFailureKind;
  rejectionOrAmbiguityReason?: string;
}): VoiceRecognitionDiagnostic {
  const lang: 'pt-PT' | 'pt-BR' =
    String(params.speechLang || '').toLowerCase() === 'pt-br'
      ? 'pt-BR'
      : 'pt-PT';
  const diag: VoiceRecognitionDiagnostic = {
    failureKind: params.failureKind || 'NONE',
    speechLang: lang,
    recognizedText: String(params.recognizedText || '')
      .trim()
      .slice(0, 180),
    normalizedText: String(params.normalizedText || '')
      .trim()
      .slice(0, 180),
    identifiedIntent: String(params.identifiedIntent || 'conversacional').trim(),
    identifiedTarget: String(params.identifiedTarget || '').trim(),
    rejectionOrAmbiguityReason: String(
      params.rejectionOrAmbiguityReason || ''
    ).trim(),
  };

  if (diag.failureKind !== 'NONE') {
    console.info(
      `[STARK VOICE DIAG] kind=${diag.failureKind} | lang=${diag.speechLang} | intent=${diag.identifiedIntent} | target="${diag.identifiedTarget}" | reason=${diag.rejectionOrAmbiguityReason}`
    );
  }
  return diag;
}

export interface DeterministicCatalogAliasGroup {
  id: string;
  canonicalName: string;
  canonicalCloseQuery: string;
  category: 'game' | 'app';
  defaultTargetPath?: string;
  exactAliases: string[];
  shortOrContextualAliases: string[];
  conditionalPhoneticAliases?: string[];
}

export const DETERMINISTIC_CATALOG_ALIAS_GROUPS: DeterministicCatalogAliasGroup[] =
  [
    {
      id: 'alias-robrun',
      canonicalName: 'Rob Run',
      canonicalCloseQuery: 'rob run',
      category: 'game',
      exactAliases: [
        'rob run',
        'robrun',
        'rob-run',
        'rob run.exe',
        'robrun.exe',
        'rob run exe',
        'robrun exe',
        'processo rob run',
        'processo robrun',
        'robo run',
        'robô run',
        'hobby run',
        'hobi run',
        'roby run',
        'robi run',
        'robbie run',
        'robe run',
        'robe ran',
        'bob run',
        'rob ran',
        'rob-ran',
        'rob ram',
        'rob rum',
        'rob ron',
        'rob rom',
        'rob ren',
        'robe ren',
        'roby ren',
        'robi ren',
        'robo ren',
        'robo ran',
        'robo ram',
        'robo rum',
        'hobby ran',
        'hobby ram',
        'hobi ran',
        'roby ran',
        'robi ran',
        'roberun',
        'roberan',
        'robiran',
        'robirane',
        'rôbe run',
        'rôb run',
        'jogo rob run',
        'jogo robrun',
        'jogo rob',
        'jogo do rob',
        'jogo do rob run',
        'game rob run',
        'game rob',
      ],
      shortOrContextualAliases: [
        'rob',
        'robe',
        'roby',
        'robi',
        'robbie',
        'robin',
        'robo',
        'robô',
      ],
      conditionalPhoneticAliases: ['roblox', 'jogo roblox'],
    },
    {
      id: 'alias-efootball',
      canonicalName: 'eFootball',
      canonicalCloseQuery: 'efootball',
      category: 'game',
      exactAliases: [
        'efootball',
        'e football',
        'e-football',
        'efootball.exe',
        'efootball exe',
        'efootball 2024',
        'efootball 2025',
        'efootball 2026',
        'efutebol',
        'efutebol 2024',
        'efutebol 2025',
        'efutebol 2026',
        'e futebol',
        'e futebol 2024',
        'e futebol 2025',
        'e futebol 2026',
        'e-futebol',
        'e-futebol 2024',
        'e-futebol 2025',
        'e-futebol 2026',
        'é futebol',
        'eh futebol',
        'ifutebol',
        'i futebol',
        'i futebol 2024',
        'i futebol 2025',
        'i futebol 2026',
        'i-futebol',
        'ifootball',
        'i football',
        'i-football',
        'in football',
        'em futebol',
        'en football',
        'and football',
        'df football',
        'df-football',
        'df football 2024',
        'df football 2025',
        'df football 2026',
        'df futebol',
        'df-futebol',
        'df futebol 2024',
        'df futebol 2025',
        'df futebol 2026',
        'de football',
        'de-football',
        'de futebol',
        'de-futebol',
        'd football',
        'd-football',
        'd futebol',
        'd-futebol',
        'the football',
        'efutbol',
        'e futbol',
        'ifutbol',
        'i futbol',
        'e foot ball',
        'i foot ball',
        'jogo efootball',
        'jogo do efootball',
        'jogo e football',
        'jogo efutebol',
        'jogo e futebol',
        'jogo do e futebol',
        'jogo e-futebol',
        'jogo do e-futebol',
        'jogo df football',
        'jogo do df football',
        'jogo i futebol',
        'jogo do i futebol',
        'jogo ifutebol',
        'jogo i football',
      ],
      shortOrContextualAliases: [],
      conditionalPhoneticAliases: [
        'futebol',
        'o futebol',
        'jogo de futebol',
        'o jogo de futebol',
        'jogo do futebol',
        'o jogo do futebol',
        'pes',
        'jogo pes',
      ],
    },
    {
      id: 'alias-arc-raiders',
      canonicalName: 'ARC Raiders',
      canonicalCloseQuery: 'arc raiders',
      category: 'game',
      exactAliases: [
        'arc raiders',
        'arcraiders',
        'ark raiders',
        'arkraiders',
        'arc raider',
        'ark raider',
        'jogo arc raiders',
      ],
      shortOrContextualAliases: ['arc', 'raiders'],
    },
    {
      id: 'alias-cs2',
      canonicalName: 'Counter-Strike 2',
      canonicalCloseQuery: 'cs2',
      category: 'game',
      exactAliases: [
        'counter strike 2',
        'counter-strike 2',
        'counter strike',
        'counter-strike',
        'cs 2',
        'cs2',
        'cs go',
        'csgo',
        'jogo cs2',
        'jogo counter strike',
      ],
      shortOrContextualAliases: ['cs'],
    },
    {
      id: 'alias-f1-25',
      canonicalName: 'F1 25',
      canonicalCloseQuery: 'f1 25',
      category: 'game',
      exactAliases: [
        'f1 25',
        'f125',
        'f1 2025',
        'formula 1 25',
        'formula 1 2025',
        'fórmula 1 25',
        'jogo f1 25',
        'jogo de formula 1',
      ],
      shortOrContextualAliases: ['f1', 'formula 1', 'fórmula 1'],
    },
    {
      id: 'alias-cyberpunk',
      canonicalName: 'Cyberpunk 2077',
      canonicalCloseQuery: 'cyberpunk 2077',
      category: 'game',
      exactAliases: [
        'cyberpunk 2077',
        'cyberpunk2077',
        'cyber punk 2077',
        'jogo cyberpunk',
      ],
      shortOrContextualAliases: ['cyberpunk', 'cyber punk'],
    },
    {
      id: 'alias-calculadora',
      canonicalName: 'Calculadora',
      canonicalCloseQuery: 'calculadora',
      category: 'app',
      defaultTargetPath: 'calc.exe',
      exactAliases: [
        'calculadora',
        'calculadora do windows',
        'calc',
        'calc.exe',
        'calc exe',
        'calculator',
        'calculatorapp',
        'calculatorapp.exe',
        'calculatorapp exe',
        'app calculadora',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-notepad',
      canonicalName: 'Bloco de Notas',
      canonicalCloseQuery: 'bloco de notas',
      category: 'app',
      defaultTargetPath: 'notepad.exe',
      exactAliases: [
        'bloco de notas',
        'notepad',
        'notepad.exe',
        'notepad exe',
        'editor de notas',
        'notas do windows',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-vscode',
      canonicalName: 'Visual Studio Code',
      canonicalCloseQuery: 'visual studio code',
      category: 'app',
      exactAliases: [
        'visual studio code',
        'vs code',
        'vscode',
        'code editor',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-discord',
      canonicalName: 'Discord',
      canonicalCloseQuery: 'discord',
      category: 'app',
      exactAliases: ['discord', 'app discord', 'programa discord'],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-steam',
      canonicalName: 'Steam',
      canonicalCloseQuery: 'steam',
      category: 'app',
      exactAliases: ['steam', 'app steam', 'programa steam'],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-spotify',
      canonicalName: 'Spotify',
      canonicalCloseQuery: 'spotify',
      category: 'app',
      defaultTargetPath: 'spotify:',
      exactAliases: [
        'spotify',
        'app spotify',
        'programa spotify',
        'aplicacao spotify',
        'aplicativo spotify',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-taskmgr',
      canonicalName: 'Gestor de Tarefas',
      canonicalCloseQuery: 'taskmgr',
      category: 'app',
      defaultTargetPath: getCanonicalSystem32TaskmgrPath(),
      exactAliases: [
        'gestor de tarefas',
        'o meu gestor de tarefas',
        'meu gestor de tarefas',
        'gerenciador de tarefas',
        'o meu gerenciador de tarefas',
        'meu gerenciador de tarefas',
        'task manager',
        'windows task manager',
        'taskmgr',
        'taskmgr.exe',
        'taskmgr exe',
        'gestor tarefas',
        'gerenciador tarefas',
        'monitor de tarefas',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-youtube',
      canonicalName: 'YouTube',
      canonicalCloseQuery: 'youtube',
      category: 'app',
      defaultTargetPath: 'https://www.youtube.com',
      exactAliases: [
        'youtube',
        'you tube',
        'site youtube',
        'site do youtube',
        'site da youtube',
        'pagina youtube',
        'pagina do youtube',
        'pagina da youtube',
        'youtube no navegador',
        'you tube no navegador',
        'site do you tube',
        'pagina do you tube',
      ],
      shortOrContextualAliases: [],
    },
    {
      id: 'alias-obs',
      canonicalName: 'OBS Studio',
      canonicalCloseQuery: 'obs studio',
      category: 'app',
      exactAliases: ['obs studio', 'obs', 'open broadcaster'],
      shortOrContextualAliases: [],
    },
  ];

export interface ActiveTargetContextEntry {
  name: string;
  canonicalCloseQuery: string;
  category: 'game' | 'app' | 'folder';
  targetPath: string;
  timestampMs: number;
}

const ACTIVE_TARGET_CONTEXT_TTL_MS = 180_000;
let lastActiveTargetContext: ActiveTargetContextEntry | null = null;

export function recordActiveTargetContext(entry: {
  name: string;
  canonicalCloseQuery?: string;
  category: 'game' | 'app' | 'folder';
  targetPath: string;
}): void {
  const cleanName = String(entry.name || '').trim();
  if (!cleanName) return;
  const aliasGroup = DETERMINISTIC_CATALOG_ALIAS_GROUPS.find(
    (g) => normalizeText(g.canonicalName) === normalizeText(cleanName)
  );
  lastActiveTargetContext = {
    name: cleanName,
    canonicalCloseQuery:
      entry.canonicalCloseQuery ||
      aliasGroup?.canonicalCloseQuery ||
      normalizeText(cleanName),
    category: entry.category,
    targetPath: String(entry.targetPath || cleanName).trim(),
    timestampMs: Date.now(),
  };
}

export function clearActiveTargetContextIfMatches(closedTargetName: string): void {
  if (closedTargetName === '*') {
    lastActiveTargetContext = null;
    return;
  }
  if (!lastActiveTargetContext || !closedTargetName) return;
  const normClosed = normalizeText(closedTargetName);
  const normCurrent = normalizeText(lastActiveTargetContext.name);
  const normCurrentClose = normalizeText(
    lastActiveTargetContext.canonicalCloseQuery
  );
  if (
    normClosed &&
    (normClosed === normCurrent ||
      normClosed === normCurrentClose ||
      normCurrent.includes(normClosed) ||
      normClosed.includes(normCurrent))
  ) {
    lastActiveTargetContext = null;
  }
}

export function buildCombinedCatalogItemsForResolution(
  requestCatalogItems?: unknown[]
): ScannedPcItem[] {
  const combined: ScannedPcItem[] = [];

  const addCandidate = (item: ScannedPcItem) => {
    const normName = item.normalizedName || normalizeText(item.name);
    if (!normName) return;
    const normalizedItem: ScannedPcItem = {
      ...item,
      normalizedName: normName,
    };
    const existingIdx = combined.findIndex((existing) =>
      areCatalogItemsSameApplication(existing, normalizedItem)
    );
    if (existingIdx >= 0) {
      const preferred = selectPreferredSameAppCatalogEntry([
        combined[existingIdx],
        normalizedItem,
      ]);
      if (preferred) {
        combined[existingIdx] = preferred;
      }
      return;
    }
    combined.push(normalizedItem);
  };

  for (const scanned of getScannedPcItems(false)) {
    addCandidate(scanned);
  }
  for (const custom of invokeAuthorizedCustomCatalogItems()) {
    addCandidate(custom);
  }
  if (Array.isArray(requestCatalogItems)) {
    for (const raw of requestCatalogItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as {
        id?: string;
        name?: string;
        category?: string;
        targetPath?: string;
      };
      const name = String(r.name || '').trim();
      if (!name) continue;
      const catRaw = String(r.category || 'app')
        .trim()
        .toLowerCase();
      const category: 'game' | 'app' | 'folder' =
        catRaw === 'game' || catRaw === 'folder' ? catRaw : 'app';
      const targetPath = String(r.targetPath || '').trim();
      const normName = normalizeText(name);
      const reqId = String(r.id || '').trim();
      if (
        !targetPath &&
        combined.some(
          (existing) =>
            (reqId && existing.id === reqId) ||
            existing.normalizedName === normName
        )
      ) {
        continue;
      }
      const aliasGroup = DETERMINISTIC_CATALOG_ALIAS_GROUPS.find(
        (g) =>
          normalizeText(g.canonicalName) === normName ||
          g.exactAliases.some((a) => normalizeText(a) === normName)
      );
      const effectivePath =
        targetPath || aliasGroup?.defaultTargetPath || '';
      if (!effectivePath) continue;
      addCandidate({
        id: String(r.id || `req-${normName.replace(/\s+/g, '-')}`),
        name,
        normalizedName: normName,
        category,
        targetPath: effectivePath,
        source: 'Client Catalog',
      });
    }
  }
  return combined;
}

export function stripNaturalOpenTargetAffixes(rawTarget: string): string {
  let cleaned = String(rawTarget || '')
    .trim()
    .replace(/[?.!,;:]+\s*$/g, '')
    .trim();

  for (let i = 0; i < 6; i++) {
    const prev = cleaned;
    cleaned = cleaned
      .replace(
        /\s+(?:a\s+(?:funcionar|dar|rodar|correr|trabalhar|jogar|abrir|arrancar)|para\s+(?:eu\s+)?(?:jogar|usar|ver|trabalhar)|em\s+execu[cç][aã]o|[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a|completamente|por\s+completo|agora\s+mesmo|por\s+favor|por\s+gentileza|se\s+faz\s+favor|para\s+mim|por\s+mim|chefe|j[uú]nior|jarvis|agora|j[aá])$/i,
        ''
      )
      .replace(
        /^(?:[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a|completamente|por\s+completo)\s+/i,
        ''
      )
      .replace(/^(?:-?me|l[aá]|a[ií]|j[aá]|agora)\s+/i, '')
      .replace(
        /^(?:com\s+o|com\s+a|ao|o|a|os|as|um|uma|meu|minha|meus|minhas|este|esta|esse|essa|aquele|aquela|de(?!\s+(?:football|foot\s+ball|futebol|fute\s+bol|futbol|fut\s+bol|fotball)\b(?!\s+manager\b))|do|da|dos|das)\s+/i,
        ''
      )
      .replace(
        /^(?:jogo|game|programa|aplicativo|app|aplicac[aã]o|atalho|processo|processos|execut[aá]vel|ficheiro\s+execut[aá]vel|arquivo\s+execut[aá]vel)(?:\s+(?:de(?!\s+(?:football|foot\s+ball|futebol|fute\s+bol|futbol|fut\s+bol|fotball)\b(?!\s+manager\b))|do|da|dos|das|chamado|intitulado))?\s+/i,
        ''
      )
      .replace(/\.exe$/i, '')
      .trim();
    if (cleaned === prev) break;
  }
  return cleaned;
}

function areCatalogItemsSameApplication(
  a: ScannedPcItem,
  b: ScannedPcItem,
  aliasGroup?: DeterministicCatalogAliasGroup
): boolean {
  if (!a || !b) return false;
  if (a.category !== b.category) return false;

  const pathA = String(a.targetPath || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
  const pathB = String(b.targetPath || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();

  if (pathA && pathB && pathA === pathB) {
    return true;
  }

  const steamMatchA = pathA.match(/^steam:\/\/rungameid\/(\d+)$/i);
  const steamMatchB = pathB.match(/^steam:\/\/rungameid\/(\d+)$/i);
  if (steamMatchA && steamMatchB) {
    return steamMatchA[1] === steamMatchB[1];
  }

  const exeMatchA = pathA.endsWith('.exe')
    ? path.win32.basename(pathA, '.exe').toLowerCase()
    : '';
  const exeMatchB = pathB.endsWith('.exe')
    ? path.win32.basename(pathB, '.exe').toLowerCase()
    : '';
  if (exeMatchA && exeMatchB && exeMatchA !== exeMatchB) {
    return false;
  }

  const normA = (a.normalizedName || normalizeText(a.name))
    .replace(/\s+202[456]$/i, '')
    .replace(/\s+/g, '')
    .trim();
  const normB = (b.normalizedName || normalizeText(b.name))
    .replace(/\s+202[456]$/i, '')
    .replace(/\s+/g, '')
    .trim();

  if (!normA || !normB) return false;
  if (normA === normB) return true;

  if (aliasGroup) {
    const canonicalCompact = normalizeText(aliasGroup.canonicalName).replace(
      /\s+/g,
      ''
    );
    if (normA === canonicalCompact && normB === canonicalCompact) {
      return true;
    }
  }

  return false;
}

function selectPreferredSameAppCatalogEntry(
  candidates: ScannedPcItem[],
  aliasGroup?: DeterministicCatalogAliasGroup
): ScannedPcItem | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  const first = candidates[0];
  const allSameApp = candidates.every((c) =>
    areCatalogItemsSameApplication(first, c, aliasGroup)
  );
  if (!allSameApp) {
    return undefined;
  }

  const scoreLaunchPriority = (item: ScannedPcItem): number => {
    const tp = String(item.targetPath || '').trim().toLowerCase();
    let p = 0;
    if (/^(steam:\/\/rungameid\/|com\.epicgames\.launcher:\/\/)/i.test(tp)) {
      p += 30;
    } else if (tp.endsWith('.exe')) {
      p += /[\\/]microsoft[\\/]windowsapps[\\/]/i.test(tp) ? 5 : 20;
    } else if (tp.endsWith('.lnk') || tp.endsWith('.url')) {
      p += 10;
    }
    if (
      aliasGroup &&
      normalizeText(item.name) === normalizeText(aliasGroup.canonicalName)
    ) {
      p += 5;
    }
    return p;
  };

  return [...candidates].sort(
    (a, b) => scoreLaunchPriority(b) - scoreLaunchPriority(a)
  )[0];
}

export function resolveAliasGroupForTarget(
  rawTarget: string,
  combinedCatalog: ScannedPcItem[],
  options?: { explicitGameContext?: boolean; forClose?: boolean }
): DeterministicCatalogAliasGroup | null {
  const cleaned = stripNaturalOpenTargetAffixes(rawTarget);
  const norm = normalizeText(cleaned)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const compact = norm.replace(/\s+/g, '');
  if (!norm) return null;

  for (const group of DETERMINISTIC_CATALOG_ALIAS_GROUPS) {
    for (const exact of group.exactAliases) {
      const normAlias = normalizeText(exact)
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const compactAlias = normAlias.replace(/\s+/g, '');
      if (norm === normAlias || (compact.length >= 3 && compact === compactAlias)) {
        return group;
      }
    }

    for (const shortAlias of group.shortOrContextualAliases) {
      const normShort = normalizeText(shortAlias).trim();
      if (norm === normShort) {
        if (group.id === 'alias-robrun') {
          const hasOtherRobItemInCatalog = combinedCatalog.some((it) => {
            if (it.isFallbackOnly || it.category === 'folder') return false;
            const n = it.normalizedName || normalizeText(it.name);
            const compactN = n.replace(/\s+/g, '');
            const isRobRunItem =
              n === 'rob run' ||
              n.startsWith('rob run ') ||
              compactN === 'robrun' ||
              compactN.startsWith('robrun20');
            if (isRobRunItem) return false;
            return (
              n.startsWith('rob') ||
              n.split(/\s+/).some((tok) => tok.startsWith('rob'))
            );
          });
          const hasRobRunInCatalogOrContext =
            combinedCatalog.some((it) => {
              const n = it.normalizedName || normalizeText(it.name);
              const compactN = n.replace(/\s+/g, '');
              return (
                n === 'rob run' ||
                n.startsWith('rob run ') ||
                compactN === 'robrun'
              );
            }) ||
            (lastActiveTargetContext &&
              normalizeText(lastActiveTargetContext.name) === 'rob run') ||
            Boolean(options?.forClose);

          if (!hasOtherRobItemInCatalog && hasRobRunInCatalogOrContext) {
            return group;
          }
          continue;
        }

        const canonicalNorm = normalizeText(group.canonicalName);
        const canonicalCompact = canonicalNorm.replace(/\s+/g, '');
        const hasOtherCollidingItem = combinedCatalog.some((it) => {
          if (it.isFallbackOnly || it.category === 'folder') return false;
          const n = it.normalizedName || normalizeText(it.name);
          const compactN = n.replace(/\s+/g, '');
          if (
            n === canonicalNorm ||
            n.startsWith(canonicalNorm + ' ') ||
            compactN === canonicalCompact
          ) {
            return false;
          }
          return n
            .split(/\s+/)
            .some((tok) => tok === normShort || tok.startsWith(normShort));
        });
        if (!hasOtherCollidingItem) {
          return group;
        }
      }
    }

    if (group.conditionalPhoneticAliases) {
      for (const condAlias of group.conditionalPhoneticAliases) {
        const normCond = normalizeText(condAlias).trim();
        if (norm === normCond) {
          if (group.id === 'alias-robrun') {
            const hasRealRobloxInCatalog = combinedCatalog.some(
              (it) =>
                it.normalizedName.includes('roblox') &&
                !it.normalizedName.includes('rob run') &&
                !it.normalizedName.includes('robrun')
            );
            const hasRobRunInCatalogOrContext =
              combinedCatalog.some(
                (it) =>
                  it.normalizedName === 'rob run' ||
                  it.normalizedName === 'robrun'
              ) ||
              (lastActiveTargetContext &&
                normalizeText(lastActiveTargetContext.name) === 'rob run') ||
              Boolean(options?.explicitGameContext) ||
              Boolean(options?.forClose);
            if (!hasRealRobloxInCatalog && hasRobRunInCatalogOrContext) {
              return group;
            }
          } else if (group.id === 'alias-efootball') {
            const hasOtherFootballGameInCatalog = combinedCatalog.some(
              (it) =>
                !it.isFallbackOnly &&
                /\b(fifa|ea\s+sports\s+fc|fc\s*24|fc\s*25|fc\s*26|football\s+manager|rematch|ufl)\b/i.test(
                  it.normalizedName
                ) &&
                !it.normalizedName.replace(/\s+/g, '').includes('efootball')
            );
            const hasEfootballInCatalogOrContext =
              combinedCatalog.some(
                (it) =>
                  !it.isFallbackOnly &&
                  (it.normalizedName === 'efootball' ||
                    it.normalizedName.startsWith('efootball ') ||
                    it.normalizedName.replace(/\s+/g, '').startsWith('efootball'))
              ) ||
              (lastActiveTargetContext &&
                normalizeText(lastActiveTargetContext.name)
                  .replace(/\s+/g, '')
                  .startsWith('efootball')) ||
              Boolean(options?.forClose);
            if (!hasOtherFootballGameInCatalog && hasEfootballInCatalogOrContext) {
              return group;
            }
          }
        }
      }
    }
  }

  return null;
}

export interface CatalogTargetResolutionResult {
  status: 'resolved' | 'ambiguous' | 'not_found';
  item?: ScannedPcItem;
  aliasGroup?: DeterministicCatalogAliasGroup;
  canonicalCloseQuery?: string;
  candidates?: string[];
  reason: string;
}

export function resolveCatalogGameOrAppTarget(
  rawTarget: string,
  requestCatalogItems: unknown[] = [],
  options?: {
    forClose?: boolean;
    onlyFolders?: boolean;
    excludeFolders?: boolean;
    explicitGameContext?: boolean;
    lnkInspector?: (lnkPath: string) => LnkInspectionResult | null;
  }
): CatalogTargetResolutionResult {
  const combinedCatalog = buildCombinedCatalogItemsForResolution(
    requestCatalogItems
  );
  const cleanedTarget = stripNaturalOpenTargetAffixes(rawTarget);
  const normTarget = normalizeText(cleanedTarget)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normTarget) {
    return { status: 'not_found', reason: 'alvo_vazio' };
  }

  const aliasGroup = resolveAliasGroupForTarget(cleanedTarget, combinedCatalog, {
    explicitGameContext: options?.explicitGameContext,
    forClose: options?.forClose,
  });

  // Fase 10B.2 — YouTube: Para uma intenção explícita de abertura simples da página inicial,
  // encaminha sempre para a URL fixa autorizada (https://www.youtube.com), sem depender
  // nem ser substituído por atalhos locais .lnk de PWAs do Edge/Chrome.
  if (aliasGroup?.id === 'alias-youtube' && !options?.onlyFolders) {
    const youtubeFixedItem: ScannedPcItem = {
      id: 'sys-youtube',
      name: 'YouTube',
      normalizedName: 'youtube',
      category: 'app',
      targetPath: 'https://www.youtube.com',
      source: 'Web App Fallback',
    };
    return {
      status: 'resolved',
      item: youtubeFixedItem,
      aliasGroup,
      canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
      reason: `alias_deterministico:${aliasGroup.id}`,
    };
  }

  // Fase 10B.2 / 10B.4 — Gestor de Tarefas: Resolução determinística para o executável nativo canónico
  // autorizado (C:\Windows\System32\taskmgr.exe) em PT-PT, PT-BR, Inglês e nome do executável,
  // inspecionando atalhos .lnk do Menu Iniciar (Task Manager.lnk) e bloqueando qualquer adulteração.
  if (aliasGroup?.id === 'alias-taskmgr' && !options?.onlyFolders) {
    if (options?.forClose) {
      return {
        status: 'resolved',
        aliasGroup,
        canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
        reason: `alias_fecho_direto:${aliasGroup.id}`,
      };
    }
    const taskmgrCandidates = combinedCatalog.filter((it) => {
      if (it.isFallbackOnly || it.category === 'folder') return false;
      const n = normalizeText(it.name);
      return (
        n === 'gestor de tarefas' ||
        n === 'gerenciador de tarefas' ||
        n === 'task manager' ||
        n === 'windows task manager' ||
        n === 'taskmgr' ||
        n === 'taskmgr.exe' ||
        n === 'gestor tarefas' ||
        n === 'gerenciador tarefas' ||
        n === 'monitor de tarefas'
      );
    });
    for (const cand of taskmgrCandidates) {
      if (
        isExplicitTaskManagerItemSecurityViolation(cand, {
          lnkInspector: options?.lnkInspector,
        })
      ) {
        return {
          status: 'not_found',
          reason: 'recusa_seguranca_alvo_taskmgr',
        };
      }
    }
    const taskmgrItem: ScannedPcItem = {
      id: 'sys-alias-taskmgr',
      name: aliasGroup.canonicalName,
      normalizedName: normalizeText(aliasGroup.canonicalName),
      category: 'app',
      targetPath: getCanonicalSystem32TaskmgrPath(),
      source: 'Windows System Builtin',
    };
    return {
      status: 'resolved',
      item: taskmgrItem,
      aliasGroup,
      canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
      reason: `alias_builtin_windows:${aliasGroup.id}`,
    };
  }

  // Fase 10B.2 — Spotify: Distingue instalação Win32 clássica, Microsoft Store (WindowsApps),
  // falha técnica de atalho, fallback autorizado para protocolo "spotify:", protocolo indisponível
  // e recusa explícita de segurança (que NUNCA pode ser contornada por fallback).
  if (aliasGroup?.id === 'alias-spotify' && !options?.onlyFolders) {
    if (options?.forClose) {
      return {
        status: 'resolved',
        aliasGroup,
        canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
        reason: `alias_fecho_direto:${aliasGroup.id}`,
      };
    }

    const spotifyCatalogCandidates = combinedCatalog.filter((it) => {
      if (it.isFallbackOnly || it.category === 'folder') return false;
      const n = normalizeText(it.name);
      return n === 'spotify' || it.normalizedName === 'spotify';
    });

    for (const candidate of spotifyCatalogCandidates) {
      if (
        isExplicitSpotifyItemSecurityViolation(candidate, {
          lnkInspector: options?.lnkInspector,
        })
      ) {
        return {
          status: 'not_found',
          reason: 'recusa_seguranca_alvo_spotify',
        };
      }
    }

    for (const candidate of spotifyCatalogCandidates) {
      const tp = String(candidate.targetPath || '').trim();
      const isWindowsAppsAlias =
        /[\\/]microsoft[\\/]windowsapps[\\/]spotify\.exe$/i.test(tp);
      if (isWindowsAppsAlias) {
        continue;
      }
      const directSpec = buildWindowsNativeSpec({
        target: candidate.name,
        targetType: candidate.category,
        targetPath: tp,
        scannedItemsOverride: [candidate],
        lnkInspector: options?.lnkInspector,
      });
      if (directSpec && !/^LAUNCH_PROTOCOL\("spotify:"\)$/i.test(directSpec.displayCommand)) {
        return {
          status: 'resolved',
          item: candidate,
          aliasGroup,
          canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
          reason: `alias_deterministico:${aliasGroup.id}`,
        };
      }
    }

    if (!isSpotifyProtocolAvailable()) {
      return {
        status: 'not_found',
        reason: 'protocolo_spotify_indisponivel_ou_app_nao_instalada',
      };
    }

    const spotifyProtocolItem: ScannedPcItem = {
      id: `sys-${aliasGroup.id}`,
      name: aliasGroup.canonicalName,
      normalizedName: 'spotify',
      category: 'app',
      targetPath: 'spotify:',
      source: 'Windows System Builtin',
    };
    return {
      status: 'resolved',
      item: spotifyProtocolItem,
      aliasGroup,
      canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
      reason: `alias_builtin_windows:${aliasGroup.id}`,
    };
  }

  // 1. Verifica ambiguidade explícita entre itens reais do catálogo antes de escolher
  // (ex.: utilizador diz apenas um prefixo comum a 2 jogos distintos instalados no catálogo)
  const eligibleCatalog = combinedCatalog.filter((it) => {
    if (it.isFallbackOnly) return false;
    if (options?.onlyFolders && it.category !== 'folder') return false;
    if (options?.excludeFolders && it.category === 'folder') return false;
    return true;
  });

  const exactCatalogMatches = eligibleCatalog.filter((it) => {
    const n = normalizeText(it.name)
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return n === normTarget || n.replace(/\s+/g, '') === normTarget.replace(/\s+/g, '');
  });

  const singleExactMatch = selectPreferredSameAppCatalogEntry(exactCatalogMatches);
  if (singleExactMatch) {
    const matchedAliasGroup = DETERMINISTIC_CATALOG_ALIAS_GROUPS.find(
      (g) => normalizeText(g.canonicalName) === normalizeText(singleExactMatch.name)
    );
    return {
      status: 'resolved',
      item: singleExactMatch,
      aliasGroup: matchedAliasGroup,
      canonicalCloseQuery:
        matchedAliasGroup?.canonicalCloseQuery || normalizeText(singleExactMatch.name),
      reason: 'match_exato_catalogo',
    };
  }
  if (exactCatalogMatches.length > 1) {
    return {
      status: 'ambiguous',
      candidates: exactCatalogMatches
        .map((m) => `${m.name.trim()} (${path.win32.basename(m.targetPath) || m.targetPath})`)
        .slice(0, 4),
      reason: 'alvo_ambiguo_multiplos_executaveis_distintos',
    };
  }

  // Verifica se o termo é um prefixo/token parcial que coincide com múltiplos jogos/apps distintos do catálogo
  // (sem que nenhum tenha alias determinístico exclusivo)
  if (!aliasGroup && normTarget.length >= 3) {
    // Caso especial de ambiguidade para "futebol" / "jogo de futebol" / "jogo do futebol" quando múltiplos jogos de futebol coexistem
    if (/^(?:o\s+)?(?:jogo\s+(?:de|do)\s+)?futebol$/i.test(normTarget)) {
      const footballGames = eligibleCatalog.filter((it) =>
        /\b(efootball|e\s+football|fifa|ea\s+sports\s+fc|fc\s*24|fc\s*25|fc\s*26|football\s+manager|rematch|ufl)\b/i.test(
          it.normalizedName
        )
      );
      const distinctFootballApps: ScannedPcItem[] = [];
      for (const fg of footballGames) {
        if (!distinctFootballApps.some((existing) => areCatalogItemsSameApplication(existing, fg))) {
          distinctFootballApps.push(fg);
        }
      }
      if (distinctFootballApps.length > 1) {
        return {
          status: 'ambiguous',
          candidates: distinctFootballApps.map((m) => m.name.trim()).slice(0, 4),
          reason: 'alvo_ambiguo_multiplos_jogos_futebol',
        };
      }
    }

    const normalizedShortRobQuery =
      /^(?:rob|robe|roby|robi|robbie|robin|robo)$/.test(normTarget)
        ? 'rob'
        : normTarget;
    const queryTokens = normalizedShortRobQuery
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    if (queryTokens.length > 0) {
      const partialMatches = eligibleCatalog.filter((it) => {
        const itemNorm = normalizeText(it.name)
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const itemTokens = itemNorm.split(/\s+/);
        return queryTokens.every((qt) =>
          itemTokens.some((itTok) => itTok === qt || itTok.startsWith(qt))
        );
      });
      const distinctApps: ScannedPcItem[] = [];
      for (const pm of partialMatches) {
        if (!distinctApps.some((existing) => areCatalogItemsSameApplication(existing, pm))) {
          distinctApps.push(pm);
        }
      }
      if (distinctApps.length > 1) {
        return {
          status: 'ambiguous',
          candidates: distinctApps.map((m) => m.name.trim()).slice(0, 4),
          reason: 'alvo_ambiguo_multiplos_itens_catalogo',
        };
      }
    }
  }

  // 2. Se resolveu por grupo de alias determinístico (ex.: Rob Run, eFootball, CS2, ARC Raiders, Calculadora)
  if (aliasGroup) {
    const canonicalNorm = normalizeText(aliasGroup.canonicalName);
    const canonicalCompact = canonicalNorm.replace(/\s+/g, '');
    const exactGroupCatalogMatches = combinedCatalog.filter(
      (it) =>
        !it.isFallbackOnly &&
        (normalizeText(it.name) === canonicalNorm ||
          it.normalizedName === canonicalNorm ||
          it.normalizedName.replace(/\s+/g, '') === canonicalCompact)
    );
    const preferredExactGroupItem = selectPreferredSameAppCatalogEntry(
      exactGroupCatalogMatches,
      aliasGroup
    );
    if (exactGroupCatalogMatches.length > 1 && !preferredExactGroupItem) {
      return {
        status: 'ambiguous',
        candidates: exactGroupCatalogMatches
          .map((m) => `${m.name.trim()} (${path.win32.basename(m.targetPath) || m.targetPath})`)
          .slice(0, 4),
        reason: 'alvo_ambiguo_multiplos_executaveis_distintos',
      };
    }
    const prefixCatalogMatches = combinedCatalog.filter(
      (it) =>
        !it.isFallbackOnly &&
        (it.normalizedName.startsWith(canonicalNorm + ' ') ||
          it.normalizedName.replace(/\s+/g, '').startsWith(canonicalCompact))
    );
    const preferredPrefixGroupItem = selectPreferredSameAppCatalogEntry(
      prefixCatalogMatches,
      aliasGroup
    );
    if (prefixCatalogMatches.length > 1 && !preferredPrefixGroupItem) {
      return {
        status: 'ambiguous',
        candidates: prefixCatalogMatches
          .map((m) => `${m.name.trim()} (${path.win32.basename(m.targetPath) || m.targetPath})`)
          .slice(0, 4),
        reason: 'alvo_ambiguo_multiplos_executaveis_distintos',
      };
    }
    const catalogItem =
      preferredExactGroupItem ||
      preferredPrefixGroupItem ||
      findBestPcMatchWithScore(aliasGroup.canonicalName, {
        excludeFolders: options?.excludeFolders ?? true,
        onlyFolders: options?.onlyFolders ?? false,
        itemsOverride: combinedCatalog,
      })?.item;

    if (catalogItem) {
      return {
        status: 'resolved',
        item: catalogItem,
        aliasGroup,
        canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
        reason: `alias_deterministico:${aliasGroup.id}`,
      };
    }

    if (aliasGroup.defaultTargetPath) {
      const synthItem: ScannedPcItem = {
        id: `sys-${aliasGroup.id}`,
        name: aliasGroup.canonicalName,
        normalizedName: canonicalNorm,
        category: aliasGroup.category,
        targetPath: aliasGroup.defaultTargetPath,
        source: 'Windows System Builtin',
      };
      return {
        status: 'resolved',
        item: synthItem,
        aliasGroup,
        canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
        reason: `alias_builtin_windows:${aliasGroup.id}`,
      };
    }

    if (options?.forClose) {
      return {
        status: 'resolved',
        aliasGroup,
        canonicalCloseQuery: aliasGroup.canonicalCloseQuery,
        reason: `alias_fecho_direto:${aliasGroup.id}`,
      };
    }
  }

  // 3. Busca fonética e pontuada no catálogo combinado via findBestPcMatchWithScore
  const bestHit = findBestPcMatchWithScore(cleanedTarget, {
    excludeFolders: options?.excludeFolders ?? true,
    onlyFolders: options?.onlyFolders ?? false,
    itemsOverride: combinedCatalog,
  });

  if (bestHit && bestHit.score >= 76) {
    const matchedGroup = DETERMINISTIC_CATALOG_ALIAS_GROUPS.find(
      (g) =>
        normalizeText(g.canonicalName) === normalizeText(bestHit.item.name)
    );
    return {
      status: 'resolved',
      item: bestHit.item,
      aliasGroup: matchedGroup,
      canonicalCloseQuery:
        matchedGroup?.canonicalCloseQuery || normalizeText(bestHit.item.name),
      reason: `score_catalogo:${bestHit.score}`,
    };
  }

  return {
    status: 'not_found',
    reason: 'alvo_nao_encontrado_no_catalogo',
  };
}

export function extractRecentTargetFromHistory(
  recentMessages: unknown[],
  combinedCatalog: ScannedPcItem[],
  requiredCategory?: 'game' | 'app'
): ActiveTargetContextEntry | null {
  // 1. Verifica contexto ativo em memória RAM se estiver dentro do TTL de 180s
  if (
    lastActiveTargetContext &&
    Date.now() - lastActiveTargetContext.timestampMs <=
      ACTIVE_TARGET_CONTEXT_TTL_MS
  ) {
    if (
      !requiredCategory ||
      lastActiveTargetContext.category === requiredCategory
    ) {
      return lastActiveTargetContext;
    }
  }

  // 2. Inspeciona as últimas 4 mensagens do histórico recente (newest_first)
  if (!Array.isArray(recentMessages)) return null;
  for (const rawMsg of recentMessages.slice(0, 4)) {
    if (!rawMsg || typeof rawMsg !== 'object') continue;
    const msg = rawMsg as {
      sender?: string;
      text?: string;
      functionCalls?: Array<{
        name?: string;
        args?: Record<string, unknown>;
      }>;
    };

    if (Array.isArray(msg.functionCalls)) {
      for (const fc of msg.functionCalls) {
        if (fc?.name === 'executarComandoPC' && fc.args) {
          const alvo = String(fc.args.alvo || '').trim();
          const tipoRaw = String(fc.args.tipo || 'app')
            .trim()
            .toLowerCase();
          const category: 'game' | 'app' | 'folder' =
            tipoRaw === 'game' || tipoRaw === 'folder' ? tipoRaw : 'app';
          if (requiredCategory && category !== requiredCategory) continue;
          if (alvo) {
            const aliasGroup = DETERMINISTIC_CATALOG_ALIAS_GROUPS.find(
              (g) => normalizeText(g.canonicalName) === normalizeText(alvo)
            );
            return {
              name: alvo,
              canonicalCloseQuery:
                aliasGroup?.canonicalCloseQuery || normalizeText(alvo),
              category,
              targetPath: String(fc.args.caminho || alvo),
              timestampMs: Date.now(),
            };
          }
        }
      }
    }

    const txt = String(msg.text || '').trim();
    if (!txt) continue;
    const openConfirmMatch = txt.match(
      /\b(?:abrindo|abri|iniciando|iniciei|a\s+abrir|a\s+iniciar)\s+(?:o\s+|a\s+)?(.+?)(?:\s+agora\s+mesmo|[.!?,]|$)/i
    );
    const candidateFromText = openConfirmMatch?.[1]?.trim() || '';
    if (candidateFromText) {
      const resolved = resolveCatalogGameOrAppTarget(
        candidateFromText,
        combinedCatalog,
        { forClose: true }
      );
      if (resolved.status === 'resolved') {
        const cat =
          resolved.item?.category || resolved.aliasGroup?.category || 'app';
        if (requiredCategory && cat !== requiredCategory) continue;
        return {
          name:
            resolved.item?.name ||
            resolved.aliasGroup?.canonicalName ||
            candidateFromText,
          canonicalCloseQuery:
            resolved.canonicalCloseQuery || normalizeText(candidateFromText),
          category: cat,
          targetPath: resolved.item?.targetPath || '',
          timestampMs: Date.now(),
        };
      }
    }
  }

  return null;
}

export interface ContextualAnaphoraResolution {
  isContextualCommand: boolean;
  resolved: boolean;
  actionKind?: 'open' | 'close' | 'minimize' | 'maximize' | 'restore';
  targetEntry?: ActiveTargetContextEntry;
  failureReason?: string;
  clarificationReply?: string;
}

function isPronounGenderCompatibleWithTarget(
  pronoun: 'o' | 'a' | undefined,
  target: ActiveTargetContextEntry
): boolean {
  if (!pronoun) return true;
  if (target.category === 'game') {
    // Jogos em PT são masculinos ("o jogo", "o ROB RUN", "o eFootball")
    return pronoun === 'o';
  }
  if (target.category === 'folder') {
    // Pastas em PT são femininas ("a pasta")
    return pronoun === 'a';
  }
  const normName = normalizeText(target.name);
  const isFeminineApp =
    /\b(calculadora|calc|calculator|calculatorapp|steam|epic\s+games|ea\s+app|battle\.?\s*net|origin|cortana|loja|microsoft\s+store|camera|camara)\b/i.test(
      normName
    );
  const isMasculineApp =
    /\b(bloco\s+de\s+notas|notepad|discord|spotify|visual\s+studio|vs\s*code|vscode|obs|edge|chrome|firefox|brave|opera|navegador|browser|gerenciador|gestor|explorador|explorer|word|excel|powerpoint|teams|telegram|whatsapp|youtube|vlc|photoshop|terminal|cmd|powershell)\b/i.test(
      normName
    );
  if (isFeminineApp && !isMasculineApp) {
    return pronoun === 'a';
  }
  if (isMasculineApp && !isFeminineApp) {
    return pronoun === 'o';
  }
  return true;
}

function detectAmbiguousRecentContext(
  recentMessages: unknown[]
): boolean {
  if (!Array.isArray(recentMessages) || recentMessages.length === 0) {
    return false;
  }
  const latestRaw = recentMessages[0];
  if (!latestRaw || typeof latestRaw !== 'object') return false;
  const latest = latestRaw as {
    sender?: string;
    text?: string;
    functionCalls?: Array<{
      name?: string;
      args?: Record<string, unknown>;
    }>;
  };
  const latestTextNorm = normalizeText(String(latest.text || ''));
  if (
    /\b(encontrei\s+mais\s+do\s+que\s+uma|qual\s+delas\s+pretende|multiplos\s+alvos|varios\s+programas\s+diferentes|existem\s+\d+\s+janelas)\b/i.test(
      latestTextNorm
    )
  ) {
    return true;
  }
  if (Array.isArray(latest.functionCalls)) {
    const distinctTargets = new Set<string>();
    for (const fc of latest.functionCalls) {
      if (fc?.name === 'executarComandoPC' && fc.args?.alvo) {
        distinctTargets.add(normalizeText(String(fc.args.alvo)));
      }
    }
    if (distinctTargets.size > 1) {
      return true;
    }
  }
  return false;
}

export function resolveContextualAnaphoraCommand(
  rawCleanedCommand: string,
  recentMessages: unknown[],
  requestCatalogItems: unknown[] = []
): ContextualAnaphoraResolution {
  const cmd = String(rawCleanedCommand || '')
    .trim()
    .replace(
      /^(?:(?:por\s+favor|chefe|j[uú]nior|jarvis|ent[aã]o|olha|agora|j[aá])\s*[,.\s!:-]*)+/i,
      ''
    )
    .replace(
      /[,.\s!:-]*(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|agora|j[aá])[?.!,;:\s]*$/i,
      ''
    )
    .replace(/[?.!,;:\s]+$/g, '')
    .trim();

  if (!cmd) {
    return { isContextualCommand: false, resolved: false };
  }

  const norm = normalizeText(cmd)
    .replace(/[?.!,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Nunca interceta negações ou perguntas informativas
  if (
    /\b(nao|nunca|jamais|como|qual|quais|quando|onde|porque|por\s+que|o\s+que\s+acontece|se\s+eu)\b/.test(
      norm
    )
  ) {
    return { isContextualCommand: false, resolved: false };
  }

  const combinedCatalog = buildCombinedCatalogItemsForResolution(
    requestCatalogItems
  );
  const isRecentContextAmbiguous = detectAmbiguousRecentContext(recentMessages);

  // 1. Anáfora de FECHO de JOGO explícito ("fecha o jogo", "encerra o jogo", "desliga o jogo", "sai do jogo", "fecha o que estou a jogar")
  const isContextualCloseGame =
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(?:fecha|fechar|feche|encerra|encerrar|encerre|termina|terminar|termine|desliga|desligar|desligue|sai|sair|para|parar)\s+(?:do\s+|o\s+|este\s+|esse\s+|meu\s+)?(?:jogo|game|que\s+estou\s+a\s+jogar|o\s+que\s+estou\s+a\s+jogar|que\s+eu\s+estou\s+jogando|o\s+que\s+estou\s+jogando)$/.test(
      norm
    );

  if (isContextualCloseGame) {
    if (isRecentContextAmbiguous) {
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind: 'close',
        failureReason: 'contexto_pronominal_ambiguo_multiplos_alvos',
        clarificationReply:
          'Existem múltiplos jogos ou aplicações em contexto recente, chefe. Pode dizer-me o nome exato do jogo que pretende fechar?',
      };
    }
    const gameCtx = extractRecentTargetFromHistory(
      recentMessages,
      combinedCatalog,
      'game'
    );
    if (gameCtx) {
      return {
        isContextualCommand: true,
        resolved: true,
        actionKind: 'close',
        targetEntry: gameCtx,
      };
    }
    return {
      isContextualCommand: true,
      resolved: false,
      actionKind: 'close',
      failureReason: 'contexto_jogo_ausente_ou_expirado',
      clarificationReply:
        'Não tenho registo de qual jogo abriu recentemente nesta sessão, chefe. Pode dizer-me o nome do jogo que pretende fechar?',
    };
  }

  // 2. Anáfora pronominal de FECHO ("fecha-o", "fecha-a", "fecha o", "fecha a", "encerra-o", "encerra-a", "termina-o", "termina-a", "desliga-o", "desliga-a", "fecha isso", "encerra isso", "fecha a aplicação", "fecha o programa")
  const hyphenCloseMatch = cmd.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(?:fech[aá]|encerr[aá]|termin[aá]|deslig[aá])-(o|a)$/i
  );
  const normCloseMatch = norm.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(?:fecha|fechar|feche|encerra|encerrar|encerre|termina|terminar|termine|desliga|desligar|desligue)\s+(o|a|ele|ela|isso|isto|aquilo|a\s+aplicacao|o\s+programa|o\s+aplicativo|a\s+app)$/
  );

  if (hyphenCloseMatch || normCloseMatch) {
    const rawTail = (hyphenCloseMatch?.[1] || normCloseMatch?.[1] || '').toLowerCase();
    const pronounChar: 'o' | 'a' | undefined =
      rawTail === 'o' || rawTail === 'ele'
        ? 'o'
        : rawTail === 'a' || rawTail === 'ela'
        ? 'a'
        : undefined;
    const isBareUnhyphenatedArticleOrPronoun =
      !hyphenCloseMatch && (rawTail === 'o' || rawTail === 'a');

    if (isRecentContextAmbiguous) {
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind: 'close',
        failureReason: 'contexto_pronominal_ambiguo_multiplos_alvos',
        clarificationReply:
          'Existem múltiplos alvos possíveis no contexto recente, chefe. Pode indicar o nome exato da aplicação ou do jogo que pretende fechar?',
      };
    }

    const anyCtx = extractRecentTargetFromHistory(
      recentMessages,
      combinedCatalog
    );
    if (anyCtx && anyCtx.category !== 'folder') {
      const genderOk = isPronounGenderCompatibleWithTarget(
        pronounChar,
        anyCtx
      );
      if (!genderOk) {
        // V6-B4 Etapa 1.4-A (Condição 5): "Fecha a" sem contexto feminino inequívoco (ex.: jogo masculino ativo)
        // não pode fechar o alvo masculino arbitrariamente!
        if (isBareUnhyphenatedArticleOrPronoun) {
          return { isContextualCommand: false, resolved: false };
        }
        return {
          isContextualCommand: true,
          resolved: false,
          actionKind: 'close',
          failureReason: 'contexto_pronominal_genero_incompativel',
          clarificationReply: `O último alvo em contexto é ${anyCtx.name}, chefe. Por segurança, pode confirmar o nome da aplicação ou do jogo que pretende fechar?`,
        };
      }
      return {
        isContextualCommand: true,
        resolved: true,
        actionKind: 'close',
        targetEntry: anyCtx,
      };
    }

    // Sem contexto ativo: se foi apenas verbo + artigo solto sem hífen ("Fecha a", "Jarvis, fecha a"),
    // devolve isContextualCommand: false para que detectSuspectedTranscriptionFailureA classifique como FALHA_A_TRANSCRICAO_SUSPEITA.
    if (isBareUnhyphenatedArticleOrPronoun) {
      return { isContextualCommand: false, resolved: false };
    }

    return {
      isContextualCommand: true,
      resolved: false,
      actionKind: 'close',
      failureReason: 'contexto_pronominal_ausente_ou_expirado',
      clarificationReply:
        'Por segurança, não tenho um alvo recente confirmado para fechar, chefe. Pode indicar o nome da aplicação ou do jogo?',
    };
  }

  // 3. Anáfora de ABERTURA de jogo ou pronominal ("mete o jogo a dar", "põe o jogo a funcionar", "abre o jogo", "abre-o", "abre-a", "abre o", "abre a")
  const isContextualOpenGame =
    /^(?:(?:podes|pode|podias|poderia|quero|bora|vamos)\s+)?(?:mete|meter|poe|por|coloca|colocar|bota|botar|abre|abrir|inicia|iniciar|arranca|arrancar|lanca|lancar)\s+(?:o\s+|este\s+|esse\s+|meu\s+)?(?:jogo|game)(?:\s+a\s+(?:dar|funcionar|rodar|correr))?$/.test(
      norm
    );
  const hyphenOpenMatch = cmd.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(?:abr[eia]|inici[ae]|execut[ae]|arranc[ae]|lan[cç][ae])-(o|a)$/i
  );
  const normOpenMatch = norm.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(?:abre|abrir|abra|inicia|iniciar|inicie|executa|executar|execute|arranca|arrancar|lanca|lancar)\s+(o|a|ele|ela|isso|isto|a\s+aplicacao|o\s+programa|a\s+app)$/
  );

  if (isContextualOpenGame || hyphenOpenMatch || normOpenMatch) {
    const rawOpenTail = (hyphenOpenMatch?.[1] || normOpenMatch?.[1] || '').toLowerCase();
    const isBareUnhyphenatedOpen =
      !isContextualOpenGame &&
      !hyphenOpenMatch &&
      (rawOpenTail === 'o' || rawOpenTail === 'a');

    if (isRecentContextAmbiguous) {
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind: 'open',
        failureReason: 'contexto_pronominal_ambiguo_multiplos_alvos',
        clarificationReply:
          'Existem múltiplos alvos possíveis no contexto recente, chefe. Qual aplicação ou jogo pretende abrir?',
      };
    }

    const openCtx = extractRecentTargetFromHistory(
      recentMessages,
      combinedCatalog,
      isContextualOpenGame ? 'game' : undefined
    );
    if (openCtx && openCtx.targetPath) {
      const genderOk = isContextualOpenGame
        ? true
        : isPronounGenderCompatibleWithTarget(
            rawOpenTail === 'o' || rawOpenTail === 'a'
              ? (rawOpenTail as 'o' | 'a')
              : undefined,
            openCtx
          );
      if (!genderOk) {
        if (isBareUnhyphenatedOpen) {
          return { isContextualCommand: false, resolved: false };
        }
        return {
          isContextualCommand: true,
          resolved: false,
          actionKind: 'open',
          failureReason: 'contexto_pronominal_genero_incompativel',
          clarificationReply: `O último alvo em contexto é ${openCtx.name}, chefe. Qual aplicação ou jogo pretende abrir?`,
        };
      }
      return {
        isContextualCommand: true,
        resolved: true,
        actionKind: 'open',
        targetEntry: openCtx,
      };
    }

    if (isBareUnhyphenatedOpen) {
      return { isContextualCommand: false, resolved: false };
    }

    return {
      isContextualCommand: true,
      resolved: false,
      actionKind: 'open',
      failureReason: 'alvo_contextual_abertura_indefinido',
      clarificationReply: isContextualOpenGame
        ? 'Qual jogo queres que eu ponha a funcionar, chefe?'
        : 'Qual aplicação ou jogo pretende abrir, chefe?',
    };
  }

  // 4. Anáfora de JANELA ("minimiza-a", "minimiza-o", "minimiza a", "minimiza o", "maximiza-a", "maximiza-o", "restaura-a", "restaura-o")
  const hyphenWindowMatch = cmd.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(minimiz(?:a|ar)|maximiz(?:a|ar)|restaur(?:a|ar))-(a|o)$/i
  );
  const normWindowMatch = norm.match(
    /^(?:(?:podes|pode|podias|poderia|quero)\s+)?(minimiz(?:a|ar)|maximiz(?:a|ar)|restaur(?:a|ar))\s+(a|o)$/
  );
  if (hyphenWindowMatch || normWindowMatch) {
    const verb = normalizeText(
      (hyphenWindowMatch?.[1] || normWindowMatch?.[1] || '')
    );
    const rawWinPronoun = (
      hyphenWindowMatch?.[2] ||
      normWindowMatch?.[2] ||
      ''
    ).toLowerCase() as 'a' | 'o';
    const isBareUnhyphenatedWin = !hyphenWindowMatch;
    const actionKind: 'minimize' | 'maximize' | 'restore' = verb.startsWith(
      'minimiz'
    )
      ? 'minimize'
      : verb.startsWith('restaur')
      ? 'restore'
      : 'maximize';

    if (isRecentContextAmbiguous) {
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind,
        failureReason: 'contexto_pronominal_ambiguo_multiplos_alvos',
        clarificationReply:
          'Existem múltiplos alvos recentes em contexto, chefe. Qual janela pretende controlar?',
      };
    }

    const anyCtx = extractRecentTargetFromHistory(
      recentMessages,
      combinedCatalog
    );
    if (!anyCtx) {
      if (isBareUnhyphenatedWin) {
        return { isContextualCommand: false, resolved: false };
      }
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind,
        failureReason: 'contexto_pronominal_ausente_ou_expirado',
        clarificationReply:
          'Não tenho uma janela recente confirmada em contexto, chefe. Qual aplicação pretende minimizar, maximizar ou restaurar?',
      };
    }

    if (!isPronounGenderCompatibleWithTarget(rawWinPronoun, anyCtx)) {
      if (isBareUnhyphenatedWin) {
        return { isContextualCommand: false, resolved: false };
      }
      return {
        isContextualCommand: true,
        resolved: false,
        actionKind,
        failureReason: 'contexto_pronominal_genero_incompativel',
        clarificationReply: `O último alvo em contexto é ${anyCtx.name}, chefe. Qual janela pretende controlar?`,
      };
    }

    return {
      isContextualCommand: true,
      resolved: true,
      actionKind,
      targetEntry: anyCtx,
    };
  }

  return { isContextualCommand: false, resolved: false };
}

export interface NaturalOpenCommandExtraction {
  matched: boolean;
  explicitKind: string;
  rawTarget: string;
  explicitGameContext: boolean;
}

export function extractNaturalOpenCommandTarget(
  rawCleanedCommand: string
): NaturalOpenCommandExtraction {
  let cmd = String(rawCleanedCommand || '').trim();
  if (!cmd) {
    return {
      matched: false,
      explicitKind: '',
      rawTarget: '',
      explicitGameContext: false,
    };
  }

  // Remove vocativos e marcadores conversacionais iniciais ("então", "olha", "ó", "bora", "vamos", "chefe", "júnior")
  for (let i = 0; i < 3; i++) {
    const prev = cmd;
    cmd = cmd
      .replace(
        /^(?:(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|ent[aã]o|olha|ouve|escuta|[oó]|ei|oi|ol[aá]|bora\s+l[aá]|bora|vamos\s+l[aá]|vamos|agora|j[aá])\s*[,.\s!:-]*)+/i,
        ''
      )
      .trim();
    if (cmd === prev) break;
  }

  // Padrão A: "põe a funcionar o X", "mete a dar o X", "coloca a rodar o X", "põe para funcionar o X"
  const putToRunFirstMatch = cmd.match(
    /^(?:(?:pode|podes|poderia|poderias|podias|consegue|consegues|d[aá]\s+para|quero|preciso|faz\s+(?:o\s+)?favor\s+de)(?:-me|\s+me)?\s+)?(?:p[oõ]e|p[oô]r|poe|por|mete|meter|coloca|colocar|bota|botar)(?:-me|\s+me)?\s+(?:a|para)\s+(?:funcionar|dar|rodar|correr|trabalhar)\s+(?:(?:o|a|os|as|ao|um|uma|meu|minha|meus|minhas)\s+)*(?:(jogo|game|programa|aplicativo|app|aplicac[aã]o|atalho)(?:\s+(?:de|do|da|dos|das))?\s+)?(.+?)$/i
  );
  if (putToRunFirstMatch && putToRunFirstMatch[2]) {
    const explicitKind = (putToRunFirstMatch[1] || '').toLowerCase();
    const cleanedTarget = stripNaturalOpenTargetAffixes(putToRunFirstMatch[2]);
    if (cleanedTarget) {
      return {
        matched: true,
        explicitKind,
        rawTarget: cleanedTarget,
        explicitGameContext:
          explicitKind === 'jogo' ||
          explicitKind === 'game' ||
          /\b(jogar|jogo|game)\b/i.test(cmd),
      };
    }
  }

  // Padrão B: "abre / inicia / executa / arranca / lança / quero jogar / põe o X a funcionar / mete o X a dar"
  const mainOpenMatch = cmd.match(
    /^(?:(?:pode|podes|poderia|poderias|podias|consegue|consegues|d[aá]\s+para|quero|preciso|apetecia(?:-me)?|apetece(?:-me)?|faz\s+(?:o\s+)?favor\s+de)(?:-me|\s+me)?\s+(?:por\s+favor\s*,?\s*)?)?(?:abrir|abre|abra|abro|iniciar|inicia|inicie|jogar(?:\s+ao)?|joga(?:\s+ao)?|jogue|executar|executa|execute|arrancar(?:\s+com)?|arranca(?:\s+com)?|arranque(?:\s+com)?|lan[cç]ar|lan[cç]a|lance|rodar|roda|rode|correr|corre|ligar|liga|ligue|carregar|carrega|carregue|entrar\s+(?:no|na)|entra\s+(?:no|na)|p[oõ]e|p[oô]r|poe|por|colocar|coloca|coloque|botar|bota|bote|meter|mete|meta)(?:-me|\s+me)?(?:\s*,?\s*por\s+favor\s*,?)?(?:\s+(?:l[aá]|a[ií]|j[aá]|agora))*\s+(?:(?:o|a|os|as|ao|um|uma|meu|minha|meus|minhas)\s+)*(?:(jogo|game|programa|aplicativo|app|aplicac[aã]o|atalho|pasta|diret[oó]rio)(?:\s+(?:de|do|da|dos|das))?\s+)?(.+?)[,.\s]*(?:(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|para\s+mim|por\s+mim|chefe|j[uú]nior|jarvis|agora|j[aá])[,.\s]*)*[?.!,;:]*$/i
  );

  if (!mainOpenMatch || !mainOpenMatch[2]) {
    return {
      matched: false,
      explicitKind: '',
      rawTarget: '',
      explicitGameContext: false,
    };
  }

  const explicitKind = (mainOpenMatch[1] || '').toLowerCase();
  const rawCaptured = mainOpenMatch[2].trim();

  // Evita confundir "mete mais alto", "põe mais baixo", "coloca à esquerda", "mete o volume a 40" ou "coloca Chrome a 20%" com abrir programas
  if (
    /^(?:mais\s+alto|mais\s+baixo|em\s+sil[eê]ncio|no\s+mudo|em\s+mute|[aà]\s+esquerda|[aà]\s+direita|na\s+esquerda|na\s+direita|o\s+volume|o\s+som|o\s+[aá]udio|um\s+alarme|um\s+timer|um\s+temporizador)\b/i.test(
      rawCaptured
    ) ||
    /(?:^|\s)(?:para|a|em|nos|nas)\s+-?\d+(?:[.,]\d+)?\s*(?:%|por\s+cento)?[?.!,;:\s]*$/i.test(
      rawCaptured
    ) ||
    /-?\d+(?:[.,]\d+)?\s*(?:%|por\s+cento)[?.!,;:\s]*$/i.test(rawCaptured) ||
    /\b(?:em\s+mute|no\s+mudo|em\s+sil[eê]ncio|do\s+mudo|do\s+mute|do\s+sil[eê]ncio)[?.!,;:\s]*$/i.test(
      rawCaptured
    )
  ) {
    return {
      matched: false,
      explicitKind: '',
      rawTarget: '',
      explicitGameContext: false,
    };
  }

  const cleanedTarget = stripNaturalOpenTargetAffixes(rawCaptured);
  if (
    !cleanedTarget ||
    /(?:^|\s)(?:para|a|em|nos|nas)\s+-?\d+(?:[.,]\d+)?\s*(?:%|por\s+cento)?$/i.test(
      cleanedTarget
    ) ||
    /-?\d+(?:[.,]\d+)?\s*(?:%|por\s+cento)$/i.test(cleanedTarget)
  ) {
    return {
      matched: false,
      explicitKind: '',
      rawTarget: '',
      explicitGameContext: false,
    };
  }

  return {
    matched: true,
    explicitKind,
    rawTarget: cleanedTarget,
    explicitGameContext:
      explicitKind === 'jogo' ||
      explicitKind === 'game' ||
      /\b(jogar|joga|jogo|game)\b/i.test(cmd),
  };
}

export interface NaturalCloseCommandNormalization {
  isCloseCandidate: boolean;
  canonicalCommandForValidationAndExec: string;
  explicitCloseKind: string;
  rawCloseTarget: string;
  wantsForceClose?: boolean;
  resolvedCatalogTarget?: CatalogTargetResolutionResult;
  isBrowserOrTabOrFolderOrDiscordOrSystem: boolean;
}

export function normalizeNaturalCloseCommand(
  rawCleanedCommand: string,
  requestCatalogItems: unknown[] = []
): NaturalCloseCommandNormalization {
  let cmd = String(rawCleanedCommand || '').trim();
  for (let i = 0; i < 3; i++) {
    const prev = cmd;
    cmd = cmd
      .replace(
        /^(?:(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|ent[aã]o|olha|ouve|escuta|[oó]|ei|oi|ol[aá]|agora|j[aá])\s*[,.\s!:-]*)+/i,
        ''
      )
      .trim();
    if (cmd === prev) break;
  }

  const normCmdForForce = normalizeText(cmd);
  const wantsForceClose =
    /\b(a\s+forca|com\s+forca|forcadamente|de\s+forma\s+forcada|de\s+modo\s+forcado|por\s+forca|forca\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|forcar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|force\s+(?:o\s+)?(?:encerramento|fecho|fechamento|termino)|encerramento\s+forcado|fecho\s+forcado|fechamento\s+forcado)\b/i.test(
      normCmdForForce
    );

  const closeMatch = cmd.match(
    /^(?:(?:pode|podes|poderia|poderias|podias|consegue|consegues|d[aá]\s+para|quero(?:\s+que)?|preciso(?:\s+que)?|faz\s+o\s+favor\s+de)(?:-me|\s+me)?\s+(?:por\s+favor\s*,?\s*)?)?(?:fechar|fecha|feche|feches|fecho|encerrar|encerra|encerre|encerres|terminar|termina|termine|termines|finalizar|finaliza|finalize|for[cç]ar\s+(?:o\s+)?(?:encerramento|fecho|fechamento|t[eé]rmino)(?:\s+(?:do|da|de|dos|das))?|for[cç]a\s+(?:o\s+)?(?:encerramento|fecho|fechamento|t[eé]rmino)(?:\s+(?:do|da|de|dos|das))?|for[cç]e\s+(?:o\s+)?(?:encerramento|fecho|fechamento|t[eé]rmino)(?:\s+(?:do|da|de|dos|das))?|desligar|desliga|desligue|parar|para|pare|matar|mata|mate|sair\s+(?:do|da|de)|sai\s+(?:do|da|de)|close)(?:-me|\s+me)?(?:\s*,?\s*por\s+favor\s*,?)?(?:\s+(?:[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a|l[aá]|a[ií]|j[aá]|agora))*\s+(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+|meu\s+|minha\s+|este\s+|esta\s+|esse\s+|essa\s+|todas\s+as\s+|todos\s+os\s+|ambas\s+as\s+|do\s+|da\s+|dos\s+|das\s+|de\s+)?(?:(jogo|game|programa|aplicativo|app|aplicac[aã]o|janela|janelas|aba|abas|guia|guias|separador|separadores|tab|tabs|pasta|pastas|explorador|processo|processos|execut[aá]vel|ficheiro\s+execut[aá]vel|arquivo\s+execut[aá]vel)(?:\s+(?:do|da|de|dos|das)\s+|\s+)(.+?)|(.+?))[,.\s]*(?:(?:[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a|por\s+favor|por\s+gentileza|se\s+faz\s+favor|para\s+mim|por\s+mim|chefe|j[uú]nior|jarvis|agora|j[aá])[,.\s]*)*[?.!,;:]*$/i
  );

  if (!closeMatch) {
    return {
      isCloseCandidate: false,
      canonicalCommandForValidationAndExec: rawCleanedCommand,
      explicitCloseKind: '',
      rawCloseTarget: '',
      wantsForceClose: false,
      isBrowserOrTabOrFolderOrDiscordOrSystem: false,
    };
  }

  const explicitCloseKind = (closeMatch[1] || '').trim().toLowerCase();
  let rawRemainder = (closeMatch[2] || closeMatch[3] || explicitCloseKind)
    .replace(/[?.!,;:]+\s*$/g, '')
    .trim();

  // Limpa qualquer resíduo modal de força ou classificador de processo do alvo extraído
  for (let i = 0; i < 3; i++) {
    const prevRem = rawRemainder;
    rawRemainder = rawRemainder
      .replace(
        /^(?:(?:o|a|os|as|do|da|dos|das|de)\s+)*(?:[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a)\s+/i,
        ''
      )
      .replace(
        /\s+(?:[àa]\s+for[cç]a|com\s+for[cç]a|for[cç]adamente|de\s+forma\s+for[cç]ada|de\s+modo\s+for[cç]ado|por\s+for[cç]a)$/i,
        ''
      )
      .replace(
        /^(?:(?:o|a|os|as|um|uma|este|esta|esse|essa|meu|minha|do|da|dos|das|de)\s+)*(?:processo|processos|execut[aá]vel|ficheiro\s+execut[aá]vel|arquivo\s+execut[aá]vel|jogo|game|programa|aplicativo|app|aplicac[aã]o)(?:\s+(?:do|da|de|dos|das|chamado|chamada))?\s+/i,
        ''
      )
      .trim();
    if (rawRemainder === prevRem) break;
  }

  const isBrowserOrTabOrFolderOrDiscordOrSystem =
    /^(janela|janelas|aba|abas|guia|guias|separador|separadores|tab|tabs|pasta|pastas|explorador)$/i.test(
      explicitCloseKind
    ) ||
    /\b(edge|msedge|chrome|firefox|brave|opera|navegador|browser|janela|janelas|aba|abas|guia|guias|separador|separadores|tab|tabs|pasta|pastas|explorador|downloads|transfer[eê]ncias|documentos|discord|completamente|bandeja|tray|pc|computador|sistema|m[aá]quina|windows|hud|interface|painel|som|volume|microfone|voz|alarme|timer|cron[oô]metro|despertador|desligamento)\b/i.test(
      cmd
    );

  // Para janelas do Edge, separadores, pastas, Discord ou comandos de sistema,
  // preserva 100% o texto original intacto (zero alteração no HOTFIX 06 do Edge e no Discord V6-B1!)
  if (isBrowserOrTabOrFolderOrDiscordOrSystem) {
    return {
      isCloseCandidate: true,
      canonicalCommandForValidationAndExec: rawCleanedCommand,
      explicitCloseKind,
      rawCloseTarget: rawRemainder,
      wantsForceClose,
      isBrowserOrTabOrFolderOrDiscordOrSystem: true,
    };
  }

  // Verifica negações ou perguntas na frase original antes de normalizar verbos como "desliga o Rob Run"
  const normFull = normalizeText(rawCleanedCommand);
  const hasNegationOrQuestion =
    /\b(nao|nunca|jamais|evita|evite|sem\s+fechar|sem\s+encerrar|sem\s+desligar|como|qual|quais|quando|onde|porque|por\s+que|o\s+que\s+acontece|se\s+eu|caso\s+eu)\b/.test(
      normFull
    ) ||
    (rawCleanedCommand.trim().endsWith('?') &&
      !/^(?:podes|pode|podias|poderia|consegues|consegue|da\s+para)\b/i.test(
        normFull
      ));

  if (hasNegationOrQuestion) {
    return {
      isCloseCandidate: false,
      canonicalCommandForValidationAndExec: rawCleanedCommand,
      explicitCloseKind,
      rawCloseTarget: rawRemainder,
      wantsForceClose,
      isBrowserOrTabOrFolderOrDiscordOrSystem: false,
    };
  }

  const resolvedCatalogTarget = resolveCatalogGameOrAppTarget(
    rawRemainder,
    requestCatalogItems,
    {
      forClose: true,
      excludeFolders: true,
      explicitGameContext:
        explicitCloseKind === 'jogo' || explicitCloseKind === 'game',
    }
  );

  const canonicalVerbPrefix = wantsForceClose ? 'encerra à força o' : 'fecha o';

  if (
    resolvedCatalogTarget.status === 'resolved' &&
    resolvedCatalogTarget.canonicalCloseQuery
  ) {
    return {
      isCloseCandidate: true,
      canonicalCommandForValidationAndExec: `${canonicalVerbPrefix} ${resolvedCatalogTarget.canonicalCloseQuery}`,
      explicitCloseKind,
      rawCloseTarget: rawRemainder,
      wantsForceClose,
      resolvedCatalogTarget,
      isBrowserOrTabOrFolderOrDiscordOrSystem: false,
    };
  }

  // Mesmo se não estiver no catálogo mas o verbo foi "desliga o <jogo/app>", "sai do <jogo/app>" ou encerramento forçado,
  // reescreve preservando se é fecho normal ("fecha o <alvo>") ou forçado ("encerra à força o <alvo>")
  return {
    isCloseCandidate: true,
    canonicalCommandForValidationAndExec: `${canonicalVerbPrefix} ${rawRemainder}`,
    explicitCloseKind,
    rawCloseTarget: rawRemainder,
    wantsForceClose,
    resolvedCatalogTarget,
    isBrowserOrTabOrFolderOrDiscordOrSystem: false,
  };
}

export interface DirectMultimediaOrWindowIntercept {
  matched: boolean;
  intentName: string;
  targetName: string;
  spokenReply: string;
  functionCall: {
    id: string;
    name: string;
    args: Record<string, unknown>;
  };
}

export function matchNaturalMultimediaOrWindowCommand(
  rawCleanedCommand: string,
  evolutionaryMemories: Array<{ categoria: string; fatoOuRegra: string }> = []
): DirectMultimediaOrWindowIntercept | null {
  let cmd = String(rawCleanedCommand || '').trim();
  for (let i = 0; i < 3; i++) {
    const prev = cmd;
    cmd = cmd
      .replace(
        /^(?:(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|ent[aã]o|olha|ouve|escuta|[oó]|ei|oi|ol[aá]|agora|j[aá])\s*[,.\s!:-]*)+/i,
        ''
      )
      .replace(
        /[,.\s!:-]*(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|agora|j[aá])[?.!,;:\s]*$/i,
        ''
      )
      .trim();
    if (cmd === prev) break;
  }

  if (!cmd) return null;
  const norm = normalizeText(cmd)
    .replace(/[?.!,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Bloqueia negações e perguntas informativas
  if (
    /\b(nao|nunca|jamais|evita|como|qual|quais|quando|onde|porque|por\s+que|o\s+que\s+acontece|se\s+eu)\b/.test(
      norm
    )
  ) {
    return null;
  }

  const politePrefix =
    '(?:(?:podes|pode|podias|poderia|consegues|consegue|da\\s+para|quero|faz\\s+o\\s+favor\\s+de)\\s+)?';

  // --- A. MULTIMÉDIA ---
  // A1. Nível de volume específico ("mete o volume a 40%", "põe o som em 30", "ajusta o volume para 50")
  const volLevelMatch = norm.match(
    new RegExp(
      `^${politePrefix}(?:ajusta|ajustar|mete|meter|poe|por|coloca|colocar|define|definir|muda|mudar)\\s+(?:o\\s+)?(?:volume|som|audio)\\s+(?:para|a|em|nos|nas)\\s+(\\d{1,3})(?:\\s*%|\\s+por\\s+cento)?$`
    )
  );
  if (volLevelMatch && volLevelMatch[1]) {
    const level = Math.max(0, Math.min(100, Number(volLevelMatch[1])));
    return {
      matched: true,
      intentName: 'ajustar_volume_nivel',
      targetName: `volume_${level}`,
      spokenReply: sanitizeVoiceCatalogReply(
        `Volume ajustado para ${level} por cento, chefe.`,
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-vol-lvl-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'ajustar_volume_nivel', parametro: String(level) },
      },
    };
  }

  // A2. Aumentar volume ("aumenta o volume", "sobe o som", "mete mais alto", "põe mais alto", "aumenta o som")
  if (
    new RegExp(
      `^${politePrefix}(?:(?:aumenta|aumentar|aumente|sobe|subir|suba|eleva|elevar)\\s+(?:um\\s+pouco\\s+|um\\s+bocado\\s+|mais\\s+)?(?:o\\s+)?(?:volume|som|audio)|(?:mete|meter|poe|por|coloca|colocar|bota|botar)\\s+(?:o\\s+(?:som|volume|audio)\\s+)?mais\\s+alto|mais\\s+(?:volume|som))$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'aumentar_volume',
      targetName: 'audio_sistema',
      spokenReply: sanitizeVoiceCatalogReply(
        'Aumentando o volume, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-vol-up-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'aumentar_volume' },
      },
    };
  }

  // A3. Baixar volume ("baixa o som", "põe mais baixo", "mete mais baixo", "diminui o volume", "abaixa o som")
  if (
    new RegExp(
      `^${politePrefix}(?:(?:baixa|baixar|baixe|abaixa|abaixar|abaixe|diminui|diminuir|diminua|desce|descer|reduz|reduzir)\\s+(?:um\\s+pouco\\s+|um\\s+bocado\\s+|mais\\s+)?(?:o\\s+)?(?:volume|som|audio)|(?:mete|meter|poe|por|coloca|colocar|bota|botar)\\s+(?:o\\s+(?:som|volume|audio)\\s+)?mais\\s+baixo|menos\\s+(?:volume|som))$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'diminuir_volume',
      targetName: 'audio_sistema',
      spokenReply: sanitizeVoiceCatalogReply(
        'Baixando o volume, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-vol-down-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'diminuir_volume' },
      },
    };
  }

  // A4. Silenciar / Tirar do silêncio ("silencia", "tira do silêncio", "tira o som", "mete em silêncio", "ativa o som", "desmuta")
  const isUnmute = new RegExp(
    `^${politePrefix}(?:tira\\s+(?:do\\s+silencio|do\\s+mudo|o\\s+silencio|o\\s+mudo)|tirar\\s+(?:do\\s+silencio|do\\s+mudo)|desmuta|desmutar|ativa\\s+o\\s+(?:som|audio|volume)|ativar\\s+o\\s+(?:som|audio|volume)|devolve\\s+o\\s+som|liga\\s+o\\s+som)$`
  ).test(norm);
  const isMute = new RegExp(
    `^${politePrefix}(?:silencia(?:\\s+o\\s+(?:som|audio|volume|pc|computador))?|silenciar(?:\\s+o\\s+(?:som|audio|volume|pc|computador))?|muta(?:\\s+o\\s+(?:som|audio|pc))?|mutar(?:\\s+o\\s+(?:som|audio|pc))?|tira\\s+o\\s+som|tirar\\s+o\\s+som|corta\\s+o\\s+som|cortar\\s+o\\s+som|(?:mete|poe|coloca)\\s+(?:o\\s+(?:som|pc|computador)\\s+)?(?:em\\s+silencio|no\\s+mudo)|mudo)$`
  ).test(norm);

  if (isUnmute || isMute) {
    return {
      matched: true,
      intentName: isUnmute ? 'desmutar_audio' : 'silenciar_audio',
      targetName: 'audio_sistema',
      spokenReply: sanitizeVoiceCatalogReply(
        isUnmute ? 'Som reativado, chefe.' : 'Áudio silenciado, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-mute-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'mudo' },
      },
    };
  }

  // A5. Continuar vídeo / Retomar reprodução / Pausar ("continua o vídeo", "retoma a reprodução", "pausa o vídeo", "pausa a música")
  const isResumeMedia = new RegExp(
    `^${politePrefix}(?:(?:continua|continuar|continue|retoma|retomar|retome|prossegue|prosseguir)\\s+(?:o\\s+video|a\\s+reproducao|a\\s+musica|o\\s+som|o\\s+audio|a\\s+midia)?|da\\s+play|dar\\s+play|play\\s+no\\s+video|toca\\s+o\\s+video)$`
  ).test(norm);
  const isPauseMedia = new RegExp(
    `^${politePrefix}(?:(?:pausa|pausar|pause|para|parar|pare)\\s+(?:o\\s+video|a\\s+reproducao|a\\s+musica|o\\s+audio|a\\s+midia)|pausa|meter\\s+em\\s+pausa|mete\\s+em\\s+pausa|poe\\s+em\\s+pausa)$`
  ).test(norm);

  if (isResumeMedia || isPauseMedia) {
    return {
      matched: true,
      intentName: isResumeMedia ? 'retomar_midia' : 'pausar_midia',
      targetName: 'midia_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        isResumeMedia
          ? 'Retomando a reprodução, chefe.'
          : 'Reprodução em pausa, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-playpause-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'play_pause' },
      },
    };
  }

  // A6. Próxima faixa / Faixa anterior
  if (
    new RegExp(
      `^${politePrefix}(?:proxima\\s+(?:musica|faixa)|musica\\s+seguinte|avanca\\s+a\\s+musica|passa\\s+a\\s+musica|pula\\s+a\\s+musica)$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'proxima_faixa',
      targetName: 'midia_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        'Avançando para a próxima faixa, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-next-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'proximo' },
      },
    };
  }
  if (
    new RegExp(
      `^${politePrefix}(?:(?:musica|faixa)\\s+anterior|volta\\s+a\\s+musica|musica\\s+de\\s+tras)$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'faixa_anterior',
      targetName: 'midia_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        'Voltando para a faixa anterior, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-prev-${Date.now()}`,
        name: 'controlarMidiaPC',
        args: { acao: 'anterior' },
      },
    };
  }

  // --- B. JANELAS DO WINDOWS ---
  // B1. Minimizar ("minimiza", "minimiza a janela", "minimiza tudo", "minimiza as janelas")
  if (
    new RegExp(
      `^${politePrefix}(?:minimiza|minimizar|minimize)(?:\\s+(?:a\\s+janela|esta\\s+janela|essa\\s+janela|as\\s+janelas|todas\\s+as\\s+janelas|tudo|o\\s+ecra|a\\s+tela))?$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'minimizar_janela',
      targetName: lastActiveTargetContext?.name || 'janela_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        'Minimizando as janelas, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-win-min-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'minimizar_tudo', parametro: '' },
      },
    };
  }

  // B2. Maximizar / Restaurar ("maximiza", "maximiza a janela", "restaura", "restaura a janela")
  const isRestoreWin = new RegExp(
    `^${politePrefix}(?:restaura|restaurar|restaure)(?:\\s+(?:a\\s+janela|esta\\s+janela|essa\\s+janela|o\\s+tamanho\\s+da\\s+janela))?$`
  ).test(norm);
  const isMaximizeWin = new RegExp(
    `^${politePrefix}(?:maximiza|maximizar|maximize)(?:\\s+(?:a\\s+janela|esta\\s+janela|essa\\s+janela|o\\s+ecra|a\\s+tela))?$`
  ).test(norm);
  if (isRestoreWin || isMaximizeWin) {
    return {
      matched: true,
      intentName: isRestoreWin ? 'restaurar_janela' : 'maximizar_janela',
      targetName: lastActiveTargetContext?.name || 'janela_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        isRestoreWin
          ? 'Restaurando a janela ativa, chefe.'
          : 'Maximizando a janela ativa, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-win-max-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'maximizar_janela', parametro: '' },
      },
    };
  }

  // B3. Colocar à esquerda ("coloca à esquerda", "coloca a janela à esquerda", "mete à esquerda", "põe à esquerda", "encaixa à esquerda", "divide a tela à esquerda")
  if (
    new RegExp(
      `^${politePrefix}(?:coloca|colocar|coloque|mete|meter|poe|por|encaixa|encaixar|arruma|arrumar|move|mover|divide|dividir)(?:\\s+(?:a\\s+janela|esta\\s+janela|a\\s+tela|o\\s+ecra))?\\s+(?:a|para\\s+a|na|no\\s+lado)\\s+esquerd[oa]$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'dividir_tela_esquerda',
      targetName: lastActiveTargetContext?.name || 'janela_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        'Janela colocada à esquerda, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-win-left-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'dividir_tela_esquerda', parametro: '' },
      },
    };
  }

  // B4. Colocar à direita ("coloca à direita", "coloca a janela à direita", "mete à direita", "põe à direita", "encaixa à direita", "divide a tela à direita")
  if (
    new RegExp(
      `^${politePrefix}(?:coloca|colocar|coloque|mete|meter|poe|por|encaixa|encaixar|arruma|arrumar|move|mover|divide|dividir)(?:\\s+(?:a\\s+janela|esta\\s+janela|a\\s+tela|o\\s+ecra))?\\s+(?:a|para\\s+a|na|no\\s+lado)\\s+direit[oa]$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'dividir_tela_direita',
      targetName: lastActiveTargetContext?.name || 'janela_ativa',
      spokenReply: sanitizeVoiceCatalogReply(
        'Janela colocada à direita, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-win-right-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'dividir_tela_direita', parametro: '' },
      },
    };
  }

  // B5. Alternar janela ("alterna para a outra janela", "muda para a outra janela", "troca de janela", "alterna a janela", "passa para a outra janela")
  if (
    new RegExp(
      `^${politePrefix}(?:(?:alterna|alternar|alterne|muda|mudar|mude|troca|trocar|troque|passa|passar|passe)\\s+(?:para\\s+(?:a\\s+)?outra\\s+janela|de\\s+janela|a\\s+janela|entre\\s+janelas)|outra\\s+janela)$`
    ).test(norm)
  ) {
    return {
      matched: true,
      intentName: 'alternar_janela',
      targetName: 'janela_anterior',
      spokenReply: sanitizeVoiceCatalogReply(
        'Alternei para a outra janela, chefe.',
        evolutionaryMemories
      ),
      functionCall: {
        id: `fc-win-switch-${Date.now()}`,
        name: 'controlarSistemaWindows',
        args: { operacao: 'alternar_janela', parametro: '' },
      },
    };
  }

  return null;
}

export function detectSuspectedTranscriptionFailureA(
  rawCleanedCommand: string
): { isSuspectedFailureA: boolean; reason: string } {
  const trimmed = String(rawCleanedCommand || '').trim();
  // Nunca classifica pronomes enclíticos com hífen ("fecha-o", "fecha-a", "minimiza-a", "abre-o") como comando truncado!
  if (
    /\b(?:abre|inicia|executa|arranca|lan[cç]a|fecha|encerra|termina|desliga|minimiza|maximiza|restaura)-(?:o|a|os|as)\b/i.test(
      trimmed
    )
  ) {
    return { isSuspectedFailureA: false, reason: '' };
  }
  const norm = normalizeText(trimmed)
    .replace(/[^a-z0-9-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!norm || norm.length <= 1) {
    return {
      isSuspectedFailureA: true,
      reason: 'transcricao_vazia_ou_1_caractere',
    };
  }

  // Palavras soltas que são apenas verbo truncado sem alvo quando o PTT foi largado cedo demais ("abre", "abre o", "abre o meu", "abre-me o meu", "fecha", "fecha o", "inicia", "encerra")
  if (
    /^(?:(?:pode|podes|poderia|poderias|podias|consegue|consegues|da\s+para|quero|preciso)\s+)?(?:abre|abrir|abra|fecha|fechar|feche|inicia|iniciar|inicie|executa|executar|execute|encerra|encerrar|encerre|termina|terminar|termine|desliga|desligar|desligue|arranca|arrancar|lanca|lancar|roda|rodar|joga|jogar|mete|meter|poe|por|coloca|colocar)(?:-me|\s+me)?(?:\s+(?:la|ai|ja|agora))?(?:\s+(?:o|a|os|as|ao|um|uma|meu|minha|meus|minhas|no|na|do|da|dos|das)){0,2}$/.test(
      norm
    )
  ) {
    return {
      isSuspectedFailureA: true,
      reason: 'comando_truncado_sem_alvo_apos_verbo',
    };
  }

  return { isSuspectedFailureA: false, reason: '' };
}

const FALSE_PANEL_CLAIM_SENTENCE_REGEX =
  /\b(?:projetando|projetei|projetado|abri\s+o\s+painel|abrindo\s+o\s+painel|painel\s+aberto|deixei\s+no\s+painel|coloquei\s+no\s+painel|mostrei\s+no\s+painel|exibi\s+no\s+painel|est[aá]\s+no\s+painel|confira\s+no\s+painel|veja\s+no\s+painel|no\s+painel\s+hologr[aá]fico|no\s+painel\s+ao\s+lado|no\s+painel\s+lateral)\b/i;

const PURE_FILLER_GREETING_REGEX =
  /^(?:pronto|claro|com\s+certeza|certo|entendido|ok|feito|aqui\s+est[aá]|olha\s+s[oó]|perfeito)(?:,\s*(?:chefe|senhor|comandante))?[!?.]*$/i;

export function stripFalsePanelClaimsFromText(rawText: string): string {
  const text = String(rawText || '').trim();
  if (!text) return '';

  const sentences = text
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const keptSentences: string[] = [];
  for (const sentence of sentences) {
    if (!FALSE_PANEL_CLAIM_SENTENCE_REGEX.test(sentence)) {
      keptSentences.push(sentence);
      continue;
    }
    const clauseCleaned = sentence
      .replace(
        /[,;—–-]\s*(?:e\s+)?(?:j[aá]\s+)?(?:projetei|projetando|abri|abrindo|coloquei|deixei|mostrei|exibi|est[aá]|confira|veja)\b[^.!?]*\bpainel\b[^.!?]*/gi,
        ''
      )
      .replace(
        /^(?:pronto(?:,\s*chefe)?[!.,]?\s*)?(?:j[aá]\s+)?(?:projetei|projetando|abri|abrindo|coloquei|deixei|mostrei|exibi)\b[^,.;!?]*\bpainel(?:\s+hologr[aá]fico|\s+ao\s+lado|\s+lateral)?\b[,;—–-]\s*/i,
        ''
      )
      .trim();

    if (
      clauseCleaned &&
      clauseCleaned.length >= 12 &&
      !FALSE_PANEL_CLAIM_SENTENCE_REGEX.test(clauseCleaned) &&
      !PURE_FILLER_GREETING_REGEX.test(clauseCleaned)
    ) {
      keptSentences.push(
        /[.!?]$/.test(clauseCleaned) ? clauseCleaned : `${clauseCleaned}.`
      );
    }
  }

  // Se após remover a frase falsa de painel restarem apenas cumprimentos genéricos sem conteúdo ("Pronto, chefe!"), devolve vazio
  const informativeSentences = keptSentences.filter(
    (s) => !PURE_FILLER_GREETING_REGEX.test(s)
  );
  if (informativeSentences.length === 0) {
    return '';
  }

  return keptSentences.join(' ').replace(/\s{2,}/g, ' ').trim();
}

function extractConciseInformativeTextFromPanelContent(
  rawContent: unknown
): string {
  const dataStr = String(rawContent ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  if (!dataStr) return '';

  // Trata panelArgs.conteudo estritamente como dados: remove cercas de código markdown, cabeçalhos e marcadores de lista
  const withoutFenceMarkers = dataStr
    .replace(/```[a-zA-Z0-9_-]*\s*/g, '')
    .replace(/```/g, '');

  const cleanedLines = withoutFenceMarkers
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*[-*•]\s+/, '')
        .replace(/\*\*|__/g, '')
        .trim()
    )
    .filter((line) => {
      if (!line) return false;
      // Ignora linhas divisórias de tabelas markdown
      if (/^\|?[\s:-]+\|[\s|:-]*$/.test(line)) return false;
      return true;
    });

  if (cleanedLines.length === 0) return '';

  // Se a primeira linha for apenas um título curto sem pontuação final e houver mais linhas informativas, prioriza o corpo informativo
  let bodyLines = cleanedLines;
  if (
    bodyLines.length > 1 &&
    bodyLines[0].length <= 65 &&
    !/[.!?:;]$/.test(bodyLines[0])
  ) {
    bodyLines = bodyLines.slice(1);
  }

  const joined = bodyLines
    .map((line) => (/[.!?:;]$/.test(line) ? line : `${line}.`))
    .join(' ');

  const strippedClaims = stripFalsePanelClaimsFromText(joined);
  if (!strippedClaims) return '';

  const sentences = strippedClaims
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const selected: string[] = [];
  let totalLen = 0;
  for (const s of sentences) {
    if (selected.length >= 3) break;
    if (selected.length > 0 && totalLen + s.length > 380) break;
    selected.push(s);
    totalLen += s.length + 1;
  }

  const concise = (selected.length > 0 ? selected.join(' ') : strippedClaims)
    .slice(0, 420)
    .trim();

  if (concise.length < 8) return '';
  return /[.!?]$/.test(concise) ? concise : `${concise}.`;
}

export function recoverInformativeReplyFromBlockedPanel(params: {
  rawSpokenReply: string;
  blockedPanelArgs?: Record<string, unknown> | null;
  evolutionaryMemories?: Array<{ fatoOuRegra?: string }>;
}): string {
  const cleanedSpoken = stripFalsePanelClaimsFromText(params.rawSpokenReply);
  if (cleanedSpoken.length >= 8) {
    return sanitizeVoiceCatalogReply(
      cleanedSpoken,
      params.evolutionaryMemories || []
    );
  }

  const recoveredFromContent = extractConciseInformativeTextFromPanelContent(
    params.blockedPanelArgs?.conteudo
  );
  if (recoveredFromContent.length >= 8) {
    return sanitizeVoiceCatalogReply(
      recoveredFromContent,
      params.evolutionaryMemories || []
    );
  }

  return sanitizeVoiceCatalogReply(
    'Chefe, podes especificar melhor o que gostarias de saber sobre esse tema?',
    params.evolutionaryMemories || []
  );
}

export interface SessionSearchGroundingState {
  query: string;
  reply: string;
  sources: Array<{ title: string; uri: string }>;
  timestamp: string;
}

export function isShowLastSearchSourcesPanelCommand(
  rawCommand: string
): boolean {
  const norm = normalizeText(
    String(rawCommand || '').replace(/^jarvis[\s,:-]*/i, '')
  );
  if (!norm) return false;
  if (
    /\b(?:nao|nunca|sem)\s+(?:abras?|abrir|mostres?|mostrar|projetes?|projetar|exibas?|exibir|uses?|usar)\b/i.test(
      norm
    )
  ) {
    return false;
  }
  return /^(?:por\s+favor\s+)?(?:mostrar|mostra|mostre|abrir|abre|abra|exibir|exibe|exiba|projetar|projeta|projete|ver|ve)\s+(?:as\s+|os\s+|o\s+)?(?:fontes(?:\s+da\s+(?:ultima\s+)?pesquisa)?(?:\s+no\s+painel(?:\s+holografico)?)?|painel\s+de\s+pesquisa(?:\s+da\s+ultima\s+pesquisa)?|(?:ultima\s+)?pesquisa\s+no\s+painel(?:\s+holografico)?)(?:\s+por\s+favor)?$/i.test(
    norm
  );
}

export function evaluateSearchSourcesPanelPolicy(params: {
  userCommand: string;
  responseReply?: string;
  responseSearchSources?: Array<{ title: string; uri: string }>;
  currentSessionSearch: SessionSearchGroundingState | null;
  timestamp?: string;
}): {
  handledLocallyAsShowSourcesCommand: boolean;
  shouldOpenPanel: boolean;
  panelData: {
    modulo: 'pesquisa';
    titulo: string;
    conteudo: string;
    timestamp: string;
    sources: Array<{ title: string; uri: string }>;
  } | null;
  spokenReply: string;
  nextSessionSearch: SessionSearchGroundingState | null;
} {
  const ts = params.timestamp || '12:00';
  const rawCmd = String(params.userCommand || '').trim();

  if (isShowLastSearchSourcesPanelCommand(rawCmd)) {
    const existing = params.currentSessionSearch;
    if (
      existing &&
      Array.isArray(existing.sources) &&
      existing.sources.length > 0
    ) {
      return {
        handledLocallyAsShowSourcesCommand: true,
        shouldOpenPanel: true,
        panelData: {
          modulo: 'pesquisa',
          titulo: 'PESQUISA GOOGLE EM TEMPO REAL // J.A.R.V.I.S.',
          conteudo: existing.reply,
          timestamp: existing.timestamp || ts,
          sources: existing.sources,
        },
        spokenReply:
          'Pronto, chefe! Projetei no painel holográfico as fontes verificadas da última pesquisa.',
        nextSessionSearch: existing,
      };
    }
    return {
      handledLocallyAsShowSourcesCommand: true,
      shouldOpenPanel: false,
      panelData: null,
      spokenReply:
        'Chefe, ainda não existem fontes verificadas de uma pesquisa recente nesta sessão para mostrar no painel.',
      nextSessionSearch: null,
    };
  }

  const incomingSources = Array.isArray(params.responseSearchSources)
    ? params.responseSearchSources.filter((s) => s && s.uri)
    : [];
  const replyText = String(params.responseReply || 'Entendido, chefe.').trim();

  if (incomingSources.length > 0) {
    const updatedSession: SessionSearchGroundingState = {
      query: rawCmd,
      reply: replyText,
      sources: incomingSources,
      timestamp: ts,
    };
    const panelIntent = validateHolographicPanelIntent(rawCmd, {
      modulo: 'pesquisa',
    });
    if (panelIntent.authorized) {
      return {
        handledLocallyAsShowSourcesCommand: false,
        shouldOpenPanel: true,
        panelData: {
          modulo: 'pesquisa',
          titulo: 'PESQUISA GOOGLE EM TEMPO REAL // J.A.R.V.I.S.',
          conteudo: replyText,
          timestamp: ts,
          sources: incomingSources,
        },
        spokenReply: replyText,
        nextSessionSearch: updatedSession,
      };
    }
    return {
      handledLocallyAsShowSourcesCommand: false,
      shouldOpenPanel: false,
      panelData: null,
      spokenReply: replyText,
      nextSessionSearch: updatedSession,
    };
  }

  // Nova consulta sem searchSources: limpa fontes anteriores para nunca atribuir fontes antigas a uma nova pesquisa
  return {
    handledLocallyAsShowSourcesCommand: false,
    shouldOpenPanel: false,
    panelData: null,
    spokenReply: replyText,
    nextSessionSearch: null,
  };
}

// ============================================================================
// FASE 11B.2.2 & FASE 11B.3 ETAPA 2 — INTEGRAÇÃO DE CONSULTA E CONTROLO
// INDIVIDUAL DO WINDOWS AUDIO SESSION ENGINE + RESPOSTAS NATURAIS PT-PT
// ============================================================================
export type AppAudioQueryFocus = 'volume' | 'mute' | 'general';

export type AppAudioSessionVoiceIntentKind =
  | 'query_app_audio'
  | 'set_app_volume'
  | 'mute_app_audio'
  | 'unmute_app_audio'
  | 'none';

export interface AppAudioSessionVoiceIntent {
  kind: AppAudioSessionVoiceIntentKind;
  rawTarget: string;
  authorizedTarget: AuthorizedAudioAppAllowlistEntry | null;
  queryFocus?: AppAudioQueryFocus;
  volumePercent?: number | null;
  reason: string;
}

const GLOBAL_SYSTEM_AUDIO_TARGETS_REGEX =
  /^(?:(?:o|a|os|as|meu|minha|meus|minhas|este|esta)\s+)?(?:pc|computador|sistema|sistema\s+operativo|windows|geral|global|master|mestre|principal|tudo|todos|ecra|monitor|colunas|altifalantes|fones|headphones|headset|microfone|som|audio|volume|silencio|mudo|mute)$/;

const ABSTRACT_APP_AUDIO_TARGETS_REGEX =
  /^(?:(?:o|a|os|as|alguma|algum|cada|qualquer)\s+)?(?:aplicacao|aplicacoes|aplicativo|aplicativos|app|apps|programa|programas|sessao|sessoes|sessao\s+de\s+(?:audio|som|volume)|sessoes\s+de\s+(?:audio|som|volume)|(?:(?:audio|som|volume)\s+)?(?:ativas?|abertas?)|sessoes\s+ativas|misturador(?:\s+de\s+(?:volume|som|audio))?|mixer(?:\s+de\s+(?:volume|som|audio))?|individual|individuais)$/;

function cleanExtractedAudioAppTargetCandidate(rawCandidate: string): string {
  let cleaned = String(rawCandidate || '')
    .trim()
    .replace(
      /\s+(?:(?:esta|encontra-se|continua|fica|ficou|tem)\s+(?:atualmente\s+|agora\s+)?)?(?:(?:para|a|em|nos|nas)\s+-?\d+(?:[.,]\d+)?(?:\s*%|\s+por\s+cento)?|mais\s+(?:alto|baixo)|no\s+(?:maximo|minimo|mudo)|em\s+(?:silencio|mute)|do\s+(?:silencio|mudo|mute)|mutad[oa]s?|silenciad[oa]s?|desmutad[oa]s?|sem\s+(?:som|audio)|com\s+(?:o\s+)?(?:som|audio)(?:\s+ativo)?|a\s+dar\s+som|ativo|ativa|inativo|inativa|um\s+(?:pouco|bocado)|no\s+(?:meu\s+)?(?:pc|computador|windows|sistema|misturador|mixer)|neste\s+momento|agora|atualmente|por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|jarvis).*$/i,
      ''
    )
    .replace(
      /\s+(?:para|a|em|nos|nas)\s+-?\d+(?:[.,]\d+)?(?:\s*%|\s+por\s+cento)?$/i,
      ''
    )
    .replace(/^(?:o|a|os|as|meu|minha|no|na|do|da|de|ao)\s+/i, '')
    .trim();

  // Remove prefixos genéricos de categoria ou substantivos de áudio quando seguidos do nome real da aplicação
  // (ex.: "volume do Spotify" -> "spotify", "som do Chrome" -> "chrome", "navegador Microsoft Edge" -> "microsoft edge")
  for (let i = 0; i < 2; i++) {
    const categoryPrefixMatch = cleaned.match(
      /^(?:navegador|browser|aplicacao|aplicativo|app|programa|processo|volume|som|audio|silencio|mudo|mute|sessao(?:\s+de\s+(?:audio|som|volume))?)(?:\s+individual|\s+da\s+sessao)?\s+(?:do\s+|da\s+|dos\s+|das\s+|de\s+|no\s+|na\s+)?(.+)$/i
    );
    if (categoryPrefixMatch && categoryPrefixMatch[1]) {
      const inner = categoryPrefixMatch[1]
        .replace(/^(?:o|a|meu|minha)\s+/i, '')
        .trim();
      if (inner) {
        cleaned = inner;
      }
    }
  }

  return cleaned
    .replace(
      /\s+(?:esta\s+(?:em\s+silencio|no\s+mudo|em\s+mute|mutad[oa]|silenciad[oa]|desmutad[oa]|sem\s+som|com\s+som|ativo|ativa|inativo|inativa)|no\s+(?:windows|pc|computador|sistema|misturador|mixer))$/i,
      ''
    )
    .replace(/[?.!,;:]+$/g, '')
    .trim();
}

function parseStrictAudioVolumeToken(rawNumericToken: string): {
  status: 'valid' | 'invalid';
  volumePercent: number | null;
} {
  const token = String(rawNumericToken || '').trim();
  if (!token) {
    return { status: 'invalid', volumePercent: null };
  }
  // Recusar valores decimais (ex.: "25.5" ou "25,5") e formatos não inteiros
  if (!/^-?\d+$/.test(token)) {
    return { status: 'invalid', volumePercent: null };
  }
  const parsed = Number(token);
  if (!Number.isInteger(parsed)) {
    return { status: 'invalid', volumePercent: null };
  }
  const validated = validateRequestedAudioVolumePercent(parsed);
  if (!validated || validated.volumePercent !== parsed) {
    return { status: 'invalid', volumePercent: null };
  }
  return { status: 'valid', volumePercent: validated.volumePercent };
}

function determineAppAudioQueryFocus(coreNorm: string): AppAudioQueryFocus {
  const asksAboutMute =
    /\b(?:silenciad[oa]s?|mutad[oa]s?|desmutad[oa]s?|em\s+mute|no\s+mudo|em\s+silencio|sem\s+som|sem\s+audio|estado\s+de\s+(?:mute|silencio))\b/.test(
      coreNorm
    );
  const asksExplicitVolumeLevel =
    /\b(?:qual\s+(?:e\s+)?o\s+volume|a\s+quanto\s+esta|em\s+quanto\s+esta|a\s+que\s+volume|em\s+que\s+volume|com\s+que\s+volume|que\s+volume|a\s+que\s+nivel|em\s+que\s+nivel|percentagem|verifica\s+o\s+volume|consulta\s+o\s+volume|ver\s+o\s+volume|mostra\s+o\s+volume|volume\s+d[oa])\b/.test(
      coreNorm
    );

  if (asksAboutMute && !asksExplicitVolumeLevel) {
    return 'mute';
  }
  if (asksExplicitVolumeLevel) {
    return 'volume';
  }
  return 'general';
}

/**
 * Classifica determinística e uniformemente comandos de voz relativos a sessões
 * de áudio de aplicações (Fase 11B.3 Etapa 2):
 * - kind: 'query_app_audio' | 'set_app_volume' | 'mute_app_audio' | 'unmute_app_audio' | 'none'
 * - Executado antes de isConversationalOrAdviceQuery, antes dos comandos de volume global
 *   e antes de extractNaturalOpenCommandTarget.
 * - Preserva integralmente os comandos de volume global do Windows ('none').
 */
export function classifyAppAudioSessionVoiceIntent(
  cleanedCommand: string
): AppAudioSessionVoiceIntent {
  let cmd = String(cleanedCommand || '').trim();
  for (let i = 0; i < 3; i++) {
    const prev = cmd;
    cmd = cmd
      .replace(
        /^(?:(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|ent[aã]o|olha|ouve|escuta|ei|oi|ol[aá]|agora|j[aá])\s*[,.\s!:-]*)+/i,
        ''
      )
      .replace(
        /[,.\s!:-]*(?:por\s+favor|por\s+gentileza|se\s+faz\s+favor|chefe|j[uú]nior|jarvis|agora|j[aá]|neste\s+momento|atualmente)[?.!,;:\s]*$/i,
        ''
      )
      .trim();
    if (cmd === prev) break;
  }

  if (!cmd) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // Normalização com preservação de símbolos numéricos (-, ., ,, %) para extração rigorosa de percentagens
  const foldedWithSymbols = cmd
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[?!;:]+/g, ' ')
    .replace(/[.,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const norm = normalizeText(cmd)
    .replace(/[?.!,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!norm || !foldedWithSymbols) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // Não intercetar pesquisas ou reprodução de vídeos/música no YouTube ("pesquisa som de chuva no YouTube")
  if (
    /\b(?:pesquisa|pesquisar|pesquise|procura|procurar|procure|busca|buscar|busque|reproduz|reproduzir|reproduza|toca|tocar|toque)\b.+\bno\s+youtube\b/.test(
      norm
    )
  ) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // Remover prefixos auxiliares corteses ("podes", "pode", "quero", "consegues", "faz o favor de")
  const coreNorm = norm
    .replace(
      /^(?:(?:podes|pode|podias|poderia|poderias|consegues|consegue|da\s+para|quero|preciso|gostaria\s+de|faz\s+(?:o\s+)?favor\s+de)\s+)+/,
      ''
    )
    .trim();

  const coreFolded = foldedWithSymbols
    .replace(
      /^(?:(?:podes|pode|podias|poderia|poderias|consegues|consegue|da\s+para|quero|preciso|gostaria\s+de|faz\s+(?:o\s+)?favor\s+de)\s+)+/,
      ''
    )
    .trim();

  // Verificar presença de termos semânticos de áudio/volume/mute/sessão
  const hasAudioKeyword =
    /\b(?:volume|som|audio|silencio|silenciad[oa]s?|silenciar|silencia|silencie|mudo|mute|mutad[oa]s?|mutar|muta|desmutad[oa]s?|desmutar|desmuta|desmute|unmute|sessao\s+de\s+(?:audio|som|volume)|sessoes\s+de\s+(?:audio|som|volume)|misturador(?:\s+de\s+(?:volume|som|audio))?|mixer(?:\s+de\s+(?:volume|som|audio))?)\b/.test(
      coreNorm
    );

  // Padrão curto natural de volume individual sem a palavra "volume"/"som":
  // Ex.: "Baixa Spotify para 30%.", "Aumenta Discord para 70 por cento.", "Coloca Chrome a 20%.", "Mete o Spotify nos 50%.", "Reduz o Discord para 15%."
  // NOTA: Não usa \b imediatamente após o símbolo %.
  const shortImplicitVolumeMatch = coreFolded.match(
    /^(?:aumenta|aumentar|aumente|sobe|subir|suba|eleva|elevar|baixa|baixar|baixe|abaixa|abaixar|abaixe|diminui|diminuir|diminua|desce|descer|reduz|reduzir|reduza|ajusta|ajustar|ajuste|mete|meter|meta|poe|por|ponha|coloca|colocar|coloque|define|definir|defina|muda|mudar|mude|altera|alterar|altere|bota|botar|bote|regula|regular|regule|deixa|deixar|deixe)\s+(?:o\s+|a\s+)?(.+?)\s+(?:para|a|em|nos|nas)\s+(-?\d+(?:[.,]\d+)?)(?:\s*%|\s+por\s+cento)(?=\s|$|[.,;!?])/
  );

  if (!hasAudioKeyword && !shortImplicitVolumeMatch) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // Distinguir intenção de consulta (leitura) vs. controlo (unmute / mute / set_volume)
  const hasExplicitQueryFraming =
    !shortImplicitVolumeMatch &&
    (/^(?:qual|quais|quanto|quantos|como\s+esta|como\s+estao|a\s+quanto\s+esta|em\s+quanto\s+esta|a\s+que\s+nivel|em\s+que\s+nivel|a\s+que\s+volume|em\s+que\s+volume|com\s+que\s+volume|que\s+volume|verifica|verificar|verifique|consulta|consultar|consulte|confirma|confirmar|confirme|checa|checar|cheque|confere|conferir|ve|ver|veja|olha|olhar|mostra|mostrar|mostre|diz(?:-me)?|me\s+diz|dizer|diga|informa|informar|informe|saber|sabes|lista|listar|liste|que\s+(?:aplicacoes|programas|apps|sessoes))\b/.test(
      coreNorm
    ) ||
      /\b(?:qual\s+(?:e\s+)?o\s+(?:volume|som|audio|estado)|a\s+quanto\s+esta\s+o\s+(?:volume|som|audio)|como\s+esta\s+o\s+(?:volume|som|audio))\b/.test(
        coreNorm
      ) ||
      /^(?:se\s+)?(?:(?:o|a)\s+)?.+?\s+(?:esta|encontra-se|continua|tem)\s+(?:atualmente\s+|agora\s+)?(?:em\s+silencio|no\s+mudo|em\s+mute|mutad[oa]s?|silenciad[oa]s?|desmutad[oa]s?|sem\s+som|com\s+som|com\s+o\s+som\s+ativo|com\s+audio|sem\s+audio|a\s+dar\s+som)\b/.test(
        coreNorm
      ));

  // REGRA 4.4: Deteção de UNMUTE acontece obrigatoriamente ANTES da deteção de MUTE
  const unmuteDirectMatch = !hasExplicitQueryFraming
    ? coreNorm.match(
        /^(?:tira|tirar|tire|remove|remover|remova|desativa|desativar|desative|desliga|desligar|desligue)\s+(?:o\s+)?(?:mute|mudo|silencio)(?:\s+(?:do|da|de|ao|a|no|na|o|a))?(?:\s+(.+))?$/
      ) ||
      coreNorm.match(
        /^(?:tira|tirar|tire|retira|retirar|retire)\s+(?:o\s+|a\s+)?(.+?)\s+do\s+(?:mudo|mute|silencio)\b/
      ) ||
      coreNorm.match(
        /^(?:desmuta|desmutar|desmute|unmute)\s*(?:o\s+(?:som|audio|volume)\s+d[oa]\s+|a\s+sessao\s+d[oa]\s+|o\s+|a\s+)?(.*)$/
      ) ||
      coreNorm.match(
        /^(?:reativa|reativar|reative|ativa|ativar|ative|restaura|restaurar|restaure|devolve|devolver|devolva|liga|ligar|ligue)\s+(?:o\s+)?(?:som|audio|volume)(?:\s+individual|\s+da\s+sessao)?(?:\s+(?:do|da|de|no|na|ao|o|a)\s+(.+))?$/
      )
    : null;

  const isUnmuteAction = Boolean(unmuteDirectMatch);

  // Deteção de MUTE (apenas se não for consulta nem unmute)
  const muteDirectMatch =
    !hasExplicitQueryFraming && !isUnmuteAction
      ? coreNorm.match(
          /^(?:silencia|silenciar|silencie|muta|mutar|mute)\s*(?:o\s+(?:som|audio|volume)\s+d[oa]\s+|a\s+sessao\s+d[oa]\s+|o\s+|a\s+)?(.*)$/
        ) ||
        coreNorm.match(
          /^(?:coloca|colocar|coloque|mete|meter|meta|poe|por|ponha|deixa|deixar|deixe|bota|botar|bote)\s+(?:o\s+|a\s+)?(.+?)\s+(?:em\s+mute|no\s+mudo|em\s+silencio|sem\s+som|sem\s+audio)\b/
        ) ||
        coreNorm.match(
          /^(?:coloca|colocar|coloque|mete|meter|meta|poe|por|ponha|deixa|deixar|deixe)\s+(?:em\s+mute|no\s+mudo|em\s+silencio|sem\s+som|sem\s+audio)\s+(?:o\s+|a\s+)?(.+)$/
        ) ||
        coreNorm.match(
          /^(?:tira|tirar|tire|corta|cortar|corte|desliga|desligar|desligue|desativa|desativar|desative)\s+(?:o\s+)?(?:som|audio)(?:\s+individual|\s+da\s+sessao)?(?:\s+(?:do|da|de|no|na|ao)\s+(.+))?$/
        )
      : null;

  const isMuteAction = Boolean(muteDirectMatch);

  // Deteção de alteração de volume (SET_VOLUME)
  const isSetVolumeAction =
    !hasExplicitQueryFraming &&
    !isUnmuteAction &&
    !isMuteAction &&
    (Boolean(shortImplicitVolumeMatch) ||
      /^(?:aumenta|aumentar|aumente|sobe|subir|suba|eleva|elevar|baixa|baixar|baixe|abaixa|abaixar|abaixe|diminui|diminuir|diminua|desce|descer|reduz|reduzir|reduza|ajusta|ajustar|ajuste|mete|meter|meta|poe|por|ponha|coloca|colocar|coloque|define|definir|defina|muda|mudar|mude|altera|alterar|altere|bota|botar|bote|regula|regular|regule|deixa|deixar|deixe)\b/.test(
        coreNorm
      ) ||
      /^(?:o\s+)?(?:volume|som|audio)\s+(?:individual\s+|da\s+sessao\s+)?(?:do|da|de|no|na)\s+.+?\s+(?:para|a|em|nos|nas)\s+-?\d+/.test(
        coreFolded
      ));

  if (
    !hasExplicitQueryFraming &&
    !isUnmuteAction &&
    !isMuteAction &&
    !isSetVolumeAction
  ) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // Extração do candidato a alvo
  let rawCandidate = '';

  if (isUnmuteAction && unmuteDirectMatch && unmuteDirectMatch[1]) {
    rawCandidate = unmuteDirectMatch[1];
  } else if (isMuteAction && muteDirectMatch && muteDirectMatch[1]) {
    rawCandidate = muteDirectMatch[1];
  } else if (shortImplicitVolumeMatch && shortImplicitVolumeMatch[1]) {
    rawCandidate = shortImplicitVolumeMatch[1];
  }

  // Padrão 1: "... volume/som/áudio/sessão [individual] do/da/no/na <alvo>"
  if (!rawCandidate) {
    const afterAudioNounMatch = coreFolded.match(
      /\b(?:volume|som|audio|silencio|mudo|mute|(?:sessao|sessoes)(?:\s+de\s+(?:audio|som|volume))?)(?:\s+individual|\s+individuais|\s+da\s+sessao|\s+das\s+sessoes|\s+atual|\s+ativas?|\s+abertas?)?\s+(?:do|da|dos|das|de(?!\s+(?:audio|som|volume)\b)|no|na)\s+(.+)$/
    );
    if (afterAudioNounMatch && afterAudioNounMatch[1]) {
      rawCandidate = afterAudioNounMatch[1];
    }
  }

  // Padrão 2: "o/a <alvo> está em silêncio / mutado / no mudo / sem som / com som..."
  if (!rawCandidate) {
    const subjectStateMatch =
      coreNorm.match(
        /^(?:(?:verifica|confirma|consulta|ve|diz(?:-me)?|me\s+diz|saber)\s+se\s+)?(?:(?:o|a)\s+)?(.+?)\s+(?:esta|encontra-se|continua|tem)\s+(?:atualmente\s+|agora\s+)?(?:em\s+silencio|no\s+mudo|em\s+mute|mutad[oa]s?|silenciad[oa]s?|desmutad[oa]s?|sem\s+som|com\s+som|com\s+o\s+som\s+ativo|com\s+audio|sem\s+audio|a\s+dar\s+som|com\s+que\s+volume|em\s+que\s+volume|a\s+quanto\s+de\s+volume)\b/
      ) ||
      coreNorm.match(
        /^(?:a\s+que\s+volume|em\s+que\s+volume|com\s+que\s+volume|a\s+quanto|em\s+quanto)\s+esta\s+(?:o\s+(?:volume|som|audio)\s+d[oa]\s+|a\s+sessao\s+d[oa]\s+|o\s+|a\s+)?(.+)$/
      );
    if (subjectStateMatch && subjectStateMatch[1]) {
      rawCandidate = subjectStateMatch[1];
    }
  }

  // Padrão 3: "no/do <alvo> qual é o volume / a quanto está o som..."
  if (!rawCandidate) {
    const leadingTargetMatch = coreNorm.match(
      /^(?:no|na|do|da|para\s+o|para\s+a)\s+(.+?)\s+(?:qual|como|a\s+quanto|em\s+quanto|verifica|consulta)\b/
    );
    if (leadingTargetMatch && leadingTargetMatch[1]) {
      rawCandidate = leadingTargetMatch[1];
    }
  }

  // Padrão 4: "<verbo de volume> [o] <alvo> [para/a/em] <N>" quando tem keyword de áudio noutra posição
  if (!rawCandidate && isSetVolumeAction) {
    const verbTargetMatch = coreFolded.match(
      /^(?:aumenta|aumentar|aumente|sobe|subir|suba|eleva|elevar|baixa|baixar|baixe|abaixa|abaixar|abaixe|diminui|diminuir|diminua|desce|descer|reduz|reduzir|reduza|ajusta|ajustar|ajuste|mete|meter|meta|poe|por|ponha|coloca|colocar|coloque|define|definir|defina|muda|mudar|mude|altera|alterar|altere|bota|botar|bote|regula|regular|regule|deixa|deixar|deixe)\s+(?:o\s+|a\s+)?(.+?)(?:\s+(?:para|a|em|nos|nas)\s+-?\d+(?:[.,]\d+)?(?:\s*%|\s+por\s+cento)?)?$/
    );
    if (verbTargetMatch && verbTargetMatch[1]) {
      rawCandidate = verbTargetMatch[1];
    }
  }

  const cleanedTarget = cleanExtractedAudioAppTargetCandidate(rawCandidate);

  // 1. Se o alvo extraído for um termo global do sistema/PC ("pc", "computador", "sistema", "windows", "geral", "som", "volume"),
  // NÃO é consulta nem alteração por aplicação — mantém o fluxo atual de volume global ('none').
  if (cleanedTarget && GLOBAL_SYSTEM_AUDIO_TARGETS_REGEX.test(cleanedTarget)) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: 'global_system_audio_target',
    };
  }

  // 2. Se o alvo extraído for uma referência abstrata a aplicação/sessão ("da aplicação", "das aplicações", "da app", "das sessões de áudio")
  // ou se a frase pedir explicitamente sessões/aplicações sem especificar qual aplicação:
  const mentionsAbstractAppOrSessionScope =
    (cleanedTarget !== '' &&
      ABSTRACT_APP_AUDIO_TARGETS_REGEX.test(cleanedTarget)) ||
    (!cleanedTarget &&
      /\b(?:aplicacao|aplicacoes|aplicativo|aplicativos|app|apps|programa|programas|sessao\s+de\s+(?:audio|som|volume)|sessoes\s+de\s+(?:audio|som|volume)|sessoes\s+ativas|volume\s+individual|volumes\s+individuais|misturador(?:\s+de\s+(?:volume|som|audio))?|mixer(?:\s+de\s+(?:volume|som|audio))?)\b/.test(
        coreNorm
      ));

  if (mentionsAbstractAppOrSessionScope) {
    if (isUnmuteAction) {
      return {
        kind: 'unmute_app_audio',
        rawTarget: '',
        authorizedTarget: null,
        reason: 'missing_target',
      };
    }
    if (isMuteAction) {
      return {
        kind: 'mute_app_audio',
        rawTarget: '',
        authorizedTarget: null,
        reason: 'missing_target',
      };
    }
    if (isSetVolumeAction) {
      return {
        kind: 'set_app_volume',
        rawTarget: '',
        authorizedTarget: null,
        volumePercent: null,
        reason: 'missing_target',
      };
    }
    return {
      kind: 'query_app_audio',
      rawTarget: '',
      authorizedTarget: null,
      queryFocus: determineAppAudioQueryFocus(coreNorm),
      reason: 'missing_target',
    };
  }

  // 3. Se não há alvo específico nem menção a aplicação/sessão (ex.: "qual é o volume?", "aumenta o volume", "coloca o volume a 40%", "silencia o som", "tira o som"):
  // mantém o fluxo de volume global ('none').
  if (!cleanedTarget) {
    return {
      kind: 'none',
      rawTarget: '',
      authorizedTarget: null,
      reason: '',
    };
  }

  // 4. Alvo específico extraído (quer pertença à allowlist — Discord, Spotify, Edge, Chrome, etc. — quer seja outra app não autorizada como Notepad/Calculadora):
  const allowlistEntry = resolveAuthorizedAudioAppTarget(cleanedTarget);
  const resolvedOrRawTarget = allowlistEntry
    ? allowlistEntry.targetId
    : cleanedTarget;

  if (isUnmuteAction) {
    return {
      kind: 'unmute_app_audio',
      rawTarget: resolvedOrRawTarget,
      authorizedTarget: allowlistEntry,
      reason: allowlistEntry
        ? 'authorized_allowlist_target'
        : 'unlisted_specific_target',
    };
  }

  if (isMuteAction) {
    return {
      kind: 'mute_app_audio',
      rawTarget: resolvedOrRawTarget,
      authorizedTarget: allowlistEntry,
      reason: allowlistEntry
        ? 'authorized_allowlist_target'
        : 'unlisted_specific_target',
    };
  }

  if (isSetVolumeAction) {
    // Extrair o token numérico do comando sem usar \b após %
    const levelMatch =
      (shortImplicitVolumeMatch && shortImplicitVolumeMatch[2]
        ? [shortImplicitVolumeMatch[0], shortImplicitVolumeMatch[2]]
        : null) ||
      coreFolded.match(
        /(?:para|a|em|nos|nas)\s+(-?\d+(?:[.,]\d+)?)(?:\s*%|\s+por\s+cento)?(?=\s|$|[.,;!?])/
      ) ||
      coreFolded.match(
        /(-?\d+(?:[.,]\d+)?)(?:\s*%|\s+por\s+cento)(?=\s|$|[.,;!?])/
      );

    if (!levelMatch || !levelMatch[1]) {
      return {
        kind: 'set_app_volume',
        rawTarget: resolvedOrRawTarget,
        authorizedTarget: allowlistEntry,
        volumePercent: null,
        reason: allowlistEntry
          ? 'missing_volume_level'
          : 'unlisted_specific_target',
      };
    }

    const parsedLevel = parseStrictAudioVolumeToken(levelMatch[1]);
    if (parsedLevel.status === 'invalid' || parsedLevel.volumePercent === null) {
      return {
        kind: 'set_app_volume',
        rawTarget: resolvedOrRawTarget,
        authorizedTarget: allowlistEntry,
        volumePercent: null,
        reason: allowlistEntry
          ? 'invalid_volume_level'
          : 'unlisted_specific_target',
      };
    }

    return {
      kind: 'set_app_volume',
      rawTarget: resolvedOrRawTarget,
      authorizedTarget: allowlistEntry,
      volumePercent: parsedLevel.volumePercent,
      reason: allowlistEntry
        ? 'authorized_allowlist_target'
        : 'unlisted_specific_target',
    };
  }

  return {
    kind: 'query_app_audio',
    rawTarget: resolvedOrRawTarget,
    authorizedTarget: allowlistEntry,
    queryFocus: determineAppAudioQueryFocus(coreNorm),
    reason: allowlistEntry
      ? 'authorized_allowlist_target'
      : 'unlisted_specific_target',
  };
}

export interface GeminiAppAudioToolValidationResult {
  ok: boolean;
  reason:
    | 'valid'
    | 'missing_target'
    | 'target_not_authorized'
    | 'missing_volume_level'
    | 'invalid_volume_level'
    | 'ambiguous_or_invalid_param';
  rawTarget: string;
  authorizedTarget: AuthorizedAudioAppAllowlistEntry | null;
  volumePercent: number | null;
}

/**
 * Valida de forma estrita no servidor os parâmetros das tool calls Gemini:
 * - definir_volume_aplicacao ("spotify:30")
 * - silenciar_audio_aplicacao ("spotify")
 * - reativar_audio_aplicacao ("discord")
 * - consultar_audio_aplicacao ("spotify")
 */
export function parseAndValidateGeminiAppAudioControlParam(
  operacao: string,
  rawParametro: unknown
): GeminiAppAudioToolValidationResult {
  const op = String(operacao || '')
    .trim()
    .toLowerCase();
  const rawParam = String(rawParametro ?? '').trim();

  if (!rawParam) {
    return {
      ok: false,
      reason: 'missing_target',
      rawTarget: '',
      authorizedTarget: null,
      volumePercent: null,
    };
  }

  // Rejeitar parâmetros com múltiplos alvos ou separadores compostos
  if (/[;&|]/.test(rawParam)) {
    return {
      ok: false,
      reason: 'ambiguous_or_invalid_param',
      rawTarget: rawParam,
      authorizedTarget: null,
      volumePercent: null,
    };
  }

  if (
    op === 'silenciar_audio_aplicacao' ||
    op === 'reativar_audio_aplicacao' ||
    op === 'consultar_audio_aplicacao'
  ) {
    const cleaned = cleanExtractedAudioAppTargetCandidate(rawParam);
    if (!cleaned || ABSTRACT_APP_AUDIO_TARGETS_REGEX.test(cleaned)) {
      return {
        ok: false,
        reason: 'missing_target',
        rawTarget: '',
        authorizedTarget: null,
        volumePercent: null,
      };
    }
    const authTarget = resolveAuthorizedAudioAppTarget(cleaned);
    if (!authTarget) {
      return {
        ok: false,
        reason: 'target_not_authorized',
        rawTarget: cleaned,
        authorizedTarget: null,
        volumePercent: null,
      };
    }
    return {
      ok: true,
      reason: 'valid',
      rawTarget: authTarget.targetId,
      authorizedTarget: authTarget,
      volumePercent: null,
    };
  }

  if (op === 'definir_volume_aplicacao') {
    // Formato canónico "spotify:30" ou formato alternativo inequívoco "spotify 30%" / "spotify=30"
    const colonOrSpaceMatch = rawParam.match(
      /^([a-zA-Z0-9\s._-]+?)\s*(?::|=|\s+)\s*(-?\d+(?:[.,]\d+)?)\s*(?:%|por\s+cento)?$/i
    );

    if (!colonOrSpaceMatch) {
      // Verificar se o modelo enviou apenas o nome da aplicação sem percentagem
      const cleanedOnlyTarget = cleanExtractedAudioAppTargetCandidate(rawParam);
      const authOnlyTarget = cleanedOnlyTarget
        ? resolveAuthorizedAudioAppTarget(cleanedOnlyTarget)
        : null;
      if (authOnlyTarget) {
        return {
          ok: false,
          reason: 'missing_volume_level',
          rawTarget: authOnlyTarget.targetId,
          authorizedTarget: authOnlyTarget,
          volumePercent: null,
        };
      }
      if (cleanedOnlyTarget && !/\d/.test(cleanedOnlyTarget)) {
        return {
          ok: false,
          reason: 'target_not_authorized',
          rawTarget: cleanedOnlyTarget,
          authorizedTarget: null,
          volumePercent: null,
        };
      }
      return {
        ok: false,
        reason: 'ambiguous_or_invalid_param',
        rawTarget: rawParam,
        authorizedTarget: null,
        volumePercent: null,
      };
    }

    const rawTargetPart = cleanExtractedAudioAppTargetCandidate(
      colonOrSpaceMatch[1]
    );
    const rawNumberPart = colonOrSpaceMatch[2].trim();

    if (!rawTargetPart || ABSTRACT_APP_AUDIO_TARGETS_REGEX.test(rawTargetPart)) {
      return {
        ok: false,
        reason: 'missing_target',
        rawTarget: '',
        authorizedTarget: null,
        volumePercent: null,
      };
    }

    const authTarget = resolveAuthorizedAudioAppTarget(rawTargetPart);
    if (!authTarget) {
      return {
        ok: false,
        reason: 'target_not_authorized',
        rawTarget: rawTargetPart,
        authorizedTarget: null,
        volumePercent: null,
      };
    }

    const parsedLevel = parseStrictAudioVolumeToken(rawNumberPart);
    if (parsedLevel.status === 'invalid' || parsedLevel.volumePercent === null) {
      return {
        ok: false,
        reason: 'invalid_volume_level',
        rawTarget: authTarget.targetId,
        authorizedTarget: authTarget,
        volumePercent: null,
      };
    }

    return {
      ok: true,
      reason: 'valid',
      rawTarget: authTarget.targetId,
      authorizedTarget: authTarget,
      volumePercent: parsedLevel.volumePercent,
    };
  }

  return {
    ok: false,
    reason: 'ambiguous_or_invalid_param',
    rawTarget: rawParam,
    authorizedTarget: null,
    volumePercent: null,
  };
}

function formatSessionCountWordPt(count: number, feminine = true): string {
  if (count === 1) return feminine ? 'uma' : 'um';
  if (count === 2) return feminine ? 'duas' : 'dois';
  if (count === 3) return 'três';
  if (count === 4) return 'quatro';
  if (count === 5) return 'cinco';
  return String(count);
}

/**
 * Constrói uma resposta natural, curta e inteligente em português de Portugal (PT-PT)
 * exclusivamente a partir dos campos reais de WindowsAudioSessionQueryResult devolvidos
 * pelo Windows Core Audio, respeitando o foco da pergunta (volume, mute ou general)
 * e nunca verbalizando telemetria interna (PID, rawVolumeScalar, GUIDs, HRESULT ou estados em inglês).
 */
export function formatWindowsAudioSessionQueryReplyPt(
  result: WindowsAudioSessionQueryResult,
  queryFocus: AppAudioQueryFocus = 'general'
): string {
  const appName =
    (typeof result.targetDisplayName === 'string' &&
      result.targetDisplayName.trim()) ||
    (typeof result.requestedTarget === 'string' &&
      result.requestedTarget.trim()) ||
    'a aplicação';

  switch (result.status) {
    case 'OK': {
      if (!Array.isArray(result.sessions) || result.sessions.length === 0) {
        return `O ${appName} está aberto, mas não tem nenhuma sessão de áudio neste momento.`;
      }

      if (result.sessions.length === 1) {
        const s = result.sessions[0];

        if (queryFocus === 'mute') {
          return s.muted
            ? `Sim, chefe. O ${appName} está silenciado.`
            : `Não, chefe. O ${appName} não está silenciado.`;
        }

        if (queryFocus === 'volume') {
          if (s.muted) {
            return `O ${appName} está a ${s.volumePercent}%, mas encontra-se silenciado, chefe.`;
          }
          if (s.state === 'Inactive') {
            return `O ${appName} está a ${s.volumePercent}%, com a sessão inativa neste momento.`;
          }
          return `O ${appName} está a ${s.volumePercent}%, chefe.`;
        }

        // queryFocus === 'general'
        if (s.state === 'Active') {
          return s.muted
            ? `O ${appName} tem uma sessão ativa a ${s.volumePercent}%, mas está silenciado.`
            : `O ${appName} está a reproduzir áudio a ${s.volumePercent}% e não está silenciado.`;
        }
        return s.muted
          ? `O ${appName} tem uma sessão de áudio inativa a ${s.volumePercent}% e está silenciado.`
          : `O ${appName} tem uma sessão de áudio inativa, com o volume a ${s.volumePercent}% e sem estar silenciado.`;
      }

      // Múltiplas sessões (result.sessions.length > 1)
      const sessions = result.sessions;
      const countWord = formatSessionCountWordPt(sessions.length, true);
      const allWordCap = sessions.length === 2 ? 'Ambas' : 'Todas';
      const allWordLow = sessions.length === 2 ? 'ambas' : 'todas';

      const first = sessions[0];
      const allSameState = sessions.every((s) => s.state === first.state);
      const allSameVolume = sessions.every(
        (s) => s.volumePercent === first.volumePercent
      );
      const allSameMute = sessions.every((s) => s.muted === first.muted);

      if (queryFocus === 'mute') {
        if (allSameMute) {
          return first.muted
            ? `Sim, chefe. O ${appName} tem ${countWord} sessões de áudio e ${allWordLow} estão silenciadas.`
            : `Não, chefe. O ${appName} tem ${countWord} sessões de áudio e nenhuma está silenciada.`;
        }
        if (sessions.length === 2) {
          return `O ${appName} tem duas sessões de áudio: uma está silenciada e a outra não está silenciada.`;
        }
        const mutedCount = sessions.filter((s) => s.muted).length;
        const unmutedCount = sessions.length - mutedCount;
        return `O ${appName} tem ${countWord} sessões de áudio: ${formatSessionCountWordPt(
          mutedCount,
          true
        )} ${mutedCount === 1 ? 'está silenciada' : 'estão silenciadas'} e ${formatSessionCountWordPt(
          unmutedCount,
          true
        )} ${unmutedCount === 1 ? 'não está silenciada' : 'não estão silenciadas'}.`;
      }

      if (queryFocus === 'volume') {
        if (allSameVolume && allSameState && allSameMute) {
          return `O ${appName} tem ${countWord} sessões de áudio, ${allWordLow} a ${first.volumePercent}%${
            first.muted ? ' e silenciadas' : ''
          }.`;
        }
        if (sessions.length === 2) {
          const s0State = sessions[0].state === 'Active' ? 'ativa' : 'inativa';
          const s1State = sessions[1].state === 'Active' ? 'ativa' : 'inativa';
          const s0Mute = sessions[0].muted ? ' (silenciada)' : '';
          const s1Mute = sessions[1].muted ? ' (silenciada)' : '';
          return `O ${appName} tem duas sessões de áudio. Uma está ${s0State} a ${sessions[0].volumePercent}%${s0Mute} e a outra está ${s1State} a ${sessions[1].volumePercent}%${s1Mute}.`;
        }
        const parts = sessions.map((s, idx) => {
          const st = s.state === 'Active' ? 'ativa' : 'inativa';
          const mt = s.muted ? ' e silenciada' : '';
          return `a ${idx + 1}.ª está ${st} a ${s.volumePercent}%${mt}`;
        });
        return `O ${appName} tem ${countWord} sessões de áudio: ${parts.join('; ')}.`;
      }

      // queryFocus === 'general' em múltiplas sessões
      if (allSameState && allSameVolume && allSameMute) {
        const statePlural = first.state === 'Active' ? 'ativas' : 'inativas';
        const muteClause = first.muted
          ? 'e estão silenciadas'
          : 'e sem estarem silenciadas';
        return `O ${appName} tem ${countWord} sessões de áudio. ${allWordCap} estão ${statePlural}, com o volume a ${first.volumePercent}% ${muteClause}.`;
      }

      if (sessions.length === 2) {
        const s0State = sessions[0].state === 'Active' ? 'ativa' : 'inativa';
        const s1State = sessions[1].state === 'Active' ? 'ativa' : 'inativa';
        const s0Mute = sessions[0].muted ? ' e silenciada' : '';
        const s1Mute = sessions[1].muted ? ' e silenciada' : '';
        return `O ${appName} tem duas sessões de áudio. Uma está ${s0State} a ${sessions[0].volumePercent}%${s0Mute} e a outra está ${s1State} a ${sessions[1].volumePercent}%${s1Mute}.`;
      }

      const generalParts = sessions.map((s, idx) => {
        const st = s.state === 'Active' ? 'ativa' : 'inativa';
        const mt = s.muted ? ' e silenciada' : '';
        return `a ${idx + 1}.ª está ${st} a ${s.volumePercent}%${mt}`;
      });
      return `O ${appName} tem ${countWord} sessões de áudio: ${generalParts.join('; ')}.`;
    }

    case 'NO_AUDIO_SESSION':
      return `O ${appName} está aberto, mas não tem nenhuma sessão de áudio neste momento.`;

    case 'APP_NOT_RUNNING':
      return `O ${appName} não está aberto neste momento.`;

    case 'TARGET_NOT_AUTHORIZED':
      return 'Não tenho autorização para consultar individualmente o áudio dessa aplicação. Posso consultar Spotify, Discord, Edge, Chrome, Firefox, Brave, Opera, VLC e OBS.';

    case 'PLATFORM_NOT_SUPPORTED':
      return `A consulta individual de áudio do ${appName} requer o Windows 11.`;

    case 'EXECUTION_ERROR': {
      const sysCheckFailures =
        result.diagnostics?.ignoredSystemSessionCheckFailureCount ?? 0;
      if (sysCheckFailures > 0) {
        return `Por segurança, não foi possível identificar a sessão de áudio do ${appName} com fiabilidade.`;
      }
      return `Não foi possível consultar o estado de áudio do ${appName} neste momento.`;
    }
  }
}

/**
 * Constrói uma resposta natural, curta e inteligente em português de Portugal (PT-PT)
 * exclusivamente a partir do resultado real WindowsAudioSessionControlResult devolvido
 * por setWindowsAppAudioVolume() ou setWindowsAppAudioMute().
 *
 * Regras estritas:
 * - Nunca afirma sucesso total quando status === 'APPLIED_PARTIAL'.
 * - Extrai os valores efetivamente confirmados das sessões com applied && verified.
 * - Nunca converte uma falha de IsSystemSoundsSession() em NO_AUDIO_SESSION.
 * - Nunca verbaliza PIDs, escalares float, GUIDs, HRESULTs ou estados em inglês.
 */
export function formatWindowsAudioSessionControlReplyPt(
  result: WindowsAudioSessionControlResult
): string {
  const appName =
    (typeof result.targetDisplayName === 'string' &&
      result.targetDisplayName.trim()) ||
    (typeof result.requestedTarget === 'string' &&
      result.requestedTarget.trim()) ||
    'a aplicação';

  const verifiedSessions = Array.isArray(result.sessions)
    ? result.sessions.filter((s) => s.applied && s.verified)
    : [];

  const confirmedCount =
    verifiedSessions.length > 0
      ? verifiedSessions.length
      : result.appliedSessionCount;

  const confirmedVolumePercent =
    verifiedSessions.length > 0
      ? verifiedSessions[0].volumePercent
      : typeof result.requestedVolumePercent === 'number'
      ? result.requestedVolumePercent
      : 0;

  const confirmedMuted =
    verifiedSessions.length > 0
      ? verifiedSessions[0].muted
      : Boolean(result.requestedMuted);

  switch (result.status) {
    case 'APPLIED_ALL': {
      if (result.action === 'set_volume') {
        if (confirmedCount > 1) {
          const countWord = formatSessionCountWordPt(confirmedCount, true);
          return `Ajustei as ${countWord} sessões do ${appName} para ${confirmedVolumePercent}%.`;
        }
        return `Coloquei o volume do ${appName} nos ${confirmedVolumePercent}%, chefe.`;
      }

      // action === 'set_mute'
      if (confirmedMuted) {
        if (confirmedCount > 1) {
          const countWord = formatSessionCountWordPt(confirmedCount, true);
          return `Silenciei as ${countWord} sessões de áudio do ${appName}.`;
        }
        return `Silenciei o áudio do ${appName}.`;
      }
      if (confirmedCount > 1) {
        const countWord = formatSessionCountWordPt(confirmedCount, true);
        return `Reativei o som das ${countWord} sessões do ${appName}.`;
      }
      return `Reativei o som do ${appName}.`;
    }

    case 'APPLIED_PARTIAL': {
      const sharedIgnored =
        result.diagnostics?.ignoredSharedCrossProcessSessionCount ?? 0;
      const unconfirmedCount = Math.max(
        1,
        result.failedSessionCount + sharedIgnored
      );
      const totalCount = Math.max(
        confirmedCount + unconfirmedCount,
        result.matchedSessionCount + sharedIgnored
      );

      if (result.action === 'set_volume') {
        if (confirmedCount === 1 && totalCount === 2) {
          return `Consegui ajustar uma das duas sessões do ${appName} para ${confirmedVolumePercent}%, mas a outra não pôde ser alterada.`;
        }
        const confWord = formatSessionCountWordPt(confirmedCount, true);
        const totWord = formatSessionCountWordPt(totalCount, true);
        const failClause =
          unconfirmedCount === 1
            ? 'uma não pôde ser alterada'
            : `${formatSessionCountWordPt(unconfirmedCount, true)} não puderam ser alteradas`;
        return `Consegui ajustar ${confWord} das ${totWord} sessões do ${appName} para ${confirmedVolumePercent}%, mas ${failClause}.`;
      }

      const actionVerb =
        result.requestedMuted === false ? 'reativar o som de' : 'silenciar';
      if (confirmedCount === 1 && totalCount === 2) {
        return `Consegui ${actionVerb} uma das duas sessões do ${appName}, mas a outra não pôde ser alterada.`;
      }
      const confWord = formatSessionCountWordPt(confirmedCount, true);
      const totWord = formatSessionCountWordPt(totalCount, true);
      const failClause =
        unconfirmedCount === 1
          ? 'uma não pôde ser alterada'
          : `${formatSessionCountWordPt(unconfirmedCount, true)} não puderam ser alteradas`;
      return `Consegui ${actionVerb} ${confWord} das ${totWord} sessões do ${appName}, mas ${failClause}.`;
    }

    case 'APP_NOT_RUNNING':
      return `O ${appName} não está em execução neste momento.`;

    case 'NO_AUDIO_SESSION':
      return `O ${appName} está aberto, mas não tem sessões de áudio para controlar neste momento.`;

    case 'SHARED_SESSION_NOT_CONTROLLABLE':
      return `Não alterei o áudio do ${appName} porque a sessão é partilhada entre vários processos e não pode ser controlada individualmente com segurança.`;

    case 'PID_IDENTITY_MISMATCH':
      return 'Por segurança, cancelei a operação porque a identidade do processo mudou.';

    case 'PROCESS_TERMINATED_DURING_OPERATION':
      return `Não foi possível concluir o ajuste porque o ${appName} encerrou durante a operação.`;

    case 'CONTROL_VERIFICATION_FAILED':
      return `Tentei ajustar o áudio do ${appName}, mas o Windows não confirmou a alteração.`;

    case 'TARGET_NOT_AUTHORIZED':
      return 'Não tenho autorização para controlar individualmente o áudio dessa aplicação. Posso controlar Spotify, Discord, Edge, Chrome, Firefox, Brave, Opera, VLC e OBS.';

    case 'INVALID_VOLUME_LEVEL':
      return 'Indique uma percentagem de volume válida, num número inteiro entre 0% e 100%.';

    case 'PLATFORM_NOT_SUPPORTED':
      return `O controlo individual de áudio do ${appName} requer o Windows 11.`;

    case 'CONTROL_WRITE_FAILED':
    case 'EXECUTION_ERROR': {
      const sysCheckFailures =
        result.diagnostics?.ignoredSystemSessionCheckFailureCount ?? 0;
      if (
        result.errorCode === 'SYSTEM_SESSION_CLASSIFICATION_FAILED' ||
        sysCheckFailures > 0
      ) {
        return `Por segurança, não foi possível identificar a sessão de áudio do ${appName} com fiabilidade, pelo que nenhuma alteração foi aplicada.`;
      }
      return `Não foi possível alterar o áudio do ${appName} neste momento.`;
    }
  }
}


