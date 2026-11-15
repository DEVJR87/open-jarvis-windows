export type ItemCategory = 'game' | 'app' | 'folder';

export type VoiceEngineState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'critical';

export interface QuickLaunchItem {
  id: string;
  name: string;
  category: ItemCategory;
  targetPath: string;
  platformOrType: string;
  voiceAliases: string[];
  executionCount: number;
  lastExecutedAt?: string;
}

export interface PcRoutine {
  id: string;
  name: string;
  description: string;
  triggerPhrase: string;
  itemIds: string[];
}

export interface HolographicPanelData {
  id: string;
  modulo:
    | 'roteiro'
    | 'codigo'
    | 'calculo'
    | 'traducao'
    | 'nota'
    | 'pesquisa'
    | 'visao'
    | string;
  titulo: string;
  conteudo: string;
  linguagem?: string;
  timestamp: string;
  sources?: { title: string; uri: string }[];
}

export interface HudTimer {
  id: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
  completed: boolean;
  targetTimeHHMM?: string;
  targetTimestampMs?: number;
}

export interface HudTask {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
}

export interface EvolutionaryMemoryItem {
  id: string;
  categoria: 'preferencia' | 'regra_sistema' | 'perfil_usuario' | 'habito';
  fatoOuRegra: string;
  learnedAt: string;
}

export interface FunctionCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  windowsCommand: string;
  executionMode: 'nativo_pc' | 'bridge_real' | 'simulacao_web' | 'hud_interno';
  status: 'sucesso' | 'erro';
  timestamp: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'jarvis';
  text: string;
  timestamp: string;
  viaVoice?: boolean;
  functionCalls?: FunctionCallRecord[];
}

export interface SystemLogEntry {
  id: string;
  timestamp: string;
  level: 'INFO' | 'TOOL' | 'BRIDGE' | 'WARN' | 'MEMORY';
  command: string;
  detail: string;
  latencyMs: number;
}
