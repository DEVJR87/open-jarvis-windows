import React, { useState, useEffect } from 'react';
import {
  X,
  Volume2,
  RefreshCw,
  Check,
  Sparkles,
  Trash2,
  Database,
  Sliders,
  Radio,
  Eye,
  EyeOff,
  Mic,
  Keyboard,
  Mouse,
  Palette,
} from 'lucide-react';
import {
  ElevenLabsVoiceConfig,
  ElevenLabsModelId,
  ElevenLabsRemoteVoice,
  PRESET_JARVIS_VOICES,
  fetchElevenLabsVoices,
  synthesizeElevenLabsSpeechBlob,
  clearElevenLabsAudioCache,
  getMemoryCacheCount,
  sanitizeElevenLabsApiKey,
} from '../services/elevenLabsTts';

export interface MicDeviceOption {
  deviceId: string;
  label: string;
}

export function mouseButtonToPttCode(button: number): string | null {
  if (button === 1) return 'MouseMiddle';
  if (button === 3) return 'MouseBack';
  if (button === 4) return 'MouseForward';
  return null;
}

export function formatPttKeyLabel(code: string, key: string): string {
  if (code === 'MouseMiddle') return 'RODA DO RATO';
  if (code === 'MouseBack') return 'RATO LATERAL 4';
  if (code === 'MouseForward') return 'RATO LATERAL 5';
  if (code === 'Space' || key === ' ') return 'ESPAÇO';
  if (code === 'ControlLeft') return 'CTRL ESQ';
  if (code === 'ControlRight') return 'CTRL DIR';
  if (code === 'AltLeft') return 'ALT ESQ';
  if (code === 'AltRight') return 'ALT GR';
  if (code === 'ShiftLeft') return 'SHIFT ESQ';
  if (code === 'ShiftRight') return 'SHIFT DIR';
  if (code === 'CapsLock') return 'CAPS LOCK';
  if (code === 'Tab') return 'TAB';
  if (code === 'Backquote') return 'TECLA `';
  if (code.startsWith('Key')) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `NUM ${code.slice(6).toUpperCase()}`;
  return (key || code || 'ESPAÇO').toUpperCase();
}

const PTT_QUICK_PRESETS: Array<{ code: string; label: string; isMouse?: boolean }> = [
  { code: 'Space', label: 'ESPAÇO' },
  { code: 'MouseBack', label: 'RATO LATERAL 4', isMouse: true },
  { code: 'MouseForward', label: 'RATO LATERAL 5', isMouse: true },
  { code: 'MouseMiddle', label: 'RODA DO RATO', isMouse: true },
  { code: 'AltRight', label: 'ALT GR' },
];

export type HudThemeId = 'cyan' | 'gold' | 'crimson' | 'emerald';

export const HUD_THEME_OPTIONS: Array<{
  id: HudThemeId;
  name: string;
  subtitle: string;
  primaryClass: string;
  secondaryClass: string;
}> = [
  {
    id: 'cyan',
    name: 'Stark Cyan',
    subtitle: 'Azul holográfico clássico J.A.R.V.I.S.',
    primaryClass: 'bg-[#00f3ff]',
    secondaryClass: 'bg-[#ff9900]',
  },
  {
    id: 'gold',
    name: 'Mark 85 Gold',
    subtitle: 'Dourado & Âmbar Iron Man',
    primaryClass: 'bg-amber-500',
    secondaryClass: 'bg-cyan-400',
  },
  {
    id: 'crimson',
    name: 'Crimson F1',
    subtitle: 'Vermelho tático de corrida',
    primaryClass: 'bg-red-500',
    secondaryClass: 'bg-amber-400',
  },
  {
    id: 'emerald',
    name: 'Emerald Stealth',
    subtitle: 'Verde esmeralda discreto',
    primaryClass: 'bg-emerald-500',
    secondaryClass: 'bg-sky-400',
  },
];

interface ElevenLabsVoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: ElevenLabsVoiceConfig;
  onSaveConfig: (next: ElevenLabsVoiceConfig) => void;
  onTestVoice: (testConfig: ElevenLabsVoiceConfig, sampleText: string) => void;
  pushToTalkMode?: boolean;
  onTogglePushToTalkMode?: (enabled: boolean) => void;
  pttKeyCode?: string;
  pttKeyLabel?: string;
  onChangePttKey?: (code: string, label: string) => void;
  globalPttSupported?: boolean;
  globalPttRunning?: boolean;
  selectedMicDeviceId?: string;
  availableMicDevices?: MicDeviceOption[];
  onSelectMicDevice?: (deviceId: string) => void;
  onRefreshMicDevices?: () => void;
  hudTheme?: HudThemeId;
  onChangeHudTheme?: (theme: HudThemeId) => void;
}

export const ElevenLabsVoiceModal: React.FC<ElevenLabsVoiceModalProps> = ({
  isOpen,
  onClose,
  config,
  onSaveConfig,
  onTestVoice,
  pushToTalkMode = true,
  onTogglePushToTalkMode,
  pttKeyCode = 'Space',
  pttKeyLabel = 'ESPAÇO',
  onChangePttKey,
  globalPttSupported = false,
  globalPttRunning = false,
  selectedMicDeviceId = '',
  availableMicDevices = [],
  onSelectMicDevice,
  onRefreshMicDevices,
  hudTheme = 'cyan',
  onChangeHudTheme,
}) => {
  const [activeTab, setActiveTab] = useState<'ptt' | 'voice' | 'theme'>('ptt');
  const [draft, setDraft] = useState<ElevenLabsVoiceConfig>(config);
  const [showKey, setShowKey] = useState<boolean>(false);
  const [isBindingKey, setIsBindingKey] = useState<boolean>(false);
  const [keySavedFlash, setKeySavedFlash] = useState<boolean>(false);
  const [accountVoices, setAccountVoices] = useState<ElevenLabsRemoteVoice[]>(
    []
  );
  const [loadingVoices, setLoadingVoices] = useState<boolean>(false);
  const [voiceError, setVoiceError] = useState<string>('');
  const [testingVoice, setTestingVoice] = useState<boolean>(false);
  const [testFeedback, setTestFeedback] = useState<{
    ok: boolean;
    msg: string;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [cacheCount, setCacheCount] = useState<number>(() =>
    getMemoryCacheCount()
  );
  const [samplePhrase, setSamplePhrase] = useState<string>(
    'Sistemas da Stark Industries online, chefe. Minha modulação neural está sincronizada em tempo real com o reator central.'
  );

  useEffect(() => {
    if (!isOpen) {
      setIsBindingKey(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !isBindingKey) return;
    const applyBoundKey = (code: string, label: string) => {
      onChangePttKey?.(code, label);
      setIsBindingKey(false);
      setKeySavedFlash(true);
      window.setTimeout(() => setKeySavedFlash(false), 2200);
    };

    const handleBindKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setIsBindingKey(false);
        return;
      }
      const code = e.code || 'Space';
      const label = formatPttKeyLabel(code, e.key);
      applyBoundKey(code, label);
    };

    const handleBindMouseDown = (e: MouseEvent) => {
      // Aceita Botão do Meio (1), Botão Lateral Trás / Mouse 4 (3) e Botão Lateral Frente / Mouse 5 (4)
      // Ignora clique esquerdo (0) e direito (2) para não quebrar cliques normais na interface
      const mouseCode = mouseButtonToPttCode(e.button);
      if (!mouseCode) return;
      e.preventDefault();
      e.stopPropagation();
      const label = formatPttKeyLabel(mouseCode, mouseCode);
      applyBoundKey(mouseCode, label);
    };

    const blockAuxClickWhileBinding = (e: MouseEvent) => {
      if (mouseButtonToPttCode(e.button)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', handleBindKeyDown, { capture: true });
    window.addEventListener('mousedown', handleBindMouseDown, { capture: true });
    window.addEventListener('mouseup', blockAuxClickWhileBinding, {
      capture: true,
    });
    window.addEventListener('auxclick', blockAuxClickWhileBinding, {
      capture: true,
    });
    return () => {
      window.removeEventListener('keydown', handleBindKeyDown, {
        capture: true,
      });
      window.removeEventListener('mousedown', handleBindMouseDown, {
        capture: true,
      });
      window.removeEventListener('mouseup', blockAuxClickWhileBinding, {
        capture: true,
      });
      window.removeEventListener('auxclick', blockAuxClickWhileBinding, {
        capture: true,
      });
    };
  }, [isOpen, isBindingKey, onChangePttKey]);

  if (!isOpen) return null;

  const updateDraftAndPersist = (
    updater: (prev: ElevenLabsVoiceConfig) => ElevenLabsVoiceConfig
  ) => {
    setDraft((prev) => {
      const next = updater(prev);
      onSaveConfig(next);
      return next;
    });
  };

  const handleLoadMyVoices = async () => {
    setVoiceError('');
    setLoadingVoices(true);
    try {
      const list = await fetchElevenLabsVoices(draft.apiKey);
      setAccountVoices(list);
      if (list.length === 0) {
        setVoiceError('Nenhuma voz encontrada nesta conta ElevenLabs.');
      }
    } catch (err: unknown) {
      setVoiceError(
        err instanceof Error
          ? err.message
          : 'Erro ao buscar vozes da ElevenLabs.'
      );
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleSave = () => {
    const cleaned: ElevenLabsVoiceConfig = {
      ...draft,
      apiKey: sanitizeElevenLabsApiKey(draft.apiKey),
    };
    setDraft(cleaned);
    onSaveConfig(cleaned);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleClearCache = async () => {
    await clearElevenLabsAudioCache();
    setCacheCount(0);
  };

  const handleTestLiveVoice = async () => {
    setTestFeedback(null);
    const cleaned: ElevenLabsVoiceConfig = {
      ...draft,
      apiKey: sanitizeElevenLabsApiKey(draft.apiKey),
    };
    setDraft(cleaned);
    onSaveConfig(cleaned);

    if (!cleaned.apiKey) {
      setTestFeedback({
        ok: false,
        msg: 'Cole sua chave da ElevenLabs (começa com sk_...) no Passo 1 acima para ouvir a voz neural.',
      });
      return;
    }

    setTestingVoice(true);
    try {
      // Pré-valida e armazena no cache o áudio da ElevenLabs antes de tocar na Esfera
      await synthesizeElevenLabsSpeechBlob(samplePhrase, cleaned);
      setCacheCount(getMemoryCacheCount());
      setTestFeedback({
        ok: true,
        msg: `✓ Áudio Neural ElevenLabs gerado com sucesso (${cleaned.voiceName || cleaned.voiceId})! Reproduzindo na esfera...`,
      });
      onTestVoice(cleaned, samplePhrase);
    } catch (err: unknown) {
      setTestFeedback({
        ok: false,
        msg:
          err instanceof Error
            ? err.message
            : 'Erro ao sintetizar voz na ElevenLabs.',
      });
    } finally {
      setTestingVoice(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 select-text">
      <div className="w-full max-w-2xl rounded-xl hud-panel border border-[#00f3ff]/40 bg-[#040d1a] flex flex-col max-h-[90vh] overflow-hidden shadow-2xl">
        {/* Cabeçalho */}
        <div className="px-5 py-3.5 border-b border-[#00f3ff]/20 flex items-center justify-between bg-[#00f3ff]/[0.06]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-[#ff9900]/15 border border-[#ff9900]/35 flex items-center justify-center text-[#ff9900]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm sm:text-base font-bold tracking-wider text-[#00f3ff]">
                DEFINIÇÕES DE ÁUDIO &amp; VOZ
              </h2>
              <p className="font-mono text-[11px] text-cyan-300/70">
                Push-to-Talk Global, Microfone de Entrada e Voz Neural do J.A.R.V.I.S.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-[#02060d] text-cyan-300 hover:text-white border border-[#00f3ff]/25 hover:border-[#00f3ff]/60 transition-colors"
            title="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Barra de Abas Limpa (3 Abas) */}
        <div className="grid grid-cols-3 gap-1.5 p-2 bg-[#020712] border-b border-[#00f3ff]/20">
          <button
            type="button"
            onClick={() => setActiveTab('ptt')}
            className={`px-2.5 py-2 rounded-lg font-display text-[11px] font-bold tracking-wider flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'ptt'
                ? 'bg-[#00f3ff] text-[#02060d]'
                : 'bg-[#040d1a] text-cyan-300/80 hover:text-white border border-[#00f3ff]/20'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">PTT &amp; MIC</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsBindingKey(false);
              setActiveTab('voice');
            }}
            className={`px-2.5 py-2 rounded-lg font-display text-[11px] font-bold tracking-wider flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'voice'
                ? 'bg-[#00f3ff] text-[#02060d]'
                : 'bg-[#040d1a] text-cyan-300/80 hover:text-white border border-[#00f3ff]/20'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">VOZ NEURAL</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsBindingKey(false);
              setActiveTab('theme');
            }}
            className={`px-2.5 py-2 rounded-lg font-display text-[11px] font-bold tracking-wider flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'theme'
                ? 'bg-[#00f3ff] text-[#02060d]'
                : 'bg-[#040d1a] text-cyan-300/80 hover:text-white border border-[#00f3ff]/20'
            }`}
          >
            <Palette className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">CORES &amp; TEMA</span>
          </button>
        </div>

        {/* Corpo do Modal */}
        <div className="flex-1 overflow-y-auto hud-scroll p-5 space-y-5">
          {/* ABA 1: MICROFONE DE ENTRADA & SISTEMA PUSH-TO-TALK (PREMIR PARA FALAR) */}
          {activeTab === 'ptt' && (
          <div className="p-4 rounded-xl bg-[#020712] border border-[#00f3ff]/30 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-[#ff9900]" />
                <span className="font-display text-xs sm:text-sm font-bold text-[#00f3ff] tracking-wider">
                  SISTEMA PUSH-TO-TALK (PREMIR PARA FALAR)
                </span>
              </div>
              <button
                type="button"
                onClick={() => onTogglePushToTalkMode?.(!pushToTalkMode)}
                className={`px-3 py-1.5 rounded-lg font-mono text-xs font-bold border transition-colors ${
                  pushToTalkMode
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
                    : 'bg-[#040d1a] text-cyan-300 border-[#00f3ff]/30 hover:text-white'
                }`}
              >
                {pushToTalkMode
                  ? '● PREMIR PARA FALAR: ATIVO'
                  : '○ MODO MÃOS-LIVRES ("JARVIS")'}
              </button>
            </div>

            <p className="font-mono text-[11px] text-cyan-200/80 leading-relaxed">
              No modo{' '}
              <strong className="text-[#00f3ff]">Premir para Falar</strong>, o
              microfone fica 100% desligado para o barulho da TV/sala. Enquanto{' '}
              <strong className="text-[#ff9900]">
                segurar a tecla definida
              </strong>
              , o J.A.R.V.I.S. ouve a sua ordem;{' '}
              <strong className="text-emerald-300">
                mal solta a tecla, o microfone para na hora
              </strong>{' '}
              e executa!
            </p>

            {/* Configurador da Tecla / Botão do Rato Push-to-Talk */}
            <div className="p-3 rounded-lg bg-[#040d1a] border border-[#00f3ff]/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-[11px] text-cyan-300/75">
                    TECLA OU BOTÃO DO RATO PARA FALAR (SEGURAR E SOLTAR):
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="px-3 py-1 rounded bg-[#00f3ff]/20 border border-[#00f3ff] font-display text-xs sm:text-sm font-bold text-[#00f3ff] tracking-widest">
                      [ {pttKeyLabel} ]
                    </span>
                    {keySavedFlash && (
                      <span className="font-mono text-xs text-emerald-400 font-bold">
                        ✓ Guardado!
                      </span>
                    )}
                    {pushToTalkMode && (
                      <span
                        className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                          globalPttRunning
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40'
                            : globalPttSupported
                            ? 'bg-[#ff9900]/15 text-[#ff9900] border-[#ff9900]/40'
                            : 'bg-[#02060d] text-cyan-400/70 border-[#00f3ff]/25'
                        }`}
                      >
                        {globalPttRunning
                          ? '● GLOBAL NO WINDOWS ATIVO (funciona noutras janelas e jogos)'
                          : globalPttSupported
                          ? '○ A ligar escuta global no Windows...'
                          : '○ Modo Navegador (Global ativa automaticamente no teu PC Windows)'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsBindingKey((prev) => !prev)}
                    className={`px-3.5 py-2 rounded-lg font-display text-xs font-bold border transition-all ${
                      isBindingKey
                        ? 'bg-[#ff9900] text-[#02060d] border-[#ff9900] animate-pulse'
                        : 'bg-[#00f3ff]/20 hover:bg-[#00f3ff] text-[#00f3ff] hover:text-[#02060d] border-[#00f3ff]/50'
                    }`}
                  >
                    {isBindingKey
                      ? 'PRIMA TECLA OU BOTÃO RATO...'
                      : 'ALTERAR TECLA'}
                  </button>
                  {pttKeyCode !== 'Space' && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangePttKey?.('Space', 'ESPAÇO');
                        setIsBindingKey(false);
                      }}
                      className="px-2.5 py-2 rounded-lg bg-[#02060d] hover:bg-cyan-950 text-cyan-300 border border-[#00f3ff]/30 font-mono text-[11px]"
                      title="Voltar para a Tecla de Espaço predefinida"
                    >
                      Repor Espaço
                    </button>
                  )}
                </div>
              </div>

              {/* Atalhos rápidos de 1 clique (inclui botões laterais e roda do rato sem risco de voltar atrás no Chrome) */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#00f3ff]/15">
                <span className="font-mono text-[10px] text-cyan-400/70 mr-1 flex items-center gap-1">
                  <Mouse className="w-3 h-3 text-[#ff9900]" />
                  <span>Atalhos rápidos:</span>
                </span>
                {PTT_QUICK_PRESETS.map((preset) => {
                  const active = pttKeyCode === preset.code;
                  return (
                    <button
                      key={preset.code}
                      type="button"
                      onClick={() => {
                        onChangePttKey?.(preset.code, preset.label);
                        setIsBindingKey(false);
                        setKeySavedFlash(true);
                        window.setTimeout(() => setKeySavedFlash(false), 1800);
                      }}
                      className={`px-2 py-1 rounded font-mono text-[10px] font-bold border transition-colors ${
                        active
                          ? 'bg-[#00f3ff]/25 text-[#00f3ff] border-[#00f3ff]'
                          : 'bg-[#02060d] text-cyan-300/80 border-[#00f3ff]/25 hover:border-[#00f3ff]/60 hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <p className="font-mono text-[10px] text-cyan-400/70 leading-relaxed">
                Dica: Para falar enquanto estás{' '}
                <strong className="text-cyan-200">
                  noutro programa ou jogo (ex: F1 25)
                </strong>
                , recomendamos escolher{' '}
                <strong className="text-[#ff9900]">
                  RATO LATERAL 4 ou 5
                </strong>{' '}
                para não interferir quando escreves com a barra de espaço.
              </p>
            </div>

            {/* Seletor do Microfone Físico */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-mono text-[11px] font-bold text-cyan-200 flex items-center gap-1.5">
                  <Mic className="w-3.5 h-3.5 text-[#00f3ff]" />
                  <span>MICROFONE QUE EU USO (DISPOSITIVO DE ENTRADA):</span>
                </label>
                <button
                  type="button"
                  onClick={onRefreshMicDevices}
                  className="px-2 py-1 rounded bg-[#040d1a] hover:bg-[#00f3ff]/20 border border-[#00f3ff]/30 font-mono text-[10px] text-cyan-300 flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Atualizar Microfones</span>
                </button>
              </div>
              <select
                value={selectedMicDeviceId}
                onChange={(e) => onSelectMicDevice?.(e.target.value)}
                className="w-full rounded-lg bg-[#040d1a] border border-[#00f3ff]/40 px-3 py-2 font-mono text-xs text-cyan-50 focus:border-[#00f3ff] focus:outline-none"
              >
                <option value="">
                  Microfone Padrão do Windows (Default System Mic)
                </option>
                {availableMicDevices.map((mic, idx) => (
                  <option key={mic.deviceId || idx} value={mic.deviceId}>
                    {mic.label || `Microfone #${idx + 1}`}
                  </option>
                ))}
              </select>
              <p className="font-mono text-[10px] text-cyan-300/60 leading-relaxed">
                Dica: Para o reconhecimento de voz do Chrome/Edge ouvir apenas o
                seu headset (e não a webcam), garanta que este mesmo microfone
                também está selecionado no ícone de microfone/cadeado da barra
                do navegador ou como Padrão no Windows.
              </p>
            </div>
          </div>
          )}

          {/* ABA 2: VOZ NEURAL & ELEVENLABS */}
          {activeTab === 'voice' && (
          <>
          {/* Chave da API ElevenLabs + Status */}
          <div className="p-3.5 rounded-xl bg-[#020712] border border-[#00f3ff]/25 space-y-3">
            <div className="flex items-center justify-between">
              <label className="font-display text-xs font-bold text-[#00f3ff] tracking-wider">
                1. ELEVENLABS API KEY (xi-api-key)
              </label>
              <label className="flex items-center gap-2 cursor-pointer font-mono text-xs text-cyan-200">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      enabled: e.target.checked,
                    }))
                  }
                  className="accent-[#00f3ff]"
                />
                <span>Ativar Motor ElevenLabs</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => {
                  const val = sanitizeElevenLabsApiKey(e.target.value);
                  updateDraftAndPersist((d) => ({ ...d, apiKey: val }));
                }}
                placeholder="Cole aqui sua chave da ElevenLabs (começa com sk_...)"
                className="flex-1 rounded-lg bg-[#040d1a] border border-[#00f3ff]/35 px-3.5 py-2 font-mono text-xs text-cyan-50 placeholder:text-cyan-500/40 focus:border-[#00f3ff] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                title={showKey ? 'Ocultar chave' : 'Mostrar chave colada'}
                className="px-2.5 py-2 rounded-lg bg-[#040d1a] border border-[#00f3ff]/35 text-cyan-300 hover:text-white font-mono text-xs flex items-center gap-1"
              >
                {showKey ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
            <p className="text-[11px] text-cyan-300/70 leading-relaxed">
              Sua chave (começa com <code className="text-[#00f3ff]">sk_</code>)
              é guardada localmente no navegador (ou pode defini-la no servidor via{' '}
              <code className="text-[#00f3ff]">ELEVENLABS_API_KEY</code> no{' '}
              <code className="text-[#00f3ff]">.env</code>). Por segurança, crie
              uma chave restrita apenas com a permissão{' '}
              <strong>Text to Speech: Access</strong> (evite chaves Unrestricted).
            </p>
          </div>

          {/* Voice ID + Carregar Minhas Vozes da Conta */}
          <div className="p-3.5 rounded-lg bg-[#02060d] border border-[#00f3ff]/25 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="font-display text-xs font-bold text-[#00f3ff] tracking-wider">
                2. ESCOLHA O TIMBRE DO J.A.R.V.I.S. (VOICE ID)
              </label>
              <button
                type="button"
                onClick={handleLoadMyVoices}
                disabled={loadingVoices}
                className="px-3 py-1 rounded bg-[#ff9900]/20 hover:bg-[#ff9900] text-[#ff9900] hover:text-[#02060d] border border-[#ff9900]/50 font-mono text-[11px] font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    loadingVoices ? 'animate-spin' : ''
                  }`}
                />
                <span>
                  {loadingVoices
                    ? 'CARREGANDO VOZES...'
                    : 'CARREGAR MINHAS VOZES DA ELEVENLABS'}
                </span>
              </button>
            </div>

            {voiceError && (
              <div className="p-2 rounded bg-red-500/15 border border-red-400/40 font-mono text-xs text-red-300">
                {voiceError}
              </div>
            )}

            {/* Dropdown das Vozes da Conta do Usuário (quando carregadas) */}
            {accountVoices.length > 0 && (
              <div className="space-y-1.5 p-2.5 rounded bg-[#040d1a] border border-emerald-400/40">
                <div className="font-mono text-[11px] text-emerald-400 font-bold">
                  ✓ {accountVoices.length} VOZES ENCONTRADAS NA SUA CONTA
                  (CLIQUE PARA SELECIONAR):
                </div>
                <select
                  value={draft.voiceId}
                  onChange={(e) => {
                    const selected = accountVoices.find(
                      (v) => v.voice_id === e.target.value
                    );
                    if (selected) {
                      updateDraftAndPersist((d) => ({
                        ...d,
                        voiceId: selected.voice_id,
                        voiceName: selected.name,
                      }));
                    }
                  }}
                  className="w-full rounded bg-[#02060d] border border-[#00f3ff]/40 px-3 py-2 font-mono text-xs text-cyan-50 focus:outline-none"
                >
                  {accountVoices.map((v) => (
                    <option key={v.voice_id} value={v.voice_id}>
                      {v.name} ({v.category || 'voz'}) — ID: {v.voice_id}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Presets Masculinos Profundos Recomendados */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PRESET_JARVIS_VOICES.map((preset) => {
                const isSelected = draft.voiceId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      updateDraftAndPersist((d) => ({
                        ...d,
                        voiceId: preset.id,
                        voiceName: preset.name,
                      }))
                    }
                    className={`p-2.5 rounded-lg border text-left transition-colors ${
                      isSelected
                        ? 'bg-[#00f3ff]/15 border-[#00f3ff] text-white'
                        : 'bg-[#040d1a] border-[#00f3ff]/20 text-cyan-200/80 hover:border-[#00f3ff]/50'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-xs font-bold">
                      <span className="text-[#00f3ff]">{preset.name}</span>
                      {isSelected && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#00f3ff] text-[#02060d]">
                          ATIVO
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-cyan-300/70 mt-1">
                      {preset.desc}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Campo livre para qualquer Voice ID */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <div>
                <span className="block font-mono text-[10px] text-cyan-400/80 mb-1">
                  VOICE ID PERSONALIZADO:
                </span>
                <input
                  type="text"
                  value={draft.voiceId}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      voiceId: e.target.value.trim(),
                    }))
                  }
                  placeholder="Ex: onwK4e9ZLuTAKqWW03F9"
                  className="w-full rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 font-mono text-xs text-cyan-50 focus:border-[#00f3ff] focus:outline-none"
                />
              </div>

              <div>
                <span className="block font-mono text-[10px] text-cyan-400/80 mb-1">
                  MODELO NEURAL PT-BR:
                </span>
                <select
                  value={draft.modelId}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      modelId: e.target.value as ElevenLabsModelId,
                    }))
                  }
                  className="w-full rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-1.5 font-mono text-xs text-cyan-50 focus:border-[#00f3ff] focus:outline-none"
                >
                  <option value="eleven_flash_v2_5">
                    eleven_flash_v2_5 (Ultra-Rápido ~75ms · Recomendado)
                  </option>
                  <option value="eleven_turbo_v2_5">
                    eleven_turbo_v2_5 (Equilíbrio Velocidade &amp; Timbre)
                  </option>
                  <option value="eleven_multilingual_v2">
                    eleven_multilingual_v2 (Máxima Expressividade)
                  </option>
                </select>
              </div>
            </div>
          </div>

          {/* Ajustes Finos do Tom do J.A.R.V.I.S. (Voice Settings) */}
          <div className="p-3.5 rounded-lg bg-[#02060d] border border-[#00f3ff]/25 space-y-3">
            <div className="flex items-center gap-2 font-display text-xs font-bold text-[#00f3ff] tracking-wider">
              <Sliders className="w-3.5 h-3.5" />
              <span>3. CALIBRAGEM DE ENTONAÇÃO STARK OS</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono text-xs">
              <div>
                <div className="flex justify-between text-[11px] text-cyan-200 mb-1">
                  <span>Stability</span>
                  <span className="text-[#00f3ff] font-bold">
                    {draft.stability.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={draft.stability}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      stability: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full accent-[#00f3ff]"
                />
              </div>

              <div>
                <div className="flex justify-between text-[11px] text-cyan-200 mb-1">
                  <span>Similarity Boost</span>
                  <span className="text-[#00f3ff] font-bold">
                    {draft.similarityBoost.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={draft.similarityBoost}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      similarityBoost: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full accent-[#00f3ff]"
                />
              </div>

              <div>
                <div className="flex justify-between text-[11px] text-cyan-200 mb-1">
                  <span>Style Exaggeration</span>
                  <span className="text-[#00f3ff] font-bold">
                    {draft.style.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={draft.style}
                  onChange={(e) =>
                    updateDraftAndPersist((d) => ({
                      ...d,
                      style: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full accent-[#00f3ff]"
                />
              </div>
            </div>
          </div>

          {/* Cache Inteligente de Frases + Testador ao Vivo */}
          <div className="p-3.5 rounded-lg bg-[#02060d] border border-[#ff9900]/35 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs text-[#ff9900] font-bold">
                <Database className="w-3.5 h-3.5" />
                <span>
                  CACHE INTELIGENTE DE ÁUDIO ({cacheCount} frases em memória +
                  IndexedDB)
                </span>
              </div>
              <button
                type="button"
                onClick={handleClearCache}
                className="px-2.5 py-1 rounded bg-red-500/15 hover:bg-red-500/30 text-red-300 font-mono text-[10px] flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>LIMPAR CACHE DE VOZ</span>
              </button>
            </div>

            {testFeedback && (
              <div
                className={`p-2.5 rounded border font-mono text-xs ${
                  testFeedback.ok
                    ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300'
                    : 'bg-red-500/15 border-red-400/50 text-red-300'
                }`}
              >
                {testFeedback.msg}
              </div>
            )}

            <div className="space-y-2">
              <span className="block font-mono text-[10px] text-cyan-300/80">
                FRASE DE TESTE (SINCRONIZADA COM A ESFERA CENTRAL):
              </span>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={samplePhrase}
                  onChange={(e) => setSamplePhrase(e.target.value)}
                  className="flex-1 rounded bg-[#040d1a] border border-[#00f3ff]/30 px-3 py-2 text-xs text-cyan-50 focus:border-[#00f3ff] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleTestLiveVoice}
                  disabled={testingVoice}
                  className="px-4 py-2 rounded-lg bg-[#ff9900] hover:bg-amber-400 text-[#02060d] font-display text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
                >
                  <Radio
                    className={`w-4 h-4 ${testingVoice ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {testingVoice
                      ? 'SINTETIZANDO NA ELEVENLABS...'
                      : 'TESTAR VOZ DO J.A.R.V.I.S.'}
                  </span>
                </button>
              </div>
            </div>
          </div>
          </>
          )}

          {/* ABA 3: CORES & TEMA VISUAL DO J.A.R.V.I.S. */}
          {activeTab === 'theme' && (
            <div className="p-4 rounded-xl bg-[#020712] border border-[#00f3ff]/25 space-y-4">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-[#ff9900]" />
                <span className="font-display text-xs sm:text-sm font-bold text-[#00f3ff] tracking-wider">
                  TEMA DE CORES DA ESFERA &amp; HUD
                </span>
              </div>
              <p className="font-mono text-[11px] text-cyan-300/75 leading-relaxed">
                Escolha a paleta visual do J.A.R.V.I.S. A cor da Esfera 3D, do
                fundo e dos painéis muda na hora e fica guardada no navegador
                (0% impacto na GPU).
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {HUD_THEME_OPTIONS.map((theme) => {
                  const selected = hudTheme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => onChangeHudTheme?.(theme.id)}
                      className={`p-3.5 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                        selected
                          ? 'bg-[#040d1a] border-[#00f3ff] shadow-[0_0_18px_rgba(0,243,255,0.18)]'
                          : 'bg-[#040d1a]/60 border-[#00f3ff]/20 hover:border-[#00f3ff]/55'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex items-center -space-x-1.5 shrink-0">
                          <span
                            className={`w-6 h-6 rounded-full border-2 border-[#020712] ${theme.primaryClass}`}
                          />
                          <span
                            className={`w-5 h-5 rounded-full border-2 border-[#020712] ${theme.secondaryClass}`}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="font-display text-xs font-bold text-white truncate">
                            {theme.name}
                          </div>
                          <div className="font-mono text-[10px] text-cyan-300/70 truncate mt-0.5">
                            {theme.subtitle}
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 font-mono text-[10px] font-bold text-emerald-300 shrink-0">
                          ATIVO
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Rodapé */}
        <div className="px-5 py-3 border-t border-[#00f3ff]/25 bg-[#02060d] flex items-center justify-between">
          <div className="font-mono text-[11px] text-cyan-300/75">
            {draft.apiKey.trim()
              ? `Motor ElevenLabs pronto (${draft.modelId})`
              : 'Sem chave configurada (Usando Fallback Nativo PT-BR)'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border border-cyan-500/30 text-cyan-300 font-mono text-xs hover:text-white"
            >
              FECHAR
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg bg-[#00f3ff] hover:bg-cyan-300 text-[#02060d] font-display text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              {savedNotice ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>SALVO COM SUCESSO!</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-4 h-4" />
                  <span>SALVAR CONFIGURAÇÃO</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
