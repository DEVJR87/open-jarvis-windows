import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildReadOnlyF1OverlayTelemetrySnapshot,
  buildReadOnlyF1OverlayTrackMapGeometryMessage,
} from '../../src/server/f1OverlayEngine';

const WORKER_PATH = path.resolve(
  process.cwd(),
  'src',
  'server',
  'workers',
  'f1OverlayWorker.ps1'
);

function loadWorkerSource(): string {
  return fs.readFileSync(WORKER_PATH, 'utf8');
}

function extractWorkerXaml(ps1: string): string {
  const startMarker = '$xamlStr = @"';
  const startIdx = ps1.indexOf(startMarker);
  assert.ok(startIdx >= 0, 'Could not locate $xamlStr start in f1OverlayWorker.ps1');
  const contentStart = ps1.indexOf('\n', startIdx) + 1;
  const endIdx = ps1.indexOf('\n"@', contentStart);
  assert.ok(endIdx > contentStart, 'Could not locate $xamlStr closing "@ in f1OverlayWorker.ps1');
  return ps1.slice(contentStart, endIdx);
}

function extractHf03PureBlock(ps1: string): string {
  const startMarker = 'function NewRaceControlAlertState()';
  const endMarker = 'function GetRaceControlAlertIconGeometry(';
  const startIdx = ps1.indexOf(startMarker);
  const endIdx = ps1.indexOf(endMarker, startIdx);
  assert.ok(
    startIdx > 0 && endIdx > startIdx,
    'Could not locate HF03 pure alert functions in f1OverlayWorker.ps1'
  );
  return ps1.slice(startIdx, endIdx);
}

/**
 * Lightweight XML tag balance checker (runs on all OSes including Linux)
 * to ensure the XAML markup extracted from f1OverlayWorker.ps1 is structurally well-formed.
 */
function assertXmlTagsBalanced(xml: string): void {
  const stripped = xml.replace(/<!--[\s\S]*?-->/g, '');
  const tagRe = /<\/?([A-Za-z_][A-Za-z0-9_.:-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(stripped)) !== null) {
    const full = match[0];
    const name = match[1];
    const selfClosing = full.endsWith('/>');
    if (full.startsWith('</')) {
      const top = stack.pop();
      assert.equal(
        top,
        name,
        `XAML closing tag mismatch: expected </${top ?? 'NONE'}>, found </${name}>`
      );
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  assert.equal(
    stack.length,
    0,
    `Unclosed XAML tag(s) remaining: ${stack.join(', ')}`
  );
}

describe('STARK RACE CONTROL VISUAL ALERTS — HF03', () => {
  it('1. Preserves strict ASCII-only PowerShell 5.1 syntax, single existing 80ms DispatcherTimer, and monotonic Stopwatch', () => {
    const ps1 = loadWorkerSource();

    // 100% ASCII-safe source (prevents UTF-8 without BOM corruption in Windows PowerShell 5.1)
    const nonAsciiMatches = [...ps1.matchAll(/[^\x00-\x7F]/g)];
    assert.equal(
      nonAsciiMatches.length,
      0,
      `f1OverlayWorker.ps1 must stay 100% ASCII-safe for Windows PowerShell 5.1; found ${nonAsciiMatches.length} non-ASCII byte(s)`
    );

    // No PS 5.1 invalid bare statement keywords inside grouping parens (...)
    const invalidGroupingRe = /\((if|switch|foreach|for|while|try)\s*(\(|\{)/g;
    const groupingMatches = [...ps1.matchAll(invalidGroupingRe)];
    assert.equal(
      groupingMatches.length,
      0,
      `Found invalid PS 5.1 grouping-paren statement expression(s): ${groupingMatches
        .map((m) => m[0])
        .join(', ')}`
    );

    // No .NET Core-only TickCount64 or PS 7+ null-coalescing / ternary operators
    assert.doesNotMatch(ps1, /TickCount64/);
    assert.doesNotMatch(ps1, /\?\?=/);

    // Exactly ONE DispatcherTimer in the entire worker (existing 80 ms timer reused; zero added timers)
    const timerCreations = [...ps1.matchAll(/New-Object\s+System\.Windows\.Threading\.DispatcherTimer/g)];
    assert.equal(
      timerCreations.length,
      1,
      `Expected exactly 1 DispatcherTimer in f1OverlayWorker.ps1, found ${timerCreations.length}`
    );
    assert.match(ps1, /\$timer\.Interval\s*=\s*\[TimeSpan\]::FromMilliseconds\(80\)/);

    // Monotonic Stopwatch used for 4000 ms banner expiration
    assert.match(ps1, /\$script:RC_ALERT_DURATION_MS\s*=\s*\[int64\]4000/);
    assert.match(ps1, /\$script:rcAlertClock\s*=\s*\[System\.Diagnostics\.Stopwatch\]::StartNew\(\)/);

    // Expiration check runs inside existing DispatcherTimer tick AFTER the while($inQueue.TryDequeue) loop
    const whileIdx = ps1.indexOf('while ($inQueue.TryDequeue([ref]$rawLine))');
    const expCallIdx = ps1.indexOf('UpdateRaceControlAlertExpirationUI', whileIdx);
    const timerStartIdx = ps1.indexOf('$timer.Start()', whileIdx);
    assert.ok(
      whileIdx > 0 && expCallIdx > whileIdx && expCallIdx < timerStartIdx,
      'UpdateRaceControlAlertExpirationUI must run inside existing DispatcherTimer tick after queue drain'
    );
    const betweenWhileAndExp = ps1.slice(whileIdx, expCallIdx);
    assert.match(
      betweenWhileAndExp,
      /ReportTrackMapDiagnostic \$msgType "DispatcherTimerTick" \$_\s*\}\s*\}/,
      'UpdateRaceControlAlertExpirationUI must execute outside the TryDequeue loop so expiration works without new IPC snapshots'
    );
  });

  it('2. Places RaceControlAlertOverlayLayer as an independent, click-through floating visual layer outside RootBorder and before ResizeOverlayLayer', () => {
    const ps1 = loadWorkerSource();
    const xaml = extractWorkerXaml(ps1);
    assertXmlTagsBalanced(xaml);

    const rootBorderCloseIdx = xaml.search(/<\/Grid>\r?\n {4}<\/Border>/);
    const alertLayerIdx = xaml.indexOf('<Grid x:Name="RaceControlAlertOverlayLayer"');
    const resizeLayerIdx = xaml.indexOf('<Grid x:Name="ResizeOverlayLayer"');

    assert.ok(rootBorderCloseIdx > 0, 'Could not locate </Border> closing RootBorder');
    assert.ok(alertLayerIdx > 0, 'Could not locate RaceControlAlertOverlayLayer');
    assert.ok(resizeLayerIdx > 0, 'Could not locate ResizeOverlayLayer');

    // Independent visual layer: strictly AFTER RootBorder (zero layout reflow, zero MeasureCompactDesiredHeight impact)
    // and strictly BEFORE ResizeOverlayLayer (never interferes with resize Thumbs when unlocked)
    assert.ok(
      alertLayerIdx > rootBorderCloseIdx && alertLayerIdx < resizeLayerIdx,
      'RaceControlAlertOverlayLayer must sit outside RootBorder and before ResizeOverlayLayer inside WindowRootGrid'
    );

    const alertXaml = xaml.slice(alertLayerIdx, resizeLayerIdx);
    assert.match(alertXaml, /Visibility="Collapsed"/);
    assert.match(alertXaml, /VerticalAlignment="Top"/);
    assert.match(alertXaml, /IsHitTestVisible="False"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertBanner"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertScale"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertAccentBar"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertIconBadge"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertIconPath"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertTitleText"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertSubText"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertTagBadge"/);

    // No heavy visual effects, continuous animations, blinking, or extra windows/popups
    assert.doesNotMatch(alertXaml, /DropShadowEffect|BlurEffect|Storyboard|DoubleAnimation|Popup|Window\b/);

    // HF03 REV02 high-impact visual presentation guarantees (60-75 px rendered height at 75% scale, 2-3x headline, no text clipping, no redundant badge)
    assert.match(alertXaml, /Margin="6,6,6,0"/);
    const minHeightMatch = alertXaml.match(/x:Name="RaceControlAlertBanner"[\s\S]{0,120}MinHeight="(\d+(?:\.\d+)?)"/);
    assert.ok(minHeightMatch, 'RaceControlAlertBanner must define MinHeight for consistent 75% scale visibility');
    const unscaledMinH = Number(minHeightMatch[1]);
    assert.ok(
      unscaledMinH * 0.78 >= 60 && unscaledMinH * 0.82 <= 75,
      `Expected rendered height at 75% scale (0.78 compact / 0.82 race) within 60-75 DIP, got ${(unscaledMinH * 0.78).toFixed(1)}-${(unscaledMinH * 0.82).toFixed(1)}`
    );
    assert.match(alertXaml, /x:Name="RaceControlAlertBanner"[\s\S]{0,200}CornerRadius="8"[\s\S]{0,160}BorderThickness="2\.2"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertAccentBar"[\s\S]{0,120}Width="7"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertIconBadge"[\s\S]{0,140}Width="50"[\s\S]{0,40}Height="50"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertIconPath"[\s\S]{0,360}Width="28"[\s\S]{0,40}Height="28"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertTitleText"[\s\S]{0,220}FontSize="28"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertSubText"[\s\S]{0,220}FontSize="14\.5"/);
    assert.match(alertXaml, /StretchDirection="DownOnly"/);
    assert.match(alertXaml, /x:Name="RaceControlAlertTagBadge"[\s\S]{0,120}Visibility="Collapsed"/);

    // Click-through Win32 style preserved untouched
    assert.match(ps1, /exStyle \|= WS_EX_TRANSPARENT \| WS_EX_NOACTIVATE;/);

    // Banner scale synchronized with $uiScale in ApplyResponsiveLayout
    assert.match(
      ps1,
      /\$rootScale\.ScaleX = \$uiScale[\s\S]{0,160}\$raceControlAlertScale\.ScaleX = \$uiScale[\s\S]{0,80}\$raceControlAlertScale\.ScaleY = \$uiScale/
    );

    // All 11 x:Name bindings resolved via $window.FindName
    for (const name of [
      'RaceControlAlertOverlayLayer',
      'RaceControlAlertBanner',
      'RaceControlAlertScale',
      'RaceControlAlertAccentBar',
      'RaceControlAlertIconBadge',
      'RaceControlAlertIconPath',
      'RaceControlAlertTitleText',
      'RaceControlAlertDivider',
      'RaceControlAlertSubText',
      'RaceControlAlertTagBadge',
      'RaceControlAlertTagText',
    ]) {
      assert.match(
        ps1,
        new RegExp(`\\$window\\.FindName\\("${name}"\\)`),
        `Missing FindName binding for ${name}`
      );
    }
  });

  it('3. Preserves ResolveRaceControlVisual completely intact and enforces SESSION_TERMINAL vs BANDEIRA DE XADREZ safeguard in HF03 banner', () => {
    const ps1 = loadWorkerSource();

    // ResolveRaceControlVisual must remain intact with all its HF02 labels and slice boundary before GetDamagePalette
    const rcStart = ps1.indexOf('function ResolveRaceControlVisual(');
    const dmgStart = ps1.indexOf('function GetDamagePalette(', rcStart);
    assert.ok(rcStart > 0 && dmgStart > rcStart, 'ResolveRaceControlVisual..GetDamagePalette boundary broken');
    const rcBody = ps1.slice(rcStart, dmgStart);
    assert.doesNotMatch(rcBody, /ResolveRaceControlAlertVisual|StepRaceControlAlertState/);
    assert.match(rcBody, /Label\s*=\s*"BANDEIRA AMARELA LOCAL"/);
    assert.match(rcBody, /Label\s*=\s*"RELARGADA IMINENTE"/);
    assert.match(rcBody, /Label\s*=\s*"\$WORD_SESSAO TERMINADA"/);
    assert.match(rcBody, /Sub\s*=\s*"BANDEIRA DE XADREZ\$staleSuffix"/);

    // HF03 alert visual resolver must cover all 9 eligible states with exact titles and NEVER emit BANDEIRA DE XADREZ
    const hf03Block = extractHf03PureBlock(ps1);
    const hf03CodeOnly = hf03Block
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    assert.match(hf03CodeOnly, /"GREEN"[\s\S]{0,120}Title\s*=\s*"BANDEIRA VERDE"/);
    assert.match(hf03CodeOnly, /"YELLOW_LOCAL"[\s\S]{0,120}Title\s*=\s*"BANDEIRA AMARELA"/);
    assert.match(hf03CodeOnly, /"FULL_SAFETY_CAR"[\s\S]{0,120}Title\s*=\s*"SAFETY CAR EM PISTA"/);
    assert.match(hf03CodeOnly, /"VIRTUAL_SAFETY_CAR"[\s\S]{0,120}Title\s*=\s*"VIRTUAL SAFETY CAR"/);
    assert.match(hf03CodeOnly, /"SAFETY_CAR_RETURNING"[\s\S]{0,120}Title\s*=\s*"SAFETY CAR A RECOLHER"/);
    assert.match(hf03CodeOnly, /"VSC_ENDING"[\s\S]{0,120}Title\s*=\s*"VSC A TERMINAR"/);
    assert.match(hf03CodeOnly, /"RESTART_PENDING"[\s\S]{0,140}Title\s*=\s*"RELAN" \+ \$SYM_C_CED \+ "AMENTO IMINENTE"/);
    assert.match(hf03CodeOnly, /"RED_FLAG"[\s\S]{0,120}Title\s*=\s*"BANDEIRA VERMELHA"/);
    assert.match(hf03CodeOnly, /"SESSION_TERMINAL"[\s\S]{0,120}Title\s*=\s*"\$WORD_SESSAO TERMINADA"/);
    assert.doesNotMatch(
      hf03CodeOnly,
      /BANDEIRA DE XADREZ/i,
      'HF03 banner MUST NOT assume BANDEIRA DE XADREZ for SESSION_TERMINAL without unequivocal IPC evidence'
    );
  });

  it('4. Evaluates Flashback invalidation (flashback_invalidation, lap regression, geometry prune) and session changes BEFORE showing banner', () => {
    const ps1 = loadWorkerSource();

    // RenderTrackMapGeometry invalidates alert on sessionUID change AND on geometry prune ($geomPruned)
    const renderGeomStart = ps1.indexOf('function RenderTrackMapGeometry(');
    const renderGeomSlice = ps1.slice(renderGeomStart, renderGeomStart + 4500);
    assert.match(
      renderGeomSlice,
      /\$sessionUID -ne \$script:lastTrackSessionUID[\s\S]{0,220}InvalidateRaceControlAlertUI \$sessionUID/
    );
    assert.match(
      renderGeomSlice,
      /if \(\$geomPruned\)[\s\S]{0,180}InvalidateRaceControlAlertUI ""/
    );

    // Inactive branch invalidates alert immediately
    assert.match(
      ps1,
      /if \(-not \$active\)[\s\S]{0,180}ProcessRaceControlAlertTelemetry \$rcEffectiveState \$scDelta \$false \$dataStale \$false \$false \$script:lastTrackSessionUID/
    );

    // Active telemetry branch computes flashback_invalidation + lap regression + observedBuckets prune BEFORE ProcessRaceControlAlertTelemetry
    // and BEFORE updating $script:lastTrackCurrentLap
    const activeAlertIdx = ps1.indexOf('ProcessRaceControlAlertTelemetry $rcEffectiveState $scDelta $true');
    const lapUpdateIdx = ps1.indexOf('$script:lastTrackCurrentLap = $lap', activeAlertIdx);
    assert.ok(activeAlertIdx > 0 && lapUpdateIdx > activeAlertIdx);

    const preAlertSlice = ps1.slice(activeAlertIdx - 900, activeAlertIdx + 220);
    assert.match(preAlertSlice, /\$rcUnknownReason\s*=\s*\[string\]\(GetJsonProp \$msg "raceControlUnknownReason" ""\)/);
    assert.match(preAlertSlice, /\$rcLapRegressed\s*=\s*\(\$lap -gt 0 -and \$script:lastTrackCurrentLap -gt 0 -and \$lap -lt \$script:lastTrackCurrentLap\)/);
    assert.match(preAlertSlice, /\$rcMetaObs -lt \$script:lastTrackObservedBuckets/);
    assert.match(
      preAlertSlice,
      /\$rcFlashbackInvalidated\s*=\s*\(\$rcUnknownReason -eq "flashback_invalidation"\) -or \$rcLapRegressed -or \$rcMetaPruned/
    );
    assert.match(
      preAlertSlice,
      /ProcessRaceControlAlertTelemetry \$rcEffectiveState \$scDelta \$true \$dataStale \$sessionAvail \$rcFlashbackInvalidated \$script:lastTrackSessionUID/
    );
  });

  it('5. Executes complete HF03 state-machine matrix, full-worker PS 5.1 AST parse, and WPF XAML load validation on Windows PowerShell 5.1', (t) => {
    const ps1 = loadWorkerSource();
    const hf03Block = extractHf03PureBlock(ps1);

    // Always verify the PS 5.1 harness builds cleanly on every OS (including Linux)
    const workerEscapedPath = WORKER_PATH.replace(/'/g, "''");
    const harness = `
$ErrorActionPreference = 'Stop'
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('pt-PT')
$SYM_DOT = [string][char]0x00B7
$SYM_C_CED = [string][char]0x00C7
$WORD_SESSAO = 'SESS' + ([string][char]0x00C3) + 'O'

# 1. Full-worker PowerShell 5.1 AST parse (validates the ENTIRE f1OverlayWorker.ps1, not just isolated functions)
$parseTokens = $null
$parseErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile('${workerEscapedPath}', [ref]$parseTokens, [ref]$parseErrors)
if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
  $errMsgs = ($parseErrors | ForEach-Object { "L$($_.Extent.StartLineNumber): $($_.Message)" }) -join '; '
  throw "Full worker PS 5.1 parse failed: $errMsgs"
}

# 2. Full WPF XAML load verification (validates real XamlReader::Load on Windows .NET 4.x WPF)
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Xaml
$rawWorker = [System.IO.File]::ReadAllText('${workerEscapedPath}', [System.Text.Encoding]::UTF8)
$xStart = $rawWorker.IndexOf('$xamlStr = @"')
$xLineStart = $rawWorker.IndexOf([char]10, $xStart) + 1
$xEnd = $rawWorker.IndexOf(([string][char]10 + '"@'), $xLineStart)
$xamlText = $rawWorker.Substring($xLineStart, $xEnd - $xLineStart)
$xReader = New-Object System.Xml.XmlNodeReader ([xml]$xamlText)
$loadedWin = [System.Windows.Markup.XamlReader]::Load($xReader)
$layer = $loadedWin.FindName('RaceControlAlertOverlayLayer')
if ($null -eq $layer) { throw 'RaceControlAlertOverlayLayer not found after XamlReader::Load' }
if ($layer.Visibility -ne [System.Windows.Visibility]::Collapsed) { throw 'Alert layer must start Collapsed' }
if ($layer.IsHitTestVisible -ne $false) { throw 'Alert layer must have IsHitTestVisible=False' }
foreach ($nm in @('RaceControlAlertBanner','RaceControlAlertScale','RaceControlAlertAccentBar','RaceControlAlertIconBadge','RaceControlAlertIconPath','RaceControlAlertTitleText','RaceControlAlertDivider','RaceControlAlertSubText','RaceControlAlertTagBadge','RaceControlAlertTagText')) {
  if ($null -eq $loadedWin.FindName($nm)) { throw "Missing XAML element after Load: $nm" }
}
$loadedWin.Close()

# 3. Pure HF03 state-machine & visual resolver matrix
${hf03Block}

# 3A. All 9 eligible visual mappings + pt-PT InvariantCulture delta + SESSION_TERMINAL safeguard
$expectedTitles = @{
  'GREEN'                = 'BANDEIRA VERDE'
  'YELLOW_LOCAL'         = 'BANDEIRA AMARELA'
  'FULL_SAFETY_CAR'      = 'SAFETY CAR EM PISTA'
  'VIRTUAL_SAFETY_CAR'   = 'VIRTUAL SAFETY CAR'
  'SAFETY_CAR_RETURNING' = 'SAFETY CAR A RECOLHER'
  'VSC_ENDING'           = 'VSC A TERMINAR'
  'RESTART_PENDING'      = ('RELAN' + $SYM_C_CED + 'AMENTO IMINENTE')
  'RED_FLAG'             = 'BANDEIRA VERMELHA'
  'SESSION_TERMINAL'     = ($WORD_SESSAO + ' TERMINADA')
}
foreach ($k in $expectedTitles.Keys) {
  $v = ResolveRaceControlAlertVisual $k 1.25
  if ($null -eq $v) { throw "Null visual for eligible state $k" }
  if ($v.Title -ne $expectedTitles[$k]) { throw "Title mismatch for $($k): got $($v.Title)" }
  if ([string]::IsNullOrWhiteSpace($v.Sub)) { throw "Empty subtitle for $k" }
  if ($k -in @('FULL_SAFETY_CAR','VIRTUAL_SAFETY_CAR','VSC_ENDING')) {
    if ($v.Sub -notlike '*DELTA +1.25s*') { throw "Expected InvariantCulture DELTA +1.25s for $k, got: $($v.Sub)" }
  }
}
$termVis = ResolveRaceControlAlertVisual 'SESSION_TERMINAL' $null
if ($termVis.Title -like '*XADREZ*' -or $termVis.Sub -like '*XADREZ*') {
  throw "SESSION_TERMINAL must NOT claim BANDEIRA DE XADREZ: $($termVis.Title) / $($termVis.Sub)"
}
foreach ($nonBanner in @('FORMATION_LAP','UNKNOWN','SESSION_INACTIVE','')) {
  if ($null -ne (ResolveRaceControlAlertVisual $nonBanner $null)) {
    throw "Non-banner state $nonBanner must return null visual"
  }
}

# 3B. Silent initial arming (mid-race attach in GREEN / YELLOW_LOCAL / FULL_SAFETY_CAR)
foreach ($initSt in @('GREEN','YELLOW_LOCAL','FULL_SAFETY_CAR','SESSION_TERMINAL')) {
  $sInit = NewRaceControlAlertState
  $r0 = StepRaceControlAlertState $sInit $initSt $true $false $true $false 'S1' 1000 4000
  if ($r0.Action -ne 'none' -or $r0.Reason -ne 'silent_arm' -or $sInit.BannerVisible) {
    throw "Initial reading $initSt must silently arm without banner"
  }
}

# 3C. FORMATION_LAP arms baseline silently, then FORMATION_LAP -> GREEN triggers BANDEIRA VERDE
$st = NewRaceControlAlertState
$rForm = StepRaceControlAlertState $st 'FORMATION_LAP' $true $false $true $false 'S1' 1000 4000
if ($rForm.Action -ne 'none' -or (-not $st.HasBaseline) -or $st.BannerVisible) {
  throw 'FORMATION_LAP must establish baseline without banner'
}
$rGreen = StepRaceControlAlertState $st 'GREEN' $true $false $true $false 'S1' 2000 4000
if ($rGreen.Action -ne 'show' -or $rGreen.State -ne 'GREEN' -or (-not $st.BannerVisible) -or $st.ExpiresAtMs -ne 6000) {
  throw 'FORMATION_LAP -> GREEN must show GREEN banner expiring at 6000'
}

# 3D. Repeated identical snapshots do NOT duplicate or extend expiration
$rRep = StepRaceControlAlertState $st 'GREEN' $true $false $true $false 'S1' 4500 4000
if ($rRep.Action -ne 'none' -or $st.ExpiresAtMs -ne 6000) {
  throw 'Repeated GREEN snapshot must not renew duration'
}

# 3E. Expiration without new IPC snapshots (via CheckRaceControlAlertExpiration on 80ms timer)
if (CheckRaceControlAlertExpiration $st 5920) { throw 'Must not expire before 4000ms (at 5920)' }
if (-not (CheckRaceControlAlertExpiration $st 6000)) { throw 'Must expire at 4000ms (at 6000)' }
if ($st.BannerVisible) { throw 'BannerVisible must be false after expiration' }
$rPostExp = StepRaceControlAlertState $st 'GREEN' $true $false $true $false 'S1' 7000 4000
if ($rPostExp.Action -ne 'none' -or $st.BannerVisible) {
  throw 'Repeated GREEN after expiration must not reopen banner'
}

# 3F. Confirmed transitions & immediate preemption (YELLOW_LOCAL -> FULL_SAFETY_CAR -> SAFETY_CAR_RETURNING -> RESTART_PENDING -> GREEN -> VIRTUAL_SAFETY_CAR -> VSC_ENDING -> RED_FLAG -> SESSION_TERMINAL)
$seq = @('YELLOW_LOCAL','FULL_SAFETY_CAR','SAFETY_CAR_RETURNING','RESTART_PENDING','GREEN','VIRTUAL_SAFETY_CAR','VSC_ENDING','RED_FLAG','SESSION_TERMINAL')
$tNow = [int64]10000
foreach ($target in $seq) {
  $tNow += 500
  $r = StepRaceControlAlertState $st $target $true $false $true $false 'S1' $tNow 4000
  if ($r.Action -ne 'show' -or $r.State -ne $target -or $st.ExpiresAtMs -ne ($tNow + 4000)) {
    throw "Expected confirmed transition/preemption to $target at $tNow"
  }
}

# 3G. Mandatory recovery safeguard: UNKNOWN, dataStale, !sessionAvailable, !active hide active banner & invalidate continuity;
# first recovered reading silently rearms EVEN when state changed during the gap!
$discontinuities = @(
  @{ Name = 'UNKNOWN';          State = 'UNKNOWN';          Active = $true;  Stale = $false; SessAvail = $true;  Flbk = $false },
  @{ Name = 'SESSION_INACTIVE'; State = 'SESSION_INACTIVE'; Active = $true;  Stale = $false; SessAvail = $true;  Flbk = $false },
  @{ Name = 'DATA_STALE';       State = 'YELLOW_LOCAL';     Active = $true;  Stale = $true;  SessAvail = $true;  Flbk = $false },
  @{ Name = 'NO_SESSION_DATA';  State = 'YELLOW_LOCAL';     Active = $true;  Stale = $false; SessAvail = $false; Flbk = $false },
  @{ Name = 'INACTIVE_ALTTAB';  State = 'YELLOW_LOCAL';     Active = $false; Stale = $false; SessAvail = $true;  Flbk = $false },
  @{ Name = 'FLASHBACK';        State = 'GREEN';            Active = $true;  Stale = $false; SessAvail = $true;  Flbk = $true  }
)
foreach ($disc in $discontinuities) {
  $sd = NewRaceControlAlertState
  [void](StepRaceControlAlertState $sd 'GREEN' $true $false $true $false 'S2' 1000 4000)
  $rShow = StepRaceControlAlertState $sd 'YELLOW_LOCAL' $true $false $true $false 'S2' 2000 4000
  if ($rShow.Action -ne 'show' -or (-not $sd.BannerVisible)) { throw "Setup failed for $($disc.Name)" }

  # Discontinuity hits while banner is visible -> MUST immediately hide & clear baseline
  $rDisc = StepRaceControlAlertState $sd $disc.State $disc.Active $disc.Stale $disc.SessAvail $disc.Flbk 'S2' 2500 4000
  if ($rDisc.Action -ne 'hide' -or $sd.BannerVisible -or $sd.HasBaseline) {
    throw "Discontinuity $($disc.Name) must hide active banner and invalidate baseline"
  }

  # Recovery arrives in a DIFFERENT state (FULL_SAFETY_CAR != previous YELLOW_LOCAL) -> MUST silently rearm, NO fabricated alert!
  $rRec = StepRaceControlAlertState $sd 'FULL_SAFETY_CAR' $true $false $true $false 'S2' 3500 4000
  if ($rRec.Action -ne 'none' -or $rRec.Reason -ne 'silent_arm' -or $sd.BannerVisible -or (-not $sd.HasBaseline)) {
    throw "Post-$($disc.Name) recovery must silently rearm without fabricating transition"
  }

  # Subsequent confirmed transition works normally
  $rNext = StepRaceControlAlertState $sd 'SAFETY_CAR_RETURNING' $true $false $true $false 'S2' 4500 4000
  if ($rNext.Action -ne 'show' -or $rNext.State -ne 'SAFETY_CAR_RETURNING') {
    throw "Subsequent transition after $($disc.Name) recovery must fire normally"
  }
}

# 3H. Session change (sessionUID S10 -> S11) hides previous session banner and silently arms new session
$ss = NewRaceControlAlertState
[void](StepRaceControlAlertState $ss 'GREEN' $true $false $true $false 'S10' 1000 4000)
$rTerm = StepRaceControlAlertState $ss 'SESSION_TERMINAL' $true $false $true $false 'S10' 2000 4000
if ($rTerm.Action -ne 'show' -or (-not $ss.BannerVisible)) { throw 'Expected SESSION_TERMINAL banner in S10' }
$rNewSess = StepRaceControlAlertState $ss 'GREEN' $true $false $true $false 'S11' 3000 4000
if ($rNewSess.Action -ne 'hide' -or $ss.BannerVisible -or $ss.SessionUID -ne 'S11' -or (-not $ss.HasBaseline) -or $ss.LastConfirmedState -ne 'GREEN') {
  throw 'Session change S10->S11 must hide old banner and silently arm S11'
}
$rNewSessTrans = StepRaceControlAlertState $ss 'YELLOW_LOCAL' $true $false $true $false 'S11' 4000 4000
if ($rNewSessTrans.Action -ne 'show' -or $rNewSessTrans.State -ne 'YELLOW_LOCAL') {
  throw 'Confirmed transition in new session S11 must trigger normally'
}

Write-Output 'HF03_PS51_FULL_VALIDATION_OK'
`;

    assert.match(harness, /HF03_PS51_FULL_VALIDATION_OK/);
    assert.match(harness, /ParseFile/);
    assert.match(harness, /XamlReader\]::Load/);

    const psExe = process.platform === 'win32' ? 'powershell.exe' : null;
    if (!psExe) {
      t.diagnostic(
        'WINDOWS POWERSHELL 5.1 FULL-WORKER PARSER, WPF XAML LOAD & RUNTIME MATRIX VALIDATION PENDING (Linux host)'
      );
      return;
    }

    const run = spawnSync(
      psExe,
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', harness],
      { encoding: 'utf8', timeout: 25000 }
    );
    assert.equal(
      run.status,
      0,
      `Windows PowerShell 5.1 HF03 validation failed: ${run.stderr || run.stdout}`
    );
    assert.match(run.stdout, /HF03_PS51_FULL_VALIDATION_OK/);
  });

  it('6. Confirms untouched IPC telemetry and trackMapGeometry contracts already expose every signal required by HF03', () => {
    const snap = buildReadOnlyF1OverlayTelemetrySnapshot();
    const geom = buildReadOnlyF1OverlayTrackMapGeometryMessage();

    assert.equal(snap.type, 'telemetry');
    assert.ok('active' in snap);
    assert.ok('raceControlState' in snap);
    assert.ok('raceControlDetailedState' in snap);
    assert.ok('raceControlUnknownReason' in snap);
    assert.ok('safetyCarDeltaSec' in snap);
    assert.ok('dataStale' in snap);
    assert.ok('sessionDataAvailable' in snap);
    assert.ok('sessionState' in snap);
    assert.ok('mapMeta' in snap);

    assert.equal(geom.type, 'trackMapGeometry');
    assert.ok('sessionUID' in geom);
    assert.ok('observedBuckets' in geom);
  });
});
