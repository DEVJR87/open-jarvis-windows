import React, { useState } from 'react';
import {
  Copy,
  Check,
  Terminal,
  Sparkles,
  Cpu,
  Trash2,
  ExternalLink,
  X,
} from 'lucide-react';
import {
  HolographicPanelData,
  ChatMessage,
  SystemLogEntry,
} from '../types/jarvisPtBr';

interface RightHudWingProps {
  activePanel: HolographicPanelData;
  panelHistory: HolographicPanelData[];
  onSelectPanel: (panel: HolographicPanelData) => void;
  messages: ChatMessage[];
  logs: SystemLogEntry[];
  onClearLogs: () => void;
  floatingOnlyPanel?: boolean;
  onCloseFloating?: () => void;
}

export const RightHudWing: React.FC<RightHudWingProps> = ({
  activePanel,
  panelHistory,
  onSelectPanel,
  messages,
  logs,
  onClearLogs,
  floatingOnlyPanel = false,
  onCloseFloating,
}) => {
  const [copied, setCopied] = useState<boolean>(false);
  const [bottomMode, setBottomMode] = useState<'dialogue' | 'kernel'>(
    'dialogue'
  );

  const handleCopyContent = () => {
    navigator.clipboard.writeText(activePanel.conteudo);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <aside className="hud-wing-right flex flex-col justify-between h-full gap-3 pointer-events-auto">
      {/* Módulo 1: Projeção Holográfica Multifunção (Roteiros, Códigos, Visão de Tela, Pesquisas) */}
      <div
        className={`${
          floatingOnlyPanel ? 'h-full' : 'h-[51%]'
        } min-h-0 flex flex-col rounded-xl hud-panel overflow-hidden`}
      >
        <div className="px-3.5 py-2.5 border-b border-[#00f3ff]/20 flex items-center justify-between gap-2 bg-[#00f3ff]/[0.05]">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-[#ff9900] shrink-0" />
            <span className="font-display text-[11px] font-bold tracking-wider text-[#00f3ff] truncate">
              {activePanel.titulo}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyContent}
              className="px-2.5 py-1 rounded-md bg-[#00f3ff]/15 hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border border-[#00f3ff]/30 font-mono text-[10px] font-bold flex items-center gap-1 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3" />
                  <span>COPIADO</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>COPIAR</span>
                </>
              )}
            </button>
            {onCloseFloating && (
              <button
                type="button"
                onClick={onCloseFloating}
                className="px-2 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500 text-rose-300 hover:text-white border border-rose-400/35 font-mono text-[10px] font-bold flex items-center gap-1 transition-colors"
                title="Fechar Painel Flutuante (ou diga 'Fechar painel')"
              >
                <X className="w-3 h-3" />
                <span>FECHAR</span>
              </button>
            )}
          </div>
        </div>

        {/* Histórico de Painéis Projetados */}
        {panelHistory.length > 1 && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#020712] border-b border-[#00f3ff]/15 overflow-x-auto hud-scroll">
            {panelHistory.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectPanel(p)}
                className={`px-2 py-0.5 rounded-md font-mono text-[10px] transition-colors whitespace-nowrap shrink-0 ${
                  p.id === activePanel.id
                    ? 'bg-[#ff9900] text-[#02060d] font-bold'
                    : 'text-cyan-300/70 hover:text-white bg-[#00f3ff]/10'
                }`}
              >
                [{p.modulo.toUpperCase()}] {p.timestamp}
              </button>
            ))}
          </div>
        )}

        {/* Corpo do Resultado Formatado */}
        <div className="flex-1 overflow-y-auto hud-scroll p-3.5 bg-[#020712]/90 space-y-3">
          <pre className="font-mono text-xs text-cyan-50/95 whitespace-pre-wrap leading-relaxed select-text">
            {activePanel.conteudo}
          </pre>

          {/* Fontes verificadas do Google Search Grounding */}
          {activePanel.sources && activePanel.sources.length > 0 && (
            <div className="pt-2.5 border-t border-[#00f3ff]/20 space-y-1.5">
              <div className="font-mono text-[10px] text-[#00f3ff] font-bold">
                FONTES VERIFICADAS NA WEB:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activePanel.sources.map((src, i) => (
                  <a
                    key={i}
                    href={src.uri}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2 py-0.5 rounded-md bg-[#040d1a] border border-[#00f3ff]/25 hover:border-[#00f3ff] text-[10px] text-cyan-200 hover:text-[#00f3ff] flex items-center gap-1 truncate max-w-[220px] transition-colors"
                  >
                    <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">{src.title}</span>
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Módulo 2: Terminal de Execução & Fluxo Neural J.A.R.V.I.S. */}
      {!floatingOnlyPanel && (
        <div className="flex-1 min-h-0 flex flex-col rounded-xl hud-panel overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-[#00f3ff]/20 flex items-center justify-between bg-[#00f3ff]/[0.05]">
            <div className="flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-[#00f3ff]" />
              <span className="font-display text-[11px] font-bold tracking-wider text-[#00f3ff]">
                CONSOLA NEURAL
              </span>
            </div>
            <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#020712] border border-[#00f3ff]/15 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setBottomMode('dialogue')}
                className={`px-2 py-0.5 rounded transition-colors ${
                  bottomMode === 'dialogue'
                    ? 'bg-[#00f3ff] text-[#02060d] font-bold'
                    : 'text-cyan-300/70 hover:text-white'
                }`}
              >
                DIÁLOGO ({messages.length})
              </button>
              <button
                type="button"
                onClick={() => setBottomMode('kernel')}
                className={`px-2 py-0.5 rounded transition-colors ${
                  bottomMode === 'kernel'
                    ? 'bg-[#00f3ff] text-[#02060d] font-bold'
                    : 'text-cyan-300/70 hover:text-white'
                }`}
              >
                LOGS ({logs.length})
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto hud-scroll p-3 space-y-2.5">
            {bottomMode === 'dialogue' ? (
              messages.map((msg) => {
                const isJarvis = msg.sender === 'jarvis';
                return (
                  <div
                    key={msg.id}
                    className={`p-2.5 rounded-lg border text-xs ${
                      isJarvis
                        ? 'bg-[#020712] border-[#00f3ff]/20 border-l-2 border-l-[#00f3ff] text-cyan-50'
                        : 'bg-[#00f3ff]/[0.08] border-[#00f3ff]/35 border-l-2 border-l-[#ff9900] text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[10px] text-cyan-400/75 mb-1">
                      <span className="font-bold">
                        {isJarvis ? 'J.A.R.V.I.S.' : 'OPERADOR'}
                      </span>
                      <span className="tabular-nums text-cyan-400/55">
                        {msg.timestamp}
                      </span>
                    </div>
                    <p className="leading-relaxed select-text">{msg.text}</p>

                    {msg.functionCalls && msg.functionCalls.length > 0 && (
                      <div className="mt-2 space-y-1.5 pt-1.5 border-t border-[#00f3ff]/15">
                        {msg.functionCalls.map((fc) => (
                          <div
                            key={fc.id}
                            className="font-mono text-[10px] bg-[#040d1a] border border-[#ff9900]/30 rounded-md px-2 py-1 text-[#ff9900]"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold flex items-center gap-1">
                                <Cpu className="w-3 h-3" /> {fc.name}()
                              </span>
                              <span className="text-[9px] text-cyan-300/75">
                                {fc.executionMode === 'nativo_pc'
                                  ? 'WINDOWS NATIVO'
                                  : fc.executionMode === 'bridge_real'
                                  ? 'WINDOWS LOCAL'
                                  : fc.executionMode === 'hud_interno'
                                  ? 'HUD'
                                  : 'PREVIEW'}
                              </span>
                            </div>
                            <div className="text-emerald-400 truncate mt-0.5">
                              &gt; {fc.windowsCommand}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="space-y-1.5 font-mono text-[11px]">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={onClearLogs}
                    className="text-[10px] text-cyan-400/70 hover:text-rose-400 flex items-center gap-1 transition-colors"
                  >
                    <Trash2 className="w-3 h-3" /> LIMPAR LOGS
                  </button>
                </div>
                {logs.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2 rounded-lg bg-[#020712] border border-[#00f3ff]/15 space-y-0.5"
                  >
                    <div className="flex items-center justify-between text-[10px]">
                      <span
                        className={
                          entry.level === 'TOOL' || entry.level === 'MEMORY'
                            ? 'text-[#ff9900] font-bold'
                            : entry.level === 'BRIDGE'
                            ? 'text-emerald-400 font-bold'
                            : 'text-[#00f3ff] font-bold'
                        }
                      >
                        [{entry.level}] {entry.command}
                      </span>
                      <span className="text-cyan-500/55 tabular-nums">
                        {entry.timestamp} · {entry.latencyMs}ms
                      </span>
                    </div>
                    <div className="text-cyan-100/80 text-[11px] font-sans">
                      {entry.detail}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
