import React, { useState, useEffect, useCallback, useRef } from 'react';
import { jarvisFetch } from '../services/jarvisAuthFetch';
import {
  F1TrackMapPanel,
  F1TrackMapClientSnapshot,
  F1ClientCarMotion,
  F1ClientOpponent,
} from './F1TrackMapPanel';

export type { F1TrackMapClientSnapshot };

export interface F1ClientTelemetryData {
  active: boolean;
  position: number;
  currentLap: number;
  totalLaps?: number | null;
  speedKmh: number;
  gear: number;
  engineRpm: number;
  drsActive: boolean;
  drsAllowed: boolean;
  gapToCarAheadSec: number;
  visualTyreCompound: string;
  visualTyreLabelPt: string;
  tyresAgeLaps: number;
  tyresWear: { rl: number; rr: number; fl: number; fr: number };
  maxTyreWear: number;
  mostWornTyreLabelPt: string;
  tyresSurfaceTempC: { rl: number; rr: number; fl: number; fr: number };
  tyresInnerTempC: { rl: number; rr: number; fl: number; fr: number };
  fuelInTankKg: number;
  fuelRemainingLaps: number;
  fuelMix: number;
  ersBatteryPct: number;
  ersDeployMode: number;
  frontLeftWingDamage: number;
  frontRightWingDamage: number;
  rearWingDamage: number;
  floorDamage: number;
  alertsEnabled: boolean;
  // Campos opcionais F1.4-A1 já expostos por GET /api/jarvis/telemetry
  sessionUID?: string;
  playerCarIndex?: number | null;
  trackId?: number | null;
  trackLength?: number | null;
  pitStatus?: number | null;
  playerMotion?: F1ClientCarMotion | null;
  opponents?: F1ClientOpponent[];
}

export type F1OverlayModeId = 'compact' | 'race' | 'engineer';

interface F1OverlayStatusSnapshot {
  supported: boolean;
  running: boolean;
  ready: boolean;
  pid: number | null;
  circuitTripped: boolean;
  lastError: string | null;
  config: {
    enabled: boolean;
    mode: F1OverlayModeId;
    locked: boolean;
    opacity: number;
    scale: number;
    x: number;
    y: number;
    theme: 'cyan' | 'gold' | 'crimson' | 'emerald';
    ecoMode: boolean;
  };
}

interface F1TelemetryHudPanelProps {
  f1Telemetry: F1ClientTelemetryData | null;
  trackMap?: F1TrackMapClientSnapshot | null;
  f1HudPinned: boolean;
  hudTheme?: 'cyan' | 'gold' | 'crimson' | 'emerald';
  ecoMode?: boolean;
  overlaySyncTick?: number;
}

export const F1TelemetryHudPanel: React.FC<F1TelemetryHudPanelProps> = ({
  f1Telemetry,
  trackMap = null,
  f1HudPinned,
  hudTheme = 'cyan',
  ecoMode = false,
  overlaySyncTick = 0,
}) => {
  const isLive = Boolean(f1Telemetry?.active);
  const [overlayStatus, setOverlayStatus] = useState<F1OverlayStatusSnapshot | null>(null);
  const [isUpdatingOverlay, setIsUpdatingOverlay] = useState<boolean>(false);
  const [httpError, setHttpError] = useState<string | null>(null);
  const lastSyncedThemeRef = useRef<string | null>(null);
  const lastSyncedEcoRef = useRef<boolean | null>(null);
  const inFlightConfigCountRef = useRef<number>(0);

  const fetchOverlayStatus = useCallback(async () => {
    if (inFlightConfigCountRef.current > 0) return;
    try {
      const res = await jarvisFetch('/api/jarvis/f1-overlay/status');
      if (inFlightConfigCountRef.current > 0) return;
      if (res.ok) {
        const data = (await res.json()) as F1OverlayStatusSnapshot;
        if (data && data.config) {
          setOverlayStatus(data);
          setHttpError(null);
        }
      } else {
        setHttpError(
          res.status === 404
            ? 'Rota /api/jarvis/f1-overlay não encontrada (HTTP 404). Reinicie o J.A.R.V.I.S. para carregar o motor da Overlay.'
            : `Falha HTTP ${res.status} ao consultar estado da Overlay F1.`
        );
      }
    } catch {
      setHttpError('Falha de comunicação HTTP com o servidor local do J.A.R.V.I.S.');
    }
  }, []);

  const applyOverlayConfig = useCallback(
    async (patch: Partial<F1OverlayStatusSnapshot['config']>) => {
      inFlightConfigCountRef.current += 1;
      setIsUpdatingOverlay(true);
      const effectiveTheme = patch.theme ?? hudTheme;
      const effectiveEco = patch.ecoMode ?? ecoMode;
      try {
        const res = await jarvisFetch('/api/jarvis/f1-overlay/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...patch,
            theme: effectiveTheme,
            ecoMode: effectiveEco,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as F1OverlayStatusSnapshot;
          if (data && data.config) {
            lastSyncedThemeRef.current = data.config.theme;
            lastSyncedEcoRef.current = data.config.ecoMode;
            setOverlayStatus(data);
            setHttpError(null);
          }
        } else {
          setHttpError(
            res.status === 404
              ? 'Endpoint /api/jarvis/f1-overlay/config indisponível (HTTP 404). Reinicie o servidor J.A.R.V.I.S.'
              : `Falha HTTP ${res.status} ao configurar a STARK F1 OVERLAY.`
          );
        }
      } catch {
        setHttpError('Erro de rede ao contactar /api/jarvis/f1-overlay/config.');
      } finally {
        inFlightConfigCountRef.current = Math.max(
          0,
          inFlightConfigCountRef.current - 1
        );
        setIsUpdatingOverlay(inFlightConfigCountRef.current > 0);
      }
    },
    [hudTheme, ecoMode]
  );

  // Atualiza estado sempre que o painel é visível ou quando um comando de voz altera a overlay
  useEffect(() => {
    fetchOverlayStatus();
  }, [fetchOverlayStatus, overlaySyncTick, isLive, f1HudPinned]);

  // Polling rápido (900ms durante arranque, 2500ms em regime estável) enquanto o painel F1 ou a overlay estiverem ativos
  useEffect(() => {
    if (!isLive && !f1HudPinned && !overlayStatus?.config.enabled) return;
    const isStartingUp =
      Boolean(overlayStatus?.config.enabled) && !overlayStatus?.ready;
    const intervalMs = isStartingUp ? 900 : 2500;
    const timer = window.setInterval(() => {
      fetchOverlayStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    isLive,
    f1HudPinned,
    overlayStatus?.config.enabled,
    overlayStatus?.ready,
    fetchOverlayStatus,
  ]);

  // Sincroniza automaticamente os 4 temas STARK OS (cyan, gold, crimson, emerald) e Eco Mode com a overlay nativa
  useEffect(() => {
    if (isUpdatingOverlay || inFlightConfigCountRef.current > 0) return;
    const themeChangedLocally = lastSyncedThemeRef.current !== hudTheme;
    const ecoChangedLocally = lastSyncedEcoRef.current !== ecoMode;
    const backendThemeMismatch =
      overlayStatus !== null && overlayStatus.config.theme !== hudTheme;
    const backendEcoMismatch =
      overlayStatus !== null && overlayStatus.config.ecoMode !== ecoMode;
    if (
      !themeChangedLocally &&
      !ecoChangedLocally &&
      !backendThemeMismatch &&
      !backendEcoMismatch
    ) {
      return;
    }
    applyOverlayConfig({ theme: hudTheme, ecoMode });
  }, [
    hudTheme,
    ecoMode,
    overlayStatus,
    isUpdatingOverlay,
    applyOverlayConfig,
  ]);

  if (!isLive && !f1HudPinned && !overlayStatus?.config.enabled) {
    return null;
  }

  const ovCfg = overlayStatus?.config ?? {
    enabled: false,
    mode: 'race' as F1OverlayModeId,
    locked: true,
    opacity: 0.9,
    scale: 1.0,
    x: 40,
    y: 40,
    theme: hudTheme,
    ecoMode,
  };

  const isOverlayConfirmedReady = Boolean(ovCfg.enabled && overlayStatus?.ready);
  const isOverlayStarting = Boolean(
    ovCfg.enabled && !overlayStatus?.ready && !overlayStatus?.circuitTripped
  );
  const hasEngineError = Boolean(overlayStatus?.lastError);
  const hasAnyError = Boolean(httpError || hasEngineError);

  const compoundBadgeStyle = !isLive
    ? 'border-[var(--stark-border-subtle)] stark-text-dim bg-[var(--stark-card-bg)]'
    : f1Telemetry?.visualTyreCompound === 'SOFT'
    ? 'border-red-500/70 text-red-300 bg-red-500/15'
    : f1Telemetry?.visualTyreCompound === 'MEDIUM'
    ? 'border-amber-400/70 text-amber-300 bg-amber-400/15'
    : f1Telemetry?.visualTyreCompound === 'HARD'
    ? 'border-slate-200/70 text-white bg-white/10'
    : f1Telemetry?.visualTyreCompound === 'INTER'
    ? 'border-emerald-400/70 text-emerald-300 bg-emerald-500/15'
    : 'border-sky-400/70 text-sky-300 bg-sky-500/15';

  const wearCardStyle = (w: number | null) => {
    if (w === null) {
      return 'stark-card stark-text-dim';
    }
    if (w >= 70) {
      return 'text-red-300 border-red-500/60 bg-red-500/15';
    }
    if (w >= 50) {
      return 'stark-text-accent border-[rgba(var(--stark-accent-speak-rgb),0.55)] bg-[rgba(var(--stark-accent-speak-rgb),0.12)]';
    }
    return 'stark-card stark-text-strong';
  };

  const wearMeterClass = (w: number | null) => {
    if (w === null) return 'stark-meter-fill';
    if (w >= 70) return 'stark-meter-fill-crit';
    if (w >= 50) return 'stark-meter-fill-warn';
    return 'stark-meter-fill';
  };

  const ersModeLabels = ['OFF', 'MÉDIO', 'HOTLAP', 'OVERTAKE'];
  const ersModeText =
    isLive && f1Telemetry
      ? ersModeLabels[f1Telemetry.ersDeployMode] || 'MÉDIO'
      : '--';

  const maxWingDmg =
    isLive && f1Telemetry
      ? Math.max(
          f1Telemetry.frontLeftWingDamage,
          f1Telemetry.frontRightWingDamage,
          f1Telemetry.rearWingDamage,
          f1Telemetry.floorDamage
        )
      : 0;

  const gearDisplay =
    !isLive || !f1Telemetry
      ? '-'
      : f1Telemetry.gear === 0
      ? 'N'
      : f1Telemetry.gear === -1
      ? 'R'
      : String(f1Telemetry.gear);

  const tyresList = [
    {
      code: 'FL',
      wear: isLive && f1Telemetry ? f1Telemetry.tyresWear.fl : null,
      temp: isLive && f1Telemetry ? f1Telemetry.tyresInnerTempC.fl : null,
    },
    {
      code: 'FR',
      wear: isLive && f1Telemetry ? f1Telemetry.tyresWear.fr : null,
      temp: isLive && f1Telemetry ? f1Telemetry.tyresInnerTempC.fr : null,
    },
    {
      code: 'RL',
      wear: isLive && f1Telemetry ? f1Telemetry.tyresWear.rl : null,
      temp: isLive && f1Telemetry ? f1Telemetry.tyresInnerTempC.rl : null,
    },
    {
      code: 'RR',
      wear: isLive && f1Telemetry ? f1Telemetry.tyresWear.rr : null,
      temp: isLive && f1Telemetry ? f1Telemetry.tyresInnerTempC.rr : null,
    },
  ];

  const modeButtons: Array<{ id: F1OverlayModeId; label: string; title: string }> = [
    {
      id: 'compact',
      label: 'COMPACTO',
      title: 'Modo Compacto (1 linha: Posição, Velocidade, Marcha, Pneu, Combustível e ERS)',
    },
    {
      id: 'race',
      label: 'CORRIDA',
      title: 'Modo Corrida (Cabeçalho + 4 Pneus, Mini-Silhueta F1, Combustível, ERS e DRS)',
    },
    {
      id: 'engineer',
      label: 'ENGENHEIRO',
      title: 'Modo Engenheiro (Mapa Gráfico Top-Down Ampliado do Monolugar F1 + Diagnóstico Técnico Completo)',
    },
  ];

  const scalePresets: Array<{ value: number; label: string }> = [
    { value: 0.75, label: '75%' },
    { value: 1.0, label: '100%' },
    { value: 1.25, label: '125%' },
    { value: 1.5, label: '150%' },
  ];

  const currentScale = Number(ovCfg.scale || 1.0);
  const effectiveUiTheme = hudTheme || ovCfg.theme || 'cyan';
  const activeThemeLabel =
    effectiveUiTheme === 'crimson'
      ? 'CRIMSON F1'
      : effectiveUiTheme === 'gold'
      ? 'MARK 85 GOLD'
      : effectiveUiTheme === 'emerald'
      ? 'EMERALD STEALTH'
      : 'STARK CYAN';

  return (
    <div
      className="w-full max-w-xl mb-2 px-3.5 py-2.5 rounded-xl hud-panel space-y-2"
      role="region"
      aria-label="Telemetria F1 25"
    >
      {/* Cabeçalho de Telemetria F1 25 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[var(--stark-border-subtle)] font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isLive ? 'bg-emerald-400' : 'bg-[var(--stark-accent-speak)]'
            }`}
            aria-hidden="true"
          />
          <span className="font-bold tracking-wider stark-panel-title">
            TELEMETRIA F1 25 · UDP 20777
          </span>
          <span className="px-1.5 py-0.5 rounded stark-card stark-text-strong font-bold tabular-nums">
            {isLive && f1Telemetry
              ? `P${f1Telemetry.position || '-'} · VOLTA ${f1Telemetry.currentLap || 0}`
              : 'P-- · VOLTA --'}
          </span>
          {isLive && f1Telemetry && f1Telemetry.gapToCarAheadSec > 0 && (
            <span className="stark-text-primary font-bold tabular-nums">
              GAP +{f1Telemetry.gapToCarAheadSec.toFixed(1)}s
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="px-1.5 py-0.5 rounded stark-card stark-text-muted font-bold tabular-nums">
            {isLive && f1Telemetry
              ? `${f1Telemetry.speedKmh} KM/H · M${gearDisplay} · ${f1Telemetry.engineRpm} RPM`
              : '-- KM/H · M- · ---- RPM'}
          </span>

          <span
            className={`px-1.5 py-0.5 rounded border font-bold ${
              !isLive || !f1Telemetry
                ? 'border-[var(--stark-border-subtle)] stark-text-dim bg-[var(--stark-card-bg)]'
                : f1Telemetry.drsActive
                ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-300'
                : f1Telemetry.drsAllowed
                ? 'border-[rgba(var(--stark-accent-speak-rgb),0.7)] bg-[rgba(var(--stark-accent-speak-rgb),0.18)] stark-text-accent'
                : 'border-[var(--stark-border-subtle)] stark-text-dim bg-[var(--stark-card-bg)]'
            }`}
          >
            {!isLive || !f1Telemetry
              ? 'DRS --'
              : f1Telemetry.drsActive
              ? 'DRS ATIVO'
              : f1Telemetry.drsAllowed
              ? 'DRS PRONTO'
              : 'DRS OFF'}
          </span>

          <span
            className={`px-2 py-0.5 rounded border font-bold tabular-nums ${compoundBadgeStyle}`}
          >
            {isLive && f1Telemetry
              ? `${f1Telemetry.visualTyreCompound} (${f1Telemetry.visualTyreLabelPt.toUpperCase()} · ${f1Telemetry.tyresAgeLaps}V)`
              : 'COMPOSTO INDISPONÍVEL'}
          </span>
        </div>
      </div>

      {/* BARRA DE CONTROLO NATIVO WIN32/WPF — STARK F1 OVERLAY V1 (Voz & Rato) */}
      <div
        className="flex flex-col gap-1.5 px-2.5 py-1.5 rounded-lg stark-card font-mono text-[9px]"
        role="group"
        aria-label="Controlo da STARK F1 Overlay sobre o jogo"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isUpdatingOverlay}
              onClick={() => applyOverlayConfig({ enabled: !ovCfg.enabled })}
              title={
                ovCfg.enabled
                  ? 'Desativar STARK F1 OVERLAY sobre o jogo (Voz: "Jarvis, desativa a overlay F1 25")'
                  : 'Ativar STARK F1 OVERLAY transparente sobre o F1 25 (Voz: "Jarvis, ativa a overlay F1 25")'
              }
              className={`px-2 py-0.5 rounded border font-bold tracking-wider transition-colors cursor-pointer ${
                isOverlayConfirmedReady
                  ? 'border-emerald-400/80 bg-emerald-500/20 text-emerald-300'
                  : isOverlayStarting
                  ? 'border-amber-400/80 bg-amber-500/20 text-amber-300'
                  : hasAnyError
                  ? 'border-red-500/70 bg-red-500/15 text-red-300'
                  : 'stark-btn'
              }`}
            >
              {isOverlayConfirmedReady
                ? '● OVERLAY F1: ATIVA'
                : isOverlayStarting
                ? '◐ OVERLAY F1: A INICIAR... (DESATIVAR)'
                : '○ OVERLAY F1: OFF'}
            </button>

            {/* Seletor de Modo: COMPACTO | CORRIDA | ENGENHEIRO */}
            <div className="flex items-center gap-1">
              {modeButtons.map((m) => {
                const isSelected = ovCfg.mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={isUpdatingOverlay}
                    onClick={() =>
                      applyOverlayConfig({
                        mode: m.id,
                        enabled: true,
                      })
                    }
                    title={`${m.title} (Voz: "Jarvis, coloca a overlay F1 em modo ${m.label.toLowerCase()}")`}
                    className={`px-1.5 py-0.5 rounded border font-bold transition-colors cursor-pointer ${
                      isSelected && isOverlayConfirmedReady
                        ? 'stark-btn-active'
                        : isSelected
                        ? 'border-[var(--stark-border-mid)] stark-text-primary bg-[var(--stark-card-bg)]'
                        : 'stark-btn opacity-80 hover:opacity-100'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Alternância Click-Through (FIXA) vs Arrastável (MOVER) */}
            <button
              type="button"
              disabled={isUpdatingOverlay}
              onClick={() => applyOverlayConfig({ locked: !ovCfg.locked })}
              title={
                ovCfg.locked
                  ? 'Posição travada e 100% Click-Through para não interferir com o F1 25. Clique para reposicionar.'
                  : 'Modo Mover ativo: arraste a overlay no ecrã e clique aqui para voltar a travar (Click-Through).'
              }
              className={`px-1.5 py-0.5 rounded border font-bold transition-colors cursor-pointer ${
                ovCfg.locked
                  ? 'stark-btn'
                  : 'border-amber-400/80 bg-amber-500/20 text-amber-300'
              }`}
            >
              {ovCfg.locked ? 'FIXA · CLICK-THROUGH' : 'MOVER JANELA'}
            </button>

            {/* Alternância rápida de Opacidade (88% / 72% / 100%) */}
            <button
              type="button"
              disabled={isUpdatingOverlay}
              onClick={() => {
                const nextOpacity =
                  ovCfg.opacity >= 0.95 ? 0.72 : ovCfg.opacity < 0.8 ? 0.88 : 1.0;
                applyOverlayConfig({ opacity: nextOpacity });
              }}
              title="Alternar opacidade da STARK F1 OVERLAY (72% / 88% / 100%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold tabular-nums cursor-pointer"
            >
              OPAC {Math.round((ovCfg.opacity || 0.88) * 100)}%
            </button>

            {/* Estado técnico honesto do processo nativo Win32 (só exibe TOPMOST OK após confirmação real de READY) */}
            <span
              className={`px-1.5 py-0.5 rounded border font-bold ${
                httpError
                  ? 'border-red-500/70 bg-red-500/15 text-red-300'
                  : overlayStatus?.circuitTripped
                  ? 'border-red-500/70 bg-red-500/20 text-red-300'
                  : isOverlayConfirmedReady
                  ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300'
                  : hasEngineError
                  ? 'border-red-500/60 bg-red-500/15 text-red-300'
                  : isOverlayStarting
                  ? 'border-amber-400/60 bg-amber-500/15 text-amber-300'
                  : 'border-[var(--stark-border-subtle)] stark-text-dim'
              }`}
              title={
                httpError
                  ? `Erro HTTP: ${httpError}`
                  : overlayStatus?.lastError
                  ? `Diagnóstico Win32: ${overlayStatus.lastError}`
                  : 'Estado do motor nativo Win32/WPF STARK F1 OVERLAY'
              }
            >
              {httpError
                ? 'ERRO HTTP OVERLAY'
                : overlayStatus?.circuitTripped
                ? 'WIN32 PAUSADO (3 FALHAS)'
                : isOverlayConfirmedReady
                ? 'WIN32 TOPMOST OK'
                : hasEngineError
                ? 'WIN32 FALHA MOTOR'
                : isOverlayStarting
                ? 'WIN32 ARRANQUE...'
                : 'WIN32 STANDBY'}
            </span>
          </div>
        </div>

        {/* Linha 2 da Barra da Overlay: Controlo de Tamanho (75% | 100% | 125% | 150% | DIMINUIR | AUMENTAR | REPOR TAMANHO) & Tema Ativo */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-[var(--stark-border-subtle)]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="stark-text-muted font-bold mr-0.5">TAMANHO:</span>
            <button
              type="button"
              disabled={isUpdatingOverlay || currentScale <= 0.75}
              onClick={() =>
                applyOverlayConfig({
                  scale: Number(Math.max(0.75, currentScale - 0.25).toFixed(2)),
                })
              }
              title="Diminuir tamanho da STARK F1 OVERLAY (-25%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer disabled:opacity-40"
            >
              − DIMINUIR
            </button>

            {scalePresets.map((preset) => {
              const isPresetActive = Math.abs(currentScale - preset.value) < 0.04;
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isUpdatingOverlay}
                  onClick={() => applyOverlayConfig({ scale: preset.value })}
                  title={`Redimensionar STARK F1 OVERLAY para ${preset.label}`}
                  className={`px-1.5 py-0.5 rounded border font-bold tabular-nums transition-colors cursor-pointer ${
                    isPresetActive
                      ? 'stark-btn-active'
                      : 'stark-btn opacity-80 hover:opacity-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}

            <button
              type="button"
              disabled={isUpdatingOverlay || currentScale >= 1.5}
              onClick={() =>
                applyOverlayConfig({
                  scale: Number(Math.min(1.5, currentScale + 0.25).toFixed(2)),
                })
              }
              title="Aumentar tamanho da STARK F1 OVERLAY (+25%)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer disabled:opacity-40"
            >
              + AUMENTAR
            </button>

            <button
              type="button"
              disabled={isUpdatingOverlay}
              onClick={() =>
                applyOverlayConfig({
                  scale: 1.0,
                  x: 40,
                  y: 40,
                })
              }
              title="Repor tamanho original (100%) e posição segura no ecrã (40, 40)"
              className="px-1.5 py-0.5 rounded border stark-btn font-bold cursor-pointer"
            >
              REPOR TAMANHO
            </button>
          </div>

          <span
            className="px-1.5 py-0.5 rounded border border-[var(--stark-border-subtle)] stark-text-primary font-bold"
            title="Tema STARK OS atualmente sincronizado com a janela nativa Win32/WPF da Overlay F1"
          >
            TEMA: {activeThemeLabel}
          </span>
        </div>

        {/* Linha de diagnóstico visível e sanitizada (distingue falha HTTP vs falha do motor Win32/WPF) */}
        {(httpError || overlayStatus?.lastError) && (
          <div
            className="flex items-center justify-between gap-2 px-2 py-1 rounded border border-red-500/50 bg-red-500/10 text-red-300 text-[9px]"
            role="status"
          >
            <span className="truncate">
              {httpError
                ? `[FALHA HTTP] ${httpError}`
                : `[DIAGNÓSTICO WIN32] ${overlayStatus?.lastError}`}
            </span>
            <button
              type="button"
              disabled={isUpdatingOverlay}
              onClick={() => applyOverlayConfig({ enabled: true })}
              className="px-1.5 py-0.5 rounded border border-red-400/60 bg-red-500/20 hover:bg-red-500/30 text-red-200 font-bold shrink-0 cursor-pointer"
            >
              TENTAR NOVAMENTE
            </button>
          </div>
        )}
      </div>

      {/* Grelha de 4 Pneus + Combustível + Bateria ERS & Aerodinâmica */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px]">
        {/* Desgaste e Temperatura dos 4 Pneus */}
        <div className="col-span-2 grid grid-cols-4 gap-1.5">
          {tyresList.map((tyre) => (
            <div
              key={tyre.code}
              className={`px-2 py-1.5 rounded-lg border text-center flex flex-col justify-between gap-0.5 ${wearCardStyle(
                tyre.wear
              )}`}
            >
              <div className="flex items-center justify-between text-[9px] font-bold opacity-85">
                <span>{tyre.code}</span>
                <span className="tabular-nums">
                  {tyre.temp !== null ? `${tyre.temp}°C` : '--°C'}
                </span>
              </div>
              <div className="text-xs font-extrabold tabular-nums">
                {tyre.wear !== null ? `${tyre.wear}%` : '--%'}
              </div>
              <div className="stark-meter-track">
                <div
                  className={wearMeterClass(tyre.wear)}
                  style={{
                    width:
                      tyre.wear !== null
                        ? `${Math.min(100, Math.max(0, tyre.wear))}%`
                        : '0%',
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Combustível Restante */}
        <div
          className={`px-2.5 py-1.5 rounded-lg border flex flex-col justify-between ${
            isLive && f1Telemetry && f1Telemetry.fuelRemainingLaps < 0.4
              ? 'border-red-500/60 bg-red-500/15 text-red-300'
              : 'stark-card stark-text-strong'
          }`}
        >
          <div className="flex items-center justify-between text-[9px] stark-text-muted">
            <span>COMBUSTÍVEL</span>
            <span className="tabular-nums font-bold">
              {isLive && f1Telemetry
                ? `${f1Telemetry.fuelInTankKg.toFixed(1)}kg`
                : '-- kg'}
            </span>
          </div>
          <div className="text-xs font-extrabold tabular-nums">
            {isLive && f1Telemetry
              ? `${f1Telemetry.fuelRemainingLaps >= 0 ? '+' : ''}${f1Telemetry.fuelRemainingLaps.toFixed(2)} VOLTAS`
              : '-- VOLTAS'}
          </div>
          <div
            className={`text-[9px] font-bold ${
              !isLive
                ? 'stark-text-dim'
                : f1Telemetry && f1Telemetry.fuelRemainingLaps < 0.4
                ? 'text-red-300'
                : 'stark-text-primary'
            }`}
          >
            {!isLive || !f1Telemetry
              ? 'SEM TELEMETRIA'
              : f1Telemetry.fuelRemainingLaps < 0.4
              ? 'LIFT & COAST!'
              : 'MARGEM OK'}
          </div>
        </div>

        {/* Bateria ERS + Integridade Aerodinâmica */}
        <div className="px-2.5 py-1.5 rounded-lg stark-card flex flex-col justify-between">
          <div className="flex items-center justify-between text-[9px]">
            <span className="stark-text-muted">ERS ({ersModeText})</span>
            <span className="font-bold stark-text-accent tabular-nums">
              {isLive && f1Telemetry ? `${f1Telemetry.ersBatteryPct}%` : '--%'}
            </span>
          </div>
          <div className="stark-meter-track my-0.5">
            <div
              className={
                isLive && f1Telemetry && f1Telemetry.ersBatteryPct <= 15
                  ? 'stark-meter-fill-crit'
                  : 'stark-meter-fill-accent'
              }
              style={{
                width:
                  isLive && f1Telemetry
                    ? `${Math.min(100, Math.max(0, f1Telemetry.ersBatteryPct))}%`
                    : '0%',
              }}
            />
          </div>
          <div
            className={`text-[9px] font-bold truncate ${
              !isLive
                ? 'stark-text-dim'
                : maxWingDmg >= 25
                ? 'text-red-400'
                : maxWingDmg > 0
                ? 'stark-text-accent'
                : 'text-emerald-400'
            }`}
          >
            {!isLive || !f1Telemetry
              ? 'AGUARDANDO SINAL UDP'
              : maxWingDmg > 0
              ? `DANO ASA E:${f1Telemetry.frontLeftWingDamage}% D:${f1Telemetry.frontRightWingDamage}% T:${f1Telemetry.rearWingDamage}%`
              : 'AERODINÂMICA 100% OK'}
          </div>
        </div>
      </div>

      {/* LIVE TRACK MAP REAL DO CIRCUITO (FASE F1.4-C1 — F1 25 UDP 2026 — 24 CARROS) */}
      <F1TrackMapPanel
        trackMap={trackMap}
        f1Telemetry={f1Telemetry}
        hudTheme={hudTheme}
        ecoMode={ecoMode}
      />
    </div>
  );
};

