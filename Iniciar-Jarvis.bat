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

REM 4. Regista bootId anterior (se existir) e encerra APENAS instancias anteriores do proprio J.A.R.V.I.S. (nunca processos desconhecidos)
echo [2/3] Preparando porta local 3000 e iniciando Motor Neural atualizado do J.A.R.V.I.S...
set "PREV_BOOT_ID="
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/jarvis/health' -UseBasicParsing -TimeoutSec 2; if ($r -and $r.bootId) { Write-Output ([string]$r.bootId) } } catch {}"`) do set "PREV_BOOT_ID=%%I"

powershell -NoProfile -Command "$cwd = (Get-Location).Path.ToLower(); $pidFile = Join-Path (Get-Location) '.jarvis-server.pid'; if (Test-Path $pidFile) { $savedPid = 0; if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$savedPid) -and $savedPid -gt 4) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $savedPid) -ErrorAction SilentlyContinue; if ($p -and $p.Name -match 'node|tsx') { Stop-Process -Id $savedPid -Force -ErrorAction SilentlyContinue } }; Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($_.Name -match 'node|tsx') -and $_.CommandLine -and $_.CommandLine.ToLower().Contains('server.ts') -and $_.CommandLine.ToLower().Contains($cwd) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
timeout /t 2 /nobreak >nul

REM Verifica se a porta 3000 ficou livre sem encerrar processos desconhecidos (erro seguro em caso de conflito)
powershell -NoProfile -Command "$tcp = New-Object System.Net.Sockets.TcpClient; try { $ar = $tcp.BeginConnect('127.0.0.1', 3000, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(500, $false) -and $tcp.Connected) { $tcp.EndConnect($ar); exit 2 } else { exit 0 } } catch { exit 0 } finally { $tcp.Dispose() }" >nul 2>nul
if %errorlevel% neq 0 (
    set "PREV_BOOT_ID="
    color 0C
    echo.
    echo [ERRO] A porta local 3000 ja esta a ser utilizada por outro processo ou outra instancia.
    echo Por seguranca, o iniciador nunca encerra processos desconhecidos automaticamente.
    echo Feche a outra aplicacao ou janela antiga do servidor na porta 3000 e execute novamente.
    pause
    exit /b 1
)

REM Gera e valida segredo criptografico efemero de 256 bits (uso unico, apenas em RAM) para bootstrap seguro
set "JARVIS_BOOTSTRAP_SECRET="
for /f "usebackq delims=" %%B in (`node -p "require('crypto').randomBytes(32).toString('hex')"`) do set "JARVIS_BOOTSTRAP_SECRET=%%B"
powershell -NoProfile -Command "if ([string]$env:JARVIS_BOOTSTRAP_SECRET -match '^[a-f0-9]{64}$') { exit 0 } else { exit 1 }" >nul 2>nul
if %errorlevel% neq 0 (
    set "JARVIS_BOOTSTRAP_SECRET="
    set "PREV_BOOT_ID="
    color 0C
    echo [ERRO] Nao foi possivel gerar ou validar o segredo efemero de autenticacao do J.A.R.V.I.S.
    pause
    exit /b 1
)

start "JARVIS_CORE_ENGINE" cmd /k "npm run dev"

echo [3/3] Aguardando o novo servidor autenticado ligar em http://127.0.0.1:3000 ...
set /a WAIT_ATTEMPTS=0
:WAIT_LOOP
set /a WAIT_ATTEMPTS+=1
if %WAIT_ATTEMPTS% gtr 30 (
    set "JARVIS_BOOTSTRAP_SECRET="
    set "PREV_BOOT_ID="
    color 0C
    echo.
    echo [ERRO] O novo servidor do J.A.R.V.I.S. nao respondeu com bootstrap pronto apos 60 segundos na porta 3000.
    echo Verifique a janela JARVIS_CORE_ENGINE para detalhes do erro ou conflito de porta.
    pause
    exit /b 1
)
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/jarvis/health' -UseBasicParsing -TimeoutSec 2; $prev = [string]$env:PREV_BOOT_ID; if ($r -and $r.ok -eq $true -and $r.bootId -and ($r.bootId -ne $prev) -and $r.bootstrapReady -eq $true) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
if %errorlevel% neq 0 (
    echo    ... carregando nucleo J.A.R.V.I.S. (%WAIT_ATTEMPTS%/30), aguarde ...
    goto WAIT_LOOP
)

:LAUNCH_EDGE_APP
REM Troca o segredo principal (apenas em RAM/loopback) por um ticket de lancamento separado (uso unico, TTL 30s)
REM Assim o segredo principal JARVIS_BOOTSTRAP_SECRET NUNCA aparece em URLs nem na linha de comandos do Edge
set "JARVIS_LAUNCH_TICKET="
for /f "usebackq delims=" %%T in (`node -e "const http=require('http');const b=JSON.stringify({bootstrapToken:process.env.JARVIS_BOOTSTRAP_SECRET});const q=http.request({host:'127.0.0.1',port:3000,path:'/api/jarvis/session/launch-ticket',method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(b)}},function(r){let d='';r.on('data',function(c){d+=c});r.on('end',function(){try{const j=JSON.parse(d);if(r.statusCode===200)if(j.ok)if(j.ticket)process.stdout.write(String(j.ticket))}catch(e){}})});q.on('error',function(){});q.write(b);q.end();"`) do set "JARVIS_LAUNCH_TICKET=%%T"
set "JARVIS_BOOTSTRAP_SECRET="

node -e "if(!/^[a-f0-9]{64}$/.test(String(process.env.JARVIS_LAUNCH_TICKET)))process.exit(1)" >nul 2>nul
if %errorlevel% neq 0 (
    set "JARVIS_LAUNCH_TICKET="
    set "PREV_BOOT_ID="
    color 0C
    echo.
    echo [ERRO] Nao foi possivel emitir o ticket efemero de lancamento do J.A.R.V.I.S.
    echo Verifique a janela JARVIS_CORE_ENGINE para detalhes.
    pause
    exit /b 1
)

REM Abre o J.A.R.V.I.S. com perfil isolado em TELA CHEIA REAL usando apenas o ticket de lancamento separado (uso unico, 30s)
start "" msedge --user-data-dir="%LOCALAPPDATA%\JarvisStarkOS_App" --app="http://127.0.0.1:3000/api/jarvis/session/launch?ticket=%JARVIS_LAUNCH_TICKET%" --start-fullscreen --start-maximized
set "JARVIS_LAUNCH_TICKET="
set "PREV_BOOT_ID="

echo.
echo ===============================================================================
echo [ONLINE] J.A.R.V.I.S. conectado e pronto em http://127.0.0.1:3000 !
echo ===============================================================================
timeout /t 2 >nul
exit
