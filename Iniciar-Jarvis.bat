@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title JuniorDev® // J.A.R.V.I.S. LAUNCHER
color 0B
echo ============================================================================
echo      ██╗██╗   ██╗███╗   ██╗██╗ ██████╗ ██████╗ ██████╗ ███████╗██╗   ██╗
echo      ██║██║   ██║████╗  ██║██║██╔═══██╗██╔══██╗██╔══██╗██╔════╝██║   ██║
echo      ██║██║   ██║██╔██╗ ██║██║██║   ██║██████╔╝██║  ██║█████╗  ██║   ██║
echo ██   ██║██║   ██║██║╚██╗██║██║██║   ██║██╔══██╗██║  ██║██╔══╝  ╚██╗ ██╔╝
echo ╚█████╔╝╚██████╔╝██║ ╚████║██║╚██████╔╝██║  ██║██████╔╝███████╗ ╚████╔╝ 
echo  ╚════╝  ╚═════╝ ╚═╝  ╚═══╝╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═════╝ ╚══════╝  ╚═══╝  
echo ============================================================================
echo    JuniorDev® // J.A.R.V.I.S. - INICIADOR DE APLICATIVO WINDOWS
echo    © 2026 JuniorDev® - Todos os direitos reservados.
echo    Pasta do Projeto: %CD%
echo ============================================================================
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

if "%DEPS_CHECK_CODE%"=="0" (
    set "DEPS_CHECK_CODE="
    echo [DIAG] DEPS_VERIFIED
    goto DEPS_STEP_DONE
)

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

:DEPS_STEP_DONE

REM 3. Valida, sincroniza com o cofre persistente do utilizador e configura a chave GEMINI_API_KEY localmente com entrada oculta e preservacao integral do .env
set "JARVIS_ENV_SCRIPT=const fs=require('fs'),path=require('path'),crypto=require('crypto'),mode=process.argv[1]||'check',envPath=path.join(process.cwd(),'.env'),phs=['SUA_CHAVE_AQUI','MY_GEMINI_API_KEY','YOUR_GEMINI_API_KEY','YOUR_API_KEY','COLE_SUA_CHAVE_AQUI','INSIRA_SUA_CHAVE_AQUI','GEMINI_API_KEY','API_KEY_HERE','PLACEHOLDER','CHANGE_ME'],x=(c)=>process.exit(c),ex=(p)=>fs.existsSync(p);function clean(r){let s=String(r||'').trim();return(s[0]==='\x22'&&s.endsWith('\x22'))||(s[0]==='\x27'&&s.endsWith('\x27'))?s.slice(1,-1).trim():s}function cls(r){const v=clean(r);return!v?'EMPTY':phs.includes(v.toUpperCase())?'PLACEHOLDER':(v.length<16||/[\s\r\n\t\x22\x27\x00-\x1f\x7f]/.test(v)||/^(?:APP_URL|VITE_|https?:\/\/)/i.test(v)||!/^[A-Za-z0-9._-]+$/.test(v))?'MALFORMED':'VALID'}function ext(t){let f=false,last='';for(const l of String(t||'').replace(/^\uFEFF/,'').split(/\r?\n/)){const tr=l.trim();if(!tr||tr[0]==='#')continue;const m=l.match(/^[ \t]*(?:export[ \t]+)?GEMINI_API_KEY[ \t]*=(.*)$/);if(m){f=true;let r=m[1].trim();if(r[0]!=='\x22'&&r[0]!=='\x27'){const c=r.indexOf(' #');if(c!==-1)r=r.slice(0,c).trim()}last=r}}return{found:f,val:last}}function fSt(p){if(!ex(p))return{st:'MISSING',raw:'',buf:null};try{const s=fs.lstatSync(p);if(s.isSymbolicLink()||!s.isFile())return{st:'UNREADABLE',raw:'',buf:null};const buf=fs.readFileSync(p),raw=buf.toString('utf8'),k=ext(raw);return{st:k.found?cls(k.val):'EMPTY',raw,buf}}catch(e){return{st:'UNREADABLE',raw:'',buf:null}}}function rVlt(){const la=String(process.env.LOCALAPPDATA||'').trim();if(!la||!path.isAbsolute(la)||la.startsWith('\\\\')||la.startsWith('//')||la.includes('..')||/[\x00-\x1f]/.test(la))return{ok:false};const n=la.replace(/\//g,'\\').toLowerCase();if(n.includes('\\users\\public')||n.endsWith('\\public')||n.includes('\\windows\\')||n.includes('\\program files')||n.includes('\\programdata'))return{ok:false};try{if(!ex(la))return{ok:false};const sl=fs.lstatSync(la);if(sl.isSymbolicLink()||!sl.isDirectory())return{ok:false};const b=path.join(la,'OpenJarvisWindows'),c=path.join(b,'config'),k=path.join(b,'backups');for(const d of[b,c,k]){if(!ex(d))fs.mkdirSync(d,{recursive:true});const s=fs.lstatSync(d);if(s.isSymbolicLink()||!s.isDirectory())return{ok:false}}const vp=path.join(c,'.env');if(ex(vp)){const vs=fs.lstatSync(vp);if(vs.isSymbolicLink()||!vs.isFile())return{ok:false}}return{ok:true,vp,bakDir:k}}catch(e){return{ok:false}}}function sBak(dir,tag,buf){if(!buf||!buf.length)return true;const h=crypto.createHash('sha256').update(buf).digest('hex').slice(0,8);try{for(const f of fs.readdirSync(dir)){if(f.endsWith('-'+h)){const fp=path.join(dir,f);if(ex(fp)&&fs.readFileSync(fp).equals(buf))return true}}}catch(e){}const bp=path.join(dir,'.env.'+tag+'-'+Date.now()+'-'+h),tmp=bp+'.tmp-'+process.pid;try{fs.writeFileSync(tmp,buf,{mode:0o600});if(!fs.readFileSync(tmp).equals(buf))throw 1;fs.renameSync(tmp,bp);return fs.readFileSync(bp).equals(buf)}catch(e){try{if(ex(tmp))fs.unlinkSync(tmp)}catch(z){}return false}}function aWrt(t,txt){const k=ext(txt);if(!k.found||cls(k.val)!=='VALID')return false;const buf=Buffer.from(txt,'utf8'),tmp=path.join(path.dirname(t),'.env.tmp-'+process.pid+'-'+Date.now()+'-'+crypto.randomBytes(4).toString('hex'));try{if(ex(t)&&fs.lstatSync(t).isSymbolicLink())return false;fs.writeFileSync(tmp,buf,{mode:0o600});if(!fs.readFileSync(tmp).equals(buf))throw 1;fs.renameSync(tmp,t);const d=fs.readFileSync(t);if(!d.equals(buf))throw 1;const p=ext(d.toString('utf8'));if(!p.found||cls(p.val)!=='VALID')throw 1;return true}catch(e){try{if(ex(tmp))fs.unlinkSync(tmp)}catch(z){}return false}}function isPh(k,rhs){let v=clean(rhs);if(rhs[0]!=='\x22'&&rhs[0]!=='\x27'){const c=rhs.indexOf(' #');if(c!==-1)v=clean(rhs.slice(0,c).trim())}return!v?true:k==='GEMINI_API_KEY'?cls(v)!=='VALID':phs.includes(v.toUpperCase())}function mrg(vTxt,lTxt){if(!lTxt||!lTxt.trim())return vTxt;const vMap=new Map(),vOrd=[];for(const l of String(vTxt||'').replace(/^\uFEFF/,'').split(/\r?\n/)){const tr=l.trim();if(!tr||tr[0]==='#')continue;const m=l.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/);if(m){if(!vMap.has(m[1]))vOrd.push(m[1]);vMap.set(m[1],{raw:l,rhs:m[2].trim()})}}const bom=lTxt.charCodeAt(0)===0xFEFF,body=bom?lTxt.slice(1):lTxt,eol=body.includes('\r\n')?'\r\n':(body.includes('\n')?'\n':'\r\n'),lines=body.split(/\r?\n/);if(lines.length&&lines[lines.length-1]==='')lines.pop();const seen=new Set(),out=[];for(const l of lines){const tr=l.trim();if(!tr||tr[0]==='#'){out.push(l);continue}const m=l.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/);if(!m){out.push(l);continue}const k=m[1],rhs=m[2].trim();if(k==='GEMINI_API_KEY'){if(!seen.has(k)){seen.add(k);out.push(vMap.has(k)?vMap.get(k).raw:l)}continue}seen.add(k);out.push((isPh(k,rhs)&&vMap.has(k)&&!isPh(k,vMap.get(k).rhs))?vMap.get(k).raw:l)}if(!seen.has('GEMINI_API_KEY')&&vMap.has('GEMINI_API_KEY')){seen.add('GEMINI_API_KEY');out.unshift(vMap.get('GEMINI_API_KEY').raw)}for(const k of vOrd)if(!seen.has(k)){seen.add(k);out.push(vMap.get(k).raw)}return(bom?'\uFEFF':'')+out.join(eol)+eol}if(mode==='check'){const loc=fSt(envPath),v=rVlt(),vlt=v.ok?fSt(v.vp):{st:'UNAVAIL',raw:'',buf:null};if(loc.st==='VALID'){if(!v.ok)x(10);if(vlt.st!=='VALID')x(aWrt(v.vp,loc.raw)?0:10);if(loc.buf.equals(vlt.buf))x(0);let lm=0,vm=0;try{lm=fs.statSync(envPath).mtimeMs;vm=fs.statSync(v.vp).mtimeMs}catch(e){}if(lm>=vm){if(!sBak(v.bakDir,'vault-conflict',vlt.buf)||!aWrt(v.vp,loc.raw))x(10)}else{if(!sBak(v.bakDir,'local-older-conflict',loc.buf))x(10)}x(0)}if(v.ok&&vlt.st==='VALID'){if(loc.st==='MISSING')x(aWrt(envPath,vlt.raw)?20:25);if(loc.buf&&loc.buf.length&&!sBak(v.bakDir,'local-pre-merge',loc.buf))x(25);const m=mrg(vlt.raw,loc.raw);if(!aWrt(envPath,m)){if(loc.buf)try{fs.writeFileSync(envPath,loc.buf)}catch(z){}x(25)}if(!Buffer.from(m,'utf8').equals(vlt.buf)&&sBak(v.bakDir,'vault-pre-merge',vlt.buf))aWrt(v.vp,m);x(20)}x(loc.st==='MISSING'?2:loc.st==='EMPTY'?3:loc.st==='PLACEHOLDER'?4:5)}if(mode==='apply'){let inp='';try{inp=fs.readFileSync(0,'utf8')}catch(e){x(11)}const cl=clean(String(inp||'').trim().replace(/^[ \t]*(?:export[ \t]+)?(?:VITE_)?(?:GEMINI|GOOGLE)_API_KEY[ \t]*=[ \t]*/i,'')),st=cls(cl);if(st==='EMPTY')x(11);if(st==='PLACEHOLDER')x(12);if(st==='MALFORMED')x(13);const loc=fSt(envPath),v=rVlt();if(loc.st==='VALID')x(0);if(loc.buf&&loc.raw.length&&v.ok&&!sBak(v.bakDir,'local-pre-apply',loc.buf))x(14);const def='GEMINI_API_KEY='+cl+'\r\nAPP_URL=http://127.0.0.1:3000\r\n',nt=(loc.buf&&loc.raw.length)?mrg(def,loc.raw):def;if(!aWrt(envPath,nt)){if(loc.buf)try{fs.writeFileSync(envPath,loc.buf)}catch(z){}x(14)}if(!v.ok)x(10);const vlt=fSt(v.vp);if(vlt.buf&&vlt.buf.length&&!vlt.buf.equals(Buffer.from(nt,'utf8'))&&!sBak(v.bakDir,'vault-pre-apply',vlt.buf))x(10);if(!aWrt(v.vp,nt))x(10);x(0)}"
set "ENV_CHECK_CODE=0"
node -e "eval(process.env.JARVIS_ENV_SCRIPT)" check >nul 2>nul
set "ENV_CHECK_CODE=%errorlevel%"

if "%ENV_CHECK_CODE%"=="0" (
    set "JARVIS_ENV_SCRIPT="
    set "ENV_CHECK_CODE="
    echo [DIAG] ENV_KEY_VALID
    goto ENV_STEP_DONE
)

if "%ENV_CHECK_CODE%"=="10" (
    set "JARVIS_ENV_SCRIPT="
    set "ENV_CHECK_CODE="
    echo [DIAG] ENV_KEY_VALID
    echo [AVISO] Cofre persistente do utilizador indisponivel; o Jarvis continuara a usar o arquivo .env local ^(codigo=WARN_VAULT_UNAVAILABLE^).
    goto ENV_STEP_DONE
)

if "%ENV_CHECK_CODE%"=="20" (
    set "JARVIS_ENV_SCRIPT="
    set "ENV_CHECK_CODE="
    echo [DIAG] ENV_RESTORED_FROM_VAULT
    echo [DIAG] ENV_KEY_VALID
    goto ENV_STEP_DONE
)

if "%ENV_CHECK_CODE%"=="25" (
    set "JARVIS_ENV_SCRIPT="
    set "ENV_CHECK_CODE="
    color 0C
    echo.
    echo [ERRO] Falha ao restaurar ou fazer backup seguro do arquivo .env a partir do cofre persistente ^(codigo=ERR_ENV_VAULT_RESTORE_FAILED^).
    echo Verifique o espaco em disco e as permissoes da pasta antes de tentar novamente.
    pause
    exit /b 1
)

echo ===============================================================================
echo [CONFIGURACAO SEGURA DE CREDENCIAIS - GEMINI_API_KEY]
if "%ENV_CHECK_CODE%"=="2" echo O arquivo .env ainda nao existe nesta pasta nem no cofre do utilizador.
if "%ENV_CHECK_CODE%"=="3" echo A variavel GEMINI_API_KEY esta ausente ou vazia no arquivo .env.
if "%ENV_CHECK_CODE%"=="4" echo Foi detetada uma chave de exemplo ^(placeholder^) no arquivo .env.
if "%ENV_CHECK_CODE%"=="5" echo O valor atual de GEMINI_API_KEY no arquivo .env requer configuracao valida.
echo A sua chave sera lida em modo oculto ^(sem exibir os caracteres no terminal^)
echo e gravada apenas no seu PC ^(pasta atual e cofre local do utilizador^), preservando o .env.
echo ===============================================================================
set "ENV_CHECK_CODE="

set "ENV_APPLY_CODE=0"
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $max=5; for($a=1; $a -le $max; $a++){ $sec=$null; try{ $sec=Read-Host -Prompt 'Cole sua chave GEMINI_API_KEY aqui (entrada oculta) e aperte ENTER' -AsSecureString }catch{ exit 15 }; if($null -eq $sec){ exit 15 }; $bstr=[IntPtr]::Zero; $plain=''; try{ $bstr=[System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec); $plain=[System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) }finally{ if($bstr -ne [IntPtr]::Zero){ [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }; $sec.Dispose() }; $psi=New-Object System.Diagnostics.ProcessStartInfo; $psi.FileName='node'; $psi.Arguments='-e \"eval(process.env.JARVIS_ENV_SCRIPT)\" apply'; $psi.UseShellExecute=$false; $psi.RedirectStandardInput=$true; $psi.CreateNoWindow=$false; $proc=[System.Diagnostics.Process]::Start($psi); $sw=New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream,(New-Object System.Text.UTF8Encoding($false))); $sw.Write([string]$plain); $sw.Flush(); $sw.Close(); $plain=$null; $proc.WaitForExit(); $c=[int]$proc.ExitCode; if($c -eq 0 -or $c -eq 10){ exit $c }; if($c -eq 11){ Write-Host '[AVISO] A chave GEMINI_API_KEY nao pode ficar em branco. Tente novamente.' -ForegroundColor Yellow }elseif($c -eq 12){ Write-Host '[AVISO] Chave de exemplo (placeholder) detetada. Introduza uma chave real.' -ForegroundColor Yellow }elseif($c -eq 13){ Write-Host '[AVISO] Formato de chave invalido (minimo 16 caracteres validos, sem espacos). Tente novamente.' -ForegroundColor Yellow }elseif($c -eq 14){ exit 14 }else{ exit $c } }; exit 15"
set "ENV_APPLY_CODE=%errorlevel%"
set "JARVIS_ENV_SCRIPT="

if "%ENV_APPLY_CODE%"=="0" (
    set "ENV_APPLY_CODE="
    echo.
    echo [DIAG] ENV_KEY_CONFIGURED
    echo [OK] Chave validada e gravada com seguranca no arquivo .env local e no cofre persistente!
    echo.
    goto ENV_STEP_DONE
)

if "%ENV_APPLY_CODE%"=="10" (
    set "ENV_APPLY_CODE="
    echo.
    echo [DIAG] ENV_KEY_CONFIGURED
    echo [AVISO] Chave validada e gravada no arquivo .env local, mas nao foi possivel sincronizar o cofre persistente ^(codigo=WARN_VAULT_UNAVAILABLE^).
    echo.
    goto ENV_STEP_DONE
)

color 0C
echo.
if "%ENV_APPLY_CODE%"=="14" (
    echo [ERRO] Nao foi possivel gravar ou validar o arquivo .env local ^(codigo=ERR_ENV_WRITE_FAILED^).
) else (
    echo [ERRO] Configuracao da chave GEMINI_API_KEY nao concluida ^(codigo=ERR_ENV_KEY_SETUP_FAILED^).
)
set "ENV_APPLY_CODE="
pause
exit /b 1

:ENV_STEP_DONE

REM 4. Regista bootId anterior (se existir) e encerra APENAS instancias anteriores do proprio J.A.R.V.I.S. (nunca processos desconhecidos)
echo [2/3] Preparando porta local 3000 e iniciando Motor Neural atualizado do J.A.R.V.I.S...
set "PREV_BOOT_ID="
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "try { [System.Net.WebRequest]::DefaultWebProxy = $null; $r = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/jarvis/health' -TimeoutSec 2; if ($r -and $r.bootId) { Write-Output ([string]$r.bootId) } } catch {}"`) do set "PREV_BOOT_ID=%%I"

powershell -NoProfile -Command "$cwd = (Get-Location).Path.TrimEnd('\').ToLower(); $pidFile = Join-Path (Get-Location) '.jarvis-server.pid'; $allProcs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue); $byPid = @{}; foreach ($pr in $allProcs) { if ($pr -and $pr.ProcessId) { $byPid[[int]$pr.ProcessId] = $pr } }; $protectedPids = New-Object 'System.Collections.Generic.HashSet[int]'; [void]$protectedPids.Add(0); [void]$protectedPids.Add(4); $walk = [int]$PID; for ($d = 0; $d -lt 12; $d++) { if ($walk -le 4) { break }; [void]$protectedPids.Add($walk); if ($byPid.ContainsKey($walk) -and $byPid[$walk].ParentProcessId) { $walk = [int]$byPid[$walk].ParentProcessId } else { break } }; $verifiedNodePids = New-Object 'System.Collections.Generic.HashSet[int]'; $deadSavedPid = 0; if (Test-Path -LiteralPath $pidFile) { $savedPid = 0; $rawPid = try { (Get-Content -LiteralPath $pidFile -Raw -ErrorAction Stop).Trim() } catch { '' }; if ([int]::TryParse($rawPid, [ref]$savedPid) -and $savedPid -gt 4 -and (-not $protectedPids.Contains($savedPid))) { if ($byPid.ContainsKey($savedPid)) { $sp = $byPid[$savedPid]; $spCmd = if ($sp.CommandLine) { [string]$sp.CommandLine.Replace('/', '\').ToLower() } else { '' }; if (($sp.Name -match '^(node|tsx)(\.exe)?$') -and $spCmd.Contains('server.ts') -and $spCmd.Contains($cwd)) { [void]$verifiedNodePids.Add($savedPid) } } else { $deadSavedPid = $savedPid } }; Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue }; foreach ($pr in $allProcs) { $id = [int]$pr.ProcessId; if ($id -le 4 -or $protectedPids.Contains($id)) { continue }; $cLine = if ($pr.CommandLine) { [string]$pr.CommandLine.Replace('/', '\').ToLower() } else { '' }; if (($pr.Name -match '^(node|tsx)(\.exe)?$') -and $cLine.Contains('server.ts') -and $cLine.Contains($cwd)) { [void]$verifiedNodePids.Add($id) } }; $verifiedCmdPids = New-Object 'System.Collections.Generic.HashSet[int]'; foreach ($nPid in @($verifiedNodePids)) { $currId = [int]$nPid; for ($d = 0; $d -lt 6; $d++) { if (-not $byPid.ContainsKey($currId)) { break }; $parentId = [int]$byPid[$currId].ParentProcessId; if ($parentId -le 4 -or $protectedPids.Contains($parentId) -or (-not $byPid.ContainsKey($parentId))) { break }; $parentProc = $byPid[$parentId]; $pCmd = if ($parentProc.CommandLine) { [string]$parentProc.CommandLine.Replace('/', '\').ToLower() } else { '' }; if (($parentProc.Name -match '^(node|tsx)(\.exe)?$') -and ($pCmd.Contains('npm') -or $pCmd.Contains('tsx') -or $pCmd.Contains('server.ts')) -and ($pCmd.Contains($cwd) -or $pCmd.Contains('run dev') -or $pCmd.Contains('server.ts'))) { [void]$verifiedNodePids.Add($parentId); $currId = $parentId } elseif (($parentProc.Name -match '^cmd(\.exe)?$') -and ($pCmd.Contains('npm run dev') -or ($pCmd.Contains('tsx') -and $pCmd.Contains('server.ts')))) { [void]$verifiedCmdPids.Add($parentId); $currId = $parentId } else { break } } }; $verifiedChildPids = New-Object 'System.Collections.Generic.HashSet[int]'; foreach ($pr in $allProcs) { $id = [int]$pr.ProcessId; $ppId = [int]$pr.ParentProcessId; if ($id -le 4 -or $protectedPids.Contains($id) -or $verifiedNodePids.Contains($id)) { continue }; if ($verifiedNodePids.Contains($ppId) -or ($deadSavedPid -gt 4 -and $ppId -eq $deadSavedPid)) { $kCmd = if ($pr.CommandLine) { [string]$pr.CommandLine.ToLower() } else { '' }; if (($pr.Name -match '^(powershell|pwsh)(\.exe)?$') -and $kCmd.Contains('-encodedcommand') -and $kCmd.Contains('-windowstyle')) { [void]$verifiedChildPids.Add($id) } } }; foreach ($cPid in @($verifiedChildPids)) { Stop-Process -Id $cPid -Force -ErrorAction SilentlyContinue }; foreach ($nPid in @($verifiedNodePids)) { try { $gp = Get-Process -Id $nPid -ErrorAction SilentlyContinue; if ($gp -and $gp.MainWindowHandle -ne 0) { [void]$gp.CloseMainWindow(); Start-Sleep -Milliseconds 250 } } catch {}; Stop-Process -Id $nPid -Force -ErrorAction SilentlyContinue }; foreach ($cmdPid in @($verifiedCmdPids)) { try { $gp = Get-Process -Id $cmdPid -ErrorAction SilentlyContinue; if ($gp -and $gp.MainWindowHandle -ne 0) { [void]$gp.CloseMainWindow(); Start-Sleep -Milliseconds 200 } } catch {}; Stop-Process -Id $cmdPid -Force -ErrorAction SilentlyContinue }; foreach ($pr in $allProcs) { $id = [int]$pr.ProcessId; if ($id -le 4 -or $protectedPids.Contains($id)) { continue }; if ($pr.Name -match '^msedge(\.exe)?$') { $eCmd = if ($pr.CommandLine) { [string]$pr.CommandLine.Replace('/', '\').ToLower() } else { '' }; if ($eCmd -and $eCmd.Contains('jarvisstarkos_app') -and $eCmd.Contains('--user-data-dir=') -and ($eCmd.Contains('127.0.0.1:3000') -or (-not $eCmd.Contains('--type=')))) { try { $egp = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($egp -and $egp.MainWindowHandle -ne 0) { [void]$egp.CloseMainWindow(); Start-Sleep -Milliseconds 350 } } catch {}; Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } } }" >nul 2>nul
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

REM Inicia o servidor minimizado com cmd /c (B4-DEF-01: fecha automaticamente a consola quando o servidor termina, mantendo o servidor ativo na Opcao B)
start "JARVIS_CORE_ENGINE" /min cmd /c "npm run dev"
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
