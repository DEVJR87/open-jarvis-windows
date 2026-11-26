import React, { useEffect, useRef } from 'react';
import { VoiceEngineState } from '../types/jarvisPtBr';

interface StarkAudioReactorCanvasProps {
  voiceState: VoiceEngineState;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  micActive: boolean;
  realTtsAudioActive?: boolean;
  ecoMode: boolean;
  stealthMode?: boolean;
  hudTheme?: 'cyan' | 'gold' | 'crimson' | 'emerald';
  onVolumeChange?: (dbLevel: number) => void;
  onClickCore: () => void;
}

interface SphereNode3D {
  bx: number;
  by: number;
  bz: number;
  bandIdx: number;
  pulsePhase: number;
}

interface OrbitalParticle {
  angle: number;
  radius: number;
  speed: number;
  size: number;
  alpha: number;
  tilt: number;
}

interface ShockwaveRing {
  radius: number;
  alpha: number;
  speed: number;
}

export const StarkAudioReactorCanvas: React.FC<StarkAudioReactorCanvasProps> = ({
  voiceState,
  analyserRef,
  micActive,
  realTtsAudioActive = false,
  ecoMode,
  stealthMode = false,
  hudTheme = 'cyan',
  onVolumeChange,
  onClickCore,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const voiceStateRef = useRef<VoiceEngineState>(voiceState);
  const micActiveRef = useRef<boolean>(micActive);
  const realTtsAudioActiveRef = useRef<boolean>(realTtsAudioActive);
  const ecoModeRef = useRef<boolean>(ecoMode);
  const hudThemeRef = useRef<'cyan' | 'gold' | 'crimson' | 'emerald'>(hudTheme);
  const onVolumeChangeRef = useRef<((dbLevel: number) => void) | undefined>(
    onVolumeChange
  );

  voiceStateRef.current = voiceState;
  micActiveRef.current = micActive;
  realTtsAudioActiveRef.current = realTtsAudioActive;
  ecoModeRef.current = ecoMode;
  hudThemeRef.current = hudTheme;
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
    let smoothedEnergy = 0.06;

    let cssWidth = canvas.clientWidth || 500;
    let cssHeight = canvas.clientHeight || 500;
    const updateCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      cssWidth = canvas.clientWidth || 500;
      cssHeight = canvas.clientHeight || 500;
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
    };
    updateCanvasSize();

    const resizeObserver = new ResizeObserver(() => {
      updateCanvasSize();
    });
    resizeObserver.observe(canvas);

    // 1. Esfera Neural 3D (Distribuição de Fibonacci na superfície esférica)
    const numSphereNodes = 96;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const sphereNodes: SphereNode3D[] = Array.from(
      { length: numSphereNodes },
      (_, i) => {
        const y = 1 - (i / (numSphereNodes - 1)) * 2;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = goldenAngle * i;
        return {
          bx: Math.cos(theta) * r,
          by: y,
          bz: Math.sin(theta) * r,
          bandIdx: i % 48,
          pulsePhase: i * 0.27,
        };
      }
    );

    // 2. Partículas Quânticas em Órbitas 3D
    const particles: OrbitalParticle[] = Array.from({ length: 42 }, (_, i) => ({
      angle: (i / 42) * Math.PI * 2,
      radius: 82 + (i % 5) * 31,
      speed: (i % 2 === 0 ? 1 : -1) * (0.0045 + (i % 4) * 0.0022),
      size: 1.3 + (i % 3) * 0.85,
      alpha: 0.35 + (i % 4) * 0.15,
      tilt: ((i % 5) - 2) * 0.24,
    }));

    // 3. Ondas de Choque Holográficas quando o J.A.R.V.I.S. fala
    const shockwaves: ShockwaveRing[] = [];

    const freqBuffer = new Uint8Array(128);
    const timeBuffer = new Uint8Array(128);

    // Projeção de um anel 3D inclinado no espaço
    const drawTilted3DRing = (
      cx: number,
      cy: number,
      radius: number,
      tiltX: number,
      tiltY: number,
      rotZ: number,
      color: string,
      lineWidth: number,
      dashSegments?: number[],
      arcOnly?: [number, number][]
    ) => {
      const cosX = Math.cos(tiltX);
      const sinX = Math.sin(tiltX);
      const cosY = Math.cos(tiltY);
      const sinY = Math.sin(tiltY);

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      if (dashSegments) ctx.setLineDash(dashSegments);

      const ranges: [number, number][] = arcOnly || [[0, Math.PI * 2]];
      for (const [startA, endA] of ranges) {
        ctx.beginPath();
        const steps = 64;
        for (let s = 0; s <= steps; s++) {
          const a = startA + (s / steps) * (endA - startA) + rotZ;
          const x0 = Math.cos(a) * radius;
          const y0 = Math.sin(a) * radius;

          // Rotação 3D (X depois Y)
          const y1 = y0 * cosX;
          const z1 = y0 * sinX;
          const x2 = x0 * cosY + z1 * sinY;
          const z2 = -x0 * sinY + z1 * cosY;

          const fov = 520;
          const scale = fov / (fov + z2);
          const px = cx + x2 * scale;
          const py = cy + y1 * scale;

          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    const render = (nowMs: number) => {
      animationFrameId = requestAnimationFrame(render);

      if (document.hidden) {
        return;
      }

      const state = voiceStateRef.current;
      const isEco = ecoModeRef.current;
      const isRealTts = realTtsAudioActiveRef.current;

      // No modo ECO GPU, quando o microfone está em escuta mas o ambiente está em silêncio (smoothedEnergy < 0.08),
      // mantém o Canvas em ~24 FPS (42ms) com 0% de peso na GPU durante o F1 25, e sobe instantaneamente para 60 FPS (16ms) ao detectar voz!
      const isVoiceOrActionActive =
        state === 'speaking' ||
        isRealTts ||
        state === 'processing' ||
        state === 'critical' ||
        smoothedEnergy >= 0.08;
      const targetIntervalMs = !isEco || isVoiceOrActionActive ? 16 : 42;

      if (nowMs - lastFrameTime < targetIntervalMs) {
        return;
      }
      lastFrameTime = nowMs;
      tick += 1;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      ctx.save();
      ctx.scale(dpr, dpr);

      const width = cssWidth;
      const height = cssHeight;
      const cx = width / 2;
      const cy = height / 2;
      const baseScale = Math.min(width, height) / 500;

      ctx.clearRect(0, 0, width, height);

      const analyser = analyserRef.current;
      let rawEnergy = 0;

      // 1. Leitura de Áudio Real (ElevenLabs ou Microfone)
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
        rawEnergy = sum / (64 * 255);
      } else if (state === 'speaking') {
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
        rawEnergy = 0.46 + Math.sin(tick * 0.21) * 0.24;
      } else if (state === 'processing') {
        // Assinatura Sináptica Centrípeta: onda dupla em hélice contínua (pensamento neural Gemini)
        for (let i = 0; i < 64; i++) {
          const helixA = Math.sin(tick * 0.34 - i * 0.29) * 0.5 + 0.5;
          const helixB = Math.cos(tick * 0.26 + i * 0.19) * 0.5 + 0.5;
          freqBuffer[i] = Math.floor(55 + (helixA * 95 + helixB * 45));
          timeBuffer[i] = Math.floor(
            128 + Math.sin(tick * 0.32 - i * 0.4) * 24
          );
        }
        rawEnergy = 0.28 + Math.sin(tick * 0.18) * 0.06;
      } else if (state === 'critical') {
        // Assinatura de Alerta Tático / Confirmação M01: batimento duplo de alta prioridade
        const alertBeat =
          Math.pow(Math.max(0, Math.sin(tick * 0.19)), 2) * 0.65 + 0.35;
        for (let i = 0; i < 64; i++) {
          const sectorGate = i % 8 < 5 ? 1 : 0.45;
          freqBuffer[i] = Math.floor((85 + alertBeat * 135) * sectorGate);
          timeBuffer[i] = Math.floor(
            128 + Math.cos(tick * 0.36 + (i % 8) * 0.7) * 38 * alertBeat
          );
        }
        rawEnergy = 0.34 + alertBeat * 0.22;
      } else {
        for (let i = 0; i < 64; i++) {
          freqBuffer[i] = Math.floor(20 + Math.sin(tick * 0.05 + i * 0.2) * 14);
          timeBuffer[i] = 128 + Math.sin(tick * 0.06 + i * 0.15) * 5;
        }
        rawEnergy = 0.06 + Math.sin(tick * 0.04) * 0.02;
      }

      smoothedEnergy += (rawEnergy - smoothedEnergy) * 0.28;
      const avgEnergy = smoothedEnergy;

      if (onVolumeChangeRef.current && tick % 6 === 0) {
        const roundedAmp = Math.round(avgEnergy * 100);
        if (roundedAmp !== lastReportedAmp) {
          lastReportedAmp = roundedAmp;
          onVolumeChangeRef.current(roundedAmp);
        }
      }

      // Paleta Cinematográfica Stark OS V1-A com 5 estados distintos por tema
      const activeTheme = hudThemeRef.current;

      const themePalettes = {
        cyan: {
          idle: {
            primary: '#00d9ff',
            secondary: '#0077ff',
            core: '#e0faff',
            glow: 'rgba(0, 217, 255, ',
            secGlow: 'rgba(0, 119, 255, ',
          },
          listening: {
            primary: '#00f3ff',
            secondary: '#55ffcc',
            core: '#f0ffff',
            glow: 'rgba(0, 243, 255, ',
            secGlow: 'rgba(85, 255, 204, ',
          },
          processing: {
            primary: '#38bdf8',
            secondary: '#818cf8',
            core: '#eef2ff',
            glow: 'rgba(99, 102, 241, ',
            secGlow: 'rgba(56, 189, 248, ',
          },
          speak: {
            primary: '#ff9900',
            secondary: '#ffe066',
            core: '#fff2cc',
            glow: 'rgba(255, 153, 0, ',
            secGlow: 'rgba(255, 224, 102, ',
          },
          critical: {
            primary: '#ff3b3b',
            secondary: '#ff9900',
            core: '#ffe4e6',
            glow: 'rgba(255, 59, 59, ',
            secGlow: 'rgba(255, 153, 0, ',
          },
        },
        gold: {
          idle: {
            primary: '#f59e0b',
            secondary: '#d97706',
            core: '#fffbeb',
            glow: 'rgba(245, 158, 11, ',
            secGlow: 'rgba(217, 119, 6, ',
          },
          listening: {
            primary: '#fbbf24',
            secondary: '#fde68a',
            core: '#ffffff',
            glow: 'rgba(251, 191, 36, ',
            secGlow: 'rgba(253, 230, 138, ',
          },
          processing: {
            primary: '#38bdf8',
            secondary: '#fbbf24',
            core: '#f0f9ff',
            glow: 'rgba(56, 189, 248, ',
            secGlow: 'rgba(251, 191, 36, ',
          },
          speak: {
            primary: '#00e5ff',
            secondary: '#7dd3fc',
            core: '#e0faff',
            glow: 'rgba(0, 229, 255, ',
            secGlow: 'rgba(125, 211, 252, ',
          },
          critical: {
            primary: '#ff3b3b',
            secondary: '#fbbf24',
            core: '#ffe4e6',
            glow: 'rgba(255, 59, 59, ',
            secGlow: 'rgba(251, 191, 36, ',
          },
        },
        crimson: {
          idle: {
            primary: '#ef4444',
            secondary: '#b91c1c',
            core: '#fef2f2',
            glow: 'rgba(239, 68, 68, ',
            secGlow: 'rgba(185, 28, 28, ',
          },
          listening: {
            primary: '#ff4d4d',
            secondary: '#fca5a5',
            core: '#fff5f5',
            glow: 'rgba(255, 77, 77, ',
            secGlow: 'rgba(252, 165, 165, ',
          },
          processing: {
            primary: '#fb923c',
            secondary: '#f43f5e',
            core: '#fff7ed',
            glow: 'rgba(251, 146, 60, ',
            secGlow: 'rgba(244, 63, 94, ',
          },
          speak: {
            primary: '#fbbf24',
            secondary: '#fde68a',
            core: '#fffbeb',
            glow: 'rgba(251, 191, 36, ',
            secGlow: 'rgba(253, 230, 138, ',
          },
          critical: {
            primary: '#ff2a2a',
            secondary: '#fbbf24',
            core: '#ffffff',
            glow: 'rgba(255, 42, 42, ',
            secGlow: 'rgba(251, 191, 36, ',
          },
        },
        emerald: {
          idle: {
            primary: '#10b981',
            secondary: '#059669',
            core: '#ecfdf5',
            glow: 'rgba(16, 185, 129, ',
            secGlow: 'rgba(5, 150, 105, ',
          },
          listening: {
            primary: '#34d399',
            secondary: '#a7f3d0',
            core: '#f0fdf4',
            glow: 'rgba(52, 211, 153, ',
            secGlow: 'rgba(167, 243, 208, ',
          },
          processing: {
            primary: '#2dd4bf',
            secondary: '#38bdf8',
            core: '#f0fdfa',
            glow: 'rgba(45, 212, 191, ',
            secGlow: 'rgba(56, 189, 248, ',
          },
          speak: {
            primary: '#38bdf8',
            secondary: '#7dd3fc',
            core: '#f0f9ff',
            glow: 'rgba(56, 189, 248, ',
            secGlow: 'rgba(125, 211, 252, ',
          },
          critical: {
            primary: '#ff3b3b',
            secondary: '#ff9900',
            core: '#ffe4e6',
            glow: 'rgba(255, 59, 59, ',
            secGlow: 'rgba(255, 153, 0, ',
          },
        },
      } as const;

      const pal = themePalettes[activeTheme] || themePalettes.cyan;
      const statePalette =
        state === 'speaking'
          ? pal.speak
          : state === 'critical'
          ? pal.critical
          : state === 'processing'
          ? pal.processing
          : state === 'listening'
          ? pal.listening
          : pal.idle;

      const primaryHex = statePalette.primary;
      const secondaryHex = statePalette.secondary;
      const coreHex = statePalette.core;
      const glowRgba = statePalette.glow;
      const secondaryRgba = statePalette.secGlow;

      const pulseRadiusOffset = avgEnergy * 48 * baseScale;

      // Dispara ondas de choque sutis quando a voz do J.A.R.V.I.S. atinge picos ou em alerta crítico
      if (
        (state === 'speaking' || state === 'critical' || avgEnergy > 0.28) &&
        tick % 14 === 0 &&
        shockwaves.length < 4
      ) {
        shockwaves.push({
          radius: 75 * baseScale,
          alpha: 0.45 + avgEnergy * 0.3,
          speed: (2.2 + avgEnergy * 2.5) * baseScale,
        });
      }

      // 1. Halo Volumétrico Profundo (Multi-Stop Bloom)
      const radialGrad = ctx.createRadialGradient(
        cx,
        cy,
        8 * baseScale,
        cx,
        cy,
        235 * baseScale + pulseRadiusOffset
      );
      radialGrad.addColorStop(0, `${glowRgba}${0.38 + avgEnergy * 0.38})`);
      radialGrad.addColorStop(0.28, `${glowRgba}${0.16 + avgEnergy * 0.22})`);
      radialGrad.addColorStop(0.62, `${secondaryRgba}${0.06 + avgEnergy * 0.1})`);
      radialGrad.addColorStop(1, 'rgba(2, 6, 13, 0)');
      ctx.fillStyle = radialGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, 240 * baseScale + pulseRadiusOffset, 0, Math.PI * 2);
      ctx.fill();

      // 2. Ondas de Choque Sonoras em Expansão
      for (let i = shockwaves.length - 1; i >= 0; i--) {
        const sw = shockwaves[i];
        sw.radius += sw.speed;
        sw.alpha *= 0.955;
        if (sw.alpha < 0.02 || sw.radius > 235 * baseScale) {
          shockwaves.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `${glowRgba}${sw.alpha})`;
        ctx.lineWidth = 1.5 * baseScale;
        ctx.beginPath();
        ctx.arc(cx, cy, sw.radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 3. Anel Azimutal Externo de Precisão (360° + Marcadores Cardinais)
      const outerR = 210 * baseScale + pulseRadiusOffset * 0.22;
      const azimuthSpeed =
        state === 'processing'
          ? -0.008
          : state === 'listening'
          ? 0.0045
          : 0.003;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tick * azimuthSpeed);
      ctx.strokeStyle = `${glowRgba}0.24)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.stroke();

      for (let deg = 0; deg < 360; deg += 6) {
        const rad = (deg * Math.PI) / 180;
        const isCardinal = deg % 90 === 0;
        const isMajor = deg % 30 === 0;
        const tickLen = isCardinal ? 14 : isMajor ? 9 : 3.5;
        const innerTick = outerR - tickLen * baseScale;
        ctx.strokeStyle = isCardinal
          ? secondaryHex
          : isMajor
          ? primaryHex
          : `${glowRgba}0.32)`;
        ctx.lineWidth = isCardinal ? 2 : isMajor ? 1.4 : 0.75;
        ctx.beginPath();
        ctx.moveTo(Math.cos(rad) * innerTick, Math.sin(rad) * innerTick);
        ctx.lineTo(Math.cos(rad) * outerR, Math.sin(rad) * outerR);
        ctx.stroke();
      }
      ctx.restore();

      // 3.5. Camadas Táticas Holográficas Específicas por Estado (V1-A)
      if (state === 'listening') {
        // Mira de Escuta Ativa: 4 colchetes cardinais de bloqueio vocal
        const lockR = (196 - Math.sin(tick * 0.08) * 3) * baseScale + pulseRadiusOffset * 0.25;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.strokeStyle = secondaryHex;
        ctx.lineWidth = 2.2 * baseScale;
        for (let q = 0; q < 4; q++) {
          const baseA = (q * Math.PI) / 2;
          ctx.beginPath();
          ctx.arc(0, 0, lockR, baseA - 0.16, baseA + 0.16);
          ctx.stroke();
        }
        ctx.restore();
      } else if (state === 'processing') {
        // Scanner Sináptico Gemini: arcos duplos de convergência neural em alta velocidade
        const scanR = 132 * baseScale;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tick * 0.055);
        ctx.strokeStyle = primaryHex;
        ctx.lineWidth = 2.4 * baseScale;
        for (let s = 0; s < 3; s++) {
          const a0 = (s * (Math.PI * 2)) / 3;
          ctx.beginPath();
          ctx.arc(0, 0, scanR, a0, a0 + 0.62);
          ctx.stroke();
        }
        ctx.rotate(-tick * 0.095);
        ctx.strokeStyle = secondaryHex;
        ctx.lineWidth = 1.6 * baseScale;
        for (let s = 0; s < 2; s++) {
          const a0 = s * Math.PI;
          ctx.beginPath();
          ctx.arc(0, 0, scanR - 10 * baseScale, a0, a0 + 0.85);
          ctx.stroke();
        }
        ctx.restore();
      } else if (state === 'critical') {
        // Retícula de Bloqueio de Segurança (2 Passos M01 / Alerta Crítico)
        const hazardPulse = 0.55 + Math.sin(tick * 0.22) * 0.4;
        const hazardR = 198 * baseScale;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = `${glowRgba}${hazardPulse})`;
        ctx.lineWidth = 3 * baseScale;
        for (let h = 0; h < 4; h++) {
          const a0 = (h * Math.PI) / 2;
          ctx.beginPath();
          ctx.arc(0, 0, hazardR, a0 - 0.24, a0 + 0.24);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4. Anéis Giroscópicos 3D Inclinados (Efeito Homem de Ferro / Stark Hologram)
      const stateGyroMultiplier =
        state === 'processing'
          ? 1.75
          : state === 'speaking'
          ? 1.25
          : state === 'critical'
          ? 1.4
          : state === 'listening'
          ? 1.05
          : 0.85;
      const gyroSpeed = (1 + avgEnergy * 2.2) * stateGyroMultiplier;
      drawTilted3DRing(
        cx,
        cy,
        186 * baseScale + pulseRadiusOffset * 0.35,
        Math.sin(tick * 0.011) * 0.65,
        Math.cos(tick * 0.009) * 0.55,
        tick * 0.012 * gyroSpeed,
        primaryHex,
        2.6 * baseScale,
        undefined,
        [
          [0, 1.15],
          [1.55, 2.75],
          [3.15, 4.35],
          [4.75, 5.9],
        ]
      );

      drawTilted3DRing(
        cx,
        cy,
        166 * baseScale + pulseRadiusOffset * 0.45,
        Math.cos(tick * 0.013) * 0.72,
        -Math.sin(tick * 0.01) * 0.62,
        -tick * 0.015 * gyroSpeed,
        secondaryHex,
        1.8 * baseScale,
        [10 * baseScale, 6 * baseScale, 3 * baseScale, 6 * baseScale]
      );

      drawTilted3DRing(
        cx,
        cy,
        146 * baseScale + pulseRadiusOffset * 0.5,
        0.48 + Math.sin(tick * 0.008) * 0.3,
        -0.52 + Math.cos(tick * 0.012) * 0.3,
        tick * 0.018 * gyroSpeed,
        `${glowRgba}0.65)`,
        1.4 * baseScale,
        undefined,
        [
          [0.2, 2.2],
          [3.3, 5.4],
        ]
      );

      // 5. Espectro de Frequência Radial Duplo (64 Canais Reativos à Voz da ElevenLabs)
      const fftBaseR = 114 * baseScale + pulseRadiusOffset * 0.4;
      const numBars = 64;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(
        -Math.PI / 2 +
          tick * (state === 'processing' ? -0.006 : 0.002)
      );
      for (let i = 0; i < numBars; i++) {
        const angle = (i / numBars) * Math.PI * 2;
        const val = freqBuffer[i] / 255;
        const barLen = (4 + Math.pow(val, 1.15) * 52) * baseScale;
        const innerLen = (2 + val * 14) * baseScale;

        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);

        // Barra externa
        ctx.strokeStyle = i % 2 === 0 ? primaryHex : secondaryHex;
        ctx.lineWidth = 2.2 * baseScale;
        ctx.beginPath();
        ctx.moveTo(cosA * fftBaseR, sinA * fftBaseR);
        ctx.lineTo(cosA * (fftBaseR + barLen), sinA * (fftBaseR + barLen));
        ctx.stroke();

        // Reflexo interno
        ctx.strokeStyle = `${glowRgba}${0.25 + val * 0.45})`;
        ctx.lineWidth = 1.4 * baseScale;
        ctx.beginPath();
        ctx.moveTo(cosA * (fftBaseR - 3 * baseScale), sinA * (fftBaseR - 3 * baseScale));
        ctx.lineTo(
          cosA * (fftBaseR - 3 * baseScale - innerLen),
          sinA * (fftBaseR - 3 * baseScale - innerLen)
        );
        ctx.stroke();
      }
      ctx.restore();

      // 6. ESFERA NEURAL 3D CENTRAL (96 Nós Sinápticos + Malha Volumétrica 3D)
      const sphereBaseR = 82 * baseScale + pulseRadiusOffset * 0.55;
      const rotY =
        tick *
        (state === 'processing'
          ? 0.028
          : 0.014 + avgEnergy * 0.025);
      const rotX = Math.sin(tick * 0.009) * 0.45;
      const cosRY = Math.cos(rotY);
      const sinRY = Math.sin(rotY);
      const cosRX = Math.cos(rotX);
      const sinRX = Math.sin(rotX);

      const projectedNodes: Array<{
        px: number;
        py: number;
        pz: number;
        scale: number;
        energyVal: number;
      }> = [];

      for (let i = 0; i < sphereNodes.length; i++) {
        const n = sphereNodes[i];
        const bandVal = freqBuffer[n.bandIdx] / 255;
        // Cada nó da esfera 3D expande fisicamente com a frequência real da voz!
        const rNode =
          sphereBaseR *
          (1 +
            bandVal * 0.34 +
            Math.sin(tick * 0.12 + n.pulsePhase) * 0.035);

        const x0 = n.bx * rNode;
        const y0 = n.by * rNode;
        const z0 = n.bz * rNode;

        // Rotação 3D da esfera
        const x1 = x0 * cosRY + z0 * sinRY;
        const z1 = -x0 * sinRY + z0 * cosRY;
        const y2 = y0 * cosRX - z1 * sinRX;
        const z2 = y0 * sinRX + z1 * cosRX;

        const fov = 420;
        const scale = fov / (fov + z2);
        projectedNodes.push({
          px: cx + x1 * scale,
          py: cy + y2 * scale,
          pz: z2,
          scale,
          energyVal: bandVal,
        });
      }

      // Conexões sinápticas entre nós próximos na frente da esfera 3D
      const maxDistSq = Math.pow(36 * baseScale, 2);
      ctx.lineWidth = 0.85 * baseScale;
      for (let i = 0; i < projectedNodes.length; i++) {
        const a = projectedNodes[i];
        if (a.pz > 35 * baseScale) continue; // otimiza desenhando mais forte na metade frontal
        let links = 0;
        for (let j = i + 1; j < projectedNodes.length; j++) {
          const b = projectedNodes[j];
          const dx = a.px - b.px;
          const dy = a.py - b.py;
          const dSq = dx * dx + dy * dy;
          if (dSq < maxDistSq) {
            const alpha =
              (1 - dSq / maxDistSq) * (0.22 + (a.energyVal + b.energyVal) * 0.25);
            ctx.strokeStyle = `${glowRgba}${alpha})`;
            ctx.beginPath();
            ctx.moveTo(a.px, a.py);
            ctx.lineTo(b.px, b.py);
            ctx.stroke();
            links++;
            if (links >= 3) break;
          }
        }
      }

      // Desenha os nós 3D da esfera
      for (let i = 0; i < projectedNodes.length; i++) {
        const p = projectedNodes[i];
        const depthAlpha = Math.max(
          0.18,
          Math.min(0.95, 0.58 - p.pz / (220 * baseScale) + p.energyVal * 0.35)
        );
        const nodeRadius =
          (1.3 + p.energyVal * 2.2) * baseScale * Math.max(0.75, p.scale);
        ctx.fillStyle =
          p.energyVal > 0.55 ? coreHex : `${glowRgba}${depthAlpha})`;
        ctx.beginPath();
        ctx.arc(p.px, p.py, nodeRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // 7. Núcleo de Plasma Osciloscópico Central
      const waveBaseR = 54 * baseScale;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      for (let i = 0; i < 48; i++) {
        const angle = (i / 48) * Math.PI * 2;
        const deviation = ((timeBuffer[i] - 128) / 128) * 18 * baseScale;
        const r = waveBaseR + deviation;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = coreHex;
      ctx.lineWidth = 1.8 * baseScale;
      ctx.stroke();

      const coreGrad = ctx.createRadialGradient(
        0,
        0,
        2 * baseScale,
        0,
        0,
        waveBaseR + 14 * baseScale
      );
      coreGrad.addColorStop(0, `${glowRgba}${0.42 + avgEnergy * 0.4})`);
      coreGrad.addColorStop(0.7, `${glowRgba}${0.14 + avgEnergy * 0.2})`);
      coreGrad.addColorStop(1, 'rgba(2, 6, 13, 0.15)');
      ctx.fillStyle = coreGrad;
      ctx.fill();
      ctx.restore();

      // 8. Partículas Quânticas Orbitais
      particles.forEach((p) => {
        p.angle += p.speed * (1 + avgEnergy * 2.8) * stateGyroMultiplier;
        const pr = p.radius * baseScale + pulseRadiusOffset * 0.28;
        const px = cx + Math.cos(p.angle) * pr;
        const py = cy + Math.sin(p.angle) * pr * Math.cos(p.tilt);
        ctx.fillStyle = `${glowRgba}${p.alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, p.size * baseScale, 0, Math.PI * 2);
        ctx.fill();
      });

      // 9. Nome Exclusivo Centralizado: Apenas "J.A.R.V.I.S." perfeitamente dentro do círculo
      ctx.save();
      if (!isEco) {
        ctx.shadowColor = primaryHex;
        ctx.shadowBlur = 14 * baseScale;
      }
      ctx.fillStyle = coreHex;
      ctx.font = `800 ${Math.round(13.5 * baseScale)}px Orbitron, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('J.A.R.V.I.S.', cx, cy);
      ctx.restore();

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
            ? 'w-[360px] h-[360px] sm:w-[490px] sm:h-[490px] xl:w-[580px] xl:h-[580px]'
            : 'w-[290px] h-[290px] sm:w-[360px] sm:h-[360px] xl:w-[420px] xl:h-[420px]'
        }`}
        title="Clique no Núcleo Holográfico para ativar/pausar o microfone"
      />
    </div>
  );
};
