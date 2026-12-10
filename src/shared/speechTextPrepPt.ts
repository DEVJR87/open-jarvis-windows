/**
 * F1.5-B (B-01 & B-04): Pipeline puro, determinístico e estritamente idempotente
 * de preparação de texto para síntese de voz (TTS) em Português de Portugal (PT-PT).
 *
 * - Zero dependências externas (utilizável no servidor Node e no cliente React).
 * - Separa o texto visual (mantido intacto no HUD/chat/painel/logs) do texto falado.
 * - Remove formatação Markdown (**negrito**, *itálico*, # cabeçalhos, listas, ---,
 *   tabelas |, citações >, links [texto](url), URLs crus, crases `, emojis decorativos),
 *   preservando números, sinais +/-, intervalos, multiplicações (2 * 3 -> 2 vezes 3),
 *   percentagens, moeda, valores de telemetria, negações e tokens técnicos essenciais.
 * - Normaliza leitura técnica PT-PT de corrida e telemetria (F1 25, P1..P22, segundos,
 *   sinais +/-, quilogramas, graus Celsius, por cento, monolugar -> carro,
 *   entrada/saída do pit lane -> entrada/saída das boxes).
 * - Estritamente idempotente:
 *   `prepareTextForSpeechPt(prepareTextForSpeechPt(text)) === prepareTextForSpeechPt(text)`
 */

const DECORATIVE_EMOJI_RE =
  /[\u{1F300}-\u{1F9FF}\u{1FA00}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE0F}\u{200D}]+/gu;

const RACING_POSITION_CONTEXT_RE =
  /\b(?:f[oó]rmula\s*1|f1(?![.,]\d)|corrida|volta[s]?|piloto[s]?|pista|grelha|qualifica[cç][aã]o|sprint|telemetria|carro[s]?|boxes|pit(?:\s*stop|\s*wall)?|gap|delta|drs|ers|pneu[s]?|combust[ií]vel|posi[cç][aã]o|largada|safety\s*car|bandeira|penaliza[cç][aã]o|penalidade|ultrapass\w*|stint|setor|sector|tr[aá]fego|verstappen|hamilton|leclerc|norris|sainz|alonso|russell|piastri|perez|gasly|ocon|tsunoda|stroll|albon|hulkenberg|bottas|zhou|magnussen|lawson|colapinto|bearman|antonelli|hadjar|bortoleto|doohan)\b/i;

const NON_RACING_P_PREFIX_RE =
  /\b(?:prioridade|porta|cabo|conector|pino|n[ií]vel|ticket|incidente|alerta|erro|bug|defeito|p[aá]gina|par[aá]grafo|fase|passo|bloco|plano|placa|modelo|ficha|jack|entrada|sa[ií]da|canal|regra|tarefa|item|sec[cç][aã]o|lote|grupo|perfil|est[aá]gio|classe|categoria|s[eé]rie)\s+$/i;

const RACING_STANDING_PREFIX_RE =
  /\b(?:estou|est[aá]s|est[aá]|ficaste|ficou|subiste|subiu|ca[ií]ste|caiu|terminaste|terminou|largas|larga|arrancas|arranca|mant[eé]ns|mant[eé]m|vais|vai|chegaste|chegou|passaste|passou)\s+(?:em|para|a|no|na)\s+$/i;

const VERSION_KEYWORD_PREFIX_RE =
  /\b(?:vers[aã]o|version|powershell|node(?:\.js)?|typescript|vite|react|release|build|hotfix|patch)\s+$/i;

const NON_TIME_S_PREFIX_RE =
  /\b(?:anos?|d[eé]cada\s+de|iphone|ipad|galaxy|pixel|windows|macbook|mac|xbox|playstation|ps|s[eé]rie|series|modelo|model|vers[aã]o|moto|xiaomi|redmi|huawei|honor|oneplus|realme|oppo|vivo|nokia|sony|lg|asus|dell|hp|lenovo|acer|audi|bmw|mercedes|porsche|ferrari|tesla|golf|polo|civic|corolla|ryzen|intel|core|rtx|gtx|rx|usb|pci|ddr|cat|iso|rfc|lote|bloco|grupo|turma|sala)\s+$/i;

const TIME_S_PREFIX_RE =
  /\b(?:em|de|por|h[aá]|com|a|faltam|falta|resta[m]?|dura[cç][aã]o|tempo|volta|ritmo|penaliza[cç][aã]o|penalidade|castigo|delta|gap|diferen[cç]a|atraso|vantagem|paragem|pit\s*stop|boxes|espera|pausa|atrasado|adiantado|mais|menos|cerca\s+de|aproximadamente|ap[oó]s|dentro\s+de|daqui\s+a|cada)\s+$/i;

const TIME_S_SUFFIX_RE =
  /^\s*(?:de\s+(?:penaliza\w*|atraso|vantagem|diferen\w*|pausa|espera|paragem|gap|delta)|para\s+o|atr[aá]s|[àa]\s+frente|por\s+volta|no\s+setor|no\s+sector)\b/i;

function normalizeMathMultiplications(input: string): string {
  let out = input;
  for (let pass = 0; pass < 6; pass++) {
    const prev = out;
    // Operando numérico ou parêntese fechado * número, parêntese aberto ou variável isolada
    out = out.replace(
      /(\b\d+(?:[.,]\d+)?|\))\s*\*\s*(\d+(?:[.,]\d+)?\b|\(|[a-zA-Z]\b)/g,
      '$1 vezes $2'
    );
    // Variável isolada * número ou parêntese aberto
    out = out.replace(
      /(\b[a-zA-Z])\s*\*\s*(\d+(?:[.,]\d+)?\b|\()/g,
      '$1 vezes $2'
    );
    // Variável isolada * variável isolada com espaços explícitos em torno de * (nunca colide com *itálico*)
    out = out.replace(
      /(\b[a-zA-Z])\s+\*\s+([a-zA-Z]\b)/g,
      '$1 vezes $2'
    );
    if (out === prev) break;
  }
  return out;
}

export function prepareTextForSpeechPt(rawText: string): string {
  if (typeof rawText !== 'string') return '';
  let text = rawText.trim();
  if (!text) return '';

  // 1. Blocos de código ```lang\n ... ``` ou ``` ... ```: remove cercas de crases e etiqueta de linguagem inicial (quando seguida de quebra de linha), preservando o conteúdo útil
  text = text.replace(/```(?:[a-zA-Z0-9_-]+[ \t]*\r?\n)?([\s\S]*?)```/g, (_m, inner: string) => {
    const cleanInner = String(inner || '').trim();
    return cleanInner ? ` ${cleanInner} ` : ' ';
  });

  // 2. Código inline `token`: remove apenas as crases preservando integralmente o token (`npm run dev`, `localhost:3000`)
  text = text.replace(/`+([^`]+)`+/g, '$1');
  text = text.replace(/`+/g, '');

  // 3. Links Markdown [texto](url) -> preserva apenas o texto visível
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|\/)[^)]+\)/gi, '$1');

  // 4. URLs crus (https://..., http://...) -> referência falada curta com domínio, sem soletrar barras nem apagar sentido
  text = text.replace(/\bhttps?:\/\/[^\s<>)"']+/gi, (rawUrl: string) => {
    const trimmedUrl = rawUrl.replace(/[.,;:!?]+$/, '');
    const trailingPunct = rawUrl.slice(trimmedUrl.length);
    let host = '';
    try {
      host = new URL(trimmedUrl).hostname.replace(/^www\./i, '');
    } catch {
      const m = trimmedUrl.match(/^https?:\/\/(?:www\.)?([^/?#:]+)/i);
      host = m ? m[1] : '';
    }
    const spokenRef = host ? `o link em ${host}` : 'o link indicado no texto';
    return `${spokenRef}${trailingPunct}`;
  });

  // 5. Negrito Markdown (**texto**, __texto__) ANTES da multiplicação para libertar operandos como "**2** * **3**"
  text = text.replace(/\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, '$1');
  text = text.replace(/__([^_\n]+)__/g, '$1');

  // 6. Multiplicação matemática explícita (números, parênteses, variáveis: "2 * 3", "2 * (3 + 4)", "a * b", "a * b + c * d") ANTES do itálico Markdown
  text = normalizeMathMultiplications(text);

  // 7. Itálico Markdown (*texto* sem espaços colados ao asterisco interior)
  text = text.replace(/\*([^\s*](?:[^*\n]*[^\s*])?)\*/g, '$1');

  // 8. Processamento linha a linha: cabeçalhos #, separadores ---, citações >, listas e tabelas |
  const lines = text.split(/\r?\n/);
  const processedLines: string[] = [];

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;

    // Linhas separadoras horizontais (---, ***, ___) ou separadores de tabela Markdown (|---|---|)
    if (/^(?:[-*_]{3,}|(?:\|\s*:?-{2,}:?\s*)+\|?)$/.test(line)) {
      continue;
    }

    // Cabeçalhos Markdown (# Título, ## Secção, ### Subsecção)
    line = line.replace(/^#{1,6}\s+/, '');

    // Citações Markdown (> texto)
    line = line.replace(/^(?:>\s*)+/, '');

    // Marcadores de lista no início da linha (- item, * item, + item, • item)
    // Cuidado: NÃO remover sinal negativo antes de dígito (ex.: "-1,2s")
    line = line.replace(/^(?:[*+•]|-(?!\d))\s+/, '');

    // Tabelas Markdown: converte células separadas por | em pausas naturais por vírgula
    if (line.includes('|')) {
      line = line
        .replace(/^\|+/, '')
        .replace(/\|+$/, '')
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(', ');
    }

    line = line.trim();
    if (!line) continue;
    processedLines.push(line);
  }

  text = processedLines
    .map((line, idx) => {
      if (idx === processedLines.length - 1) return line;
      return /[.!?:;,]$/.test(line) ? line : `${line}.`;
    })
    .join(' ');

  // 9. Remove asteriscos decorativos residuais e emojis decorativos
  text = text.replace(/\*/g, ' ');
  text = text.replace(DECORATIVE_EMOJI_RE, ' ');

  // 10. Substituições contextuais PT-PT de corrida (B-04)
  text = text
    .replace(/\bmonolugares\b/gi, 'carros')
    .replace(/\bmonolugar\b/gi, 'carro')
    .replace(/\bentrada\s+d[oa]\s+pit\s*lane\b/gi, 'entrada das boxes')
    .replace(/\bsa[ií]da\s+d[oa]\s+pit\s*lane\b/gi, 'saída das boxes')
    .replace(/\bn[oa]\s+pit\s*lane\b/gi, 'nas boxes')
    .replace(/\bpit\s*lane\b/gi, 'boxes');

  // 11. Normalização de F1 25 / F1 2025 / F1 isolado e VSC
  // Preserva estritamente versões/releases técnicas como "F1.5", "F1.4-C2", "V6-B3" e hashtags "#F1"
  text = text
    .replace(/\bF1\s+(2025|25)\b/gi, 'Fórmula 1 $1')
    .replace(/(?<![#\w.-])F1(?![.,]\d|[-_][A-Za-z0-9])\b/g, 'Fórmula 1')
    .replace(/\bVSC\b/g, 'Virtual Safety Car');

  // 11B. F1.5 HOTFIX 02 (BUG-02): Normalização vocal estritamente contextual para revisões
  // e estados técnicos reais da overlay F1, preservando C#, F#, #FF0000, #include, #define,
  // hashtags (#F1, #F125), tickets (#1234), identificadores (#ERR_404) e explicações técnicas.
  text = text
    .replace(
      /\b(revis[aã]o(?:\s+(?:confirmada|aplicada|solicitada|pendente|atual))?)\s*#\s*(\d+)\b/gi,
      '$1 número $2'
    )
    .replace(/(,\s*confirmada)\s*#\s*(\d+)\b/gi, '$1 número $2');

  const hasNonOverlayTechExplanationContext =
    /\b(?:programa[cç][aã]o|c[oó]digo|javascript|typescript|python|java|c#|f#|rust|sql|http|tcp|udp|websocket|socket|promise|async|thread|transa[cç][aã]o|base\s+de\s+dados|api|protocolo|m[aá]quina\s+de\s+estados|compilador|debug|stack\s*trace|exce[cç][aã]o|classe|fun[cç][aã]o|vari[aá]vel|servidor\s+web|linux|kernel|docker|kubernetes|git)\b/i.test(
      text
    );
  const hasOverlayStateSpeechContext =
    /\b(?:overlay|f[oó]rmula\s*1|f1|worker|janela\s+nativa|revis[aã]o|pronta:\s*(?:sim|n[aã]o)|click[\s-]*through|modo\s+(?:compact[oa]|corrida|engenheiro)|pit\s*wall)\b/i.test(
      text
    );
  const isStandaloneOverlayStatePhrase =
    /^(?:estado\s+(?:READY|ACTIVE|STARTING|STOPPED|ERROR)|revis[aã]o\b[^.!?]*\bestado\s+(?:READY|ACTIVE|STARTING|STOPPED|ERROR))\s*[.!?]?$/i.test(
      text
    );
  const isStandaloneOverlayAckPhrase =
    /^(?:confirma[cç][aã]o\s+ACK|a\s+aguardar\s+(?:confirma[cç][aã]o\s+)?ACK)\s*[.!?]?$/i.test(
      text
    );

  if (
    !hasNonOverlayTechExplanationContext &&
    (hasOverlayStateSpeechContext || isStandaloneOverlayStatePhrase)
  ) {
    const overlayLifecycleMap: Record<string, string> = {
      READY: 'pronto',
      ACTIVE: 'ativo',
      STARTING: 'em arranque',
      STOPPED: 'parado',
      ERROR: 'de erro',
    };
    text = text.replace(
      /\b(estado)\s+(READY|ACTIVE|STARTING|STOPPED|ERROR)\b/gi,
      (match: string, stateWord: string, token: string) => {
        const mapped = overlayLifecycleMap[token];
        return mapped ? `${stateWord} ${mapped}` : match;
      }
    );
  }

  if (
    !hasNonOverlayTechExplanationContext &&
    (hasOverlayStateSpeechContext || isStandaloneOverlayAckPhrase)
  ) {
    text = text
      .replace(/\b(confirma[cç][aã]o)\s+ACK\b/gi, '$1 técnica')
      .replace(/\b(a\s+aguardar)\s+ACK\b/gi, '$1 confirmação');
  }

  // 12. Posições de corrida P1..P22 -> posição 1..posição 22 APENAS em contexto real de corrida/posição,
  // preservando P1/P2 em contexto técnico/negócio ("Prioridade P1", "porta P2", "cabo P2", "ticket P1")
  const hasRacingContext = RACING_POSITION_CONTEXT_RE.test(text);
  text = text.replace(
    /\bP([1-9]|1\d|2[0-2])\b/g,
    (match: string, posNum: string, offset: number, fullStr: string) => {
      const before = fullStr.slice(Math.max(0, offset - 40), offset);
      if (NON_RACING_P_PREFIX_RE.test(before)) {
        return match;
      }
      const after = fullStr.slice(offset + match.length, offset + match.length + 32);
      const hasLocalStandingSignal =
        RACING_STANDING_PREFIX_RE.test(before) ||
        /^\s*(?:a\s+[+-]?\d|com\s+[+-]?\d|\([+-]?\d|,\s*(?:volta|gap|pneu|drs))/i.test(after);
      if (hasRacingContext || hasLocalStandingSignal) {
        return `posição ${posNum}`;
      }
      return match;
    }
  );

  // 13. Normalização de decimais com ponto para vírgula apenas em valores numéricos reais
  // Preserva portas (:3000), IPs/semver (1.2.3), e versões técnicas (F1.5, F1.4-C2, v2.10, PowerShell 5.1, HTTP/1.1)
  text = text.replace(
    /(?<![a-zA-Z/_:.\d])(\d+)\.(\d+)(?![.\d]|-[A-Za-z0-9])/g,
    (match: string, intPart: string, fracPart: string, offset: number, fullStr: string) => {
      const before = fullStr.slice(Math.max(0, offset - 32), offset);
      if (VERSION_KEYWORD_PREFIX_RE.test(before)) {
        return match;
      }
      return `${intPart},${fracPart}`;
    }
  );

  // 14. Segundos e voltas com sinal explícito (+0,7s, -1,2s, +3,05 voltas, -0,4 voltas)
  // Cuidado para ser 100% idempotente e não duplicar "mais"/"menos" nem converter hífens no meio de palavras
  text = text.replace(
    /(?:^|(?<=[\s([:;]))\+(\d+(?:,\d+)?)\s*(?:s\b|segundos?\b)/gi,
    (_m, num: string) => {
      const unit = num === '1' ? 'segundo' : 'segundos';
      return `mais ${num} ${unit}`;
    }
  );
  text = text.replace(
    /(?:^|(?<=[\s([:;]))-(\d+(?:,\d+)?)\s*(?:s\b|segundos?\b)/gi,
    (_m, num: string) => {
      const unit = num === '1' ? 'segundo' : 'segundos';
      return `menos ${num} ${unit}`;
    }
  );
  text = text.replace(
    /(?:^|(?<=[\s([:;]))\+(\d+(?:,\d+)?)\s*(voltas?\b)/gi,
    (_m, num: string, unit: string) => `mais ${num} ${unit.toLowerCase()}`
  );
  text = text.replace(
    /(?:^|(?<=[\s([:;]))-(\d+(?:,\d+)?)\s*(voltas?\b)/gi,
    (_m, num: string, unit: string) => `menos ${num} ${unit.toLowerCase()}`
  );

  // 15. Segundos sem sinal (0,7s, 1,2 s, 5s em contexto temporal/corrida)
  // Preserva estritamente modelos e décadas ("iPhone 15s", "anos 90s", "Windows 11s", "modelo 12s")
  text = text.replace(
    /\b(\d+(?:,\d+)?)(\s*)s\b(?!\w)/gi,
    (match: string, num: string, spaceBetween: string, offset: number, fullStr: string) => {
      const before = fullStr.slice(Math.max(0, offset - 36), offset);
      if (NON_TIME_S_PREFIX_RE.test(before)) {
        return match;
      }
      const after = fullStr.slice(offset + match.length, offset + match.length + 36);
      const isDecimal = num.includes(',');
      const hasExplicitSpace = spaceBetween.length > 0;
      const hasTimeCue =
        TIME_S_PREFIX_RE.test(before) ||
        TIME_S_SUFFIX_RE.test(after) ||
        hasRacingContext;
      if (isDecimal || hasExplicitSpace || hasTimeCue) {
        const unit = num === '1' ? 'segundo' : 'segundos';
        return `${num} ${unit}`;
      }
      return match;
    }
  );

  // 16. Quilogramas (15,5 kg, 15,5kg -> 15,5 quilogramas)
  text = text.replace(
    /\b(\d+(?:,\d+)?)\s*kg\b/gi,
    (_m, num: string) => {
      const unit = num === '1' ? 'quilograma' : 'quilogramas';
      return `${num} ${unit}`;
    }
  );

  // 17. Temperatura em graus Celsius (106°C, 106 °C, 106ºC -> 106 graus Celsius)
  text = text.replace(
    /\b(\d+(?:,\d+)?)\s*[°º]\s*C\b/gi,
    (_m, num: string) => {
      const unit = num === '1' ? 'grau Celsius' : 'graus Celsius';
      return `${num} ${unit}`;
    }
  );

  // 18. Percentagens (125%, 75 % -> 125 por cento)
  text = text.replace(/(\b\d+(?:,\d+)?)\s*%/g, '$1 por cento');

  // 19. Sublinhados técnicos residuais entre palavras -> espaço,
  // preservando diretivas #define (ex.: "#define MAX_SIZE 100") e identificadores com # (ex.: "#ERR_404")
  text = text.replace(
    /(#define\s+[A-Za-z0-9_]+|#[A-Za-z0-9_]+)|_/g,
    (match: string, preservedToken?: string) => (preservedToken ? preservedToken : ' ')
  );

  // 20. Limpeza final de espaços e pontuação duplicada gerada por remoção de Markdown/emojis
  text = text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text;
}
