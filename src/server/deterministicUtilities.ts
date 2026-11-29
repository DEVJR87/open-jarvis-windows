// ============================================================================
// V6-B3 / FASE 1 — UTILITÁRIOS DETERMINÍSTICOS (HORAS, CALENDÁRIO E MATEMÁTICA)
// Extraído de server.ts com preservação integral de lógica, regexes e tipos.
// Zero dependências de server.ts, zero estado global, zero efeitos secundários.
// ============================================================================

export function formatHumanPortugueseTimeServer(date = new Date()): string {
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

export interface SystemCalendarDateInfoPt {
  weekday: string;
  dayOfMonth: string;
  monthName: string;
  year: string;
  fullDatePt: string;
  timeZone: string;
  timeZoneShort: string;
}

export function getSystemCalendarDateInfoPt(
  date = new Date()
): SystemCalendarDateInfoPt {
  const resolvedTz =
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
  const weekday = new Intl.DateTimeFormat('pt-PT', {
    weekday: 'long',
  })
    .format(date)
    .toLowerCase();
  const dayOfMonth = String(date.getDate());
  const monthName = new Intl.DateTimeFormat('pt-PT', {
    month: 'long',
  })
    .format(date)
    .toLowerCase();
  const year = String(date.getFullYear());

  let timeZoneShort = resolvedTz;
  try {
    const tzPart = new Intl.DateTimeFormat('pt-PT', {
      timeZoneName: 'short',
    })
      .formatToParts(date)
      .find((p) => p.type === 'timeZoneName')?.value;
    if (tzPart) {
      timeZoneShort = tzPart;
    }
  } catch {
    // fallback seguro para o identificador IANA do fuso horário
  }

  const fullDatePt = `${weekday}, dia ${dayOfMonth} de ${monthName} de ${year}`;
  return {
    weekday,
    dayOfMonth,
    monthName,
    year,
    fullDatePt,
    timeZone: resolvedTz,
    timeZoneShort,
  };
}

export function matchCurrentCalendarDateQuery(
  rawCleanedCommand: string,
  date = new Date()
): string | null {
  if (!rawCleanedCommand || typeof rawCleanedCommand !== 'string') {
    return null;
  }

  const trimmed = rawCleanedCommand
    .trim()
    .replace(
      /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(
      /^(?:por\s+favor\s*[,.\s!:-]*|chefe\s*[,.\s!:-]*)+/i,
      ''
    )
    .replace(
      /(?:\s*[,.\s!:-]*(?:por\s+favor|chefe|agora))+[?.!\s]*$/i,
      ''
    )
    .replace(/[?.!\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!trimmed) {
    return null;
  }

  // Bloqueio explícito contra perguntas históricas, eventos, desporto, lançamentos ou datas relativas a terceiros
  if (
    /\b(foi|era|ser[aá]|foram|nasceu|morreu|come[cç]ou|terminou|acabou|aconteceu|lan[cç]amento|corrida|gp|gran\s+prix|jogo|partida|natal|ano\s+novo|p[aá]scoa|feriado|anivers[aá]rio|evento|reuni[aã]o|prova|exame|revolu[cç][aã]o|guerra|descobrimento|independ[eê]ncia|faltam|falta|daqui\s+a|ontem|amanh[aã])\b/i.test(
      trimmed
    )
  ) {
    return null;
  }

  const strippedVerb = trimmed
    .replace(
      /^(?:(?:podes|pode)\s+(?:dizer(?:-me)?|me\s+dizer|informar(?:-me)?)\s+|diz(?:-me)?\s+|me\s+diz\s+|diga(?:-me)?\s+|me\s+diga\s+|sabes(?:\s+dizer(?:-me)?)?\s+|informa(?:-me)?\s+)/i,
      ''
    )
    .trim();

  const hadExplicitTellPrefix = strippedVerb.length < trimmed.length;
  const info = getSystemCalendarDateInfoPt(date);

  // 1. Ano atual ("Em que ano estamos?", "Qual é o ano atual?", "Que ano é hoje?")
  if (
    /^(?:em\s+que\s+ano\s+(?:estamos|n[oó]s\s+estamos|[eé]\s+hoje)|qual\s+(?:[eé]\s+)?o\s+ano\s+(?:atual|de\s+hoje)|que\s+ano\s+[eé]\s+(?:este|hoje))$/i.test(
      strippedVerb
    )
  ) {
    return `Estamos em ${info.year}, chefe.`;
  }

  // 2. Mês atual ("Em que mês estamos?", "Qual é o mês atual?", "Que mês é hoje?")
  if (
    /^(?:em\s+que\s+m[eê]s\s+(?:estamos|n[oó]s\s+estamos|[eé]\s+hoje)|qual\s+(?:[eé]\s+)?o\s+m[eê]s\s+(?:atual|de\s+hoje)|que\s+m[eê]s\s+[eé]\s+(?:este|hoje))$/i.test(
      strippedVerb
    )
  ) {
    return `Estamos em ${info.monthName}, chefe.`;
  }

  // 3. Dia de hoje / Data atual / Dia da semana ("Que dia é hoje?", "Qual é a data atual?", "Hoje é que dia?", "Diz-me a data de hoje")
  if (
    /^(?:que\s+dia\s+(?:da\s+semana\s+|do\s+m[eê]s\s+)?[eé]\s+hoje|qual\s+(?:[eé]\s+)?o\s+dia\s+(?:da\s+semana\s+|do\s+m[eê]s\s+)?(?:de\s+hoje|atual)|qual\s+(?:[eé]\s+)?a\s+data\s+(?:de\s+hoje|atual|certa)|que\s+data\s+[eé]\s+hoje|hoje\s+[eé]\s+que\s+dia(?:\s+da\s+semana|\s+do\s+m[eê]s)?|em\s+que\s+dia\s+(?:da\s+semana\s+|do\s+m[eê]s\s+)?estamos(?:\s+hoje)?|que\s+dia\s+da\s+semana\s+[eé](?:\s+hoje)?)$/i.test(
      strippedVerb
    ) ||
    (hadExplicitTellPrefix &&
      /^(?:a\s+data(?:\s+de\s+hoje|\s+atual)?|o\s+dia\s+de\s+hoje)$/i.test(
        strippedVerb
      ))
  ) {
    return `Chefe, hoje é ${info.fullDatePt}.`;
  }

  return null;
}

export type SafeArithmeticEvalOutcome =
  | { ok: true; value: number; formattedPt: string }
  | {
      ok: false;
      reason:
        | 'EMPTY_OR_TOO_LONG'
        | 'INVALID_TOKEN'
        | 'TOO_MANY_TOKENS'
        | 'PAREN_DEPTH_OR_MISMATCH'
        | 'MALFORMED_EXPRESSION'
        | 'DIVISION_BY_ZERO'
        | 'NON_FINITE_OR_OVERFLOW';
    };

export type MathToken =
  | { type: 'num'; value: number }
  | { type: 'op'; op: '+' | '-' | '*' | '/' | 'u-' }
  | { type: 'lparen' }
  | { type: 'rparen' };

export function formatPortugueseMathResult(value: number): string {
  if (Math.abs(value) < 1e-12) return '0';
  const roundedInt = Math.round(value);
  if (Math.abs(value - roundedInt) < 1e-9) {
    return String(roundedInt);
  }
  const fixed = Number(value.toFixed(8));
  return String(fixed).replace('.', ',');
}

export function evaluateSafeArithmeticExpression(
  rawExpression: string
): SafeArithmeticEvalOutcome {
  if (!rawExpression || typeof rawExpression !== 'string') {
    return { ok: false, reason: 'EMPTY_OR_TOO_LONG' };
  }
  const expr = rawExpression.trim();
  if (!expr || expr.length > 100) {
    return { ok: false, reason: 'EMPTY_OR_TOO_LONG' };
  }

  // Normaliza operadores em português europeu para símbolos com espaços delimitadores,
  // exigindo fronteiras claras para nunca converter palavras arbitrárias em operadores
  const normalizedOps = expr
    .replace(/\b(?:multiplicado\s+por|a\s+multiplicar\s+por|vezes)\b/gi, ' * ')
    .replace(/\b(?:dividido\s+por|a\s+dividir\s+por|dividir\s+por)\b/gi, ' / ')
    .replace(/\b(?:somado\s+com|somado\s+a|mais)\b/gi, ' + ')
    .replace(/\b(?:subtra[ií]do\s+por|menos)\b/gi, ' - ')
    .replace(/(?:(?<=\d|\)|\s)[x×](?=\s|\(|\d|-))/gi, ' * ')
    .replace(/[÷:]/g, ' / ')
    .replace(/−/g, '-');

  const rawTokens: MathToken[] = [];
  let cursor = 0;
  const len = normalizedOps.length;

  while (cursor < len) {
    const ch = normalizedOps[cursor];
    if (/\s/.test(ch)) {
      cursor++;
      continue;
    }

    if (ch === '(') {
      rawTokens.push({ type: 'lparen' });
      cursor++;
      continue;
    }

    if (ch === ')') {
      rawTokens.push({ type: 'rparen' });
      cursor++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      rawTokens.push({ type: 'op', op: ch });
      cursor++;
      continue;
    }

    // Número inteiro ou decimal (com vírgula ou ponto; rejeita múltiplos separadores no mesmo número como 1.2.3)
    const rest = normalizedOps.slice(cursor);
    const numMatch = rest.match(/^\d+(?:[.,]\d+)?(?![.,]\d|[A-Za-zÀ-ÿ_])/);
    if (numMatch) {
      const rawNumStr = numMatch[0].replace(',', '.');
      const parsed = Number(rawNumStr);
      if (!Number.isFinite(parsed)) {
        return { ok: false, reason: 'INVALID_TOKEN' };
      }
      rawTokens.push({ type: 'num', value: parsed });
      cursor += numMatch[0].length;
      continue;
    }

    return { ok: false, reason: 'INVALID_TOKEN' };
  }

  if (rawTokens.length < 3 || rawTokens.length > 32) {
    return {
      ok: false,
      reason: rawTokens.length > 32 ? 'TOO_MANY_TOKENS' : 'MALFORMED_EXPRESSION',
    };
  }

  // Converte '-' unário para 'u-' e valida adjacência estrita de tokens e profundidade de parênteses
  const tokens: MathToken[] = [];
  let parenDepth = 0;
  let maxParenDepth = 0;
  let binaryOpCount = 0;
  let numberCount = 0;

  for (let i = 0; i < rawTokens.length; i++) {
    const curr = rawTokens[i];
    const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;

    if (curr.type === 'lparen') {
      if (prev && (prev.type === 'num' || prev.type === 'rparen')) {
        return { ok: false, reason: 'MALFORMED_EXPRESSION' };
      }
      parenDepth++;
      if (parenDepth > maxParenDepth) maxParenDepth = parenDepth;
      if (maxParenDepth > 6) {
        return { ok: false, reason: 'PAREN_DEPTH_OR_MISMATCH' };
      }
      tokens.push(curr);
      continue;
    }

    if (curr.type === 'rparen') {
      if (
        !prev ||
        prev.type === 'lparen' ||
        prev.type === 'op'
      ) {
        return { ok: false, reason: 'MALFORMED_EXPRESSION' };
      }
      parenDepth--;
      if (parenDepth < 0) {
        return { ok: false, reason: 'PAREN_DEPTH_OR_MISMATCH' };
      }
      tokens.push(curr);
      continue;
    }

    if (curr.type === 'num') {
      if (prev && (prev.type === 'num' || prev.type === 'rparen')) {
        return { ok: false, reason: 'MALFORMED_EXPRESSION' };
      }
      numberCount++;
      tokens.push(curr);
      continue;
    }

    if (curr.type === 'op') {
      const isUnaryPosition =
        !prev || prev.type === 'lparen' || prev.type === 'op';
      if (isUnaryPosition) {
        if (curr.op === '-') {
          // Evita encadeamento excessivo de menos unário (ex: --5)
          if (prev && prev.type === 'op' && prev.op === 'u-') {
            return { ok: false, reason: 'MALFORMED_EXPRESSION' };
          }
          tokens.push({ type: 'op', op: 'u-' });
          continue;
        }
        return { ok: false, reason: 'MALFORMED_EXPRESSION' };
      }
      binaryOpCount++;
      tokens.push(curr);
    }
  }

  if (parenDepth !== 0) {
    return { ok: false, reason: 'PAREN_DEPTH_OR_MISMATCH' };
  }

  const lastTok = tokens[tokens.length - 1];
  if (
    !lastTok ||
    lastTok.type === 'op' ||
    lastTok.type === 'lparen' ||
    binaryOpCount < 1 ||
    numberCount < 2
  ) {
    return { ok: false, reason: 'MALFORMED_EXPRESSION' };
  }

  // Shunting-Yard estrito para RPN (Reverse Polish Notation)
  const precedence: Record<'+' | '-' | '*' | '/' | 'u-', number> = {
    '+': 1,
    '-': 1,
    '*': 2,
    '/': 2,
    'u-': 3,
  };
  const rightAssociative = new Set(['u-']);

  const outputQueue: MathToken[] = [];
  const opStack: Array<{ type: 'op'; op: '+' | '-' | '*' | '/' | 'u-' } | { type: 'lparen' }> = [];

  for (const tok of tokens) {
    if (tok.type === 'num') {
      outputQueue.push(tok);
    } else if (tok.type === 'op') {
      while (opStack.length > 0) {
        const top = opStack[opStack.length - 1];
        if (top.type !== 'op') break;
        const pTop = precedence[top.op];
        const pCurr = precedence[tok.op];
        if (
          pTop > pCurr ||
          (pTop === pCurr && !rightAssociative.has(tok.op))
        ) {
          outputQueue.push(opStack.pop() as MathToken);
        } else {
          break;
        }
      }
      opStack.push(tok);
    } else if (tok.type === 'lparen') {
      opStack.push(tok);
    } else if (tok.type === 'rparen') {
      let foundLeft = false;
      while (opStack.length > 0) {
        const top = opStack.pop()!;
        if (top.type === 'lparen') {
          foundLeft = true;
          break;
        }
        outputQueue.push(top);
      }
      if (!foundLeft) {
        return { ok: false, reason: 'PAREN_DEPTH_OR_MISMATCH' };
      }
    }
  }

  while (opStack.length > 0) {
    const top = opStack.pop()!;
    if (top.type === 'lparen') {
      return { ok: false, reason: 'PAREN_DEPTH_OR_MISMATCH' };
    }
    outputQueue.push(top);
  }

  // Avaliação da pilha RPN
  const evalStack: number[] = [];
  for (const tok of outputQueue) {
    if (tok.type === 'num') {
      evalStack.push(tok.value);
    } else if (tok.type === 'op') {
      if (tok.op === 'u-') {
        if (evalStack.length < 1) {
          return { ok: false, reason: 'MALFORMED_EXPRESSION' };
        }
        const a = evalStack.pop()!;
        evalStack.push(-a);
      } else {
        if (evalStack.length < 2) {
          return { ok: false, reason: 'MALFORMED_EXPRESSION' };
        }
        const b = evalStack.pop()!;
        const a = evalStack.pop()!;
        let r = 0;
        if (tok.op === '+') r = a + b;
        else if (tok.op === '-') r = a - b;
        else if (tok.op === '*') r = a * b;
        else if (tok.op === '/') {
          if (Math.abs(b) < 1e-15) {
            return { ok: false, reason: 'DIVISION_BY_ZERO' };
          }
          r = a / b;
        }
        if (!Number.isFinite(r) || Math.abs(r) > 1e15) {
          return { ok: false, reason: 'NON_FINITE_OR_OVERFLOW' };
        }
        evalStack.push(r);
      }
    }
  }

  if (evalStack.length !== 1) {
    return { ok: false, reason: 'MALFORMED_EXPRESSION' };
  }

  const finalVal = evalStack[0];
  if (!Number.isFinite(finalVal) || Math.abs(finalVal) > 1e15) {
    return { ok: false, reason: 'NON_FINITE_OR_OVERFLOW' };
  }

  return {
    ok: true,
    value: finalVal,
    formattedPt: formatPortugueseMathResult(finalVal),
  };
}

export function matchDeterministicMathQuery(
  rawCleanedCommand: string
): string | null {
  if (!rawCleanedCommand || typeof rawCleanedCommand !== 'string') {
    return null;
  }

  const trimmed = rawCleanedCommand
    .trim()
    .replace(
      /^(?:(?:ei|oi|ol[aá]|fala|ok|ouve|escuta|bom\s+dia|boa\s+tarde|boa\s+noite)\s*[,.\s!:-]*)*(?:jarvis|jarves|jarviz|jarvas|javes|javis|jarvi|djarvis|charvis|iarvis|gervis|jarbas|garvis|travis|charles|chaves)\b[,.\s!:-]*/i,
      ''
    )
    .replace(/^(?:por\s+favor\s*[,.\s!:-]*|chefe\s*[,.\s!:-]*)+/i, '')
    .replace(/(?:\s*[,.\s!:-]*(?:por\s+favor|chefe|agora))+[?.!\s]*$/i, '')
    .replace(/[?.!\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!trimmed || trimmed.length > 160) {
    return null;
  }

  // Bloqueio estrito contra comandos operacionais, painéis, apps, jogos, timers, volume, preços, desporto ou datas
  if (
    /\b(painel|hologr[aá]fic[oa]|projet[ae]r?|proje[cç][aã]o|mostr[ae]r?|exib[ei]r?|calculadora|calc|abrir|abre|abra|iniciar|inicia|fechar|fecha|feche|encerrar|encerra|jogar|joga|lembra|lembrar|lembre|avisa|avisar|avise|alarme|despertador|timer|temporizador|cron[oô]metro|daqui\s+a|minuto|minutos|segundo|segundos|hora|horas|dia|dias|semana|semanas|m[eê]s|meses|ano|anos|hoje|ontem|amanh[aã]|data|volume|som|[aá]udio|mudo|ficheiro|arquivo|pasta|diret[oó]rio|documento|nota|roteiro|c[oó]digo|script|traduz|pesquisa|youtube|v[ií]deo|m[uú]sica|tela|ecr[aã]|monitor|custa|custam|pre[cç]o|valor|euro|euros|d[oó]lar|d[oó]lares|real|reais|resultado\s+d[eo]\s+(?:jogo|benfica|porto|sporting|braga|f1|corrida)|jogo|partida|golo|golos|gol|gols|benfica|porto|sporting|braga|f1|formula|gta|cs2|cyberpunk|windows|pc|computador)\b/i.test(
      trimmed
    )
  ) {
    return null;
  }

  const mathPrefixMatch = trimmed.match(
    /^(?:(?:podes|pode)\s+(?:calcular|fazer\s+a\s+conta(?:\s+de)?)\s+|(?:diz(?:-me)?|me\s+diz|diga(?:-me)?)\s+quanto\s+(?:[eé]|d[aá]|fica|s[aã]o)\s+|quanto\s+(?:[eé]\s+que\s+(?:[eé]|d[aá]|fica)|[eé]|d[aá]|fica|s[aã]o|vale)\s+|qual\s+(?:[eé]\s+)?o\s+resultado\s+de\s+|calcula(?:\s+quanto\s+(?:[eé]|d[aá]))?\s+|calcule(?:\s+quanto\s+(?:[eé]|d[aá]))?\s+|faz\s+a\s+conta(?:\s+de)?\s+|fa[cç]a\s+a\s+conta(?:\s+de)?\s+|resolve(?:\s+a\s+conta)?\s+)(.+)$/i
  );

  const isPureExpression = /^[\d(\s+-][\d\s.,+\-*/()x×÷:]*$/i.test(trimmed);

  if (!mathPrefixMatch && !isPureExpression) {
    return null;
  }

  const rawExpr = (mathPrefixMatch ? mathPrefixMatch[1] : trimmed)
    .trim()
    .replace(/[?.!\s]+$/g, '')
    .trim();

  if (!rawExpr) {
    return null;
  }

  const outcome = evaluateSafeArithmeticExpression(rawExpr);
  if (!outcome.ok) {
    if (outcome.reason === 'DIVISION_BY_ZERO') {
      return 'Chefe, não é possível dividir por zero.';
    }
    return null;
  }

  const verbo =
    Math.abs(outcome.value) >= 2 || outcome.value === 0 ? 'são' : 'é';
  return `Chefe, ${rawExpr} ${verbo} ${outcome.formattedPt}.`;
}
