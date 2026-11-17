import {
  QuickLaunchItem,
  PcRoutine,
  ChatMessage,
  SystemLogEntry,
  HolographicPanelData,
  HudTimer,
  HudTask,
  EvolutionaryMemoryItem,
} from '../types/jarvisPtBr';

export const INITIAL_QUICK_LAUNCH_ITEMS: QuickLaunchItem[] = [
  {
    id: 'app-edge-google',
    name: 'Microsoft Edge (Google)',
    category: 'app',
    targetPath: 'microsoft-edge:https://www.google.com',
    platformOrType: 'Protocolo Windows',
    voiceAliases: ['edge no google', 'microsoft edge', 'edge', 'navegador'],
    executionCount: 1,
    lastExecutedAt: 'Agora',
  },
  {
    id: 'folder-desktop',
    name: 'Área de Trabalho',
    category: 'folder',
    targetPath: '%USERPROFILE%\\Desktop',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['área de trabalho', 'ambiente de trabalho', 'desktop'],
    executionCount: 1,
  },
  {
    id: 'folder-downloads',
    name: 'Pasta Downloads',
    category: 'folder',
    targetPath: '%USERPROFILE%\\Downloads',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['downloads', 'pasta de downloads', 'transferências'],
    executionCount: 1,
  },
  {
    id: 'folder-documentos',
    name: 'Pasta Documentos',
    category: 'folder',
    targetPath: '%USERPROFILE%\\Documents',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['documentos', 'pasta de documentos', 'meus documentos'],
    executionCount: 1,
  },
  {
    id: 'folder-videos',
    name: 'Pasta Vídeos',
    category: 'folder',
    targetPath: '%USERPROFILE%\\Videos',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['vídeos', 'pasta de vídeos', 'gravações'],
    executionCount: 1,
  },
];

export const INITIAL_ROUTINES: PcRoutine[] = [];

export const INITIAL_EVOLUTIONARY_MEMORIES: EvolutionaryMemoryItem[] = [
  {
    id: 'mem-1',
    categoria: 'preferencia',
    fatoOuRegra:
      'O navegador preferido para abrir pesquisas rápidas e painéis é o Microsoft Edge (protocolo microsoft-edge:).',
    learnedAt: 'Sistema',
  },
  {
    id: 'mem-3',
    categoria: 'perfil_usuario',
    fatoOuRegra:
      'Respostas verbais devem ser curtas, diretas e naturais em Português, respeitando sempre a forma de tratamento preferida pelo utilizador.',
    learnedAt: 'Sistema',
  },
];

export const INITIAL_HOLOGRAPHIC_PANEL: HolographicPanelData = {
  id: 'holo-init',
  modulo: 'roteiro',
  titulo: 'STARK OS // NÚCLEO EVOLUTIVO & ECO GPU ATIVO',
  linguagem: 'markdown',
  timestamp: 'Ativo',
  conteudo: `# J.A.R.V.I.S. // SUPERPODERES ATIVOS NO SEU PC

1. **Controlo Físico Real do Windows:**
   - *"Jarvis, abre o F1 25"* ou qualquer jogo/app real instalado no seu PC
   - *"Jarvis, cria um ficheiro notas.txt no Ambiente de Trabalho"*
   - *"Jarvis, aumenta o volume do PC"* ou *"Fecha o Bloco de Notas"*
2. **Memória Evolutiva Permanente:**
   - *"Jarvis, lembra-te desta preferência..."* (fica gravado em disco no seu PC)
3. **Pesquisa Google em Tempo Real + Visão da Tela:**
   - Pergunte qualquer notícia/cotação atual ou diga **"Jarvis, analisa a minha tela"**!`,
};

export const INITIAL_TIMERS: HudTimer[] = [];

export const INITIAL_TASKS: HudTask[] = [];

export const INITIAL_CHAT_HISTORY: ChatMessage[] = [];

export const INITIAL_SYSTEM_LOGS: SystemLogEntry[] = [
  {
    id: 'log-1',
    timestamp: 'ATIVO',
    level: 'INFO',
    command: 'GPU.ECO_THROTTLE(ACTIVE)',
    detail: 'Pausa automática em segundo plano (0% GPU quando minimizado) ativada.',
    latencyMs: 2,
  },
  {
    id: 'log-2',
    timestamp: 'ATIVO',
    level: 'MEMORY',
    command: 'MEMORY.SYNC(READY)',
    detail: 'Memória evolutiva permanente sincronizada com jarvis-memory.json.',
    latencyMs: 3,
  },
];

export const HOLOGRAPHIC_VOICE_PROMPTS: string[] = [
  'Jarvis, analisa a minha tela',
  'Jarvis, que horas são e como está o tempo?',
  'Jarvis, avisa-me daqui a 10 minutos',
  'Jarvis, abre a pasta de Transferências',
  'Jarvis, pesquisa no Google as notícias de hoje',
];

