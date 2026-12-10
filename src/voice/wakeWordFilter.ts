import { EvolutionaryMemoryItem } from '../types/jarvisPtBr';

// ============================================================================
// COFRE DO FILTRO "JARVIS", PROCESSADOR FONÉTICO (PT-PT / PT-BR) E ANTI-ECO
// Módulo 100% puro e isolado de re-renders da interface.
// Otimizado para sotaque de Portugal (PT-PT: /ʒaɾ.viʃ/ -> "Jarvis", "Chaves", "Jardins", "Já vês", "Já viste", "Já vi", "Já fiz")
// e blindado contra ruído contínuo de TV / ambiente ao redor.
// ============================================================================

// Pronúncias diretas e variações fonéticas PT-PT / PT-BR inequívocas (podem aparecer em qualquer ponto do áudio, mesmo com TV de fundo)
export const DIRECT_JARVIS_SOURCE =
  'jarvis|jarves|jarviz|jarvas|jarvies|jargas|jargues|javes|javis|jarvi|javi|djarvis|charvis|iarvis|yarvis|gervis|jervis|jarbas|garvis|darvis|harvis|arvis|travis|charles|chaves|jardins|jardim';

export const DIRECT_JARVIS_REGEX = new RegExp(
  `\\b(${DIRECT_JARVIS_SOURCE})\\b`,
  'i'
);

// Homófonos verbais do sotaque PT-PT quando o motor Web Speech transcreve "Jarvis" como duas palavras
export const PT_HOMOPHONE_PHRASE_ASCII =
  'ja\\s+lhe\\s+disse|ja\\s+lhe|ja\\s+viste|ja\\s+vens|ja\\s+vais|ja\\s+vi|ja\\s+ves|ja\\s+diz|ja\\s+fez|ja\\s+fiz';

export const PT_HOMOPHONE_ORIGINAL_SOURCE =
  'j[aá]\\s+lhe\\s+disse|j[aá]\\s+lhe|j[aá]\\s+viste|j[aá]\\s+vens|j[aá]\\s+vais|j[aá]\\s+vi|j[aá]\\s+v[eê]s|j[aá]\\s+diz|j[aá]\\s+fez|j[aá]\\s+fiz';

// Verbos e palavras iniciais típicas de um comando real ao J.A.R.V.I.S. em PT-PT / PT-BR
// (Permite reconhecer "Já vi, que horas são" ou "Já vês abre o YouTube" mesmo se a TV estiver a falar antes,
// sem disparar falso positivo quando a TV diz "eu já vi que ela estava lá"!)
const COMMAND_STARTER_AFTER_HOMOPHONE_ASCII =
  'que\\s+horas|qual\\s+e\\s+a\\s+hora|diz(?:\\s+me)?\\s+as\\s+horas|abre|abrir|abra|fecha|fechar|feche|encerra|encerrar|sai\\s+do|sai\\s+da|inicia|iniciar|executa|executar|joga|jogar|roda|rodar|pesquisa|pesquisar|procura|procurar|busca|buscar|coloca|colocar|poe|por|mete|meter|toca|tocar|reproduz|reproduzir|aumenta|aumentar|sobe|subir|baixa|baixar|diminui|diminuir|silencia|silenciar|muta|mutar|tira\\s+o\\s+som|analisa|analisar|olha|olhar|ve\\s+a|ve\\s+o|descreve|mostra|mostrar|exibe|exibir|oculta|ocultar|esconde|esconder|limpa|limpar|cria|criar|agenda|agendar|marca|marcar|avisa|avisar|despertador|alarme|timer|temporizador|lembra|lembrar|memoriza|memorizar|guarda|guardar|anota|anotar|como\\s+estao|como\\s+esta|qual\\s+e|quais\\s+sao|quem\\s+e|onde\\s+fica|quando\\s+foi|porque|por\\s+que|da\\s+me|dame|diz\\s+me|explica|ajuda|relatorio|telemetria|pneus|combustivel|bateria|ers|posicao|clima|tempo|temperatura|noticias|piada|clipa|gravar|captura|minimiza|maximiza|suspende|desliga|reinicia|bloqueia';

export const LEADING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `^(?:(?:ei|oi|ola|o|fala|ok|ouve|escuta|bom\\s+dia|boa\\s+tarde|boa\\s+noite)\\s+)?(?:${PT_HOMOPHONE_PHRASE_ASCII})\\b`,
  'i'
);

export const TRAILING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `\\b(?:${PT_HOMOPHONE_PHRASE_ASCII})$`,
  'i'
);

export const MID_STREAM_HOMOPHONE_COMMAND_ASCII_REGEX = new RegExp(
  `(?:\\b(?:ei|oi|ola|o|fala|ok|ouve|escuta)\\s+(?:${PT_HOMOPHONE_PHRASE_ASCII})\\b|\\b(?:${PT_HOMOPHONE_PHRASE_ASCII})\\s+(?:por\\s+favor\\s+)?(?:${COMMAND_STARTER_AFTER_HOMOPHONE_ASCII})\\b)`,
  'i'
);

export const LEADING_WAKE_ORIGINAL_REGEX = new RegExp(
  `^(?:(?:ei|oi|ol[aá]|ó|o|fala|ok|ouve|escuta|bom\\s+dia|boa\\s+tarde|boa\\s+noite)\\s*[,\\.\\s!:-]*)*(?:${DIRECT_JARVIS_SOURCE}|${PT_HOMOPHONE_ORIGINAL_SOURCE})\\b[,\\.\\s!:-]*`,
  'i'
);

export const TRAILING_WAKE_ORIGINAL_REGEX = new RegExp(
  `[,\\.\\s!:-]*\\b(?:${DIRECT_JARVIS_SOURCE}|${PT_HOMOPHONE_ORIGINAL_SOURCE})[,\\.\\s!?:;-]*$`,
  'i'
);

function toAsciiNormalized(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasWakeWordPhonetic(text: string): boolean {
  const norm = toAsciiNormalized(text);
  if (!norm) return false;
  // 1. Pronúncias diretas de "Jarvis" (incluindo "Chaves", "Jardins", "Jarbas", "Javes" em PT-PT) em qualquer ponto do áudio
  if (DIRECT_JARVIS_REGEX.test(norm)) {
    return true;
  }
  // 2. Homófonos verbais do sotaque PT-PT ("já vi", "já vês", "já viste", "já fiz", "já lhe"):
  // Aceita no início da fala, no fim da fala, ou no meio do ruído da TV quando seguido de comando real!
  return (
    LEADING_HOMOPHONE_ASCII_REGEX.test(norm) ||
    TRAILING_HOMOPHONE_ASCII_REGEX.test(norm) ||
    MID_STREAM_HOMOPHONE_COMMAND_ASCII_REGEX.test(norm)
  );
}

/**
 * CORTE CIRÚRGICO ANTI-TV / ANTI-RUÍDO DE FUNDO:
 * Quando a TV está a falar ("Eu não me lembro da Maria nem do Churchill...") e o utilizador diz
 * "Jarvis, que horas são?", esta função corta e descarta 100% de tudo o que a TV disse ANTES da última wake word,
 * devolvendo apenas "Jarvis, que horas são?"!
 */
export function extractCommandFromLastWakeWord(rawText: string): string {
  const trimmed = String(rawText || '').trim();
  if (!trimmed || !hasWakeWordPhonetic(trimmed)) return trimmed;

  // 1. Procura a ÚLTIMA ocorrência de qualquer variante direta ("Jarvis", "Chaves", "Jardins", "Javes", etc.)
  const directGlobalRegex = new RegExp(
    `\\b(?:${DIRECT_JARVIS_SOURCE})\\b`,
    'gi'
  );
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = directGlobalRegex.exec(trimmed)) !== null) {
    lastMatch = m;
  }

  if (lastMatch && lastMatch.index !== undefined) {
    const afterWake = trimmed
      .slice(lastMatch.index + lastMatch[0].length)
      .replace(/^[,.\s!?:;-]+/, '')
      .trim();
    return afterWake ? `Jarvis, ${afterWake}` : 'Jarvis';
  }

  // 2. Procura homófonos verbais PT-PT ("Já vi", "Já vês", "Já viste", "Já fiz", "Já lhe")
  const homophoneGlobalRegex = new RegExp(
    `\\b(?:${PT_HOMOPHONE_ORIGINAL_SOURCE})\\b`,
    'gi'
  );
  let lastHomoMatch: RegExpExecArray | null = null;
  while ((m = homophoneGlobalRegex.exec(trimmed)) !== null) {
    lastHomoMatch = m;
  }

  if (lastHomoMatch && lastHomoMatch.index !== undefined) {
    const afterWake = trimmed
      .slice(lastHomoMatch.index + lastHomoMatch[0].length)
      .replace(/^[,.\s!?:;-]+/, '')
      .trim();
    return afterWake ? `Jarvis, ${afterWake}` : 'Jarvis';
  }

  return trimmed;
}

// Remove APENAS o prefixo/sufixo da wake word no texto original, PRESERVANDO 100% dos acentos (ã, õ, ç, é),
// maiúsculas e pontuações (como ':' em '17:30' e '.' em 'notas.txt')!
export function stripLeadingWakeWord(text: string): string {
  const slicedFromWake = hasWakeWordPhonetic(text)
    ? extractCommandFromLastWakeWord(text)
    : text.trim();
  return slicedFromWake
    .replace(LEADING_WAKE_ORIGINAL_REGEX, '')
    .replace(TRAILING_WAKE_ORIGINAL_REGEX, '')
    .trim();
}

export function normalizeWakeWordCommand(rawText: string): string {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';

  // Se contém wake word (direta ou homófono PT-PT), corta imediatamente qualquer conversa da TV que veio antes!
  if (hasWakeWordPhonetic(trimmed)) {
    return extractCommandFromLastWakeWord(trimmed);
  }

  return trimmed;
}

// Anti-Eco por Comparação de Texto: se nos primeiros 3,5 segundos após a fala do J.A.R.V.I.S.
// o microfone captar um texto idêntico ou que contenha >= 60% das palavras de lastSpoken, descarta na hora!
export function checkIsEchoFromJarvisSpeakers(
  candidateText: string,
  lastSpoken: string,
  isJarvisSpeaking: boolean,
  lastSpeechEndMs: number
): boolean {
  if (!lastSpoken) return false;
  const elapsedSinceSpeechEnd = Date.now() - lastSpeechEndMs;
  if (!isJarvisSpeaking && elapsedSinceSpeechEnd > 3500) {
    return false;
  }

  const normCandidate = toAsciiNormalized(candidateText);
  const normSpoken = toAsciiNormalized(lastSpoken);
  if (!normCandidate || !normSpoken) return false;

  if (normCandidate === normSpoken) {
    return true;
  }

  const spokenWords = normSpoken.split(' ').filter((w) => w.length >= 2);
  const candidateWords = normCandidate.split(' ').filter((w) => w.length >= 2);
  if (spokenWords.length === 0 || candidateWords.length === 0) return false;

  // Nunca descarta comandos curtos do utilizador (1 a 3 palavras como "jarvis", "sim", "agora", "abrir", "tela")
  // só porque essas palavras apareceram dentro de uma frase longa anterior do J.A.R.V.I.S.
  if (candidateWords.length >= 4 && normSpoken.includes(normCandidate)) {
    return true;
  }

  if (candidateWords.length < 3) {
    return false;
  }

  const spokenSet = new Set(spokenWords);
  const matchedInCandidate = candidateWords.filter((w) =>
    spokenSet.has(w)
  ).length;
  const overlapRatioCandidate = matchedInCandidate / candidateWords.length;
  const overlapRatioSpoken = matchedInCandidate / spokenWords.length;

  return (
    overlapRatioCandidate >= 0.65 ||
    (matchedInCandidate >= 3 && overlapRatioSpoken >= 0.6)
  );
}

// V6-B4 / Etapa 1.1 — Seleção da preferência de tratamento sem apagar o histórico.
// A lista recebida deve estar ordenada da mais recente para a mais antiga.
export function isUserTreatmentMemoryRule(rawRule: string): boolean {
  const normalized = String(rawRule || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return /\b(?:tratad[oa]|tratar|tratamento|chamad[oa]|chamar|chama-me|chame-me|meu nome|nome preferido|referir-se ao utilizador)\b/.test(normalized) &&
    /\b(?:utilizador|usuario|operador|me|mim|meu|chefe|junior|jorge|sempre)\b/.test(normalized);
}

export function getEffectiveUserTreatmentMemory(
  memories: Array<{ fatoOuRegra?: string }> | null | undefined
): { rule: string; preferredName: string } | null {
  for (const entry of memories || []) {
    const rule = String(entry?.fatoOuRegra || '').trim();
    if (!isUserTreatmentMemoryRule(rule)) continue;
    // Identifica apenas nomes afirmativos: «não por Jorge» nunca pode definir Jorge.
    const match = rule.match(
      /(?:quer\s+ser\s+tratad[oa]\s+(?:exclusivamente\s+|apenas\s+|s[oó]\s+)?por|tratar\s+(?:o\s+(?:utilizador|usu[aá]rio|operador)\s+)?(?:exclusivamente\s+|apenas\s+|s[oó]\s+)?(?:como|por)|(?:quer|prefere|aceita)\s+ser\s+chamad[oa]\s+(?:exclusivamente\s+|apenas\s+)?(?:de|por)|cham(?:a-me|e-me|ar-me|e|a)\s+(?:apenas\s+)?(?:de\s+|por\s+)?|meu\s+nome\s+[eé]\s+|nome\s+preferido\s+[eé]\s+)\s*['"“”]?([A-Za-zÀ-ÿ]{2,20})/i
    );
    const candidate = String(match?.[1] || '').trim();
    const normalizedCandidate = candidate.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const blocked = new Set(['chefe', 'jarvis', 'carlos', 'mim', 'assim', 'isso', 'mais', 'nunca', 'sempre', 'pelo', 'pela', 'meu', 'nome', 'utilizador', 'usuario', 'operador', 'nao', 'nem', 'apenas', 'so', 'exclusivamente']);
    return {
      rule,
      preferredName: candidate && !blocked.has(normalizedCandidate)
        ? candidate.charAt(0).toUpperCase() + candidate.slice(1)
        : '',
    };
  }
  return null;
}

export function sanitizeChefeTextWithMemories(
  rawText: string,
  list: EvolutionaryMemoryItem[]
): string {
  const rules = (list || [])
    .map((m) => String(m?.fatoOuRegra || ''))
    .filter(
      (r) => r && !r.toLowerCase().includes('tratando o operador como "chefe"')
    );
  if (rules.length === 0) return rawText;

  const effectiveTreatment = getEffectiveUserTreatmentMemory(rules.map((fatoOuRegra) => ({ fatoOuRegra })));
  const preferredName = effectiveTreatment?.preferredName || '';

  const combined = rules
    .join(' | ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const avoidChefe =
    Boolean(preferredName) ||
    /(?:nao|nunca|jamais|evit(?:e|ar|ando)|par(?:e|ar|ou)|deix(?:e|ar)\s+de|sem|proibid[oa])[^|.;]{0,45}\bchefe\b/.test(
      combined
    ) ||
    /\bchefe\b[^|.;]{0,35}(?:proibid[oa]|banid[oa]|nunca|nao\s+usar|evitar)/.test(
      combined
    );

  if (!avoidChefe) return rawText;

  if (preferredName) {
    return rawText
      .replace(/^chefe,\s*/i, `${preferredName}, `)
      .replace(/,\s*chefe([!?.])/gi, `, ${preferredName}$1`)
      .replace(/,\s*chefe,\s*/gi, `, ${preferredName}, `)
      .replace(/\s+chefe([!?.])/gi, ` ${preferredName}$1`)
      .trim();
  }
  return rawText
    .replace(/^chefe[,!\s]+/i, '')
    .replace(/,\s*chefe([!?.])/gi, '$1')
    .replace(/,\s*chefe,\s*/gi, ', ')
    .replace(/\s+chefe([!?.])/gi, '$1')
    .replace(/\bchefe,\s*/gi, '')
    .replace(/^([a-záéíóúâêôãõç])/, (c) => c.toUpperCase())
    .trim();
}
