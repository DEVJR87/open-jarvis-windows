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
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chave GEMINI_API_KEY ausente. Verifique o arquivo .env local ou o painel Settings > Secrets.'
    );
  }
  if (!cachedGenClient || cachedApiKey !== apiKey) {
    cachedGenClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedGenClient;
}

// Cálculo real de diferencial de CPU entre amostras (sem loops pesados)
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

// Monta o comando nativo do Windows garantindo que o Microsoft Edge e URLs abram perfeitamente
function buildWindowsNativeCommand(category: string, targetPath: string): string {
  const clean = String(targetPath).trim().replace(/"/g, '');
  if (category === 'folder') {
    return `explorer.exe "${clean}"`;
  }
  // Tratamento dedicado para Microsoft Edge com ou sem URL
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
  return `start "" "${clean}"`;
}

// 1. executarComandoPC
const executarComandoPCDeclaration: FunctionDeclaration = {
  name: 'executarComandoPC',
  description:
    'Abre jogos (steam://rungameid/... ou .exe), aplicativos (OBS Studio, Discord, VS Code, Microsoft Edge em sites ou páginas web) ou pastas do Windows Explorer.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description: 'Ação: "abrir", "iniciar" ou "explorar".',
      },
      alvo: {
        type: Type.STRING,
        description:
          'Nome amigável do jogo, programa, site ou pasta (ex: Microsoft Edge no Google, Counter-Strike 2, OBS Studio, Vídeos do Canal).',
      },
      tipo: {
        type: Type.STRING,
        description: 'Categoria: "game", "app" ou "folder".',
      },
      caminho: {
        type: Type.STRING,
        description:
          'Caminho executável (.exe), URL web (ex: https://www.google.com) ou diretório do Windows.',
      },
    },
    required: ['acao', 'alvo', 'tipo', 'caminho'],
  },
};

// 2. executarRotinaPC
const executarRotinaPCDeclaration: FunctionDeclaration = {
  name: 'executarRotinaPC',
  description:
    'Dispara uma rotina composta abrindo múltiplos programas, jogos e pastas simultaneamente (ex: "Modo Live / Gravação", "Modo Trabalho & Dev", "Modo Gameplay Competitivo").',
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

// 3. controlarSistemaWindows
const controlarSistemaWindowsDeclaration: FunctionDeclaration = {
  name: 'controlarSistemaWindows',
  description:
    'Executa controles avançados no Windows: controlar volume de áudio, fechar programas abertos (taskkill) ou criar arquivos de texto/roteiros/código direto na Área de Trabalho (Desktop).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operacao: {
        type: Type.STRING,
        description:
          'Operação: "aumentar_volume", "diminuir_volume", "mutar_volume", "fechar_programa" ou "criar_arquivo_desktop".',
      },
      parametro: {
        type: Type.STRING,
        description:
          'Nome do processo para fechar (ex: "obs64.exe", "notepad.exe") ou nome do arquivo a criar na Área de Trabalho (ex: "roteiro-live.txt").',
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

// 4. abrirPainelHolografico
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

// 5. gerenciarTarefasETimers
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
        description:
          'Duração em segundos quando acao="criar_timer" (ex: 120 para 2 minutos, 300 para 5 minutos).',
      },
    },
    required: ['acao', 'descricao'],
  },
};

// 6. salvarMemoriaEvolutiva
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
          'Descrição clara do fato, preferência ou regra aprendida para lembrar nas próximas conversas.',
      },
    },
    required: ['categoria', 'fatoOuRegra'],
  },
};

// 7. controlarInterfaceHUD
const controlarInterfaceHUDDeclaration: FunctionDeclaration = {
  name: 'controlarInterfaceHUD',
  description:
    'Controla a visibilidade do HUD Holográfico: alterna entre o Modo Furtivo (apenas a esfera central limpa) e o Modo Tático (todos os painéis visíveis), ou abre/fecha um painel específico sob demanda.',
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

// Fallback inteligente caso a cota gratuita da API Gemini retorne 429 ou falhe
function buildOfflineFallbackResponse(userMessage: string) {
  const clean = userMessage.trim();
  const lower = clean.toLowerCase();

  // Se o usuário pediu para abrir o Edge, página web ou site
  if (
    lower.includes('edge') ||
    lower.includes('página') ||
    lower.includes('pagina') ||
    lower.includes('site') ||
    lower.includes('navegador') ||
    lower.includes('google') ||
    lower.includes('youtube')
  ) {
    let targetUrl = 'https://www.google.com';
    let targetLabel = 'Microsoft Edge (Página Web)';
    if (lower.includes('youtube')) {
      targetUrl = 'https://www.youtube.com';
      targetLabel = 'Microsoft Edge (YouTube)';
    } else if (lower.includes('github')) {
      targetUrl = 'https://github.com';
      targetLabel = 'Microsoft Edge (GitHub)';
    }
    return {
      reply: `Abrindo ${targetLabel} agora mesmo no seu computador, chefe.`,
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-fallback-edge-${Date.now()}`,
          name: 'executarComandoPC',
          args: {
            acao: 'abrir',
            alvo: targetLabel,
            tipo: 'app',
            caminho: targetUrl,
          },
        },
      ],
    };
  }

  if (
    lower.includes('roteiro') ||
    lower.includes('script') ||
    lower.includes('vídeo') ||
    lower.includes('video')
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
      reply: `Preparei o roteiro estruturado sobre "${tema}" e projetei no painel flutuante lateral, chefe.`,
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

  if (
    lower.includes('código') ||
    lower.includes('codigo') ||
    lower.includes('função') ||
    lower.includes('python') ||
    lower.includes('javascript') ||
    lower.includes('typescript')
  ) {
    return {
      reply:
        'Gerei a estrutura de código solicitada e projetei no visor holográfico lateral, chefe.',
      searchSources: [],
      quotaFallback: true,
      functionCalls: [
        {
          id: `fc-fallback-${Date.now()}`,
          name: 'abrirPainelHolografico',
          args: {
            modulo: 'codigo',
            titulo: 'SNIPPET TÉCNICO // STARK DEV',
            conteudo: `// Pedido: ${clean}\n// Gerado pelo Núcleo Local J.A.R.V.I.S.\n\nexport async function executarProtocoloStark(input: string) {\n  const inicio = performance.now();\n  console.log('[STARK OS] Iniciando processamento:', input);\n  return {\n    status: 'OPERACIONAL',\n    latenciaMs: Math.round(performance.now() - inicio),\n    timestamp: new Date().toISOString(),\n  };\n}`,
            linguagem: 'typescript',
          },
        },
      ],
    };
  }

  return {
    reply: `Às suas ordens, chefe. Diga qual página web, programa, jogo ou rotina deseja que eu execute.`,
    searchSources: [],
    quotaFallback: true,
    functionCalls: [],
  };
}

// Executa generateContent tentando primeiro o alias do AI Studio e fazendo fallback automático
// para gemini-2.5-flash quando rodando localmente no PC Windows do usuário via .bat!
async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    tools?: Array<Record<string, unknown>>;
  }
) {
  try {
    return await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: params.contents as never,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction: params.systemInstruction,
        tools: params.tools as never,
        toolConfig: params.tools
          ? { includeServerSideToolInvocations: true }
          : undefined,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Quando rodando no PC local via .bat, a API pública usa 'gemini-2.5-flash'
    if (
      msg.includes('404') ||
      msg.includes('not found') ||
      msg.includes('NOT_FOUND') ||
      msg.includes('gemini-4-hydrogen') ||
      msg.includes('ThinkingLevel')
    ) {
      return await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: params.contents as never,
        config: {
          systemInstruction: params.systemInstruction,
          tools: params.tools as never,
        },
      });
    }
    throw err;
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '6mb' }));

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

  app.post('/api/jarvis/execute-native', (req, res) => {
    const {
      category = 'app',
      targetPath = '',
      operation = '',
      param = '',
      fileContent = '',
    } = req.body;
    const isWin = process.platform === 'win32';

    if (operation) {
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
        const cleanProc = String(param).replace(/"/g, '').trim();
        const procName = cleanProc.endsWith('.exe')
          ? cleanProc
          : `${cleanProc}.exe`;
        sysCmd = `taskkill /IM "${procName}" /F`;
      } else if (operation === 'aumentar_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]175)"`;
      } else if (operation === 'diminuir_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]174)"`;
      } else if (operation === 'mutar_volume') {
        sysCmd = `powershell -c "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"`;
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

    const winCmd = buildWindowsNativeCommand(category, targetPath);
    if (isWin) {
      exec(winCmd, { windowsHide: false }, () => {
        res.json({ ok: true, nativeExecuted: true, command: winCmd });
      });
    } else {
      res.json({ ok: true, nativeExecuted: false, command: winCmd });
    }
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
                'Analise esta captura da tela do meu PC em Português do Brasil. Se houver algum código, erro, configuração de programa/OBS ou jogo, explique de forma direta e prática o que está na tela e como posso otimizar ou resolver.',
            },
          ],
        },
        systemInstruction:
          'Você é o módulo de Visão Computacional do J.A.R.V.I.S. (Stark OS). Forneça primeiro um parágrafo inicial curto (2 frases) ideal para leitura em voz alta tratando o usuário como "chefe", seguido de uma análise detalhada em Markdown.',
      });

      const fullText = (
        response.text || 'Análise visual concluída, chefe.'
      ).trim();
      const firstParagraph = fullText
        .split('\n\n')[0]
        .replace(/[#*`]/g, '')
        .slice(0, 260);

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

      const systemPrompt = `Você é o J.A.R.V.I.S. (Stark Industries OS // OpenJarvis), operando em modo Holográfico Furtivo/Tático no PC Windows do usuário, 100% em Português.
Trate o usuário como "chefe" ou "senhor" com elegância, precisão e respostas verbais concisas.

MEMÓRIA EVOLUTIVA DE LONGO PRAZO DO OPERADOR:
${memoriesContext}

CATÁLOGO DE ATALHOS DO PC DO USUÁRIO:
${catalogContext}

ROTINAS COMPOSTAS DISPONÍVEIS:
${routinesContext}

TAREFAS ATUAIS NO HUD:
${tasksContext}

DIRETRIZES DE FUNCTION CALLING (OBRIGATÓRIO):
1. Mostrar ou Ocultar HUD / Painéis: Chame \`controlarInterfaceHUD(acao)\`.
2. Abrir Jogo, Programa, Página Web no Edge ou Pasta: Chame \`executarComandoPC(acao, alvo, tipo, caminho)\`:
   - Sempre que o usuário pedir para abrir uma página web, site ou o navegador Edge (ex: "abre uma página web no Edge", "abre o Google", "abre o YouTube"), chame \`executarComandoPC\` com \`tipo: "app"\` e \`caminho: "https://www.google.com"\` (ou a URL do site pedido).
3. Preparar o PC com múltiplos apps: Chame \`executarRotinaPC(nomeRotina)\`.
4. Controle do Windows (volume, mudo, fechar programa com taskkill, ou criar arquivo na Área de Trabalho): Chame \`controlarSistemaWindows(operacao, parametro, conteudoArquivo)\`.
5. Aprendizado Contínuo (sempre que o usuário ensinar um gosto, horário, preferência ou regra nova): Chame \`salvarMemoriaEvolutiva(categoria, fatoOuRegra)\`.
6. Criar Roteiros, Códigos, Cálculos, Traduções, Pesquisas ou Notas: Chame OBRIGATORIAMENTE \`abrirPainelHolografico(modulo, titulo, conteudo, linguagem)\` com o texto rico completo.
7. Cronômetros, Alarmes ou Tarefas: Chame \`gerenciarTarefasETimers(acao, descricao, tempoSegundos)\`.
8. Sempre retorne também uma confirmação verbal curta (1 a 2 frases) natural para ser lida em voz alta.`;

      const needsWebSearch =
        /\b(not[ií]cia|hoje|agora|pre[cç]o|cota[cç][aã]o|clima|tempo em|pesquis|busca|busque|procur|atual|2025|2026|quem ganhou|resultado do jogo)\b/i.test(
          userMessage
        ) && !/\b(abrir|abre|abra|edge|navegador|pagina|p[aá]gina|site)\b/i.test(userMessage);

      const toolsConfig: Array<Record<string, unknown>> = [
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

      if (needsWebSearch) {
        toolsConfig.unshift({ googleSearch: {} });
      }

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
            return `executando ${args.operacao} (${args.parametro})`;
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
