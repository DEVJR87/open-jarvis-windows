import React, { useState, useEffect } from 'react';
import {
  Play,
  Gamepad2,
  AppWindow,
  FolderOpen,
  Zap,
  Clock,
  CheckSquare,
  Square,
  Plus,
  Trash2,
  RotateCcw,
  Brain,
  X,
} from 'lucide-react';
import {
  QuickLaunchItem,
  PcRoutine,
  HudTimer,
  HudTask,
  EvolutionaryMemoryItem,
} from '../types/jarvisPtBr';

export type LeftWingTab = 'routines' | 'game' | 'app' | 'folder' | 'memory';

interface LeftHudWingProps {
  items: QuickLaunchItem[];
  routines: PcRoutine[];
  timers: HudTimer[];
  tasks: HudTask[];
  memories: EvolutionaryMemoryItem[];
  activeTabOverride?: LeftWingTab;
  onCloseFloating?: () => void;
  onExecuteItem: (item: QuickLaunchItem) => void;
  onExecuteRoutine: (routine: PcRoutine) => void;
  onAddTimer: (label: string, seconds: number) => void;
  onToggleTimer: (id: string) => void;
  onDeleteTimer: (id: string) => void;
  onAddTask: (title: string) => void;
  onToggleTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  onAddMemory: (fato: string) => void;
  onDeleteMemory: (id: string) => void;
}

export const LeftHudWing: React.FC<LeftHudWingProps> = ({
  items,
  routines,
  timers,
  tasks,
  memories,
  activeTabOverride,
  onCloseFloating,
  onExecuteItem,
  onExecuteRoutine,
  onAddTimer,
  onToggleTimer,
  onDeleteTimer,
  onAddTask,
  onToggleTask,
  onDeleteTask,
  onAddMemory,
  onDeleteMemory,
}) => {
  const [filter, setFilter] = useState<LeftWingTab>(
    activeTabOverride || 'routines'
  );
  const [newTaskTitle, setNewTaskTitle] = useState<string>('');
  const [newMemoryText, setNewMemoryText] = useState<string>('');

  useEffect(() => {
    if (activeTabOverride) {
      setFilter(activeTabOverride);
    }
  }, [activeTabOverride]);

  const filteredItems = items.filter((i) => i.category === filter);

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60)
      .toString()
      .padStart(2, '0');
    const s = Math.floor(secs % 60)
      .toString()
      .padStart(2, '0');
    return `${m}:${s}`;
  };

  const handleCreateQuickTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    onAddTask(newTaskTitle.trim());
    setNewTaskTitle('');
  };

  const handleCreateMemory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemoryText.trim()) return;
    onAddMemory(newMemoryText.trim());
    setNewMemoryText('');
  };

  return (
    <aside className="hud-wing-left flex flex-col justify-between h-full gap-3 pointer-events-auto">
      {/* Módulo 1: Vetores do Sistema & Memória Evolutiva */}
      <div className="flex-1 min-h-0 flex flex-col rounded-lg hud-panel overflow-hidden">
        <div className="px-3.5 py-2 border-b border-[#00f3ff]/25 flex items-center justify-between gap-2 bg-[#00f3ff]/5">
          <span className="font-display text-xs font-bold tracking-wider text-[#00f3ff] truncate">
            VETORES &amp; MEMÓRIA EVOLUTIVA
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <span className="font-mono text-[10px] text-cyan-300/70 tabular-nums">
              {memories.length} REGRAS
            </span>
            {onCloseFloating && (
              <button
                type="button"
                onClick={onCloseFloating}
                className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500 text-red-300 hover:text-white border border-red-400/40 font-mono text-[10px] font-bold flex items-center gap-1 transition-colors"
                title="Fechar Painel Flutuante (ou diga 'Fechar painel')"
              >
                <X className="w-3 h-3" />
                <span>FECHAR PAINEL</span>
              </button>
            )}
          </div>
        </div>

        {/* Seletores Táticos (5 abas compactas) */}
        <div className="grid grid-cols-5 gap-1 p-1.5 bg-[#02060d] border-b border-[#00f3ff]/15 font-mono text-[10px]">
          {(
            [
              { id: 'routines', label: 'ROTINAS' },
              { id: 'game', label: 'JOGOS' },
              { id: 'app', label: 'APPS' },
              { id: 'folder', label: 'PASTAS' },
              { id: 'memory', label: 'MEMÓRIA' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`py-1 rounded text-center transition-colors whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-[#00f3ff] text-[#02060d] font-bold'
                  : 'text-cyan-300/70 hover:text-[#00f3ff]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Corpo da Aba */}
        <div className="flex-1 overflow-y-auto hud-scroll p-2.5 space-y-2">
          {filter === 'memory' ? (
            <div className="space-y-2">
              <form onSubmit={handleCreateMemory} className="flex gap-1.5">
                <input
                  type="text"
                  value={newMemoryText}
                  onChange={(e) => setNewMemoryText(e.target.value)}
                  placeholder="Ensinar preferência/hábito ao Jarvis..."
                  className="flex-1 rounded bg-[#02060d] border border-[#00f3ff]/30 px-2.5 py-1 text-xs text-cyan-50 placeholder:text-cyan-500/50 focus:border-[#00f3ff] focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-2 py-1 rounded bg-[#ff9900] text-[#02060d] font-bold text-xs flex items-center"
                  title="Salvar na Memória Evolutiva"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </form>

              {memories.map((m) => (
                <div
                  key={m.id}
                  className="p-2.5 rounded bg-[#02060d] border border-[#ff9900]/35 space-y-1"
                >
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#ff9900]">
                    <span className="flex items-center gap-1 font-bold">
                      <Brain className="w-3 h-3" /> [{m.categoria.toUpperCase()}]
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span>{m.learnedAt}</span>
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(m.id)}
                        className="text-cyan-400/50 hover:text-red-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-cyan-50 leading-snug">
                    {m.fatoOuRegra}
                  </p>
                </div>
              ))}
            </div>
          ) : filter === 'routines' ? (
            routines.map((rt) => (
              <div
                key={rt.id}
                className="p-2.5 rounded bg-[#02060d] border border-[#00f3ff]/20 hover:border-[#00f3ff]/60 transition-colors space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Zap className="w-3.5 h-3.5 text-[#ff9900] shrink-0" />
                    <span className="text-xs font-bold text-cyan-100 truncate">
                      {rt.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onExecuteRoutine(rt)}
                    className="px-2 py-0.5 rounded bg-[#ff9900]/20 hover:bg-[#ff9900] text-[#ff9900] hover:text-[#02060d] border border-[#ff9900]/50 font-mono text-[10px] font-bold flex items-center gap-1 transition-colors shrink-0"
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>ACIONAR</span>
                  </button>
                </div>
                <p className="text-[11px] text-cyan-200/70 leading-tight">
                  {rt.description}
                </p>
              </div>
            ))
          ) : (
            filteredItems.map((item) => (
              <div
                key={item.id}
                className="p-2.5 rounded bg-[#02060d] border border-[#00f3ff]/20 hover:border-[#00f3ff]/60 transition-colors flex items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {item.category === 'game' ? (
                      <Gamepad2 className="w-3.5 h-3.5 text-[#00f3ff] shrink-0" />
                    ) : item.category === 'app' ? (
                      <AppWindow className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <FolderOpen className="w-3.5 h-3.5 text-[#ff9900] shrink-0" />
                    )}
                    <span className="text-xs font-bold text-cyan-50 truncate">
                      {item.name}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-cyan-400/60 truncate mt-0.5">
                    {item.targetPath}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onExecuteItem(item)}
                  className="px-2.5 py-1 rounded bg-[#00f3ff]/15 hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border border-[#00f3ff]/40 font-mono text-[10px] font-bold flex items-center gap-1 transition-colors shrink-0"
                >
                  <Play className="w-2.5 h-2.5" />
                  <span>ABRIR</span>
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Módulo 2: Cronômetros Táticos & Tarefas do Dia */}
      <div className="h-[44%] min-h-0 flex flex-col rounded-lg hud-panel overflow-hidden">
        <div className="px-3.5 py-2 border-b border-[#00f3ff]/25 flex items-center justify-between bg-[#00f3ff]/5">
          <div className="flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[#00f3ff]" />
            <span className="font-display text-xs font-bold tracking-wider text-[#00f3ff]">
              CRONÔMETROS &amp; TAREFAS
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onAddTimer('TIMER TÁTICO 1M', 60)}
              className="px-1.5 py-0.5 rounded bg-[#00f3ff]/15 hover:bg-[#00f3ff]/30 text-[#00f3ff] font-mono text-[10px] border border-[#00f3ff]/30"
            >
              +1M
            </button>
            <button
              type="button"
              onClick={() => onAddTimer('TIMER LIVE 5M', 300)}
              className="px-1.5 py-0.5 rounded bg-[#00f3ff]/15 hover:bg-[#00f3ff]/30 text-[#00f3ff] font-mono text-[10px] border border-[#00f3ff]/30"
            >
              +5M
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto hud-scroll p-2.5 space-y-2">
          {timers.map((tm) => (
            <div
              key={tm.id}
              className={`px-2.5 py-1.5 rounded border flex items-center justify-between gap-2 ${
                tm.completed
                  ? 'bg-[#ff9900]/20 border-[#ff9900] text-[#ff9900]'
                  : 'bg-[#02060d] border-[#00f3ff]/25'
              }`}
            >
              <div className="min-w-0">
                <div className="font-mono text-[10px] text-cyan-300/80 truncate">
                  {tm.label}
                </div>
                <div className="font-mono text-sm font-bold text-white tabular-nums">
                  {formatTime(tm.remainingSeconds)}
                  {tm.completed && ' // ALARME!'}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onToggleTimer(tm.id)}
                  className="p-1 rounded bg-[#00f3ff]/15 text-[#00f3ff] hover:bg-[#00f3ff]/30"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteTimer(tm.id)}
                  className="p-1 rounded bg-red-500/15 text-red-400 hover:bg-red-500/30"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}

          <form onSubmit={handleCreateQuickTask} className="flex gap-1.5">
            <input
              type="text"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              placeholder="Nova diretriz / lembrete..."
              className="flex-1 rounded bg-[#02060d] border border-[#00f3ff]/30 px-2.5 py-1 text-xs text-cyan-50 placeholder:text-cyan-500/50 focus:border-[#00f3ff] focus:outline-none"
            />
            <button
              type="submit"
              className="px-2 py-1 rounded bg-[#00f3ff] text-[#02060d] font-bold text-xs flex items-center"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="space-y-1">
            {tasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#02060d] border border-[#00f3ff]/15 text-xs"
              >
                <button
                  type="button"
                  onClick={() => onToggleTask(task.id)}
                  className="flex items-center gap-2 text-left min-w-0 flex-1"
                >
                  {task.done ? (
                    <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Square className="w-3.5 h-3.5 text-[#00f3ff] shrink-0" />
                  )}
                  <span
                    className={`truncate ${
                      task.done
                        ? 'line-through text-cyan-500/50'
                        : 'text-cyan-100'
                    }`}
                  >
                    {task.title}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteTask(task.id)}
                  className="text-cyan-500/50 hover:text-red-400 shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
};
