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
    executionCount: 18,
    lastExecutedAt: 'Agora',
  },
  {
    id: 'game-cs2',
    name: 'Counter-Strike 2',
    category: 'game',
    targetPath: 'steam://rungameid/730',
    platformOrType: 'Steam URI',
    voiceAliases: ['cs2', 'counter strike', 'counter-strike', 'cs'],
    executionCount: 34,
    lastExecutedAt: '11:40',
  },
  {
    id: 'game-cyberpunk',
    name: 'Cyberpunk 2077',
    category: 'game',
    targetPath: 'steam://rungameid/1091500',
    platformOrType: 'Steam URI',
    voiceAliases: ['cyberpunk', 'cyberpunk 2077'],
    executionCount: 19,
    lastExecutedAt: 'Ontem',
  },
  {
    id: 'app-obs',
    name: 'OBS Studio (64-bit)',
    category: 'app',
    targetPath: 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe',
    platformOrType: 'Executável .exe',
    voiceAliases: ['obs', 'obs studio', 'gravador'],
    executionCount: 52,
    lastExecutedAt: '12:10',
  },
  {
    id: 'app-discord',
    name: 'Discord',
    category: 'app',
    targetPath: 'C:\\Users\\Usuario\\AppData\\Local\\Discord\\Update.exe --processStart Discord.exe',
    platformOrType: 'Executável .exe',
    voiceAliases: ['discord', 'voz'],
    executionCount: 61,
  },
  {
    id: 'app-vscode',
    name: 'Visual Studio Code',
    category: 'app',
    targetPath: 'C:\\Users\\Usuario\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    platformOrType: 'Executável .exe',
    voiceAliases: ['vscode', 'vs code', 'editor'],
    executionCount: 74,
  },
  {
    id: 'folder-videos',
    name: 'Vídeos do Canal',
    category: 'folder',
    targetPath: 'C:\\Users\\Usuario\\Videos\\CanalYouTube',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['vídeos do canal', 'pasta do canal', 'vídeos'],
    executionCount: 41,
  },
  {
    id: 'folder-gravacoes',
    name: 'Gravações OBS',
    category: 'folder',
    targetPath: 'C:\\Users\\Usuario\\Videos\\GravacoesOBS',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['gravações', 'pasta de gravações', 'brutos'],
    executionCount: 28,
  },
  {
    id: 'folder-downloads',
    name: 'Downloads',
    category: 'folder',
    targetPath: 'C:\\Users\\Usuario\\Downloads',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['downloads', 'pasta de downloads'],
    executionCount: 49,
  },
  {
    id: 'folder-projetos',
    name: 'Projetos & IA',
    category: 'folder',
    targetPath: 'C:\\Projetos\\Stark-OpenJarvis',
    platformOrType: 'Windows Explorer',
    voiceAliases: ['projetos', 'pasta de projetos', 'repositórios'],
    executionCount: 37,
  },
];

export const INITIAL_ROUTINES: PcRoutine[] = [
  {
    id: 'routine-live',
    name: 'Modo Live / Gravação',
    description: 'Inicia OBS Studio, Discord e abre a pasta de Gravações e Vídeos do Canal.',
    triggerPhrase: 'Jarvis, prepara o PC para a live',
    itemIds: ['app-obs', 'app-discord', 'folder-gravacoes', 'folder-videos'],
  },
  {
    id: 'routine-work',
    name: 'Modo Trabalho & Dev',
    description: 'Abre Visual Studio Code, Microsoft Edge e diretório de Projetos & IA.',
    triggerPhrase: 'Jarvis, ativa o modo trabalho',
    itemIds: ['app-vscode', 'app-edge-google', 'folder-projetos'],
  },
  {
    id: 'routine-gameplay',
    name: 'Modo Gameplay Competitivo',
    description: 'Inicia Counter-Strike 2 via Steam, abre o Discord e prepara o OBS Studio.',
    triggerPhrase: 'Jarvis, ativa o modo gameplay',
    itemIds: ['game-cs2', 'app-discord', 'app-obs'],
  },
];

export const INITIAL_EVOLUTIONARY_MEMORIES: EvolutionaryMemoryItem[] = [
  {
    id: 'mem-1',
    categoria: 'preferencia',
    fatoOuRegra:
      'O navegador preferido do operador para abrir pesquisas rápidas e painéis é o Microsoft Edge (protocolo microsoft-edge:).',
    learnedAt: '13:10',
  },
  {
    id: 'mem-2',
    categoria: 'regra_sistema',
    fatoOuRegra:
      'Manter o Modo Eco GPU ativo durante sessões de jogos pesados (CS2 / Cyberpunk 2077) e transmissões no OBS Studio.',
    learnedAt: '13:20',
  },
  {
    id: 'mem-3',
    categoria: 'perfil_usuario',
    fatoOuRegra:
      'Respostas verbais devem ser diretas, em Português do Brasil, tratando o operador como "chefe".',
    learnedAt: '13:25',
  },
];

export const INITIAL_HOLOGRAPHIC_PANEL: HolographicPanelData = {
  id: 'holo-init',
  modulo: 'roteiro',
  titulo: 'STARK OS // NÚCLEO EVOLUTIVO & ECO GPU ATIVO',
  linguagem: 'markdown',
  timestamp: '13:35',
  conteudo: `# J.A.R.V.I.S. // SUPERPODERES ATIVOS NO SEU PC

1. **Controle Físico do Windows:**
   - *"Jarvis, abre o Edge na página do Google"*
   - *"Jarvis, cria um arquivo roteiro.txt na minha Área de Trabalho"*
   - *"Jarvis, aumenta o volume do PC"* ou *"Fecha o Notepad"*
2. **Memória Evolutiva (Aprende com o Tempo):**
   - *"Jarvis, lembra que minhas lives começam às 20h e meu jogo principal é CS2"*
3. **Pesquisa Google em Tempo Real + Visão da Tela:**
   - Pergunte qualquer notícia/cotação atual ou clique em **"ANALISAR TELA"** no topo do reator para o J.A.R.V.I.S. enxergar a sua tela!`,
};

export const INITIAL_TIMERS: HudTimer[] = [
  {
    id: 'timer-1',
    label: 'VERIFICAÇÃO DE TELEMETRIA ECO',
    totalSeconds: 300,
    remainingSeconds: 240,
    running: true,
    completed: false,
  },
];

export const INITIAL_TASKS: HudTask[] = [
  {
    id: 'task-1',
    title: 'Testar Iniciar-Jarvis.bat com abertura automática no Edge App',
    done: false,
    createdAt: '13:30',
  },
  {
    id: 'task-2',
    title: 'Ensinar uma preferência nova para a Memória Evolutiva do Jarvis',
    done: false,
    createdAt: '13:32',
  },
];

export const INITIAL_CHAT_HISTORY: ChatMessage[] = [
  {
    id: 'msg-welcome',
    sender: 'jarvis',
    text: 'Sistemas atualizados com Modo Eco GPU, Memória Evolutiva de Longo Prazo, Pesquisa Google em tempo real e Visão de Tela, chefe. Estou consumindo menos de 1% de recursos para não afetar seus jogos.',
    timestamp: '13:36:00',
  },
];

export const INITIAL_SYSTEM_LOGS: SystemLogEntry[] = [
  {
    id: 'log-1',
    timestamp: '13:36:02',
    level: 'INFO',
    command: 'GPU.ECO_THROTTLE(ACTIVE)',
    detail: 'Pausa automática em segundo plano (0% GPU quando minimizado) ativada.',
    latencyMs: 2,
  },
  {
    id: 'log-2',
    timestamp: '13:36:01',
    level: 'MEMORY',
    command: 'MEMORY.LOAD(3 rules)',
    detail: 'Memória evolutiva de longo prazo carregada no contexto neural.',
    latencyMs: 5,
  },
];

export const HOLOGRAPHIC_VOICE_PROMPTS: string[] = [
  'Jarvis, abre o Edge na página do Google',
  'Jarvis, prepara o PC para a live',
  'Jarvis, lembra que meu jogo favorito é Counter-Strike 2',
  'Jarvis, cria um arquivo ideias.txt na Área de Trabalho',
  'Jarvis, pesquisa no Google as novidades de IA de hoje',
];
