@echo off
chcp 65001 >nul
title STARK INDUSTRIES OS // J.A.R.V.I.S. LAUNCHER (PT-BR)
color 0B

echo ===============================================================================
echo    STARK INDUSTRIES OS // J.A.R.V.I.S. - INICIADOR DE APLICATIVO WINDOWS
echo    Modo Ultra-Leve (Otimizado para Gameplay e Lives no OBS Studio)
echo ===============================================================================
echo.

REM 1. Verifica se o Node.js esta instalado
where node >nul 2>nul
if %errorlevel% neq 0 (
    color 0C
    echo [ERRO] O Node.js nao foi encontrado no seu Windows!
    echo Baixe e instale gratuitamente em: https://nodejs.org
    pause
    exit /b 1
)

REM 2. Instala os pacotes automaticamente na primeira execucao
if not exist "node_modules\" (
    echo [1/3] Primeira execucao detectada! Instalando componentes do J.A.R.V.I.S...
    call npm install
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

echo [2/3] Iniciando Motor Neural e Ponte Nativa do Windows na porta 3000...
start "JARVIS_CORE_ENGINE" /min cmd /c "npm run dev"

echo [3/3] Aguardando 3 segundos para abrir a Janela Holografica dedicada...
timeout /t 3 /nobreak >nul

REM Abre o J.A.R.V.I.S. em modo Janela de Aplicativo Dedicado (sem barra de navegador)
start "" msedge --app=http://localhost:3000 --window-size=1440,860

echo.
echo ===============================================================================
echo [ONLINE] J.A.R.V.I.S. iniciado com sucesso!
echo O servidor esta rodando minimizado na barra de tarefas.
echo ===============================================================================
timeout /t 2 >nul
exit
