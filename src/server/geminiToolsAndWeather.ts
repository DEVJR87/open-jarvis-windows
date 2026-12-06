// ============================================================================
// V6-B3 / FASE 2 — DECLARAÇÕES DE FERRAMENTAS GEMINI E SERVIÇO METEOROLÓGICO (OPEN-METEO)
// Extraído de server.ts com preservação integral de schemas, nomes, argumentos,
// textos, códigos WMO, cache de 20 minutos, timeouts e tratamento de erros.
// Zero dependências de server.ts, zero dependências circulares.
// ============================================================================

import {
  Type,
  type FunctionDeclaration,
} from '@google/genai';

// ============================================================================
// 4. DECLARAÇÕES DE FERRAMENTAS GEMINI
// ============================================================================
export const executarComandoPCDeclaration: FunctionDeclaration = {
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

export const executarRotinaPCDeclaration: FunctionDeclaration = {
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

export const controlarSistemaWindowsDeclaration: FunctionDeclaration = {
  name: 'controlarSistemaWindows',
  description:
    'Executa controles avançados, produtividade e energia no Windows: suspender/dormir/colocar o computador em suspensão (suspender_pc), hibernar o computador (hibernar_pc), reiniciar/recomeçar o computador (reiniciar_pc), desligar/encerrar o computador ou fechar o Windows (desligar_pc), cancelar desligamento (cancelar_desligamento), bloquear tela (Win+L), minimizar tudo, alternar janela (Alt+Tab), maximizar janela, dividir tela à esquerda/direita, ativar FPS/painel NVIDIA, controlar volume global do Windows ou definir % exata global, consultar o volume individual e estado de silêncio da sessão de áudio de uma aplicação no misturador do Windows (consultar_audio_aplicacao), definir o volume individual (0 a 100%) de uma aplicação autorizada no mixer individual sem alterar o volume geral do Windows (definir_volume_aplicacao), silenciar individualmente o áudio de uma aplicação autorizada no mixer sem afetar o volume global (silenciar_audio_aplicacao), reativar individualmente o som de uma aplicação autorizada no mixer sem afetar o volume global (reativar_audio_aplicacao), consultar inventário de hardware e componentes instalados (inventario_hardware), gerar relatório de telemetria e utilização em tempo real do sistema (relatorio_sistema), fechar programas, criar arquivos na Área de Trabalho, digitar/colar texto automaticamente na janela ativa onde está o cursor (WhatsApp, Discord, Notas, Navegador), abrir o último arquivo baixado na pasta Downloads, organizar a pasta Downloads em subpastas ou ativar o Engenheiro de Corrida F1 (avisos de posição).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operacao: {
        type: Type.STRING,
        description:
          'Operação: "suspender_pc", "hibernar_pc", "reiniciar_pc", "desligar_pc", "cancelar_desligamento", "bloquear_pc", "minimizar_tudo", "alternar_janela", "maximizar_janela", "dividir_tela_esquerda", "dividir_tela_direita", "nvidia_fps", "nvidia_overlay", "nvidia_record", "nvidia_replay", "aumentar_volume", "diminuir_volume", "ajustar_volume_nivel", "mutar_volume", "consultar_audio_aplicacao", "definir_volume_aplicacao", "silenciar_audio_aplicacao", "reativar_audio_aplicacao", "inventario_hardware", "relatorio_sistema", "fechar_programa", "criar_arquivo_desktop", "digitar_texto_janela_ativa", "abrir_ultimo_download", "organizar_downloads" ou "f1_engenheiro_pista".',
      },
      parametro: {
        type: Type.STRING,
        description:
          'Parâmetro: formato "aplicacao:percentagem" para definir_volume_aplicacao (ex.: "spotify:30", "discord:70", "chrome:20"), nome da aplicação autorizada para consultar_audio_aplicacao, silenciar_audio_aplicacao ou reativar_audio_aplicacao ("discord", "spotify", "edge", "chrome", "firefox", "brave", "opera", "vlc", "obs"), foco de hardware ("geral", "cpu", "ram", "gpu", "armazenamento", "motherboard", "so"), texto a digitar (ou "enter" se quiser enviar após colar), porcentagem de volume global, tempo em segundos, nome do processo a fechar, nome do arquivo a criar, ou "ativar"/"desativar" para f1_engenheiro_pista.',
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

export const processarAreaDeTransferenciaDeclaration: FunctionDeclaration = {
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

export const controlarMidiaPCDeclaration: FunctionDeclaration = {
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

export const buscarOuAbrirYouTubeDeclaration: FunctionDeclaration = {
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

export const desfazerOuFecharUltimaAcaoDeclaration: FunctionDeclaration = {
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

export const analisarTelaWindowsDeclaration: FunctionDeclaration = {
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

export const abrirPainelHolograficoDeclaration: FunctionDeclaration = {
  name: 'abrirPainelHolografico',
  description:
    'Projeta na tela um painel holográfico flutuante EXCLUSIVAMENTE quando o utilizador pedir explicitamente para abrir, mostrar ou projetar no painel holográfico OU quando pedir explicitamente para criar, escrever, redigir ou gerar um conteúdo extenso/estruturado (código, script, roteiro de vídeo, relatório, documento, tabela ou nota formatada). PROIBIDO chamar esta ferramenta em perguntas informativas, factuais, curiosidades, explicações sobre locais, restaurantes ou pessoas (ex: "fala-me sobre o Restaurante O Júnior, em Viseu", "o que é a fotossíntese?", "quem foi Fernando Pessoa?") ou quando o utilizador pedir para não abrir o painel.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      modulo: {
        type: Type.STRING,
        description:
          'Tipo: "roteiro", "codigo", "calculo", "traducao", "pesquisa" ou "nota". Usar "pesquisa" ou "calculo" APENAS se o utilizador pediu explicitamente para mostrar/abrir no painel.',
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

export const gerenciarTarefasETimersDeclaration: FunctionDeclaration = {
  name: 'gerenciarTarefasETimers',
  description:
    'Agenda avisos/despertadores por voz para um horário exato do relógio (ex: "me avisa quando for 17 horas", "às 18:30"), cria cronômetros/temporizadores regressivos, elimina/cancela um alarme ou temporizador existente no HUD, adiciona tarefas do dia, conclui ou elimina uma tarefa existente. NUNCA use ações de criação quando o utilizador pedir para eliminar, apagar, cancelar ou remover.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      acao: {
        type: Type.STRING,
        description:
          '"agendar_horario" (criar alarme numa hora específica do relógio, ex: 17h), "criar_timer" (criar contagem regressiva em minutos/segundos), "eliminar_alarme" (apagar/cancelar/remover um alarme agendado por horário), "cancelar_timer" (apagar/cancelar/parar um temporizador/cronómetro regressivo), "adicionar_tarefa", "concluir_tarefa" ou "eliminar_tarefa". PROIBIDO inventar ações ou converter pedidos de eliminação em criação.',
      },
      descricao: {
        type: Type.STRING,
        description:
          'Motivo do aviso, título do alarme/timer ou descrição da tarefa (ex: "Aviso das 17 horas", "Reunião", "Timer de 5 minutos", "Alarme").',
      },
      tempoSegundos: {
        type: Type.NUMBER,
        description:
          'Duração em segundos quando for contagem regressiva (acao="criar_timer" ou para identificar um temporizador específico em acao="cancelar_timer", ex: 300 para 5 minutos).',
      },
      horarioAlvo: {
        type: Type.STRING,
        description:
          'Horário exato no formato 24h "HH:MM" quando o usuário pedir para criar (acao="agendar_horario") ou eliminar (acao="eliminar_alarme") um alarme numa hora específica (ex: "17:00", "18:30", "09:00").',
      },
      alvoId: {
        type: Type.STRING,
        description:
          'ID opcional do alarme, temporizador ou tarefa existente no HUD quando conhecido (ex: "tm-clock-...", "tm-...").',
      },
    },
    required: ['acao', 'descricao'],
  },
};

export const salvarMemoriaEvolutivaDeclaration: FunctionDeclaration = {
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

export const controlarInterfaceHUDDeclaration: FunctionDeclaration = {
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

// ============================================================================
// CLIMA E TEMPERATURA LOCAL EM TEMPO REAL (OPEN-METEO — 100% GRATUITO E SEM CHAVE)
// ============================================================================
export let cachedWeatherText = 'Clima local ainda sendo sincronizado';
export let cachedWeatherShort = '';
export let lastWeatherFetchMs = 0;

export function getCachedWeatherText(): string {
  return cachedWeatherText;
}

export function resetWeatherCacheState(
  initialText = 'Clima local ainda sendo sincronizado',
  initialShort = '',
  initialFetchMs = 0
): void {
  cachedWeatherText = initialText;
  cachedWeatherShort = initialShort;
  lastWeatherFetchMs = initialFetchMs;
}

export function decodeWmoWeatherCode(code: number): string {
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

export async function fetchLocalWeatherSummary(): Promise<{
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
      const geoRes2 = await fetch('https://get.geojs.io/v1/ip/geo.json', {
        signal: controller.signal,
      });
      if (geoRes2.ok) {
        const geo2 = await geoRes2.json();
        if (geo2 && geo2.latitude && geo2.longitude) {
          city = String(geo2.city || '');
          lat = Number(geo2.latitude);
          lon = Number(geo2.longitude);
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
