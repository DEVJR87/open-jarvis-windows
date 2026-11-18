import { EvolutionaryMemoryItem } from '../types/jarvisPtBr';

// ============================================================================
// COFRE DO FILTRO "JARVIS", PROCESSADOR FONÉTICO (PT-PT / PT-BR) E ANTI-ECO
// Módulo 100% puro e isolado de re-renders da interface.
// ============================================================================
export const DIRECT_JARVIS_REGEX =
  /\b(jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles)\b/i;

export const PT_HOMOPHONE_PHRASE_ASCII =
  'ja\\s+lhe\\s+disse|ja\\s+lhe|ja\\s+vens|ja\\s+vais|ja\\s+vi|ja\\s+ves|ja\\s+diz|ja\\s+fez|ja\\s+fiz|chaves';

export const LEADING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `^(?:(?:ei|oi|ola|fala|ok|ouve|escuta|bom\\s+dia|boa\\s+tarde|boa\\s+noite)\\s+)?(?:${PT_HOMOPHONE_PHRASE_ASCII})\\b`,
  'i'
);

export const TRAILING_HOMOPHONE_ASCII_REGEX = new RegExp(
  `\\b(?:${PT_HOMOPHONE_PHRASE_ASCII})$`,
  'i'
);

export const LEADING_WAKE_ORIGINAL_REGEX =
  /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)\b[,.\s!:-]*/i;

export const TRAILING_WAKE_ORIGINAL_REGEX =
  /[,.\s!:-]*\b(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves|j[aá]\s+lhe\s+disse|j[aá]\s+lhe|j[aá]\s+vens|j[aá]\s+vais|j[aá]\s+vi|j[aá]\s+v[eê]s|j[aá]\s+diz|j[aá]\s+fez|j[aá]\s+fiz)[,.\s!?:;-]*$/i;

export function hasWakeWordPhonetic(text: string): boolean {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return false;
  // 1. Pronúncias diretas de "Jarvis" em qualquer ponto do comando
  if (DIRECT_JARVIS_REGEX.test(norm)) {
    return true;
  }
  // 2. Homófonos reais do sotaque PT-PT / PT-BR no início OU no fim da frase
  // (ex: "já lhe...", "já vi...", "já vês...", "chaves...")
  return (
    LEADING_HOMOPHONE_ASCII_REGEX.test(norm) ||
    TRAILING_HOMOPHONE_ASCII_REGEX.test(norm)
  );
}

// Remove APENAS o prefixo/sufixo da wake word no texto original, PRESERVANDO 100% dos acentos (ã, õ, ç, é),
// maiúsculas e pontuações (como ':' em '17:30' e '.' em 'notas.txt')!
export function stripLeadingWakeWord(text: string): string {
  return text
    .trim()
    .replace(LEADING_WAKE_ORIGINAL_REGEX, '')
    .replace(TRAILING_WAKE_ORIGINAL_REGEX, '')
    .trim();
}

export function normalizeWakeWordCommand(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  const ascii = trimmed
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Se a palavra "Jarvis" (ou variante direta) já está no texto, apenas padroniza o nome para "Jarvis"
  // preservando 100% dos acentos, maiúsculas e pontuações do resto da frase.
  if (DIRECT_JARVIS_REGEX.test(ascii)) {
    return trimmed.replace(
      /\b(jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles)\b/gi,
      'Jarvis'
    );
  }

  // Se o reconhecedor PT-PT trocou "Jarvis" no início/fim por "Já lhe", "Já vi", "Já vês", "Chaves", etc.,
  // substitui apenas o homófono por "Jarvis" mantendo o comando original intacto!
  if (
    LEADING_HOMOPHONE_ASCII_REGEX.test(ascii) ||
    TRAILING_HOMOPHONE_ASCII_REGEX.test(ascii)
  ) {
    const stripped = stripLeadingWakeWord(trimmed);
    if (!stripped) {
      return 'Jarvis';
    }
    if (LEADING_HOMOPHONE_ASCII_REGEX.test(ascii)) {
      return `Jarvis, ${stripped}`;
    }
    return `${stripped}, Jarvis`;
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
  const normalizeWords = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const normCandidate = normalizeWords(candidateText);
  const normSpoken = normalizeWords(lastSpoken);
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

  let preferredName = '';
  for (const r of rules) {
    const m = r.match(
      /(?:cham(?:a-me|e-me|ar-me|ar|e|a)\s+(?:apenas\s+)?(?:de\s+|por\s+)?|tratar\s+(?:o\s+(?:utilizador|usu[aá]rio|operador)\s+)?(?:apenas\s+)?(?:como|por)\s+|meu\s+nome\s+[eé]\s+|prefere\s+ser\s+chamado\s+de\s+)["']?([A-Za-zÀ-ÿ]{2,20})["']?/i
    );
    if (
      m?.[1] &&
      !/^(chefe|mim|assim|isso|mais|nunca|sempre|pelo|pela|meu|nome|utilizador|usuario|operador)$/i.test(
        m[1]
      )
    ) {
      preferredName = m[1].charAt(0).toUpperCase() + m[1].slice(1);
      break;
    }
  }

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
