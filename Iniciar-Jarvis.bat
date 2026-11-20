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
echo [DIAG] INIT_START

REM 1. Verifica se o Node.js (versao compativel >= 22.12.0) e o npm estao instalados e operacionais
where node >nul 2>nul
if %errorlevel% neq 0 (
    color 0C
    echo [ERRO] O Node.js nao foi encontrado no seu Windows! ^(codigo=ERR_NODE_NOT_FOUND^)
    echo Versao necessaria: Node.js v22.12.0 LTS ou superior.
    echo Baixe e instale gratuitamente o instalador oficial em: https://nodejs.org
    pause
    exit /b 1
)

set "DETECTED_NODE_VER="
for /f "usebackq delims=" %%V in (`node -p "process.versions && process.versions.node ? process.versions.node : ''" 2^>nul`) do set "DETECTED_NODE_VER=%%V"
if "%DETECTED_NODE_VER%"=="" (
    color 0C
    echo [ERRO] O executavel do Node.js foi localizado, mas nao respondeu corretamente! ^(codigo=ERR_NODE_NOT_OPERATIONAL^)
    echo Reinstale a versao LTS oficial ^(v22.12.0 ou superior^) em: https://nodejs.org
    pause
    exit /b 1
)

node -e "const v=(process.versions&&process.versions.node||'').split('.').map(Number);const ok=v.length>=3&&!v.some(isNaN)&&(v[0]>22||(v[0]===22&&v[1]>=12));process.exit(ok?0:2);" >nul 2>nul
if %errorlevel% neq 0 (
    color 0C
    echo [ERRO] Versao do Node.js incompativel com os motores do J.A.R.V.I.S.! ^(codigo=ERR_NODE_VERSION_UNSUPPORTED^)
    echo Versao encontrada neste PC : v%DETECTED_NODE_VER%
    echo Versao minima necessaria   : v22.12.0 LTS ou superior ^(exigida por @google/genai e Vite 8^)
    echo Atualize o Node.js atraves do instalador oficial em: https://nodejs.org
    set "DETECTED_NODE_VER="
    pause
    exit /b 1
)

where npm >nul 2>nul
if %errorlevel% neq 0 (
    set "DETECTED_NODE_VER="
    color 0C
    echo [ERRO] O gestor de pacotes npm nao foi encontrado no seu Windows! ^(codigo=ERR_NPM_NOT_FOUND^)
    echo O npm e instalado juntamente com o Node.js oficial.
    echo Reinstale o Node.js LTS ^(v22.12.0 ou superior^) em: https://nodejs.org
    pause
    exit /b 1
)

set "DETECTED_NPM_VER="
for /f "usebackq delims=" %%N in (`call npm -v 2^>nul`) do set "DETECTED_NPM_VER=%%N"
if "%DETECTED_NPM_VER%"=="" (
    set "DETECTED_NODE_VER="
    color 0C
    echo [ERRO] O comando npm foi encontrado, mas nao esta operacional! ^(codigo=ERR_NPM_NOT_OPERATIONAL^)
    echo Reinstale o Node.js LTS ^(v22.12.0 ou superior^) em: https://nodejs.org
    pause
    exit /b 1
)
echo [DIAG] RUNTIME_VERIFIED ^(node=v%DETECTED_NODE_VER% ^| npm=v%DETECTED_NPM_VER%^)
set "DETECTED_NODE_VER="
set "DETECTED_NPM_VER="

REM 2. Verifica a integridade das dependencias criticas e do marcador verificavel associado ao package.json
set "DEPS_CHECK_CODE=0"
node -e "const fs=require('fs'),path=require('path'),crypto=require('crypto'),mode=process.argv[1]||'check',root=process.cwd(),marker=path.join(root,'node_modules','.jarvis-deps-ok');try{const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')),deps=Object.assign({},pkg.dependencies||{},pkg.devDependencies||{}),keys=Object.keys(deps).sort(),hash=crypto.createHash('sha256').update(JSON.stringify(keys.map(k=>[k,deps[k]]))).digest('hex'),crit=['node_modules/express/package.json','node_modules/express/index.js','node_modules/tsx/package.json','node_modules/tsx/dist/cli.mjs','node_modules/vite/package.json','node_modules/vite/bin/vite.js','node_modules/@google/genai/package.json','node_modules/@vitejs/plugin-react/package.json','node_modules/@tailwindcss/vite/package.json','node_modules/dotenv/package.json','node_modules/react/package.json','node_modules/react-dom/package.json','node_modules/lucide-react/package.json','node_modules/tailwindcss/package.json','node_modules/typescript/package.json'];for(const f of crit){if(!fs.existsSync(path.join(root,f))){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}}for(const k of keys){const p=path.join(root,'node_modules',k,'package.json');if(!fs.existsSync(p)){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}const j=JSON.parse(fs.readFileSync(p,'utf8'));if(!j||!j.version){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}}for(const m of ['express','dotenv','@google/genai','vite','tsx','react','react-dom']){require.resolve(m,{paths:[root]})}if(mode==='write'){fs.writeFileSync(marker,JSON.stringify({pkgHash:hash,nodeVersion:process.versions.node,verifiedAt:new Date().toISOString()})+'\n','utf8');process.exit(0)}if(!fs.existsSync(marker))process.exit(2);const mData=JSON.parse(fs.readFileSync(marker,'utf8'));if(!mData||mData.pkgHash!==hash){try{fs.unlinkSync(marker)}catch(e){}process.exit(4)}process.exit(0)}catch(e){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(err){}process.exit(3)}" check >nul 2>nul
set "DEPS_CHECK_CODE=%errorlevel%"

if "%DEPS_CHECK_CODE%" neq "0" (
    if "%DEPS_CHECK_CODE%"=="4" (
        echo [1/3] Alteracao detetada no package.json! Atualizando componentes do J.A.R.V.I.S...
    ) else if "%DEPS_CHECK_CODE%"=="3" (
        echo [1/3] Dependencias ausentes ou instalacao anterior incompleta detetada! Instalando componentes do J.A.R.V.I.S...
    ) else (
        echo [1/3] Validacao inicial de pacotes necessaria! Sincronizando componentes do J.A.R.V.I.S...
    )
    set "DEPS_CHECK_CODE="
    if exist "package-lock.json" (
        call npm ci --legacy-peer-deps
    ) else (
        call npm install --legacy-peer-deps
    )
    if %errorlevel% neq 0 (
        if exist "node_modules\.jarvis-deps-ok" del /f /q "node_modules\.jarvis-deps-ok" >nul 2>nul
        color 0C
        echo.
        echo [ERRO] Falha ao instalar dependencias do projeto via package.json ^(codigo=ERR_NPM_INSTALL_FAILED^).
        echo Verifique a sua ligacao a Internet e execute novamente este iniciador.
        pause
        exit /b 1
    )
    node -e "const fs=require('fs'),path=require('path'),crypto=require('crypto'),mode=process.argv[1]||'check',root=process.cwd(),marker=path.join(root,'node_modules','.jarvis-deps-ok');try{const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')),deps=Object.assign({},pkg.dependencies||{},pkg.devDependencies||{}),keys=Object.keys(deps).sort(),hash=crypto.createHash('sha256').update(JSON.stringify(keys.map(k=>[k,deps[k]]))).digest('hex'),crit=['node_modules/express/package.json','node_modules/express/index.js','node_modules/tsx/package.json','node_modules/tsx/dist/cli.mjs','node_modules/vite/package.json','node_modules/vite/bin/vite.js','node_modules/@google/genai/package.json','node_modules/@vitejs/plugin-react/package.json','node_modules/@tailwindcss/vite/package.json','node_modules/dotenv/package.json','node_modules/react/package.json','node_modules/react-dom/package.json','node_modules/lucide-react/package.json','node_modules/tailwindcss/package.json','node_modules/typescript/package.json'];for(const f of crit){if(!fs.existsSync(path.join(root,f))){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}}for(const k of keys){const p=path.join(root,'node_modules',k,'package.json');if(!fs.existsSync(p)){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}const j=JSON.parse(fs.readFileSync(p,'utf8'));if(!j||!j.version){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(e){}process.exit(3)}}for(const m of ['express','dotenv','@google/genai','vite','tsx','react','react-dom']){require.resolve(m,{paths:[root]})}if(mode==='write'){fs.writeFileSync(marker,JSON.stringify({pkgHash:hash,nodeVersion:process.versions.node,verifiedAt:new Date().toISOString()})+'\n','utf8');process.exit(0)}if(!fs.existsSync(marker))process.exit(2);const mData=JSON.parse(fs.readFileSync(marker,'utf8'));if(!mData||mData.pkgHash!==hash){try{fs.unlinkSync(marker)}catch(e){}process.exit(4)}process.exit(0)}catch(e){if(fs.existsSync(marker))try{fs.unlinkSync(marker)}catch(err){}process.exit(3)}" write >nul 2>nul
    if %errorlevel% neq 0 (
        if exist "node_modules\.jarvis-deps-ok" del /f /q "node_modules\.jarvis-deps-ok" >nul 2>nul
        color 0C
        echo.
        echo [ERRO] A instalacao terminou, mas faltam pacotes criticos em node_modules ^(codigo=ERR_DEPS_INCOMPLETE_POST_INSTALL^).
        echo Verifique o espaco em disco ou permissoes da pasta e execute novamente este iniciador.
        pause
        exit /b 1
    )
    echo [DIAG] DEPS_VERIFIED_AND_MARKED
    echo.
) else (
    set "DEPS_CHECK_CODE="
    echo [DIAG] DEPS_VERIFIED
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
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "try { [System.Net.WebRequest]::DefaultWebProxy = $null; $r = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/jarvis/health' -TimeoutSec 2; if ($r -and $r.bootId) { Write-Output ([string]$r.bootId) } } catch {}"`) do set "PREV_BOOT_ID=%%I"

powershell -NoProfile -Command "$cwd = (Get-Location).Path.ToLower(); $pidFile = Join-Path (Get-Location) '.jarvis-server.pid'; if (Test-Path $pidFile) { $savedPid = 0; if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$savedPid) -and $savedPid -gt 4) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $savedPid) -ErrorAction SilentlyContinue; if ($p -and $p.Name -match 'node|tsx') { Stop-Process -Id $savedPid -Force -ErrorAction SilentlyContinue } }; Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($_.Name -match 'node|tsx') -and $_.CommandLine -and $_.CommandLine.ToLower().Contains('server.ts') -and $_.CommandLine.ToLower().Contains($cwd) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
timeout /t 2 /nobreak >nul

REM Verifica se a porta 3000 ficou livre sem encerrar processos desconhecidos (erro seguro em caso de conflito)
powershell -NoProfile -Command "$tcp = New-Object System.Net.Sockets.TcpClient; try { $ar = $tcp.BeginConnect('127.0.0.1', 3000, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(500, $false) -and $tcp.Connected) { $tcp.EndConnect($ar); exit 2 } else { exit 0 } } catch { exit 0 } finally { $tcp.Dispose() }" >nul 2>nul
if %errorlevel% neq 0 (
    set "PREV_BOOT_ID="
    color 0C
    echo.
    echo [ERRO] A porta local 3000 ja esta a ser utilizada por outro processo ou outra instancia ^(codigo=ERR_PORT_3000_BUSY^).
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
    echo [ERRO] Nao foi possivel gerar ou validar o segredo efemero de autenticacao do J.A.R.V.I.S. ^(codigo=ERR_BOOTSTRAP_SECRET_GEN^).
    pause
    exit /b 1
)

REM Inicia o servidor minimizado para manter a janela principal do iniciador visivel durante todo o arranque
start "JARVIS_CORE_ENGINE" /min cmd /k "npm run dev"
echo [DIAG] SERVER_STARTED

echo [3/3] Aguardando o novo servidor autenticado ligar em http://127.0.0.1:3000 ...
set /a WAIT_ATTEMPTS=0
set "LAST_HEALTH_CODE=12"
set "HEALTH_VERIFIED_PRINTED=0"
:WAIT_LOOP
set /a WAIT_ATTEMPTS+=1
if %WAIT_ATTEMPTS% gtr 30 (
    set "JARVIS_BOOTSTRAP_SECRET="
    set "PREV_BOOT_ID="
    color 0C
    echo.
    if "%LAST_HEALTH_CODE%"=="10" (
        echo [ERRO] O servidor respondeu em /api/jarvis/health com novo bootId, mas bootstrapReady permaneceu falso apos 60s ^(codigo=ERR_BOOTSTRAP_NOT_READY^).
    ) else if "%LAST_HEALTH_CODE%"=="11" (
        echo [ERRO] A porta 3000 respondeu com o mesmo bootId da instancia anterior apos 60s ^(codigo=ERR_STALE_BOOT_ID^).
    ) else (
        echo [ERRO] O novo servidor do J.A.R.V.I.S. nao respondeu em http://127.0.0.1:3000/api/jarvis/health apos 60s ^(codigo=ERR_HEALTH_TIMEOUT^).
    )
    echo Verifique a janela minimizada JARVIS_CORE_ENGINE na barra de tarefas para detalhes.
    pause
    exit /b 1
)
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "try { [System.Net.WebRequest]::DefaultWebProxy = $null; $r = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/jarvis/health' -TimeoutSec 2; $prev = [string]$env:PREV_BOOT_ID; if (-not $r -or ($r.ok -ne $true) -or (-not $r.bootId)) { exit 12 }; if ([string]$r.bootId -eq $prev) { exit 11 }; if ($r.bootstrapReady -ne $true) { exit 10 }; exit 0 } catch { exit 12 }" >nul 2>nul
set "LAST_HEALTH_CODE=%errorlevel%"
if "%LAST_HEALTH_CODE%"=="10" (
    if "%HEALTH_VERIFIED_PRINTED%"=="0" (
        echo [DIAG] HEALTH_VERIFIED
        set "HEALTH_VERIFIED_PRINTED=1"
    )
)
if "%LAST_HEALTH_CODE%" neq "0" (
    echo    ... carregando nucleo J.A.R.V.I.S. ^(%WAIT_ATTEMPTS%/30 ^| estado=%LAST_HEALTH_CODE%^), aguarde ...
    goto WAIT_LOOP
)
if "%HEALTH_VERIFIED_PRINTED%"=="0" (
    echo [DIAG] HEALTH_VERIFIED
    set "HEALTH_VERIFIED_PRINTED=1"
)
echo [DIAG] BOOTSTRAP_READY

:LAUNCH_EDGE_APP
REM Troca o segredo principal (apenas em RAM/loopback, sem proxy) por um ticket de lancamento separado (uso unico, TTL 30s)
REM e abre explicitamente o executavel msedge.exe via Start-Process em PowerShell 5.1 sem expor segredos nem tickets
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; Write-Host '[DIAG] TICKET_REQUESTED'; $secret=[string]$env:JARVIS_BOOTSTRAP_SECRET; $env:JARVIS_BOOTSTRAP_SECRET=$null; if($secret -notmatch '^[a-f0-9]{64}$'){$secret=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_INVALID_BOOTSTRAP_SECRET_IN_MEMORY)'; exit 21}; [System.Net.WebRequest]::DefaultWebProxy=$null; $payload=ConvertTo-Json @{bootstrapToken=$secret} -Compress; $secret=$null; $bytes=[System.Text.Encoding]::UTF8.GetBytes($payload); $payload=$null; $sc=0; $raw=''; try{$req=[System.Net.HttpWebRequest]::Create('http://127.0.0.1:3000/api/jarvis/session/launch-ticket'); $req.Method='POST'; $req.Proxy=$null; $req.Timeout=5000; $req.ReadWriteTimeout=5000; $req.ContentType='application/json; charset=utf-8'; $req.Accept='application/json'; $req.KeepAlive=$false; $req.ContentLength=$bytes.Length; $st=$req.GetRequestStream(); $st.Write($bytes,0,$bytes.Length); $st.Close(); $bytes=$null; $rs=[System.Net.HttpWebResponse]$req.GetResponse(); $sc=[int]$rs.StatusCode; $rd=New-Object System.IO.StreamReader($rs.GetResponseStream(),[System.Text.Encoding]::UTF8); $raw=$rd.ReadToEnd(); $rd.Close(); $rs.Close()}catch [System.Net.WebException]{$bytes=$null; $hc=0; if($_.Exception.Response){try{$hc=[int]([System.Net.HttpWebResponse]$_.Exception.Response).StatusCode; $_.Exception.Response.Close()}catch{}}; if($hc -gt 0){Write-Host ('[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_HTTP_'+$hc+')'); exit 22}else{Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_NETWORK_UNREACHABLE)'; exit 23}}catch{$bytes=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_REQUEST_EXCEPTION)'; exit 23}; if($sc -ne 200 -or [string]::IsNullOrWhiteSpace($raw)){$raw=$null; Write-Host ('[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_UNEXPECTED_STATUS_'+$sc+')'); exit 22}; $data=$null; try{$data=ConvertFrom-Json $raw}catch{$raw=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_INVALID_JSON)'; exit 24}; $raw=$null; if(-not $data -or ($data.ok -ne $true) -or ([string]$data.ticket -notmatch '^[a-f0-9]{64}$')){$data=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_TICKET_FORMAT_INVALID)'; exit 24}; $ticket=[string]$data.ticket; $data=$null; Write-Host '[DIAG] TICKET_RECEIVED'; $cands=New-Object System.Collections.Generic.List[string]; $pf86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)'); $pf64=[Environment]::GetEnvironmentVariable('ProgramFiles'); $la=[Environment]::GetEnvironmentVariable('LOCALAPPDATA'); if(-not $la){$la=[Environment]::GetFolderPath('LocalApplicationData')}; if($pf86){$cands.Add((Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe'))}; if($pf64){$cands.Add((Join-Path $pf64 'Microsoft\Edge\Application\msedge.exe'))}; if($la){$cands.Add((Join-Path $la 'Microsoft\Edge\Application\msedge.exe'))}; foreach($rp in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe')){try{if(Test-Path -LiteralPath $rp){$rv=(Get-Item -LiteralPath $rp -ErrorAction Stop).GetValue(''); if($rv){$cands.Add([string]$rv.Trim([char]34))}}}catch{}}; $ce=Get-Command 'msedge.exe' -ErrorAction SilentlyContinue; if($ce -and $ce.Source){$cands.Add([string]$ce.Source)}; $edgePath=$null; foreach($c in $cands){if($c -and (Test-Path -LiteralPath $c -PathType Leaf)){$edgePath=$c; break}}; Write-Host '[DIAG] EDGE_LAUNCH_ATTEMPTED'; if(-not $edgePath){$ticket=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_EDGE_EXECUTABLE_NOT_FOUND)'; exit 31}; $q=[char]34; $pDir=Join-Path $la 'JarvisStarkOS_App'; $aProf='--user-data-dir='+$q+$pDir+$q; $aApp='--app='+$q+'http://127.0.0.1:3000/api/jarvis/session/launch?ticket='+$ticket+$q; $ticket=$null; $eArgs=@($aProf,$aApp,'--start-fullscreen','--start-maximized'); $aApp=$null; try{$pr=Start-Process -FilePath $edgePath -ArgumentList $eArgs -PassThru -ErrorAction Stop; $eArgs=$null; if(-not $pr -or -not $pr.Id){Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_EDGE_START_NO_PID)'; exit 32}; Write-Host ('[DIAG] EDGE_LAUNCH_RESULT: PROCESS_DISPATCHED (PID='+$pr.Id+')'); exit 0}catch{$eArgs=$null; Write-Host '[DIAG] EDGE_LAUNCH_RESULT: FAILED (code=ERR_EDGE_START_PROCESS_FAILED)'; exit 33}"
set "LAUNCH_EXIT_CODE=%errorlevel%"
set "JARVIS_BOOTSTRAP_SECRET="
set "PREV_BOOT_ID="

if "%LAUNCH_EXIT_CODE%" neq "0" (
    color 0C
    echo.
    echo [ERRO] Falha durante a emissao do ticket ou abertura do Microsoft Edge ^(codigo=%LAUNCH_EXIT_CODE%^).
    if "%LAUNCH_EXIT_CODE%"=="21" echo [DETALHE] Segredo de bootstrap em memoria ausente ou invalido ^(ERR_INVALID_BOOTSTRAP_SECRET_IN_MEMORY^).
    if "%LAUNCH_EXIT_CODE%"=="22" echo [DETALHE] O servidor recusou o pedido de ticket em /api/jarvis/session/launch-ticket ^(ERR_TICKET_HTTP^).
    if "%LAUNCH_EXIT_CODE%"=="23" echo [DETALHE] Falha de ligacao loopback a 127.0.0.1:3000 ao pedir o ticket ^(ERR_TICKET_NETWORK^).
    if "%LAUNCH_EXIT_CODE%"=="24" echo [DETALHE] Resposta JSON ou formato do ticket invalido ^(ERR_TICKET_FORMAT^).
    if "%LAUNCH_EXIT_CODE%"=="31" echo [DETALHE] Executavel msedge.exe nao encontrado no Windows ^(ERR_EDGE_EXECUTABLE_NOT_FOUND^).
    if "%LAUNCH_EXIT_CODE%"=="32" echo [DETALHE] Start-Process nao devolveu um identificador de processo para o Microsoft Edge ^(ERR_EDGE_START_NO_PID^).
    if "%LAUNCH_EXIT_CODE%"=="33" echo [DETALHE] Excecao ao iniciar msedge.exe via Start-Process ^(ERR_EDGE_START_PROCESS_FAILED^).
    echo Verifique tambem a janela JARVIS_CORE_ENGINE para eventuais mensagens adicionais.
    pause
    exit /b %LAUNCH_EXIT_CODE%
)

echo.
echo ===============================================================================
echo [ONLINE] Processo Microsoft Edge iniciado para http://127.0.0.1:3000 !
echo [NOTA DE AUDITORIA] O PID devolvido por Start-Process confirma apenas o disparo
echo do executavel msedge.exe; a navegacao e autenticacao efetiva do HUD devem ser
echo confirmadas visual e funcionalmente no Windows 11.
echo ===============================================================================
timeout /t 4 >nul
exit /b 0
