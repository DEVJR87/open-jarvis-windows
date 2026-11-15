@echo off
chcp 65001 >nul
cd /d "%~dp0"
title STARK INDUSTRIES OS // J.A.R.V.I.S. LAUNCHER (PT-BR)
color 0B

echo ===============================================================================
echo    STARK INDUSTRIES OS // J.A.R.V.I.S. - INICIADOR DE APLICATIVO WINDOWS
echo    Pasta do Projeto: %CD%
echo ===============================================================================
echo.

REM 1. Verifica se o Node.js esta instalado
where node >nul 2>nul
if %errorlevel% neq 0 (
    color 0C
    echo [ERRO] O Node.js nao foi encontrado no seu Windows!
    echo Baixe e instale gratuitamente a versao LTS em: https://nodejs.org
    pause
    exit /b 1
)

REM 2. Instala os pacotes automaticamente na primeira execucao
if not exist "node_modules\express" (
    echo [1/3] Primeira execucao detectada! Instalando componentes do J.A.R.V.I.S...
    call npm install --legacy-peer-deps
    if %errorlevel% neq 0 (
        echo.
        echo [AVISO] Tentando instalacao compativel com registro publico NPM...
        call npm install express dotenv cors tsx vite @vitejs/plugin-react @tailwindcss/vite tailwindcss lucide-react motion react react-dom @google/genai --legacy-peer-deps
    )
    echo.
)

REM 3. Configura a chave GEMINI_API_KEY localmente sem expor no GitHub
if not exist ".env" (
    echo ===============================================================================
    echo [CONFIGURACAO UNICA DE SEGURANCA]
    echo O arquivo .env ainda nao existe neste computador.
    echo Sua chave ficara salva APENAS no seu PC e protegida contra envio ao GitHub.
    echo ===============================================================================
    set /p USER_GEMINI_KEY="Cole sua chave GEMINI_API_KEY aqui e aperte ENTER: "
    echo GEMINI_API_KEY=%USER_GEMINI_KEY%> .env
    echo APP_URL=http://localhost:3000>> .env
    echo.
    echo [OK] Chave gravada com seguranca no arquivo .env local!
    echo.
)

REM 4. Limpa qualquer processo antigo preso nas portas 3000 ou 24678 para carregar sempre o codigo mais recente sem erro EADDRINUSE
echo [2/3] Preparando porta 3000 e iniciando Motor Neural atualizado do J.A.R.V.I.S...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 3000,24678 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 4 } | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" >nul 2>nul
timeout /t 1 /nobreak >nul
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
REM Abre o J.A.R.V.I.S. com perfil isolado em TELA CHEIA REAL (sem abas, mesmo com o Edge ja aberto)
start "" msedge --user-data-dir="%LOCALAPPDATA%\JarvisStarkOS_App" --app=http://localhost:3000 --start-fullscreen --start-maximized

echo.
echo ===============================================================================
echo [ONLINE] J.A.R.V.I.S. conectado e pronto!
echo ===============================================================================
timeout /t 2 >nul
exit
