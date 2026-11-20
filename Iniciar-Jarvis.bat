@echo off
setlocal EnableExtensions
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

REM 2. Instala os pacotes de forma controlada e reproduzivel na primeira execucao
if not exist "node_modules\express" (
    echo [1/3] Primeira execucao detectada! Instalando componentes do J.A.R.V.I.S...
    if exist "package-lock.json" (
        call npm ci --legacy-peer-deps
    ) else (
        call npm install --legacy-peer-deps
    )
    if %errorlevel% neq 0 (
        color 0C
        echo.
        echo [ERRO] Falha ao instalar dependencias do projeto via package.json.
        echo Verifique a sua ligacao a Internet e execute novamente este iniciador.
        pause
        exit /b 1
    )
    echo.
)

REM 3. Configura a chave GEMINI_API_KEY localmente sem risco de injecao de caracteres especiais
if not exist ".env" (
    echo ===============================================================================
    echo [CONFIGURACAO UNICA DE SEGURANCA]
    echo O arquivo .env ainda nao existe neste computador.
    echo Sua chave ficara salva APENAS no seu PC e protegida contra envio ao GitHub.
    echo ===============================================================================
    set "USER_GEMINI_KEY="
    set /p USER_GEMINI_KEY="Cole sua chave GEMINI_API_KEY aqui e aperte ENTER: "
    powershell -NoProfile -Command "$k = [string]$env:USER_GEMINI_KEY; $k = $k.Trim(); $content = 'GEMINI_API_KEY=' + $k + [Environment]::NewLine + 'APP_URL=http://127.0.0.1:3000' + [Environment]::NewLine; [System.IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), $content, [System.Text.UTF8Encoding]::new($false))"
    set "USER_GEMINI_KEY="
    if not exist ".env" (
        color 0C
        echo [ERRO] Nao foi possivel gravar o arquivo .env local.
        pause
        exit /b 1
    )
    echo.
    echo [OK] Chave gravada com seguranca no arquivo .env local!
    echo.
)

REM 4. Encerra APENAS instancias anteriores do proprio J.A.R.V.I.S. (nunca encerra aplicacoes de terceiros)
echo [2/3] Preparando porta local 3000 e iniciando Motor Neural atualizado do J.A.R.V.I.S...
powershell -NoProfile -Command "$cwd = (Get-Location).Path.ToLower(); $pidFile = Join-Path (Get-Location) '.jarvis-server.pid'; if (Test-Path $pidFile) { $savedPid = 0; if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$savedPid) -and $savedPid -gt 4) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $savedPid) -ErrorAction SilentlyContinue; if ($p -and $p.Name -match 'node|tsx') { Stop-Process -Id $savedPid -Force -ErrorAction SilentlyContinue } }; Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($_.Name -match 'node|tsx') -and $_.CommandLine -and $_.CommandLine.ToLower().Contains('server.ts') -and $_.CommandLine.ToLower().Contains($cwd) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
timeout /t 1 /nobreak >nul

REM Gera segredo criptografico efemero de 256 bits (uso unico, TTL 90s, apenas em RAM) para bootstrap seguro
set "JARVIS_BOOTSTRAP_SECRET="
for /f "usebackq delims=" %%B in (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) do set "JARVIS_BOOTSTRAP_SECRET=%%B"
if not defined JARVIS_BOOTSTRAP_SECRET (
    color 0C
    echo [ERRO] Nao foi possivel gerar o segredo efemero de autenticacao do J.A.R.V.I.S.
    pause
    exit /b 1
)

start "JARVIS_CORE_ENGINE" cmd /k "npm run dev"

echo [3/3] Aguardando o servidor ligar em http://127.0.0.1:3000 ...
set /a WAIT_ATTEMPTS=0
:WAIT_LOOP
set /a WAIT_ATTEMPTS+=1
if %WAIT_ATTEMPTS% gtr 30 (
    set "JARVIS_BOOTSTRAP_SECRET="
    color 0C
    echo.
    echo [ERRO] O servidor do J.A.R.V.I.S. nao respondeu apos 60 segundos na porta 3000.
    echo Verifique a janela JARVIS_CORE_ENGINE para detalhes do erro ou conflito de porta.
    pause
    exit /b 1
)
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/jarvis/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
if %errorlevel% neq 0 (
    echo    ... carregando nucleo J.A.R.V.I.S. (%WAIT_ATTEMPTS%/30), aguarde ...
    goto WAIT_LOOP
)

:LAUNCH_EDGE_APP
REM Abre o J.A.R.V.I.S. com perfil isolado em TELA CHEIA REAL (loopback 127.0.0.1) entregando o segredo de uso unico via fragmento URL
start "" msedge --user-data-dir="%LOCALAPPDATA%\JarvisStarkOS_App" "--app=http://127.0.0.1:3000/#jarvis_bootstrap=%JARVIS_BOOTSTRAP_SECRET%" --start-fullscreen --start-maximized
set "JARVIS_BOOTSTRAP_SECRET="

echo.
echo ===============================================================================
echo [ONLINE] J.A.R.V.I.S. conectado e pronto em http://127.0.0.1:3000 !
echo ===============================================================================
timeout /t 2 >nul
exit
