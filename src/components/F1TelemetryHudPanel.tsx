import React from 'react';

export interface F1ClientTelemetryData {
  active: boolean;
  position: number;
  currentLap: number;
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
}

interface F1TelemetryHudPanelProps {
  f1Telemetry: F1ClientTelemetryData | null;
  f1HudPinned: boolean;
}

export const F1TelemetryHudPanel: React.FC<F1TelemetryHudPanelProps> = ({
  f1Telemetry,
  f1HudPinned,
}) => {
  const isLive = Boolean(f1Telemetry?.active);

  if (!isLive && !f1HudPinned) {
    return null;
  }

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
    </div>
  );
};

