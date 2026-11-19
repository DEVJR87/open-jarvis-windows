import React, { useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  ShieldCheck,
  FolderOpen,
  Gamepad2,
  AppWindow,
  Search,
  Check,
} from 'lucide-react';
import { QuickLaunchItem, ItemCategory } from '../types/jarvisPtBr';

interface LocalBridgeModalProps {
  isOpen: boolean;
  onClose: () => void;
  items: QuickLaunchItem[];
  bridgeOnline: boolean;
  isNativeWindowsServer: boolean;
  onCheckBridge: () => void;
  onSaveItem: (item: QuickLaunchItem) => void;
  onDeleteItem: (id: string) => void;
}

export const LocalBridgeModal: React.FC<LocalBridgeModalProps> = ({
  isOpen,
  onClose,
  items,
  isNativeWindowsServer,
  onSaveItem,
  onDeleteItem,
}) => {
  const [newName, setNewName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<ItemCategory>('game');
  const [newPath, setNewPath] = useState<string>('');
  const [newAliases, setNewAliases] = useState<string>('');
  const [filterText, setFilterText] = useState<string>('');
  const [savedFeedback, setSavedFeedback] = useState<boolean>(false);

  if (!isOpen) return null;

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPath.trim()) return;
    const trimmedPath = newPath.trim();
    const item: QuickLaunchItem = {
      id: `custom-${Date.now()}`,
      name: newName.trim(),
      category: newCategory,
      targetPath: trimmedPath,
      platformOrType:
        newCategory === 'folder'
          ? 'Windows Explorer'
          : trimmedPath.startsWith('steam://')
          ? 'Steam URI'
          : trimmedPath.startsWith('http')
          ? 'Web URL'
          : 'Executável Windows',
      voiceAliases: newAliases
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
      executionCount: 0,
    };
    onSaveItem(item);
    setNewName('');
    setNewPath('');
    setNewAliases('');
    setSavedFeedback(true);
    window.setTimeout(() => setSavedFeedback(false), 2000);
  };

  const filteredItems = filterText.trim()
    ? items.filter((item) => {
        const q = filterText.trim().toLowerCase();
        return (
          item.name.toLowerCase().includes(q) ||
          item.targetPath.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      })
    : items;

  const pathPlaceholder =
    newCategory === 'game'
      ? 'Ex: steam://rungameid/730 ou C:\\Jogos\\jogo.exe'
      : newCategory === 'folder'
      ? 'Ex: C:\\Users\\TeuNome\\Videos'
      : 'Ex: C:\\Program Files\\...\\app.exe ou https://...';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 select-text">
      <div className="w-full max-w-2xl rounded-xl hud-panel bg-[#040d1a] flex flex-col max-h-[88vh] overflow-hidden shadow-2xl">
        {/* Cabeçalho */}
        <div className="px-5 py-3.5 border-b border-[#00f3ff]/20 flex items-center justify-between bg-[#00f3ff]/[0.06]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-[#00f3ff]/15 border border-[#00f3ff]/35 flex items-center justify-center text-[#00f3ff]">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm sm:text-base font-bold tracking-wider text-[#00f3ff]">
                GESTOR DE ATALHOS DO PC
              </h2>
              <p className="font-mono text-[11px] text-cyan-300/70">
                Adicione jogos, programas, sites ou pastas para abrir por voz ou 1 clique
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-[10px] font-bold border ${
                isNativeWindowsServer
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40'
                  : 'bg-[#ff9900]/15 text-[#ff9900] border-[#ff9900]/40'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {isNativeWindowsServer ? 'WINDOWS NATIVO' : 'PREVIEW WEB'}
              </span>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-[#02060d] text-cyan-300 hover:text-white border border-[#00f3ff]/25 hover:border-[#00f3ff]/60 transition-colors"
              title="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Corpo */}
        <div className="flex-1 overflow-y-auto hud-scroll p-5 space-y-5">
          {/* Formulário Novo Atalho */}
          <form
            onSubmit={handleAddItem}
            className="p-4 rounded-xl bg-[#020712] border border-[#00f3ff]/20 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="font-display text-xs font-bold tracking-wider text-cyan-100">
                ADICIONAR NOVO ATALHO
              </span>
              {savedFeedback && (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-emerald-400">
                  <Check className="w-3.5 h-3.5" />
                  Atalho guardado!
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block font-mono text-[10px] text-cyan-400/75 mb-1">
                  NOME (COMO VAIS PEDIR POR VOZ)
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: F1 25, OBS Studio, Pasta Vídeos..."
                  className="w-full rounded-lg bg-[#040d1a] border border-[#00f3ff]/25 focus:border-[#00f3ff] px-3 py-2 text-xs text-cyan-50 placeholder:text-cyan-500/45 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] text-cyan-400/75 mb-1">
                  CATEGORIA
                </label>
                <select
                  value={newCategory}
                  onChange={(e) =>
                    setNewCategory(e.target.value as ItemCategory)
                  }
                  className="w-full rounded-lg bg-[#040d1a] border border-[#00f3ff]/25 focus:border-[#00f3ff] px-3 py-2 text-xs font-mono text-cyan-50 focus:outline-none"
                >
                  <option value="game">Jogo</option>
                  <option value="app">Programa / Site</option>
                  <option value="folder">Pasta Windows</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-mono text-[10px] text-cyan-400/75 mb-1">
                CAMINHO REAL OU PROTOCOLO
              </label>
              <input
                type="text"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                placeholder={pathPlaceholder}
                className="w-full rounded-lg bg-[#040d1a] border border-[#00f3ff]/25 focus:border-[#00f3ff] px-3 py-2 text-xs font-mono text-cyan-50 placeholder:text-cyan-500/45 focus:outline-none"
              />
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 sm:items-end">
              <div className="flex-1">
                <label className="block font-mono text-[10px] text-cyan-400/75 mb-1">
                  APELIDOS DE VOZ OPCIONAIS (SEPARADOS POR VÍRGULA)
                </label>
                <input
                  type="text"
                  value={newAliases}
                  onChange={(e) => setNewAliases(e.target.value)}
                  placeholder="Ex: formula 1, corrida, f1"
                  className="w-full rounded-lg bg-[#040d1a] border border-[#00f3ff]/25 focus:border-[#00f3ff] px-3 py-2 text-xs text-cyan-50 placeholder:text-cyan-500/45 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={!newName.trim() || !newPath.trim()}
                className="px-4 py-2 rounded-lg bg-[#00f3ff] hover:bg-cyan-300 text-[#02060d] font-display text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>ADICIONAR</span>
              </button>
            </div>
          </form>

          {/* Lista de Atalhos Ativos */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-xs font-bold tracking-wider text-cyan-200">
                ATALHOS NO CATÁLOGO ({filteredItems.length})
              </span>
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-cyan-400/60 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filtrar atalhos..."
                  className="w-full rounded-lg bg-[#020712] border border-[#00f3ff]/20 focus:border-[#00f3ff]/60 pl-8 pr-3 py-1.5 font-mono text-[11px] text-cyan-100 placeholder:text-cyan-500/45 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1.5 max-h-64 overflow-y-auto hud-scroll pr-1">
              {filteredItems.length === 0 ? (
                <div className="p-4 rounded-lg bg-[#020712] border border-[#00f3ff]/15 text-center font-mono text-xs text-cyan-400/60">
                  Nenhum atalho encontrado.
                </div>
              ) : (
                filteredItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#020712] border border-[#00f3ff]/15 hover:border-[#00f3ff]/35 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-md bg-[#040d1a] border border-[#00f3ff]/20 flex items-center justify-center text-[#00f3ff] shrink-0">
                        {item.category === 'game' ? (
                          <Gamepad2 className="w-3.5 h-3.5" />
                        ) : item.category === 'folder' ? (
                          <FolderOpen className="w-3.5 h-3.5 text-[#ff9900]" />
                        ) : (
                          <AppWindow className="w-3.5 h-3.5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-cyan-50 truncate">
                            {item.name}
                          </span>
                          <span className="font-mono text-[9px] uppercase px-1.5 py-0.5 rounded bg-[#00f3ff]/10 text-cyan-300/80 border border-[#00f3ff]/20 shrink-0">
                            {item.category === 'game'
                              ? 'JOGO'
                              : item.category === 'folder'
                              ? 'PASTA'
                              : 'APP'}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-cyan-400/60 truncate">
                          {item.targetPath}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onDeleteItem(item.id)}
                      className="p-1.5 rounded-md text-rose-400/75 hover:text-rose-300 hover:bg-rose-500/15 transition-colors shrink-0"
                      title="Remover atalho"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
