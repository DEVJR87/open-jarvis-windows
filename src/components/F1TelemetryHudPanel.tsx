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

const DEFAULT_FALLBACK_F1_TELEMETRY: F1ClientTelemetryData = {
  active: false,
  position: 1,
  currentLap: 1,
  speedKmh: 0,
  gear: 1,
  engineRpm: 0,
  drsActive: false,
  drsAllowed: false,
  gapToCarAheadSec: 0,
  visualTyreCompound: 'SOFT',
  visualTyreLabelPt: 'Macio',
  tyresAgeLaps: 0,
  tyresWear: { rl: 0, rr: 0, fl: 0, fr: 0 },
  maxTyreWear: 0,
  mostWornTyreLabelPt: 'dianteiro esquerdo',
  tyresSurfaceTempC: { rl: 85, rr: 85, fl: 88, fr: 88 },
  tyresInnerTempC: { rl: 92, rr: 92, fl: 95, fr: 95 },
  fuelInTankKg: 15.0,
  fuelRemainingLaps: 1.5,
  fuelMix: 1,
  ersBatteryPct: 100,
  ersDeployMode: 1,
  frontLeftWingDamage: 0,
  frontRightWingDamage: 0,
  rearWingDamage: 0,
  floorDamage: 0,
  alertsEnabled: true,
};

export const F1TelemetryHudPanel: React.FC<F1TelemetryHudPanelProps> = ({
  f1Telemetry,
  f1HudPinned,
}) => {
  if (!f1Telemetry?.active && !f1HudPinned) {
    return null;
  }

  const f1 = f1Telemetry || DEFAULT_FALLBACK_F1_TELEMETRY;

  const compoundBadgeStyle =
    f1.visualTyreCompound === 'SOFT'
      ? 'border-red-500 text-red-400 bg-red-500/15'
      : f1.visualTyreCompound === 'MEDIUM'
      ? 'border-yellow-400 text-yellow-300 bg-yellow-400/15'
      : f1.visualTyreCompound === 'HARD'
      ? 'border-slate-200 text-white bg-white/15'
      : f1.visualTyreCompound === 'INTER'
      ? 'border-emerald-400 text-emerald-300 bg-emerald-500/15'
      : 'border-sky-400 text-sky-300 bg-sky-500/15';

  const wearColor = (w: number) =>
    w >= 70
      ? 'text-red-400 border-red-500/50 bg-red-500/15'
      : w >= 50
      ? 'text-[#ff9900] border-[#ff9900]/50 bg-[#ff9900]/15'
      : 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';

  const ersModeLabels = ['OFF', 'MÉDIO', 'HOTLAP', 'OVERTAKE'];
  const ersModeText = ersModeLabels[f1.ersDeployMode] || 'MÉDIO';
  const maxWingDmg = Math.max(
    f1.frontLeftWingDamage,
    f1.frontRightWingDamage,
    f1.rearWingDamage,
    f1.floorDamage
  );

  return (
    <div className="w-full max-w-xl mb-2 px-3.5 py-2.5 rounded-lg hud-panel border border-[#00f3ff]/35 space-y-2 animate-in fade-in duration-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#00f3ff]/20 pb-1.5 font-mono text-[10px]">
        <div className="flex items-center gap-2">
          <span
            className={`w-2 h-2 rounded-full ${
              f1.active ? 'bg-emerald-400 animate-pulse' : 'bg-[#ff9900]'
            }`}
          />
          <span className="font-bold tracking-wider text-[#00f3ff]">
            ENGENHEIRO DE PISTA F1 25 // UDP 20777
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[#00f3ff]/15 text-cyan-100 font-bold">
            P{f1.position || '-'} · VOLTA {f1.currentLap || 0}
          </span>
          {f1.gapToCarAheadSec > 0 && (
            <span className="text-cyan-300">
              GAP +{f1.gapToCarAheadSec.toFixed(1)}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className={`px-1.5 py-0.5 rounded border font-bold ${
              f1.drsActive
                ? 'border-emerald-400 bg-emerald-500/25 text-emerald-300'
                : f1.drsAllowed
                ? 'border-[#ff9900] bg-[#ff9900]/20 text-[#ff9900]'
                : 'border-cyan-800 text-cyan-500'
            }`}
          >
            {f1.drsActive
              ? 'DRS ON'
              : f1.drsAllowed
              ? 'DRS PRONTO'
              : 'DRS OFF'}
          </span>
          <span
            className={`px-2 py-0.5 rounded border font-bold ${compoundBadgeStyle}`}
          >
            {f1.visualTyreCompound} ({f1.visualTyreLabelPt.toUpperCase()} ·{' '}
            {f1.tyresAgeLaps}V)
          </span>
        </div>
      </div>

      {/* Grid de 4 Pneus + Combustível + Bateria ERS + Danos */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px]">
        {/* Desgaste dos 4 Pneus */}
        <div className="col-span-2 grid grid-cols-4 gap-1.5">
          {[
            {
              code: 'FL',
              wear: f1.tyresWear.fl,
              temp: f1.tyresInnerTempC.fl,
            },
            {
              code: 'FR',
              wear: f1.tyresWear.fr,
              temp: f1.tyresInnerTempC.fr,
            },
            {
              code: 'RL',
              wear: f1.tyresWear.rl,
              temp: f1.tyresInnerTempC.rl,
            },
            {
              code: 'RR',
              wear: f1.tyresWear.rr,
              temp: f1.tyresInnerTempC.rr,
            },
          ].map((tyre) => (
            <div
              key={tyre.code}
              className={`px-2 py-1 rounded border text-center ${wearColor(
                tyre.wear
              )}`}
            >
              <div className="text-[9px] opacity-80 font-bold">
                PNEU {tyre.code}
              </div>
              <div className="text-xs font-extrabold tabular-nums">
                {tyre.wear}%
              </div>
              <div className="text-[9px] opacity-75 tabular-nums">
                {tyre.temp}°C
              </div>
            </div>
          ))}
        </div>

        {/* Combustível Restante em Voltas */}
        <div
          className={`px-2.5 py-1 rounded border flex flex-col justify-between ${
            f1.fuelRemainingLaps < 0.4
              ? 'border-red-500/60 bg-red-500/15 text-red-300'
              : 'border-[#00f3ff]/25 bg-[#020813]/80 text-cyan-100'
          }`}
        >
          <div className="flex items-center justify-between text-[9px] text-cyan-400/80">
            <span>COMBUSTÍVEL</span>
            <span>{f1.fuelInTankKg.toFixed(1)}kg</span>
          </div>
          <div className="text-xs font-extrabold tabular-nums">
            {f1.fuelRemainingLaps >= 0 ? '+' : ''}
            {f1.fuelRemainingLaps.toFixed(2)} VOLTAS
          </div>
          <div className="text-[9px] opacity-75">
            {f1.fuelRemainingLaps < 0.4 ? 'LIFT & COAST!' : 'MARGEM OK'}
          </div>
        </div>

        {/* Bateria ERS + Danos de Asa */}
        <div className="px-2.5 py-1 rounded border border-[#00f3ff]/25 bg-[#020813]/80 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[9px]">
            <span className="text-cyan-400/80">ERS ({ersModeText})</span>
            <span className="font-bold text-[#ff9900] tabular-nums">
              {f1.ersBatteryPct}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-cyan-950 overflow-hidden my-0.5">
            <div
              className={`h-full transition-all duration-200 ${
                f1.ersBatteryPct <= 15 ? 'bg-red-500' : 'bg-[#ff9900]'
              }`}
              style={{ width: `${f1.ersBatteryPct}%` }}
            />
          </div>
          <div
            className={`text-[9px] font-bold truncate ${
              maxWingDmg >= 25
                ? 'text-red-400'
                : maxWingDmg > 0
                ? 'text-[#ff9900]'
                : 'text-emerald-400'
            }`}
          >
            {maxWingDmg > 0
              ? `DANO ASA E:${f1.frontLeftWingDamage}% D:${f1.frontRightWingDamage}% T:${f1.rearWingDamage}%`
              : 'AERODINÂMICA 100% OK'}
          </div>
        </div>
      </div>
    </div>
  );
};
