import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT_DIR = path.resolve(__dirname, '../..');

let cachedGenClient: GoogleGenAI | null = null;
let cachedVertexGenClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;
let preferVertexForAqKey = true;

export function readKeyFromLocalEnvFiles(): string {
  for (const filename of ['.env', '.env.txt']) {
    try {
      const filePath = path.join(PROJECT_ROOT_DIR, filename);
      if (fs.existsSync(filePath)) {
        const rawContent = fs
          .readFileSync(filePath, 'utf-8')
          .replace(/^\uFEFF/, '');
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
        const directMatch = rawContent.match(
          /^[ \t]*((?:AQ\.|AIza)[A-Za-z0-9._-]+)[ \t]*$/m
        );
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

export function resolveActiveGeminiApiKey(overrideKey?: unknown): string {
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

export function getGenClient(
  overrideKey?: unknown,
  forceVertex = false
): GoogleGenAI {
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

  const useVertex =
    forceVertex || apiKey.startsWith('AQ.') || preferVertexForAqKey && apiKey.startsWith('AQ.');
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

export function formatGeminiErrorDiagnostic(err: unknown): string {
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
// E THINKING LEVEL LOW PARA RESPOSTA DE VOZ INSTANTÂNEA (~400ms) — ZERO GEMINI 2.5 / 2.0
// ============================================================================
export const OFFICIAL_GEMINI_MODEL_CHAIN = [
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

export async function generateWithModelFallback(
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

  // 1ª Camada: Modelos Oficiais Gemini 3 (SDK @google/genai + suporte nativo a chaves AQ. com Vertex Express e AIza)
  const activeKeyForSdk = cachedApiKey || resolveActiveGeminiApiKey();
  let sdkClient: GoogleGenAI = activeKeyForSdk.startsWith('AQ.')
    ? getGenClient(activeKeyForSdk, true)
    : ai;

  for (const modelName of modelsToTry) {
    try {
      const result = await callGeminiModelWithTimeout(
        sdkClient.models.generateContent({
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
      // Caso uma chave AQ. tenha sido passada num cliente antigo não-Vertex, força imediatamente o cliente Vertex Express para todos os modelos seguintes
      if (
        cachedApiKey?.startsWith('AQ.') &&
        /API_KEY_SERVICE_BLOCKED|generativelanguage\.googleapis\.com|API_KEY_INVALID|invalid api key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
          msg
        )
      ) {
        preferVertexForAqKey = true;
        try {
          sdkClient = getGenClient(cachedApiKey, true);
          const vertexResult = await callGeminiModelWithTimeout(
            sdkClient.models.generateContent({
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
          const retryNoThinking = await callGeminiModelWithTimeout(
            sdkClient.models.generateContent({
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

  // 1.5ª Camada: Fallback REST Direto para Chaves AQ. (Exclusivamente Vertex AI Express aiplatform.googleapis.com) e AIza (Generative Language REST)
  // EXCLUSIVAMENTE modelos da família Gemini 3 — ZERO modelos 2.5 ou 2.0!
  const activeRestKey = resolveActiveGeminiApiKey();
  if (activeRestKey && !isVisionRequest) {
    const restEndpoints = activeRestKey.startsWith('AQ.')
      ? [
          `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3-flash-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-pro-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3-flash-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3.1-flash-lite-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
          `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-3.1-pro-preview:generateContent?key=${encodeURIComponent(activeRestKey)}`,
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
      ? [
          stickyFreeModel,
          ...baseFreeModels.filter((m) => m !== stickyFreeModel),
        ]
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
        if (
          hasFunctionDeclarations &&
          Array.isArray(parsedObj.functionCalls)
        ) {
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
