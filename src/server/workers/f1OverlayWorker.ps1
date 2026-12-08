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
$SYM_A_ACUTE = [string][char]0x00C1   # A acute
$SYM_A_TILDE = [string][char]0x00C3   # A tilde
$SYM_C_CED = [string][char]0x00C7     # C cedilla
$SYM_E_ACUTE = [string][char]0x00C9   # E acute
$SYM_I_ACUTE = [string][char]0x00CD   # I acute
$SYM_O_ACUTE = [string][char]0x00D3   # O acute
$SYM_U_ACUTE = [string][char]0x00DA   # U acute

$WORD_RADIO = "R" + $SYM_A_ACUTE + "DIO"
$WORD_CRITICO = "CR" + $SYM_I_ACUTE + "TICO"
$WORD_ATENCAO = "ATEN" + $SYM_C_CED + $SYM_A_TILDE + "O"
$WORD_INDISPONIVEL = "INDISPON" + $SYM_I_ACUTE + "VEL"
$WORD_MEDIO = "M" + $SYM_E_ACUTE + "DIO"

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
    exStyle |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE;
    if (clickThrough) {
      exStyle |= WS_EX_TRANSPARENT;
    } else {
      exStyle &= ~WS_EX_TRANSPARENT;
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

# XAML 100% ASCII-safe (entidades XML &#xB7;, &#xB0;, &#xC1;, &#xCD;) com tipografia ClearType e Mapa Grafico Top-Down Ampliado do Monolugar F1
$xamlStr = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="STARK OS // F1 RACE ENGINEER OVERLAY"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ShowActivated="False"
        SizeToContent="WidthAndHeight"
        ResizeMode="NoResize"
        UseLayoutRounding="True"
        SnapsToDevicePixels="True"
        TextOptions.TextFormattingMode="Display"
        TextOptions.TextRenderingMode="ClearType"
        Left="40"
        Top="40">
  <Border x:Name="RootBorder"
          CornerRadius="10"
          BorderThickness="1.5"
          Background="#EA030B17"
          BorderBrush="#8800F3FF"
          Padding="12,10">
    <Border.LayoutTransform>
      <ScaleTransform x:Name="RootScale" ScaleX="1.0" ScaleY="1.0" />
    </Border.LayoutTransform>
    <StackPanel x:Name="MainStack" Width="620">
      <!-- LINHA 1: CABECALHO TACTICO + POSICAO, VOLTA, GAP, DRS, ESCALA & ESTADO CLICK-THROUGH -->
      <Border x:Name="HeaderBar" CornerRadius="6" Background="#1400F3FF" BorderBrush="#3300F3FF" BorderThickness="1" Padding="8,5" Margin="0,0,0,6">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="Auto" />
            <ColumnDefinition Width="*" />
            <ColumnDefinition Width="Auto" />
          </Grid.ColumnDefinitions>
          <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
            <Ellipse x:Name="UdpLed" Width="9" Height="9" Fill="#FF9900" Margin="0,0,7,0" VerticalAlignment="Center" />
            <TextBlock x:Name="TitleText" Text="STARK F1 // UDP 20777" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
            <Border x:Name="PosLapBadge" CornerRadius="4" Background="#020712" BorderBrush="#5500F3FF" BorderThickness="1" Padding="7,2" Margin="9,0,0,0">
              <TextBlock x:Name="PosLapText" Text="P-- &#xB7; VOLTA --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="12" FontWeight="Bold" Foreground="#F0FDFF" />
            </Border>
            <TextBlock x:Name="GapText" Text="GAP --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#00F3FF" Margin="9,0,0,0" VerticalAlignment="Center" />
          </StackPanel>
          <StackPanel Orientation="Horizontal" Grid.Column="2" VerticalAlignment="Center">
            <Border x:Name="DrsBadge" CornerRadius="4" Background="#020712" BorderBrush="#4400F3FF" BorderThickness="1" Padding="7,2" Margin="0,0,6,0">
              <TextBlock x:Name="DrsText" Text="DRS --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#A5F3FC" />
            </Border>
            <Border x:Name="ScaleBadge" CornerRadius="4" Background="#020712" BorderBrush="#4400F3FF" BorderThickness="1" Padding="6,2" Margin="0,0,6,0">
              <TextBlock x:Name="ScaleText" Text="100%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10" FontWeight="Bold" Foreground="#A5F3FC" />
            </Border>
            <Border x:Name="LockBadge" CornerRadius="4" Background="#1A00F3FF" BorderBrush="#5500F3FF" BorderThickness="1" Padding="7,2">
              <TextBlock x:Name="LockText" Text="CLICK-THROUGH" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10" FontWeight="Bold" Foreground="#34D399" />
            </Border>
          </StackPanel>
        </Grid>
      </Border>

      <!-- LINHA 2: VELOCIDADE, MARCHA, RPM, COMPOSTO & RESUMO COMPACTO -->
      <Border x:Name="CompactBar" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="10,6" Margin="0,0,0,4">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*" />
            <ColumnDefinition Width="Auto" />
          </Grid.ColumnDefinitions>
          <TextBlock x:Name="SpeedGearRpmText" Grid.Column="0" Text="-- KM/H &#xB7; M- &#xB7; ---- RPM" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" VerticalAlignment="Center" />
          <TextBlock x:Name="CompoundCompactText" Grid.Column="1" Text="COMPOSTO -- | MAX --% | ERS --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#FF9900" VerticalAlignment="Center" />
        </Grid>
      </Border>

      <!-- LINHA 3: PAINEL RACE (4 PNEUS + MINI-SILHUETA DO MONOLUGAR + COMBUSTIVEL + ERS & AERO) -->
      <Grid x:Name="RacePanel" Visibility="Visible" Margin="0,3,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="2.15*" />
          <ColumnDefinition Width="0.62*" />
          <ColumnDefinition Width="0.95*" />
          <ColumnDefinition Width="1.05*" />
        </Grid.ColumnDefinitions>

        <!-- 4 Cartoes de Pneus (FL, FR, RL, RR) com Temperatura e Desgaste -->
        <UniformGrid Grid.Column="0" Columns="4" Rows="1" Margin="0,0,4,0">
          <Border x:Name="TyreFlBox" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="6,4" Margin="0,0,2,0">
            <StackPanel>
              <TextBlock x:Name="TyreFlHead" Text="FL --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreFlWear" Text="--%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,0" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreFrBox" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="6,4" Margin="1,0,1,0">
            <StackPanel>
              <TextBlock x:Name="TyreFrHead" Text="FR --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreFrWear" Text="--%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,0" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreRlBox" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="6,4" Margin="1,0,1,0">
            <StackPanel>
              <TextBlock x:Name="TyreRlHead" Text="RL --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreRlWear" Text="--%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,0" />
            </StackPanel>
          </Border>
          <Border x:Name="TyreRrBox" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="6,4" Margin="2,0,0,0">
            <StackPanel>
              <TextBlock x:Name="TyreRrHead" Text="RR --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
              <TextBlock x:Name="TyreRrWear" Text="--%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="13.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,0" />
            </StackPanel>
          </Border>
        </UniformGrid>

        <!-- Mini-Silhueta Top-Down do Monolugar F1 (Modo Corrida: Asa E/D, Nariz, Piso/Sidepods, Suspensao, Cockpit/Halo, Asa T e 4 Pneus) -->
        <Border x:Name="MiniCarBox" Grid.Column="1" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="3,2" Margin="2,0,2,0" ToolTip="Estado Vetorial Top-Down: Asa Dianteira (FL/FR), Piso/Sidepods, Asa Traseira e 4 Pneus">
          <Canvas Width="64" Height="44" HorizontalAlignment="Center" VerticalAlignment="Center">
            <!-- Asa Dianteira Multi-Elemento Esquerda e Direita -->
            <Path x:Name="MiniFwLeft" Data="M 9,6.5 L 9,2 L 30,3.5 L 30,7 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.1" />
            <Path x:Name="MiniFwRight" Data="M 34,3.5 L 55,2 L 55,6.5 L 34,7 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.1" />
            <!-- Bracos de Suspensao Dianteira e Traseira -->
            <Path x:Name="MiniSusp" Data="M 13,12 L 26,11 M 13,15 L 26,15 M 51,12 L 38,11 M 51,15 L 38,15 M 13,29 L 25,28 M 13,32 L 25,32 M 51,29 L 39,28 M 51,32 L 39,32" Stroke="#64748B" StrokeThickness="1.0" />
            <!-- Pneus Dianteiros FL e FR -->
            <Rectangle x:Name="MiniWheelFl" Canvas.Left="4" Canvas.Top="7" Width="9" Height="13" RadiusX="2" RadiusY="2" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
            <Rectangle x:Name="MiniWheelFr" Canvas.Left="51" Canvas.Top="7" Width="9" Height="13" RadiusX="2" RadiusY="2" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
            <!-- Piso / Fundo Aerodinamico + Sidepods Esculpidos + Monocoque Central + Cockpit Halo -->
            <Path x:Name="MiniFloor" Data="M 22,11 L 42,11 L 46,15 L 45,27 L 40,35 L 24,35 L 19,27 L 18,15 Z" Fill="#0F172A" Stroke="#475569" StrokeThickness="1.1" />
            <Path x:Name="MiniBody" Data="M 32,1.5 L 35,10 L 39,16 L 37,28 L 34,36 L 30,36 L 27,28 L 25,16 L 29,10 Z" Fill="#1E293B" Stroke="#00F3FF" StrokeThickness="1.0" />
            <Path x:Name="MiniCockpit" Data="M 32,15 C 35,15 35.5,24 32,24 C 28.5,24 29,15 32,15 Z" Fill="#020712" Stroke="#00F3FF" StrokeThickness="0.9" />
            <!-- Pneus Traseiros RL e RR -->
            <Rectangle x:Name="MiniWheelRl" Canvas.Left="4" Canvas.Top="24" Width="9" Height="13" RadiusX="2" RadiusY="2" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
            <Rectangle x:Name="MiniWheelRr" Canvas.Left="51" Canvas.Top="24" Width="9" Height="13" RadiusX="2" RadiusY="2" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
            <!-- Asa Traseira Duplo Elemento -->
            <Path x:Name="MiniRearWing" Data="M 14,37 L 50,37 L 50,42.5 L 14,42.5 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.2" />
          </Canvas>
        </Border>

        <!-- Combustivel -->
        <Border x:Name="FuelBox" Grid.Column="2" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="7,4" Margin="2,0,2,0">
          <StackPanel>
            <TextBlock x:Name="FuelHeadText" Text="COMB: -- kg" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#A5F3FC" />
            <TextBlock x:Name="FuelLapsText" Text="-- VOLTAS" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="12.5" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,1,0,0" />
          </StackPanel>
        </Border>

        <!-- ERS & Estado Aero -->
        <Border x:Name="ErsBox" Grid.Column="3" CornerRadius="5" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="7,4" Margin="2,0,0,0">
          <StackPanel>
            <TextBlock x:Name="ErsHeadText" Text="ERS (--): --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#FF9900" />
            <TextBlock x:Name="AeroText" Text="INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#A5F3FC" Margin="0,1,0,0" />
          </StackPanel>
        </Border>
      </Grid>

      <!-- LINHA 3B: LIVE TRACK MAP REAL DO CIRCUITO (F1.4-C1 - VISIVEL EM RACE & ENGINEER, COLAPSADO EM COMPACT) -->
      <Border x:Name="TrackMapPanel" Visibility="Visible" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="8,6" Margin="0,6,0,0">
        <StackPanel>
          <Grid Margin="0,0,0,5">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*" />
              <ColumnDefinition Width="Auto" />
            </Grid.ColumnDefinitions>
            <StackPanel Orientation="Horizontal" Grid.Column="0" VerticalAlignment="Center">
              <TextBlock x:Name="TrackMapTitleText" Text="LIVE TRACK MAP" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#00F3FF" VerticalAlignment="Center" />
              <TextBlock x:Name="TrackMapSepText" Text=" &#xB7; " FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#64748B" VerticalAlignment="Center" />
              <TextBlock x:Name="TrackMapCircuitText" Text="CIRCUITO INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#F0FDFF" VerticalAlignment="Center" />
            </StackPanel>
            <StackPanel Orientation="Horizontal" Grid.Column="1" VerticalAlignment="Center">
              <TextBlock x:Name="TrackMapMetaText" Text="0% &#xB7; 0/24 CARROS" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10" FontWeight="Bold" Foreground="#A5F3FC" VerticalAlignment="Center" Margin="0,0,7,0" />
              <Border x:Name="TrackMapStatusBadge" CornerRadius="4" Background="#1400F3FF" BorderBrush="#4400F3FF" BorderThickness="1" Padding="6,1.5">
                <TextBlock x:Name="TrackMapStatusText" Text="SEM GEOMETRIA" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#FBBF24" />
              </Border>
            </StackPanel>
          </Grid>
          <Border x:Name="TrackMapCanvasFrame" CornerRadius="5" Background="#030B17" BorderBrush="#2800F3FF" BorderThickness="1" Width="602" Height="144" ClipToBounds="True">
            <Grid Width="600" Height="142">
              <Canvas x:Name="TrackGeometryCanvas" Width="600" Height="142" ClipToBounds="True" IsHitTestVisible="False" />
              <Canvas x:Name="TrackCarsCanvas" Width="600" Height="142" ClipToBounds="True" IsHitTestVisible="False" />
              <TextBlock x:Name="TrackMapEmptyText" Text="AGUARDANDO GEOMETRIA REAL DO CIRCUITO (F1 25 UDP 2026)" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10" FontWeight="Bold" Foreground="#64748B" HorizontalAlignment="Center" VerticalAlignment="Center" Visibility="Visible" />
            </Grid>
          </Border>
        </StackPanel>
      </Border>

      <!-- LINHA 4: PAINEL ENGINEER (MAPA GRAFICO TOP-DOWN PROFISSIONAL DO MONOLUGAR F1 + DIAGNOSTICO DE PNEUS, DANOS & RADIO) -->
      <Border x:Name="EngineerPanel" Visibility="Collapsed" CornerRadius="6" Background="#020712" BorderBrush="#3800F3FF" BorderThickness="1" Padding="10,8" Margin="0,6,0,0">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="272" />
            <ColumnDefinition Width="*" />
          </Grid.ColumnDefinitions>

          <!-- COLUNA ESQUERDA: DIAGRAMA VETORIAL TOP-DOWN PROFISSIONAL DO MONOLUGAR F1 25 (252x200) -->
          <Border x:Name="CarMapFrame" Grid.Column="0" CornerRadius="6" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="8,7" Margin="0,0,10,0">
            <StackPanel>
              <TextBlock x:Name="CarMapTitle" Text="MAPA F1 // MONOCOQUE, AERO &amp; PNEUS" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="10.5" FontWeight="Bold" Foreground="#00F3FF" HorizontalAlignment="Center" Margin="0,0,0,6" />
              <Canvas Width="252" Height="200" HorizontalAlignment="Center">
                <!-- 1. ASA DIANTEIRA MULTI-ELEMENTO ESQUERDA (FL WING + FLAP + ENDPLATE) -->
                <Path x:Name="MapFwLeft" Data="M 12,25 L 14,10 Q 50,1 115,10 L 119,20 Q 57,17 20,27 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                <Path x:Name="MapFwLeftFlap" Data="M 17,11 Q 67,5 117,13 L 117,15 Q 64,11 17,16 Z" Fill="#0F172A" Stroke="#64748B" StrokeThickness="0.8" IsHitTestVisible="False" />
                <Border Canvas.Left="18" Canvas.Top="4" Width="100" Height="19">
                  <TextBlock x:Name="MapFwLeftText" Text="ASA E --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" VerticalAlignment="Center" />
                </Border>

                <!-- 2. ASA DIANTEIRA MULTI-ELEMENTO DIREITA (FR WING + FLAP + ENDPLATE) -->
                <Path x:Name="MapFwRight" Data="M 137,10 Q 202,1 238,10 L 240,25 L 232,27 Q 195,17 133,20 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                <Path x:Name="MapFwRightFlap" Data="M 135,13 Q 185,5 235,11 L 235,16 Q 188,11 135,15 Z" Fill="#0F172A" Stroke="#64748B" StrokeThickness="0.8" IsHitTestVisible="False" />
                <Border Canvas.Left="134" Canvas.Top="4" Width="100" Height="19">
                  <TextBlock x:Name="MapFwRightText" Text="ASA D --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" VerticalAlignment="Center" />
                </Border>

                <!-- 3. SUSPENSAO DIANTEIRA MULTI-LINK (DUPLO TRIANGULO + PUSHROD ESQUERDO E DIREITO) -->
                <Path x:Name="MapSuspFl" Data="M 68,52 L 116,46 L 106,63 L 68,67 M 70,59 L 114,55" Stroke="#64748B" StrokeThickness="1.8" />
                <Path x:Name="MapSuspFr" Data="M 184,52 L 136,46 L 146,63 L 184,67 M 182,59 L 138,55" Stroke="#64748B" StrokeThickness="1.8" />

                <!-- 4. PNEU DIANTEIRO ESQUERDO (FL) COM BARRA DE DESGASTE E TEMPERATURAS INTERNA/SUPERFICIE -->
                <Border x:Name="MapTyreFl" Canvas.Left="2" Canvas.Top="32" Width="68" Height="56" CornerRadius="12" Background="#0F172A" BorderBrush="#475569" BorderThickness="2" Padding="3,2">
                  <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
                    <TextBlock x:Name="MapTyreFlTitle" Text="FL --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" />
                    <Border Width="54" Height="4" CornerRadius="2" Background="#091326" Margin="0,2,0,2">
                      <Border x:Name="MapTyreFlBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#34D399" />
                    </Border>
                    <TextBlock x:Name="MapTyreFlTemps" Text="I:--&#xB0; S:--&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Center" />
                  </StackPanel>
                </Border>

                <!-- 5. PNEU DIANTEIRO DIREITO (FR) -->
                <Border x:Name="MapTyreFr" Canvas.Left="182" Canvas.Top="32" Width="68" Height="56" CornerRadius="12" Background="#0F172A" BorderBrush="#475569" BorderThickness="2" Padding="3,2">
                  <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
                    <TextBlock x:Name="MapTyreFrTitle" Text="FR --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" />
                    <Border Width="54" Height="4" CornerRadius="2" Background="#091326" Margin="0,2,0,2">
                      <Border x:Name="MapTyreFrBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#34D399" />
                    </Border>
                    <TextBlock x:Name="MapTyreFrTemps" Text="I:--&#xB0; S:--&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Center" />
                  </StackPanel>
                </Border>

                <!-- Linha do eixo de referencia e marcadores aerodinamicos discretos (apenas decorativos). -->
                <Path Data="M 126,28 L 126,171" Stroke="#334155" StrokeThickness="0.7" StrokeDashArray="3,5" Opacity="0.62" IsHitTestVisible="False" />
                <Path Data="M 88,44 Q 126,31 164,44 M 82,161 Q 126,174 170,161" Stroke="#475569" StrokeThickness="0.8" Opacity="0.54" IsHitTestVisible="False" />

                <!-- 6. PISO / FUNDO AERODINAMICO VENTURI & DIFUSOR TRASEIRO (FLOOR DAMAGE) -->
                <Path x:Name="MapFloorRect" Data="M 108,42 L 144,42 Q 165,51 176,72 L 179,125 L 162,151 L 157,174 L 95,174 L 90,151 L 73,125 L 76,72 Q 87,51 108,42 Z" Fill="#0F172A" Stroke="#475569" StrokeThickness="1.6" />

                <!-- 7. SIDEPODS ESCULPIDOS & ENTRADAS DE AR DOS RADIADORES -->
                <Path x:Name="MapSidepods" Data="M 110,60 Q 95,54 86,66 Q 77,92 88,119 L 105,151 Q 126,157 147,151 L 164,119 Q 175,92 166,66 Q 157,54 142,60 L 136,72 L 116,72 Z" Fill="#111C2D" Stroke="#3300F3FF" StrokeThickness="1.1" />

                <!-- Canais Venturi e entradas laterais, sem interferir com os estados de dano. -->
                <Path Data="M 96,82 Q 92,102 102,128 L 115,143 M 156,82 Q 160,102 150,128 L 137,143" Stroke="#64748B" StrokeThickness="1" Opacity="0.65" IsHitTestVisible="False" />
                <Path Data="M 92,78 L 110,74 M 160,78 L 142,74" Stroke="#94A3B8" StrokeThickness="2" Opacity="0.5" IsHitTestVisible="False" />

                <!-- 8. CONE DO NARIZ ESTREITO, CELULA DE SOBREVIVENCIA (MONOCOQUE) & CAPOT DO MOTOR -->
                <Path x:Name="MapChassisPoly" Data="M 124,6 Q 126,-1 128,6 L 132,22 L 134,43 L 141,69 Q 145,85 140,101 L 137,128 L 133,166 L 119,166 L 115,128 L 112,101 Q 107,85 111,69 L 118,43 L 120,22 Z" Fill="#1E293B" Stroke="#00F3FF" StrokeThickness="1.5" />
                <Path x:Name="MapNoseCone" Data="M 125,12 L 125,48 M 127,12 L 127,48 M 117,39 Q 126,35 135,39" Stroke="#00F3FF" StrokeThickness="1.0" />
                <Line x:Name="MapEngineSpine" X1="126" Y1="95" X2="126" Y2="164" Stroke="#00F3FF" StrokeThickness="1.3" />

                <!-- 9. ABERTURA DO COCKPIT & ESTRUTURA DE TITANIO DO HALO -->
                <Path x:Name="MapCockpit" Data="M 126,62 C 139,62 139,91 126,95 C 113,91 113,62 126,62 Z" Fill="#020712" Stroke="#00F3FF" StrokeThickness="1.3" />
                <Path x:Name="MapHaloPath" Data="M 126,65 L 126,86 M 113,81 C 113,62 139,62 139,81 M 115,85 L 126,75 L 137,85" Stroke="#00F3FF" StrokeThickness="1.5" />

                <!-- 10. ROTULO CENTRAL DE DANO DO PISO/FUNDO (SEM SOBREPOSICAO) -->
                <Border x:Name="MapFloorBadge" Canvas.Left="87" Canvas.Top="105" Width="78" Height="21" CornerRadius="4" Background="#E0020712" BorderBrush="#4400F3FF" BorderThickness="1">
                  <TextBlock x:Name="MapFloorText" Text="PISO --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" VerticalAlignment="Center" />
                </Border>

                <!-- 11. SUSPENSAO TRASEIRA MULTI-LINK (DUPLO TRIANGULO + PULLROD ESQUERDO E DIREITO) -->
                <Path x:Name="MapSuspRl" Data="M 70,131 L 113,127 L 106,146 L 70,150 M 71,137 L 116,139" Stroke="#64748B" StrokeThickness="1.8" />
                <Path x:Name="MapSuspRr" Data="M 182,131 L 139,127 L 146,146 L 182,150 M 181,137 L 136,139" Stroke="#64748B" StrokeThickness="1.8" />

                <!-- 12. PNEU TRASEIRO ESQUERDO (RL) -->
                <Border x:Name="MapTyreRl" Canvas.Left="2" Canvas.Top="108" Width="68" Height="56" CornerRadius="12" Background="#0F172A" BorderBrush="#475569" BorderThickness="2" Padding="3,2">
                  <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
                    <TextBlock x:Name="MapTyreRlTitle" Text="RL --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" />
                    <Border Width="54" Height="4" CornerRadius="2" Background="#091326" Margin="0,2,0,2">
                      <Border x:Name="MapTyreRlBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#34D399" />
                    </Border>
                    <TextBlock x:Name="MapTyreRlTemps" Text="I:--&#xB0; S:--&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Center" />
                  </StackPanel>
                </Border>

                <!-- 13. PNEU TRASEIRO DIREITO (RR) -->
                <Border x:Name="MapTyreRr" Canvas.Left="182" Canvas.Top="108" Width="68" Height="56" CornerRadius="12" Background="#0F172A" BorderBrush="#475569" BorderThickness="2" Padding="3,2">
                  <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
                    <TextBlock x:Name="MapTyreRrTitle" Text="RR --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" />
                    <Border Width="54" Height="4" CornerRadius="2" Background="#091326" Margin="0,2,0,2">
                      <Border x:Name="MapTyreRrBar" Width="0" Height="4" CornerRadius="2" HorizontalAlignment="Left" Background="#34D399" />
                    </Border>
                    <TextBlock x:Name="MapTyreRrTemps" Text="I:--&#xB0; S:--&#xB0;" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Center" />
                  </StackPanel>
                </Border>

                <!-- 14. ASA TRASEIRA DUPLO ELEMENTO + DRS FLAP + ENDPLATES (REAR WING DAMAGE) -->
                <Path x:Name="MapRearWing" Data="M 39,174 Q 126,167 213,174 L 211,194 L 203,197 Q 126,185 49,197 L 41,194 Z" Fill="#1E293B" Stroke="#475569" StrokeThickness="1.6" />
                <Path x:Name="MapRearWingFlap" Data="M 49,176 Q 126,171 203,176 L 203,179 Q 126,176 49,179 Z" Fill="#0F172A" Stroke="#64748B" StrokeThickness="0.8" IsHitTestVisible="False" />
                <Border Canvas.Left="46" Canvas.Top="171" Width="160" Height="22">
                  <TextBlock x:Name="MapRearWingText" Text="ASA TRASEIRA --%" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9.5" FontWeight="Bold" Foreground="#F0FDFF" HorizontalAlignment="Center" VerticalAlignment="Center" />
                </Border>
              </Canvas>

              <!-- Legenda Semantica Explicita -->
              <TextBlock x:Name="CarMapLegend" Text="VERDE=OK &#xB7; AMBAR=ATEN&#xC7;&#xC3;O &#xB7; VERM=CR&#xCD;TICO" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="9" FontWeight="Bold" Foreground="#A5F3FC" HorizontalAlignment="Center" Margin="0,5,0,0" />
            </StackPanel>
          </Border>

          <!-- COLUNA DIREITA: DIAGNOSTICO TECNICO COMPLETO DO ENGENHEIRO DE CORRIDA -->
          <StackPanel Grid.Column="1" VerticalAlignment="Center">
            <!-- Cartao 1: Estado Semantico Aero & Chassis -->
            <Border x:Name="EngAeroCard" CornerRadius="5" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="9,6" Margin="0,0,0,6">
              <StackPanel>
                <TextBlock x:Name="EngAeroStatusTitle" Text="DIAGN&#xD3;STICO AERO &amp; CHASSIS: INDISPON&#xCD;VEL" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11.5" FontWeight="Bold" Foreground="#FF9900" Margin="0,0,0,3" />
                <TextBlock x:Name="EngAeroDetailsText" Text="ASA E: --% (--) &#xB7; ASA D: --% (--) &#xB7; ASA T: --% (--) &#xB7; PISO: --% (--)" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" TextWrapping="Wrap" />
              </StackPanel>
            </Border>

            <!-- Cartao 2: Temperaturas Superficie/Nucleo dos Pneus & Motor -->
            <Border x:Name="EngTempCard" CornerRadius="5" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="9,6" Margin="0,0,0,6">
              <StackPanel>
                <TextBlock x:Name="EngTempsText" Text="SUP PNEUS: FL --&#xB0;C | FR --&#xB0;C | RL --&#xB0;C | RR --&#xB0;C" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#A5F3FC" Margin="0,0,0,3" />
                <TextBlock x:Name="EngInnerMotorText" Text="N&#xDA;CLEO: FL --&#xB0;C | FR --&#xB0;C | RL --&#xB0;C | RR --&#xB0;C &#xB7; MOTOR: --&#xB0;C (--)" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" TextWrapping="Wrap" />
              </StackPanel>
            </Border>

            <!-- Cartao 3: Condicoes de Pista, Penalizacoes e Canal de Radio -->
            <Border x:Name="EngTrackCard" CornerRadius="5" Background="#030B17" BorderBrush="#3300F3FF" BorderThickness="1" Padding="9,6">
              <StackPanel>
                <TextBlock x:Name="EngTrackText" Text="PISTA: --&#xB0;C &#xB7; AR: --&#xB0;C &#xB7; CLIMA: -- &#xB7; PENAL: -- &#xB7; AVISOS: --" FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#F0FDFF" Margin="0,0,0,4" TextWrapping="Wrap" />
                <TextBlock x:Name="EngRadioText" Text="R&#xC1;DIO: Aguardando telemetria UDP do F1 25 na porta 20777..." FontFamily="Consolas, Lucida Console, Segoe UI" FontSize="11" FontWeight="Bold" Foreground="#FF9900" TextWrapping="Wrap" MaxHeight="36" TextTrimming="CharacterEllipsis" />
              </StackPanel>
            </Border>
          </StackPanel>
        </Grid>
      </Border>
    </StackPanel>
  </Border>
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

$rootBorder = $window.FindName("RootBorder")
$rootScale = $window.FindName("RootScale")
$headerBar = $window.FindName("HeaderBar")
$compactBar = $window.FindName("CompactBar")
$udpLed = $window.FindName("UdpLed")
$titleText = $window.FindName("TitleText")
$posLapBadge = $window.FindName("PosLapBadge")
$posLapText = $window.FindName("PosLapText")
$gapText = $window.FindName("GapText")
$drsBadge = $window.FindName("DrsBadge")
$drsText = $window.FindName("DrsText")
$scaleBadge = $window.FindName("ScaleBadge")
$scaleText = $window.FindName("ScaleText")
$lockBadge = $window.FindName("LockBadge")
$lockText = $window.FindName("LockText")
$speedGearRpmText = $window.FindName("SpeedGearRpmText")
$compoundCompactText = $window.FindName("CompoundCompactText")
$racePanel = $window.FindName("RacePanel")
$tyreFlBox = $window.FindName("TyreFlBox")
$tyreFlHead = $window.FindName("TyreFlHead")
$tyreFlWear = $window.FindName("TyreFlWear")
$tyreFrBox = $window.FindName("TyreFrBox")
$tyreFrHead = $window.FindName("TyreFrHead")
$tyreFrWear = $window.FindName("TyreFrWear")
$tyreRlBox = $window.FindName("TyreRlBox")
$tyreRlHead = $window.FindName("TyreRlHead")
$tyreRlWear = $window.FindName("TyreRlWear")
$tyreRrBox = $window.FindName("TyreRrBox")
$tyreRrHead = $window.FindName("TyreRrHead")
$tyreRrWear = $window.FindName("TyreRrWear")

# Elementos da Mini-Silhueta (Modo Corrida)
$miniCarBox = $window.FindName("MiniCarBox")
$miniFwLeft = $window.FindName("MiniFwLeft")
$miniFwRight = $window.FindName("MiniFwRight")
$miniSusp = $window.FindName("MiniSusp")
$miniWheelFl = $window.FindName("MiniWheelFl")
$miniWheelFr = $window.FindName("MiniWheelFr")
$miniWheelRl = $window.FindName("MiniWheelRl")
$miniWheelRr = $window.FindName("MiniWheelRr")
$miniFloor = $window.FindName("MiniFloor")
$miniBody = $window.FindName("MiniBody")
$miniCockpit = $window.FindName("MiniCockpit")
$miniRearWing = $window.FindName("MiniRearWing")

$fuelBox = $window.FindName("FuelBox")
$fuelHeadText = $window.FindName("FuelHeadText")
$fuelLapsText = $window.FindName("FuelLapsText")
$ersBox = $window.FindName("ErsBox")
$ersHeadText = $window.FindName("ErsHeadText")
$aeroText = $window.FindName("AeroText")

# Elementos do Painel Engineer & Mapa Top-Down Completo
$engineerPanel = $window.FindName("EngineerPanel")
$carMapFrame = $window.FindName("CarMapFrame")
$carMapTitle = $window.FindName("CarMapTitle")
$carMapLegend = $window.FindName("CarMapLegend")
$mapFwLeft = $window.FindName("MapFwLeft")
$mapFwLeftFlap = $window.FindName("MapFwLeftFlap")
$mapFwLeftText = $window.FindName("MapFwLeftText")
$mapFwRight = $window.FindName("MapFwRight")
$mapFwRightFlap = $window.FindName("MapFwRightFlap")
$mapFwRightText = $window.FindName("MapFwRightText")
$mapTyreFl = $window.FindName("MapTyreFl")
$mapTyreFlTitle = $window.FindName("MapTyreFlTitle")
$mapTyreFlBar = $window.FindName("MapTyreFlBar")
$mapTyreFlTemps = $window.FindName("MapTyreFlTemps")
$mapTyreFr = $window.FindName("MapTyreFr")
$mapTyreFrTitle = $window.FindName("MapTyreFrTitle")
$mapTyreFrBar = $window.FindName("MapTyreFrBar")
$mapTyreFrTemps = $window.FindName("MapTyreFrTemps")
$mapTyreRl = $window.FindName("MapTyreRl")
$mapTyreRlTitle = $window.FindName("MapTyreRlTitle")
$mapTyreRlBar = $window.FindName("MapTyreRlBar")
$mapTyreRlTemps = $window.FindName("MapTyreRlTemps")
$mapTyreRr = $window.FindName("MapTyreRr")
$mapTyreRrTitle = $window.FindName("MapTyreRrTitle")
$mapTyreRrBar = $window.FindName("MapTyreRrBar")
$mapTyreRrTemps = $window.FindName("MapTyreRrTemps")
$mapSuspFl = $window.FindName("MapSuspFl")
$mapSuspFr = $window.FindName("MapSuspFr")
$mapSuspRl = $window.FindName("MapSuspRl")
$mapSuspRr = $window.FindName("MapSuspRr")
$mapFloorRect = $window.FindName("MapFloorRect")
$mapSidepods = $window.FindName("MapSidepods")
$mapChassisPoly = $window.FindName("MapChassisPoly")
$mapNoseCone = $window.FindName("MapNoseCone")
$mapEngineSpine = $window.FindName("MapEngineSpine")
$mapCockpit = $window.FindName("MapCockpit")
$mapHaloPath = $window.FindName("MapHaloPath")
$mapFloorBadge = $window.FindName("MapFloorBadge")
$mapFloorText = $window.FindName("MapFloorText")
$mapRearWing = $window.FindName("MapRearWing")
$mapRearWingFlap = $window.FindName("MapRearWingFlap")
$mapRearWingText = $window.FindName("MapRearWingText")
$engAeroCard = $window.FindName("EngAeroCard")
$engAeroStatusTitle = $window.FindName("EngAeroStatusTitle")
$engAeroDetailsText = $window.FindName("EngAeroDetailsText")
$engTempCard = $window.FindName("EngTempCard")
$engTempsText = $window.FindName("EngTempsText")
$engInnerMotorText = $window.FindName("EngInnerMotorText")
$engTrackCard = $window.FindName("EngTrackCard")
$engTrackText = $window.FindName("EngTrackText")
$engRadioText = $window.FindName("EngRadioText")

# Elementos do Live Track Map (F1.4-C1 - Geometria Real + Pool de 24 Carros)
$trackMapPanel = $window.FindName("TrackMapPanel")
$trackMapTitleText = $window.FindName("TrackMapTitleText")
$trackMapCircuitText = $window.FindName("TrackMapCircuitText")
$trackMapMetaText = $window.FindName("TrackMapMetaText")
$trackMapStatusBadge = $window.FindName("TrackMapStatusBadge")
$trackMapStatusText = $window.FindName("TrackMapStatusText")
$trackMapCanvasFrame = $window.FindName("TrackMapCanvasFrame")
$trackGeometryCanvas = $window.FindName("TrackGeometryCanvas")
$trackCarsCanvas = $window.FindName("TrackCarsCanvas")
$trackMapEmptyText = $window.FindName("TrackMapEmptyText")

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
# - Prioriza ContainsKey quando disponivel (evita falha de explicit interface implementation em Dictionary.Contains).
# - Preserva valores booleanos $false e numericos 0 / 0.0.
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
# Utiliza prefixo DIAG: (nunca ERR:) para nao acionar o disjuntor fatal do motor Node.js.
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

# Estado do Live Track Map (F1.4-C1)
$script:trackCanvasW = 600.0
$script:trackCanvasH = 142.0
$script:trackCanvasPad = 14.0
$script:trackTransform = $null
$script:trackMapAvailable = $false
$script:trackMapFresh = $false
$script:trackPolylinesMain = New-Object System.Collections.Generic.List[System.Windows.Shapes.Shape]
$script:trackPolylinesCasing = New-Object System.Collections.Generic.List[System.Windows.Shapes.Shape]
$script:trackStartLineShape = $null
$script:lastTrackCars = @()

# Pool pre-alocado de 24 marcadores de carros (ZERO alocacao de objetos WPF por tick)
$script:carSlots = New-Object System.Collections.Generic.List[object]
for ($ci = 0; $ci -lt 24; $ci++) {
  $halo = New-Object System.Windows.Shapes.Ellipse
  $halo.Width = 15.0
  $halo.Height = 15.0
  $halo.StrokeThickness = 1.4
  $halo.Fill = [System.Windows.Media.Brushes]::Transparent
  $halo.Stroke = ToBrush("#FFFFFF")
  $halo.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($halo)

  $dot = New-Object System.Windows.Shapes.Ellipse
  $dot.Width = 7.0
  $dot.Height = 7.0
  $dot.StrokeThickness = 1.1
  $dot.Fill = ToBrush("#94A3B8")
  $dot.Stroke = ToBrush("#020712")
  $dot.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($dot)

  $lbl = New-Object System.Windows.Controls.TextBlock
  $lbl.FontFamily = New-Object System.Windows.Media.FontFamily("Consolas, Lucida Console, Segoe UI")
  $lbl.FontSize = 8.5
  $lbl.FontWeight = [System.Windows.FontWeights]::Bold
  $lbl.Foreground = ToBrush("#E2E8F0")
  $lbl.Background = ToBrush("#B0020712")
  $lbl.Padding = New-Object System.Windows.Thickness(2, 0, 2, 0)
  $lbl.Visibility = [System.Windows.Visibility]::Collapsed
  [void]$trackCarsCanvas.Children.Add($lbl)

  $script:carSlots.Add(@{
    Halo = $halo
    Dot = $dot
    Label = $lbl
  })
}

$script:isLocked = $true
$script:autoHide = $false
$script:telemetryActive = $false
$script:hwnd = [IntPtr]::Zero
$script:currentTheme = "cyan"
$script:currentScale = 1.0
$script:themePrimaryHex = "#00F3FF"
$script:themeAccentHex = "#FF9900"
$script:themeTextStrongHex = "#F0FDFF"
$script:themeTextMutedHex = "#A5F3FC"
$script:themeCardBgHex = "#020712"
$script:themeCardBorderHex = "#3800F3FF"

# Garante que a overlay redimensionada ou movida permanece sempre dentro da area visivel do ecra virtual (multi-monitor / DPI safe)
function ClampWindowToScreenBounds([double]$reqX, [double]$reqY, [double]$scaleVal) {
  try {
    $vLeft = [double][System.Windows.SystemParameters]::VirtualScreenLeft
    $vTop = [double][System.Windows.SystemParameters]::VirtualScreenTop
    $vWidth = [double][System.Windows.SystemParameters]::VirtualScreenWidth
    $vHeight = [double][System.Windows.SystemParameters]::VirtualScreenHeight

    if ($vWidth -le 100 -or $vHeight -le 100) {
      $window.Left = $reqX
      $window.Top = $reqY
      return
    }

    $estW = if ($window.ActualWidth -gt 40) { [double]$window.ActualWidth } else { 646.0 * $scaleVal }
    $estH = if ($window.ActualHeight -gt 30) { [double]$window.ActualHeight } else { 220.0 * $scaleVal }

    $minX = $vLeft + 4.0
    $maxX = [Math]::Max($minX, ($vLeft + $vWidth) - $estW - 8.0)
    $minY = $vTop + 4.0
    $maxY = [Math]::Max($minY, ($vTop + $vHeight) - $estH - 8.0)

    $clampedX = [Math]::Min($maxX, [Math]::Max($minX, $reqX))
    $clampedY = [Math]::Min($maxY, [Math]::Max($minY, $reqY))

    $window.Left = [Math]::Round($clampedX)
    $window.Top = [Math]::Round($clampedY)
  } catch {
    $window.Left = $reqX
    $window.Top = $reqY
  }
}

# Permite arrastar a janela quando estiver no modo MOVER ($script:isLocked -eq $false)
$window.Add_MouseLeftButtonDown({
  if (-not $script:isLocked) {
    try {
      $window.DragMove()
      ClampWindowToScreenBounds $window.Left $window.Top $script:currentScale
      $nx = [int][Math]::Round($window.Left)
      $ny = [int][Math]::Round($window.Top)
      [Console]::Out.WriteLine("POS:$nx,$ny")
      [Console]::Out.Flush()
    } catch {}
  }
})

$window.Add_SourceInitialized({
  try {
    $interop = New-Object System.Windows.Interop.WindowInteropHelper($window)
    $script:hwnd = $interop.Handle
    [StarkF1OverlayWin32]::ApplyOverlayStyle($script:hwnd, $script:isLocked)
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
    # Nunca envia CMD:EXIT falso em caso de erro de stream; o watchdog do processo pai garante o fecho seguro
  }
})
$asyncHandle = $psReader.BeginInvoke()

$jsonSerializer = $null
try {
  $jsonSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
  $jsonSerializer.MaxJsonLength = 262144
} catch {}

# Harmonizacao completa dos 4 temas STARK OS (Stark Cyan, Mark 85 Gold, Crimson F1, Emerald Stealth)
function ApplyTheme([string]$rawThemeName, [double]$opacityVal) {
  $themeName = if ($null -ne $rawThemeName -and $rawThemeName.Trim().Length -gt 0) {
    $rawThemeName.Trim().ToLowerInvariant()
  } else {
    "cyan"
  }

  $alphaInt = [int][Math]::Min(255, [Math]::Max(95, [Math]::Round($opacityVal * 255)))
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
  $script:themeCardBorderHex = $borderCardHex

  # Painel raiz e barras principais
  $rootBorder.Background = ToBrush("#$alphaHex$bgBaseHex")
  $rootBorder.BorderBrush = ToBrush($borderStrongHex)
  $headerBar.Background = ToBrush($headerBgHex)
  $headerBar.BorderBrush = ToBrush($borderCardHex)
  $compactBar.Background = ToBrush($cardBgHex)
  $compactBar.BorderBrush = ToBrush($borderCardHex)

  # Textos e badges principais
  $titleText.Foreground = ToBrush($primaryHex)
  $posLapBadge.Background = ToBrush($cardBgHex)
  $posLapBadge.BorderBrush = ToBrush($borderCardHex)
  $posLapText.Foreground = ToBrush($textStrongHex)
  $gapText.Foreground = ToBrush($primaryHex)
  $drsBadge.Background = ToBrush($cardBgHex)
  $drsBadge.BorderBrush = ToBrush($borderCardHex)
  $scaleBadge.Background = ToBrush($cardBgHex)
  $scaleBadge.BorderBrush = ToBrush($borderCardHex)
  $scaleText.Foreground = ToBrush($textMutedHex)
  $lockBadge.Background = ToBrush($headerBgHex)
  $lockBadge.BorderBrush = ToBrush($borderCardHex)
  $speedGearRpmText.Foreground = ToBrush($textStrongHex)
  $compoundCompactText.Foreground = ToBrush($accentHex)

  # Cartoes do painel Race
  foreach ($box in @($tyreFlBox, $tyreFrBox, $tyreRlBox, $tyreRrBox, $miniCarBox, $fuelBox, $ersBox)) {
    if ($null -ne $box) {
      $box.Background = ToBrush($cardBgHex)
      if (-not $script:telemetryActive -or $box -eq $miniCarBox -or $box -eq $fuelBox -or $box -eq $ersBox) {
        $box.BorderBrush = ToBrush($borderCardHex)
      }
    }
  }
  $fuelHeadText.Foreground = ToBrush($textMutedHex)
  $ersHeadText.Foreground = ToBrush($accentHex)

  # Silhueta do chassis do carro (sincronizada com a cor primaria do tema ativo)
  $miniBody.Fill = ToBrush($chassisFillHex)
  $miniBody.Stroke = ToBrush($primaryHex)
  $miniCockpit.Fill = ToBrush($cardBgHex)
  $miniCockpit.Stroke = ToBrush($primaryHex)
  if ($null -ne $miniSusp) {
    $miniSusp.Stroke = ToBrush($borderStrongHex)
  }
  $mapChassisPoly.Fill = ToBrush($chassisFillHex)
  $mapChassisPoly.Stroke = ToBrush($primaryHex)
  if ($null -ne $mapNoseCone) {
    $mapNoseCone.Stroke = ToBrush($primaryHex)
  }
  if ($null -ne $mapEngineSpine) {
    $mapEngineSpine.Stroke = ToBrush($primaryHex)
  }
  if ($null -ne $mapSidepods) {
    $mapSidepods.Fill = ToBrush($elevatedBgHex)
    $mapSidepods.Stroke = ToBrush($borderCardHex)
  }
  $mapCockpit.Stroke = ToBrush($primaryHex)
  $mapCockpit.Fill = ToBrush($cardBgHex)
  if ($null -ne $mapHaloPath) {
    $mapHaloPath.Stroke = ToBrush($primaryHex)
  }
  $mapFloorBadge.BorderBrush = ToBrush($borderCardHex)
  $mapFloorText.Foreground = ToBrush($textStrongHex)
  $mapFwLeftText.Foreground = ToBrush($textStrongHex)
  $mapFwRightText.Foreground = ToBrush($textStrongHex)
  $mapRearWingText.Foreground = ToBrush($textStrongHex)

  foreach ($susp in @($mapSuspFl, $mapSuspFr, $mapSuspRl, $mapSuspRr)) {
    if ($null -ne $susp) {
      $susp.Stroke = ToBrush($borderStrongHex)
    }
  }

  # Painel Engineer e cartoes internos
  $engineerPanel.Background = ToBrush($cardBgHex)
  $engineerPanel.BorderBrush = ToBrush($borderCardHex)
  $carMapFrame.Background = ToBrush($elevatedBgHex)
  $carMapFrame.BorderBrush = ToBrush($borderCardHex)
  $carMapTitle.Foreground = ToBrush($primaryHex)
  $carMapLegend.Foreground = ToBrush($textMutedHex)

  foreach ($ecard in @($engAeroCard, $engTempCard, $engTrackCard)) {
    if ($null -ne $ecard) {
      $ecard.Background = ToBrush($elevatedBgHex)
      $ecard.BorderBrush = ToBrush($borderCardHex)
    }
  }
  $engAeroDetailsText.Foreground = ToBrush($textStrongHex)
  $engTempsText.Foreground = ToBrush($textMutedHex)
  $engInnerMotorText.Foreground = ToBrush($textStrongHex)
  $engTrackText.Foreground = ToBrush($textStrongHex)
  $engRadioText.Foreground = ToBrush($accentHex)

  # Painel Live Track Map sincronizado com os 4 temas STARK OS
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
      $script:trackStartLineShape.Fill = ToBrush($accentHex)
    }
  }

  # Se a telemetria ainda nao estiver ativa, sincroniza imediatamente todas as cores de placeholder com o novo tema
  if (-not $script:telemetryActive) {
    $udpLed.Fill = ToBrush($accentHex)
    $drsText.Foreground = ToBrush($textMutedHex)
    $tyreFlHead.Foreground = ToBrush($textMutedHex); $tyreFlWear.Foreground = ToBrush($textMutedHex)
    $tyreFrHead.Foreground = ToBrush($textMutedHex); $tyreFrWear.Foreground = ToBrush($textMutedHex)
    $tyreRlHead.Foreground = ToBrush($textMutedHex); $tyreRlWear.Foreground = ToBrush($textMutedHex)
    $tyreRrHead.Foreground = ToBrush($textMutedHex); $tyreRrWear.Foreground = ToBrush($textMutedHex)
    $mapTyreFlTitle.Foreground = ToBrush($textMutedHex); $mapTyreFlTemps.Foreground = ToBrush($textMutedHex)
    $mapTyreFrTitle.Foreground = ToBrush($textMutedHex); $mapTyreFrTemps.Foreground = ToBrush($textMutedHex)
    $mapTyreRlTitle.Foreground = ToBrush($textMutedHex); $mapTyreRlTemps.Foreground = ToBrush($textMutedHex)
    $mapTyreRrTitle.Foreground = ToBrush($textMutedHex); $mapTyreRrTemps.Foreground = ToBrush($textMutedHex)
    $fuelLapsText.Foreground = ToBrush($textStrongHex)
    $aeroText.Foreground = ToBrush($accentHex)
    $engAeroStatusTitle.Foreground = ToBrush($accentHex)
  }
}

# Funcoes do Live Track Map (F1.4-C1): transformacao 1:1 identica ao React/SVG,
# renderizacao isolada de segmentos (nunca liga lacunas) e atualizacao in-place dos 24 carros.
function ComputeTrackTransform($boundsObj, $segmentsArr, [double]$trackLen, [bool]$closedFlag, [double]$coverageVal) {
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

  $safeSpanX = [Math]::Max($rawSpanX, $minSpan)
  $safeSpanZ = [Math]::Max($rawSpanZ, $minSpan)
  $innerW = [Math]::Max(1.0, $script:trackCanvasW - ($script:trackCanvasPad * 2.0))
  $innerH = [Math]::Max(1.0, $script:trackCanvasH - ($script:trackCanvasPad * 2.0))
  $scale = [Math]::Min($innerW / $safeSpanX, $innerH / $safeSpanZ)
  if ([double]::IsNaN($scale) -or [double]::IsInfinity($scale) -or $scale -le 0.0) {
    return $null
  }

  return @{
    CenterX = ($minX + $maxX) / 2.0
    CenterZ = ($minZ + $maxZ) / 2.0
    Scale = $scale
  }
}

function HideAllTrackMapCars() {
  for ($i = 0; $i -lt $script:carSlots.Count; $i++) {
    $slot = $script:carSlots[$i]
    $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Dot.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Label.Visibility = [System.Windows.Visibility]::Collapsed
  }
}

function UpdateTrackMapStatusUI([bool]$available, [bool]$fresh, [string]$source, [bool]$closed, [int]$covPct, [string]$trackName, [int]$activeCars, [bool]$telemetryActiveFlag) {
  if (-not [string]::IsNullOrWhiteSpace($trackName)) {
    $trackMapCircuitText.Text = $trackName.ToUpperInvariant()
  }
  $trackMapMetaText.Text = "$covPct% $SYM_DOT $activeCars/24 CARROS"

  if ((-not $telemetryActiveFlag) -and (-not $available)) {
    $trackMapStatusText.Text = "SESS" + $SYM_A_TILDE + "O INATIVA"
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
    $trackMapStatusText.Text = "EM CONSTRU" + $SYM_C_CED + $SYM_A_TILDE + "O"
    $trackMapStatusText.Foreground = ToBrush("#FBBF24")
  }
}

function UpdateTrackMapCars($carsArr) {
  if ($null -eq $script:trackTransform -or $null -eq $carsArr) {
    HideAllTrackMapCars
    return
  }
  $cx = [double]$script:trackTransform.CenterX
  $cz = [double]$script:trackTransform.CenterZ
  $sc = [double]$script:trackTransform.Scale
  $halfW = $script:trackCanvasW / 2.0
  $halfH = $script:trackCanvasH / 2.0

  $usedCount = 0
  foreach ($car in $carsArr) {
    if ($usedCount -ge 24) { break }
    $wx = [double](GetJsonProp $car "x" ([double]::NaN))
    $wz = [double](GetJsonProp $car "z" ([double]::NaN))
    if ([double]::IsNaN($wx) -or [double]::IsInfinity($wx) -or [double]::IsNaN($wz) -or [double]::IsInfinity($wz)) { continue }

    $sx = $halfW + ($wx - $cx) * $sc
    $sy = $halfH + ($wz - $cz) * $sc
    if ([double]::IsNaN($sx) -or [double]::IsNaN($sy)) { continue }

    $isPlayer = [bool](GetJsonProp $car "p" $false)
    $isPit = [bool](GetJsonProp $car "pit" $false)
    $isOut = [bool](GetJsonProp $car "out" $false)
    $abbr = [string](GetJsonProp $car "a" "")
    $colHex = [string](GetJsonProp $car "c" "#94A3B8")

    $slot = $script:carSlots[$usedCount]
    $usedCount++

    $dotSize = if ($isPlayer) { 9.5 } else { 6.5 }
    $slot.Dot.Width = $dotSize
    $slot.Dot.Height = $dotSize
    $slot.Dot.Fill = ToBrush($colHex)
    $slot.Dot.Stroke = if ($isPlayer) { ToBrush("#FFFFFF") } elseif ($isPit) { ToBrush("#FBBF24") } else { ToBrush("#020712") }
    $slot.Dot.StrokeThickness = if ($isPlayer) { 1.7 } elseif ($isPit) { 1.4 } else { 1.0 }
    $slot.Dot.Opacity = if ($isOut) { 0.32 } elseif ($isPit) { 0.78 } else { 1.0 }
    [System.Windows.Controls.Canvas]::SetLeft($slot.Dot, $sx - ($dotSize / 2.0))
    [System.Windows.Controls.Canvas]::SetTop($slot.Dot, $sy - ($dotSize / 2.0))
    $zOrder = if ($isPlayer) { 60 } elseif ($isOut) { 5 } else { 20 }
    [System.Windows.Controls.Panel]::SetZIndex($slot.Dot, $zOrder)
    $slot.Dot.Visibility = [System.Windows.Visibility]::Visible

    if ($isPlayer) {
      [System.Windows.Controls.Canvas]::SetLeft($slot.Halo, $sx - 7.5)
      [System.Windows.Controls.Canvas]::SetTop($slot.Halo, $sy - 7.5)
      [System.Windows.Controls.Panel]::SetZIndex($slot.Halo, 59)
      $slot.Halo.Stroke = ToBrush("#FFFFFF")
      $slot.Halo.Visibility = [System.Windows.Visibility]::Visible
    } else {
      $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
    }

    if ((-not $isOut) -and ($abbr.Length -gt 0)) {
      $slot.Label.Text = if ($isPit) { "$abbr PIT" } else { $abbr }
      $slot.Label.Foreground = if ($isPlayer) { ToBrush("#FFFFFF") } else { ToBrush("#E2E8F0") }
      $slot.Label.FontSize = if ($isPlayer) { 9.0 } else { 8.0 }
      [System.Windows.Controls.Canvas]::SetLeft($slot.Label, $sx + ($dotSize / 2.0) + 2.5)
      [System.Windows.Controls.Canvas]::SetTop($slot.Label, $sy - 6.0)
      [System.Windows.Controls.Panel]::SetZIndex($slot.Label, ($zOrder + 1))
      $slot.Label.Visibility = [System.Windows.Visibility]::Visible
    } else {
      $slot.Label.Visibility = [System.Windows.Visibility]::Collapsed
    }
  }

  for ($j = $usedCount; $j -lt $script:carSlots.Count; $j++) {
    $slot = $script:carSlots[$j]
    $slot.Halo.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Dot.Visibility = [System.Windows.Visibility]::Collapsed
    $slot.Label.Visibility = [System.Windows.Visibility]::Collapsed
  }
}

function RenderTrackMapGeometry($msg) {
  $trackGeometryCanvas.Children.Clear()
  $script:trackPolylinesMain.Clear()
  $script:trackPolylinesCasing.Clear()
  $script:trackStartLineShape = $null

  $available = [bool](GetJsonProp $msg "available" $false)
  $fresh = [bool](GetJsonProp $msg "fresh" $false)
  $closedFlag = [bool](GetJsonProp $msg "closed" $false)
  $source = [string](GetJsonProp $msg "source" "none")
  $coverageVal = [double](GetJsonProp $msg "coverage" 0.0)
  $trackLen = [double](GetJsonProp $msg "trackLength" 0.0)
  $trackName = [string](GetJsonProp $msg "trackName" "CIRCUITO INDISPONIVEL")
  $boundsObj = GetJsonProp $msg "bounds" $null
  $segmentsArr = GetJsonProp $msg "segments" $null
  $startPt = GetJsonProp $msg "startPoint" $null

  $script:trackMapAvailable = $available
  $script:trackMapFresh = $fresh

  $covPct = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round($coverageVal * 100.0)))
  $carCount = if ($null -ne $script:lastTrackCars -and ($script:lastTrackCars -is [System.Array] -or $script:lastTrackCars -is [System.Collections.ICollection])) { [int]$script:lastTrackCars.Count } else { 0 }
  UpdateTrackMapStatusUI $available $fresh $source $closedFlag $covPct $trackName $carCount $script:telemetryActive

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
    HideAllTrackMapCars
    return
  }

  $tf = ComputeTrackTransform $boundsObj $validSegments $trackLen $closedFlag $coverageVal
  if ($null -eq $tf) {
    $script:trackTransform = $null
    $trackMapEmptyText.Visibility = [System.Windows.Visibility]::Visible
    HideAllTrackMapCars
    return
  }

  $script:trackTransform = $tf
  $trackMapEmptyText.Visibility = [System.Windows.Visibility]::Collapsed

  $cx = [double]$tf.CenterX
  $cz = [double]$tf.CenterZ
  $sc = [double]$tf.Scale
  $halfW = $script:trackCanvasW / 2.0
  $halfH = $script:trackCanvasH / 2.0

  $casingBrush = ToBrush($script:themeCardBorderHex)
  $mainBrush = if ($fresh) { ToBrush($script:themePrimaryHex) } else { ToBrush($script:themeTextMutedHex) }

  # Fecha visualmente o loop APENAS se closed -and existir exatamente 1 segmento continuo e extremos reais <= 40m
  $canCloseSingleLoop = $closedFlag -and ($validSegments.Count -eq 1) -and ($validSegments[0].Count -ge 3)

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
      $sx = $halfW + ($wx - $cx) * $sc
      $sy = $halfH + ($wz - $cz) * $sc
      $pts.Add((New-Object System.Windows.Point($sx, $sy)))
    }

    if ($pts.Count -eq 0) { continue }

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

    $casing = New-Object System.Windows.Shapes.Polyline
    $casing.Points = $pts
    $casing.Stroke = $casingBrush
    $casing.StrokeThickness = 6.0
    $casing.StrokeLineJoin = [System.Windows.Media.PenLineJoin]::Round
    $casing.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
    $casing.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
    [void]$trackGeometryCanvas.Children.Add($casing)
    $script:trackPolylinesCasing.Add($casing)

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

  # Marca discreta da linha de meta quando existe ponto real observado proximo de 0 m
  if ($null -ne $startPt -and ($startPt -is [System.Array] -or $startPt -is [System.Collections.IList]) -and $startPt.Count -ge 2) {
    $stx = [double]$startPt[0]; $stz = [double]$startPt[1]
    if ((-not [double]::IsNaN($stx)) -and (-not [double]::IsNaN($stz))) {
      $ssx = $halfW + ($stx - $cx) * $sc
      $ssy = $halfH + ($stz - $cz) * $sc
      $sfMark = New-Object System.Windows.Shapes.Ellipse
      $sfMark.Width = 7.0; $sfMark.Height = 7.0
      $sfMark.Fill = ToBrush($script:themeAccentHex)
      $sfMark.Stroke = ToBrush("#FFFFFF")
      $sfMark.StrokeThickness = 1.0
      [System.Windows.Controls.Canvas]::SetLeft($sfMark, $ssx - 3.5)
      [System.Windows.Controls.Canvas]::SetTop($sfMark, $ssy - 3.5)
      [void]$trackGeometryCanvas.Children.Add($sfMark)
      $script:trackStartLineShape = $sfMark
    }
  }

  if ($script:telemetryActive -and $null -ne $script:lastTrackCars -and $script:lastTrackCars.Count -gt 0) {
    UpdateTrackMapCars $script:lastTrackCars
  }
}

# Limiares documentados de Desgaste de Pneus (Packet 10 tyresWear %):
# < 45% = OK (Verde #34D399) | 45%..67% = ATENCAO (Ambar #FBBF24) | >= 68% = CRITICO (Vermelho #F87171)
function WearColorHex([int]$wear) {
  if ($wear -ge 68) { return "#F87171" }
  if ($wear -ge 45) { return "#FBBF24" }
  return "#34D399"
}

function WearFillHex([int]$wear) {
  if ($wear -ge 68) { return "#451018" }
  if ($wear -ge 45) { return "#3D2808" }
  return "#062D24"
}

# Limiares documentados de Temperatura Interna do Pneu (Packet 6 tyresInnerTempC C):
# 70..104 C = Ideal (usa cor secundaria do tema ativo para harmonizacao visual)
# 105..112 C = Atencao (#FBBF24) | > 112 C = Critico (#F87171) | < 70 C = Frio (#38BDF8)
function TyreTempColorHex([int]$tempC) {
  if ($tempC -gt 112) { return "#F87171" }
  if ($tempC -ge 105) { return "#FBBF24" }
  if ($tempC -lt 70) { return "#38BDF8" }
  return $script:themeTextMutedHex
}

# Limiares documentados de Danos Aerodinamicos (Packet 10 frontLeftWingDamage, frontRightWingDamage, rearWingDamage, floorDamage %):
# 0..4% = OK (#34D399) | 5..24% = ATENCAO (#FBBF24) | >= 25% = CRITICO (#F87171)
function AeroDamageStrokeHex([int]$dmg) {
  if ($dmg -ge 25) { return "#F87171" }
  if ($dmg -ge 5) { return "#FBBF24" }
  return "#34D399"
}

function AeroDamageFillHex([int]$dmg) {
  if ($dmg -ge 25) { return "#4C111B" }
  if ($dmg -ge 5) { return "#422B09" }
  return "#063227"
}

function AeroDamageLabelPt([int]$dmg) {
  if ($dmg -ge 25) { return $WORD_CRITICO }
  if ($dmg -ge 5) { return $WORD_ATENCAO }
  return "OK"
}

function EngineTempLabelPt([int]$engC) {
  if ($engC -ge 125) { return $WORD_CRITICO }
  if ($engC -ge 115) { return $WORD_ATENCAO }
  return "OK"
}

# Aplica o tema inicial antes do primeiro ciclo
ApplyTheme $script:currentTheme 0.90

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
      $msgType = [string]$msg["type"]

      if ($msgType -eq "config") {
        $mode = [string]$msg["mode"]
        $theme = [string]$msg["theme"]
        $locked = [bool]$msg["locked"]
        $opacity = [double]$msg["opacity"]
        $scale = [double]$msg["scale"]
        $nx = [double]$msg["x"]
        $ny = [double]$msg["y"]
        $script:autoHide = [bool]$msg["autoHideWhenInactive"]

        $clampedScale = [Math]::Min(1.5, [Math]::Max(0.75, $scale))
        $script:currentScale = $clampedScale
        $rootScale.ScaleX = $clampedScale
        $rootScale.ScaleY = $clampedScale
        $scaleText.Text = "$([int][Math]::Round($clampedScale * 100))%"

        ApplyTheme $theme $opacity

        if ($mode -eq "compact") {
          $racePanel.Visibility = [System.Windows.Visibility]::Collapsed
          $trackMapPanel.Visibility = [System.Windows.Visibility]::Collapsed
          $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
        } elseif ($mode -eq "engineer") {
          $racePanel.Visibility = [System.Windows.Visibility]::Visible
          $trackMapPanel.Visibility = [System.Windows.Visibility]::Visible
          $engineerPanel.Visibility = [System.Windows.Visibility]::Visible
        } else {
          $racePanel.Visibility = [System.Windows.Visibility]::Visible
          $trackMapPanel.Visibility = [System.Windows.Visibility]::Visible
          $engineerPanel.Visibility = [System.Windows.Visibility]::Collapsed
        }

        $window.UpdateLayout()
        ClampWindowToScreenBounds $nx $ny $clampedScale

        if ($script:isLocked -ne $locked) {
          $script:isLocked = $locked
          if ($script:hwnd -ne [IntPtr]::Zero) {
            [StarkF1OverlayWin32]::ApplyOverlayStyle($script:hwnd, $script:isLocked)
          }
        }

        if ($script:isLocked) {
          $lockText.Text = "CLICK-THROUGH"
          $lockText.Foreground = ToBrush("#34D399")
        } else {
          $lockText.Text = "MOVER (ARRASTE)"
          $lockText.Foreground = ToBrush("#FF9900")
        }

        if ($script:autoHide -and (-not $script:telemetryActive) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }
      } elseif ($msgType -eq "trackMapGeometry") {
        try {
          RenderTrackMapGeometry $msg
        } catch {
          ReportTrackMapDiagnostic "trackMapGeometry" "RenderTrackMapGeometry" $_
        }
      } elseif ($msgType -eq "telemetry") {
        $active = [bool]$msg["active"]
        $script:telemetryActive = $active

        if ($script:autoHide -and (-not $active) -and $script:isLocked) {
          $window.Opacity = 0.0
        } else {
          $window.Opacity = 1.0
        }

        if (-not $active) {
          # ESTADO INDISPONIVEL (SEM PACOTES UDP F1 25 ATIVOS - ZERO DADOS SIMULADOS)
          $udpLed.Fill = ToBrush($script:themeAccentHex)
          $posLapText.Text = "P-- $SYM_DOT VOLTA --"
          $gapText.Text = "GAP --"
          $drsText.Text = "DRS --"
          $drsText.Foreground = ToBrush($script:themeTextMutedHex)
          $speedGearRpmText.Text = "-- KM/H $SYM_DOT M- $SYM_DOT ---- RPM"
          $compoundCompactText.Text = "COMPOSTO $WORD_INDISPONIVEL | MAX --% | ERS --%"

          $tyreFlHead.Text = "FL --$($SYM_DEG)C"; $tyreFlHead.Foreground = ToBrush($script:themeTextMutedHex); $tyreFlWear.Text = "--%"; $tyreFlWear.Foreground = ToBrush($script:themeTextMutedHex); $tyreFlBox.BorderBrush = ToBrush($script:themeCardBorderHex)
          $tyreFrHead.Text = "FR --$($SYM_DEG)C"; $tyreFrHead.Foreground = ToBrush($script:themeTextMutedHex); $tyreFrWear.Text = "--%"; $tyreFrWear.Foreground = ToBrush($script:themeTextMutedHex); $tyreFrBox.BorderBrush = ToBrush($script:themeCardBorderHex)
          $tyreRlHead.Text = "RL --$($SYM_DEG)C"; $tyreRlHead.Foreground = ToBrush($script:themeTextMutedHex); $tyreRlWear.Text = "--%"; $tyreRlWear.Foreground = ToBrush($script:themeTextMutedHex); $tyreRlBox.BorderBrush = ToBrush($script:themeCardBorderHex)
          $tyreRrHead.Text = "RR --$($SYM_DEG)C"; $tyreRrHead.Foreground = ToBrush($script:themeTextMutedHex); $tyreRrWear.Text = "--%"; $tyreRrWear.Foreground = ToBrush($script:themeTextMutedHex); $tyreRrBox.BorderBrush = ToBrush($script:themeCardBorderHex)

          # Mini-Silhueta e Mapa do Carro em estado neutro INDISPONIVEL
          $neutralFill = ToBrush("#1E293B")
          $neutralStroke = ToBrush("#475569")
          foreach ($shape in @($miniFwLeft, $miniFwRight, $miniWheelFl, $miniWheelFr, $miniWheelRl, $miniWheelRr, $miniFloor, $miniRearWing, $mapFwLeft, $mapFwRight, $mapFloorRect, $mapRearWing)) {
            $shape.Fill = $neutralFill
            $shape.Stroke = $neutralStroke
          }
          foreach ($flap in @($mapFwLeftFlap, $mapFwRightFlap, $mapRearWingFlap)) {
            if ($null -ne $flap) {
              $flap.Stroke = $neutralStroke
            }
          }
          foreach ($mTyre in @($mapTyreFl, $mapTyreFr, $mapTyreRl, $mapTyreRr)) {
            $mTyre.Background = ToBrush("#0F172A")
            $mTyre.BorderBrush = $neutralStroke
          }
          foreach ($mBar in @($mapTyreFlBar, $mapTyreFrBar, $mapTyreRlBar, $mapTyreRrBar)) {
            $mBar.Width = 0
            $mBar.Background = $neutralStroke
          }
          $mapFwLeftText.Text = "ASA E --%"
          $mapFwRightText.Text = "ASA D --%"
          $mapFloorText.Text = "PISO --%"
          $mapRearWingText.Text = "ASA TRASEIRA --%"
          $mapTyreFlTitle.Text = "FL --%"; $mapTyreFlTitle.Foreground = ToBrush($script:themeTextMutedHex); $mapTyreFlTemps.Text = "I:--$SYM_DEG S:--$SYM_DEG"; $mapTyreFlTemps.Foreground = ToBrush($script:themeTextMutedHex)
          $mapTyreFrTitle.Text = "FR --%"; $mapTyreFrTitle.Foreground = ToBrush($script:themeTextMutedHex); $mapTyreFrTemps.Text = "I:--$SYM_DEG S:--$SYM_DEG"; $mapTyreFrTemps.Foreground = ToBrush($script:themeTextMutedHex)
          $mapTyreRlTitle.Text = "RL --%"; $mapTyreRlTitle.Foreground = ToBrush($script:themeTextMutedHex); $mapTyreRlTemps.Text = "I:--$SYM_DEG S:--$SYM_DEG"; $mapTyreRlTemps.Foreground = ToBrush($script:themeTextMutedHex)
          $mapTyreRrTitle.Text = "RR --%"; $mapTyreRrTitle.Foreground = ToBrush($script:themeTextMutedHex); $mapTyreRrTemps.Text = "I:--$SYM_DEG S:--$SYM_DEG"; $mapTyreRrTemps.Foreground = ToBrush($script:themeTextMutedHex)

          $fuelHeadText.Text = "COMB: -- kg"
          $fuelLapsText.Text = "-- VOLTAS"
          $fuelLapsText.Foreground = ToBrush($script:themeTextStrongHex)
          $ersHeadText.Text = "ERS (--): --%"
          $aeroText.Text = $WORD_INDISPONIVEL
          $aeroText.Foreground = ToBrush($script:themeAccentHex)

          $engAeroStatusTitle.Text = "DIAGN" + $SYM_O_ACUTE + "STICO AERO & CHASSIS: $WORD_INDISPONIVEL"
          $engAeroStatusTitle.Foreground = ToBrush($script:themeAccentHex)
          $engAeroDetailsText.Text = "ASA E: --% (--) $SYM_DOT ASA D: --% (--) $SYM_DOT ASA T: --% (--) $SYM_DOT PISO: --% (--)"
          $engTempsText.Text = "SUP PNEUS: FL --$($SYM_DEG)C | FR --$($SYM_DEG)C | RL --$($SYM_DEG)C | RR --$($SYM_DEG)C"
          $engInnerMotorText.Text = "N" + $SYM_U_ACUTE + "CLEO: FL --$($SYM_DEG)C | FR --$($SYM_DEG)C | RL --$($SYM_DEG)C | RR --$($SYM_DEG)C $SYM_DOT MOTOR: --$($SYM_DEG)C (--)"
          $engTrackText.Text = "PISTA: --$($SYM_DEG)C $SYM_DOT AR: --$($SYM_DEG)C $SYM_DOT CLIMA: $WORD_INDISPONIVEL $SYM_DOT PENAL: -- $SYM_DOT AVISOS: --"
          $engRadioText.Text = "${WORD_RADIO}: Aguardando pacotes UDP do F1 25 na porta 20777 (Estado: $WORD_INDISPONIVEL)"
          $script:lastTrackCars = @()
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
          # TELEMETRIA REAL F1 25 ATIVA (PORTA UDP 20777)
          $udpLed.Fill = ToBrush("#34D399")
          $pos = [int]$msg["position"]
          $lap = [int]$msg["currentLap"]
          $totLaps = [int]$msg["totalLaps"]
          $posStr = if ($pos -gt 0) { "P$pos" } else { "P--" }
          $lapStr = if ($totLaps -gt 0) { "VOLTA $lap/$totLaps" } else { "VOLTA $lap" }
          $posLapText.Text = "$posStr $SYM_DOT $lapStr"

          $gapA = [double]$msg["gapToCarAheadSec"]
          $gapB = [double]$msg["gapToCarBehindSec"]
          $gapParts = New-Object System.Collections.Generic.List[string]
          if ($pos -gt 1 -and $gapA -gt 0.05) { $gapParts.Add(("F +" + $gapA.ToString("0.0") + "s")) }
          if ($gapB -gt 0.05) { $gapParts.Add(("T -" + $gapB.ToString("0.0") + "s")) }
          $gapText.Text = if ($gapParts.Count -gt 0) { [string]::Join(" $SYM_DOT ", $gapParts) } else { "PISTA LIMPA" }

          $drsAct = [bool]$msg["drsActive"]
          $drsAll = [bool]$msg["drsAllowed"]
          if ($drsAct) {
            $drsText.Text = "DRS ATIVO"
            $drsText.Foreground = ToBrush("#34D399")
          } elseif ($drsAll) {
            $drsText.Text = "DRS PRONTO"
            $drsText.Foreground = ToBrush($script:themeAccentHex)
          } else {
            $drsText.Text = "DRS OFF"
            $drsText.Foreground = ToBrush($script:themeTextMutedHex)
          }

          $spd = [int]$msg["speedKmh"]
          $gr = [int]$msg["gear"]
          $rpm = [int]$msg["engineRpm"]
          $grStr = if ($gr -eq 0) { "N" } elseif ($gr -eq -1) { "R" } else { "$gr" }
          $speedGearRpmText.Text = "$spd KM/H $SYM_DOT M$grStr $SYM_DOT $rpm RPM"

          $comp = [string]$msg["visualTyreCompound"]
          $age = [int]$msg["tyresAgeLaps"]
          $maxW = [int]$msg["maxTyreWear"]
          $ersPct = [int]$msg["ersBatteryPct"]
          $compStr = if ($comp) { "$comp ($($age)V)" } else { "PNEU --" }
          $compoundCompactText.Text = "$compStr | MAX $maxW% | ERS $ersPct%"

          $tw = $msg["tyresWear"]
          $ti = $msg["tyresInnerTempC"]
          $ts = $msg["tyresSurfaceTempC"]

          $wFl = [int]$tw["fl"]; $wFr = [int]$tw["fr"]; $wRl = [int]$tw["rl"]; $wRr = [int]$tw["rr"]
          $iFl = [int]$ti["fl"]; $iFr = [int]$ti["fr"]; $iRl = [int]$ti["rl"]; $iRr = [int]$ti["rr"]
          $sFl = [int]$ts["fl"]; $sFr = [int]$ts["fr"]; $sRl = [int]$ts["rl"]; $sRr = [int]$ts["rr"]

          $cFl = WearColorHex $wFl; $fFl = WearFillHex $wFl
          $cFr = WearColorHex $wFr; $fFr = WearFillHex $wFr
          $cRl = WearColorHex $wRl; $fRl = WearFillHex $wRl
          $cRr = WearColorHex $wRr; $fRr = WearFillHex $wRr

          # Atualiza cartoes de pneus no Modo Corrida
          $tyreFlHead.Text = "FL $($iFl)$($SYM_DEG)C"; $tyreFlHead.Foreground = ToBrush((TyreTempColorHex $iFl)); $tyreFlWear.Text = "$wFl%"; $tyreFlWear.Foreground = ToBrush($cFl); $tyreFlBox.BorderBrush = ToBrush($cFl)
          $tyreFrHead.Text = "FR $($iFr)$($SYM_DEG)C"; $tyreFrHead.Foreground = ToBrush((TyreTempColorHex $iFr)); $tyreFrWear.Text = "$wFr%"; $tyreFrWear.Foreground = ToBrush($cFr); $tyreFrBox.BorderBrush = ToBrush($cFr)
          $tyreRlHead.Text = "RL $($iRl)$($SYM_DEG)C"; $tyreRlHead.Foreground = ToBrush((TyreTempColorHex $iRl)); $tyreRlWear.Text = "$wRl%"; $tyreRlWear.Foreground = ToBrush($cRl); $tyreRlBox.BorderBrush = ToBrush($cRl)
          $tyreRrHead.Text = "RR $($iRr)$($SYM_DEG)C"; $tyreRrHead.Foreground = ToBrush((TyreTempColorHex $iRr)); $tyreRrWear.Text = "$wRr%"; $tyreRrWear.Foreground = ToBrush($cRr); $tyreRrBox.BorderBrush = ToBrush($cRr)

          # Atualiza Pneus na Mini-Silhueta (Modo Corrida) e no Mapa Completo (Modo Engenheiro)
          $miniWheelFl.Fill = ToBrush($fFl); $miniWheelFl.Stroke = ToBrush($cFl)
          $miniWheelFr.Fill = ToBrush($fFr); $miniWheelFr.Stroke = ToBrush($cFr)
          $miniWheelRl.Fill = ToBrush($fRl); $miniWheelRl.Stroke = ToBrush($cRl)
          $miniWheelRr.Fill = ToBrush($fRr); $miniWheelRr.Stroke = ToBrush($cRr)

          $mapTyreFl.Background = ToBrush($fFl); $mapTyreFl.BorderBrush = ToBrush($cFl); $mapTyreFlTitle.Text = "FL $wFl%"; $mapTyreFlTitle.Foreground = ToBrush($cFl); $mapTyreFlBar.Width = [Math]::Min(54.0, [Math]::Max(4.0, ($wFl * 0.54))); $mapTyreFlBar.Background = ToBrush($cFl); $mapTyreFlTemps.Text = "I:$($iFl)$SYM_DEG S:$($sFl)$SYM_DEG"; $mapTyreFlTemps.Foreground = ToBrush((TyreTempColorHex $iFl))
          $mapTyreFr.Background = ToBrush($fFr); $mapTyreFr.BorderBrush = ToBrush($cFr); $mapTyreFrTitle.Text = "FR $wFr%"; $mapTyreFrTitle.Foreground = ToBrush($cFr); $mapTyreFrBar.Width = [Math]::Min(54.0, [Math]::Max(4.0, ($wFr * 0.54))); $mapTyreFrBar.Background = ToBrush($cFr); $mapTyreFrTemps.Text = "I:$($iFr)$SYM_DEG S:$($sFr)$SYM_DEG"; $mapTyreFrTemps.Foreground = ToBrush((TyreTempColorHex $iFr))
          $mapTyreRl.Background = ToBrush($fRl); $mapTyreRl.BorderBrush = ToBrush($cRl); $mapTyreRlTitle.Text = "RL $wRl%"; $mapTyreRlTitle.Foreground = ToBrush($cRl); $mapTyreRlBar.Width = [Math]::Min(54.0, [Math]::Max(4.0, ($wRl * 0.54))); $mapTyreRlBar.Background = ToBrush($cRl); $mapTyreRlTemps.Text = "I:$($iRl)$SYM_DEG S:$($sRl)$SYM_DEG"; $mapTyreRlTemps.Foreground = ToBrush((TyreTempColorHex $iRl))
          $mapTyreRr.Background = ToBrush($fRr); $mapTyreRr.BorderBrush = ToBrush($cRr); $mapTyreRrTitle.Text = "RR $wRr%"; $mapTyreRrTitle.Foreground = ToBrush($cRr); $mapTyreRrBar.Width = [Math]::Min(54.0, [Math]::Max(4.0, ($wRr * 0.54))); $mapTyreRrBar.Background = ToBrush($cRr); $mapTyreRrTemps.Text = "I:$($iRr)$SYM_DEG S:$($sRr)$SYM_DEG"; $mapTyreRrTemps.Foreground = ToBrush((TyreTempColorHex $iRr))

          # Combustivel e ERS
          $fKg = [double]$msg["fuelInTankKg"]
          $fLaps = [double]$msg["fuelRemainingLaps"]
          $fSign = if ($fLaps -ge 0) { "+" } else { "" }
          $fuelHeadText.Text = ("COMB: " + $fKg.ToString("0.0") + " kg")
          $fuelLapsText.Text = ($fSign + $fLaps.ToString("0.00") + " VOLTAS")
          $fuelLapsText.Foreground = if ($fLaps -lt 0.4) { ToBrush("#F87171") } elseif ($fLaps -lt 1.0) { ToBrush("#FBBF24") } else { ToBrush($script:themeTextStrongHex) }

          $ersMode = [int]$msg["ersDeployMode"]
          $ersLabels = @("OFF", $WORD_MEDIO, "HOTLAP", "OVERTAKE")
          $ersLbl = if ($ersMode -ge 0 -and $ersMode -lt 4) { $ersLabels[$ersMode] } else { $WORD_MEDIO }
          $ersHeadText.Text = "ERS ($ersLbl): $ersPct%"

          # Danos Reais de Asa Dianteira (FL/FR), Asa Traseira e Piso/Fundo (Packet 10 Car Damage)
          $dFl = [int]$msg["frontLeftWingDamage"]
          $dFr = [int]$msg["frontRightWingDamage"]
          $dRw = [int]$msg["rearWingDamage"]
          $dFlr = [int]$msg["floorDamage"]
          $maxDmg = [Math]::Max([Math]::Max($dFl, $dFr), [Math]::Max($dRw, $dFlr))
          $scStat = [int]$msg["safetyCarStatus"]

          $sFwL = AeroDamageStrokeHex $dFl; $fFwL = AeroDamageFillHex $dFl; $lblFwL = AeroDamageLabelPt $dFl
          $sFwR = AeroDamageStrokeHex $dFr; $fFwR = AeroDamageFillHex $dFr; $lblFwR = AeroDamageLabelPt $dFr
          $sRw = AeroDamageStrokeHex $dRw;  $fRw = AeroDamageFillHex $dRw;  $lblRw = AeroDamageLabelPt $dRw
          $sFlr = AeroDamageStrokeHex $dFlr; $fFlr = AeroDamageFillHex $dFlr; $lblFlr = AeroDamageLabelPt $dFlr

          # Atualiza Mini-Silhueta (Modo Corrida)
          $miniFwLeft.Fill = ToBrush($fFwL); $miniFwLeft.Stroke = ToBrush($sFwL)
          $miniFwRight.Fill = ToBrush($fFwR); $miniFwRight.Stroke = ToBrush($sFwR)
          $miniFloor.Fill = ToBrush($fFlr); $miniFloor.Stroke = ToBrush($sFlr)
          $miniRearWing.Fill = ToBrush($fRw); $miniRearWing.Stroke = ToBrush($sRw)

          # Atualiza Mapa Top-Down Completo (Modo Engenheiro)
          $mapFwLeft.Fill = ToBrush($fFwL); $mapFwLeft.Stroke = ToBrush($sFwL); $mapFwLeftText.Text = "ASA E $dFl%"
          if ($null -ne $mapFwLeftFlap) { $mapFwLeftFlap.Stroke = ToBrush($sFwL) }
          $mapFwRight.Fill = ToBrush($fFwR); $mapFwRight.Stroke = ToBrush($sFwR); $mapFwRightText.Text = "ASA D $dFr%"
          if ($null -ne $mapFwRightFlap) { $mapFwRightFlap.Stroke = ToBrush($sFwR) }
          $mapFloorRect.Fill = ToBrush($fFlr); $mapFloorRect.Stroke = ToBrush($sFlr); $mapFloorText.Text = "PISO $dFlr%"
          $mapRearWing.Fill = ToBrush($fRw); $mapRearWing.Stroke = ToBrush($sRw); $mapRearWingText.Text = "ASA TRASEIRA $dRw%"
          if ($null -ne $mapRearWingFlap) { $mapRearWingFlap.Stroke = ToBrush($sRw) }

          $overallAeroStatus = AeroDamageLabelPt $maxDmg
          $overallAeroColor = AeroDamageStrokeHex $maxDmg

          if ($scStat -eq 1) {
            $aeroText.Text = "SAFETY CAR"
            $aeroText.Foreground = ToBrush("#FBBF24")
          } elseif ($scStat -eq 2) {
            $aeroText.Text = "VSC ATIVO"
            $aeroText.Foreground = ToBrush("#FBBF24")
          } elseif ($maxDmg -gt 0) {
            $aeroText.Text = "${overallAeroStatus}: E$dFl% D$dFr% T$dRw%"
            $aeroText.Foreground = ToBrush($overallAeroColor)
          } else {
            $aeroText.Text = "AERO OK (0%)"
            $aeroText.Foreground = ToBrush("#34D399")
          }

          $engAeroStatusTitle.Text = "DIAGN" + $SYM_O_ACUTE + "STICO AERO & CHASSIS: $overallAeroStatus (M" + $SYM_A_ACUTE + "X $maxDmg%)"
          $engAeroStatusTitle.Foreground = ToBrush($overallAeroColor)
          $engAeroDetailsText.Text = "ASA E: $dFl% ($lblFwL) $SYM_DOT ASA D: $dFr% ($lblFwR) $SYM_DOT ASA T: $dRw% ($lblRw) $SYM_DOT PISO: $dFlr% ($lblFlr)"

          $engTemp = [int]$msg["engineTempC"]
          $engStatusLbl = EngineTempLabelPt $engTemp
          $trkTemp = [int]$msg["trackTempC"]
          $airTemp = [int]$msg["airTempC"]
          $wStat = [int]$msg["weatherStatus"]
          $wLabels = @("SECO", "NUVENS LEVES", "NUBLADO", "CHUVA LEVE", "CHUVA FORTE", "TEMPESTADE")
          $wLbl = if ($wStat -ge 0 -and $wStat -lt 6) { $wLabels[$wStat] } else { "SECO" }
          $penSec = [int]$msg["penaltiesSec"]
          $warnCnt = [int]$msg["cornerWarnings"]
          $radioTxt = [string]$msg["lastRadioText"]

          $engTempsText.Text = "SUP PNEUS: FL $($sFl)$($SYM_DEG)C | FR $($sFr)$($SYM_DEG)C | RL $($sRl)$($SYM_DEG)C | RR $($sRr)$($SYM_DEG)C"
          $engInnerMotorText.Text = "N" + $SYM_U_ACUTE + "CLEO: FL $($iFl)$($SYM_DEG)C | FR $($iFr)$($SYM_DEG)C | RL $($iRl)$($SYM_DEG)C | RR $($iRr)$($SYM_DEG)C $SYM_DOT MOTOR: $($engTemp)$($SYM_DEG)C ($engStatusLbl)"
          $engTrackText.Text = "PISTA: $($trkTemp)$($SYM_DEG)C $SYM_DOT AR: $($airTemp)$($SYM_DEG)C $SYM_DOT CLIMA: $wLbl $SYM_DOT PENAL: $($penSec)s $SYM_DOT AVISOS: $warnCnt"
          $engRadioText.Text = if ($radioTxt) { "${WORD_RADIO}: $radioTxt" } else { "${WORD_RADIO}: Telemetria UDP 20777 sincronizada em tempo real." }

          # Atualiza apenas posicoes dos carros no Live Track Map (sem reconstruir geometria do circuito)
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
            UpdateTrackMapCars $script:lastTrackCars
          } catch {
            ReportTrackMapDiagnostic "telemetry" "UpdateTrackMapCars" $_
          }
          try {
            $mMeta = GetJsonProp $msg "mapMeta" $null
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
