import React, { useEffect, useRef } from 'react';
import { VoiceEngineState } from '../types/jarvisPtBr';

interface StarkAudioReactorCanvasProps {
  voiceState: VoiceEngineState;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  micActive: boolean;
  realTtsAudioActive?: boolean;
  ecoMode: boolean;
  stealthMode?: boolean;
  onVolumeChange?: (dbLevel: number) => void;
  onClickCore: () => void;
}

interface OrbitalParticle {
  angle: number;
  radius: number;
  speed: number;
  size: number;
  alpha: number;
}

export const StarkAudioReactorCanvas: React.FC<StarkAudioReactorCanvasProps> = ({
  voiceState,
  analyserRef,
  micActive,
  realTtsAudioActive = false,
  ecoMode,
  stealthMode = false,
  onVolumeChange,
  onClickCore,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const voiceStateRef = useRef<VoiceEngineState>(voiceState);
  const micActiveRef = useRef<boolean>(micActive);
  const realTtsAudioActiveRef = useRef<boolean>(realTtsAudioActive);
  const ecoModeRef = useRef<boolean>(ecoMode);
  const onVolumeChangeRef = useRef<((dbLevel: number) => void) | undefined>(
    onVolumeChange
  );

  voiceStateRef.current = voiceState;
  micActiveRef.current = micActive;
  realTtsAudioActiveRef.current = realTtsAudioActive;
  ecoModeRef.current = ecoMode;
  onVolumeChangeRef.current = onVolumeChange;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let animationFrameId = 0;
    let tick = 0;
    let lastFrameTime = 0;
    let lastReportedAmp = -1;

    // Cache de dimensões via ResizeObserver (evita getBoundingClientRect a cada frame / Reflow)
    let cssWidth = canvas.clientWidth || 460;
    let cssHeight = canvas.clientHeight || 460;
    const updateCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      cssWidth = canvas.clientWidth || 460;
      cssHeight = canvas.clientHeight || 460;
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
    };
    updateCanvasSize();

    const resizeObserver = new ResizeObserver(() => {
      updateCanvasSize();
    });
    resizeObserver.observe(canvas);

    const particles: OrbitalParticle[] = Array.from({ length: 28 }, (_, i) => ({
      angle: (i / 28) * Math.PI * 2,
      radius: 75 + (i % 4) * 32,
      speed: (i % 2 === 0 ? 1 : -1) * (0.004 + (i % 3) * 0.002),
      size: 1.4 + (i % 2) * 0.9,
      alpha: 0.42 + (i % 4) * 0.12,
    }));

    const freqBuffer = new Uint8Array(128);
    const timeBuffer = new Uint8Array(128);

    const render = (nowMs: number) => {
      animationFrameId = requestAnimationFrame(render);

      // Pausa total de GPU/CPU quando a janela está minimizada ou em segundo plano
      if (document.hidden) {
        return;
      }

      const state = voiceStateRef.current;
      const isEco = ecoModeRef.current;
      const isRealTts = realTtsAudioActiveRef.current;

      // Em 60fps sempre que o J.A.R.V.I.S. estiver falando (ElevenLabs real) ou ouvindo
      const targetIntervalMs =
        state === 'speaking' || isRealTts || (state === 'listening' && !isEco)
          ? 16
          : isEco
          ? 50
          : 33;

      if (nowMs - lastFrameTime < targetIntervalMs) {
        return;
      }
      lastFrameTime = nowMs;
      tick += 1;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      ctx.save();
      ctx.scale(dpr, dpr);

      const width = cssWidth;
      const height = cssHeight;
      const cx = width / 2;
      const cy = height / 2;
      const baseScale = Math.min(width, height) / 480;

      ctx.clearRect(0, 0, width, height);

      const analyser = analyserRef.current;
      let avgEnergy = 0;

      // 1. Leitura REAL do AnalyserNode:
      // Funciona tanto quando a voz real da ElevenLabs está tocando (isRealTts === true)
      // quanto quando o microfone do usuário está ativo!
      if (
        analyser &&
        (isRealTts || (micActiveRef.current && state !== 'speaking'))
      ) {
        analyser.getByteFrequencyData(freqBuffer);
        analyser.getByteTimeDomainData(timeBuffer);
        let sum = 0;
        for (let i = 0; i < 64; i++) {
          sum += freqBuffer[i];
        }
        avgEnergy = sum / (64 * 255);
      } else if (state === 'speaking') {
        // Fallback harmônico apenas quando usando window.speechSynthesis (sem chave ElevenLabs)
        for (let i = 0; i < 64; i++) {
          const wave1 = Math.sin(tick * 0.22 + i * 0.35) * 0.5 + 0.5;
          const wave2 = Math.cos(tick * 0.14 - i * 0.22) * 0.5 + 0.5;
          const envelope = Math.sin(tick * 0.09) * 0.35 + 0.65;
          freqBuffer[i] = Math.min(
            255,
            Math.floor((wave1 * 155 + wave2 * 100) * envelope)
          );
          timeBuffer[i] = Math.floor(
            128 + Math.sin(tick * 0.28 + i * 0.25) * 48 * envelope
          );
        }
        avgEnergy = 0.45 + Math.sin(tick * 0.21) * 0.24;
      } else if (state === 'processing' || state === 'critical') {
        for (let i = 0; i < 64; i++) {
          freqBuffer[i] = Math.floor(80 + Math.sin(tick * 0.26 + i * 0.4) * 70);
          timeBuffer[i] = Math.floor(
            128 + Math.cos(tick * 0.24 + i * 0.3) * 28
          );
        }
        avgEnergy = 0.34;
      } else {
        for (let i = 0; i < 64; i++) {
          freqBuffer[i] = Math.floor(18 + Math.sin(tick * 0.06 + i * 0.2) * 12);
          timeBuffer[i] = 128 + Math.sin(tick * 0.07 + i * 0.15) * 5;
        }
        avgEnergy = 0.06;
      }

      if (onVolumeChangeRef.current && tick % 6 === 0) {
        const roundedAmp = Math.round(avgEnergy * 100);
        if (roundedAmp !== lastReportedAmp) {
          lastReportedAmp = roundedAmp;
          onVolumeChangeRef.current(roundedAmp);
        }
      }

      const isStarkGold =
        state === 'speaking' || state === 'critical' || state === 'processing';
      const primaryHex = isStarkGold
        ? '#ff9900'
        : state === 'listening'
        ? '#00f3ff'
        : '#00d9ff';
      const secondaryHex = isStarkGold
        ? '#ffdd55'
        : state === 'listening'
        ? '#00ffaa'
        : '#0077ff';
      const glowRgba = isStarkGold
        ? 'rgba(255, 153, 0, '
        : 'rgba(0, 243, 255, ';

      const pulseRadiusOffset = avgEnergy * 42 * baseScale;

      // 1. Halo Radial Profundo Reativo
      const radialGrad = ctx.createRadialGradient(
        cx,
        cy,
        15 * baseScale,
        cx,
        cy,
        215 * baseScale + pulseRadiusOffset
      );
      radialGrad.addColorStop(0, `${glowRgba}${0.25 + avgEnergy * 0.35})`);
      radialGrad.addColorStop(0.55, `${glowRgba}${0.07 + avgEnergy * 0.14})`);
      radialGrad.addColorStop(1, 'rgba(2, 6, 13, 0)');
      ctx.fillStyle = radialGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, 220 * baseScale + pulseRadiusOffset, 0, Math.PI * 2);
      ctx.fill();

      // 2. Anel Externo de Calibração (360 graus)
      const outerR = 196 * baseScale + pulseRadiusOffset * 0.25;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tick * 0.004);
      ctx.strokeStyle = `${glowRgba}0.3)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.stroke();

      for (let deg = 0; deg < 360; deg += 10) {
        const rad = (deg * Math.PI) / 180;
        const isMajor = deg % 30 === 0;
        const innerTick = outerR - (isMajor ? 11 : 4.5) * baseScale;
        ctx.strokeStyle = isMajor ? primaryHex : `${glowRgba}0.35)`;
        ctx.lineWidth = isMajor ? 1.6 : 0.8;
        ctx.beginPath();
        ctx.moveTo(Math.cos(rad) * innerTick, Math.sin(rad) * innerTick);
        ctx.lineTo(Math.cos(rad) * outerR, Math.sin(rad) * outerR);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Segundo Anel Segmentado (Anti-horário, acelera com a energia da voz)
      const ring2R = 170 * baseScale + pulseRadiusOffset * 0.45;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-tick * (0.01 + avgEnergy * 0.025));
      ctx.strokeStyle = primaryHex;
      ctx.lineWidth = 3.2 * baseScale;
      const segments = [
        [0, 0.85],
        [1.1, 1.9],
        [2.25, 3.1],
        [3.4, 4.25],
        [4.6, 5.8],
      ];
      segments.forEach(([start, end]) => {
        ctx.beginPath();
        ctx.arc(0, 0, ring2R, start, end);
        ctx.stroke();
      });
      ctx.restore();

      // 4. Terceiro Anel Tracejado (Horário)
      const ring3R = 148 * baseScale + pulseRadiusOffset * 0.6;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tick * (0.014 + avgEnergy * 0.028));
      ctx.strokeStyle = secondaryHex;
      ctx.lineWidth = 2 * baseScale;
      ctx.setLineDash([
        14 * baseScale,
        8 * baseScale,
        4 * baseScale,
        8 * baseScale,
      ]);
      ctx.beginPath();
      ctx.arc(0, 0, ring3R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // 5. Espectro de Ondas Circular FFT (48 Barras de Frequência Reativas à Voz Real)
      const fftBaseR = 102 * baseScale + pulseRadiusOffset * 0.45;
      const numBars = 48;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-Math.PI / 2);
      for (let i = 0; i < numBars; i++) {
        const angle = (i / numBars) * Math.PI * 2;
        const val = freqBuffer[i] / 255;
        const barLen = (6 + val * 48) * baseScale;

        const x1 = Math.cos(angle) * fftBaseR;
        const y1 = Math.sin(angle) * fftBaseR;
        const x2 = Math.cos(angle) * (fftBaseR + barLen);
        const y2 = Math.sin(angle) * (fftBaseR + barLen);

        ctx.strokeStyle = i % 2 === 0 ? primaryHex : secondaryHex;
        ctx.lineWidth = 2.6 * baseScale;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();

      // 6. Onda Osciloscópica Circular Interna (Time-Domain Real da Voz)
      const waveBaseR = 66 * baseScale;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      for (let i = 0; i < 48; i++) {
        const angle = (i / 48) * Math.PI * 2;
        const deviation = ((timeBuffer[i] - 128) / 128) * 22 * baseScale;
        const r = waveBaseR + deviation;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = primaryHex;
      ctx.lineWidth = 2.2 * baseScale;
      ctx.stroke();
      ctx.fillStyle = `${glowRgba}${0.14 + avgEnergy * 0.28})`;
      ctx.fill();
      ctx.restore();

      // 7. Partículas Orbitais Leves
      particles.forEach((p) => {
        p.angle += p.speed * (1 + avgEnergy * 2.5);
        const pr = p.radius * baseScale + pulseRadiusOffset * 0.25;
        const px = cx + Math.cos(p.angle) * pr;
        const py = cy + Math.sin(p.angle) * pr;
        ctx.fillStyle = `${glowRgba}${p.alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, p.size * baseScale, 0, Math.PI * 2);
        ctx.fill();
      });

      // 8. Tipografia Tática Central
      ctx.fillStyle = primaryHex;
      ctx.font = `700 ${Math.round(15 * baseScale)}px Orbitron, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('J.A.R.V.I.S.', cx, cy - 8 * baseScale);

      ctx.fillStyle = '#e0faff';
      ctx.font = `500 ${Math.round(9.5 * baseScale)}px "JetBrains Mono", monospace`;
      const statusText =
        state === 'listening'
          ? 'ESCUTA ATIVA [PT-BR]'
          : state === 'speaking'
          ? isRealTts
            ? 'VOZ NEURAL ELEVENLABS'
            : 'MODULAÇÃO VOCAL'
          : state === 'processing'
          ? 'SINAPSE EM CURSO'
          : 'TOQUE PARA VOZ';
      ctx.fillText(statusText, cx, cy + 11 * baseScale);

      ctx.fillStyle = `${glowRgba}0.75)`;
      ctx.font = `400 ${Math.round(8 * baseScale)}px "JetBrains Mono", monospace`;
      ctx.fillText(
        state === 'listening'
          ? 'DIGA "MOSTRAR HUD" OU DÊ SUA ORDEM'
          : 'STARK OS // NÚCLEO REATIVO',
        cx,
        cy + 25 * baseScale
      );

      ctx.restore();
    };

    animationFrameId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animationFrameId);
      resizeObserver.disconnect();
    };
  }, [analyserRef]);

  return (
    <div className="relative flex items-center justify-center">
      <canvas
        ref={canvasRef}
        onClick={onClickCore}
        className={`cursor-pointer transition-all duration-500 ease-out ${
          stealthMode
            ? 'w-[340px] h-[340px] sm:w-[460px] sm:h-[460px] xl:w-[530px] xl:h-[530px]'
            : 'w-[280px] h-[280px] sm:w-[340px] sm:h-[340px] xl:w-[390px] xl:h-[390px]'
        }`}
        title="Clique na Esfera Central para ativar/alternar o microfone"
      />
    </div>
  );
};
