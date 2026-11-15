import React, { useState } from 'react';
import {
  X,
  Copy,
  Check,
  Download,
  RefreshCw,
  Plus,
  Trash2,
  ShieldCheck,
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
  bridgeOnline,
  isNativeWindowsServer,
  onCheckBridge,
  onSaveItem,
  onDeleteItem,
}) => {
  const [activeTab, setActiveTab] = useState<'bat' | 'catalog' | 'bridge'>('bat');
  const [copied, setCopied] = useState<boolean>(false);

  const [newName, setNewName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<ItemCategory>('game');
  const [newPath, setNewPath] = useState<string>('steam://rungameid/730');
  const [newAliases, setNewAliases] = useState<string>('');

  if (!isOpen) return null;

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPath.trim()) return;
    const item: QuickLaunchItem = {
      id: `custom-${Date.now()}`,
      name: newName.trim(),
      category: newCategory,
      targetPath: newPath.trim(),
      platformOrType:
        newCategory === 'folder'
          ? 'Windows Explorer'
          : newPath.startsWith('steam://')
          ? 'Steam URI'
          : 'Executável .exe',
      voiceAliases: newAliases
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
      executionCount: 0,
    };
    onSaveItem(item);
    setNewName('');
    setNewAliases('');
  };

  const iniciarJarvisBat = `@echo off
chcp 65001 >nul
cd /d "%~dp0"
title STARK INDUSTRIES OS // J.A.R.V.I.S. LAUNCHER (PT-BR)
color 0B

echo ===============================================================================
echo    STARK INDUSTRIES OS // J.A.R.V.I.S. - INICIADOR DE APLICATIVO WINDOWS
echo    Pasta do Projeto: %CD%
echo ===============================================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    color 0C
    echo [ERRO] O Node.js nao foi encontrado no seu Windows!
    echo Baixe e instale gratuitamente a versao LTS em: https://nodejs.org
    pause
    exit /b 1
)

if not exist "node_modules\\express" (
    echo [1/3] Primeira execucao detectada! Instalando componentes do J.A.R.V.I.S...
    call npm install --legacy-peer-deps
    echo.
)

if not exist ".env" (
    echo ===============================================================================
    echo [CONFIGURACAO UNICA DE SEGURANCA]
    echo Sua chave GEMINI_API_KEY ficara salva APENAS neste PC e protegida do GitHub.
    echo ===============================================================================
    set /p USER_GEMINI_KEY="Cole sua chave GEMINI_API_KEY aqui e aperte ENTER: "
    echo GEMINI_API_KEY=%USER_GEMINI_KEY%> .env
    echo APP_URL=http://localhost:3000>> .env
    echo [OK] Arquivo .env criado com seguranca!
    echo.
)

powershell -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/jarvis/telemetry' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>nul
if %errorlevel% equ 0 (
    echo [2/3] Motor J.A.R.V.I.S. ja esta ativo na porta 3000! Reutilizando servidor...
    goto LAUNCH_EDGE_APP
)

echo [2/3] Iniciando Motor Neural do J.A.R.V.I.S. na porta 3000...
start "JARVIS_CORE_ENGINE" cmd /k "npm run dev"

echo [3/3] Aguardando o servidor ligar na porta 3000...
:WAIT_LOOP
timeout /t 2 /nobreak >nul
powershell -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/jarvis/telemetry' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>nul
if %errorlevel% neq 0 (
    echo    ... carregando nucleo J.A.R.V.I.S., aguarde ...
    goto WAIT_LOOP
)

:LAUNCH_EDGE_APP
start "" msedge --user-data-dir="%LOCALAPPDATA%\\JarvisStarkOS_App" --app=http://localhost:3000 --start-fullscreen --start-maximized
exit
`;

  const allowedEntries = items
    .map(
      (i) =>
        `  "${i.id}": ${JSON.stringify({
          name: i.name,
          category: i.category,
          targetPath: i.targetPath,
        })}`
    )
    .join(',\n');

  const jarvisBridgeJs = `/**
 * STARK INDUSTRIES OS // J.A.R.V.I.S. PONTE LOCAL WINDOWS (jarvis-bridge.js)
 * Porta: http://localhost:3001
 * Como rodar no Windows (caso use a interface web na nuvem):
 *   node jarvis-bridge.js
 */

const http = require('http');
const { exec } = require('child_process');

const PORT = 3001;

const ALLOWED_TARGETS = {
${allowedEntries}
};

function buildWindowsCommand(category, targetPath) {
  const clean = String(targetPath).trim().replace(/"/g, '');
  if (category === 'folder') {
    return \`explorer.exe "\${clean}"\`;
  }
  if (/^(msedge|chrome|firefox)\\s+https?:\\/\\//i.test(clean)) {
    const parts = clean.split(/\\s+/);
    return \`start "" \${parts[0]} "\${parts.slice(1).join(' ')}"\`;
  }
  return \`start "" "\${clean}"\`;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'GET' && req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      status: 'online',
      platform: process.platform,
      service: 'Stark OS Windows Bridge (PT-BR)'
    }));
  }

  if (req.method === 'POST' && req.url === '/execute') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const target = ALLOWED_TARGETS[payload.itemId] || {
          name: payload.name || 'Alvo Dinâmico',
          category: payload.category || 'app',
          targetPath: payload.targetPath
        };
        const cmd = buildWindowsCommand(target.category, target.targetPath);
        console.log(\`[J.A.R.V.I.S. BRIDGE] Disparando: \${cmd}\`);
        exec(cmd, { windowsHide: false }, () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, command: cmd, launched: target.name }));
        });
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(\`[STARK OS] PONTE LOCAL WINDOWS ATIVA EM http://localhost:\${PORT}\`);
});
`;

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#02060d]/90 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl rounded-xl border border-[#00f3ff]/40 bg-[#040d1a] text-cyan-50 overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#00f3ff]/30 bg-[#00f3ff]/5">
          <div>
            <h2 className="font-display text-sm font-bold tracking-wider text-[#00f3ff]">
              CENTRAL DE INSTALAÇÃO WINDOWS (.BAT), ATALHOS &amp; PONTE LOCAL
            </h2>
            <p className="text-xs text-cyan-300/70 mt-0.5">
              Gerencie seus caminhos de jogos/pastas, baixe o Iniciar-Jarvis.bat ou conecte a porta 3001
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-cyan-300 hover:text-white rounded border border-transparent hover:border-[#00f3ff]/40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-nav */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 bg-[#02060d] border-b border-[#00f3ff]/20">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('bat')}
              className={`px-3 py-1.5 rounded transition-colors ${
                activeTab === 'bat'
                  ? 'bg-[#00f3ff] text-[#02060d] font-bold'
                  : 'text-cyan-300 hover:text-white bg-[#040d1a] border border-[#00f3ff]/25'
              }`}
            >
              01. APLICATIVO 1-CLIQUE (INICIAR-JARVIS.BAT)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('catalog')}
              className={`px-3 py-1.5 rounded transition-colors ${
                activeTab === 'catalog'
                  ? 'bg-[#00f3ff] text-[#02060d] font-bold'
                  : 'text-cyan-300 hover:text-white bg-[#040d1a] border border-[#00f3ff]/25'
              }`}
            >
              02. MEUS CAMINHOS ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bridge')}
              className={`px-3 py-1.5 rounded transition-colors ${
                activeTab === 'bridge'
                  ? 'bg-[#ff9900] text-[#02060d] font-bold'
                  : 'text-[#ff9900] hover:text-white bg-[#040d1a] border border-[#ff9900]/40'
              }`}
            >
              03. PONTE AVULSA (JARVIS-BRIDGE.JS)
            </button>
          </div>

          <div className="flex items-center gap-2">
            <ShieldCheck
              className={`w-4 h-4 ${
                isNativeWindowsServer || bridgeOnline
                  ? 'text-emerald-400'
                  : 'text-[#ff9900]'
              }`}
            />
            <span className="font-mono text-xs">
              {isNativeWindowsServer
                ? 'SERVIDOR WINDOWS NATIVO'
                : bridgeOnline
                ? 'PONTE 3001 ONLINE'
                : 'SIMULAÇÃO'}
            </span>
            <button
              type="button"
              onClick={onCheckBridge}
              className="px-2.5 py-1 rounded bg-[#00f3ff]/15 hover:bg-[#00f3ff]/30 text-[#00f3ff] font-mono text-xs flex items-center gap-1 border border-[#00f3ff]/30"
            >
              <RefreshCw className="w-3 h-3" />
              <span>VERIFICAR</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto hud-scroll p-6 space-y-5">
          {activeTab === 'bat' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[#02060d] border border-[#00f3ff]/35 space-y-2">
                <div className="font-display text-xs font-bold text-[#00f3ff]">
                  O ARQUIVO INICIAR-JARVIS.BAT JÁ ESTÁ INCLUÍDO NA RAIZ DO PROJETO!
                </div>
                <p className="text-xs text-cyan-100/80 leading-relaxed">
                  Quando você fizer o commit/clone deste repositório para o seu PC Windows, basta dar <strong>2 cliques em Iniciar-Jarvis.bat</strong>. Na 1ª vez ele pede sua chave <code className="font-mono text-[#ff9900]">GEMINI_API_KEY</code> e cria o arquivo <code className="font-mono text-[#00f3ff]">.env</code> local (protegido do GitHub). Em seguida, ele abre o J.A.R.V.I.S. como Janela de Aplicativo com execução nativa total no Windows!
                </p>
                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(iniciarJarvisBat)}
                    className="px-3 py-1.5 rounded bg-[#040d1a] hover:bg-[#00f3ff]/20 border border-[#00f3ff]/40 text-[#00f3ff] font-mono text-xs font-bold flex items-center gap-1.5"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'COPIADO!' : 'COPIAR .BAT'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleDownloadFile('Iniciar-Jarvis.bat', iniciarJarvisBat)
                    }
                    className="px-3.5 py-1.5 rounded bg-[#00f3ff] hover:bg-cyan-300 text-[#02060d] font-mono text-xs font-bold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>BAIXAR INICIAR-JARVIS.BAT</span>
                  </button>
                </div>
              </div>
              <pre className="p-4 rounded-lg bg-[#02060d] border border-[#00f3ff]/25 font-mono text-xs text-cyan-100 overflow-x-auto max-h-64 select-text">
                {iniciarJarvisBat}
              </pre>
            </div>
          ) : activeTab === 'catalog' ? (
            <>
              <form
                onSubmit={handleAddItem}
                className="p-4 rounded-lg bg-[#02060d] border border-[#00f3ff]/30 space-y-3"
              >
                <div className="font-display text-xs font-bold text-[#00f3ff]">
                  ADICIONAR NOVO JOGO, PROGRAMA OU PASTA DO WINDOWS
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-mono text-[10px] text-cyan-300/80 mb-1">
                      NOME DO ALVO
                    </label>
                    <input
                      type="text"
                      required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Ex: Valorant, Premiere, Pasta Cortes"
                      className="w-full rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 text-xs text-white focus:border-[#00f3ff] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block font-mono text-[10px] text-cyan-300/80 mb-1">
                      TIPO DE RECURSO
                    </label>
                    <select
                      value={newCategory}
                      onChange={(e) => {
                        const c = e.target.value as ItemCategory;
                        setNewCategory(c);
                        if (c === 'folder')
                          setNewPath('C:\\Users\\Usuario\\Videos\\NovaPasta');
                        else if (c === 'game')
                          setNewPath('steam://rungameid/730');
                        else setNewPath('C:\\Program Files\\App\\app.exe');
                      }}
                      className="w-full rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 text-xs text-white focus:border-[#00f3ff] focus:outline-none"
                    >
                      <option value="game">Jogo (Steam / Epic / .exe)</option>
                      <option value="app">Programa / Site (.exe / microsoft-edge:)</option>
                      <option value="folder">Pasta do Windows Explorer</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-mono text-[10px] text-cyan-300/80 mb-1">
                      APELIDOS DE VOZ (VÍRGULA)
                    </label>
                    <input
                      type="text"
                      value={newAliases}
                      onChange={(e) => setNewAliases(e.target.value)}
                      placeholder="Ex: valorant, jogo de tiro"
                      className="w-full rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 text-xs text-white focus:border-[#00f3ff] focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    placeholder="Caminho no Windows (ex: C:\Jogos\game.exe ou microsoft-edge:https://www.google.com)"
                    className="flex-1 rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 font-mono text-xs text-white focus:border-[#00f3ff] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded bg-[#00f3ff] hover:bg-cyan-300 text-[#02060d] font-mono text-xs font-bold flex items-center gap-1.5 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>REGISTRAR NO HUD</span>
                  </button>
                </div>
              </form>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded bg-[#02060d] border border-[#00f3ff]/20 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">
                        [{item.category.toUpperCase()}] {item.name}
                      </div>
                      <div className="font-mono text-[10px] text-cyan-400/70 truncate">
                        {item.targetPath}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteItem(item.id)}
                      className="p-1.5 text-cyan-400/60 hover:text-red-400 rounded hover:bg-red-500/10 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-[#02060d] border border-[#ff9900]/40">
                <div className="text-xs text-cyan-100">
                  Caso queira usar esta interface direto pelo navegador da nuvem sem clonar o projeto inteiro, basta rodar apenas o <code className="font-mono text-[#ff9900]">node jarvis-bridge.js</code>.
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(jarvisBridgeJs)}
                    className="px-3 py-1.5 rounded bg-[#040d1a] hover:bg-[#00f3ff]/20 border border-[#00f3ff]/40 text-[#00f3ff] font-mono text-xs font-bold flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>COPIAR BRIDGE</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleDownloadFile('jarvis-bridge.js', jarvisBridgeJs)
                    }
                    className="px-3.5 py-1.5 rounded bg-[#ff9900] hover:bg-amber-400 text-[#02060d] font-mono text-xs font-bold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>BAIXAR JARVIS-BRIDGE.JS</span>
                  </button>
                </div>
              </div>

              <pre className="p-4 rounded-lg bg-[#02060d] border border-[#00f3ff]/25 font-mono text-xs text-cyan-100 overflow-x-auto max-h-64 select-text">
                {jarvisBridgeJs}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
