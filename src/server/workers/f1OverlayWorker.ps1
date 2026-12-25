param(
  [int]$ParentPid = 0
)

$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = [System.Text.Encoding]::UTF8
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

# Simbolos Unicode gerados via [char] (100% ASCII-safe para Windows PowerShell 5.1 sem depender de BOM)
$SYM_DOT = [string][char]0x00B7       # middle dot
$SYM_DEG = [string][char]0x00B0       # degree symbol
$SYM_EMDASH = [string][char]0x2014    # em dash
$SYM_A_ACUTE = [string][char]0x00C1   # A acute
$SYM_A_TILDE = [string][char]0x00C3   # A tilde
$SYM_C_CED = [string][char]0x00C7     # C cedilla
$SYM_E_ACUTE = [string][char]0x00C9   # E acute
$SYM_E_CIRC = [string][char]0x00CA    # E circumflex
$SYM_I_ACUTE = [string][char]0x00CD   # I acute
$SYM_O_ACUTE = [string][char]0x00D3   # O acute
$SYM_O_TILDE = [string][char]0x00D5   # O tilde
$SYM_U_ACUTE = [string][char]0x00DA   # U acute
$INV_CULTURE = [System.Globalization.CultureInfo]::InvariantCulture

$WORD_RADIO = "R" + $SYM_A_ACUTE + "DIO"
$WORD_CRITICO = "CR" + $SYM_I_ACUTE + "TICO"
$WORD_ATENCAO = "ATEN" + $SYM_C_CED + $SYM_A_TILDE + "O"
$WORD_INDISPONIVEL = "INDISPON" + $SYM_I_ACUTE + "VEL"
$WORD_MEDIO = "M" + $SYM_E_ACUTE + "DIO"
$WORD_SAUDAVEL = "SAUD" + $SYM_A_ACUTE + "VEL"
$WORD_SESSAO = "SESS" + $SYM_A_TILDE + "O"
$WORD_FORMACAO = "FORMA" + $SYM_C_CED + $SYM_A_TILDE + "O"
$WORD_CONSTRUCAO = "CONSTRU" + $SYM_C_CED + $SYM_A_TILDE + "O"
$WORD_COMBUSTIVEL = "COMBUST" + $SYM_I_ACUTE + "VEL"
$WORD_SAIDA = "SA" + $SYM_I_ACUTE + "DA"
$WORD_TRAVOES = "TRAV" + $SYM_O_TILDE + "ES"
$WORD_NUCLEO = "N" + $SYM_U_ACUTE + "CLEO"
$WORD_DIAGNOSTICO = "DIAGN" + $SYM_O_ACUTE + "STICO"
$WORD_MAX = "M" + $SYM_A_ACUTE + "X"
$WORD_LIDER = "L" + $SYM_I_ACUTE + "DER"
$WORD_ATRAS = "ATR" + $SYM_A_ACUTE + "S"
$WORD_INSTRUCOES = "INSTRU" + $SYM_C_CED + $SYM_O_TILDE + "ES"
$WORD_INSTRUCOES_LO = "instru" + ([string][char]0x00E7) + ([string][char]0x00F5) + "es"
$WORD_DISPONIVEL = "DISPON" + $SYM_I_ACUTE + "VEL"

try {
  Add-Type -AssemblyName PresentationFramework
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName WindowsBase
  Add-Type -AssemblyName System.Xaml
  try { Add-Type -AssemblyName System.Web.Extensions } catch {}
} catch {
  $msg = $_.Exception.Message -replace '[\r\n]+', ' '
  [Console]::Out.WriteLine("ERR:WPF_ASSEMBLY_LOAD_FAILED:$msg")
  [Console]::Out.Flush()
  exit 11
}

$win32Code = @"
using System;
using System.Runtime.InteropServices;

public static class StarkF1OverlayWin32 {
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_TRANSPARENT = 0x00000020;
  public const int WS_EX_TOOLWINDOW = 0x00000080;
  public const int WS_EX_TOPMOST = 0x00000008;
  public const int WS_EX_LAYERED = 0x00080000;
  public const int WS_EX_NOACTIVATE = 0x08000000;

  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  public const uint SWP_NOSIZE = 0x0001;
  public const uint SWP_NOMOVE = 0x0002;
  public const uint SWP_NOACTIVATE = 0x0010;
  public const uint SWP_FRAMECHANGED = 0x0020;

  [DllImport("user32.dll", EntryPoint = "GetWindowLong", SetLastError = true)]
  private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
  private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLong", SetLastError = true)]
  private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);

  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
  private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  public static int GetExStyle(IntPtr hwnd) {
    if (IntPtr.Size == 8) {
      return (int)GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64();
    }
    return GetWindowLong32(hwnd, GWL_EXSTYLE);
  }

  public static void SetExStyle(IntPtr hwnd, int exStyle) {
    if (IntPtr.Size == 8) {
      SetWindowLongPtr64(hwnd, GWL_EXSTYLE, new IntPtr(exStyle));
    } else {
      SetWindowLong32(hwnd, GWL_EXSTYLE, exStyle);
    }
  }

  public static void ApplyOverlayStyle(IntPtr hwnd, bool clickThrough) {
    if (hwnd == IntPtr.Zero) return;
    int exStyle = GetExStyle(hwnd);
    exStyle |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
    if (clickThrough) {
      // Modo bloqueado / corrida: 100% click-through e sem roubar foco ao F1 25
      exStyle |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
    } else {
      // Modo edicao / movimentacao livre: remove TRANSPARENT e NOACTIVATE para permitir DragMove e Thumbs
      exStyle &= ~WS_EX_TRANSPARENT;
      exStyle &= ~WS_EX_NOACTIVATE;
    }
    SetExStyle(hwnd, exStyle);
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
}
"@

try {
  Add-Type -TypeDefinition $win32Code -ErrorAction Stop
} catch {
  $msg = $_.Exception.Message -replace '[\r\n]+', ' '
  [Console]::Out.WriteLine("ERR:WIN32_CSHARP_COMPILE_FAILED:$msg")
  [Console]::Out.Flush()
  exit 12
}

$parentPid = [int][Math]::Max(0, $ParentPid)
$parentStartTicks = [int64]0
if ($parentPid -gt 4) {
  try {
    $initParent = Get-Process -Id $parentPid -ErrorAction Stop
    if ($initParent.ProcessName -notmatch '^(node|tsx)$') {
      [Console]::Out.WriteLine("ERR:PARENT_PROCESS_MISMATCH:$($initParent.ProcessName)")
      [Console]::Out.Flush()
      exit 13
    }
    try { $parentStartTicks = [int64]$initParent.StartTime.Ticks } catch { $parentStartTicks = [int64]0 }
  } catch {
    [Console]::Out.WriteLine("ERR:PARENT_PID_NOT_FOUND:$parentPid")
    [Console]::Out.Flush()
    exit 14
  }
}

# XAML 100% ASCII-safe (entidades XML &#xB7;, &#xB0;, &#x2014;, &#xC1;, &#xC3;, &#xC7;, &#xC9;, &#xCD;, &#xD3;, &#xD5;, &#xDA;)
# STARK PIT WALL (F1.4-C2 HOTFIX 01):
# - Layout responsivo em 2 colunas (Mapa esquerda | Monolugar+4 Pneus direita) + faixa inferior (Comb/ERS/Radio)
# - Zero ScrollViewer, zero scroll obrigatorio em todos os 3 modos (compact, race, engineer)
# - SizeToContent="Manual" + redimensionamento ao vivo (aumentar/diminuir) + 8 Thumbs nativos (cantos e extremidades)
$xamlStr = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="STARK PIT WALL // F1 RACE ENGINEER OVERLAY"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ShowActivated="False"
        SizeToContent="Manual"
        ResizeMode="NoResize"
        Width="860"
        Height="388"
        MinWidth="480"
        MinHeight="118"
        UseLayoutRounding="True"
        SnapsToDevicePixels="True"
        TextOptions.TextFormattingMode="Display"
        TextOptions.TextRenderingMode="ClearType"
        Left="40"
        Top="40">
  <Grid x:Name="WindowRootGrid">
    <Border x:Name="RootBorder"
            CornerRadius="10"
            BorderThickness="1.5"
            Background="#EA030B17"
            BorderBrush="#8800F3FF"
            Padding="9,7">
      <Grid x:Name="RootContentGrid">
        <Grid.LayoutTransform>
          <ScaleTransform x:Name="RootScale" ScaleX="1.0" ScaleY="1.0" />
        </Grid.LayoutTransform>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto" />
          <RowDefinition Height="Auto" />
          <RowDefinition Height="Auto" />
          <RowDefinition x:Name="RootMainBodyRow" Height="*" />
          <RowDefinition Height="Auto" />
          <RowDefinition Height="Auto" />
        </Grid.RowDefinitions>

        <!-- LINHA 0: FAIXA PRIORITARIA DE RACE CONTROL C1.4.1 + ESTADO UDP, ESCALA, LOCK & CONTROLOS DISCRETOS QUANDO DESBLOQUEADA -->
        <Border x:Name="RaceControlBar" Grid.Row="0" CornerRadius="6" Background="#161E293B" BorderBrush="#66475569" BorderThickness="1.2" Padding="8,4" Margin="0,0,0,4">
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto" />
              <ColumnDefinition Width="*" />
              <ColumnDefinition Width="Auto" />
            </Grid.ColumnDefinitions>
            <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
              <Ellipse x:Name="UdpLed" Width="8" Height="8" Fill="#94A3B8" Margin="0,0,6,0" VerticalAlignment="Center" />
              <TextBlock x:Name="TitleText" Text="STARK PIT WALL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
              <Border x:Name="RaceControlBadge" CornerRadius="4" Background="#220F172A" BorderBrush="#66475569" BorderThickness="1" Padding="7,1.5" Margin="8,0,0,0">
                <TextBlock x:Name="RaceControlText" Text="SESS&#xC3;O INATIVA" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#94A3B8" />
              </Border>
            </StackPanel>
            <TextBlock x:Name="RaceControlSubText" Grid.Column="1" Text="UDP 20777" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" VerticalAlignment="Center" Margin="8,0,8,0" TextTrimming="CharacterEllipsis" />
            <StackPanel Orientation="Horizontal" Grid.Column="2" VerticalAlignment="Center">
              <!-- Controlos discretos visiveis apenas no modo desbloqueado (edicao/movimentacao) -->
              <StackPanel x:Name="UnlockedControlsBar" Orientation="Horizontal" Visibility="Collapsed" Margin="0,0,5,0" VerticalAlignment="Center">
                <Button x:Name="BtnQuickMinus" Content="-" Width="20" Height="18" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" Background="#2400F3FF" BorderBrush="#6600F3FF" BorderThickness="1" Padding="0" Margin="0,0,3,0" Cursor="Hand" ToolTip="Diminuir tamanho da overlay" />
                <Button x:Name="BtnQuickPlus" Content="+" Width="20" Height="18" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" Background="#2400F3FF" BorderBrush="#6600F3FF" BorderThickness="1" Padding="0" Margin="0,0,4,0" Cursor="Hand" ToolTip="Aumentar tamanho da overlay" />
                <Button x:Name="BtnQuickLock" Content="TRAVAR" Height="18" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#34D399" Background="#26064E3B" BorderBrush="#8834D399" BorderThickness="1" Padding="6,0" Cursor="Hand" ToolTip="Travar posicao e voltar a Click-Through" />
              </StackPanel>
              <Border x:Name="ScaleBadge" CornerRadius="4" Background="#020712" BorderBrush="#4400F3FF" BorderThickness="1" Padding="6,1.5" Margin="0,0,5,0">
                <TextBlock x:Name="ScaleText" Text="100% &#xB7; 860x388" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
              </Border>
              <Border x:Name="LockBadge" CornerRadius="4" Background="#1A00F3FF" BorderBrush="#5500F3FF" BorderThickness="1" Padding="6,1.5">
                <TextBlock x:Name="LockText" Text="CLICK-THROUGH" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#34D399" />
              </Border>
            </StackPanel>
          </Grid>
        </Border>

        <!-- LINHA 1: CABECALHO TACTICO UNIFICADO - POSICAO, VOLTA, GAPS (FRT/TRS/LID), VEL/M/RPM & DRS -->
        <Border x:Name="HeaderBar" Grid.Row="1" CornerRadius="6" Background="#1400F3FF" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,4" Margin="0,0,0,4">
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto" />
              <ColumnDefinition Width="*" />
              <ColumnDefinition Width="Auto" />
            </Grid.ColumnDefinitions>
            <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
              <Border x:Name="PosLapBadge" CornerRadius="4" Background="#020712" BorderBrush="#5500F3FF" BorderThickness="1" Padding="7,1.5">
                <TextBlock x:Name="PosLapText" Text="P-- &#xB7; VOLTA --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="12" FontWeight="Bold" Foreground="#F0FDFF" />
              </Border>
              <StackPanel Orientation="Horizontal" VerticalAlignment="Center" Margin="9,0,0,0">
                <TextBlock x:Name="GapAheadText" Text="FRT &#x2014;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#00F3FF" Margin="0,0,8,0" />
                <TextBlock x:Name="GapBehindText" Text="TRS &#x2014;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" Margin="0,0,8,0" />
                <TextBlock x:Name="GapLeaderText" Text="L&#xCD;D &#x2014;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#CBD5E1" />
              </StackPanel>
            </StackPanel>
            <TextBlock x:Name="SpeedGearRpmText" Grid.Column="1" Text="-- KM/H &#xB7; M- &#xB7; ---- RPM" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#F0FDFF" VerticalAlignment="Center" HorizontalAlignment="Right" Margin="8,0,10,0" TextTrimming="CharacterEllipsis" />
            <Border x:Name="DrsBadge" Grid.Column="2" CornerRadius="4" Background="#020712" BorderBrush="#4400F3FF" BorderThickness="1" Padding="7,1.5" VerticalAlignment="Center">
              <TextBlock x:Name="DrsText" Text="DRS --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
            </Border>
          </Grid>
        </Border>

        <!-- LINHA 2: RESUMO COMPACTO (VISIVEL APENAS NO MODO COMPACTO: PNEUS, COMBUSTIVEL, ERS E RADIO PRIORITARIO SEM SCROLL) -->
        <Border x:Name="CompactBar" Grid.Row="2" Visibility="Collapsed" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,5" Margin="0,0,0,0">
          <Grid>
            <Grid.RowDefinitions>
              <RowDefinition Height="Auto" />
              <RowDefinition Height="Auto" />
              <RowDefinition Height="Auto" />
            </Grid.RowDefinitions>
            <Grid Grid.Row="0" Margin="0,0,0,4">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" />
                <ColumnDefinition Width="Auto" />
              </Grid.ColumnDefinitions>
              <TextBlock x:Name="CompoundCompactText" Grid.Column="0" Text="COMPOSTO -- | M&#xC1;X --% | ERS --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#FF9900" VerticalAlignment="Center" TextTrimming="CharacterEllipsis" />
              <TextBlock x:Name="CompactFuelErsText" Grid.Column="1" Text="COMB -- kg | MARGEM --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" VerticalAlignment="Center" Margin="8,0,0,0" />
            </Grid>
            <Grid Grid.Row="1" Margin="0,0,0,4">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*" />
                <ColumnDefinition Width="*" />
                <ColumnDefinition Width="*" />
                <ColumnDefinition Width="*" />
              </Grid.ColumnDefinitions>
              <Border x:Name="CompactTyreFlBox" Grid.Column="0" CornerRadius="4" Background="#030B17" BorderBrush="#475569" BorderThickness="1" Padding="5,2.5" Margin="0,0,4,0">
                <TextBlock x:Name="CompactTyreFlText" Text="FL --% &#xB7; --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
              </Border>
              <Border x:Name="CompactTyreFrBox" Grid.Column="1" CornerRadius="4" Background="#030B17" BorderBrush="#475569" BorderThickness="1" Padding="5,2.5" Margin="0,0,4,0">
                <TextBlock x:Name="CompactTyreFrText" Text="FR --% &#xB7; --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
              </Border>
              <Border x:Name="CompactTyreRlBox" Grid.Column="2" CornerRadius="4" Background="#030B17" BorderBrush="#475569" BorderThickness="1" Padding="5,2.5" Margin="0,0,4,0">
                <TextBlock x:Name="CompactTyreRlText" Text="RL --% &#xB7; --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
              </Border>
              <Border x:Name="CompactTyreRrBox" Grid.Column="3" CornerRadius="4" Background="#030B17" BorderBrush="#475569" BorderThickness="1" Padding="5,2.5">
                <TextBlock x:Name="CompactTyreRrText" Text="RR --% &#xB7; --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
              </Border>
            </Grid>
            <TextBlock x:Name="CompactRadioText" Grid.Row="2" Text="R&#xC1;DIO: Aguardando telemetria UDP 20777..." FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" TextTrimming="CharacterEllipsis" />
          </Grid>
        </Border>

        <!-- LINHA 3: AREA CENTRAL EM DUAS COLUNAS RESPONSIVAS (ESQUERDA: LIVE TRACK MAP | DIREITA: MONOLUGAR + 4 PNEUS) -->
        <Grid x:Name="MainBodyGrid" Grid.Row="3" Visibility="Visible" Margin="0,0,0,4">
          <Grid.ColumnDefinitions>
            <ColumnDefinition x:Name="MainLeftCol" Width="1.02*" />
            <ColumnDefinition x:Name="MainGapCol" Width="6" />
            <ColumnDefinition x:Name="MainRightCol" Width="1.08*" />
          </Grid.ColumnDefinitions>
          <Grid.RowDefinitions>
            <RowDefinition x:Name="MainTopRow" Height="*" />
            <RowDefinition x:Name="MainBottomRow" Height="0" />
          </Grid.RowDefinitions>

          <!-- COLUNA ESQUERDA: LIVE TRACK MAP PROPORCIONAL (REPROJETADO DINAMICAMENTE AO REDIMENSIONAR) -->
          <Border x:Name="TrackMapPanel" Grid.Row="0" Grid.Column="0" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="7,5">
            <Grid>
              <Grid.RowDefinitions>
                <RowDefinition Height="Auto" />
                <RowDefinition Height="*" />
              </Grid.RowDefinitions>
              <Grid Grid.Row="0" Margin="0,0,0,4">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*" />
                  <ColumnDefinition Width="Auto" />
                </Grid.ColumnDefinitions>
                <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
                  <TextBlock x:Name="TrackMapTitleText" Text="MAPA" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.8" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
                  <TextBlock x:Name="TrackMapSepText" Text=" &#xB7; " FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.8" FontWeight="Bold" Foreground="#64748B" VerticalAlignment="Center" />
                  <TextBlock x:Name="TrackMapCircuitText" Text="CIRCUITO INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.8" FontWeight="Bold" Foreground="#F0FDFF" VerticalAlignment="Center" TextTrimming="CharacterEllipsis" />
                </StackPanel>
                <StackPanel Orientation="Horizontal" Grid.Column="1" VerticalAlignment="Center">
                  <TextBlock x:Name="TrackMapMetaText" Text="0% &#xB7; 0/24" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" VerticalAlignment="Center" Margin="6,0,5,0" />
                  <Border x:Name="TrackMapStatusBadge" CornerRadius="4" Background="#1400F3FF" BorderBrush="#4400F3FF" BorderThickness="1" Padding="5,1">
                    <TextBlock x:Name="TrackMapStatusText" Text="SEM GEOMETRIA" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.8" FontWeight="Bold" Foreground="#FBBF24" />
                  </Border>
                </StackPanel>
              </Grid>
              <Border x:Name="TrackMapCanvasFrame" Grid.Row="1" CornerRadius="5" Background="#030B17" BorderBrush="#2800F3FF" BorderThickness="1" ClipToBounds="True" MinHeight="110">
                <Grid x:Name="TrackMapCanvasHost">
                  <Canvas x:Name="TrackGeometryCanvas" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" ClipToBounds="True" IsHitTestVisible="False" />
                  <Canvas x:Name="TrackCarsCanvas" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" ClipToBounds="True" IsHitTestVisible="False" />
                  <TextBlock x:Name="TrackMapEmptyText" Text="AGUARDANDO GEOMETRIA REAL (F1 25 UDP 2026)" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#64748B" HorizontalAlignment="Center" VerticalAlignment="Center" TextWrapping="Wrap" TextAlignment="Center" Margin="8" Visibility="Visible" />
                </Grid>
              </Border>
            </Grid>
          </Border>

          <!-- COLUNA DIREITA: 4 PNEUS ALINHADOS + MONOLUGAR VETORIAL TOP-DOWN F1 -->
          <Border x:Name="CarHubFrame" Grid.Row="0" Grid.Column="2" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="7,5">
            <Grid>
              <Grid.RowDefinitions>
                <RowDefinition Height="Auto" />
                <RowDefinition Height="*" />
                <RowDefinition Height="Auto" />
              </Grid.RowDefinitions>
              <Grid Grid.Row="0" Margin="0,0,0,3">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*" />
                  <ColumnDefinition Width="Auto" />
                </Grid.ColumnDefinitions>
                <TextBlock x:Name="CarDiagramTitle" Grid.Column="0" Text="MONOLUGAR // PNEUS &amp; DANOS" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
                <TextBlock x:Name="CarCompoundText" Grid.Column="1" Text="COMPOSTO N/D" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#FF9900" VerticalAlignment="Center" />
              </Grid>

              <Grid Grid.Row="1">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="1.05*" />
                  <ColumnDefinition Width="1.15*" />
                  <ColumnDefinition Width="1.05*" />
                </Grid.ColumnDefinitions>

                <!-- PNEUS LADO ESQUERDO (FL + RL) -->
                <Grid Grid.Column="0" Margin="0,0,4,0">
                  <Grid.RowDefinitions>
                    <RowDefinition Height="*" />
                    <RowDefinition Height="5" />
                    <RowDefinition Height="*" />
                  </Grid.RowDefinitions>
                  <Border x:Name="TyreFlBox" Grid.Row="0" CornerRadius="5" Background="#030B17" BorderBrush="#475569" BorderThickness="1.3" Padding="6,4" VerticalAlignment="Stretch">
                    <StackPanel VerticalAlignment="Center">
                      <TextBlock x:Name="TyreFlHead" Text="FL &#xB7; --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
                      <TextBlock x:Name="TyreFlWear" Text="DESG --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,2" />
                      <Border x:Name="TyreFlTrack" Height="4" CornerRadius="2" Background="#0B1324" Margin="0,0,0,2">
                        <Border x:Name="TyreFlBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#475569" />
                      </Border>
                      <TextBlock x:Name="TyreFlMeta" Text="DANO --% &#xB7; TRV --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
                    </StackPanel>
                  </Border>
                  <Border x:Name="TyreRlBox" Grid.Row="2" CornerRadius="5" Background="#030B17" BorderBrush="#475569" BorderThickness="1.3" Padding="6,4" VerticalAlignment="Stretch">
                    <StackPanel VerticalAlignment="Center">
                      <TextBlock x:Name="TyreRlHead" Text="RL &#xB7; --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
                      <TextBlock x:Name="TyreRlWear" Text="DESG --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,2" />
                      <Border x:Name="TyreRlTrack" Height="4" CornerRadius="2" Background="#0B1324" Margin="0,0,0,2">
                        <Border x:Name="TyreRlBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#475569" />
                      </Border>
                      <TextBlock x:Name="TyreRlMeta" Text="DANO --% &#xB7; TRV --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
                    </StackPanel>
                  </Border>
                </Grid>

                <!-- MONOLUGAR VETORIAL TOP-DOWN F1 EM VIEWBOX PROPORCIONAL (NUNCA DEFORMA) -->
                <Viewbox Grid.Column="1" Stretch="Uniform" VerticalAlignment="Center" HorizontalAlignment="Center" Margin="2,0">
                  <Canvas Width="156" Height="174">
                    <!-- 1. ASA DIANTEIRA ESQUERDA E DIREITA MULTI-ELEMENTO -->
                    <Path x:Name="CarFwLeft" Data="M 10,24 L 12,11 Q 40,3 72,11 L 75,20 Q 42,17 16,26 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.4" />
                    <Path x:Name="CarFwLeftFlap" Data="M 15,13 Q 44,8 73,14" Stroke="#64748B" StrokeThickness="1.0" IsHitTestVisible="False" />
                    <Path x:Name="CarFwRight" Data="M 84,11 Q 116,3 144,11 L 146,24 L 140,26 Q 114,17 81,20 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.4" />
                    <Path x:Name="CarFwRightFlap" Data="M 83,14 Q 112,8 141,13" Stroke="#64748B" StrokeThickness="1.0" IsHitTestVisible="False" />

                    <!-- 2. SUSPENSAO DIANTEIRA E TRASEIRA (ESTRUTURAL NEUTRA - NUNCA FABRICA DANO) -->
                    <Path x:Name="CarSuspFl" Data="M 33,44 L 68,40 L 62,55 L 33,57 M 34,50 L 66,47" Stroke="#64748B" StrokeThickness="1.5" />
                    <Path x:Name="CarSuspFr" Data="M 123,44 L 88,40 L 94,55 L 123,57 M 122,50 L 90,47" Stroke="#64748B" StrokeThickness="1.5" />
                    <Path x:Name="CarSuspRl" Data="M 34,115 L 66,112 L 61,128 L 34,130 M 35,121 L 65,121" Stroke="#64748B" StrokeThickness="1.5" />
                    <Path x:Name="CarSuspRr" Data="M 122,115 L 90,112 L 95,128 L 122,130 M 121,121 L 91,121" Stroke="#64748B" StrokeThickness="1.5" />

                    <!-- 3. 4 PNEUS + PINCA DE TRAVOES -->
                    <Rectangle x:Name="CarWheelFl" Canvas.Left="10" Canvas.Top="33" Width="22" Height="34" RadiusX="5" RadiusY="5" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                    <Rectangle x:Name="CarBrakeFl" Canvas.Left="33" Canvas.Top="42" Width="4" Height="16" RadiusX="1.5" RadiusY="1.5" Fill="#1E293B" Stroke="#475569" StrokeThickness="0.9" />
                    <Rectangle x:Name="CarWheelFr" Canvas.Left="124" Canvas.Top="33" Width="22" Height="34" RadiusX="5" RadiusY="5" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                    <Rectangle x:Name="CarBrakeFr" Canvas.Left="119" Canvas.Top="42" Width="4" Height="16" RadiusX="1.5" RadiusY="1.5" Fill="#1E293B" Stroke="#475569" StrokeThickness="0.9" />
                    <Rectangle x:Name="CarWheelRl" Canvas.Left="8" Canvas.Top="104" Width="24" Height="37" RadiusX="5" RadiusY="5" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                    <Rectangle x:Name="CarBrakeRl" Canvas.Left="33" Canvas.Top="114" Width="4" Height="17" RadiusX="1.5" RadiusY="1.5" Fill="#1E293B" Stroke="#475569" StrokeThickness="0.9" />
                    <Rectangle x:Name="CarWheelRr" Canvas.Left="124" Canvas.Top="104" Width="24" Height="37" RadiusX="5" RadiusY="5" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                    <Rectangle x:Name="CarBrakeRr" Canvas.Left="119" Canvas.Top="114" Width="4" Height="17" RadiusX="1.5" RadiusY="1.5" Fill="#1E293B" Stroke="#475569" StrokeThickness="0.9" />

                    <!-- 4. FUNDO VENTURI / PISO AERODINAMICO -->
                    <Path x:Name="CarFloor" Data="M 62,40 L 94,40 Q 108,49 114,66 L 116,112 L 103,136 L 98,149 L 58,149 L 53,136 L 40,112 L 42,66 Q 48,49 62,40 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.4" />

                    <!-- 5. SIDEPODS ESCULPIDOS ESQUERDO E DIREITO -->
                    <Path x:Name="CarSidepodL" Data="M 65,54 Q 53,51 47,62 Q 42,84 49,106 L 62,130 L 68,128 L 68,62 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
                    <Path x:Name="CarSidepodR" Data="M 91,54 Q 103,51 109,62 Q 114,84 107,106 L 94,130 L 88,128 L 88,62 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />

                    <!-- 6. DIFUSOR TRASEIRO -->
                    <Path x:Name="CarDiffuser" Data="M 59,138 L 97,138 L 95,151 L 61,151 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />

                    <!-- 7. MONOCOQUE, NARIZ, COCKPIT & HALO -->
                    <Path x:Name="CarChassis" Data="M 76,5 Q 78,-1 80,5 L 83,22 L 85,41 L 90,64 L 88,92 L 85,134 L 71,134 L 68,92 L 66,64 L 71,41 L 73,22 Z" Fill="#0A1E2E" Stroke="#00F3FF" StrokeThickness="1.4" />
                    <Path x:Name="CarCockpit" Data="M 78,56 C 87,56 87,82 78,86 C 69,82 69,56 78,56 Z" Fill="#020712" Stroke="#00F3FF" StrokeThickness="1.1" />
                    <Path x:Name="CarHalo" Data="M 78,59 L 78,77 M 70,73 C 70,58 86,58 86,73" Stroke="#00F3FF" StrokeThickness="1.3" />

                    <!-- 8. ZONA INTERNA DO MOTOR (ICE) & CAIXA DE VELOCIDADES (GBX) -->
                    <Rectangle x:Name="CarEngineCore" Canvas.Left="71" Canvas.Top="91" Width="14" Height="21" RadiusX="3" RadiusY="3" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.1" />
                    <Rectangle x:Name="CarGearboxCore" Canvas.Left="73" Canvas.Top="115" Width="10" Height="17" RadiusX="2" RadiusY="2" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.1" />

                    <!-- 9. ASA TRASEIRA DUPLO ELEMENTO + DRS FLAP -->
                    <Path x:Name="CarRearWing" Data="M 32,152 Q 78,147 124,152 L 122,169 Q 78,162 34,169 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.5" />
                    <Path x:Name="CarRearWingFlap" Data="M 38,155 Q 78,151 118,155" Stroke="#64748B" StrokeThickness="1.0" IsHitTestVisible="False" />
                  </Canvas>
                </Viewbox>

                <!-- PNEUS LADO DIREITO (FR + RR) -->
                <Grid Grid.Column="2" Margin="4,0,0,0">
                  <Grid.RowDefinitions>
                    <RowDefinition Height="*" />
                    <RowDefinition Height="5" />
                    <RowDefinition Height="*" />
                  </Grid.RowDefinitions>
                  <Border x:Name="TyreFrBox" Grid.Row="0" CornerRadius="5" Background="#030B17" BorderBrush="#475569" BorderThickness="1.3" Padding="6,4" VerticalAlignment="Stretch">
                    <StackPanel VerticalAlignment="Center">
                      <TextBlock x:Name="TyreFrHead" Text="FR &#xB7; --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
                      <TextBlock x:Name="TyreFrWear" Text="DESG --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,2" />
                      <Border x:Name="TyreFrTrack" Height="4" CornerRadius="2" Background="#0B1324" Margin="0,0,0,2">
                        <Border x:Name="TyreFrBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#475569" />
                      </Border>
                      <TextBlock x:Name="TyreFrMeta" Text="DANO --% &#xB7; TRV --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
                    </StackPanel>
                  </Border>
                  <Border x:Name="TyreRrBox" Grid.Row="2" CornerRadius="5" Background="#030B17" BorderBrush="#475569" BorderThickness="1.3" Padding="6,4" VerticalAlignment="Stretch">
                    <StackPanel VerticalAlignment="Center">
                      <TextBlock x:Name="TyreRrHead" Text="RR &#xB7; --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" />
                      <TextBlock x:Name="TyreRrWear" Text="DESG --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,2" />
                      <Border x:Name="TyreRrTrack" Height="4" CornerRadius="2" Background="#0B1324" Margin="0,0,0,2">
                        <Border x:Name="TyreRrBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#475569" />
                      </Border>
                      <TextBlock x:Name="TyreRrMeta" Text="DANO --% &#xB7; TRV --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.5" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
                    </StackPanel>
                  </Border>
                </Grid>
              </Grid>

              <TextBlock x:Name="CarDiagramSummary" Grid.Row="2" Text="DANOS: INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#94A3B8" HorizontalAlignment="Center" Margin="0,3,0,0" />
            </Grid>
          </Border>
        </Grid>

        <!-- LINHA 4: FAIXA INFERIOR HORIZONTAL (COMBUSTIVEL C1.5 | ERS | RADIO DO ENGENHEIRO) -->
        <Grid x:Name="RacePanel" Grid.Row="4" Visibility="Visible" Margin="0,0,0,0">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="0.95*" />
            <ColumnDefinition Width="6" />
            <ColumnDefinition Width="0.95*" />
            <ColumnDefinition Width="6" />
            <ColumnDefinition Width="1.25*" />
          </Grid.ColumnDefinitions>

          <!-- COMBUSTIVEL (DISTINTO, PRESERVANDO SEMANTICA C1.5 CORRIDA VS QUALY/TREINO) -->
          <Border x:Name="FuelBox" Grid.Column="0" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,5">
            <StackPanel VerticalAlignment="Center">
              <Grid Margin="0,0,0,2">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*" />
                  <ColumnDefinition Width="Auto" />
                </Grid.ColumnDefinitions>
                <TextBlock x:Name="FuelTitleText" Grid.Column="0" Text="COMBUST&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" />
                <TextBlock x:Name="FuelSemanticText" Grid.Column="1" Text="INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.3" FontWeight="Bold" Foreground="#94A3B8" />
              </Grid>
              <Grid>
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="Auto" />
                  <ColumnDefinition Width="*" />
                </Grid.ColumnDefinitions>
                <TextBlock x:Name="FuelHeadText" Grid.Column="0" Text="-- kg" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" />
                <TextBlock x:Name="FuelLapsText" Grid.Column="1" Text="--" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Right" VerticalAlignment="Bottom" />
              </Grid>
            </StackPanel>
          </Border>

          <!-- ERS (DISTINTO, BARRA VISUAL PROPORCIONAL, MODO E ESTADO INDISPONIVEL - ZERO ATAQUE OFENSIVO) -->
          <Border x:Name="ErsBox" Grid.Column="2" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,5">
            <StackPanel VerticalAlignment="Center">
              <Grid Margin="0,0,0,2">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*" />
                  <ColumnDefinition Width="Auto" />
                </Grid.ColumnDefinitions>
                <TextBlock x:Name="ErsHeadText" Grid.Column="0" Text="ERS (--)" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.2" FontWeight="Bold" Foreground="#FF9900" TextTrimming="CharacterEllipsis" />
                <TextBlock x:Name="ErsPctText" Grid.Column="1" Text="--%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="12.5" FontWeight="Bold" Foreground="#F0FDFF" />
              </Grid>
              <Border x:Name="ErsBarTrack" Height="6" CornerRadius="3" Background="#0B1324" Margin="0,0,0,2">
                <Border x:Name="ErsBarFill" Width="0" Height="6" CornerRadius="3" HorizontalAlignment="Left" Background="#475569" />
              </Border>
              <TextBlock x:Name="ErsStateText" Text="DADOS INDISPON&#xCD;VEIS" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.3" FontWeight="Bold" Foreground="#94A3B8" TextTrimming="CharacterEllipsis" />
            </StackPanel>
          </Border>

          <!-- RADIO COMPACTO DO ENGENHEIRO (APENAS MENSAGENS VALIDAS E ATUAIS) -->
          <Border x:Name="RaceRadioBox" Grid.Column="4" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,5">
            <StackPanel VerticalAlignment="Center">
              <TextBlock x:Name="RaceRadioTitle" Text="R&#xC1;DIO DO ENGENHEIRO" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.8" FontWeight="Bold" Foreground="#00F3FF" Margin="0,0,0,2" />
              <TextBlock x:Name="RaceRadioText" Text="Aguardando telemetria UDP 20777..." FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#A5F3FC" TextWrapping="Wrap" MaxHeight="28" TextTrimming="CharacterEllipsis" />
            </StackPanel>
          </Border>
        </Grid>

        <!-- LINHA 5: DECK ENGINEER (INTEGRIDADE ESTRUTURAL, POWERTRAIN, TERMICAS & PISTA - SO EM MODO ENGINEER) -->
        <Border x:Name="EngineerPanel" Grid.Row="5" Visibility="Collapsed" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="7,5" Margin="0,4,0,0">
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="1.1*" />
              <ColumnDefinition Width="6" />
              <ColumnDefinition Width="1.0*" />
            </Grid.ColumnDefinitions>

            <!-- ESQUERDA: INTEGRIDADE AERO, CHASSIS, MOTOR, CAIXA & FALHAS -->
            <Border x:Name="EngAeroCard" Grid.Column="0" CornerRadius="5" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="7,4">
              <StackPanel>
                <TextBlock x:Name="EngAeroStatusTitle" Text="INTEGRIDADE AERO &amp; CHASSIS: INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#94A3B8" Margin="0,0,0,2" TextTrimming="CharacterEllipsis" />
                <TextBlock x:Name="EngAeroDetailsText" Text="ASA E -- | ASA D -- | ASA T -- | FUNDO -- | DIF -- | SIDEPOD --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#F0FDFF" TextWrapping="Wrap" Margin="0,0,0,2" />
                <TextBlock x:Name="EngPowertrainText" Text="MOTOR -- | CAIXA -- | TRAV&#xD5;ES -- | FALHAS --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.8" FontWeight="Bold" Foreground="#A5F3FC" TextWrapping="Wrap" />
              </StackPanel>
            </Border>

            <!-- DIREITA: TERMICAS DE PNEUS, TRAVOES, MOTOR & CONDICOES DE PISTA -->
            <Border x:Name="EngTempCard" Grid.Column="2" CornerRadius="5" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="7,4">
              <StackPanel>
                <TextBlock x:Name="EngTempsText" Text="SUP: FL --&#xB0; FR --&#xB0; RL --&#xB0; RR --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" Margin="0,0,0,1.5" TextTrimming="CharacterEllipsis" />
                <TextBlock x:Name="EngInnerMotorText" Text="N&#xDA;C: FL --&#xB0; FR --&#xB0; RL --&#xB0; RR --&#xB0; &#xB7; MOT --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,0,0,1.5" TextTrimming="CharacterEllipsis" />
                <TextBlock x:Name="EngBrakesTempText" Text="TRV: FL --&#xB0; FR --&#xB0; RL --&#xB0; RR --&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.8" FontWeight="Bold" Foreground="#CBD5E1" Margin="0,0,0,1.5" TextTrimming="CharacterEllipsis" />
                <TextBlock x:Name="EngTrackText" Text="PISTA --&#xB0; &#xB7; AR --&#xB0; &#xB7; CLIMA -- &#xB7; PEN -- &#xB7; AV --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="8.8" FontWeight="Bold" Foreground="#F0FDFF" TextTrimming="CharacterEllipsis" />
              </StackPanel>
            </Border>
          </Grid>
        </Border>
      </Grid>
    </Border>

    <!-- CAMADA VISUAL INDEPENDENTE DE AVISOS TEMPORARIOS DE RACE CONTROL (HF03 REV02 - DESTAQUE VISUAL ELEVADO, ZERO REFLOW, ZERO INTERFERENCIA CLICK-THROUGH/RESIZE) -->
    <Grid x:Name="RaceControlAlertOverlayLayer"
          Margin="6,6,6,0"
          VerticalAlignment="Top"
          HorizontalAlignment="Stretch"
          IsHitTestVisible="False"
          Visibility="Collapsed">
      <Border x:Name="RaceControlAlertBanner"
              MinHeight="82"
              HorizontalAlignment="Stretch"
              CornerRadius="8"
              Background="#F2040B16"
              BorderBrush="#EE34D399"
              BorderThickness="2.2"
              Padding="12,8,14,8"
              IsHitTestVisible="False">
        <Border.LayoutTransform>
          <ScaleTransform x:Name="RaceControlAlertScale" ScaleX="1.0" ScaleY="1.0" />
        </Border.LayoutTransform>
        <Grid IsHitTestVisible="False">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="Auto" />
            <ColumnDefinition Width="Auto" />
            <ColumnDefinition Width="*" />
          </Grid.ColumnDefinitions>
          <!-- Barra lateral de acento reforcada na cor canonica do estado -->
          <Border x:Name="RaceControlAlertAccentBar"
                  Grid.Column="0"
                  Width="7"
                  CornerRadius="3.5"
                  Background="#34D399"
                  Margin="0,1,12,1"
                  IsHitTestVisible="False" />
          <!-- Icone vetorial nativo WPF de elevada legibilidade -->
          <Border x:Name="RaceControlAlertIconBadge"
                  Grid.Column="1"
                  Width="50"
                  Height="50"
                  CornerRadius="8"
                  Background="#30064E3B"
                  BorderBrush="#8834D399"
                  BorderThickness="1.5"
                  Margin="0,0,14,0"
                  VerticalAlignment="Center"
                  IsHitTestVisible="False">
            <Path x:Name="RaceControlAlertIconPath"
                  Data="M 2,1 L 2,13 M 2,2 L 12,2 L 10,5.5 L 12,9 L 2,9 Z"
                  Stroke="#34D399"
                  Fill="#4434D399"
                  StrokeThickness="2.2"
                  StrokeStartLineCap="Round"
                  StrokeEndLineCap="Round"
                  StrokeLineJoin="Round"
                  Width="28"
                  Height="28"
                  Stretch="Uniform"
                  HorizontalAlignment="Center"
                  VerticalAlignment="Center"
                  IsHitTestVisible="False" />
          </Border>
          <!-- Bloco principal empilhado: titulo de alto impacto + linha tecnica + subtitulo operacional -->
          <Grid Grid.Column="2" VerticalAlignment="Center" IsHitTestVisible="False">
            <Grid.RowDefinitions>
              <RowDefinition Height="Auto" />
              <RowDefinition Height="Auto" />
              <RowDefinition Height="Auto" />
            </Grid.RowDefinitions>
            <Viewbox Grid.Row="0"
                     Stretch="Uniform"
                     StretchDirection="DownOnly"
                     HorizontalAlignment="Left"
                     IsHitTestVisible="False">
              <TextBlock x:Name="RaceControlAlertTitleText"
                         Text="BANDEIRA VERDE"
                         FontFamily="Segoe UI, Consolas, Lucida Console"
                         FontSize="28"
                         FontWeight="ExtraBold"
                         Foreground="#34D399"
                         IsHitTestVisible="False" />
            </Viewbox>
            <Border x:Name="RaceControlAlertDivider"
                    Grid.Row="1"
                    Height="1.5"
                    HorizontalAlignment="Stretch"
                    Background="#5534D399"
                    Margin="0,3,0,3"
                    Opacity="0.72"
                    IsHitTestVisible="False" />
            <Viewbox Grid.Row="2"
                     Stretch="Uniform"
                     StretchDirection="DownOnly"
                     HorizontalAlignment="Left"
                     IsHitTestVisible="False">
              <TextBlock x:Name="RaceControlAlertSubText"
                         Text="PISTA LIBERTADA"
                         FontFamily="Consolas, Lucida Console, Segoe UI"
                         FontSize="14.5"
                         FontWeight="Bold"
                         Foreground="#D1FAE5"
                         IsHitTestVisible="False" />
            </Viewbox>
            <!-- Etiqueta auxiliar colapsada para evitar redundancia visual e maximizar largura util -->
            <Border x:Name="RaceControlAlertTagBadge"
                    Grid.Row="0"
                    Visibility="Collapsed"
                    CornerRadius="4"
                    Background="#220F172A"
                    BorderBrush="#6634D399"
                    BorderThickness="1"
                    Padding="6,1.5"
                    HorizontalAlignment="Right"
                    VerticalAlignment="Top"
                    IsHitTestVisible="False">
              <TextBlock x:Name="RaceControlAlertTagText"
                         Text="RACE CONTROL"
                         FontFamily="Consolas, Lucida Console, Segoe UI"
                         FontSize="8.8"
                         FontWeight="Bold"
                         Foreground="#34D399"
                         IsHitTestVisible="False" />
            </Border>
          </Grid>
        </Grid>
      </Border>
    </Grid>

    <!-- CAMADA DE REDIMENSIONAMENTO LIVRE (8 THUMBS NATIVOS: 4 EXTREMIDADES + 4 CANTOS - ATIVA SO QUANDO DESBLOQUEADA) -->
    <Grid x:Name="ResizeOverlayLayer" Visibility="Collapsed">
      <!-- Borda visual subtil ambar indicando modo edicao/redimensionamento ativo -->
      <Border x:Name="EditModeOutline" CornerRadius="10" BorderBrush="#99FF9900" BorderThickness="1.5" IsHitTestVisible="False" />
      <!-- Extremidades -->
      <Thumb x:Name="ResizeThumbN" VerticalAlignment="Top" Height="6" Margin="12,0,12,0" Opacity="0.01" Cursor="SizeNS" />
      <Thumb x:Name="ResizeThumbS" VerticalAlignment="Bottom" Height="6" Margin="12,0,12,0" Opacity="0.01" Cursor="SizeNS" />
      <Thumb x:Name="ResizeThumbW" HorizontalAlignment="Left" Width="6" Margin="0,12,0,12" Opacity="0.01" Cursor="SizeWE" />
      <Thumb x:Name="ResizeThumbE" HorizontalAlignment="Right" Width="6" Margin="0,12,0,12" Opacity="0.01" Cursor="SizeWE" />
      <!-- Cantos -->
      <Thumb x:Name="ResizeThumbNW" HorizontalAlignment="Left" VerticalAlignment="Top" Width="12" Height="12" Opacity="0.01" Cursor="SizeNWSE" />
      <Thumb x:Name="ResizeThumbNE" HorizontalAlignment="Right" VerticalAlignment="Top" Width="12" Height="12" Opacity="0.01" Cursor="SizeNESW" />
      <Thumb x:Name="ResizeThumbSW" HorizontalAlignment="Left" VerticalAlignment="Bottom" Width="12" Height="12" Opacity="0.01" Cursor="SizeNESW" />
      <Thumb x:Name="ResizeThumbSE" HorizontalAlignment="Right" VerticalAlignment="Bottom" Width="14" Height="14" Opacity="0.01" Cursor="SizeNWSE" />
      <!-- Indicador discreto de redimensionamento no canto inferior direito -->
      <Path x:Name="ResizeCornerGripVisual" Data="M 0,10 L 10,0 M 4,10 L 10,4 M 8,10 L 10,8" Stroke="#CCFF9900" StrokeThickness="1.4" HorizontalAlignment="Right" VerticalAlignment="Bottom" Margin="0,0,4,4" IsHitTestVisible="False" />
    </Grid>
  </Grid>
</Window>
"@

try {
  $reader = New-Object System.Xml.XmlNodeReader ([xml]$xamlStr)
  $window = [System.Windows.Markup.XamlReader]::Load($reader)
} catch {
  $msg = $_.Exception.Message -replace '[\r\n]+', ' '
  [Console]::Out.WriteLine("ERR:XAML_LOAD_FAILED:$msg")
  [Console]::Out.Flush()
  exit 15
}

# Referencias XAML (100% em paridade com x:Name)
$windowRootGrid = $window.FindName("WindowRootGrid")
$rootBorder = $window.FindName("RootBorder")
$rootContentGrid = $window.FindName("RootContentGrid")
$rootScale = $window.FindName("RootScale")
$rootMainBodyRow = $window.FindName("RootMainBodyRow")

$raceControlBar = $window.FindName("RaceControlBar")
$udpLed = $window.FindName("UdpLed")
$titleText = $window.FindName("TitleText")
$raceControlBadge = $window.FindName("RaceControlBadge")
$raceControlText = $window.FindName("RaceControlText")
$raceControlSubText = $window.FindName("RaceControlSubText")
$unlockedControlsBar = $window.FindName("UnlockedControlsBar")
$btnQuickMinus = $window.FindName("BtnQuickMinus")
$btnQuickPlus = $window.FindName("BtnQuickPlus")
$btnQuickLock = $window.FindName("BtnQuickLock")
$scaleBadge = $window.FindName("ScaleBadge")
$scaleText = $window.FindName("ScaleText")
$lockBadge = $window.FindName("LockBadge")
$lockText = $window.FindName("LockText")

# Referencias da camada independente de avisos temporarios Race Control (HF03)
$raceControlAlertOverlayLayer = $window.FindName("RaceControlAlertOverlayLayer")
$raceControlAlertBanner = $window.FindName("RaceControlAlertBanner")
$raceControlAlertScale = $window.FindName("RaceControlAlertScale")
$raceControlAlertAccentBar = $window.FindName("RaceControlAlertAccentBar")
$raceControlAlertIconBadge = $window.FindName("RaceControlAlertIconBadge")
$raceControlAlertIconPath = $window.FindName("RaceControlAlertIconPath")
$raceControlAlertTitleText = $window.FindName("RaceControlAlertTitleText")
$raceControlAlertDivider = $window.FindName("RaceControlAlertDivider")
$raceControlAlertSubText = $window.FindName("RaceControlAlertSubText")
$raceControlAlertTagBadge = $window.FindName("RaceControlAlertTagBadge")
$raceControlAlertTagText = $window.FindName("RaceControlAlertTagText")

$headerBar = $window.FindName("HeaderBar")
$posLapBadge = $window.FindName("PosLapBadge")
$posLapText = $window.FindName("PosLapText")
$gapAheadText = $window.FindName("GapAheadText")
$gapBehindText = $window.FindName("GapBehindText")
$gapLeaderText = $window.FindName("GapLeaderText")
$speedGearRpmText = $window.FindName("SpeedGearRpmText")
$drsBadge = $window.FindName("DrsBadge")
$drsText = $window.FindName("DrsText")

$compactBar = $window.FindName("CompactBar")
$compoundCompactText = $window.FindName("CompoundCompactText")
$compactFuelErsText = $window.FindName("CompactFuelErsText")
$compactTyreFlBox = $window.FindName("CompactTyreFlBox")
$compactTyreFlText = $window.FindName("CompactTyreFlText")
$compactTyreFrBox = $window.FindName("CompactTyreFrBox")
$compactTyreFrText = $window.FindName("CompactTyreFrText")
$compactTyreRlBox = $window.FindName("CompactTyreRlBox")
$compactTyreRlText = $window.FindName("CompactTyreRlText")
$compactTyreRrBox = $window.FindName("CompactTyreRrBox")
$compactTyreRrText = $window.FindName("CompactTyreRrText")
$compactRadioText = $window.FindName("CompactRadioText")

$mainBodyGrid = $window.FindName("MainBodyGrid")
$mainLeftCol = $window.FindName("MainLeftCol")
$mainGapCol = $window.FindName("MainGapCol")
$mainRightCol = $window.FindName("MainRightCol")
$mainTopRow = $window.FindName("MainTopRow")
$mainBottomRow = $window.FindName("MainBottomRow")

$trackMapPanel = $window.FindName("TrackMapPanel")
$trackMapTitleText = $window.FindName("TrackMapTitleText")
$trackMapSepText = $window.FindName("TrackMapSepText")
$trackMapCircuitText = $window.FindName("TrackMapCircuitText")
$trackMapMetaText = $window.FindName("TrackMapMetaText")
$trackMapStatusBadge = $window.FindName("TrackMapStatusBadge")
$trackMapStatusText = $window.FindName("TrackMapStatusText")
$trackMapCanvasFrame = $window.FindName("TrackMapCanvasFrame")
$trackMapCanvasHost = $window.FindName("TrackMapCanvasHost")
$trackGeometryCanvas = $window.FindName("TrackGeometryCanvas")
$trackCarsCanvas = $window.FindName("TrackCarsCanvas")
$trackMapEmptyText = $window.FindName("TrackMapEmptyText")

$carHubFrame = $window.FindName("CarHubFrame")
$carDiagramTitle = $window.FindName("CarDiagramTitle")
$carCompoundText = $window.FindName("CarCompoundText")
$carDiagramSummary = $window.FindName("CarDiagramSummary")

$tyreFlBox = $window.FindName("TyreFlBox")
$tyreFlHead = $window.FindName("TyreFlHead")
$tyreFlWear = $window.FindName("TyreFlWear")
$tyreFlTrack = $window.FindName("TyreFlTrack")
$tyreFlBar = $window.FindName("TyreFlBar")
$tyreFlMeta = $window.FindName("TyreFlMeta")
$tyreFrBox = $window.FindName("TyreFrBox")
$tyreFrHead = $window.FindName("TyreFrHead")
$tyreFrWear = $window.FindName("TyreFrWear")
$tyreFrTrack = $window.FindName("TyreFrTrack")
$tyreFrBar = $window.FindName("TyreFrBar")
$tyreFrMeta = $window.FindName("TyreFrMeta")
$tyreRlBox = $window.FindName("TyreRlBox")
$tyreRlHead = $window.FindName("TyreRlHead")
$tyreRlWear = $window.FindName("TyreRlWear")
$tyreRlTrack = $window.FindName("TyreRlTrack")
$tyreRlBar = $window.FindName("TyreRlBar")
$tyreRlMeta = $window.FindName("TyreRlMeta")
$tyreRrBox = $window.FindName("TyreRrBox")
$tyreRrHead = $window.FindName("TyreRrHead")
$tyreRrWear = $window.FindName("TyreRrWear")
$tyreRrTrack = $window.FindName("TyreRrTrack")
$tyreRrBar = $window.FindName("TyreRrBar")
$tyreRrMeta = $window.FindName("TyreRrMeta")

$carFwLeft = $window.FindName("CarFwLeft")
$carFwLeftFlap = $window.FindName("CarFwLeftFlap")
$carFwRight = $window.FindName("CarFwRight")
$carFwRightFlap = $window.FindName("CarFwRightFlap")
$carSuspFl = $window.FindName("CarSuspFl")
$carSuspFr = $window.FindName("CarSuspFr")
$carSuspRl = $window.FindName("CarSuspRl")
$carSuspRr = $window.FindName("CarSuspRr")
$carWheelFl = $window.FindName("CarWheelFl")
$carBrakeFl = $window.FindName("CarBrakeFl")
$carWheelFr = $window.FindName("CarWheelFr")
$carBrakeFr = $window.FindName("CarBrakeFr")
$carWheelRl = $window.FindName("CarWheelRl")
$carBrakeRl = $window.FindName("CarBrakeRl")
$carWheelRr = $window.FindName("CarWheelRr")
$carBrakeRr = $window.FindName("CarBrakeRr")
$carFloor = $window.FindName("CarFloor")
$carSidepodL = $window.FindName("CarSidepodL")
$carSidepodR = $window.FindName("CarSidepodR")
$carDiffuser = $window.FindName("CarDiffuser")
$carChassis = $window.FindName("CarChassis")
$carCockpit = $window.FindName("CarCockpit")
$carHalo = $window.FindName("CarHalo")
$carEngineCore = $window.FindName("CarEngineCore")
$carGearboxCore = $window.FindName("CarGearboxCore")
$carRearWing = $window.FindName("CarRearWing")
$carRearWingFlap = $window.FindName("CarRearWingFlap")

$racePanel = $window.FindName("RacePanel")
$fuelBox = $window.FindName("FuelBox")
$fuelTitleText = $window.FindName("FuelTitleText")
$fuelSemanticText = $window.FindName("FuelSemanticText")
$fuelHeadText = $window.FindName("FuelHeadText")
$fuelLapsText = $window.FindName("FuelLapsText")

$ersBox = $window.FindName("ErsBox")
$ersHeadText = $window.FindName("ErsHeadText")
$ersPctText = $window.FindName("ErsPctText")
$ersBarTrack = $window.FindName("ErsBarTrack")
$ersBarFill = $window.FindName("ErsBarFill")
$ersStateText = $window.FindName("ErsStateText")

$raceRadioBox = $window.FindName("RaceRadioBox")
$raceRadioTitle = $window.FindName("RaceRadioTitle")
$raceRadioText = $window.FindName("RaceRadioText")

$engineerPanel = $window.FindName("EngineerPanel")
$engAeroCard = $window.FindName("EngAeroCard")
$engAeroStatusTitle = $window.FindName("EngAeroStatusTitle")
$engAeroDetailsText = $window.FindName("EngAeroDetailsText")
$engPowertrainText = $window.FindName("EngPowertrainText")
$engTempCard = $window.FindName("EngTempCard")
$engTempsText = $window.FindName("EngTempsText")
$engInnerMotorText = $window.FindName("EngInnerMotorText")
$engBrakesTempText = $window.FindName("EngBrakesTempText")
$engTrackText = $window.FindName("EngTrackText")

$resizeOverlayLayer = $window.FindName("ResizeOverlayLayer")
$editModeOutline = $window.FindName("EditModeOutline")
$resizeThumbN = $window.FindName("ResizeThumbN")
$resizeThumbS = $window.FindName("ResizeThumbS")
$resizeThumbW = $window.FindName("ResizeThumbW")
$resizeThumbE = $window.FindName("ResizeThumbE")
$resizeThumbNW = $window.FindName("ResizeThumbNW")
$resizeThumbNE = $window.FindName("ResizeThumbNE")
$resizeThumbSW = $window.FindName("ResizeThumbSW")
$resizeThumbSE = $window.FindName("ResizeThumbSE")
$resizeCornerGripVisual = $window.FindName("ResizeCornerGripVisual")

$brushConv = New-Object System.Windows.Media.BrushConverter
$brushCache = @{}
function ToBrush([string]$hex) {
  if ([string]::IsNullOrWhiteSpace($hex)) { $hex = "#94A3B8" }
  if (-not $brushCache.ContainsKey($hex)) {
    try {
      $b = [System.Windows.Media.Brush]$brushConv.ConvertFromString($hex)
      if ($b.CanFreeze) { $b.Freeze() }
      $brushCache[$hex] = $b
    } catch {
      return ToBrush("#94A3B8")
    }
  }
  return $brushCache[$hex]
}

# Helper seguro para ler propriedades tanto de Dictionary<string,object> (JavaScriptSerializer)
# como Hashtable, IDictionary generico e PSCustomObject (ConvertFrom-Json) no Windows PowerShell 5.1.
# - Preserva booleanos $false e numericos 0 / 0.0.
# - Utiliza retorno nao enumerado (virgula unaria ,$val) para arrays/listas, impedindo array unrolling
#   do pipeline PowerShell 5.1 quando segments tem 1 unico segmento ou cars tem 1 unico carro.
function GetJsonProp($obj, [string]$key, $defaultVal = $null) {
  if ($null -eq $obj -or [string]::IsNullOrEmpty($key)) {
    if ($defaultVal -is [System.Array] -or ($defaultVal -is [System.Collections.ICollection] -and $defaultVal -isnot [System.Collections.IDictionary])) {
      return ,$defaultVal
    }
    return $defaultVal
  }
  if ($obj -is [string] -or $obj -is [ValueType] -or $obj -is [System.Array]) {
    if ($defaultVal -is [System.Array] -or ($defaultVal -is [System.Collections.ICollection] -and $defaultVal -isnot [System.Collections.IDictionary])) {
      return ,$defaultVal
    }
    return $defaultVal
  }

  $found = $false
  $val = $null

  if ($obj -is [System.Collections.IDictionary]) {
    if ($null -ne $obj.PSObject.Methods["ContainsKey"]) {
      $found = [bool]$obj.ContainsKey($key)
    } else {
      $found = [bool]([System.Collections.IDictionary]$obj).Contains($key)
    }
    if ($found) {
      $val = ([System.Collections.IDictionary]$obj)[$key]
    }
  } else {
    $psProps = $obj.PSObject.Properties
    if ($null -ne $psProps) {
      $p = $psProps[$key]
      if ($null -ne $p) {
        $found = $true
        $val = $p.Value
      }
    }
  }

  if (-not $found -or $null -eq $val) {
    if ($defaultVal -is [System.Array] -or ($defaultVal -is [System.Collections.ICollection] -and $defaultVal -isnot [System.Collections.IDictionary])) {
      return ,$defaultVal
    }
    return $defaultVal
  }

  if ($val -is [System.Array] -or ($val -is [System.Collections.ICollection] -and $val -isnot [System.Collections.IDictionary])) {
    return ,$val
  }
  return $val
}

# Diagnostico controlado, sanitizado e nao fatal (com deduplicacao e rate limiting) para IPC / Live Track Map.
$script:diagLastByKeyMs = @{}
$script:diagLastGlobalMs = [int64]0
$script:diagDedupIntervalMs = [int64]10000
$script:diagGlobalMinIntervalMs = [int64]1500

function ReportTrackMapDiagnostic([string]$msgType, [string]$funcName, $errRecord) {
  try {
    $nowMs = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if (($nowMs - $script:diagLastGlobalMs) -lt $script:diagGlobalMinIntervalMs) {
      return
    }
    $safeType = if ([string]::IsNullOrWhiteSpace($msgType)) { "unknown" } else { ($msgType -replace '[^a-zA-Z0-9_-]', '') }
    $safeFunc = if ([string]::IsNullOrWhiteSpace($funcName)) { "unknown" } else { ($funcName -replace '[^a-zA-Z0-9_-]', '') }
    $rawErr = if ($null -ne $errRecord -and $null -ne $errRecord.Exception) {
      [string]$errRecord.Exception.Message
    } elseif ($null -ne $errRecord) {
      [string]$errRecord
    } else {
      "Erro desconhecido"
    }
    $cleanErr = $rawErr -replace '[\r\n\t]+', ' '
    $cleanErr = $cleanErr -replace '(?i)(api[_-]?key|token|secret|password|bearer|authorization)\s*[:=]\s*\S+', '$1=[REDACTED]'
    $cleanErr = $cleanErr -replace '[A-Za-z]:\\[^\s:;]+', '[PATH]'
    $cleanErr = $cleanErr.Trim()
    if ($cleanErr.Length -gt 140) {
      $cleanErr = $cleanErr.Substring(0, 140)
    }
    $dedupKey = "$safeType|$safeFunc|$cleanErr"
    if ($script:diagLastByKeyMs.ContainsKey($dedupKey)) {
      $prevMs = [int64]$script:diagLastByKeyMs[$dedupKey]
      if (($nowMs - $prevMs) -lt $script:diagDedupIntervalMs) {
        return
      }
    }
    if ($script:diagLastByKeyMs.Count -ge 64) {
      $script:diagLastByKeyMs.Clear()
    }
    $script:diagLastByKeyMs[$dedupKey] = $nowMs
    $script:diagLastGlobalMs = $nowMs
    [Console]::Out.WriteLine("DIAG:TRACK_MAP:$safeType`:$safeFunc`:$cleanErr")
    [Console]::Out.Flush()
  } catch {}
}

# Dimensoes de referencia e limites minimos legiveis por modo (alinhados com F1_OVERLAY_MODE_DIMENSIONS em f1OverlayEngine.ts)
$script:modeDimensions = @{
  "compact"  = @{ RefW = 640.0; RefH = 156.0; MinW = 480.0; MinH = 118.0 }
  "race"     = @{ RefW = 860.0; RefH = 388.0; MinW = 560.0; MinH = 320.0 }
  "engineer" = @{ RefW = 900.0; RefH = 456.0; MinW = 600.0; MinH = 390.0 }
}

function GetModeDims([string]$modeName) {
  if ($script:modeDimensions.ContainsKey($modeName)) {
    return $script:modeDimensions[$modeName]
  }
  return $script:modeDimensions["race"]
}

# Estado do Live Track Map (dimensoes dinamicas adaptadas ao container real)
$script:trackCanvasW = 390.0
$script:trackCanvasH = 186.0
$script:trackCanvasPad = 16.0
$script:trackTransform = $null
$script:trackMapAvailable = $false
$script:trackMapFresh = $false
$script:trackRotationKey = ""
$script:trackRotationLocked = $false
$script:trackRotationDeg = 0
$script:retainedTrackBounds = $null
$script:retainedTrackBoundsKey = ""
$script:retainedTrackSessionTrackKey = ""
$script:retainedTrackUnsupportedTicks = 0
$script:lastKnownPlayerCarIdx = ""
$script:lastTrackObservedBuckets = 0
$script:lastTrackGeomBounds = $null
$script:lastTrackCurrentLap = 0
$script:trackPolylinesMain = New-Object System.Collections.Generic.List[System.Windows.Shapes.Shape]
$script:trackPolylinesCasing = New-Object System.Collections.Generic.List[System.Windows.Shapes.Shape]
$script:trackStartLineShape = $null
$script:lastTrackGeomMsg = $null
$script:lastTrackCars = @()
$script:lastPlayerPos = 0
$script:lastTrackSessionUID = ""
$script:lastTrackMapStats = $null
$script:diagLastStatsSig = ""
$script:diagLastStatsMs = [int64]0

# Recursos WPF pre-alocados e congelados (ZERO alocacao por tick e 100% compativel com Windows PowerShell 5.1)
$script:emptyDashArray = New-Object System.Windows.Media.DoubleCollection
if ($script:emptyDashArray.CanFreeze) { $script:emptyDashArray.Freeze() }
$script:pitHaloDashArray = New-Object System.Windows.Media.DoubleCollection
[void]$script:pitHaloDashArray.Add(2.0)
[void]$script:pitHaloDashArray.Add(2.0)
if ($script:pitHaloDashArray.CanFreeze) { $script:pitHaloDashArray.Freeze() }
$script:labelBorderThick10 = New-Object System.Windows.Thickness(1.0)
$script:labelBorderThick14 = New-Object System.Windows.Thickness(1.4)

# Pool pre-alocado de 24 marcadores de carros (ZERO alocacao de objetos WPF por tick - constante: 24 * 4 = 96 elementos)
$script:carSlots = New-Object System.Collections.Generic.List[object]
for ($ci = 0; $ci -lt 24; $ci++) {
  $halo = New-Object System.Windows.Shapes.Ellipse
  $halo.Width = 20.0
  $halo.Height = 20.0
  $halo.StrokeThickness = 1.9
  $halo.Fill = [System.Windows.Media.Brushes]::Transparent
  $halo.Stroke = ToBrush("#FFFFFF")
  $halo.StrokeDashArray = $script:emptyDashArray
  $halo.IsHitTestVisible = $false
  $halo.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($halo)

  $leader = New-Object System.Windows.Shapes.Line
  $leader.Stroke = ToBrush("#AA94A3B8")
  $leader.StrokeThickness = 1.0
  $leader.IsHitTestVisible = $false
  $leader.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($leader)

  $dot = New-Object System.Windows.Shapes.Ellipse
  $dot.Width = 9.2
  $dot.Height = 9.2
  $dot.StrokeThickness = 1.5
  $dot.Fill = ToBrush("#94A3B8")
  $dot.Stroke = ToBrush("#020712")
  $dot.IsHitTestVisible = $false
  $dot.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($dot)

  $lbl = New-Object System.Windows.Controls.TextBlock
  $lbl.FontFamily = New-Object System.Windows.Media.FontFamily("Consolas, Lucida Console, Segoe UI")
  $lbl.FontSize = 8.8
  $lbl.FontWeight = [System.Windows.FontWeights]::Bold
  $lbl.Foreground = ToBrush("#F1F5F9")
  $lbl.IsHitTestVisible = $false

  $lblBox = New-Object System.Windows.Controls.Border
  $lblBox.CornerRadius = New-Object System.Windows.CornerRadius(2.5)
  $lblBox.Background = ToBrush("#E6020712")
  $lblBox.BorderBrush = ToBrush("#88475569")
  $lblBox.BorderThickness = New-Object System.Windows.Thickness(1.0)
  $lblBox.Padding = New-Object System.Windows.Thickness(3.5, 0.8, 3.5, 0.8)
  $lblBox.Child = $lbl
  $lblBox.IsHitTestVisible = $false
  $lblBox.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($lblBox)

  $script:carSlots.Add(@{
    Halo = $halo
    Leader = $leader
    Dot = $dot
    LabelBox = $lblBox
    Label = $lbl
  })
}

$script:isLocked = $true
$script:autoHide = $false
$script:telemetryActive = $false
$script:hwnd = [IntPtr]::Zero
$script:currentMode = "race"
$script:currentTheme = "cyan"
$script:currentOpacity = 0.90
$script:currentScale = 1.0
$script:currentUiScale = 1.0
$script:currentRev = 0
$script:lastAppliedLayoutNarrow = $false
$script:lastErsPct = -1
$script:lastTyreWears = @{ "fl" = 0; "fr" = 0; "rl" = 0; "rr" = 0 }
$script:lastWearAvailable = $false

$script:themePrimaryHex = "#00F3FF"
$script:themeAccentHex = "#FF9900"
$script:themeTextStrongHex = "#F0FDFF"
$script:themeTextMutedHex = "#A5F3FC"
$script:themeCardBgHex = "#020712"
$script:themeElevatedBgHex = "#040D1A"
$script:themeCardBorderHex = "#3800F3FF"

function GetVirtualScreenRect() {
  $vLeft = 0.0; $vTop = 0.0; $vWidth = 1920.0; $vHeight = 1080.0
  try {
    $vLeft = [double][System.Windows.SystemParameters]::VirtualScreenLeft
    $vTop = [double][System.Windows.SystemParameters]::VirtualScreenTop
    $vWidth = [double][System.Windows.SystemParameters]::VirtualScreenWidth
    $vHeight = [double][System.Windows.SystemParameters]::VirtualScreenHeight
  } catch {}
  if ($vWidth -le 200.0) { $vWidth = 1920.0 }
  if ($vHeight -le 200.0) { $vHeight = 1080.0 }
  return @{ Left = $vLeft; Top = $vTop; Width = $vWidth; Height = $vHeight }
}

# Garante que a overlay redimensionada ou movida permanece sempre dentro da area visivel do ecra virtual
# (suporta multiplos monitores, coordenadas negativas e diferentes fatores DPI)
function ClampWindowGeometry([double]$reqX, [double]$reqY, [double]$reqW, [double]$reqH, [string]$modeName) {
  $dims = GetModeDims $modeName
  $scr = GetVirtualScreenRect
  $maxW = [Math]::Max($dims.MinW, ($scr.Width - 16.0))
  $maxH = [Math]::Max($dims.MinH, ($scr.Height - 16.0))

  $safeW = [Math]::Round([Math]::Min($maxW, [Math]::Max($dims.MinW, $reqW)))
  $safeH = [Math]::Round([Math]::Min($maxH, [Math]::Max($dims.MinH, $reqH)))

  $minX = $scr.Left + 4.0
  $maxX = [Math]::Max($minX, ($scr.Left + $scr.Width) - $safeW - 4.0)
  $minY = $scr.Top + 4.0
  $maxY = [Math]::Max($minY, ($scr.Top + $scr.Height) - $safeH - 4.0)

  $safeX = [Math]::Round([Math]::Min($maxX, [Math]::Max($minX, $reqX)))
  $safeY = [Math]::Round([Math]::Min($maxY, [Math]::Max($minY, $reqY)))

  return @{ X = $safeX; Y = $safeY; W = $safeW; H = $safeH }
}

# Devolve fator DPI fisico (apenas informativo; todas as dimensoes WPF de janela sao em unidades logicas DIP)
function GetDpiScaleFactor() {
  try {
    $src = [System.Windows.PresentationSource]::FromVisual($window)
    if ($null -ne $src -and $null -ne $src.CompositionTarget) {
      $m11 = [double]$src.CompositionTarget.TransformToDevice.M11
      if ((-not [double]::IsNaN($m11)) -and $m11 -gt 0.25) { return $m11 }
    }
  } catch {}
  return 1.0
}

# Devolve dimensoes logicas WPF efetivamente aplicadas (evita reportar altura solicitada quando coerida por MinHeight)
function GetActualWindowLogicalSize() {
  $aw = [double]$window.ActualWidth
  $ah = [double]$window.ActualHeight
  $w = if ((-not [double]::IsNaN($aw)) -and $aw -gt 1.0) { $aw } else { [double]$window.Width }
  $h = if ((-not [double]::IsNaN($ah)) -and $ah -gt 1.0) { $ah } else { [double]$window.Height }
  return @{ W = [Math]::Round($w); H = [Math]::Round($h) }
}

# Mede a altura logica exata necessaria pelo conteudo compacto (preserva SizeToContent="Manual", zero espaco vazio)
function MeasureCompactDesiredHeight([double]$targetW) {
  $dims = GetModeDims "compact"
  $fallbackH = $dims.RefH * [Math]::Min(1.50, [Math]::Max(0.75, $script:currentScale))
  try {
    if ($null -ne $rootBorder) {
      $avail = New-Object System.Windows.Size([Math]::Max($dims.MinW, $targetW), [double]::PositiveInfinity)
      $rootBorder.Measure($avail)
      $dh = [double]$rootBorder.DesiredSize.Height
      if ((-not [double]::IsNaN($dh)) -and (-not [double]::IsInfinity($dh)) -and $dh -ge 80.0 -and $dh -le 420.0) {
        return [Math]::Ceiling($dh) + 2.0
      }
    }
  } catch {}
  return [Math]::Round($fallbackH)
}

function RefreshScaleBadgeFromActual() {
  try {
    $act = GetActualWindowLogicalSize
    $pctInt = [int][Math]::Round($script:currentScale * 100.0)
    $wInt = [int]$act.W
    $hInt = [int]$act.H
    $scaleText.Text = "$pctInt% $SYM_DOT $($wInt)x$($hInt)"
  } catch {}
}

function EmitBoundsNow() {
  try {
    $act = GetActualWindowLogicalSize
    $x = [int][Math]::Round($window.Left)
    $y = [int][Math]::Round($window.Top)
    $w = [int]$act.W
    $h = [int]$act.H
    $scStr = $script:currentScale.ToString("0.00", $INV_CULTURE)
    $lkInt = if ($script:isLocked) { 1 } else { 0 }
    [Console]::Out.WriteLine("BOUNDS:$x,$y,$w,$h,$scStr,$lkInt")
    [Console]::Out.WriteLine("POS:$x,$y")
    [Console]::Out.Flush()
  } catch {}
}

function EmitConfigAck([int]$revVal) {
  try {
    $act = GetActualWindowLogicalSize
    $x = [int][Math]::Round($window.Left)
    $y = [int][Math]::Round($window.Top)
    $w = [int]$act.W
    $h = [int]$act.H
    $scStr = $script:currentScale.ToString("0.00", $INV_CULTURE)
    $opStr = $script:currentOpacity.ToString("0.00", $INV_CULTURE)
    $lkInt = if ($script:isLocked) { 1 } else { 0 }
    [Console]::Out.WriteLine("ACK:$revVal|$($script:currentMode)|$lkInt|$scStr|$w|$h|$x|$y|$opStr|$($script:currentTheme)")
    [Console]::Out.Flush()
  } catch {}
}

# Atualiza largura das barras proporcionais (ERS e desgaste de pneus) consoante largura real do container
function RefreshProportionalMeters() {
  try {
    if ($script:lastErsPct -ge 0 -and $null -ne $ersBarTrack -and $null -ne $ersBarFill) {
      $trackW = if ($ersBarTrack.ActualWidth -gt 20.0) { [double]$ersBarTrack.ActualWidth } else { 190.0 }
      $ersBarFill.Width = [Math]::Max(2.0, ($trackW * ([Math]::Min(100, [Math]::Max(0, $script:lastErsPct)) / 100.0)))
    }
    $tyreTrackPairs = @(
      @("fl", $tyreFlTrack, $tyreFlBar),
      @("fr", $tyreFrTrack, $tyreFrBar),
      @("rl", $tyreRlTrack, $tyreRlBar),
      @("rr", $tyreRrTrack, $tyreRrBar)
    )
    foreach ($pair in $tyreTrackPairs) {
      $k = $pair[0]; $trk = $pair[1]; $bar = $pair[2]
      $wVal = [int]$script:lastTyreWears[$k]
      if ($script:telemetryActive -and $script:lastWearAvailable -and $null -ne $trk -and $null -ne $bar) {
        $tw = if ($trk.ActualWidth -gt 16.0) { [double]$trk.ActualWidth } else { 88.0 }
        $bar.Width = [Math]::Min($tw, [Math]::Max(3.0, ($tw * ($wVal / 100.0))))
      } elseif ($null -ne $bar) {
        $bar.Width = 0.0
      }
    }
  } catch {}
}

# Adapta layout responsivo (2 colunas largas vs empilhamento estreito, Compact Fit exato sem Row "*" vazio, escala segura)
function ApplyResponsiveLayout([double]$winW, [double]$winH, [string]$modeName) {
  $dims = GetModeDims $modeName
  $window.MinWidth = $dims.MinW
  $window.MinHeight = $dims.MinH

  # Escala tipografica proporcional com piso legivel (0.78 em compacto para compact fit; 0.82 em corrida/engenheiro)
  $ratioW = $winW / $dims.RefW
  $ratioH = $winH / $dims.RefH
  $effScale = if ($modeName -eq "compact") {
    [Math]::Min(1.50, [Math]::Max(0.75, $ratioW))
  } else {
    [Math]::Min(1.50, [Math]::Max(0.75, [Math]::Min($ratioW, $ratioH)))
  }
  $uiFloor = if ($modeName -eq "compact") { 0.78 } else { 0.82 }
  $uiScale = [Math]::Min(1.50, [Math]::Max($uiFloor, $effScale))
  $script:currentScale = [Math]::Round($effScale, 2)
  $script:currentUiScale = $uiScale

  $rootScale.ScaleX = $uiScale
  $rootScale.ScaleY = $uiScale
  if ($null -ne $raceControlAlertScale) {
    $raceControlAlertScale.ScaleX = $uiScale
    $raceControlAlertScale.ScaleY = $uiScale
  }

  # Visibilidade dos 3 modos + colapso real de Row 3 (RootMainBodyRow = 0px em compacto, 1* em corrida/engenheiro)
  if ($modeName -eq "compact") {
    $compactBar.Visibility = [System.Windows.Visibility]::Visible
    $mainBodyGrid.Visibility = [System.Windows.Visibility]::Collapsed
    $racePanel.Visibility = [System.Windows.Visibility]::Collapsed
    $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
    if ($null -ne $rootMainBodyRow) {
      $rootMainBodyRow.Height = New-Object System.Windows.GridLength(0, [System.Windows.GridUnitType]::Pixel)
    }
  } elseif ($modeName -eq "engineer") {
    $compactBar.Visibility = [System.Windows.Visibility]::Collapsed
    $mainBodyGrid.Visibility = [System.Windows.Visibility]::Visible
    $racePanel.Visibility = [System.Windows.Visibility]::Visible
    $engineerPanel.Visibility = [System.Windows.Visibility]::Visible
    if ($null -ne $rootMainBodyRow) {
      $rootMainBodyRow.Height = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
    }
  } else {
    $compactBar.Visibility = [System.Windows.Visibility]::Collapsed
    $mainBodyGrid.Visibility = [System.Windows.Visibility]::Visible
    $racePanel.Visibility = [System.Windows.Visibility]::Visible
    $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
    if ($null -ne $rootMainBodyRow) {
      $rootMainBodyRow.Height = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
    }
  }

  # Alterna entre 2 colunas horizontais (janelas largas) e empilhamento vertical limpo (janelas estreitas)
  $innerLogicalW = $winW / $uiScale
  $isNarrow = ($innerLogicalW -lt 640.0) -and ($modeName -ne "compact")
  if ($isNarrow -ne $script:lastAppliedLayoutNarrow) {
    $script:lastAppliedLayoutNarrow = $isNarrow
    if ($isNarrow) {
      $mainLeftCol.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
      $mainGapCol.Width = New-Object System.Windows.GridLength(0, [System.Windows.GridUnitType]::Pixel)
      $mainRightCol.Width = New-Object System.Windows.GridLength(0, [System.Windows.GridUnitType]::Pixel)
      $mainTopRow.Height = New-Object System.Windows.GridLength(0.95, [System.Windows.GridUnitType]::Star)
      $mainBottomRow.Height = New-Object System.Windows.GridLength(1.05, [System.Windows.GridUnitType]::Star)
      [System.Windows.Controls.Grid]::SetRow($trackMapPanel, 0)
      [System.Windows.Controls.Grid]::SetColumn($trackMapPanel, 0)
      $trackMapPanel.Margin = New-Object System.Windows.Thickness(0, 0, 0, 4)
      [System.Windows.Controls.Grid]::SetRow($carHubFrame, 1)
      [System.Windows.Controls.Grid]::SetColumn($carHubFrame, 0)
    } else {
      $mainLeftCol.Width = New-Object System.Windows.GridLength(1.02, [System.Windows.GridUnitType]::Star)
      $mainGapCol.Width = New-Object System.Windows.GridLength(6, [System.Windows.GridUnitType]::Pixel)
      $mainRightCol.Width = New-Object System.Windows.GridLength(1.08, [System.Windows.GridUnitType]::Star)
      $mainTopRow.Height = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
      $mainBottomRow.Height = New-Object System.Windows.GridLength(0, [System.Windows.GridUnitType]::Pixel)
      [System.Windows.Controls.Grid]::SetRow($trackMapPanel, 0)
      [System.Windows.Controls.Grid]::SetColumn($trackMapPanel, 0)
      $trackMapPanel.Margin = New-Object System.Windows.Thickness(0)
      [System.Windows.Controls.Grid]::SetRow($carHubFrame, 0)
      [System.Windows.Controls.Grid]::SetColumn($carHubFrame, 2)
    }
  }

  $pctInt = [int][Math]::Round($script:currentScale * 100.0)
  $wInt = [int][Math]::Round($winW)
  $hInt = [int][Math]::Round($winH)
  $scaleText.Text = "$pctInt% $SYM_DOT $($wInt)x$($hInt)"
}

function ApplyLockVisualState([bool]$lockedFlag) {
  $script:isLocked = $lockedFlag
  if ($script:hwnd -ne [IntPtr]::Zero) {
    [StarkF1OverlayWin32]::ApplyOverlayStyle($script:hwnd, $script:isLocked)
  }
  if ($script:isLocked) {
    $lockText.Text = "CLICK-THROUGH"
    $lockText.Foreground = ToBrush("#34D399")
    $resizeOverlayLayer.Visibility = [System.Windows.Visibility]::Collapsed
    $unlockedControlsBar.Visibility = [System.Windows.Visibility]::Collapsed
  } else {
    $lockText.Text = "MOVER / REDIM."
    $lockText.Foreground = ToBrush("#FF9900")
    $resizeOverlayLayer.Visibility = [System.Windows.Visibility]::Visible
    $unlockedControlsBar.Visibility = [System.Windows.Visibility]::Visible
  }
}

# Reprojeta mapa de pista sempre que o palco mudar de dimensoes (redimensionamento ao vivo sem deformacao; Canvas estica nativamente)
function SyncTrackMapCanvasSizeAndRedraw() {
  try {
    if ($null -eq $trackMapCanvasHost) { return }
    if ($script:currentMode -eq "compact") { return }
    $aw = [double]$trackMapCanvasHost.ActualWidth
    $ah = [double]$trackMapCanvasHost.ActualHeight
    if ($aw -lt 60.0 -or $ah -lt 45.0) { return }
    $deltaW = [Math]::Abs($aw - $script:trackCanvasW)
    $deltaH = [Math]::Abs($ah - $script:trackCanvasH)
    if ($deltaW -lt 2.0 -and $deltaH -lt 2.0) { return }

    $script:trackCanvasW = $aw
    $script:trackCanvasH = $ah

    if ($null -ne $script:lastTrackGeomMsg) {
      RenderTrackMapGeometry $script:lastTrackGeomMsg
    }
  } catch {}
}

$trackMapCanvasHost.Add_SizeChanged({
  SyncTrackMapCanvasSizeAndRedraw
})

$ersBarTrack.Add_SizeChanged({
  RefreshProportionalMeters
})

# Verifica se um clique veio de um Thumb de redimensionamento ou Button (evita conflito com DragMove)
function IsInteractiveChildSource($origSource) {
  $cur = $origSource
  $depth = 0
  while ($null -ne $cur -and $depth -lt 16) {
    if ($cur -is [System.Windows.Controls.Primitives.Thumb] -or $cur -is [System.Windows.Controls.Primitives.ButtonBase]) {
      return $true
    }
    try {
      if ($cur -is [System.Windows.Media.Visual] -or $cur -is [System.Windows.Media.Media3D.Visual3D]) {
        $cur = [System.Windows.Media.VisualTreeHelper]::GetParent($cur)
      } else {
        $cur = [System.Windows.LogicalTreeHelper]::GetParent($cur)
      }
    } catch {
      break
    }
    $depth++
  }
  return $false
}

# Arrastar livremente a janela quando estiver no modo MOVER ($script:isLocked -eq $false)
$window.Add_MouseLeftButtonDown({
  param($sender, $e)
  if ($script:isLocked) { return }
  if (IsInteractiveChildSource $e.OriginalSource) { return }
  try {
    $window.DragMove()
    $clamped = ClampWindowGeometry $window.Left $window.Top $window.Width $window.Height $script:currentMode
    $window.Left = $clamped.X
    $window.Top = $clamped.Y
    EmitBoundsNow
  } catch {}
})

# Handler generico de redimensionamento livre pelos 4 cantos e 4 extremidades
function HandleFreeResizeDelta([string]$edgeCode, [double]$dx, [double]$dy) {
  if ($script:isLocked) { return }
  $dims = GetModeDims $script:currentMode
  $scr = GetVirtualScreenRect
  $maxW = [Math]::Max($dims.MinW, ($scr.Width - 16.0))
  $maxH = [Math]::Max($dims.MinH, ($scr.Height - 16.0))

  $curL = [double]$window.Left
  $curT = [double]$window.Top
  $curW = [double]$window.Width
  $curH = [double]$window.Height

  $newL = $curL
  $newT = $curT
  $newW = $curW
  $newH = $curH

  if ($edgeCode.Contains("E")) {
    $newW = [Math]::Min($maxW, [Math]::Max($dims.MinW, ($curW + $dx)))
  }
  if ($edgeCode.Contains("S")) {
    $newH = [Math]::Min($maxH, [Math]::Max($dims.MinH, ($curH + $dy)))
  }
  if ($edgeCode.Contains("W")) {
    $candW = [Math]::Min($maxW, [Math]::Max($dims.MinW, ($curW - $dx)))
    $appliedDeltaW = $curW - $candW
    $newL = $curL + $appliedDeltaW
    $newW = $candW
  }
  if ($edgeCode.Contains("N")) {
    $candH = [Math]::Min($maxH, [Math]::Max($dims.MinH, ($curH - $dy)))
    $appliedDeltaH = $curH - $candH
    $newT = $curT + $appliedDeltaH
    $newH = $candH
  }

  $clamped = ClampWindowGeometry $newL $newT $newW $newH $script:currentMode
  $window.Left = $clamped.X
  $window.Top = $clamped.Y
  $window.Width = $clamped.W
  $window.Height = $clamped.H

  ApplyResponsiveLayout $clamped.W $clamped.H $script:currentMode
  RefreshProportionalMeters
}

$thumbBindings = @(
  @($resizeThumbN, "N"),
  @($resizeThumbS, "S"),
  @($resizeThumbW, "W"),
  @($resizeThumbE, "E"),
  @($resizeThumbNW, "NW"),
  @($resizeThumbNE, "NE"),
  @($resizeThumbSW, "SW"),
  @($resizeThumbSE, "SE")
)

foreach ($tb in $thumbBindings) {
  $thumbCtrl = $tb[0]
  $edgeTag = $tb[1]
  $thumbCtrl.Tag = $edgeTag
  $thumbCtrl.Add_DragDelta({
    param($s, $e)
    HandleFreeResizeDelta ([string]$s.Tag) ([double]$e.HorizontalChange) ([double]$e.VerticalChange)
  })
  $thumbCtrl.Add_DragCompleted({
    $window.UpdateLayout()
    RefreshScaleBadgeFromActual
    SyncTrackMapCanvasSizeAndRedraw
    RefreshProportionalMeters
    EmitBoundsNow
  })
}

# Controlos inline discretos na janela desbloqueada (-, +, TRAVAR)
$btnQuickMinus.Add_Click({
  if ($script:isLocked) { return }
  $dims = GetModeDims $script:currentMode
  $nextScale = [Math]::Max(0.75, [Math]::Round(($script:currentScale - 0.10), 2))
  $reqW = $dims.RefW * $nextScale
  $reqH = $dims.RefH * $nextScale
  $clamped = ClampWindowGeometry $window.Left $window.Top $reqW $reqH $script:currentMode
  ApplyResponsiveLayout $clamped.W $clamped.H $script:currentMode
  if ($script:currentMode -eq "compact") {
    $measuredH = MeasureCompactDesiredHeight $clamped.W
    $clamped = ClampWindowGeometry $clamped.X $clamped.Y $clamped.W $measuredH "compact"
  }
  $window.Left = $clamped.X
  $window.Top = $clamped.Y
  $window.Width = $clamped.W
  $window.Height = $clamped.H
  $window.UpdateLayout()
  RefreshScaleBadgeFromActual
  SyncTrackMapCanvasSizeAndRedraw
  RefreshProportionalMeters
  EmitBoundsNow
})

$btnQuickPlus.Add_Click({
  if ($script:isLocked) { return }
  $dims = GetModeDims $script:currentMode
  $nextScale = [Math]::Min(1.50, [Math]::Round(($script:currentScale + 0.10), 2))
  $reqW = $dims.RefW * $nextScale
  $reqH = $dims.RefH * $nextScale
  $clamped = ClampWindowGeometry $window.Left $window.Top $reqW $reqH $script:currentMode
  ApplyResponsiveLayout $clamped.W $clamped.H $script:currentMode
  if ($script:currentMode -eq "compact") {
    $measuredH = MeasureCompactDesiredHeight $clamped.W
    $clamped = ClampWindowGeometry $clamped.X $clamped.Y $clamped.W $measuredH "compact"
  }
  $window.Left = $clamped.X
  $window.Top = $clamped.Y
  $window.Width = $clamped.W
  $window.Height = $clamped.H
  $window.UpdateLayout()
  RefreshScaleBadgeFromActual
  SyncTrackMapCanvasSizeAndRedraw
  RefreshProportionalMeters
  EmitBoundsNow
})

$btnQuickLock.Add_Click({
  ApplyLockVisualState $true
  try {
    [Console]::Out.WriteLine("LOCK:1")
    [Console]::Out.Flush()
  } catch {}
  EmitBoundsNow
})

$window.Add_SourceInitialized({
  try {
    $interop = New-Object System.Windows.Interop.WindowInteropHelper($window)
    $script:hwnd = $interop.Handle
    ApplyLockVisualState $script:isLocked
    [Console]::Out.WriteLine("READY")
    [Console]::Out.Flush()
  } catch {
    $msg = $_.Exception.Message -replace '[\r\n]+', ' '
    [Console]::Out.WriteLine("ERR:SOURCE_INIT_FAILED:$msg")
    [Console]::Out.Flush()
  }
})

# Fila concorrente e leitor assincrono no stream standard input capturado na thread principal
$inQueue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$stdinStreamReader = $null
try {
  $rawStdinStream = [Console]::OpenStandardInput()
  if ($null -ne $rawStdinStream) {
    $stdinStreamReader = New-Object System.IO.StreamReader($rawStdinStream, [System.Text.Encoding]::UTF8)
  }
} catch {}

$stdinRunspace = [runspacefactory]::CreateRunspace()
$stdinRunspace.Open()
$stdinRunspace.SessionStateProxy.SetVariable('inQueue', $inQueue)
$stdinRunspace.SessionStateProxy.SetVariable('stdinStreamReader', $stdinStreamReader)
$psReader = [powershell]::Create()
$psReader.Runspace = $stdinRunspace
[void]$psReader.AddScript({
  try {
    $reader = $stdinStreamReader
    if ($null -eq $reader) {
      $reader = [Console]::In
    }
    while ($true) {
      $line = $reader.ReadLine()
      if ($null -eq $line) {
        Start-Sleep -Milliseconds 120
        continue
      }
      if ($line.Length -gt 0 -and $line.Length -le 262144) {
        $inQueue.Enqueue($line)
        if ($line -eq "CMD:EXIT") {
          break
        }
      }
    }
  } catch {
    # Watchdog do processo pai garante fecho seguro sem enviar CMD:EXIT falso
  }
})
$asyncHandle = $psReader.BeginInvoke()

$jsonSerializer = $null
try {
  $jsonSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
  $jsonSerializer.MaxJsonLength = 262144
} catch {}

# Harmonizacao completa dos 4 temas STARK OS (cyan, gold, crimson, emerald)
function ApplyTheme([string]$rawThemeName, [double]$opacityVal) {
  $themeName = if ($null -ne $rawThemeName -and $rawThemeName.Trim().Length -gt 0) {
    $rawThemeName.Trim().ToLowerInvariant()
  } else {
    "cyan"
  }

  $clampedOp = [Math]::Min(1.0, [Math]::Max(0.35, $opacityVal))
  $script:currentOpacity = [Math]::Round($clampedOp, 2)
  $alphaInt = [int][Math]::Min(255, [Math]::Max(95, [Math]::Round($clampedOp * 255)))
  $alphaHex = $alphaInt.ToString("X2")

  $primaryHex = "#00F3FF"
  $accentHex = "#FF9900"
  $bgBaseHex = "030B17"
  $cardBgHex = "#020712"
  $elevatedBgHex = "#040D1A"
  $headerBgHex = "#1400F3FF"
  $borderStrongHex = "#8800F3FF"
  $borderCardHex = "#3800F3FF"
  $textStrongHex = "#F0FDFF"
  $textMutedHex = "#A5F3FC"
  $chassisFillHex = "#0A1E2E"

  if ($themeName -eq "gold") {
    $primaryHex = "#FBBF24"
    $accentHex = "#00E5FF"
    $bgBaseHex = "110B04"
    $cardBgHex = "#120B03"
    $elevatedBgHex = "#1B1105"
    $headerBgHex = "#18FBBF24"
    $borderStrongHex = "#99FBBF24"
    $borderCardHex = "#44FBBF24"
    $textStrongHex = "#FFFBEB"
    $textMutedHex = "#FDE68A"
    $chassisFillHex = "#291B07"
  } elseif ($themeName -eq "crimson") {
    $primaryHex = "#F87171"
    $accentHex = "#FBBF24"
    $bgBaseHex = "130407"
    $cardBgHex = "#130406"
    $elevatedBgHex = "#1D060A"
    $headerBgHex = "#18F87171"
    $borderStrongHex = "#99F87171"
    $borderCardHex = "#44F87171"
    $textStrongHex = "#FFF1F2"
    $textMutedHex = "#FECACA"
    $chassisFillHex = "#2D0B12"
  } elseif ($themeName -eq "emerald") {
    $primaryHex = "#34D399"
    $accentHex = "#38BDF8"
    $bgBaseHex = "03120D"
    $cardBgHex = "#02100B"
    $elevatedBgHex = "#041912"
    $headerBgHex = "#1634D399"
    $borderStrongHex = "#9934D399"
    $borderCardHex = "#4434D399"
    $textStrongHex = "#ECFDF5"
    $textMutedHex = "#A7F3D0"
    $chassisFillHex = "#07271C"
  }

  $script:currentTheme = $themeName
  $script:themePrimaryHex = $primaryHex
  $script:themeAccentHex = $accentHex
  $script:themeTextStrongHex = $textStrongHex
  $script:themeTextMutedHex = $textMutedHex
  $script:themeCardBgHex = $cardBgHex
  $script:themeElevatedBgHex = $elevatedBgHex
  $script:themeCardBorderHex = $borderCardHex

  # Painel raiz e barras principais
  $rootBorder.Background = ToBrush("#$alphaHex$bgBaseHex")
  $rootBorder.BorderBrush = ToBrush($borderStrongHex)
  $headerBar.Background = ToBrush($headerBgHex)
  $headerBar.BorderBrush = ToBrush($borderCardHex)
  $compactBar.Background = ToBrush($cardBgHex)
  $compactBar.BorderBrush = ToBrush($borderCardHex)

  # Cabecalho e badges
  $titleText.Foreground = ToBrush($primaryHex)
  $posLapBadge.Background = ToBrush($cardBgHex)
  $posLapBadge.BorderBrush = ToBrush($borderCardHex)
  $posLapText.Foreground = ToBrush($textStrongHex)
  $gapAheadText.Foreground = ToBrush($primaryHex)
  $gapBehindText.Foreground = ToBrush($textMutedHex)
  $gapLeaderText.Foreground = ToBrush($textStrongHex)
  $drsBadge.Background = ToBrush($cardBgHex)
  $drsBadge.BorderBrush = ToBrush($borderCardHex)
  $scaleBadge.Background = ToBrush($cardBgHex)
  $scaleBadge.BorderBrush = ToBrush($borderCardHex)
  $scaleText.Foreground = ToBrush($textMutedHex)
  $lockBadge.Background = ToBrush($headerBgHex)
  $lockBadge.BorderBrush = ToBrush($borderCardHex)
  $speedGearRpmText.Foreground = ToBrush($textStrongHex)
  $compoundCompactText.Foreground = ToBrush($accentHex)
  $compactFuelErsText.Foreground = ToBrush($textMutedHex)
  $carCompoundText.Foreground = ToBrush($accentHex)

  foreach ($qbtn in @($btnQuickMinus, $btnQuickPlus)) {
    if ($null -ne $qbtn) {
      $qbtn.Background = ToBrush($headerBgHex)
      $qbtn.BorderBrush = ToBrush($borderStrongHex)
      $qbtn.Foreground = ToBrush($textStrongHex)
    }
  }

  # Cartoes Pit Wall
  foreach ($box in @($carHubFrame, $fuelBox, $ersBox, $raceRadioBox)) {
    if ($null -ne $box) {
      $box.Background = ToBrush($cardBgHex)
      $box.BorderBrush = ToBrush($borderCardHex)
    }
  }
  foreach ($tbox in @($tyreFlBox, $tyreFrBox, $tyreRlBox, $tyreRrBox, $compactTyreFlBox, $compactTyreFrBox, $compactTyreRlBox, $compactTyreRrBox)) {
    if ($null -ne $tbox) {
      $tbox.Background = ToBrush($elevatedBgHex)
      if (-not $script:telemetryActive) {
        $tbox.BorderBrush = ToBrush($borderCardHex)
      }
    }
  }

  $carDiagramTitle.Foreground = ToBrush($primaryHex)
  $fuelTitleText.Foreground = ToBrush($textMutedHex)
  $ersHeadText.Foreground = ToBrush($accentHex)
  $raceRadioTitle.Foreground = ToBrush($primaryHex)

  # Monocoque central sincronizado com tema (zonas de dano sao sempre semanticas)
  $carChassis.Fill = ToBrush($chassisFillHex)
  $carChassis.Stroke = ToBrush($primaryHex)
  $carCockpit.Fill = ToBrush($cardBgHex)
  $carCockpit.Stroke = ToBrush($primaryHex)
  $carHalo.Stroke = ToBrush($primaryHex)
  foreach ($susp in @($carSuspFl, $carSuspFr, $carSuspRl, $carSuspRr)) {
    if ($null -ne $susp) {
      $susp.Stroke = ToBrush("#64748B")
    }
  }

  # Painel Engineer
  $engineerPanel.Background = ToBrush($cardBgHex)
  $engineerPanel.BorderBrush = ToBrush($borderCardHex)
  foreach ($ecard in @($engAeroCard, $engTempCard)) {
    if ($null -ne $ecard) {
      $ecard.Background = ToBrush($elevatedBgHex)
      $ecard.BorderBrush = ToBrush($borderCardHex)
    }
  }
  $engAeroDetailsText.Foreground = ToBrush($textStrongHex)
  $engPowertrainText.Foreground = ToBrush($textMutedHex)
  $engTempsText.Foreground = ToBrush($textMutedHex)
  $engInnerMotorText.Foreground = ToBrush($textStrongHex)
  $engBrakesTempText.Foreground = ToBrush($textMutedHex)
  $engTrackText.Foreground = ToBrush($textStrongHex)

  # Live Track Map sincronizado com os 4 temas
  if ($null -ne $trackMapPanel) {
    $trackMapPanel.Background = ToBrush($cardBgHex)
    $trackMapPanel.BorderBrush = ToBrush($borderCardHex)
    $trackMapTitleText.Foreground = ToBrush($primaryHex)
    $trackMapCircuitText.Foreground = ToBrush($textStrongHex)
    $trackMapMetaText.Foreground = ToBrush($textMutedHex)
    $trackMapStatusBadge.Background = ToBrush($headerBgHex)
    $trackMapStatusBadge.BorderBrush = ToBrush($borderCardHex)
    $trackMapCanvasFrame.Background = ToBrush($elevatedBgHex)
    $trackMapCanvasFrame.BorderBrush = ToBrush($borderCardHex)
    $trackStrokeBrush = if ($script:trackMapFresh) { ToBrush($primaryHex) } else { ToBrush($borderStrongHex) }
    $trackCasingBrush = ToBrush($borderCardHex)
    foreach ($pl in $script:trackPolylinesMain) {
      if ($null -ne $pl) {
        if ($pl -is [System.Windows.Shapes.Ellipse]) { $pl.Fill = $trackStrokeBrush } else { $pl.Stroke = $trackStrokeBrush }
      }
    }
    foreach ($cp in $script:trackPolylinesCasing) {
      if ($null -ne $cp) { $cp.Stroke = $trackCasingBrush }
    }
    if ($null -ne $script:trackStartLineShape) {
      if ($script:trackStartLineShape -is [System.Windows.Shapes.Line]) {
        $script:trackStartLineShape.Stroke = ToBrush("#FFFFFF")
      } else {
        $script:trackStartLineShape.Fill = ToBrush($accentHex)
      }
    }
    if ($script:telemetryActive -and $null -ne $script:lastTrackCars -and $script:lastTrackCars.Count -gt 0 -and $null -ne $script:trackTransform) {
      try {
        UpdateTrackMapCars $script:lastTrackCars
      } catch {
        ReportTrackMapDiagnostic "theme" "UpdateTrackMapCars" $_
      }
    }
  }

  if (-not $script:telemetryActive) {
    $drsText.Foreground = ToBrush($textMutedHex)
    $raceRadioText.Foreground = ToBrush($textMutedHex)
    $compactRadioText.Foreground = ToBrush($textMutedHex)
  }
}

# ============================================================================
# AVISOS VISUAIS TEMPORARIOS DE RACE CONTROL (HF03 - CAMADA DE APRESENTACAO)
# - Exclusivamente alimentado pelo estado canonico ja recebido no IPC.
# - Stopwatch monotonico (100% compativel com Windows PowerShell 5.1 / .NET 4.x).
# - Reutiliza o DispatcherTimer existente de 80 ms (zero timers adicionais).
# ============================================================================
$script:RC_ALERT_DURATION_MS = [int64]4000
$script:rcAlertClock = [System.Diagnostics.Stopwatch]::StartNew()
$script:rcAlertIconCache = @{}

function NewRaceControlAlertState() {
  return @{
    SessionUID = ""
    HasBaseline = $false
    LastConfirmedState = ""
    BannerVisible = $false
    BannerState = ""
    ExpiresAtMs = [int64]0
  }
}

$script:rcAlertState = NewRaceControlAlertState

function IsRaceControlOperationalState([string]$rcState) {
  switch ($rcState) {
    "GREEN" { return $true }
    "YELLOW_LOCAL" { return $true }
    "FULL_SAFETY_CAR" { return $true }
    "VIRTUAL_SAFETY_CAR" { return $true }
    "SAFETY_CAR_RETURNING" { return $true }
    "VSC_ENDING" { return $true }
    "RESTART_PENDING" { return $true }
    "RED_FLAG" { return $true }
    "SESSION_TERMINAL" { return $true }
    "FORMATION_LAP" { return $true }
    default { return $false }
  }
}

function IsRaceControlBannerEligibleState([string]$rcState) {
  switch ($rcState) {
    "GREEN" { return $true }
    "YELLOW_LOCAL" { return $true }
    "FULL_SAFETY_CAR" { return $true }
    "VIRTUAL_SAFETY_CAR" { return $true }
    "SAFETY_CAR_RETURNING" { return $true }
    "VSC_ENDING" { return $true }
    "RESTART_PENDING" { return $true }
    "RED_FLAG" { return $true }
    "SESSION_TERMINAL" { return $true }
    default { return $false }
  }
}

# Mapeamento visual dedicado para o banner temporario HF03.
# Nota de salvaguarda: SESSION_TERMINAL apresenta sempre "SESSAO TERMINADA" (nunca assume
# bandeira de xadrez sem evidencia inequivoca no contrato IPC atual).
function ResolveRaceControlAlertVisual([string]$rcState, $scDeltaObj = $null) {
  $deltaPrefix = ""
  if ($null -ne $scDeltaObj) {
    try {
      $dVal = [double]$scDeltaObj
      if ((-not [double]::IsNaN($dVal)) -and (-not [double]::IsInfinity($dVal))) {
        $dSign = if ($dVal -ge 0.0) { "+" } else { "" }
        $deltaPrefix = "DELTA $dSign" + $dVal.ToString("0.00", [System.Globalization.CultureInfo]::InvariantCulture) + "s $SYM_DOT "
      }
    } catch {}
  }

  switch ($rcState) {
    "GREEN" {
      return @{
        Title = "BANDEIRA VERDE"
        Sub = "PISTA LIBERTADA $SYM_DOT REGIME NORMAL"
        AccentHex = "#34D399"
        TextHex = "#34D399"
        SubHex = "#D1FAE5"
        BgHex = "#F2041F17"
        BorderHex = "#EE34D399"
        BadgeBgHex = "#30064E3B"
        BadgeBorderHex = "#8834D399"
        IconFillHex = "#4434D399"
        IconKind = "flag"
      }
    }
    "YELLOW_LOCAL" {
      return @{
        Title = "BANDEIRA AMARELA"
        Sub = "SETOR NEUTRALIZADO $SYM_DOT CAUTELA"
        AccentHex = "#FACC15"
        TextHex = "#FACC15"
        SubHex = "#FEF9C3"
        BgHex = "#F21C1604"
        BorderHex = "#EEFACC15"
        BadgeBgHex = "#34713F12"
        BadgeBorderHex = "#99FACC15"
        IconFillHex = "#44FACC15"
        IconKind = "flag"
      }
    }
    "FULL_SAFETY_CAR" {
      return @{
        Title = "SAFETY CAR EM PISTA"
        Sub = "${deltaPrefix}ATAQUE BLOQUEADO"
        AccentHex = "#F59E0B"
        TextHex = "#FBBF24"
        SubHex = "#FEF3C7"
        BgHex = "#F21E1404"
        BorderHex = "#EEF59E0B"
        BadgeBgHex = "#3878350F"
        BadgeBorderHex = "#AAF59E0B"
        IconFillHex = "#38F59E0B"
        IconKind = "warning"
      }
    }
    "VIRTUAL_SAFETY_CAR" {
      return @{
        Title = "VIRTUAL SAFETY CAR"
        Sub = "${deltaPrefix}RESPEITAR DELTA VSC"
        AccentHex = "#F59E0B"
        TextHex = "#FBBF24"
        SubHex = "#FEF3C7"
        BgHex = "#F21E1404"
        BorderHex = "#EEF59E0B"
        BadgeBgHex = "#3878350F"
        BadgeBorderHex = "#AAF59E0B"
        IconFillHex = "#38F59E0B"
        IconKind = "warning"
      }
    }
    "SAFETY_CAR_RETURNING" {
      return @{
        Title = "SAFETY CAR A RECOLHER"
        Sub = "PREPARA RELAN" + $SYM_C_CED + "AMENTO $SYM_DOT SEM ULTRAPASSAGENS"
        AccentHex = "#F97316"
        TextHex = "#FB923C"
        SubHex = "#FFEDD5"
        BgHex = "#F2201005"
        BorderHex = "#EEF97316"
        BadgeBgHex = "#3A7C2D12"
        BadgeBorderHex = "#AAF97316"
        IconFillHex = "#00000000"
        IconKind = "chevron"
      }
    }
    "VSC_ENDING" {
      return @{
        Title = "VSC A TERMINAR"
        Sub = "${deltaPrefix}AGUARDA BANDEIRA VERDE"
        AccentHex = "#F97316"
        TextHex = "#FB923C"
        SubHex = "#FFEDD5"
        BgHex = "#F2201005"
        BorderHex = "#EEF97316"
        BadgeBgHex = "#3A7C2D12"
        BadgeBorderHex = "#AAF97316"
        IconFillHex = "#00000000"
        IconKind = "chevron"
      }
    }
    "RESTART_PENDING" {
      return @{
        Title = "RELAN" + $SYM_C_CED + "AMENTO IMINENTE"
        Sub = "AGUARDA BANDEIRA VERDE"
        AccentHex = "#F97316"
        TextHex = "#FB923C"
        SubHex = "#FFEDD5"
        BgHex = "#F2201005"
        BorderHex = "#EEF97316"
        BadgeBgHex = "#3A7C2D12"
        BadgeBorderHex = "#AAF97316"
        IconFillHex = "#00000000"
        IconKind = "chevron"
      }
    }
    "RED_FLAG" {
      return @{
        Title = "BANDEIRA VERMELHA"
        Sub = "$WORD_SESSAO INTERROMPIDA"
        AccentHex = "#EF4444"
        TextHex = "#F87171"
        SubHex = "#FEE2E2"
        BgHex = "#F222070A"
        BorderHex = "#EEEF4444"
        BadgeBgHex = "#407F1D1D"
        BadgeBorderHex = "#CCEF4444"
        IconFillHex = "#44EF4444"
        IconKind = "flag"
      }
    }
    "SESSION_TERMINAL" {
      return @{
        Title = "$WORD_SESSAO TERMINADA"
        Sub = "FIM DE $WORD_SESSAO CONFIRMADO"
        AccentHex = "#CBD5E1"
        TextHex = "#F1F5F9"
        SubHex = "#CBD5E1"
        BgHex = "#F20F172A"
        BorderHex = "#DD94A3B8"
        BadgeBgHex = "#30334155"
        BadgeBorderHex = "#99CBD5E1"
        IconFillHex = "#44CBD5E1"
        IconKind = "terminal"
      }
    }
    default {
      return $null
    }
  }
}

function ResetRaceControlAlertTracker($st, [string]$newSessionUID = "") {
  if ($null -eq $st) { return $false }
  $wasVisible = [bool]$st.BannerVisible
  if (-not [string]::IsNullOrWhiteSpace($newSessionUID)) {
    $st.SessionUID = $newSessionUID
  }
  $st.HasBaseline = $false
  $st.LastConfirmedState = ""
  $st.BannerVisible = $false
  $st.BannerState = ""
  $st.ExpiresAtMs = [int64]0
  return $wasVisible
}

function CheckRaceControlAlertExpiration($st, [int64]$nowMs) {
  if ($null -eq $st -or (-not $st.BannerVisible)) {
    return $false
  }
  if ($nowMs -ge [int64]$st.ExpiresAtMs) {
    $st.BannerVisible = $false
    $st.BannerState = ""
    $st.ExpiresAtMs = [int64]0
    return $true
  }
  return $false
}

function StepRaceControlAlertState(
  $st,
  [string]$rcEffectiveState,
  [bool]$isActive,
  [bool]$isStale,
  [bool]$sessionAvailable,
  [bool]$isFlashbackInvalidated,
  [string]$sessionUID,
  [int64]$nowMs,
  [int64]$durationMs = 4000
) {
  if ($null -eq $st) {
    return @{ Action = "none"; State = ""; Reason = "null_state" }
  }

  $clearedVisibleOnSessionChange = $false
  if ((-not [string]::IsNullOrWhiteSpace($sessionUID)) -and (-not [string]::IsNullOrWhiteSpace($st.SessionUID)) -and ($sessionUID -ne $st.SessionUID)) {
    $clearedVisibleOnSessionChange = ResetRaceControlAlertTracker $st $sessionUID
  } elseif ((-not [string]::IsNullOrWhiteSpace($sessionUID)) -and ([string]::IsNullOrWhiteSpace($st.SessionUID))) {
    $st.SessionUID = $sessionUID
  }

  $isOperational = IsRaceControlOperationalState $rcEffectiveState
  $isDiscontinuity = (-not $isActive) -or $isStale -or (-not $sessionAvailable) -or $isFlashbackInvalidated -or (-not $isOperational)
  if ($isDiscontinuity) {
    $wasVis = ResetRaceControlAlertTracker $st ""
    $needHide = $wasVis -or $clearedVisibleOnSessionChange
    return @{
      Action = if ($needHide) { "hide" } else { "none" }
      State = ""
      Reason = "discontinuity"
    }
  }

  # Primeira leitura operacional confirmada (arranque, mudanca de sessao ou pos-recuperacao): arming silencioso
  if (-not $st.HasBaseline) {
    $st.HasBaseline = $true
    $st.LastConfirmedState = $rcEffectiveState
    return @{
      Action = if ($clearedVisibleOnSessionChange) { "hide" } else { "none" }
      State = ""
      Reason = "silent_arm"
    }
  }

  # Snapshots repetidos do mesmo estado nunca renovam nem reabrem o banner
  if ($rcEffectiveState -eq $st.LastConfirmedState) {
    if (CheckRaceControlAlertExpiration $st $nowMs) {
      return @{ Action = "hide"; State = ""; Reason = "expired" }
    }
    return @{ Action = "none"; State = $st.BannerState; Reason = "unchanged" }
  }

  # Transicao operacional real e confirmada
  $prevState = $st.LastConfirmedState
  $st.LastConfirmedState = $rcEffectiveState

  if (IsRaceControlBannerEligibleState $rcEffectiveState) {
    $st.BannerVisible = $true
    $st.BannerState = $rcEffectiveState
    $st.ExpiresAtMs = $nowMs + $durationMs
    return @{
      Action = "show"
      State = $rcEffectiveState
      PrevState = $prevState
      Reason = "confirmed_transition"
    }
  }

  # Transicao para estado operacional sem banner proprio (ex.: FORMATION_LAP)
  $wasVisNonBanner = [bool]$st.BannerVisible
  $st.BannerVisible = $false
  $st.BannerState = ""
  $st.ExpiresAtMs = [int64]0
  return @{
    Action = if ($wasVisNonBanner -or $clearedVisibleOnSessionChange) { "hide" } else { "none" }
    State = ""
    Reason = "non_banner_operational"
  }
}

function GetRaceControlAlertIconGeometry([string]$iconKind) {
  if ([string]::IsNullOrWhiteSpace($iconKind)) { $iconKind = "flag" }
  if (-not $script:rcAlertIconCache.ContainsKey($iconKind)) {
    $pathData = switch ($iconKind) {
      "warning" { "M 7,1 L 13,12 L 1,12 Z M 7,5 L 7,8.5 M 7,10.2 L 7,10.6" }
      "chevron" { "M 2,2 L 7,7 L 2,12 M 7,2 L 12,7 L 7,12" }
      "terminal" { "M 3,3 L 11,3 L 11,11 L 3,11 Z" }
      default { "M 2,1 L 2,13 M 2,2 L 12,2 L 10,5.5 L 12,9 L 2,9 Z" }
    }
    try {
      $geom = [System.Windows.Media.Geometry]::Parse($pathData)
      if ($null -ne $geom -and $geom.CanFreeze) { $geom.Freeze() }
      $script:rcAlertIconCache[$iconKind] = $geom
    } catch {
      $script:rcAlertIconCache[$iconKind] = $null
    }
  }
  return $script:rcAlertIconCache[$iconKind]
}

function HideRaceControlAlertBannerUI() {
  if ($null -ne $raceControlAlertOverlayLayer) {
    $raceControlAlertOverlayLayer.Visibility = [System.Windows.Visibility]::Collapsed
  }
}

function ShowRaceControlAlertBannerUI($alertVis) {
  if ($null -eq $alertVis -or $null -eq $raceControlAlertOverlayLayer) {
    HideRaceControlAlertBannerUI
    return
  }
  $raceControlAlertBanner.Background = ToBrush($alertVis.BgHex)
  $raceControlAlertBanner.BorderBrush = ToBrush($alertVis.BorderHex)
  $raceControlAlertAccentBar.Background = ToBrush($alertVis.AccentHex)
  $raceControlAlertIconBadge.Background = ToBrush($alertVis.BadgeBgHex)
  $raceControlAlertIconBadge.BorderBrush = ToBrush($alertVis.BadgeBorderHex)
  $iconGeom = GetRaceControlAlertIconGeometry $alertVis.IconKind
  if ($null -ne $iconGeom) {
    $raceControlAlertIconPath.Data = $iconGeom
  }
  $raceControlAlertIconPath.Stroke = ToBrush($alertVis.TextHex)
  $raceControlAlertIconPath.Fill = ToBrush($alertVis.IconFillHex)
  $raceControlAlertTitleText.Text = $alertVis.Title
  $raceControlAlertTitleText.Foreground = ToBrush($alertVis.TextHex)
  $raceControlAlertDivider.Background = ToBrush($alertVis.BadgeBorderHex)
  $raceControlAlertSubText.Text = $alertVis.Sub
  $raceControlAlertSubText.Foreground = ToBrush($alertVis.SubHex)
  $raceControlAlertTagBadge.Background = ToBrush($alertVis.BadgeBgHex)
  $raceControlAlertTagBadge.BorderBrush = ToBrush($alertVis.BadgeBorderHex)
  $raceControlAlertTagText.Foreground = ToBrush($alertVis.TextHex)
  $raceControlAlertOverlayLayer.Visibility = [System.Windows.Visibility]::Visible
}

function InvalidateRaceControlAlertUI([string]$newSessionUID = "") {
  $wasVis = ResetRaceControlAlertTracker $script:rcAlertState $newSessionUID
  if ($wasVis) {
    HideRaceControlAlertBannerUI
  }
}

function ProcessRaceControlAlertTelemetry(
  [string]$rcEffectiveState,
  $scDeltaObj,
  [bool]$isActive,
  [bool]$isStale,
  [bool]$sessionAvailable,
  [bool]$isFlashbackInvalidated,
  [string]$sessionUID
) {
  $nowMs = [int64]$script:rcAlertClock.ElapsedMilliseconds
  $step = StepRaceControlAlertState $script:rcAlertState $rcEffectiveState $isActive $isStale $sessionAvailable $isFlashbackInvalidated $sessionUID $nowMs $script:RC_ALERT_DURATION_MS
  if ($step.Action -eq "show") {
    $vis = ResolveRaceControlAlertVisual $step.State $scDeltaObj
    if ($null -ne $vis) {
      ShowRaceControlAlertBannerUI $vis
    } else {
      HideRaceControlAlertBannerUI
    }
  } elseif ($step.Action -eq "hide") {
    HideRaceControlAlertBannerUI
  }
}

function UpdateRaceControlAlertExpirationUI() {
  if ($null -eq $script:rcAlertState -or (-not $script:rcAlertState.BannerVisible)) {
    return
  }
  $nowMs = [int64]$script:rcAlertClock.ElapsedMilliseconds
  if (CheckRaceControlAlertExpiration $script:rcAlertState $nowMs) {
    HideRaceControlAlertBannerUI
  }
}
# END_HF03_RACE_CONTROL_ALERTS

# ============================================================================
# FUNCOES SEMANTICAS STARK PIT WALL (F1.4-C2)
# ============================================================================

# Formatacao contextual da volta - corrige definitivamente "VOLTA 3/2" em Qualificacao/Treino.
# Nunca inventa temporizadores de contagem decrescente.
function FormatSessionLapLabel($sessionTypeObj, [int]$currentLap, [int]$totalLaps) {
  $hasSessionType = ($null -ne $sessionTypeObj)
  $st = if ($hasSessionType) { [int]$sessionTypeObj } else { -1 }
  $lapPart = if ($currentLap -gt 0) { "VOLTA $currentLap" } else { "VOLTA --" }

  if ($st -ge 1 -and $st -le 4) {
    $prefix = if ($st -eq 1) { "TL1" } elseif ($st -eq 2) { "TL2" } elseif ($st -eq 3) { "TL3" } else { "TL" }
    return "$prefix $SYM_DOT $lapPart"
  }
  if ($st -ge 5 -and $st -le 14) {
    $qMap = @{ 5="Q1"; 6="Q2"; 7="Q3"; 8="QUAL"; 9="OSQ"; 10="SQ1"; 11="SQ2"; 12="SQ3"; 13="SQ"; 14="OSQ" }
    $prefix = if ($qMap.ContainsKey($st)) { $qMap[$st] } else { "QUAL" }
    return "$prefix $SYM_DOT $lapPart"
  }
  if ($st -eq 18) {
    return "CR $SYM_DOT $lapPart"
  }
  if ($st -eq 16) {
    if ($totalLaps -gt 0 -and $currentLap -gt 0) {
      return "SPRINT $SYM_DOT VOLTA $currentLap/$totalLaps"
    }
    return "SPRINT $SYM_DOT $lapPart"
  }
  if ($st -eq 15 -or $st -eq 17) {
    if ($totalLaps -gt 0 -and $currentLap -gt 0) {
      return "VOLTA $currentLap/$totalLaps"
    }
    if ($totalLaps -gt 0 -and $currentLap -eq 0) {
      return "VOLTA --/$totalLaps"
    }
    return $lapPart
  }
  if ($totalLaps -ge 5 -and $currentLap -gt 0 -and $currentLap -le $totalLaps) {
    return "VOLTA $currentLap/$totalLaps"
  }
  return $lapPart
}

function IsRaceOrSprintSession($sessionTypeObj) {
  if ($null -eq $sessionTypeObj) { return $false }
  $st = [int]$sessionTypeObj
  return ($st -eq 15 -or $st -eq 16 -or $st -eq 17)
}

# Mapeamento visual completo e fiel dos 11 estados C1.4.1 de Race Control (nunca assume pista livre quando indisponivel)
function ResolveRaceControlVisual([string]$rcState, $scDeltaObj, [bool]$isActive, [bool]$isStale) {
  if (-not $isActive) {
    return @{
      Label = "$WORD_SESSAO INATIVA"
      Sub = "UDP 20777 $SYM_DOT AGUARDANDO TELEMETRIA"
      TextHex = "#94A3B8"
      BgHex = "#161E293B"
      BorderHex = "#66475569"
      LedHex = "#94A3B8"
    }
  }
  $deltaStr = ""
  if ($null -ne $scDeltaObj) {
    $dVal = [double]$scDeltaObj
    if ((-not [double]::IsNaN($dVal)) -and (-not [double]::IsInfinity($dVal))) {
      $dSign = if ($dVal -ge 0.0) { "+" } else { "" }
      $deltaStr = "DELTA $dSign" + $dVal.ToString("0.00", [System.Globalization.CultureInfo]::InvariantCulture) + "s"
    }
  }
  $staleSuffix = if ($isStale) { " $SYM_DOT DADOS DESATUALIZADOS" } else { "" }
  $deltaPrefix = if ($deltaStr) { "$deltaStr $SYM_DOT " } else { "" }

  switch ($rcState) {
    "GREEN" {
      return @{
        Label = "BANDEIRA VERDE"
        Sub = if ($isStale) { "DADOS DESATUALIZADOS" } else { "CORRIDA EM REGIME NORMAL" }
        TextHex = "#34D399"
        BgHex = "#1A064E3B"
        BorderHex = "#8834D399"
        LedHex = "#34D399"
      }
    }
    "FULL_SAFETY_CAR" {
      return @{
        Label = "SAFETY CAR EM PISTA"
        Sub = "${deltaPrefix}ATAQUE BLOQUEADO$staleSuffix"
        TextHex = "#FBBF24"
        BgHex = "#3878350F"
        BorderHex = "#DDF59E0B"
        LedHex = "#F59E0B"
      }
    }
    "VIRTUAL_SAFETY_CAR" {
      return @{
        Label = "VIRTUAL SAFETY CAR"
        Sub = "${deltaPrefix}RESPEITAR DELTA VSC$staleSuffix"
        TextHex = "#FBBF24"
        BgHex = "#3878350F"
        BorderHex = "#DDF59E0B"
        LedHex = "#F59E0B"
      }
    }
    "SAFETY_CAR_RETURNING" {
      return @{
        Label = "SAFETY CAR A RECOLHER"
        Sub = "PREPARA RELARGADA $SYM_DOT SEM ULTRAPASSAGENS$staleSuffix"
        TextHex = "#FB923C"
        BgHex = "#387C2D12"
        BorderHex = "#DDF97316"
        LedHex = "#FB923C"
      }
    }
    "VSC_ENDING" {
      return @{
        Label = "VSC A TERMINAR"
        Sub = "${deltaPrefix}AGUARDA BANDEIRA VERDE$staleSuffix"
        TextHex = "#FB923C"
        BgHex = "#387C2D12"
        BorderHex = "#DDF97316"
        LedHex = "#FB923C"
      }
    }
    "RESTART_PENDING" {
      return @{
        Label = "RELARGADA IMINENTE"
        Sub = "AGUARDA BANDEIRA VERDE$staleSuffix"
        TextHex = "#FB923C"
        BgHex = "#387C2D12"
        BorderHex = "#DDF97316"
        LedHex = "#FB923C"
      }
    }
    "YELLOW_LOCAL" {
      return @{
        Label = "BANDEIRA AMARELA LOCAL"
        Sub = "SETOR NEUTRALIZADO $SYM_DOT CAUTELA$staleSuffix"
        TextHex = "#FACC15"
        BgHex = "#30713F12"
        BorderHex = "#CCFACC15"
        LedHex = "#FACC15"
      }
    }
    "RED_FLAG" {
      return @{
        Label = "BANDEIRA VERMELHA"
        Sub = "$WORD_SESSAO INTERROMPIDA$staleSuffix"
        TextHex = "#F87171"
        BgHex = "#407F1D1D"
        BorderHex = "#EEEF4444"
        LedHex = "#EF4444"
      }
    }
    "FORMATION_LAP" {
      return @{
        Label = "VOLTA DE $WORD_FORMACAO"
        Sub = "AQUECIMENTO DE PNEUS E $WORD_TRAVOES$staleSuffix"
        TextHex = "#38BDF8"
        BgHex = "#240C4A6E"
        BorderHex = "#AA38BDF8"
        LedHex = "#38BDF8"
      }
    }
    "SESSION_TERMINAL" {
      return @{
        Label = "$WORD_SESSAO TERMINADA"
        Sub = "BANDEIRA DE XADREZ$staleSuffix"
        TextHex = "#E2E8F0"
        BgHex = "#241E293B"
        BorderHex = "#99CBD5E1"
        LedHex = "#CBD5E1"
      }
    }
    "SESSION_INACTIVE" {
      return @{
        Label = "$WORD_SESSAO INATIVA"
        Sub = "AGUARDANDO PISTA ATIVA$staleSuffix"
        TextHex = "#94A3B8"
        BgHex = "#161E293B"
        BorderHex = "#66475569"
        LedHex = "#94A3B8"
      }
    }
    default {
      return @{
        Label = "RACE CONTROL DESCONHECIDO"
        Sub = "SEM AUTORIZA" + $SYM_C_CED + $SYM_A_TILDE + "O DE ATAQUE$staleSuffix"
        TextHex = "#CBD5E1"
        BgHex = "#201E293B"
        BorderHex = "#8864748B"
        LedHex = "#94A3B8"
      }
    }
  }
}

# Escala semantica de 6 niveis para danos estruturais (NUNCA verde quando indisponivel!)
function GetDamagePalette($dmgVal, [bool]$available) {
  if ((-not $available) -or ($null -eq $dmgVal)) {
    return @{
      Level = "unavailable"
      Label = $WORD_INDISPONIVEL
      Fill = "#1E293B"
      Stroke = "#475569"
      Text = "#94A3B8"
    }
  }
  $v = [int][Math]::Round([double]$dmgVal)
  if ($v -ge 65) {
    return @{ Level = "critical"; Label = $WORD_CRITICO; Fill = "#4C111B"; Stroke = "#F87171"; Text = "#F87171" }
  }
  if ($v -ge 35) {
    return @{ Level = "high"; Label = "ELEVADO"; Fill = "#4A1F0B"; Stroke = "#FB923C"; Text = "#FB923C" }
  }
  if ($v -ge 15) {
    return @{ Level = "moderate"; Label = "MODERADO"; Fill = "#422B09"; Stroke = "#FBBF24"; Text = "#FBBF24" }
  }
  if ($v -ge 1) {
    return @{ Level = "minor"; Label = "LEVE"; Fill = "#14381E"; Stroke = "#84CC16"; Text = "#A3E635" }
  }
  return @{ Level = "healthy"; Label = $WORD_SAUDAVEL; Fill = "#063227"; Stroke = "#34D399"; Text = "#34D399" }
}

# Estado visual combinado de pneu: SEPARA desgaste de dano estrutural (nunca classifica dano alto + desgaste baixo ou desgaste indisponivel como saudavel)
function GetTyreCornerVisual([int]$wear, $dmgObj, [bool]$dmgAvail, [bool]$wearAvail = $true) {
  $dmgVal = if ($dmgAvail -and $null -ne $dmgObj) { [int][Math]::Round([double]$dmgObj) } else { -1 }
  $wearStroke = if (-not $wearAvail) { "#64748B" } elseif ($wear -ge 68) { "#F87171" } elseif ($wear -ge 45) { "#FBBF24" } else { "#34D399" }
  $wearFill = if (-not $wearAvail) { "#1E293B" } elseif ($wear -ge 68) { "#451018" } elseif ($wear -ge 45) { "#3D2808" } else { "#062D24" }
  $wearTextColor = if (-not $wearAvail) { "#94A3B8" } else { $wearStroke }

  if ($dmgVal -ge 65) {
    return @{ Stroke = "#F87171"; Fill = "#4C111B"; WearColor = $wearTextColor; DmgColor = "#F87171" }
  }
  if ($dmgVal -ge 35) {
    return @{ Stroke = "#FB923C"; Fill = "#4A1F0B"; WearColor = $wearTextColor; DmgColor = "#FB923C" }
  }
  if ($dmgVal -ge 15) {
    $effStroke = if ($wearAvail -and $wear -ge 68) { "#F87171" } else { "#FBBF24" }
    $effFill = if ($wearAvail -and $wear -ge 68) { "#451018" } else { "#422B09" }
    return @{ Stroke = $effStroke; Fill = $effFill; WearColor = $wearTextColor; DmgColor = "#FBBF24" }
  }
  if ($dmgVal -ge 1) {
    $effStroke = if ($wearAvail -and $wear -ge 68) { "#F87171" } elseif ($wearAvail -and $wear -ge 45) { "#FBBF24" } else { "#84CC16" }
    $effFill = if ($wearAvail -and $wear -ge 68) { "#451018" } elseif ($wearAvail -and $wear -ge 45) { "#3D2808" } else { "#14381E" }
    return @{ Stroke = $effStroke; Fill = $effFill; WearColor = $wearTextColor; DmgColor = "#A3E635" }
  }
  if (-not $wearAvail) {
    return @{ Stroke = "#475569"; Fill = "#1E293B"; WearColor = "#94A3B8"; DmgColor = if ($dmgVal -ge 0) { "#94A3B8" } else { "#64748B" } }
  }
  return @{ Stroke = $wearStroke; Fill = $wearFill; WearColor = $wearTextColor; DmgColor = if ($dmgVal -ge 0) { "#94A3B8" } else { "#64748B" } }
}

function TyreTempColorHex([int]$tempC, [bool]$avail) {
  if (-not $avail) { return "#94A3B8" }
  if ($tempC -gt 112) { return "#F87171" }
  if ($tempC -ge 105) { return "#FBBF24" }
  if ($tempC -lt 70) { return "#38BDF8" }
  return $script:themeTextMutedHex
}

function EngineTempLabelPt([int]$engC) {
  if ($engC -ge 125) { return $WORD_CRITICO }
  if ($engC -ge 115) { return $WORD_ATENCAO }
  return "OK"
}

function FormatGapValue($gapVal, [string]$prefix, [string]$signChar, [bool]$noOpponent) {
  if ($noOpponent -or $null -eq $gapVal) {
    return "$prefix $SYM_EMDASH"
  }
  $d = [double]$gapVal
  if ([double]::IsNaN($d) -or [double]::IsInfinity($d) -or $d -lt 0.0) {
    return "$prefix $SYM_EMDASH"
  }
  if ($d -lt 0.05) {
    return "$prefix $SYM_EMDASH"
  }
  return ("$prefix $signChar" + $d.ToString("0.0") + "s")
}

# ============================================================================
# LIVE TRACK MAP (F1.4-C2 HOTFIX 02 - MAP-01 PARIDADE VISUAL REACT/WPF):
# - Mesma transformacao geometrica exata entre tracado, meta e marcadores
# - Auto-rotacao estavel 0/90 graus com guarda hasClearAxis + histerese
# - Marcadores compensados para escala 75%-150%, siglas em badges contrastados
# - Gestao de colisoes por prioridade com protecao do marcador do jogador
#   (NUNCA desloca coordenadas reais dos carros)
# ============================================================================

function SelectStableTrackRotation([string]$rotKey, [double]$safeSpanX, [double]$safeSpanZ, [bool]$closedFlag, [double]$coverageVal, [double]$viewW, [double]$viewH, [double]$pad) {
  $innerW = [Math]::Max(1.0, $viewW - ($pad * 2.0))
  $innerH = [Math]::Max(1.0, $viewH - ($pad * 2.0))
  $scale0 = [Math]::Min($innerW / $safeSpanX, $innerH / $safeSpanZ)
  $scale90 = [Math]::Min($innerW / $safeSpanZ, $innerH / $safeSpanX)
  if ([double]::IsNaN($scale0) -or [double]::IsInfinity($scale0) -or [double]::IsNaN($scale90) -or [double]::IsInfinity($scale90) -or $scale0 -le 0.0) {
    return 0
  }

  if ($rotKey -ne $script:trackRotationKey) {
    $script:trackRotationKey = $rotKey
    $script:trackRotationLocked = $false
    $script:trackRotationDeg = 0
  }

  # Histerese forte impede oscilacao de rotacao durante a conducao (paridade exata com F1TrackMapPanel.tsx)
  if ($script:trackRotationLocked) {
    if ($script:trackRotationDeg -eq 90) {
      if ($scale90 -lt ($scale0 * 1.04)) {
        $script:trackRotationDeg = 0
      }
      return $script:trackRotationDeg
    }
    if (($scale90 -ge ($scale0 * 1.32)) -and ($closedFlag -or ($coverageVal -ge 0.55))) {
      $script:trackRotationDeg = 90
    }
    return $script:trackRotationDeg
  }

  # Escolha inicial: so roda 90 graus se houver ganho comprovado (>= 18%) e eixo dominante claro
  $hasClearAxis = $closedFlag -or ($coverageVal -ge 0.40) -or (($safeSpanZ -gt ($safeSpanX * 1.35)) -and ($innerW -gt ($innerH * 1.15))) -or (($safeSpanX -gt ($safeSpanZ * 1.35)) -and ($innerH -gt ($innerW * 1.15)))
  if ($hasClearAxis) {
    $script:trackRotationDeg = if ($scale90 -ge ($scale0 * 1.18)) { 90 } else { 0 }
    $script:trackRotationLocked = $true
  }
  return $script:trackRotationDeg
}

function ProjectTrackPoint([double]$wx, [double]$wz, $tf) {
  $dx = $wx - [double]$tf.CenterX
  $dz = $wz - [double]$tf.CenterZ
  $sc = [double]$tf.Scale
  $halfW = [double]$tf.ViewportWidth / 2.0
  $halfH = [double]$tf.ViewportHeight / 2.0
  if ([int]$tf.RotationDeg -eq 90) {
    $rx = -$dz
    $rz = $dx
    return @(($halfW + $rx * $sc), ($halfH + $rz * $sc))
  }
  return @(($halfW + $dx * $sc), ($halfH + $dz * $sc))
}

function DistancePointToRect([double]$px, [double]$pz, [double]$minX, [double]$maxX, [double]$minZ, [double]$maxZ) {
  $dx = if ($px -lt $minX) { $minX - $px } elseif ($px -gt $maxX) { $px - $maxX } else { 0.0 }
  $dz = if ($pz -lt $minZ) { $minZ - $pz } elseif ($pz -gt $maxZ) { $pz - $maxZ } else { 0.0 }
  return [Math]::Sqrt(($dx * $dx) + ($dz * $dz))
}

function ResetOverlayFramingRetention([bool]$clearPlayerIdentity = $false) {
  $script:retainedTrackBounds = $null
  $script:retainedTrackBoundsKey = ""
  $script:retainedTrackUnsupportedTicks = 0
  $script:lastTrackObservedBuckets = 0
  $script:lastTrackGeomBounds = $null
  $script:lastTrackCurrentLap = 0
  if ($clearPlayerIdentity) {
    $script:lastKnownPlayerCarIdx = ""
    $script:retainedTrackSessionTrackKey = ""
  }
}

# HF-2026-PIT-EXIT.1: resolve identidade real do jogador a partir dos dados IPC existentes (cars[].p e cars[].i)
function ResolveOverlayPlayerCarIdx($carsArr) {
  if ($null -eq $carsArr) { return "" }
  $carList = if ($carsArr -is [System.Array] -or $carsArr -is [System.Collections.IList]) { $carsArr } else { @($carsArr) }
  foreach ($car in $carList) {
    if ($null -eq $car) { continue }
    if ([bool](GetJsonProp $car "p" $false)) {
      $idxRaw = GetJsonProp $car "i" $null
      if ($null -ne $idxRaw) {
        try {
          $idxInt = [int]$idxRaw
          if ($idxInt -ge 0 -and $idxInt -lt 24) {
            return "$idxInt"
          }
        } catch {}
      }
    }
  }
  return ""
}

function UpdateOverlayPlayerIdentity($carsArr) {
  $obsPlayer = ResolveOverlayPlayerCarIdx $carsArr
  if ([string]::IsNullOrWhiteSpace($obsPlayer)) {
    return $false
  }
  if ((-not [string]::IsNullOrWhiteSpace($script:lastKnownPlayerCarIdx)) -and ($script:lastKnownPlayerCarIdx -ne $obsPlayer)) {
    ResetOverlayFramingRetention $false
    $script:lastKnownPlayerCarIdx = $obsPlayer
    return $true
  }
  $script:lastKnownPlayerCarIdx = $obsPlayer
  return $false
}

function IsOverlayBoundsContracted($prevBounds, [double]$cMinX, [double]$cMaxX, [double]$cMinZ, [double]$cMaxZ, [double]$epsM = 5.0) {
  if ($null -eq $prevBounds) { return $false }
  return (
    ($cMinX -gt ([double]$prevBounds.MinX + $epsM)) -or
    ($cMaxX -lt ([double]$prevBounds.MaxX - $epsM)) -or
    ($cMinZ -gt ([double]$prevBounds.MinZ + $epsM)) -or
    ($cMaxZ -lt ([double]$prevBounds.MaxZ - $epsM))
  )
}

# HF-2026-PIT-EXIT + HF-2026-PIT-EXIT.1: criterio unificado de enquadramento (paridade exata com F1TrackMapPanel.tsx)
function ResolveEffectiveTrackBounds([double]$gMinX, [double]$gMaxX, [double]$gMinZ, [double]$gMaxZ, [double]$trackLen, [bool]$closedFlag, [double]$coverageVal, [string]$sourceStr, [string]$framingKey, $carsArr, [bool]$advanceDecay = $true) {
  if ($framingKey -ne $script:retainedTrackBoundsKey) {
    $script:retainedTrackBoundsKey = $framingKey
    $script:retainedTrackBounds = $null
    $script:retainedTrackUnsupportedTicks = 0
  }

  $isConfirmedComplete = $closedFlag -or (($sourceStr -eq "player_confirmed") -and ($coverageVal -ge 0.85))
  if ($isConfirmedComplete) {
    $confirmedBox = @{ MinX = $gMinX; MaxX = $gMaxX; MinZ = $gMinZ; MaxZ = $gMaxZ }
    $script:retainedTrackBounds = $confirmedBox
    $script:retainedTrackUnsupportedTicks = 0
    return $confirmedBox
  }

  $maxAbsCoord = 25000.0
  $originEps = 0.01
  $effTrackLen = if (($trackLen -gt 200.0) -and ($trackLen -le $maxAbsCoord)) { $trackLen } else { 6000.0 }
  $maxDistFromGeom = [Math]::Max(900.0, [Math]::Min(3200.0, $effTrackLen * 0.45))
  $maxSumSpan = [Math]::Max(1500.0, [Math]::Min(5200.0, $effTrackLen * 0.74))
  $maxDirectDist = [Math]::Max(850.0, [Math]::Min(2100.0, $effTrackLen * 0.35))
  $maxBridgeStep = [Math]::Max(600.0, [Math]::Min(1300.0, $effTrackLen * 0.24))
  $retainedMarginM = 25.0
  $maxUnsupportedFrames = 8

  $candidates = New-Object System.Collections.Generic.List[object]
  if ($null -ne $carsArr) {
    $carList = if ($carsArr -is [System.Array] -or $carsArr -is [System.Collections.IList]) { $carsArr } else { @($carsArr) }
    foreach ($car in $carList) {
      if ($null -eq $car) { continue }
      if ([bool](GetJsonProp $car "out" $false)) { continue }
      $wx = [double]::NaN
      $wz = [double]::NaN
      try {
        $wx = [double](GetJsonProp $car "x" ([double]::NaN))
        $wz = [double](GetJsonProp $car "z" ([double]::NaN))
      } catch {
        continue
      }
      if ([double]::IsNaN($wx) -or [double]::IsInfinity($wx) -or [double]::IsNaN($wz) -or [double]::IsInfinity($wz)) { continue }
      if (([Math]::Abs($wx) -gt $maxAbsCoord) -or ([Math]::Abs($wz) -gt $maxAbsCoord)) { continue }
      if (([Math]::Abs($wx) -lt $originEps) -and ([Math]::Abs($wz) -lt $originEps)) { continue }
      $dGeom = DistancePointToRect $wx $wz $gMinX $gMaxX $gMinZ $gMaxZ
      if ($dGeom -gt $maxDistFromGeom) { continue }
      $candSpanX = [Math]::Max($gMaxX, $wx) - [Math]::Min($gMinX, $wx)
      $candSpanZ = [Math]::Max($gMaxZ, $wz) - [Math]::Min($gMinZ, $wz)
      if (($candSpanX -gt $maxDistFromGeom) -or ($candSpanZ -gt $maxDistFromGeom) -or (($candSpanX + $candSpanZ) -gt $maxSumSpan)) { continue }
      [void]$candidates.Add(@{ X = $wx; Z = $wz; DGeom = $dGeom })
    }
  }

  # Conectividade BFS ancorada na geometria real (nao depende de existirem >= 4 carros)
  $candCount = $candidates.Count
  $anchored = New-Object bool[] $candCount
  $queue = New-Object System.Collections.Generic.List[int]
  for ($i = 0; $i -lt $candCount; $i++) {
    if ([double]$candidates[$i].DGeom -le $maxDirectDist) {
      $anchored[$i] = $true
      [void]$queue.Add($i)
    }
  }
  $qHead = 0
  while ($qHead -lt $queue.Count) {
    $u = $queue[$qHead]
    $qHead++
    $cu = $candidates[$u]
    $cuX = [double]$cu.X
    $cuZ = [double]$cu.Z
    for ($v = 0; $v -lt $candCount; $v++) {
      if ($anchored[$v]) { continue }
      $cv = $candidates[$v]
      $ddx = $cuX - [double]$cv.X
      $ddz = $cuZ - [double]$cv.Z
      if ([Math]::Sqrt(($ddx * $ddx) + ($ddz * $ddz)) -le $maxBridgeStep) {
        $anchored[$v] = $true
        [void]$queue.Add($v)
      }
    }
  }

  $reachable = New-Object System.Collections.Generic.List[object]
  for ($i = 0; $i -lt $candCount; $i++) {
    if ($anchored[$i]) {
      [void]$reachable.Add($candidates[$i])
    }
  }

  # Ordenacao deterministica por distancia a geometria (insertion sort seguro em PS 5.1)
  for ($i = 1; $i -lt $reachable.Count; $i++) {
    $keyItem = $reachable[$i]
    $kD = [double]$keyItem.DGeom
    $kX = [double]$keyItem.X
    $kZ = [double]$keyItem.Z
    $j = $i - 1
    while ($j -ge 0) {
      $cmpItem = $reachable[$j]
      $cD = [double]$cmpItem.DGeom
      $cX = [double]$cmpItem.X
      $cZ = [double]$cmpItem.Z
      $isGreater = ($cD -gt $kD) -or (($cD -eq $kD) -and (($cX -gt $kX) -or (($cX -eq $kX) -and ($cZ -gt $kZ))))
      if (-not $isGreater) { break }
      $reachable[$j + 1] = $cmpItem
      $j--
    }
    $reachable[$j + 1] = $keyItem
  }

  $liveMinX = $gMinX
  $liveMaxX = $gMaxX
  $liveMinZ = $gMinZ
  $liveMaxZ = $gMaxZ
  $acceptedCars = 0

  for ($i = 0; $i -lt $reachable.Count; $i++) {
    $c = $reachable[$i]
    $cx = [double]$c.X
    $cz = [double]$c.Z
    $nMinX = if ($cx -lt $liveMinX) { $cx } else { $liveMinX }
    $nMaxX = if ($cx -gt $liveMaxX) { $cx } else { $liveMaxX }
    $nMinZ = if ($cz -lt $liveMinZ) { $cz } else { $liveMinZ }
    $nMaxZ = if ($cz -gt $liveMaxZ) { $cz } else { $liveMaxZ }
    $nSpanX = $nMaxX - $nMinX
    $nSpanZ = $nMaxZ - $nMinZ
    if (($nSpanX -gt $maxDistFromGeom) -or ($nSpanZ -gt $maxDistFromGeom) -or (($nSpanX + $nSpanZ) -gt $maxSumSpan)) {
      continue
    }
    $liveMinX = $nMinX
    $liveMaxX = $nMaxX
    $liveMinZ = $nMinZ
    $liveMaxZ = $nMaxZ
    $acceptedCars++
  }

  $effMinX = $liveMinX
  $effMaxX = $liveMaxX
  $effMinZ = $liveMinZ
  $effMaxZ = $liveMaxZ

  if ($null -ne $script:retainedTrackBounds) {
    $rb = $script:retainedTrackBounds
    $rMinX = [double]$rb.MinX; $rMaxX = [double]$rb.MaxX
    $rMinZ = [double]$rb.MinZ; $rMaxZ = [double]$rb.MaxZ
    $rCx = ($rMinX + $rMaxX) / 2.0
    $rCz = ($rMinZ + $rMaxZ) / 2.0
    $rSpanX = $rMaxX - $rMinX
    $rSpanZ = $rMaxZ - $rMinZ
    $uSpanX = [Math]::Max($gMaxX, $rMaxX) - [Math]::Min($gMinX, $rMinX)
    $uSpanZ = [Math]::Max($gMaxZ, $rMaxZ) - [Math]::Min($gMinZ, $rMinZ)
    $dRet = DistancePointToRect $rCx $rCz $gMinX $gMaxX $gMinZ $gMaxZ
    $retainedPlausible = ($dRet -le $maxDistFromGeom) -and ($rSpanX -le $maxDistFromGeom) -and ($rSpanZ -le $maxDistFromGeom) -and (($rSpanX + $rSpanZ) -le $maxSumSpan) -and ($uSpanX -le $maxDistFromGeom) -and ($uSpanZ -le $maxDistFromGeom) -and (($uSpanX + $uSpanZ) -le $maxSumSpan)

    if (-not $retainedPlausible) {
      $script:retainedTrackUnsupportedTicks = 0
    } else {
      $exceedsLive = ($rMinX -lt ($liveMinX - $retainedMarginM)) -or ($rMaxX -gt ($liveMaxX + $retainedMarginM)) -or ($rMinZ -lt ($liveMinZ - $retainedMarginM)) -or ($rMaxZ -gt ($liveMaxZ + $retainedMarginM))
      if (-not $exceedsLive) {
        $script:retainedTrackUnsupportedTicks = 0
        if ($rMinX -lt $effMinX) { $effMinX = $rMinX }
        if ($rMaxX -gt $effMaxX) { $effMaxX = $rMaxX }
        if ($rMinZ -lt $effMinZ) { $effMinZ = $rMinZ }
        if ($rMaxZ -gt $effMaxZ) { $effMaxZ = $rMaxZ }
      } elseif ($acceptedCars -eq 0) {
        # Sem carros ativos (ex.: perda temporaria de Motion Data): preservar sem decair
        if ($rMinX -lt $effMinX) { $effMinX = $rMinX }
        if ($rMaxX -gt $effMaxX) { $effMaxX = $rMaxX }
        if ($rMinZ -lt $effMinZ) { $effMinZ = $rMinZ }
        if ($rMaxZ -gt $effMaxZ) { $effMaxZ = $rMaxZ }
      } else {
        $nextTicks = if ($advanceDecay) { $script:retainedTrackUnsupportedTicks + 1 } else { $script:retainedTrackUnsupportedTicks }
        if ($nextTicks -ge $maxUnsupportedFrames) {
          $script:retainedTrackUnsupportedTicks = 0
        } else {
          $script:retainedTrackUnsupportedTicks = $nextTicks
          if ($rMinX -lt $effMinX) { $effMinX = $rMinX }
          if ($rMaxX -gt $effMaxX) { $effMaxX = $rMaxX }
          if ($rMinZ -lt $effMinZ) { $effMinZ = $rMinZ }
          if ($rMaxZ -gt $effMaxZ) { $effMaxZ = $rMaxZ }
        }
      }
    }
  }

  $effBox = @{ MinX = $effMinX; MaxX = $effMaxX; MinZ = $effMinZ; MaxZ = $effMaxZ }
  $script:retainedTrackBounds = $effBox
  return $effBox
}

function ComputeTrackTransform($boundsObj, $segmentsArr, [double]$trackLen, [bool]$closedFlag, [double]$coverageVal, [string]$rotKey, [string]$sourceStr = "none", $carsArr = $null, [bool]$advanceDecay = $true) {
  $minX = [double]::PositiveInfinity
  $maxX = [double]::NegativeInfinity
  $minZ = [double]::PositiveInfinity
  $maxZ = [double]::NegativeInfinity

  if ($null -ne $boundsObj) {
    $bMinX = [double](GetJsonProp $boundsObj "minX" ([double]::NaN))
    $bMaxX = [double](GetJsonProp $boundsObj "maxX" ([double]::NaN))
    $bMinZ = [double](GetJsonProp $boundsObj "minZ" ([double]::NaN))
    $bMaxZ = [double](GetJsonProp $boundsObj "maxZ" ([double]::NaN))
    if ((-not [double]::IsNaN($bMinX)) -and (-not [double]::IsNaN($bMaxX)) -and (-not [double]::IsNaN($bMinZ)) -and (-not [double]::IsNaN($bMaxZ)) -and ($bMaxX -ge $bMinX) -and ($bMaxZ -ge $bMinZ)) {
      $minX = $bMinX; $maxX = $bMaxX; $minZ = $bMinZ; $maxZ = $bMaxZ
    }
  }

  if ([double]::IsInfinity($minX) -and $null -ne $segmentsArr) {
    foreach ($seg in $segmentsArr) {
      if ($null -eq $seg -or (-not ($seg -is [System.Array] -or $seg -is [System.Collections.IList]))) { continue }
      foreach ($pt in $seg) {
        if ($null -eq $pt -or (-not ($pt -is [System.Array] -or $pt -is [System.Collections.IList])) -or $pt.Count -lt 2) { continue }
        $px = [double]$pt[0]; $pz = [double]$pt[1]
        if ([double]::IsNaN($px) -or [double]::IsInfinity($px) -or [double]::IsNaN($pz) -or [double]::IsInfinity($pz)) { continue }
        if ($px -lt $minX) { $minX = $px }
        if ($px -gt $maxX) { $maxX = $px }
        if ($pz -lt $minZ) { $minZ = $pz }
        if ($pz -gt $maxZ) { $maxZ = $pz }
      }
    }
  }

  if ([double]::IsInfinity($minX) -or [double]::IsInfinity($maxX) -or [double]::IsInfinity($minZ) -or [double]::IsInfinity($maxZ)) {
    return $null
  }

  $playerKey = if (-not [string]::IsNullOrWhiteSpace($script:lastKnownPlayerCarIdx)) { $script:lastKnownPlayerCarIdx } else { "nop" }
  $framingKey = "$rotKey|$([int][Math]::Round($trackLen))|$playerKey"
  $effBounds = ResolveEffectiveTrackBounds $minX $maxX $minZ $maxZ $trackLen $closedFlag $coverageVal $sourceStr $framingKey $carsArr $advanceDecay
  $minX = [double]$effBounds.MinX
  $maxX = [double]$effBounds.MaxX
  $minZ = [double]$effBounds.MinZ
  $maxZ = [double]$effBounds.MaxZ

  $rawSpanX = [Math]::Max(0.0, $maxX - $minX)
  $rawSpanZ = [Math]::Max(0.0, $maxZ - $minZ)
  $isEarly = (-not $closedFlag) -and ($coverageVal -lt 0.35)
  $minSpan = 20.0
  if ($isEarly) {
    if ($trackLen -gt 0) {
      $minSpan = [Math]::Max(20.0, [Math]::Min(200.0, $trackLen * 0.06))
    } else {
      $minSpan = 50.0
    }
  }

  $viewW = [Math]::Max(60.0, [double]$script:trackCanvasW)
  $viewH = [Math]::Max(45.0, [double]$script:trackCanvasH)
  $pad = [Math]::Max(14.0, [Math]::Min(20.0, ([Math]::Min($viewW, $viewH) * 0.085)))
  $script:trackCanvasPad = $pad

  $safeSpanX = [Math]::Max($rawSpanX, $minSpan)
  $safeSpanZ = [Math]::Max($rawSpanZ, $minSpan)
  $rotDeg = SelectStableTrackRotation $rotKey $safeSpanX $safeSpanZ $closedFlag $coverageVal $viewW $viewH $pad
  $effSpanX = if ($rotDeg -eq 90) { $safeSpanZ } else { $safeSpanX }
  $effSpanZ = if ($rotDeg -eq 90) { $safeSpanX } else { $safeSpanZ }

  $innerW = [Math]::Max(1.0, $viewW - ($pad * 2.0))
  $innerH = [Math]::Max(1.0, $viewH - ($pad * 2.0))
  $scale = [Math]::Min($innerW / $effSpanX, $innerH / $effSpanZ)
  if ([double]::IsNaN($scale) -or [double]::IsInfinity($scale) -or $scale -le 0.0) {
    return $null
  }

  return @{
    MinX = $minX
    MaxX = $maxX
    MinZ = $minZ
    MaxZ = $maxZ
    CenterX = ($minX + $maxX) / 2.0
    CenterZ = ($minZ + $maxZ) / 2.0
    Scale = $scale
    RotationDeg = $rotDeg
    ViewportWidth = $viewW
    ViewportHeight = $viewH
    Padding = $pad
  }
}

function HideAllTrackMapCars() {
  for ($i = 0; $i -lt $script:carSlots.Count; $i++) {
    $slot = $script:carSlots[$i]
    $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Dot.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
  }
}

function UpdateTrackMapStatusUI([bool]$available, [bool]$fresh, [string]$source, [bool]$closed, [int]$covPct, [string]$trackName, [int]$activeCars, [bool]$telemetryActiveFlag) {
  if (-not [string]::IsNullOrWhiteSpace($trackName)) {
    $trackMapCircuitText.Text = $trackName.ToUpperInvariant()
  }
  $rotTag = if ($available) { " $SYM_DOT $($script:trackRotationDeg)$SYM_DEG" } else { "" }
  $trackMapMetaText.Text = "$covPct% $SYM_DOT $activeCars/24$rotTag"

  if ((-not $telemetryActiveFlag) -and (-not $available)) {
    $trackMapStatusText.Text = "$WORD_SESSAO INATIVA"
    $trackMapStatusText.Foreground = ToBrush("#94A3B8")
  } elseif (-not $available) {
    $trackMapStatusText.Text = "SEM GEOMETRIA"
    $trackMapStatusText.Foreground = ToBrush("#FBBF24")
  } elseif (-not $fresh) {
    $trackMapStatusText.Text = "DESATUALIZADO"
    $trackMapStatusText.Foreground = ToBrush("#FBBF24")
  } elseif ($closed -and ($source -eq "player_confirmed")) {
    $trackMapStatusText.Text = "CIRCUITO FECHADO"
    $trackMapStatusText.Foreground = ToBrush("#34D399")
  } elseif ($source -eq "player_confirmed") {
    $trackMapStatusText.Text = "CONFIRMADO (PARCIAL)"
    $trackMapStatusText.Foreground = ToBrush($script:themePrimaryHex)
  } else {
    $trackMapStatusText.Text = "EM $WORD_CONSTRUCAO"
    $trackMapStatusText.Foreground = ToBrush("#FBBF24")
  }
}

function BoxesOverlap([double]$ax1, [double]$ay1, [double]$ax2, [double]$ay2, [double]$bx1, [double]$by1, [double]$bx2, [double]$by2) {
  return ($ax1 -lt $bx2 -and $ax2 -gt $bx1 -and $ay1 -lt $by2 -and $ay2 -gt $by1)
}

function EmitTrackMapStatsDiagnostic($stats) {
  try {
    if ($null -eq $stats) { return }
    $nowMs = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $hasAnomaly = ($stats.MarkersRejected -gt 0) -or ($stats.CarsValid -gt $stats.MarkersVisible) -or ($stats.CarsReported -gt 0 -and $stats.MarkersVisible -eq 0)
    $sig = "$($stats.CarsReported)|$($stats.CarsReceived)|$($stats.CarsValid)|$($stats.CarsProjected)|$($stats.MarkersVisible)|$($stats.LabelsVisible)|$($stats.MarkersRejected)|$($stats.PlayerMarkerVisible)"
    $minInterval = if ($hasAnomaly) { [int64]5000 } else { [int64]15000 }
    if (($sig -eq $script:diagLastStatsSig) -and (($nowMs - $script:diagLastStatsMs) -lt $minInterval)) {
      return
    }
    if (($sig -ne $script:diagLastStatsSig) -and (-not $hasAnomaly) -and (($nowMs - $script:diagLastStatsMs) -lt [int64]4000)) {
      return
    }
    $script:diagLastStatsSig = $sig
    $script:diagLastStatsMs = $nowMs
    $pVis = if ($stats.PlayerMarkerVisible) { "1" } else { "0" }
    $line = "DIAG:TRACK_MAP:stats:UpdateTrackMapCars:rep=$($stats.CarsReported) recv=$($stats.CarsReceived) valid=$($stats.CarsValid) proj=$($stats.CarsProjected) dots=$($stats.MarkersVisible) lbls=$($stats.LabelsVisible) rej=$($stats.MarkersRejected) (coord=$($stats.RejectedInvalidCoord),proj=$($stats.RejectedProjFail),pool=$($stats.RejectedPoolLimit),wpf=$($stats.RejectedWpfFail),oob=$($stats.OutOfBoundsCount)) player=$pVis"
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
  } catch {}
}

function NormalizeCarColorHex([string]$rawHex) {
  if ([string]::IsNullOrWhiteSpace($rawHex)) { return "#94A3B8" }
  $trimmed = $rawHex.Trim()
  if ($trimmed -match '^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8}|[0-9A-Fa-f]{3})$') {
    return $trimmed
  }
  return "#94A3B8"
}

function UpdateTrackMapCars($carsArr, [int]$reportedCars = -1) {
  $carList = @()
  if ($null -ne $carsArr) {
    if ($carsArr -is [System.Array]) {
      $carList = $carsArr
    } elseif ($carsArr -is [System.Collections.IList]) {
      $carList = @($carsArr)
    } else {
      $carList = @($carsArr)
    }
  }

  $carsReceived = [int]$carList.Count
  $carsReportedCount = if ($reportedCars -ge 0) { $reportedCars } else { $carsReceived }

  if ($null -eq $script:trackTransform -or $carsReceived -eq 0) {
    HideAllTrackMapCars
    $script:lastTrackMapStats = @{
      CarsReported = $carsReportedCount
      CarsReceived = $carsReceived
      CarsValid = 0
      CarsProjected = 0
      MarkersVisible = 0
      LabelsVisible = 0
      MarkersRejected = 0
      RejectedInvalidCoord = 0
      RejectedProjFail = 0
      RejectedPoolLimit = 0
      RejectedWpfFail = 0
      OutOfBoundsCount = 0
      PlayerMarkerVisible = $false
    }
    if ($carsReportedCount -gt 0 -and $null -eq $script:trackTransform) {
      EmitTrackMapStatsDiagnostic $script:lastTrackMapStats
    }
    return
  }

  $tf = $script:trackTransform
  $viewW = [double]$tf.ViewportWidth
  $viewH = [double]$tf.ViewportHeight

  # Compensacao de legibilidade para escalas reduzidas (ex.: 75%): mantem marcadores e siglas sempre visiveis
  $effUiScale = [Math]::Max(0.75, [double]$script:currentUiScale)
  $invScale = if ($effUiScale -lt 1.0) { [Math]::Min(1.28, (1.0 / $effUiScale)) } else { 1.0 }

  # Resolve posicao real do jogador diretamente do array de carros (fallback lastPlayerPos)
  $resolvedPlayerPos = $script:lastPlayerPos
  foreach ($cScan in $carList) {
    if ($null -eq $cScan) { continue }
    if ([bool](GetJsonProp $cScan "p" $false)) {
      $pScanned = [int](GetJsonProp $cScan "pos" 0)
      if ($pScanned -gt 0) { $resolvedPlayerPos = $pScanned }
      break
    }
  }

  $carsValid = 0
  $carsProjected = 0
  $markersVisible = 0
  $labelsVisible = 0
  $rejectedInvalidCoord = 0
  $rejectedProjFail = 0
  $rejectedPoolLimit = 0
  $rejectedWpfFail = 0
  $outOfBoundsCount = 0
  $playerMarkerVisible = $false

  $entries = New-Object System.Collections.Generic.List[object]
  $usedCount = 0

  # FASE 1: Validacao de dados e projecao matematica pura (ZERO modificacao WPF)
  foreach ($car in $carList) {
    if ($null -eq $car) {
      $rejectedInvalidCoord++
      continue
    }
    if ($usedCount -ge $script:carSlots.Count) {
      $rejectedPoolLimit++
      continue
    }

    $wx = [double]::NaN
    $wz = [double]::NaN
    try {
      $wx = [double](GetJsonProp $car "x" ([double]::NaN))
      $wz = [double](GetJsonProp $car "z" ([double]::NaN))
    } catch {
      $rejectedInvalidCoord++
      continue
    }
    if ([double]::IsNaN($wx) -or [double]::IsInfinity($wx) -or [double]::IsNaN($wz) -or [double]::IsInfinity($wz)) {
      $rejectedInvalidCoord++
      continue
    }
    $carsValid++

    $sx = [double]::NaN
    $sy = [double]::NaN
    try {
      $proj = ProjectTrackPoint $wx $wz $tf
      $sx = [double]$proj[0]
      $sy = [double]$proj[1]
    } catch {
      $rejectedProjFail++
      continue
    }
    if ([double]::IsNaN($sx) -or [double]::IsInfinity($sx) -or [double]::IsNaN($sy) -or [double]::IsInfinity($sy)) {
      $rejectedProjFail++
      continue
    }
    $carsProjected++
    if ($sx -lt 0.0 -or $sx -gt $viewW -or $sy -lt 0.0 -or $sy -gt $viewH) {
      $outOfBoundsCount++
    }

    $isPlayer = [bool](GetJsonProp $car "p" $false)
    $isPit = [bool](GetJsonProp $car "pit" $false)
    $isOut = [bool](GetJsonProp $car "out" $false)
    $abbr = [string](GetJsonProp $car "a" "")
    $abbr = $abbr.Trim()
    $colHex = NormalizeCarColorHex ([string](GetJsonProp $car "c" "#94A3B8"))
    $pos = [int](GetJsonProp $car "pos" 0)

    $slot = $script:carSlots[$usedCount]
    $usedCount++

    $dotSize = if ($isPlayer) {
      [Math]::Round(12.4 * $invScale, 1)
    } elseif ($isOut) {
      [Math]::Round(7.2 * $invScale, 1)
    } elseif ($isPit) {
      [Math]::Round(8.8 * $invScale, 1)
    } else {
      [Math]::Round(9.2 * $invScale, 1)
    }
    $zOrder = if ($isPlayer) { 90 } elseif ($isOut) { 8 } elseif ($isPit) { 22 } else { 30 }

    # Prioridade alinhada exatamente com F1TrackMapPanel.tsx: Jogador > Rivais diretos (+/-1,+/-2) > Lider/Top3 > PIT > Restantes
    $prio = -1
    if ($isPlayer) {
      $prio = 1000
    } elseif ((-not $isOut) -and ($abbr.Length -gt 0)) {
      if ($resolvedPlayerPos -gt 0 -and $pos -gt 0 -and [Math]::Abs($pos - $resolvedPlayerPos) -eq 1) {
        $prio = 800
      } elseif ($resolvedPlayerPos -gt 0 -and $pos -gt 0 -and [Math]::Abs($pos - $resolvedPlayerPos) -eq 2) {
        $prio = 700
      } elseif ($pos -eq 1) {
        $prio = 520
      } elseif ($pos -gt 1 -and $pos -le 3) {
        $prio = 300 - ($pos * 10)
      } elseif ($isPit) {
        $pitRank = if ($pos -gt 0) { $pos } else { 20 }
        $prio = 160 - $pitRank
      } else {
        $gridRank = if ($pos -gt 0) { $pos } else { 24 }
        $prio = 100 - $gridRank
      }
    }

    [void]$entries.Add(@{
      Slot = $slot
      Sx = $sx
      Sy = $sy
      DotSize = $dotSize
      IsPlayer = $isPlayer
      IsPit = $isPit
      IsOut = $isOut
      Abbr = $abbr
      ColorHex = $colHex
      ZOrder = $zOrder
      Priority = $prio
    })
  }

  # FASE 2: Renderizacao INDEPENDENTE de TODOS os marcadores validos (NUNCA abortada por halo ou etiqueta)
  foreach ($e in $entries) {
    try {
      $slot = $e.Slot
      $sx = [double]$e.Sx
      $sy = [double]$e.Sy
      $dotSize = [double]$e.DotSize
      $slot.Dot.Width = $dotSize
      $slot.Dot.Height = $dotSize
      $slot.Dot.Fill = ToBrush($e.ColorHex)
      $slot.Dot.Stroke = if ($e.IsPlayer) { ToBrush("#FFFFFF") } elseif ($e.IsPit) { ToBrush("#FBBF24") } else { ToBrush("#020712") }
      $slot.Dot.StrokeThickness = if ($e.IsPlayer) { 2.2 } else { 1.6 }
      $slot.Dot.Opacity = if ($e.IsOut) { 0.35 } elseif ($e.IsPit) { 0.88 } else { 1.0 }
      [System.Windows.Controls.Canvas]::SetLeft($slot.Dot, $sx - ($dotSize / 2.0))
      [System.Windows.Controls.Canvas]::SetTop($slot.Dot, $sy - ($dotSize / 2.0))
      [System.Windows.Controls.Panel]::SetZIndex($slot.Dot, [int]$e.ZOrder)
      $slot.Dot.Visibility = [System.Windows.Visibility]::Visible
      $markersVisible++
      if ($e.IsPlayer) {
        $playerMarkerVisible = $true
      }
    } catch {
      $rejectedWpfFail++
      try { $e.Slot.Dot.Visibility = [System.Windows.Visibility]::Collapsed } catch {}
      ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapCars_Dot" $_
    }
  }

  # FASE 3: Renderizacao ISOLADA dos halos (Jogador + PIT com DoubleCollection congelado pre-alocado)
  $playerDotBox = $null
  foreach ($e in $entries) {
    try {
      $slot = $e.Slot
      $sx = [double]$e.Sx
      $sy = [double]$e.Sy
      if ($e.IsPlayer) {
        $haloSize = [Math]::Round(20.8 * $invScale, 1)
        $slot.Halo.Width = $haloSize
        $slot.Halo.Height = $haloSize
        $slot.Halo.StrokeThickness = 2.0
        $slot.Halo.Stroke = ToBrush("#FFFFFF")
        $slot.Halo.StrokeDashArray = $script:emptyDashArray
        [System.Windows.Controls.Canvas]::SetLeft($slot.Halo, $sx - ($haloSize / 2.0))
        [System.Windows.Controls.Canvas]::SetTop($slot.Halo, $sy - ($haloSize / 2.0))
        [System.Windows.Controls.Panel]::SetZIndex($slot.Halo, 89)
        $slot.Halo.Visibility = [System.Windows.Visibility]::Visible
        $pRad = ($haloSize / 2.0) + 1.5
        $playerDotBox = @{ X1 = ($sx - $pRad); Y1 = ($sy - $pRad); X2 = ($sx + $pRad); Y2 = ($sy + $pRad) }
      } elseif ($e.IsPit -and (-not $e.IsOut)) {
        $haloSize = [Math]::Round(14.4 * $invScale, 1)
        $slot.Halo.Width = $haloSize
        $slot.Halo.Height = $haloSize
        $slot.Halo.StrokeThickness = 1.4
        $slot.Halo.Stroke = ToBrush("#FBBF24")
        $slot.Halo.StrokeDashArray = $script:pitHaloDashArray
        [System.Windows.Controls.Canvas]::SetLeft($slot.Halo, $sx - ($haloSize / 2.0))
        [System.Windows.Controls.Canvas]::SetTop($slot.Halo, $sy - ($haloSize / 2.0))
        [System.Windows.Controls.Panel]::SetZIndex($slot.Halo, 21)
        $slot.Halo.Visibility = [System.Windows.Visibility]::Visible
      } else {
        $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
      }
    } catch {
      try { $e.Slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed } catch {}
      ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapCars_Halo" $_
    }
  }

  # FASE 4: Gestao adaptativa de colisoes de etiquetas (ISOLADA - nunca oculta marcadores validos)
  $area = $viewW * $viewH
  $maxLabels = if ($area -lt 32000.0) { 8 } elseif ($area -lt 62000.0) { 14 } else { 24 }
  $placedBoxes = New-Object System.Collections.Generic.List[object]
  $sorted = @($entries | Sort-Object -Property @{ Expression = { $_.Priority }; Descending = $true })

  foreach ($e in $sorted) {
    try {
      $slot = $e.Slot
      if ($e.Priority -lt 0 -or $e.IsOut -or $e.Abbr.Length -eq 0) {
        $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
        $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
        continue
      }
      if ((-not $e.IsPlayer) -and ($labelsVisible -ge $maxLabels)) {
        $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
        $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
        continue
      }

      $lblText = if ($e.IsPit) { "$($e.Abbr) PIT" } else { $e.Abbr }
      $fontSz = if ($e.IsPlayer) { [Math]::Round(9.8 * $invScale, 1) } else { [Math]::Round(8.6 * $invScale, 1) }
      $charW = $fontSz * 0.64
      $lblW = [Math]::Max(26.0, ($lblText.Length * $charW) + 9.0)
      $lblH = [Math]::Max(14.0, ($fontSz * 1.48) + 2.5)
      $r = ($e.DotSize / 2.0) + 4.0
      $rFar = $r + 12.0
      $sx = [double]$e.Sx
      $sy = [double]$e.Sy
      # HF-2026-PIT-EXIT: nunca acumular etiquetas de adversarios fora do viewport nas margens (paridade com F1TrackMapPanel.tsx)
      $edgePad = 4.0
      if ((-not $e.IsPlayer) -and (($sx -lt $edgePad) -or ($sx -gt ($viewW - $edgePad)) -or ($sy -lt $edgePad) -or ($sy -gt ($viewH - $edgePad)))) {
        $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
        $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
        continue
      }

      $candidates = @(
        @(($sx + $r), ($sy - ($lblH / 2.0))),
        @(($sx - $r - $lblW), ($sy - ($lblH / 2.0))),
        @(($sx - ($lblW / 2.0)), ($sy - $r - $lblH)),
        @(($sx - ($lblW / 2.0)), ($sy + $r)),
        @(($sx + $r), ($sy - $r - $lblH)),
        @(($sx - $r - $lblW), ($sy - $r - $lblH)),
        @(($sx + $r), ($sy + $r)),
        @(($sx - $r - $lblW), ($sy + $r)),
        @(($sx + $rFar), ($sy - ($lblH / 2.0))),
        @(($sx - $rFar - $lblW), ($sy - ($lblH / 2.0)))
      )

      $chosenX = [double]::NaN
      $chosenY = [double]::NaN
      foreach ($cand in $candidates) {
        $cx1 = [Math]::Min(($viewW - $lblW - 2.0), [Math]::Max(2.0, [double]$cand[0]))
        $cy1 = [Math]::Min(($viewH - $lblH - 2.0), [Math]::Max(2.0, [double]$cand[1]))
        $cx2 = $cx1 + $lblW
        $cy2 = $cy1 + $lblH

        # Nenhuma etiqueta de adversario pode cobrir o marcador do jogador
        if ((-not $e.IsPlayer) -and ($null -ne $playerDotBox)) {
          if (BoxesOverlap $cx1 $cy1 $cx2 $cy2 $playerDotBox.X1 $playerDotBox.Y1 $playerDotBox.X2 $playerDotBox.Y2) {
            continue
          }
        }

        $collides = $false
        foreach ($box in $placedBoxes) {
          if (BoxesOverlap ($cx1 - 1.5) ($cy1 - 1.5) ($cx2 + 1.5) ($cy2 + 1.5) $box.X1 $box.Y1 $box.X2 $box.Y2) {
            $collides = $true
            break
          }
        }
        if (-not $collides) {
          $chosenX = $cx1
          $chosenY = $cy1
          break
        }
      }

      if ([double]::IsNaN($chosenX)) {
        if ($e.IsPlayer) {
          $chosenX = [Math]::Min(($viewW - $lblW - 2.0), [Math]::Max(2.0, ($sx + $r)))
          $chosenY = [Math]::Min(($viewH - $lblH - 2.0), [Math]::Max(2.0, ($sy - ($lblH / 2.0))))
        } else {
          $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
          $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
          continue
        }
      }

      [void]$placedBoxes.Add(@{ X1 = $chosenX; Y1 = $chosenY; X2 = ($chosenX + $lblW); Y2 = ($chosenY + $lblH) })
      $labelsVisible++

      $slot.Label.Text = $lblText
      $slot.Label.FontSize = $fontSz
      if ($e.IsPlayer) {
        $slot.Label.Foreground = ToBrush("#FFFFFF")
        $slot.LabelBox.Background = ToBrush("#F2030B17")
        $slot.LabelBox.BorderBrush = ToBrush($script:themePrimaryHex)
        $slot.LabelBox.BorderThickness = $script:labelBorderThick14
      } elseif ($e.IsPit) {
        $slot.Label.Foreground = ToBrush("#FDE68A")
        $slot.LabelBox.Background = ToBrush("#E61C1404")
        $slot.LabelBox.BorderBrush = ToBrush("#FBBF24")
        $slot.LabelBox.BorderThickness = $script:labelBorderThick10
      } else {
        $slot.Label.Foreground = ToBrush("#F1F5F9")
        $slot.LabelBox.Background = ToBrush("#E6020712")
        $slot.LabelBox.BorderBrush = ToBrush($e.ColorHex)
        $slot.LabelBox.BorderThickness = $script:labelBorderThick10
      }

      [System.Windows.Controls.Canvas]::SetLeft($slot.LabelBox, $chosenX)
      [System.Windows.Controls.Canvas]::SetTop($slot.LabelBox, $chosenY)
      [System.Windows.Controls.Panel]::SetZIndex($slot.LabelBox, ([int]$e.ZOrder + 2))
      $slot.LabelBox.Visibility = [System.Windows.Visibility]::Visible

      # Desenha linha guia discreta quando a etiqueta fica afastada do marcador real (associacao inequivoca)
      $anchorX = [Math]::Min(($chosenX + $lblW), [Math]::Max($chosenX, $sx))
      $anchorY = [Math]::Min(($chosenY + $lblH), [Math]::Max($chosenY, $sy))
      $distAnchor = [Math]::Sqrt([Math]::Pow($anchorX - $sx, 2) + [Math]::Pow($anchorY - $sy, 2))
      if ($distAnchor -gt (($e.DotSize / 2.0) + 5.5)) {
        $slot.Leader.X1 = $sx
        $slot.Leader.Y1 = $sy
        $slot.Leader.X2 = $anchorX
        $slot.Leader.Y2 = $anchorY
        $slot.Leader.Stroke = if ($e.IsPlayer) { ToBrush($script:themePrimaryHex) } else { ToBrush("#8894A3B8") }
        [System.Windows.Controls.Panel]::SetZIndex($slot.Leader, ([int]$e.ZOrder - 1))
        $slot.Leader.Visibility = [System.Windows.Visibility]::Visible
      } else {
        $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
      }
    } catch {
      try {
        $e.Slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
        $e.Slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
      } catch {}
      ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapCars_Label" $_
    }
  }

  # FASE 5: Limpeza garantida dos slots nao utilizados + contadores quantitativos com throttling
  for ($j = $usedCount; $j -lt $script:carSlots.Count; $j++) {
    $slot = $script:carSlots[$j]
    $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Leader.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Dot.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.LabelBox.Visibility = [System.Windows.Visibility]::Collapsed
  }

  $totalRejected = $rejectedInvalidCoord + $rejectedProjFail + $rejectedPoolLimit + $rejectedWpfFail
  $script:lastTrackMapStats = @{
    CarsReported = $carsReportedCount
    CarsReceived = $carsReceived
    CarsValid = $carsValid
    CarsProjected = $carsProjected
    MarkersVisible = $markersVisible
    LabelsVisible = $labelsVisible
    MarkersRejected = $totalRejected
    RejectedInvalidCoord = $rejectedInvalidCoord
    RejectedProjFail = $rejectedProjFail
    RejectedPoolLimit = $rejectedPoolLimit
    RejectedWpfFail = $rejectedWpfFail
    OutOfBoundsCount = $outOfBoundsCount
    PlayerMarkerVisible = $playerMarkerVisible
  }
  EmitTrackMapStatsDiagnostic $script:lastTrackMapStats
}

function RenderTrackMapGeometry($msg, [bool]$advanceDecay = $true) {
  $script:lastTrackGeomMsg = $msg
  if ($null -ne $trackMapCanvasHost -and $trackMapCanvasHost.ActualWidth -gt 60.0 -and $trackMapCanvasHost.ActualHeight -gt 45.0) {
    $script:trackCanvasW = [double]$trackMapCanvasHost.ActualWidth
    $script:trackCanvasH = [double]$trackMapCanvasHost.ActualHeight
  }

  $trackGeometryCanvas.Children.Clear()
  $script:trackPolylinesMain.Clear()
  $script:trackPolylinesCasing.Clear()
  $script:trackStartLineShape = $null

  $available = [bool](GetJsonProp $msg "available" $false)
  $fresh = [bool](GetJsonProp $msg "fresh" $false)
  $closedFlag = [bool](GetJsonProp $msg "closed" $false)
  $source = [string](GetJsonProp $msg "source" "none")
  $coverageVal = [double](GetJsonProp $msg "coverage" 0.0)
  $obsBuckets = [int](GetJsonProp $msg "observedBuckets" 0)
  $trackLen = [double](GetJsonProp $msg "trackLength" 0.0)
  $trackName = [string](GetJsonProp $msg "trackName" "CIRCUITO INDISPONIVEL")
  $sessionUID = [string](GetJsonProp $msg "sessionUID" "")
  $trackIdVal = GetJsonProp $msg "trackId" $null
  $boundsObj = GetJsonProp $msg "bounds" $null
  $segmentsArr = GetJsonProp $msg "segments" $null
  $startPt = GetJsonProp $msg "startPoint" $null

  $script:trackMapAvailable = $available
  $script:trackMapFresh = $fresh
  $rotKey = "$sessionUID|$trackIdVal"
  $sessionTrackKey = "$rotKey|$([int][Math]::Round($trackLen))"

  # Mudanca de sessao ou circuito limpa imediatamente carros anteriores, retencao visual e avisos Race Control (HF03)
  if ((-not [string]::IsNullOrWhiteSpace($sessionUID)) -and (-not [string]::IsNullOrWhiteSpace($script:lastTrackSessionUID)) -and ($sessionUID -ne $script:lastTrackSessionUID)) {
    $script:lastTrackCars = @()
    ResetOverlayFramingRetention $true
    HideAllTrackMapCars
    InvalidateRaceControlAlertUI $sessionUID
  } elseif ((-not [string]::IsNullOrWhiteSpace($script:retainedTrackSessionTrackKey)) -and ($sessionTrackKey -ne $script:retainedTrackSessionTrackKey)) {
    ResetOverlayFramingRetention $true
  }
  if (-not [string]::IsNullOrWhiteSpace($sessionUID)) {
    $script:lastTrackSessionUID = $sessionUID
  }
  $script:retainedTrackSessionTrackKey = $sessionTrackKey

  # Sincroniza identidade real do jogador dos carros atuais (invalida retencao se mudou)
  [void](UpdateOverlayPlayerIdentity $script:lastTrackCars)

  # HF-2026-PIT-EXIT.1: detetar poda de Flashback na geometria (observedBuckets diminuiu ou bounds contrairam > 5m)
  $gbMinX = [double]::NaN; $gbMaxX = [double]::NaN; $gbMinZ = [double]::NaN; $gbMaxZ = [double]::NaN
  $hasValidGeomBounds = $false
  if ($null -ne $boundsObj) {
    $gbMinX = [double](GetJsonProp $boundsObj "minX" ([double]::NaN))
    $gbMaxX = [double](GetJsonProp $boundsObj "maxX" ([double]::NaN))
    $gbMinZ = [double](GetJsonProp $boundsObj "minZ" ([double]::NaN))
    $gbMaxZ = [double](GetJsonProp $boundsObj "maxZ" ([double]::NaN))
    if ((-not [double]::IsNaN($gbMinX)) -and (-not [double]::IsNaN($gbMaxX)) -and (-not [double]::IsNaN($gbMinZ)) -and (-not [double]::IsNaN($gbMaxZ)) -and ($gbMaxX -ge $gbMinX) -and ($gbMaxZ -ge $gbMinZ)) {
      $hasValidGeomBounds = $true
    }
  }
  if ($available -and $hasValidGeomBounds) {
    $geomPruned = ($script:lastTrackObservedBuckets -gt 0 -and $obsBuckets -gt 0 -and $obsBuckets -lt $script:lastTrackObservedBuckets) -or (IsOverlayBoundsContracted $script:lastTrackGeomBounds $gbMinX $gbMaxX $gbMinZ $gbMaxZ 5.0)
    if ($geomPruned) {
      $script:retainedTrackBounds = $null
      $script:retainedTrackUnsupportedTicks = 0
      InvalidateRaceControlAlertUI ""
    }
    if ($obsBuckets -gt 0) {
      $script:lastTrackObservedBuckets = $obsBuckets
    }
    $script:lastTrackGeomBounds = @{ MinX = $gbMinX; MaxX = $gbMaxX; MinZ = $gbMinZ; MaxZ = $gbMaxZ }
  }

  $covPct = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round($coverageVal * 100.0)))
  $carCount = if ($null -ne $script:lastTrackCars -and ($script:lastTrackCars -is [System.Array] -or $script:lastTrackCars -is [System.Collections.ICollection])) { [int]$script:lastTrackCars.Count } else { 0 }

  $validSegments = New-Object System.Collections.Generic.List[object]
  if ($null -ne $segmentsArr -and ($segmentsArr -is [System.Array] -or $segmentsArr -is [System.Collections.IList])) {
    foreach ($seg in $segmentsArr) {
      if ($null -ne $seg -and ($seg -is [System.Array] -or $seg -is [System.Collections.IList]) -and $seg.Count -gt 0) {
        [void]$validSegments.Add($seg)
      }
    }
  }

  if ((-not $available) -or ($validSegments.Count -eq 0)) {
    $script:trackTransform = $null
    $trackMapEmptyText.Visibility = [System.Windows.Visibility]::Visible
    UpdateTrackMapStatusUI $available $fresh $source $closedFlag $covPct $trackName $carCount $script:telemetryActive
    HideAllTrackMapCars
    return
  }

  $tf = ComputeTrackTransform $boundsObj $validSegments $trackLen $closedFlag $coverageVal $rotKey $source $script:lastTrackCars $advanceDecay
  if ($null -eq $tf) {
    $script:trackTransform = $null
    $trackMapEmptyText.Visibility = [System.Windows.Visibility]::Visible
    UpdateTrackMapStatusUI $available $fresh $source $closedFlag $covPct $trackName $carCount $script:telemetryActive
    HideAllTrackMapCars
    return
  }

  $script:trackTransform = $tf
  $trackMapEmptyText.Visibility = [System.Windows.Visibility]::Collapsed
  UpdateTrackMapStatusUI $available $fresh $source $closedFlag $covPct $trackName $carCount $script:telemetryActive

  $casingBrush = ToBrush($script:themeCardBorderHex)
  $asphaltBrush = ToBrush("#0B1220")
  $mainBrush = if ($fresh) { ToBrush($script:themePrimaryHex) } else { ToBrush($script:themeTextMutedHex) }

  # Fecha visualmente o loop APENAS se closed -and existir exatamente 1 segmento continuo e extremos reais <= 40m
  $canCloseSingleLoop = $closedFlag -and ($validSegments.Count -eq 1) -and ($validSegments[0].Count -ge 3)
  $firstSegPts = $null

  for ($sIdx = 0; $sIdx -lt $validSegments.Count; $sIdx++) {
    $seg = $validSegments[$sIdx]
    $pts = New-Object System.Windows.Media.PointCollection
    $firstWx = 0.0; $firstWz = 0.0; $lastWx = 0.0; $lastWz = 0.0; $hasFirst = $false

    foreach ($pt in $seg) {
      if ($null -eq $pt -or (-not ($pt -is [System.Array] -or $pt -is [System.Collections.IList])) -or $pt.Count -lt 2) { continue }
      $wx = [double]$pt[0]; $wz = [double]$pt[1]
      if ([double]::IsNaN($wx) -or [double]::IsInfinity($wx) -or [double]::IsNaN($wz) -or [double]::IsInfinity($wz)) { continue }
      if (-not $hasFirst) { $firstWx = $wx; $firstWz = $wz; $hasFirst = $true }
      $lastWx = $wx; $lastWz = $wz
      $proj = ProjectTrackPoint $wx $wz $tf
      $pts.Add((New-Object System.Windows.Point([double]$proj[0], [double]$proj[1])))
    }

    if ($pts.Count -eq 0) { continue }
    if ($sIdx -eq 0) { $firstSegPts = $pts }

    if ($pts.Count -eq 1) {
      $singleDot = New-Object System.Windows.Shapes.Ellipse
      $singleDot.Width = 4.0; $singleDot.Height = 4.0
      $singleDot.Fill = $mainBrush
      [System.Windows.Controls.Canvas]::SetLeft($singleDot, $pts[0].X - 2.0)
      [System.Windows.Controls.Canvas]::SetTop($singleDot, $pts[0].Y - 2.0)
      [void]$trackGeometryCanvas.Children.Add($singleDot)
      $script:trackPolylinesMain.Add($singleDot)
      continue
    }

    if ($canCloseSingleLoop -and ($sIdx -eq 0)) {
      $endGap = [Math]::Sqrt([Math]::Pow($lastWx - $firstWx, 2) + [Math]::Pow($lastWz - $firstWz, 2))
      if ($endGap -le 40.0) {
        $pts.Add($pts[0])
      }
    }

    # Camada 1: contorno exterior tematico
    $casing = New-Object System.Windows.Shapes.Polyline
    $casing.Points = $pts
    $casing.Stroke = $casingBrush
    $casing.StrokeThickness = 7.4
    $casing.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    $casing.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
    $casing.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
    [void]$trackGeometryCanvas.Children.Add($casing)
    $script:trackPolylinesCasing.Add($casing)

    # Camada 2: asfalto escuro de contraste (faz destacar os marcadores coloridos das equipas)
    $asphalt = New-Object System.Windows.Shapes.Polyline
    $asphalt.Points = $pts
    $asphalt.Stroke = $asphaltBrush
    $asphalt.StrokeThickness = 4.6
    $asphalt.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    $asphalt.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
    $asphalt.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
    [void]$trackGeometryCanvas.Children.Add($asphalt)

    # Camada 3: linha central nitida do tema
    $line = New-Object System.Windows.Shapes.Polyline
    $line.Points = $pts
    $line.Stroke = $mainBrush
    $line.StrokeThickness = 2.2
    $line.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    $line.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
    $line.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
    [void]$trackGeometryCanvas.Children.Add($line)
    $script:trackPolylinesMain.Add($line)
  }

  # Linha de meta perpendicular projetada exatamente com a mesma transformacao (alinhada com React)
  if ($null -ne $startPt -and ($startPt -is [System.Array] -or $startPt -is [System.Collections.IList]) -and $startPt.Count -ge 2) {
    $stx = [double]$startPt[0]; $stz = [double]$startPt[1]
    if ((-not [double]::IsNaN($stx)) -and (-not [double]::IsNaN($stz))) {
      $sProj = ProjectTrackPoint $stx $stz $tf
      $sx0 = [double]$sProj[0]; $sy0 = [double]$sProj[1]
      $nx = 0.0; $ny = 1.0
      if ($null -ne $firstSegPts -and $firstSegPts.Count -ge 2) {
        $tx = $firstSegPts[1].X - $firstSegPts[0].X
        $ty = $firstSegPts[1].Y - $firstSegPts[0].Y
        $tLen = [Math]::Sqrt(($tx * $tx) + ($ty * $ty))
        if ($tLen -gt 0.001) {
          $nx = -$ty / $tLen
          $ny = $tx / $tLen
        }
      }
      $halfTick = 6.5
      $sfLine = New-Object System.Windows.Shapes.Line
      $sfLine.X1 = $sx0 - ($nx * $halfTick)
      $sfLine.Y1 = $sy0 - ($ny * $halfTick)
      $sfLine.X2 = $sx0 + ($nx * $halfTick)
      $sfLine.Y2 = $sy0 + ($ny * $halfTick)
      $sfLine.Stroke = ToBrush("#FFFFFF")
      $sfLine.StrokeThickness = 2.6
      $sfLine.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
      $sfLine.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
      [void]$trackGeometryCanvas.Children.Add($sfLine)
      $script:trackStartLineShape = $sfLine
    }
  }

  if ($script:telemetryActive -and $null -ne $script:lastTrackCars -and $script:lastTrackCars.Count -gt 0) {
    try {
      UpdateTrackMapCars $script:lastTrackCars
    } catch {
      ReportTrackMapDiagnostic "trackMapGeometry" "UpdateTrackMapCars" $_
    }
  } else {
    HideAllTrackMapCars
  }
}

function ApplyShapeDamage($shape, $pal) {
  if ($null -ne $shape -and $null -ne $pal) {
    $shape.Fill = ToBrush($pal.Fill)
    $shape.Stroke = ToBrush($pal.Stroke)
  }
}

function FormatOptPct($val, [bool]$avail) {
  if ((-not $avail) -or ($null -eq $val)) { return "--" }
  return "$([int][Math]::Round([double]$val))%"
}

function SetUnavailableCarVisuals() {
  $neu = GetDamagePalette $null $false
  foreach ($sh in @($carFwLeft, $carFwRight, $carWheelFl, $carWheelFr, $carWheelRl, $carWheelRr, $carBrakeFl, $carBrakeFr, $carBrakeRl, $carBrakeRr, $carFloor, $carSidepodL, $carSidepodR, $carDiffuser, $carEngineCore, $carGearboxCore, $carRearWing)) {
    ApplyShapeDamage $sh $neu
  }
  foreach ($fl in @($carFwLeftFlap, $carFwRightFlap, $carRearWingFlap)) {
    if ($null -ne $fl) { $fl.Stroke = ToBrush($neu.Stroke) }
  }
  $carDiagramSummary.Text = "DANOS: $WORD_INDISPONIVEL"
  $carDiagramSummary.Foreground = ToBrush("#94A3B8")
}

# Aplica o tema e layout iniciais antes do primeiro ciclo
ApplyTheme $script:currentTheme 0.90
ApplyResponsiveLayout 860.0 388.0 "race"
SetUnavailableCarVisuals

$script:parentTick = 0
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(80)
$timer.Add_Tick({
  $script:parentTick++
  if ($parentPid -gt 4 -and $script:parentTick -ge 15) {
    $script:parentTick = 0
    try {
      $liveParent = Get-Process -Id $parentPid -ErrorAction Stop
      if ($liveParent.ProcessName -notmatch '^(node|tsx)$') {
        $window.Close()
        return
      }
      if ($parentStartTicks -gt 0) {
        $liveTicks = [int64]0
        try { $liveTicks = [int64]$liveParent.StartTime.Ticks } catch { $liveTicks = $parentStartTicks }
        if ($liveTicks -ne $parentStartTicks) {
          $window.Close()
          return
        }
      }
    } catch {
      $window.Close()
      return
    }
  }

  $rawLine = $null
  while ($inQueue.TryDequeue([ref]$rawLine)) {
    if ($rawLine -eq "CMD:EXIT") {
      $window.Close()
      return
    }
    $msgType = "ipc_raw"
    try {
      $msg = $null
      try {
        if ($null -ne $jsonSerializer) {
          $msg = $jsonSerializer.DeserializeObject($rawLine)
        } else {
          $psObj = $rawLine | ConvertFrom-Json
          $msg = @{}
          foreach ($prop in $psObj.PSObject.Properties) {
            $msg[$prop.Name] = $prop.Value
          }
        }
      } catch {
        ReportTrackMapDiagnostic "ipc_raw" "DeserializeObject" $_
        continue
      }
      if ($null -eq $msg) { continue }
      $msgType = [string](GetJsonProp $msg "type" "")

      if ($msgType -eq "config") {
        $revNum = [int](GetJsonProp $msg "rev" 0)
        if ($revNum -gt 0 -and $revNum -lt $script:currentRev) {
          # Protege contra mensagens fora de ordem em rajadas rapidas
          continue
        }
        if ($revNum -gt 0) { $script:currentRev = $revNum }

        $mode = [string](GetJsonProp $msg "mode" "race")
        if ($mode -ne "compact" -and $mode -ne "race" -and $mode -ne "engineer") { $mode = "race" }
        $script:currentMode = $mode

        $theme = [string](GetJsonProp $msg "theme" "cyan")
        $locked = [bool](GetJsonProp $msg "locked" $true)
        $opacity = [double](GetJsonProp $msg "opacity" 0.9)
        $scale = [double](GetJsonProp $msg "scale" 1.0)
        $nx = [double](GetJsonProp $msg "x" 40.0)
        $ny = [double](GetJsonProp $msg "y" 40.0)
        $cwObj = GetJsonProp $msg "customWidth" $null
        $chObj = GetJsonProp $msg "customHeight" $null
        $script:autoHide = [bool](GetJsonProp $msg "autoHideWhenInactive" $false)

        $clampedScale = [Math]::Min(1.50, [Math]::Max(0.75, $scale))
        $dims = GetModeDims $mode

        $hasExplicitCustomDims = $false
        $targetW = $dims.RefW * $clampedScale
        $targetH = $dims.RefH * $clampedScale
        if ($null -ne $cwObj -and $null -ne $chObj) {
          $cwNum = [double]$cwObj
          $chNum = [double]$chObj
          if ((-not [double]::IsNaN($cwNum)) -and ($cwNum -gt 0.0) -and (-not [double]::IsNaN($chNum)) -and ($chNum -gt 0.0)) {
            $targetW = $cwNum
            $targetH = $chNum
            $hasExplicitCustomDims = $true
          }
        }

        ApplyTheme $theme $opacity

        # HOTFIX 02 (UI-01): Reduz/atualiza MinWidth/MinHeight e visibilidade dos paineis ANTES de atribuir Height/Width,
        # eliminando a coacao de altura herdada de race/engineer ao entrar em modo compact!
        $clampedGeom = ClampWindowGeometry $nx $ny $targetW $targetH $mode
        ApplyResponsiveLayout $clampedGeom.W $clampedGeom.H $mode

        if ($mode -eq "compact" -and (-not $hasExplicitCustomDims)) {
          $measuredCompactH = MeasureCompactDesiredHeight $clampedGeom.W
          $clampedGeom = ClampWindowGeometry $nx $ny $clampedGeom.W $measuredCompactH "compact"
          ApplyResponsiveLayout $clampedGeom.W $clampedGeom.H "compact"
        }

        $window.Width = $clampedGeom.W
        $window.Height = $clampedGeom.H
        $window.Left = $clampedGeom.X
        $window.Top = $clampedGeom.Y

        $window.UpdateLayout()
        RefreshScaleBadgeFromActual
        SyncTrackMapCanvasSizeAndRedraw
        RefreshProportionalMeters

        # Reaplica sempre o estilo Win32 (remove TRANSPARENT + NOACTIVATE quando desbloqueada, restaura quando bloqueada)
        ApplyLockVisualState $locked

        if ($script:autoHide -and (-not $script:telemetryActive) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }

        EmitConfigAck $script:currentRev
      } elseif ($msgType -eq "trackMapGeometry") {
        try {
          RenderTrackMapGeometry $msg
        } catch {
          ReportTrackMapDiagnostic "trackMapGeometry" "RenderTrackMapGeometry" $_
        }
      } elseif ($msgType -eq "telemetry") {
        $active = [bool](GetJsonProp $msg "active" $false)
        $script:telemetryActive = $active

        if ($script:autoHide -and (-not $active) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }

        $rcState = [string](GetJsonProp $msg "raceControlState" "SESSION_INACTIVE")
        $rcDetailed = [string](GetJsonProp $msg "raceControlDetailedState" "")
        $scDelta = GetJsonProp $msg "safetyCarDeltaSec" $null
        $dataStale = [bool](GetJsonProp $msg "dataStale" $false)
        $rcEffectiveState = if ($rcState -eq "SAFETY_CAR_RETURNING" -and $rcDetailed -eq "VSC_ENDING") { "VSC_ENDING" } else { $rcState }
        $rcVis = ResolveRaceControlVisual $rcEffectiveState $scDelta $active $dataStale

        $raceControlBar.Background = ToBrush($rcVis.BgHex)
        $raceControlBar.BorderBrush = ToBrush($rcVis.BorderHex)
        $raceControlBadge.BorderBrush = ToBrush($rcVis.BorderHex)
        $raceControlText.Text = $rcVis.Label
        $raceControlText.Foreground = ToBrush($rcVis.TextHex)
        $raceControlSubText.Text = $rcVis.Sub
        $raceControlSubText.Foreground = ToBrush($rcVis.TextHex)
        $udpLed.Fill = ToBrush($rcVis.LedHex)

        if (-not $active) {
          # ESTADO INDISPONIVEL (ZERO DADOS SIMULADOS, ZERO VERDE FALSO)
          ProcessRaceControlAlertTelemetry $rcEffectiveState $scDelta $false $dataStale $false $false $script:lastTrackSessionUID
          $script:lastPlayerPos = 0
          $script:lastErsPct = -1
          $script:lastTyreWears = @{ "fl" = 0; "fr" = 0; "rl" = 0; "rr" = 0 }
          $script:lastWearAvailable = $false
          $posLapText.Text = "P-- $SYM_DOT VOLTA --"
          $gapAheadText.Text = "FRT $SYM_EMDASH"
          $gapBehindText.Text = "TRS $SYM_EMDASH"
          $gapLeaderText.Text = "L" + $SYM_I_ACUTE + "D $SYM_EMDASH"
          $drsText.Text = "DRS --"
          $drsText.Foreground = ToBrush($script:themeTextMutedHex)
          $speedGearRpmText.Text = "-- KM/H $SYM_DOT M- $SYM_DOT ---- RPM"
          $compoundCompactText.Text = "COMPOSTO $WORD_INDISPONIVEL | $WORD_MAX --% | ERS --%"
          $compactFuelErsText.Text = "COMB -- kg | MARGEM --"
          $carCompoundText.Text = "COMPOSTO N/D"

          foreach ($tSet in @(
            @($tyreFlBox, $tyreFlHead, $tyreFlWear, $tyreFlBar, $tyreFlMeta, "FL", $compactTyreFlBox, $compactTyreFlText),
            @($tyreFrBox, $tyreFrHead, $tyreFrWear, $tyreFrBar, $tyreFrMeta, "FR", $compactTyreFrBox, $compactTyreFrText),
            @($tyreRlBox, $tyreRlHead, $tyreRlWear, $tyreRlBar, $tyreRlMeta, "RL", $compactTyreRlBox, $compactTyreRlText),
            @($tyreRrBox, $tyreRrHead, $tyreRrWear, $tyreRrBar, $tyreRrMeta, "RR", $compactTyreRrBox, $compactTyreRrText)
          )) {
            $tSet[0].BorderBrush = ToBrush($script:themeCardBorderHex)
            $tSet[1].Text = "$($tSet[5]) $SYM_DOT --$($SYM_DEG)C"; $tSet[1].Foreground = ToBrush("#94A3B8")
            $tSet[2].Text = "DESG --%"; $tSet[2].Foreground = ToBrush("#94A3B8")
            $tSet[3].Width = 0; $tSet[3].Background = ToBrush("#475569")
            $tSet[4].Text = "DANO --% $SYM_DOT TRV --$SYM_DEG"; $tSet[4].Foreground = ToBrush("#64748B")
            $tSet[6].BorderBrush = ToBrush($script:themeCardBorderHex)
            $tSet[7].Text = "$($tSet[5]) --% $SYM_DOT --$SYM_DEG"; $tSet[7].Foreground = ToBrush("#94A3B8")
          }

          SetUnavailableCarVisuals

          $fuelSemanticText.Text = $WORD_INDISPONIVEL
          $fuelSemanticText.Foreground = ToBrush("#94A3B8")
          $fuelHeadText.Text = "-- kg"
          $fuelLapsText.Text = "--"
          $fuelLapsText.Foreground = ToBrush("#94A3B8")

          $ersHeadText.Text = "ERS ($WORD_INDISPONIVEL)"
          $ersPctText.Text = "--%"
          $ersBarFill.Width = 0
          $ersBarFill.Background = ToBrush("#475569")
          $ersStateText.Text = "DADOS INDISPON" + $SYM_I_ACUTE + "VEIS"
          $ersStateText.Foreground = ToBrush("#94A3B8")

          $raceRadioText.Text = "Aguardando pacotes UDP do F1 25 na porta 20777..."
          $raceRadioText.Foreground = ToBrush($script:themeTextMutedHex)
          $compactRadioText.Text = "$($WORD_RADIO): Aguardando telemetria UDP 20777..."
          $compactRadioText.Foreground = ToBrush($script:themeTextMutedHex)

          $engAeroStatusTitle.Text = "INTEGRIDADE AERO & CHASSIS: $WORD_INDISPONIVEL"
          $engAeroStatusTitle.Foreground = ToBrush("#94A3B8")
          $engAeroDetailsText.Text = "ASA E -- | ASA D -- | ASA T -- | FUNDO -- | DIF -- | SIDEPOD --"
          $engPowertrainText.Text = "MOTOR -- | CAIXA -- | $WORD_TRAVOES -- | FALHAS --"
          $engTempsText.Text = "SUP: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG"
          $engInnerMotorText.Text = "N" + $SYM_U_ACUTE + "C: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG $SYM_DOT MOT --$SYM_DEG"
          $engBrakesTempText.Text = "TRV: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG"
          $engTrackText.Text = "PISTA --$SYM_DEG $SYM_DOT AR --$SYM_DEG $SYM_DOT CLIMA $WORD_INDISPONIVEL $SYM_DOT PEN -- $SYM_DOT AV --"

          $script:lastTrackCars = @()
          ResetOverlayFramingRetention $true
          try {
            HideAllTrackMapCars
            $mMeta = GetJsonProp $msg "mapMeta" $null
            if ($null -ne $mMeta) {
              UpdateTrackMapStatusUI ([bool](GetJsonProp $mMeta "available" $false)) ([bool](GetJsonProp $mMeta "fresh" $false)) ([string](GetJsonProp $mMeta "source" "none")) ([bool](GetJsonProp $mMeta "closed" $false)) ([int](GetJsonProp $mMeta "coveragePct" 0)) ([string](GetJsonProp $mMeta "trackName" "CIRCUITO INDISPONIVEL")) 0 $false
            }
          } catch {
            ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapStatusUI" $_
          }
        } else {
          # TELEMETRIA REAL F1 25 ATIVA
          $pos = [int](GetJsonProp $msg "position" 0)
          $script:lastPlayerPos = $pos
          $lap = [int](GetJsonProp $msg "currentLap" 0)
          $totLaps = [int](GetJsonProp $msg "totalLaps" 0)
          $sessType = GetJsonProp $msg "sessionType" $null
          $posStr = if ($pos -gt 0) { "P$pos" } else { "P--" }
          $lapStr = FormatSessionLapLabel $sessType $lap $totLaps
          $posLapText.Text = "$posStr $SYM_DOT $lapStr"

          # Gaps separados e honestos (nunca substitui null por 0.0s nem por estado falso de pista livre)
          $gapAExact = GetJsonProp $msg "gapToCarAheadExactSec" $null
          $gapBExact = GetJsonProp $msg "gapToCarBehindExactSec" $null
          $gapLExact = GetJsonProp $msg "gapToRaceLeaderExactSec" $null
          $isLastPos = [bool](GetJsonProp $msg "isLastPosition" $false)
          $gapAheadText.Text = FormatGapValue $gapAExact "FRT" "+" ($pos -eq 1)
          $gapBehindText.Text = FormatGapValue $gapBExact "TRS" "-" $isLastPos
          $gapLeaderText.Text = if ($pos -eq 1) { ("L" + $SYM_I_ACUTE + "D P1") } else { FormatGapValue $gapLExact ("L" + $SYM_I_ACUTE + "D") "+" $false }

          $drsAct = [bool](GetJsonProp $msg "drsActive" $false)
          $drsAll = [bool](GetJsonProp $msg "drsAllowed" $false)
          $drsAllAvail = [bool](GetJsonProp $msg "drsAllowedAvailable" $true)
          $drsFaultVal = GetJsonProp $msg "drsFault" $null
          if ($null -ne $drsFaultVal -and [int]$drsFaultVal -ne 0) {
            $drsText.Text = "DRS FALHA"
            $drsText.Foreground = ToBrush("#F87171")
          } elseif ($drsAct) {
            $drsText.Text = "DRS ATIVO"
            $drsText.Foreground = ToBrush("#34D399")
          } elseif ($drsAllAvail -and $drsAll) {
            $drsText.Text = "DRS PRONTO"
            $drsText.Foreground = ToBrush($script:themeAccentHex)
          } elseif (-not $drsAllAvail) {
            $drsText.Text = "DRS --"
            $drsText.Foreground = ToBrush($script:themeTextMutedHex)
          } else {
            $drsText.Text = "DRS OFF"
            $drsText.Foreground = ToBrush($script:themeTextMutedHex)
          }

          $defaultTelemAvail = -not $dataStale
          $carTelemAvail = [bool](GetJsonProp $msg "carTelemetryAvailable" $defaultTelemAvail)
          $speedAvail = [bool](GetJsonProp $msg "speedAvailable" $carTelemAvail)
          $gearAvail = [bool](GetJsonProp $msg "gearAvailable" $carTelemAvail)
          $rpmAvail = [bool](GetJsonProp $msg "rpmAvailable" $carTelemAvail)
          $spdRaw = GetJsonProp $msg "speedKmh" $null
          $grRaw = GetJsonProp $msg "gear" $null
          $rpmRaw = GetJsonProp $msg "engineRpm" $null
          $spdStr = if ($speedAvail -and $null -ne $spdRaw) { "$([int]$spdRaw) KM/H" } else { "-- KM/H" }
          $grStr = if ($gearAvail -and $null -ne $grRaw) {
            $grVal = [int]$grRaw
            if ($grVal -eq 0) { "MN" } elseif ($grVal -eq -1) { "MR" } else { "M$grVal" }
          } else { "M-" }
          $rpmStr = if ($rpmAvail -and $null -ne $rpmRaw) { "$([int]$rpmRaw) RPM" } else { "---- RPM" }
          $speedGearRpmText.Text = "$spdStr $SYM_DOT $grStr $SYM_DOT $rpmStr"

          $comp = [string](GetJsonProp $msg "visualTyreCompound" "")
          $compPt = [string](GetJsonProp $msg "visualTyreLabelPt" "")
          $ageRaw = GetJsonProp $msg "tyresAgeLaps" $null
          $ageAvail = [bool](GetJsonProp $msg "tyresAgeAvailable" ($null -ne $ageRaw))
          $ageStr = if ($ageAvail -and $null -ne $ageRaw) { "$([int]$ageRaw)V" } else { "--" }
          $maxW = [int](GetJsonProp $msg "maxTyreWear" 0)
          $wearAvail = [bool](GetJsonProp $msg "wearAvailable" ([bool](GetJsonProp $msg "damageAvailable" $false)))
          $maxWStr = if ($wearAvail) { "$maxW%" } else { "--%" }
          $ersAvail = [bool](GetJsonProp $msg "ersAvailable" $false)
          $ersPctRaw = GetJsonProp $msg "ersBatteryPct" $null
          $ersBatteryAvail = [bool](GetJsonProp $msg "ersBatteryAvailable" ($ersAvail -and $null -ne $ersPctRaw))
          $compDisplay = if (-not [string]::IsNullOrWhiteSpace($compPt)) { $compPt.ToUpperInvariant() } elseif (-not [string]::IsNullOrWhiteSpace($comp)) { $comp.ToUpperInvariant() } else { "PNEU --" }
          $ersSummaryStr = if ($ersBatteryAvail -and $null -ne $ersPctRaw) { "$([Math]::Min(100, [Math]::Max(0, [int]$ersPctRaw)))%" } else { "--%" }
          $compoundCompactText.Text = "$compDisplay ($ageStr) | $WORD_MAX $maxWStr | ERS $ersSummaryStr"
          $carCompoundText.Text = "$compDisplay $SYM_DOT $ageStr"

          # Pneus, Temperaturas e Danos Reais (com disponibilidade explicita)
          $dmgAvail = [bool](GetJsonProp $msg "damageAvailable" $false)
          $tempsAvail = [bool](GetJsonProp $msg "tempsAvailable" $false)
          $tw = GetJsonProp $msg "tyresWear" $null
          $ti = GetJsonProp $msg "tyresInnerTempC" $null
          $ts = GetJsonProp $msg "tyresSurfaceTempC" $null
          $td = GetJsonProp $msg "tyresDamage" $null
          $bd = GetJsonProp $msg "brakesDamage" $null
          $bt = GetJsonProp $msg "brakesTempC" $null

          $wFl = if ($null -ne $tw) { [int](GetJsonProp $tw "fl" 0) } else { 0 }
          $wFr = if ($null -ne $tw) { [int](GetJsonProp $tw "fr" 0) } else { 0 }
          $wRl = if ($null -ne $tw) { [int](GetJsonProp $tw "rl" 0) } else { 0 }
          $wRr = if ($null -ne $tw) { [int](GetJsonProp $tw "rr" 0) } else { 0 }
          $script:lastTyreWears = @{ "fl" = $wFl; "fr" = $wFr; "rl" = $wRl; "rr" = $wRr }
          $script:lastWearAvailable = $wearAvail

          $iFl = if ($null -ne $ti) { [int](GetJsonProp $ti "fl" 0) } else { 0 }
          $iFr = if ($null -ne $ti) { [int](GetJsonProp $ti "fr" 0) } else { 0 }
          $iRl = if ($null -ne $ti) { [int](GetJsonProp $ti "rl" 0) } else { 0 }
          $iRr = if ($null -ne $ti) { [int](GetJsonProp $ti "rr" 0) } else { 0 }

          $sFl = if ($null -ne $ts) { [int](GetJsonProp $ts "fl" 0) } else { 0 }
          $sFr = if ($null -ne $ts) { [int](GetJsonProp $ts "fr" 0) } else { 0 }
          $sRl = if ($null -ne $ts) { [int](GetJsonProp $ts "rl" 0) } else { 0 }
          $sRr = if ($null -ne $ts) { [int](GetJsonProp $ts "rr" 0) } else { 0 }

          $tdFl = if ($dmgAvail -and $null -ne $td) { GetJsonProp $td "fl" $null } else { $null }
          $tdFr = if ($dmgAvail -and $null -ne $td) { GetJsonProp $td "fr" $null } else { $null }
          $tdRl = if ($dmgAvail -and $null -ne $td) { GetJsonProp $td "rl" $null } else { $null }
          $tdRr = if ($dmgAvail -and $null -ne $td) { GetJsonProp $td "rr" $null } else { $null }

          $bdFl = if ($dmgAvail -and $null -ne $bd) { GetJsonProp $bd "fl" $null } else { $null }
          $bdFr = if ($dmgAvail -and $null -ne $bd) { GetJsonProp $bd "fr" $null } else { $null }
          $bdRl = if ($dmgAvail -and $null -ne $bd) { GetJsonProp $bd "rl" $null } else { $null }
          $bdRr = if ($dmgAvail -and $null -ne $bd) { GetJsonProp $bd "rr" $null } else { $null }

          $btFl = if ($tempsAvail -and $null -ne $bt) { GetJsonProp $bt "fl" $null } else { $null }
          $btFr = if ($tempsAvail -and $null -ne $bt) { GetJsonProp $bt "fr" $null } else { $null }
          $btRl = if ($tempsAvail -and $null -ne $bt) { GetJsonProp $bt "rl" $null } else { $null }
          $btRr = if ($tempsAvail -and $null -ne $bt) { GetJsonProp $bt "rr" $null } else { $null }

          $cornerSpecs = @(
            @("FL", $tyreFlBox, $tyreFlHead, $tyreFlWear, $tyreFlTrack, $tyreFlBar, $tyreFlMeta, $carWheelFl, $carBrakeFl, $wFl, $iFl, $tdFl, $bdFl, $btFl, $compactTyreFlBox, $compactTyreFlText),
            @("FR", $tyreFrBox, $tyreFrHead, $tyreFrWear, $tyreFrTrack, $tyreFrBar, $tyreFrMeta, $carWheelFr, $carBrakeFr, $wFr, $iFr, $tdFr, $bdFr, $btFr, $compactTyreFrBox, $compactTyreFrText),
            @("RL", $tyreRlBox, $tyreRlHead, $tyreRlWear, $tyreRlTrack, $tyreRlBar, $tyreRlMeta, $carWheelRl, $carBrakeRl, $wRl, $iRl, $tdRl, $bdRl, $btRl, $compactTyreRlBox, $compactTyreRlText),
            @("RR", $tyreRrBox, $tyreRrHead, $tyreRrWear, $tyreRrTrack, $tyreRrBar, $tyreRrMeta, $carWheelRr, $carBrakeRr, $wRr, $iRr, $tdRr, $bdRr, $btRr, $compactTyreRrBox, $compactTyreRrText)
          )

          foreach ($cs in $cornerSpecs) {
            $lbl = $cs[0]; $box = $cs[1]; $head = $cs[2]; $wearTxt = $cs[3]; $trk = $cs[4]; $bar = $cs[5]; $metaTxt = $cs[6]
            $wheelShape = $cs[7]; $brakeShape = $cs[8]
            $wVal = [int]$cs[9]; $iVal = [int]$cs[10]; $tdVal = $cs[11]; $bdVal = $cs[12]; $btVal = $cs[13]
            $cBox = $cs[14]; $cTxt = $cs[15]

            $vis = GetTyreCornerVisual $wVal $tdVal $dmgAvail $wearAvail
            $wearPctStr = if ($wearAvail) { "$wVal%" } else { "--%" }
            $tempStr = if ($tempsAvail) { "$($iVal)$($SYM_DEG)C" } else { "--$($SYM_DEG)C" }
            $tdInt = if ($dmgAvail -and $null -ne $tdVal) { [int][Math]::Round([double]$tdVal) } else { -1 }
            $tdStr = if ($tdInt -ge 0) { "$tdInt%" } else { "--%" }
            $btStr = if ($tempsAvail -and $null -ne $btVal) { "$([int][Math]::Round([double]$btVal))$SYM_DEG" } else { "--$SYM_DEG" }

            $box.BorderBrush = ToBrush($vis.Stroke)
            $head.Text = "$lbl $SYM_DOT $tempStr"
            $head.Foreground = ToBrush((TyreTempColorHex $iVal $tempsAvail))
            $wearTxt.Text = "DESG $wearPctStr"
            $wearTxt.Foreground = ToBrush($vis.WearColor)
            $trkW = if ($trk.ActualWidth -gt 16.0) { [double]$trk.ActualWidth } else { 88.0 }
            $bar.Width = if ($wearAvail) { [Math]::Min($trkW, [Math]::Max(3.0, ($trkW * ($wVal / 100.0)))) } else { 0.0 }
            $bar.Background = ToBrush($vis.WearColor)
            $metaTxt.Text = "DANO $tdStr $SYM_DOT TRV $btStr"
            $metaTxt.Foreground = ToBrush($vis.DmgColor)

            $cBox.BorderBrush = ToBrush($vis.Stroke)
            $cDmgTag = if ($tdInt -gt 0) { " D$tdInt%" } else { "" }
            $cTempShort = if ($tempsAvail) { "$($iVal)$SYM_DEG" } else { "--$SYM_DEG" }
            $cTxt.Text = "$lbl $wearPctStr$cDmgTag $SYM_DOT $cTempShort"
            $cTxt.Foreground = ToBrush($vis.Stroke)

            $wheelShape.Fill = ToBrush($vis.Fill)
            $wheelShape.Stroke = ToBrush($vis.Stroke)
            $bPal = GetDamagePalette $bdVal $dmgAvail
            ApplyShapeDamage $brakeShape $bPal
          }

          # Danos Reais de Monocoque / Aero / Unidade Motriz (NUNCA pinta verde quando !damageAvailable)
          if (-not $dmgAvail) {
            SetUnavailableCarVisuals
            $engAeroStatusTitle.Text = "INTEGRIDADE AERO & CHASSIS: $WORD_INDISPONIVEL"
            $engAeroStatusTitle.Foreground = ToBrush("#94A3B8")
            $engAeroDetailsText.Text = "ASA E -- | ASA D -- | ASA T -- | FUNDO -- | DIF -- | SIDEPOD --"
            $engPowertrainText.Text = "MOTOR -- | CAIXA -- | $WORD_TRAVOES -- | FALHAS --"
          } else {
            $dFl = [int](GetJsonProp $msg "frontLeftWingDamage" 0)
            $dFr = [int](GetJsonProp $msg "frontRightWingDamage" 0)
            $dRw = [int](GetJsonProp $msg "rearWingDamage" 0)
            $dFlr = [int](GetJsonProp $msg "floorDamage" 0)
            $dDif = GetJsonProp $msg "diffuserDamage" $null
            $dSid = GetJsonProp $msg "sidepodDamage" $null
            $dGbx = GetJsonProp $msg "gearBoxDamage" $null
            $dEng = GetJsonProp $msg "engineDamage" $null
            $engBlown = GetJsonProp $msg "engineBlown" $null
            $engSeized = GetJsonProp $msg "engineSeized" $null
            $ersFaultVal = GetJsonProp $msg "ersFault" $null

            $pFwL = GetDamagePalette $dFl $true
            $pFwR = GetDamagePalette $dFr $true
            $pRw = GetDamagePalette $dRw $true
            $pFlr = GetDamagePalette $dFlr $true
            $pDif = GetDamagePalette $dDif ($null -ne $dDif)
            $pSid = GetDamagePalette $dSid ($null -ne $dSid)
            $pGbx = GetDamagePalette $dGbx ($null -ne $dGbx)
            $effEngVal = if (($null -ne $engBlown -and [int]$engBlown -ne 0) -or ($null -ne $engSeized -and [int]$engSeized -ne 0)) { 100 } else { $dEng }
            $pEng = GetDamagePalette $effEngVal ($null -ne $effEngVal)

            ApplyShapeDamage $carFwLeft $pFwL
            ApplyShapeDamage $carFwRight $pFwR
            ApplyShapeDamage $carFloor $pFlr
            ApplyShapeDamage $carSidepodL $pSid
            ApplyShapeDamage $carSidepodR $pSid
            ApplyShapeDamage $carDiffuser $pDif
            ApplyShapeDamage $carEngineCore $pEng
            ApplyShapeDamage $carGearboxCore $pGbx
            ApplyShapeDamage $carRearWing $pRw
            $carFwLeftFlap.Stroke = ToBrush($pFwL.Stroke)
            $carFwRightFlap.Stroke = ToBrush($pFwR.Stroke)
            $carRearWingFlap.Stroke = ToBrush($pRw.Stroke)

            $allDmgs = @($dFl, $dFr, $dRw, $dFlr)
            foreach ($optD in @($dDif, $dSid, $dGbx, $effEngVal, $tdFl, $tdFr, $tdRl, $tdRr, $bdFl, $bdFr, $bdRl, $bdRr)) {
              if ($null -ne $optD) { $allDmgs += [int][Math]::Round([double]$optD) }
            }
            $maxStruct = 0
            foreach ($dv in $allDmgs) { if ($dv -gt $maxStruct) { $maxStruct = $dv } }
            $overallPal = GetDamagePalette $maxStruct $true

            $carDiagramSummary.Text = "DANOS: $($overallPal.Label) ($WORD_MAX $maxStruct%)"
            $carDiagramSummary.Foreground = ToBrush($overallPal.Text)

            $engAeroStatusTitle.Text = "INTEGRIDADE: $($overallPal.Label) ($WORD_MAX $maxStruct%)"
            $engAeroStatusTitle.Foreground = ToBrush($overallPal.Text)
            $engAeroDetailsText.Text = "ASA E $dFl% | ASA D $dFr% | ASA T $dRw% | FUNDO $dFlr% | DIF $(FormatOptPct $dDif $true) | SIDEPOD $(FormatOptPct $dSid $true)"

            $faultsList = New-Object System.Collections.Generic.List[string]
            if ($null -ne $drsFaultVal -and [int]$drsFaultVal -ne 0) { $faultsList.Add("DRS") }
            if ($null -ne $ersFaultVal -and [int]$ersFaultVal -ne 0) { $faultsList.Add("ERS") }
            if ($null -ne $engBlown -and [int]$engBlown -ne 0) { $faultsList.Add("MOTOR ESTOURADO") }
            if ($null -ne $engSeized -and [int]$engSeized -ne 0) { $faultsList.Add("MOTOR GRIPADO") }
            $faultsStr = if ($faultsList.Count -gt 0) { [string]::Join(", ", $faultsList) } else { "NENHUMA" }

            $maxBrakeDmg = 0
            foreach ($bv in @($bdFl, $bdFr, $bdRl, $bdRr)) { if ($null -ne $bv -and [int]$bv -gt $maxBrakeDmg) { $maxBrakeDmg = [int]$bv } }
            $brakeSumStr = if ($null -ne $bd) { "$maxBrakeDmg%" } else { "--" }
            $engPowertrainText.Text = "MOTOR $(FormatOptPct $effEngVal $true) | CAIXA $(FormatOptPct $dGbx $true) | $WORD_TRAVOES $brakeSumStr | FALHAS $faultsStr"
          }

          # Combustivel - preserva semantica C1.5 com disponibilidade individual por campo (distingue null de zero legitimo)
          $fuelAvail = [bool](GetJsonProp $msg "fuelAvailable" $false)
          $fKgRaw = GetJsonProp $msg "fuelInTankKg" $null
          $fLapsRaw = GetJsonProp $msg "fuelRemainingLaps" $null
          $fuelTankAvail = [bool](GetJsonProp $msg "fuelInTankAvailable" ($fuelAvail -and $null -ne $fKgRaw))
          $fuelLapsAvail = [bool](GetJsonProp $msg "fuelRemainingLapsAvailable" ($fuelAvail -and $null -ne $fLapsRaw))
          if (-not $fuelTankAvail -and -not $fuelLapsAvail) {
            $fuelSemanticText.Text = $WORD_INDISPONIVEL
            $fuelSemanticText.Foreground = ToBrush("#94A3B8")
            $fuelHeadText.Text = "-- kg"
            $fuelLapsText.Text = "--"
            $fuelLapsText.Foreground = ToBrush("#94A3B8")
            $compactFuelErsText.Text = "COMB -- kg | MARGEM --"
          } else {
            $tankStr = if ($fuelTankAvail -and $null -ne $fKgRaw) { (([double]$fKgRaw).ToString("0.0") + " kg") } else { "-- kg" }
            $tankCompactStr = if ($fuelTankAvail -and $null -ne $fKgRaw) { (([double]$fKgRaw).ToString("0.0") + "kg") } else { "-- kg" }
            $isRaceMode = IsRaceOrSprintSession $sessType
            $fuelHeadText.Text = $tankStr
            if ($isRaceMode) {
              $fuelSemanticText.Text = "MARGEM FIM CORRIDA"
              $fuelSemanticText.Foreground = ToBrush($script:themeTextMutedHex)
              if ($fuelLapsAvail -and $null -ne $fLapsRaw) {
                $fLaps = [double]$fLapsRaw
                $fSign = if ($fLaps -ge 0.0) { "+" } else { "" }
                $fMarginStr = ($fSign + $fLaps.ToString("0.00") + " VLT")
                $fuelLapsText.Text = $fMarginStr
                $fuelLapsText.Foreground = if ($fLaps -lt 0.35) { ToBrush("#F87171") } elseif ($fLaps -lt 1.0) { ToBrush("#FBBF24") } else { ToBrush("#34D399") }
                $compactFuelErsText.Text = "COMB $tankCompactStr | MARGEM $fMarginStr"
              } else {
                $fuelLapsText.Text = "--"
                $fuelLapsText.Foreground = ToBrush("#94A3B8")
                $compactFuelErsText.Text = "COMB $tankCompactStr | MARGEM --"
              }
            } else {
              $fuelSemanticText.Text = "ESTIMATIVA $WORD_SAIDA"
              $fuelSemanticText.Foreground = ToBrush($script:themeTextMutedHex)
              if ($fuelLapsAvail -and $null -ne $fLapsRaw) {
                $fLaps = [double]$fLapsRaw
                $fEstStr = if ($fLaps -ge 0.0) { ("~" + $fLaps.ToString("0.0") + " VLT") } else { $SYM_EMDASH }
                $fuelLapsText.Text = $fEstStr
                $fuelLapsText.Foreground = ToBrush($script:themeTextStrongHex)
                $compactFuelErsText.Text = "COMB $tankCompactStr | EST. $fEstStr"
              } else {
                $fuelLapsText.Text = "--"
                $fuelLapsText.Foreground = ToBrush("#94A3B8")
                $compactFuelErsText.Text = "COMB $tankCompactStr | EST. --"
              }
            }
          }

          # ERS - barra visual proporcional, modo e disponibilidade individual por campo (zero recomendacao ofensiva)
          $ersFaultNow = GetJsonProp $msg "ersFault" $null
          $ersModeRaw = GetJsonProp $msg "ersDeployMode" $null
          $ersModeAvail = [bool](GetJsonProp $msg "ersDeployModeAvailable" ($ersAvail -and $null -ne $ersModeRaw))
          if (-not $ersBatteryAvail -and -not $ersModeAvail) {
            $script:lastErsPct = -1
            $ersHeadText.Text = "ERS ($WORD_INDISPONIVEL)"
            $ersPctText.Text = "--%"
            $ersBarFill.Width = 0
            $ersBarFill.Background = ToBrush("#475569")
            $ersStateText.Text = "DADOS INDISPON" + $SYM_I_ACUTE + "VEIS"
            $ersStateText.Foreground = ToBrush("#94A3B8")
          } else {
            $ersLabels = @("OFF", $WORD_MEDIO, "HOTLAP", "OVERTAKE")
            $ersLbl = if ($ersModeAvail -and $null -ne $ersModeRaw -and ([int]$ersModeRaw) -ge 0 -and ([int]$ersModeRaw) -lt 4) { $ersLabels[[int]$ersModeRaw] } else { "N/D" }
            $ersHeadText.Text = "ERS ($ersLbl)"
            if ($ersBatteryAvail -and $null -ne $ersPctRaw) {
              $clampedErs = [Math]::Min(100, [Math]::Max(0, [int]$ersPctRaw))
              $script:lastErsPct = $clampedErs
              $ersPctText.Text = "$clampedErs%"
              $trackW = if ($ersBarTrack.ActualWidth -gt 20.0) { [double]$ersBarTrack.ActualWidth } else { 190.0 }
              $ersBarFill.Width = [Math]::Max(2.0, ($trackW * ($clampedErs / 100.0)))
              if ($null -ne $ersFaultNow -and [int]$ersFaultNow -ne 0) {
                $ersBarFill.Background = ToBrush("#F87171")
                $ersStateText.Text = "FALHA ERS DETETADA"
                $ersStateText.Foreground = ToBrush("#F87171")
              } else {
                $ersCol = if ($clampedErs -ge 70) { "#34D399" } elseif ($clampedErs -ge 25) { $script:themeAccentHex } else { "#F87171" }
                $ersBarFill.Background = ToBrush($ersCol)
                $ersStateText.Text = "CARGA $WORD_DISPONIVEL $SYM_DOT MODO $ersLbl"
                $ersStateText.Foreground = ToBrush($script:themeTextMutedHex)
              }
            } else {
              $script:lastErsPct = -1
              $ersPctText.Text = "--%"
              $ersBarFill.Width = 0
              $ersBarFill.Background = ToBrush("#475569")
              if ($null -ne $ersFaultNow -and [int]$ersFaultNow -ne 0) {
                $ersStateText.Text = "FALHA ERS DETETADA"
                $ersStateText.Foreground = ToBrush("#F87171")
              } else {
                $ersStateText.Text = "CARGA N/D $SYM_DOT MODO $ersLbl"
                $ersStateText.Foreground = ToBrush("#94A3B8")
              }
            }
          }

          # Radio compacto do Engenheiro (so exibe mensagens validadas pelo motor read-only C1.4.1)
          $radioValid = [bool](GetJsonProp $msg "lastRadioValid" $false)
          $radioTxt = [string](GetJsonProp $msg "lastRadioText" "")
          if ($radioValid -and (-not [string]::IsNullOrWhiteSpace($radioTxt))) {
            $raceRadioText.Text = $radioTxt
            $raceRadioText.Foreground = ToBrush($script:themeAccentHex)
            $compactRadioText.Text = "$($WORD_RADIO): $radioTxt"
            $compactRadioText.Foreground = ToBrush($script:themeAccentHex)
          } else {
            $idleRadio = "Sem $WORD_INSTRUCOES_LO ativas no canal de r" + ([string][char]0x00E1) + "dio."
            $raceRadioText.Text = $idleRadio
            $raceRadioText.Foreground = ToBrush($script:themeTextMutedHex)
            $compactRadioText.Text = "$($WORD_RADIO): $idleRadio"
            $compactRadioText.Foreground = ToBrush($script:themeTextMutedHex)
          }

          # Termicas e Pista (Modo Engineer)
          $engTemp = [int](GetJsonProp $msg "engineTempC" 0)
          $engStatusLbl = EngineTempLabelPt $engTemp
          $trkTemp = [int](GetJsonProp $msg "trackTempC" 0)
          $airTemp = [int](GetJsonProp $msg "airTempC" 0)
          $wStat = [int](GetJsonProp $msg "weatherStatus" 0)
          $wLabels = @("SECO", "NUVENS LEVES", "NUBLADO", "CHUVA LEVE", "CHUVA FORTE", "TEMPESTADE")
          $wLbl = if ($wStat -ge 0 -and $wStat -lt 6) { $wLabels[$wStat] } else { "SECO" }
          $penSec = [int](GetJsonProp $msg "penaltiesSec" 0)
          $warnCnt = [int](GetJsonProp $msg "cornerWarnings" 0)

          if ($tempsAvail) {
            $engTempsText.Text = "SUP: FL $($sFl)$SYM_DEG FR $($sFr)$SYM_DEG RL $($sRl)$SYM_DEG RR $($sRr)$SYM_DEG"
            $engInnerMotorText.Text = "N" + $SYM_U_ACUTE + "C: FL $($iFl)$SYM_DEG FR $($iFr)$SYM_DEG RL $($iRl)$SYM_DEG RR $($iRr)$SYM_DEG $SYM_DOT MOT $($engTemp)$SYM_DEG ($engStatusLbl)"
            $btFlS = if ($null -ne $btFl) { "$([int][Math]::Round([double]$btFl))$SYM_DEG" } else { "--$SYM_DEG" }
            $btFrS = if ($null -ne $btFr) { "$([int][Math]::Round([double]$btFr))$SYM_DEG" } else { "--$SYM_DEG" }
            $btRlS = if ($null -ne $btRl) { "$([int][Math]::Round([double]$btRl))$SYM_DEG" } else { "--$SYM_DEG" }
            $btRrS = if ($null -ne $btRr) { "$([int][Math]::Round([double]$btRr))$SYM_DEG" } else { "--$SYM_DEG" }
            $engBrakesTempText.Text = "TRV: FL $btFlS FR $btFrS RL $btRlS RR $btRrS"
          } else {
            $engTempsText.Text = "SUP: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG"
            $engInnerMotorText.Text = "N" + $SYM_U_ACUTE + "C: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG $SYM_DOT MOT --$SYM_DEG"
            $engBrakesTempText.Text = "TRV: FL --$SYM_DEG FR --$SYM_DEG RL --$SYM_DEG RR --$SYM_DEG"
          }
          $sessionAvail = [bool](GetJsonProp $msg "sessionDataAvailable" (-not $dataStale))
          $lapAvail = [bool](GetJsonProp $msg "lapDataAvailable" (-not $dataStale))
          $trkTempStr = if ($sessionAvail) { "$($trkTemp)$SYM_DEG" } else { "--$SYM_DEG" }
          $airTempStr = if ($sessionAvail) { "$($airTemp)$SYM_DEG" } else { "--$SYM_DEG" }
          $wLblStr = if ($sessionAvail) { $wLbl } else { $WORD_INDISPONIVEL }
          $penStr = if ($lapAvail) { "$($penSec)s" } else { "--" }
          $warnStr = if ($lapAvail) { "$warnCnt" } else { "--" }
          $engTrackText.Text = "PISTA $trkTempStr $SYM_DOT AR $airTempStr $SYM_DOT $wLblStr $SYM_DOT PEN $penStr $SYM_DOT AV $warnStr"

          # HF03: Avalia invalidacao (flashback_invalidation, regressao de volta, poda de geometria) ANTES de apresentar o banner
          $mMeta = GetJsonProp $msg "mapMeta" $null
          try {
            $rcUnknownReason = [string](GetJsonProp $msg "raceControlUnknownReason" "")
            $rcLapRegressed = ($lap -gt 0 -and $script:lastTrackCurrentLap -gt 0 -and $lap -lt $script:lastTrackCurrentLap)
            $rcMetaPruned = $false
            if ($null -ne $mMeta) {
              $rcMetaAvail = [bool](GetJsonProp $mMeta "available" $false)
              $rcMetaObs = [int](GetJsonProp $mMeta "observedBuckets" 0)
              if ($rcMetaAvail -and $rcMetaObs -gt 0 -and $script:lastTrackObservedBuckets -gt 0 -and $rcMetaObs -lt $script:lastTrackObservedBuckets) {
                $rcMetaPruned = $true
              }
            }
            $rcFlashbackInvalidated = ($rcUnknownReason -eq "flashback_invalidation") -or $rcLapRegressed -or $rcMetaPruned
            ProcessRaceControlAlertTelemetry $rcEffectiveState $scDelta $true $dataStale $sessionAvail $rcFlashbackInvalidated $script:lastTrackSessionUID
          } catch {
            ReportTrackMapDiagnostic "telemetry" "ProcessRaceControlAlertTelemetry" $_
          }

          # Atualiza apenas posicoes dos carros no Live Track Map (sem reconstruir geometria)
          try {
            $carsArr = GetJsonProp $msg "cars" $null
            $script:lastTrackCars = @()
            if ($null -ne $carsArr) {
              if ($carsArr -is [System.Array]) {
                $script:lastTrackCars = $carsArr
              } elseif ($carsArr -is [System.Collections.IList]) {
                $script:lastTrackCars = @($carsArr)
              } else {
                $script:lastTrackCars = @($carsArr)
              }
            }
            $activeCarsCnt = if ($null -ne $script:lastTrackCars -and ($script:lastTrackCars -is [System.Array] -or $script:lastTrackCars -is [System.Collections.ICollection])) { [int]$script:lastTrackCars.Count } else { 0 }
            $reportedCarsCnt = if ($null -ne $mMeta) { [int](GetJsonProp $mMeta "activeCars" $activeCarsCnt) } else { $activeCarsCnt }
            # HF-2026-PIT-EXIT.1: identidade do jogador (cars[].p + cars[].i) e detecao de Flashback (regressao de volta / poda observedBuckets)
            $playerChanged = UpdateOverlayPlayerIdentity $script:lastTrackCars
            $flashbackInvalidated = $false
            if ($lap -gt 0 -and $script:lastTrackCurrentLap -gt 0 -and $lap -lt $script:lastTrackCurrentLap) {
              $flashbackInvalidated = $true
            }
            if ($null -ne $mMeta) {
              $metaAvail = [bool](GetJsonProp $mMeta "available" $false)
              $metaObs = [int](GetJsonProp $mMeta "observedBuckets" 0)
              if ($metaAvail -and $metaObs -gt 0 -and $script:lastTrackObservedBuckets -gt 0 -and $metaObs -lt $script:lastTrackObservedBuckets) {
                $flashbackInvalidated = $true
              }
            }
            if ($lap -gt 0) {
              $script:lastTrackCurrentLap = $lap
            }
            if ($flashbackInvalidated) {
              $script:retainedTrackBounds = $null
              $script:retainedTrackUnsupportedTicks = 0
            }

            # HF-2026-PIT-EXIT + HF-2026-PIT-EXIT.1:
            # Em geometria parcial (ou apos mudanca de jogador / Flashback / recuperacao de bounds),
            # recalcular geometria + transformacao em conjunto sempre que qualquer lado varie > 1 m (expansao ou recuperacao)
            $didReframe = $false
            if ($null -ne $script:lastTrackGeomMsg -and $null -ne $script:trackTransform) {
              if ($playerChanged -or $flashbackInvalidated) {
                RenderTrackMapGeometry $script:lastTrackGeomMsg $false
                $didReframe = $true
              } elseif ($activeCarsCnt -gt 0) {
                $gClosed = [bool](GetJsonProp $script:lastTrackGeomMsg "closed" $false)
                $gSource = [string](GetJsonProp $script:lastTrackGeomMsg "source" "none")
                $gCov = [double](GetJsonProp $script:lastTrackGeomMsg "coverage" 0.0)
                if ((-not $gClosed) -and (-not (($gSource -eq "player_confirmed") -and ($gCov -ge 0.85)))) {
                  $gBounds = GetJsonProp $script:lastTrackGeomMsg "bounds" $null
                  $gLen = [double](GetJsonProp $script:lastTrackGeomMsg "trackLength" 0.0)
                  $gSess = [string](GetJsonProp $script:lastTrackGeomMsg "sessionUID" "")
                  $gTrk = GetJsonProp $script:lastTrackGeomMsg "trackId" $null
                  if ($null -ne $gBounds) {
                    $bMinX = [double](GetJsonProp $gBounds "minX" ([double]::NaN))
                    $bMaxX = [double](GetJsonProp $gBounds "maxX" ([double]::NaN))
                    $bMinZ = [double](GetJsonProp $gBounds "minZ" ([double]::NaN))
                    $bMaxZ = [double](GetJsonProp $gBounds "maxZ" ([double]::NaN))
                    if ((-not [double]::IsNaN($bMinX)) -and (-not [double]::IsNaN($bMaxX)) -and (-not [double]::IsNaN($bMinZ)) -and (-not [double]::IsNaN($bMaxZ))) {
                      $pKey = if (-not [string]::IsNullOrWhiteSpace($script:lastKnownPlayerCarIdx)) { $script:lastKnownPlayerCarIdx } else { "nop" }
                      $fKey = "$gSess|$gTrk|$([int][Math]::Round($gLen))|$pKey"
                      $nextBox = ResolveEffectiveTrackBounds $bMinX $bMaxX $bMinZ $bMaxZ $gLen $gClosed $gCov $gSource $fKey $script:lastTrackCars $true
                      $curTf = $script:trackTransform
                      if (([Math]::Abs([double]$nextBox.MinX - [double]$curTf.MinX) -gt 1.0) -or ([Math]::Abs([double]$nextBox.MaxX - [double]$curTf.MaxX) -gt 1.0) -or ([Math]::Abs([double]$nextBox.MinZ - [double]$curTf.MinZ) -gt 1.0) -or ([Math]::Abs([double]$nextBox.MaxZ - [double]$curTf.MaxZ) -gt 1.0)) {
                        RenderTrackMapGeometry $script:lastTrackGeomMsg $false
                        $didReframe = $true
                      }
                    }
                  }
                }
              }
            }
            if (-not $didReframe) {
              UpdateTrackMapCars $script:lastTrackCars $reportedCarsCnt
            }
          } catch {
            ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapCars" $_
          }
          try {
            if ($null -ne $mMeta) {
              $activeCarsCnt = if ($null -ne $script:lastTrackCars -and ($script:lastTrackCars -is [System.Array] -or $script:lastTrackCars -is [System.Collections.ICollection])) { [int]$script:lastTrackCars.Count } else { 0 }
              UpdateTrackMapStatusUI ([bool](GetJsonProp $mMeta "available" $false)) ([bool](GetJsonProp $mMeta "fresh" $false)) ([string](GetJsonProp $mMeta "source" "none")) ([bool](GetJsonProp $mMeta "closed" $false)) ([int](GetJsonProp $mMeta "coveragePct" 0)) ([string](GetJsonProp $mMeta "trackName" "CIRCUITO INDISPONIVEL")) ([int](GetJsonProp $mMeta "activeCars" $activeCarsCnt)) $true
            }
          } catch {
            ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapStatusUI" $_
          }
        }
      }
    } catch {
      ReportTrackMapDiagnostic $msgType "DispatcherTimerTick" $_
    }
  }
  try {
    UpdateRaceControlAlertExpirationUI
  } catch {
    ReportTrackMapDiagnostic "timer" "UpdateRaceControlAlertExpirationUI" $_
  }
})
$timer.Start()

try {
  [void]$window.ShowDialog()
} catch {
  $msg = $_.Exception.Message -replace '[\r\n]+', ' '
  [Console]::Out.WriteLine("ERR:SHOW_DIALOG_FAILED:$msg")
  [Console]::Out.Flush()
}
$timer.Stop()
try { $psReader.Dispose() } catch {}
try { $stdinRunspace.Close() } catch {}
