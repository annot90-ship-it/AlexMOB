import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BellRing,
  BookOpen,
  Check,
  ChevronDown,
  Mic,
  Play,
  Search,
  Shield,
  Square,
  Trash2,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { VOICE_PRESETS } from '../data/defaults';
import type {
  AppSettings,
  DeviceProfile,
  VoiceNameSample,
  VoicePresetId,
} from '../types';
import { ToggleSwitch } from './ToggleSwitch';
import {
  getRussianVoices,
  isNativeAppsReady,
  isNativeOfflineTtsReady,
  listInstalledAndroidApps,
  type InstalledAndroidApp,
  type NightSpeakMode,
} from '../utils/speech';
import type { KnowledgeEntry } from '../types';
import {
  DEFAULT_FLOATING_BUTTON_CONFIG,
  clampFloatingButtonConfig,
  isFloatingMicEnabled,
  isNativeAccessibilityAvailable,
  isNativeAccessibilityEnabled,
  openNativeAccessibilitySettings,
  setFloatingMicEnabled,
  setNativeFloatingButtonConfig,
} from '../utils/accessibility';
import {
  configureNativeWake,
  enterNativeStandby,
  isNativeWakeChargingOnly,
  isNativeWakeRunning,
  saveNativeDiagnosticsToDownloads,
} from '../utils/wake';
import { ALEX_APP_VERSION } from '../utils/wifiProtocol';
import type {
  CustomCommandDefinition,
  CustomCommandFolder,
  CustomCommandPhrase,
} from '../utils/commandTraining';
import { CommandTrainingModal } from './CommandTrainingModal';
import { FloatingButtonPositionModal } from './FloatingButtonPositionModal';
import { KnowledgeLibrarySection } from './KnowledgeLibrarySection';
import { RobotMascot } from './RobotMascot';
import sampleThreeImg from '../assets/images/telegram_chat_three_screens_1798133341067.jpg';

interface SettingsViewProps {
  devices: DeviceProfile[];
  peers?: DeviceProfile[];
  settings: AppSettings;
  onSelectActiveDevice: (deviceId: string) => void;
  onUpdateDevice: (deviceId: string, patch: Partial<DeviceProfile>) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenChatTab?: () => void;
  onTestVoice: (device: DeviceProfile, mode: NightSpeakMode, text: string) => void;
  onResetAllData: () => void;
  onKnowledgeChanged?: (entries: KnowledgeEntry[]) => void;
  customCommandPhrases?: CustomCommandPhrase[];
  customFolders?: CustomCommandFolder[];
  customDefs?: CustomCommandDefinition[];
  onAddCustomCommandPhrase?: (commandId: string, phrase: string) => void;
  onRemoveCustomCommandPhrase?: (phraseId: string) => void;
  onCreateCustomFolder?: (title: string, appName: string, packageName?: string) => void;
  onDeleteCustomFolder?: (folderId: string) => void;
  onCreateCustomCommandDef?: (params: {
    folderId: string;
    title: string;
    actionType: 'open_app' | 'click_text' | 'alex_open_chat' | 'alex_read_last_message';
    appName?: string;
    clickTarget?: string;
  }) => void;
  onDeleteCustomCommandDef?: (defId: string) => void;
  onStartDictation?: (
    onResult: (text: string) => void,
    onPartial?: (text: string) => void
  ) => void;
  onStopDictation?: () => void;
  isDictatingInput?: boolean;
}

const REFERENCE_SAMPLES = [
  {
    src: '/assets/aistudio/file_000000000bc0921090e2cf9b560b414f_e7e52bb9.png',
    title: 'Образец 1 · Главная',
  },
  {
    src: '/assets/aistudio/file_0000000083ec92109e6d3f212bd988da_8fcf9586.png',
    title: 'Образец 2 · Чат',
  },
  {
    src: sampleThreeImg,
    title: 'Образец 3 · Чат и экран звонка',
  },
];

const MAX_VOICE_SAMPLES = 8;
const MAX_SAMPLE_MS = 4000;

interface CollapsibleSettingsSectionProps {
  id: string;
  title: string;
  icon?: ReactNode;
  summary?: string;
  headerRight?: ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}

function CollapsibleSettingsSection({
  id,
  title,
  icon,
  summary,
  headerRight,
  isOpen,
  onToggle,
  children,
}: CollapsibleSettingsSectionProps) {
  const panelId = `settings-section-${id}`;
  return (
    <section className="rounded-[2rem] border border-[#DCEBFF] bg-white shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
      <div className="flex items-center justify-between gap-3 px-5 py-4 sm:px-6 sm:py-5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          aria-controls={panelId}
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left"
        >
          {icon && <span className="shrink-0">{icon}</span>}
          <span className="min-w-0 flex-1">
            <span className="block text-base font-bold text-[#0B2242]">
              {title}
            </span>
            {summary && !isOpen && (
              <span className="mt-0.5 block truncate text-xs text-[#6B85A6]">
                {summary}
              </span>
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2.5">
          {headerRight}
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={isOpen}
            aria-controls={panelId}
            aria-label={isOpen ? `Свернуть раздел «${title}»` : `Развернуть раздел «${title}»`}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#EAF3FF] text-[#0E7BFF] transition-colors hover:bg-[#D5E9FF]"
          >
            <ChevronDown
              className={`h-5 w-5 transition-transform duration-200 ${
                isOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {isOpen && (
        <div
          id={panelId}
          className="border-t border-[#E6F0FF] px-5 pt-4 pb-5 sm:px-6 sm:pb-6"
        >
          {children}
        </div>
      )}
    </section>
  );
}

export function SettingsView({
  devices,
  peers = [],
  settings,
  onUpdateDevice,
  onUpdateSettings,
  onOpenChatTab,
  onTestVoice,
  onResetAllData,
  onKnowledgeChanged,
  customCommandPhrases = [],
  customFolders = [],
  customDefs = [],
  onAddCustomCommandPhrase,
  onRemoveCustomCommandPhrase,
  onCreateCustomFolder,
  onDeleteCustomFolder,
  onCreateCustomCommandDef,
  onDeleteCustomCommandDef,
  onStartDictation,
  onStopDictation,
  isDictatingInput = false,
}: SettingsViewProps) {
  const [showSamples, setShowSamples] = useState(false);
  const [showCommandTraining, setShowCommandTraining] = useState(false);
  const [showFloatingPositioner, setShowFloatingPositioner] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const toggleSection = (sectionId: string) => {
    setOpenSections((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
  };
  const [llmProgress, setLlmProgress] = useState<number | null>(null);
  const [llmStatus, setLlmStatus] = useState('Проверка локальной модели…');
  const [accessibilityEnabled, setAccessibilityEnabled] = useState(false);
  const [floatingMicOn, setFloatingMicOn] = useState(true);
  const floatingConfig = clampFloatingButtonConfig(
    settings.floatingButton ?? DEFAULT_FLOATING_BUTTON_CONFIG
  );
  const [wakeRunning, setWakeRunning] = useState(false);
  const [wakeChargingOnly, setWakeChargingOnly] = useState(false);
  const [diagnosticsStatus, setDiagnosticsStatus] = useState('');
  const [llmSha256, setLlmSha256] = useState('6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653');
  const llmDownloadUrl = 'https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-0.5B-Instruct-Q4_K_M.gguf';


  // Состояние окна выбора установленного VPN-приложения
  const [showVpnPicker, setShowVpnPicker] = useState(false);
  const [vpnSearch, setVpnSearch] = useState('');
  const [installedApps, setInstalledApps] = useState<InstalledAndroidApp[]>([]);
  const [manualVpnDraft, setManualVpnDraft] = useState('');

  // Запись голосовых образцов имени помощника
  const [isRecordingSample, setIsRecordingSample] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [playingSampleId, setPlayingSampleId] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const sampleTimerRef = useRef<number | null>(null);
  const sampleStreamRef = useRef<MediaStream | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const sampleStartedAtRef = useRef<number>(0);

  const device =
    devices.find((d) => d.id === settings.activeDeviceId) ?? devices[0];
  const wakeVolume = settings.nightMode
    ? device.voice.nightFirstVolume
    : device.voice.dayVolume;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getRussianVoices());
  const voiceSamples = device.voiceSamples ?? [];
  const nativeAppsAvailable = isNativeAppsReady();

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => setVoices(getRussianVoices());
    syncVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', syncVoices);
    };
  }, []);

  useEffect(() => {
    setAccessibilityEnabled(isNativeAccessibilityEnabled());
    setFloatingMicOn(isFloatingMicEnabled());
    setWakeRunning(isNativeWakeRunning());
    setWakeChargingOnly(isNativeWakeChargingOnly());
  }, []);

  useEffect(() => {
    const native = (window as unknown as { AlexNativeLLM?: { getModelStatus?: () => string } }).AlexNativeLLM;
    if (!native) { setLlmStatus('Управление моделью доступно в Android APK.'); return; }
    try {
      const status = JSON.parse(native.getModelStatus?.() || '{}') as { available?: boolean; loaded?: boolean; sizeBytes?: number };
      setLlmStatus(status.available ? `Модель установлена · ${Math.round((status.sizeBytes ?? 0) / 1048576)} МБ${status.loaded ? ' · загружена в ОЗУ' : ''}` : 'Модель ещё не установлена.');
    } catch { setLlmStatus('Не удалось прочитать состояние модели.'); }
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<{ stage: string; percent: number; error?: string | null; bytes: number }>).detail;
      if (detail.stage === 'error') { setLlmProgress(null); setLlmStatus(detail.error || 'Ошибка обработки модели.'); }
      else if (detail.stage === 'cancelled') { setLlmProgress(null); setLlmStatus('Импорт отменён.'); }
      else if (detail.stage === 'complete') { setLlmProgress(null); setLlmStatus('Модель проверена SHA-256 и сохранена.'); }
      else {
        setLlmProgress(detail.percent >= 0 ? detail.percent : null);
        setLlmStatus(detail.percent >= 0 ? `Обработка файла: ${detail.percent}%` : `Обработка файла: ${Math.round(detail.bytes / 1048576)} МБ`);
      }
    };
    window.addEventListener('alex-llm-model-progress', onProgress);
    return () => window.removeEventListener('alex-llm-model-progress', onProgress);
  }, []);

  useEffect(() => {
    return () => {
      if (sampleTimerRef.current) window.clearTimeout(sampleTimerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      sampleStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioPlayerRef.current?.pause();
    };
  }, []);

  const handleSelectPreset = (presetId: VoicePresetId) => {
    const preset = VOICE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    onUpdateDevice(device.id, {
      voice: {
        ...device.voice,
        presetId: preset.id,
        pitch: preset.pitch,
        rate: preset.rate,
      },
    });
  };

  const openVpnPicker = () => {
    setVpnSearch('');
    setManualVpnDraft(settings.selectedVpnApp);
    if (isNativeAppsReady()) {
      setInstalledApps(listInstalledAndroidApps());
    } else {
      setInstalledApps([]);
    }
    setShowVpnPicker(true);
  };

  const filteredApps = installedApps.filter((app) => {
    const q = vpnSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      app.label.toLowerCase().includes(q) ||
      app.packageName.toLowerCase().includes(q)
    );
  });

  const selectedAppLabel = (() => {
    if (!settings.selectedVpnApp) return '';
    const match = installedApps.find((a) => a.packageName === settings.selectedVpnApp);
    return match ? match.label : settings.selectedVpnApp;
  })();

  const stopSampleRecording = () => {
    if (sampleTimerRef.current) {
      window.clearTimeout(sampleTimerRef.current);
      sampleTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // уже остановлен
      }
    }
    setIsRecordingSample(false);
  };

  const handleToggleRecordSample = async () => {
    setSampleError(null);
    if (isRecordingSample) {
      stopSampleRecording();
      return;
    }
    if (voiceSamples.length >= MAX_VOICE_SAMPLES) {
      setSampleError(`Можно сохранить не более ${MAX_VOICE_SAMPLES} вариантов. Удалите лишний.`);
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setSampleError('Запись образца недоступна в этом режиме. Попробуйте в установленном APK.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      sampleStreamRef.current = stream;
      const chunks: BlobPart[] = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      sampleStartedAtRef.current = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        sampleStreamRef.current = null;
        setIsRecordingSample(false);
        const durationSec = Math.max(
          0.3,
          Math.min(4, (Date.now() - sampleStartedAtRef.current) / 1000)
        );
        const blob = new Blob(chunks, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size === 0) return;

        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : '';
          if (!dataUrl || dataUrl.length > 260_000) {
            setSampleError('Запись получилась слишком длинной — произнесите только имя (1–2 сек).');
            return;
          }
          const nextSample: VoiceNameSample = {
            id: `vs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            label: `Вариант ${voiceSamples.length + 1}`,
            dataUrl,
            durationSec: Number(durationSec.toFixed(1)),
            createdAt: Date.now(),
          };
          onUpdateDevice(device.id, {
            voiceSamples: [...voiceSamples, nextSample],
          });
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setIsRecordingSample(true);
      sampleTimerRef.current = window.setTimeout(() => {
        stopSampleRecording();
      }, MAX_SAMPLE_MS);
    } catch {
      setIsRecordingSample(false);
      setSampleError('Нет доступа к микрофону. Разрешите доступ в настройках телефона.');
    }
  };

  const handlePlaySample = (sample: VoiceNameSample) => {
    if (playingSampleId === sample.id) {
      audioPlayerRef.current?.pause();
      setPlayingSampleId(null);
      return;
    }
    audioPlayerRef.current?.pause();
    const audio = new Audio(sample.dataUrl);
    audioPlayerRef.current = audio;
    setPlayingSampleId(sample.id);
    audio.onended = () => setPlayingSampleId(null);
    audio.onerror = () => {
      setPlayingSampleId(null);
      setSampleError('Не удалось воспроизвести эту запись.');
    };
    audio.play().catch(() => {
      setPlayingSampleId(null);
    });
  };

  const handleDeleteSample = (sampleId: string) => {
    if (playingSampleId === sampleId) {
      audioPlayerRef.current?.pause();
      setPlayingSampleId(null);
    }
    const next = voiceSamples
      .filter((s) => s.id !== sampleId)
      .map((s, idx) => ({ ...s, label: `Вариант ${idx + 1}` }));
    onUpdateDevice(device.id, { voiceSamples: next });
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="hero-wave-bg flex items-center gap-4 rounded-[2rem] border border-[#DCEBFF] px-6 py-5">
        <RobotMascot size="md" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0B2242]">
            Настройки
          </h1>
          <p className="mt-1 text-sm text-[#4A6B94]">
            Имя вызова, образцы вашего голоса, тембр, режим включения и выбор VPN.
          </p>
        </div>
      </div>

      {/* Имя помощника, образцы произношения и поля владельца */}
      <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
        <h2 className="text-base font-bold text-[#0B2242]">
          Имя помощника
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="text-xs font-semibold text-[#4A6B94]">
              Переименовать (на это имя помощник отзывается)
            </label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={device.assistantName}
                onChange={(e) =>
                  onUpdateDevice(device.id, { assistantName: e.target.value })
                }
                placeholder="Впишите любое имя"
                className="min-h-[46px] flex-1 rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  onTestVoice(
                    device,
                    settings.nightMode ? 'whisper_first' : 'day',
                    device.ownerGreeting.trim()
                      ? `Да, слушаю, ${device.ownerGreeting.trim()}.`
                      : `Да, слушаю. Меня зовут ${device.assistantName.trim() || 'Помощник'}.`
                  )
                }
                className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-[#0E7BFF] px-5 text-sm font-semibold text-white hover:bg-[#0066E6]"
              >
                <Volume2 className="h-4 w-4" />
                Проверить отклик
              </button>
            </div>
          </div>

          {/* Запись нескольких вариантов произношения имени голосом владельца */}
          <div className="rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] p-4 sm:col-span-2">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <p className="text-sm font-bold text-[#0B2242]">
                  Варианты произношения имени (ваш голос)
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#4A6B94]">
                  Запишите «{device.assistantName.trim() || 'имя помощника'}» 3–5 раз с разной интонацией. Образцы сохраняются локально на телефоне для будущей офлайн-модели распознавания вашего голоса.
                </p>
              </div>
              <button
                type="button"
                onClick={handleToggleRecordSample}
                className={`inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-2xl px-4 text-xs font-semibold transition-colors ${
                  isRecordingSample
                    ? 'animate-pulse bg-[#DC2626] text-white'
                    : 'bg-[#0E7BFF] text-white hover:bg-[#0066E6]'
                }`}
              >
                {isRecordingSample ? (
                  <>
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Остановить запись
                  </>
                ) : (
                  <>
                    <Mic className="h-4 w-4" />
                    Записать вариант
                  </>
                )}
              </button>
            </div>

            {sampleError && (
              <p className="mt-2.5 rounded-xl bg-[#FEF3C7] px-3 py-2 text-xs font-medium text-[#92400E]">
                {sampleError}
              </p>
            )}

            {voiceSamples.length > 0 ? (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {voiceSamples.map((sample) => {
                  const isPlaying = playingSampleId === sample.id;
                  return (
                    <div
                      key={sample.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#DCEBFF] bg-white px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-[#0B2242]">
                          {sample.label}
                        </p>
                        <p className="text-[11px] text-[#6B85A6]">
                          {sample.durationSec.toFixed(1)} сек
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handlePlaySample(sample)}
                          aria-label={isPlaying ? 'Остановить' : 'Прослушать'}
                          className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                            isPlaying
                              ? 'bg-[#0E7BFF] text-white'
                              : 'bg-[#EAF3FF] text-[#0E7BFF] hover:bg-[#D5E9FF]'
                          }`}
                        >
                          {isPlaying ? (
                            <Square className="h-3.5 w-3.5 fill-current" />
                          ) : (
                            <Play className="h-3.5 w-3.5 fill-current" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSample(sample.id)}
                          aria-label="Удалить образец"
                          className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mt-3 text-xs text-[#6B85A6]">
                Пока нет записей. Нажмите «Записать вариант» и произнесите имя спокойно (1–2 секунды).
              </p>
            )}
          </div>

          <div>
            <label className="text-xs font-semibold text-[#4A6B94]">
              Как представлять владельца другим телефонам
            </label>
            <input
              type="text"
              value={device.ownerName}
              onChange={(e) =>
                onUpdateDevice(device.id, { ownerName: e.target.value })
              }
              placeholder="Впишите вручную"
              className="mt-1.5 min-h-[46px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-[#4A6B94]">
              Как помощник обращается к владельцу
            </label>
            <input
              type="text"
              value={device.ownerGreeting}
              onChange={(e) =>
                onUpdateDevice(device.id, { ownerGreeting: e.target.value })
              }
              placeholder="Впишите вручную"
              className="mt-1.5 min-h-[46px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </section>

      {/* 4 спокойных варианта голоса */}
      <CollapsibleSettingsSection
        id="voice"
        title="Голос помощника"
        summary={
          VOICE_PRESETS.find((p) => p.id === device.voice.presetId)?.label ??
          'Подбор голоса, тон и громкость'
        }
        isOpen={Boolean(openSections.voice)}
        onToggle={() => toggleSection('voice')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          {isNativeOfflineTtsReady()
            ? 'Активен встроенный офлайн-движок (sherpa-onnx): живые русские голоса Dmitri, Ruslan и Irina работают прямо из APK без интернета.'
            : 'В APK при автосборке вшиваются офлайн-голоса Dmitri, Ruslan и Irina (sherpa-onnx / Piper VITS) — на телефоне интернет не требуется. В браузерном предпросмотре временно звучит системный голос.'}
        </p>
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {VOICE_PRESETS.map((preset) => {
            const active = device.voice.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`flex min-h-[58px] flex-col items-start justify-center rounded-2xl border px-4 py-2.5 text-left transition-colors ${
                  active
                    ? 'border-[#0E7BFF] bg-[#EAF3FF] text-[#0B2242]'
                    : 'border-[#DCEBFF] bg-[#F8FBFF] text-[#0B2242] hover:bg-[#EFF6FF]'
                }`}
              >
                <span className="text-sm font-bold">{preset.label}</span>
                <span className="text-xs text-[#4A6B94]">{preset.ageLabel}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <div className="flex justify-between text-xs text-[#4A6B94]">
              <span>Тон голоса</span>
              <span className="font-mono tabular-nums">
                {device.voice.pitch.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.65}
              max={1.4}
              step={0.02}
              value={device.voice.pitch}
              onChange={(e) =>
                onUpdateDevice(device.id, {
                  voice: { ...device.voice, pitch: Number(e.target.value) },
                })
              }
              className="mt-2 w-full accent-[#0E7BFF]"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-[#4A6B94]">
              <span>Скорость речи</span>
              <span className="font-mono tabular-nums">
                {device.voice.rate.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.75}
              max={1.25}
              step={0.02}
              value={device.voice.rate}
              onChange={(e) =>
                onUpdateDevice(device.id, {
                  voice: { ...device.voice, rate: Number(e.target.value) },
                })
              }
              className="mt-2 w-full accent-[#0E7BFF]"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-[#4A6B94]">
              <span>Ночная громкость</span>
              <span className="font-mono tabular-nums">
                {Math.round(device.voice.nightFirstVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={0.45}
              step={0.05}
              value={device.voice.nightFirstVolume}
              onChange={(e) => {
                const nextVolume = Number(e.target.value);
                onUpdateDevice(device.id, {
                  voice: { ...device.voice, nightFirstVolume: nextVolume },
                });
                if (settings.activationMode === 'auto' && settings.nightMode && isNativeWakeRunning()) {
                  configureNativeWake(true, device.assistantName.trim() || 'Алекс', wakeChargingOnly, device.voice.presetId, nextVolume);
                }
              }}
              className="mt-2 w-full accent-[#0E7BFF]"
            />
          </div>
        </div>

        <div className="mt-4 rounded-2xl bg-[#F5F9FF] px-4 py-3">
          <div className="flex justify-between text-xs text-[#4A6B94]">
            <span>Обычная громкость голоса</span>
            <span className="font-mono tabular-nums">{Math.round(device.voice.dayVolume * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.15}
            max={1}
            step={0.05}
            value={device.voice.dayVolume}
            onChange={(e) => {
              const nextVolume = Number(e.target.value);
              onUpdateDevice(device.id, { voice: { ...device.voice, dayVolume: nextVolume } });
              if (settings.activationMode === 'auto' && !settings.nightMode && isNativeWakeRunning()) {
                configureNativeWake(true, device.assistantName.trim() || 'Алекс', wakeChargingOnly, device.voice.presetId, nextVolume);
              }
            }}
            className="mt-2 w-full accent-[#0E7BFF]"
          />
        </div>

        {voices.length > 0 && (
          <div className="mt-4">
            <label className="text-xs font-semibold text-[#4A6B94]">
              Системный голос устройства (при наличии)
            </label>
            <select
              value={device.voice.voiceURI}
              onChange={(e) =>
                onUpdateDevice(device.id, {
                  voice: { ...device.voice, voiceURI: e.target.value },
                })
              }
              className="mt-1.5 min-h-[44px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-3 text-sm text-[#0B2242]"
            >
              <option value="">Подбирать автоматически по варианту</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              onTestVoice(
                device,
                'day',
                'Здравствуйте. Так звучит спокойный дневной голос.'
              )
            }
            className="inline-flex min-h-[42px] items-center gap-2 rounded-2xl bg-[#0E7BFF] px-4 text-xs font-semibold text-white hover:bg-[#0066E6]"
          >
            <Volume2 className="h-4 w-4" />
            Прослушать обычный
          </button>
          <button
            type="button"
            onClick={() =>
              onTestVoice(
                device,
                'whisper_first',
                'Тихое первое обращение в ночном режиме.'
              )
            }
            className="inline-flex min-h-[42px] items-center gap-2 rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-xs font-semibold text-[#0B2242] hover:bg-[#EAF3FF]"
          >
            <Volume2 className="h-4 w-4 text-[#0E7BFF]" />
            Прослушать ночной
          </button>
        </div>
      </CollapsibleSettingsSection>

      {/* Понятные подписи режима работы */}
      <CollapsibleSettingsSection
        id="listening"
        title="Как помощник слушает"
        summary={
          settings.activationMode === 'auto'
            ? 'Отзываться на имя помощника'
            : 'Слушать только по нажатию кнопки'
        }
        isOpen={Boolean(openSections.listening)}
        onToggle={() => toggleSection('listening')}
      >
        <div className="space-y-3">
          <label className="flex cursor-pointer items-start justify-between gap-4 rounded-2xl bg-[#F5F9FF] px-4 py-3.5">
            <div>
              <p className="text-sm font-bold text-[#0B2242]">
                Слушать только по нажатию кнопки
              </p>
              <p className="mt-0.5 text-xs text-[#4A6B94]">
                Безопасно в кармане и на улице — сам не включится от чужих разговоров.
              </p>
            </div>
            <input
              type="radio"
              name="activationMode"
              checked={settings.activationMode === 'manual'}
              onChange={() => onUpdateSettings({ activationMode: 'manual' })}
              className="mt-1 h-5 w-5 accent-[#0E7BFF]"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-4 rounded-2xl bg-[#F5F9FF] px-4 py-3.5">
            <div>
              <p className="text-sm font-bold text-[#0B2242]">
                Отзываться на имя помощника
              </p>
              <p className="mt-0.5 text-xs text-[#4A6B94]">
                Удобно дома — достаточно позвать помощника по выбранному имени.
              </p>
            </div>
            <input
              type="radio"
              name="activationMode"
              checked={settings.activationMode === 'auto'}
              onChange={() => onUpdateSettings({ activationMode: 'auto' })}
              className="mt-1 h-5 w-5 accent-[#0E7BFF]"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
            <label className="flex min-h-[54px] cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[#F5F9FF] px-4">
              <div>
                <span className="block text-sm font-semibold text-[#0B2242]">
                  Ночной режим
                </span>
                <span className="block text-xs text-[#4A6B94]">
                  Первая фраза тише (полушёпот)
                </span>
              </div>
              <input
                type="checkbox"
                checked={settings.nightMode}
                onChange={(e) => {
                  const nextNightMode = e.target.checked;
                  onUpdateSettings({ nightMode: nextNightMode, nightReplied: false });
                  if (settings.activationMode === 'auto' && isNativeWakeRunning()) {
                    configureNativeWake(
                      true,
                      device.assistantName.trim() || 'Алекс',
                      wakeChargingOnly,
                      device.voice.presetId,
                      nextNightMode ? device.voice.nightFirstVolume : device.voice.dayVolume
                    );
                  }
                }}
                className="h-5 w-5 accent-[#0E7BFF]"
              />
            </label>

            <label className="flex min-h-[54px] cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[#F5F9FF] px-4">
              <div>
                <span className="block text-sm font-semibold text-[#0B2242]">
                  Приём сообщений по Wi-Fi
                </span>
                <span className="block text-xs text-[#4A6B94]">
                  Принимать сообщения от своих устройств
                </span>
              </div>
              <input
                type="checkbox"
                checked={settings.wifiListening}
                onChange={(e) =>
                  onUpdateSettings({ wifiListening: e.target.checked })
                }
                className="h-5 w-5 accent-[#0E7BFF]"
              />
            </label>
          </div>

          <div className="rounded-2xl bg-[#F5F9FF] px-4 py-3">
            <div className="flex justify-between text-xs text-[#4A6B94]">
              <span>Чувствительность микрофона</span>
              <span className="font-mono tabular-nums">
                {settings.wakeSensitivity}%
              </span>
            </div>
            <input
              type="range"
              min={15}
              max={100}
              step={5}
              value={settings.wakeSensitivity}
              onChange={(e) =>
                onUpdateSettings({ wakeSensitivity: Number(e.target.value) })
              }
              className="mt-1.5 w-full accent-[#0E7BFF]"
            />
          </div>
        </div>
      </CollapsibleSettingsSection>

      {/* Пересылка по Wi-Fi: неотвеченный таймер (по умолчанию) и экстренная команда SOS */}
      <CollapsibleSettingsSection
        id="wifi-forwarding"
        title="Пересылка по Wi-Fi: таймер и SOS"
        icon={<Wifi className="h-5 w-5 text-[#0E7BFF]" />}
        summary={`Таймер: ${settings.timerForwardEnabled ? 'вкл' : 'выкл'} · SOS: ${
          settings.sosEnabled !== false ? 'вкл' : 'выкл'
        }`}
        isOpen={Boolean(openSections['wifi-forwarding'])}
        onToggle={() => toggleSection('wifi-forwarding')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          Выберите подключённых помощников из раздела «Чаты». Им можно автоматически
          перенаправлять неотвеченный таймер и экстренный сигнал SOS.
        </p>

        {/* Блок 1: Пересылка таймера по умолчанию */}
        <div className="mt-4 space-y-3 rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-4">
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[#0E7BFF]" />
              <div>
                <span className="block text-sm font-semibold text-[#0B2242]">
                  Пересылать таймер, если нет ответа
                </span>
                <span className="block text-xs text-[#4A6B94]">
                  Даже если в голосовой команде не называть имя получателя — на его телефоне
                  запустится срочный таймер с повтором каждые 30 сек (5 минут).
                </span>
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.timerForwardEnabled)}
              onChange={(e) =>
                onUpdateSettings({ timerForwardEnabled: e.target.checked })
              }
              className="mt-1 h-5 w-5 shrink-0 accent-[#0E7BFF]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs text-[#31527A]">
            <span>Ждать ответа перед пересылкой:</span>
            <select
              aria-label="Время ожидания перед пересылкой таймера"
              value={settings.timerForwardDelaySec ?? 300}
              onChange={(e) =>
                onUpdateSettings({ timerForwardDelaySec: Number(e.target.value) })
              }
              className="rounded-lg border border-[#C9E0FF] bg-[#F5F9FF] px-2.5 py-1.5 font-semibold text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
            >
              <option value={60}>1 мин</option>
              <option value={120}>2 мин</option>
              <option value={180}>3 мин</option>
              <option value={240}>4 мин</option>
              <option value={300}>5 мин (рекомендуется)</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs text-[#31527A]">
            <span>Продолжительность голосовых напоминаний:</span>
            <select
              aria-label="Продолжительность голосовых напоминаний таймера"
              value={settings.timerRingDurationSec ?? 300}
              onChange={(e) =>
                onUpdateSettings({ timerRingDurationSec: Number(e.target.value) })
              }
              className="rounded-lg border border-[#C9E0FF] bg-[#F5F9FF] px-2.5 py-1.5 font-semibold text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
            >
              <option value={60}>1 минута</option>
              <option value={180}>3 минуты</option>
              <option value={300}>5 минут (по умолчанию)</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs text-[#31527A]">
            <span>Повторять напоминание каждые:</span>
            <select
              aria-label="Интервал повтора голосового напоминания"
              value={settings.timerRepeatIntervalSec ?? 30}
              onChange={(e) =>
                onUpdateSettings({ timerRepeatIntervalSec: Number(e.target.value) })
              }
              className="rounded-lg border border-[#C9E0FF] bg-[#F5F9FF] px-2.5 py-1.5 font-semibold text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
            >
              <option value={15}>15 секунд</option>
              <option value={30}>30 секунд (по умолчанию)</option>
              <option value={60}>1 минута</option>
              <option value={120}>2 минуты</option>
            </select>
          </div>
          <p className="text-[11px] leading-relaxed text-[#4A6B94]">
            Голос будет повторяться с выбранным интервалом в течение указанной продолжительности. Настройка ожидания ответа выше управляет только пересылкой помощнику.
          </p>

          {peers.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[#B7D6FF] bg-white px-3 py-2.5 text-xs text-[#4A6B94]">
              <span>В «Чатах» пока нет подключённых помощников.</span>
              {onOpenChatTab && (
                <button
                  type="button"
                  onClick={onOpenChatTab}
                  className="rounded-lg bg-[#EAF3FF] px-3 py-1.5 font-semibold text-[#0E7BFF] hover:bg-[#DCEBFF]"
                >
                  Открыть Чаты
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-[#4A6B94]">
                Помощники по умолчанию для таймера:
              </p>
              {peers.map((peer) => {
                const selectedIds = settings.timerForwardPeerIds ?? [];
                const checked = selectedIds.includes(peer.id);
                const label =
                  peer.ownerName.trim() || peer.assistantName || peer.ip || 'Помощник';
                return (
                  <label
                    key={`timer-peer-${peer.id}`}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-xl bg-white px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[#0B2242]">{label}</p>
                      <p className="truncate text-[11px] text-[#6B85A6]">
                        {peer.assistantName}
                        {peer.ip ? ` · ${peer.ip}` : ''}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? Array.from(new Set([...selectedIds, peer.id]))
                          : selectedIds.filter((id) => id !== peer.id);
                        onUpdateSettings({ timerForwardPeerIds: next });
                      }}
                      className="h-4.5 w-4.5 shrink-0 accent-[#0E7BFF]"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Блок 2: Экстренная команда SOS */}
        <div className="mt-3 space-y-3 rounded-2xl border border-[#FFD6D6] bg-[#FFF8F8] p-4">
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D93025]" />
              <div>
                <span className="block text-sm font-semibold text-[#0B2242]">
                  Экстренная команда SOS
                </span>
                <span className="block text-xs text-[#6B4A4A]">
                  По фразе «команда SOS, мне плохо» Алекс сразу отправляет тревогу
                  выбранным помощникам, не выключает микрофон и досылает всё сказанное за 60 сек.
                </span>
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.sosEnabled !== false}
              onChange={(e) => onUpdateSettings({ sosEnabled: e.target.checked })}
              className="mt-1 h-5 w-5 shrink-0 accent-[#D93025]"
            />
          </label>

          {peers.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#F5B7B7] bg-white px-3 py-2 text-xs text-[#8A4A4A]">
              Сначала подключите помощника (родственника или сиделку) в разделе «Чаты»,
              затем отметьте его здесь для получения сигналов SOS.
            </p>
          ) : (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-[#8A4A4A]">
                Кому обязательно отправлять сигнал SOS:
              </p>
              {peers.map((peer) => {
                const selectedIds = settings.sosPeerIds ?? [];
                const checked = selectedIds.includes(peer.id);
                const label =
                  peer.ownerName.trim() || peer.assistantName || peer.ip || 'Помощник';
                return (
                  <label
                    key={`sos-peer-${peer.id}`}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-xl bg-white px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[#0B2242]">{label}</p>
                      <p className="truncate text-[11px] text-[#6B85A6]">
                        {peer.assistantName}
                        {peer.ip ? ` · ${peer.ip}` : ''}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? Array.from(new Set([...selectedIds, peer.id]))
                          : selectedIds.filter((id) => id !== peer.id);
                        onUpdateSettings({ sosPeerIds: next });
                      }}
                      className="h-4.5 w-4.5 shrink-0 accent-[#D93025]"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </CollapsibleSettingsSection>

      {/* Выбор реально установленного VPN-приложения */}
      <CollapsibleSettingsSection
        id="vpn"
        title="Разрешённый VPN"
        icon={<Shield className="h-5 w-5 text-[#0E7BFF]" />}
        summary={selectedAppLabel || 'Не выбрано'}
        isOpen={Boolean(openSections.vpn)}
        onToggle={() => toggleSection('vpn')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          {nativeAppsAvailable
            ? 'Нажмите «Выбрать VPN», чтобы открыть список реально установленных программ на этом телефоне.'
            : 'В браузере список программ телефона недоступен — реальный список откроется в установленном Android APK.'}
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex min-h-[46px] flex-1 items-center rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242]">
            {selectedAppLabel || (
              <span className="text-[#6B85A6]">Не выбрано</span>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={openVpnPicker}
              className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-2xl bg-[#0E7BFF] px-5 text-sm font-semibold text-white hover:bg-[#0066E6]"
            >
              Выбрать VPN
            </button>
            {settings.selectedVpnApp && (
              <button
                type="button"
                onClick={() => onUpdateSettings({ selectedVpnApp: '' })}
                className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#4A6B94] hover:bg-[#EAF3FF]"
              >
                Сбросить
              </button>
            )}
          </div>
        </div>
      </CollapsibleSettingsSection>

      <CollapsibleSettingsSection
        id="qwen-model"
        title="Локальная модель Qwen"
        summary={llmStatus}
        isOpen={Boolean(openSections['qwen-model'])}
        onToggle={() => toggleSection('qwen-model')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">Файл около 398 МБ сохраняется во внутреннюю память приложения. Java проверяет SHA-256 и записывает файл чанками 64 КБ; WebView не загружает файл в память.</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-[#4A6B94]">Время обдумывания Qwen
            <select value={settings.qwenThinkingSeconds ?? 35} onChange={(event) => onUpdateSettings({ qwenThinkingSeconds: Number(event.target.value) })} className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9E0FF] bg-[#F8FBFF] px-3 text-sm text-[#0B2242]">
              <option value={35}>35 секунд</option>
              {Array.from({ length: 10 }, (_, index) => (index + 1) * 60).map((seconds) => <option key={seconds} value={seconds}>{seconds / 60} мин.</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-[#4A6B94]">CPU-потоки Qwen
            <select value={settings.qwenCpuThreads ?? 3} onChange={(event) => onUpdateSettings({ qwenCpuThreads: Number(event.target.value) })} className="mt-1 min-h-[44px] w-full rounded-xl border border-[#C9E0FF] bg-[#F8FBFF] px-3 text-sm text-[#0B2242]">
              <option value={3}>3 потока</option><option value={4}>4 потока</option><option value={5}>5 потоков</option>
            </select>
          </label>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-[#6B85A6]">При смене числа CPU-потоков модель будет выгружена и загружена заново с выбранным значением.</p>
        <p className="mt-3 text-sm font-semibold text-[#0B2242]">{llmStatus}</p>
        {llmProgress !== null && <div className="mt-2"><div className="h-2 overflow-hidden rounded-full bg-[#E6F1FF]"><div className="h-full rounded-full bg-[#0E7BFF]" style={{ width: `${llmProgress}%` }} /></div><p className="mt-1 text-right text-xs text-[#4A6B94]">{llmProgress}%</p></div>}
        <label className="mt-4 block text-xs font-semibold text-[#4A6B94]">SHA-256 контрольная сумма</label>
        <input value={llmSha256} onChange={(event) => setLlmSha256(event.target.value.trim())} spellCheck={false} className="mt-1 min-h-[42px] w-full rounded-xl border border-[#C9E0FF] bg-[#F8FBFF] px-3 font-mono text-xs text-[#0B2242]" />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => {
            const api = (window as unknown as { AlexNativeLLM?: { startModelDownload?: (url: string, sha: string) => boolean } }).AlexNativeLLM;
            if (!api?.startModelDownload || !api.startModelDownload(llmDownloadUrl, llmSha256)) setLlmStatus('Не удалось начать загрузку. Проверьте SHA-256 и Android APK.');
            else { setLlmStatus('Загрузка началась в фоновом потоке Android.'); setLlmProgress(0); }
          }} className="min-h-[44px] rounded-xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white">Скачать модель</button>
          <button type="button" onClick={() => {
            const api = (window as unknown as { AlexNativeLLM?: { beginModelImport?: (sha: string) => boolean } }).AlexNativeLLM;
            if (!api?.beginModelImport || !api.beginModelImport(llmSha256)) setLlmStatus('Не удалось открыть выбор файла.');
            else { setLlmStatus('Выберите GGUF-файл на телефоне или полученный с другого устройства.'); setLlmProgress(0); }
          }} className="min-h-[44px] rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#0B2242]">Импортировать GGUF</button>
          <button type="button" onClick={() => {
            const api = (window as unknown as { AlexNativeLLM?: { unloadModel?: () => void } }).AlexNativeLLM;
            api?.unloadModel?.(); setLlmStatus('Отправлена команда выгрузки модели из ОЗУ.');
          }} className="min-h-[44px] rounded-xl border border-[#C9E0FF] bg-white px-4 text-sm font-semibold text-[#4A6B94]">Выгрузить из ОЗУ</button>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-[#6B85A6]">При импорте с другого телефона выберите файл .gguf и укажите его SHA-256. Для загрузки используется файл Q4_K_M из репозитория bartowski.</p>
      </CollapsibleSettingsSection>

      <CollapsibleSettingsSection
        id="accessibility"
        title="Голос поверх TikTok и других приложений"
        summary={accessibilityEnabled ? 'Служба включена' : 'Служба выключена'}
        isOpen={Boolean(openSections.accessibility)}
        onToggle={() => toggleSection('accessibility')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          {accessibilityEnabled
            ? 'Служба включена! Когда вы выходите из Алекса в TikTok или другую программу, сбоку экрана появляется маленькая синяя кнопка микрофона. Нажмите на неё один раз и говорите: «пролистни», «назад», «нажми настройки», «домой» или «открой телеграм».'
            : 'Чтобы листать TikTok и нажимать кнопки голосом прямо поверх других программ, один раз включите службу «Алекс — управление экраном». После этого сбоку экрана появится удобная синяя кнопка микрофона.'}
        </p>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              openNativeAccessibilitySettings();
            }}
            className="min-h-[44px] rounded-xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white"
          >
            {accessibilityEnabled
              ? 'Открыть специальные возможности'
              : 'Включить управление экраном'}
          </button>
          <button
            type="button"
            onClick={() => {
              setAccessibilityEnabled(isNativeAccessibilityEnabled());
              setFloatingMicOn(isFloatingMicEnabled());
            }}
            className="min-h-[44px] rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#4A6B94]"
          >
            Проверить статус
          </button>
        </div>

        {!isNativeAccessibilityAvailable() && (
          <p className="mt-2 text-[11px] text-[#6B85A6]">
            В браузере служба недоступна — она включается в установленном Android APK (версия {ALEX_APP_VERSION}).
          </p>
        )}
      </CollapsibleSettingsSection>

      {/* Отдельный раздел: Настройки синей плавающей кнопки микрофона */}
      <CollapsibleSettingsSection
        id="floating-mic"
        title="Синяя плавающая кнопка микрофона"
        isOpen={Boolean(openSections['floating-mic'])}
        onToggle={() => toggleSection('floating-mic')}
        headerRight={
          <ToggleSwitch
            size="lg"
            checked={floatingMicOn}
            ariaLabel="Синяя плавающая кнопка микрофона"
            onChange={(enabled) => {
              const next = { ...floatingConfig, enabled };
              setFloatingMicOn(next.enabled);
              setFloatingMicEnabled(next.enabled);
              setNativeFloatingButtonConfig(next);
              onUpdateSettings({ floatingButton: next });
            }}
          />
        }
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          Точное место на экране без прилипания к краю, прозрачность в покое и таймер ухода в прозрачность. Теперь кнопка не отключается сама при паузе прослушки или сворачивании окна.
        </p>

        <div className="mt-4 space-y-4">
          {/* Положение на экране */}
          <div className="flex flex-col gap-2 rounded-2xl bg-[#F5F9FF] p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-[#0B2242]">
                Расположение на экране
              </p>
              <p className="font-mono text-xs text-[#4A6B94] tabular-nums">
                X {floatingConfig.xPercent}% · Y {floatingConfig.yPercent}%
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowFloatingPositioner(true)}
              className="min-h-[42px] shrink-0 whitespace-nowrap rounded-xl bg-[#0E7BFF] px-4 text-xs font-semibold text-white hover:bg-[#0066E6]"
            >
              Изменить расположение
            </button>
          </div>

          {/* Прозрачность в покое */}
          <div className="rounded-2xl bg-[#F5F9FF] p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#0B2242]">
              <span>Прозрачность кнопки в покое</span>
              <span className="font-mono text-[#0E7BFF] tabular-nums">
                {floatingConfig.idleOpacity === 0
                  ? 'Невидимая (0%)'
                  : floatingConfig.idleOpacity === 100
                    ? 'Полностью яркая (100%)'
                    : `${floatingConfig.idleOpacity}%`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={floatingConfig.idleOpacity}
              aria-label="Прозрачность синей кнопки в покое"
              onChange={(e) => {
                const next = {
                  ...floatingConfig,
                  idleOpacity: Number(e.target.value),
                };
                onUpdateSettings({ floatingButton: next });
                setNativeFloatingButtonConfig(next);
              }}
              className="mt-2 h-2 w-full accent-[#0E7BFF]"
            />
            <div className="mt-1 flex justify-between text-[11px] text-[#6B85A6]">
              <span>Невидимая</span>
              <span>Посередине (50%)</span>
              <span>Максимум</span>
            </div>
          </div>

          {/* Таймер ухода в прозрачность */}
          <div className="rounded-2xl bg-[#F5F9FF] p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#0B2242]">
              <span>Таймер ухода в прозрачность</span>
              <span className="font-mono text-[#0E7BFF] tabular-nums">
                {floatingConfig.idleDelaySec === 0
                  ? 'Не затухает'
                  : `Через ${floatingConfig.idleDelaySec} сек`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={120}
              step={5}
              value={Math.min(120, floatingConfig.idleDelaySec)}
              aria-label="Таймер ухода кнопки в прозрачность в секундах"
              onChange={(e) => {
                const next = {
                  ...floatingConfig,
                  idleDelaySec: Number(e.target.value),
                };
                onUpdateSettings({ floatingButton: next });
                setNativeFloatingButtonConfig(next);
              }}
              className="mt-2 h-2 w-full accent-[#0E7BFF]"
            />
            <div className="mt-1 flex justify-between text-[11px] text-[#6B85A6]">
              <span>Откл.</span>
              <span>30 сек (по умолч.)</span>
              <span>120 сек</span>
            </div>
          </div>
        </div>
      </CollapsibleSettingsSection>

      <CollapsibleSettingsSection
        id="background-wake"
        title="Фоновый отклик на имя (и на зарядке)"
        isOpen={Boolean(openSections['background-wake'])}
        onToggle={() => toggleSection('background-wake')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          {wakeRunning
            ? `Служба работает в фоне и ждёт имя «${device.assistantName || 'Алекс'}». В шторке уведомлений есть кнопка «Пауза». Также можно сказать голосом «останови модель» или «прекрати работу».`
            : `Когда включён режим «По имени помощника», Алекс держит фоновую службу и слушает имя «${device.assistantName || 'Алекс'}» даже при заблокированном экране и на зарядке.`}
        </p>

        <div className="mt-3 flex flex-col gap-2 rounded-2xl bg-[#F5F9FF] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-[#0B2242]">
              Слушать имя в фоне
            </p>
            <p className="text-xs text-[#4A6B94]">
              Статус: {wakeRunning ? 'активна' : 'выключена'}.
            </p>
          </div>
          <ToggleSwitch
            size="lg"
            checked={settings.activationMode === 'auto'}
            ariaLabel="Слушать имя в фоне"
            onChange={(nextAuto) => {
              onUpdateSettings({ activationMode: nextAuto ? 'auto' : 'manual' });
              const started = configureNativeWake(
                nextAuto,
                device.assistantName.trim() || 'Алекс',
                wakeChargingOnly,
                device.voice.presetId,
                wakeVolume
              );
              setWakeRunning(nextAuto && started);
            }}
          />
        </div>

        <div className="mt-2 flex flex-col gap-2 rounded-2xl bg-[#F5F9FF] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-[#0B2242]">
              Только на зарядке (экономия батареи)
            </p>
            <p className="text-xs text-[#4A6B94]">
              Без провода служба спит и не разряжает телефон; как только подключите зарядку — снова слушает имя.
            </p>
          </div>
          <ToggleSwitch
            size="lg"
            checked={wakeChargingOnly}
            ariaLabel="Только на зарядке (экономия батареи)"
            onChange={(next) => {
              setWakeChargingOnly(next);
              configureNativeWake(
                settings.activationMode === 'auto',
                device.assistantName.trim() || 'Алекс',
                next,
                device.voice.presetId,
                wakeVolume
              );
            }}
          />
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setWakeRunning(isNativeWakeRunning());
              setWakeChargingOnly(isNativeWakeChargingOnly());
            }}
            className="min-h-[42px] rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-xs font-semibold text-[#4A6B94]"
          >
            Проверить службу
          </button>
          <button
            type="button"
            onClick={() => {
              enterNativeStandby();
              onUpdateSettings({ activationMode: 'manual' });
              setWakeRunning(false);
            }}
            className="min-h-[42px] rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-xs font-semibold text-[#B91C1C]"
          >
            Ждущий режим
          </button>
        </div>

        <p className="mt-2.5 text-[11px] leading-relaxed text-[#6B85A6]">
          Честное замечание: используется системное распознавание речи Android в цикле (не аппаратный чип «Окей, Google»). На Xiaomi / MIUI 12.5 для работы при заблокированном экране включите для Алекса «Автозапуск» и «Без ограничений» в контроле активности. Записанные выше образцы вашего голоса пока сохраняются локально для будущей персональной модели пробуждения.
        </p>
      </CollapsibleSettingsSection>

      {/* Отдельный раздел: Команды и обучение (проводник папок + микрофон на каждой команде) */}
      <CollapsibleSettingsSection
        id="commands-training"
        title="Команды и обучение"
        isOpen={Boolean(openSections['commands-training'])}
        onToggle={() => toggleSection('commands-training')}
        headerRight={
          <button
            type="button"
            onClick={() => setShowCommandTraining(true)}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-2xl bg-[#0E7BFF] px-3.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0066E6]"
          >
            <BookOpen className="h-4 w-4" />
            Открыть{customCommandPhrases.length > 0 ? ` (${customCommandPhrases.length})` : ''}
          </button>
        }
      >
        <p className="text-xs leading-relaxed text-[#5B779B]">
          Удобный проводник по папкам TikTok, YouTube, система и справка. Можно посмотреть все фразы и добавить свои — клавиатурой или микрофоном.
        </p>
      </CollapsibleSettingsSection>

      {/* Отдельный раздел: Библиотека знаний, обучение и кнопка «Передать библиотеку» */}
      <KnowledgeLibrarySection onEntriesChanged={onKnowledgeChanged} />

      {/* Образцы внешнего вида + сброс */}
      <CollapsibleSettingsSection
        id="samples-data"
        title="Образцы внешнего вида и данные"
        isOpen={Boolean(openSections['samples-data'])}
        onToggle={() => toggleSection('samples-data')}
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowSamples((v) => !v)}
            className="min-h-[40px] rounded-2xl bg-[#EEF5FF] px-4 text-xs font-semibold text-[#0E7BFF] hover:bg-[#DCEBFF]"
          >
            {showSamples ? 'Скрыть образцы' : 'Показать образцы'}
          </button>
          <button
            type="button"
            onClick={onResetAllData}
            className="min-h-[40px] rounded-2xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-xs font-semibold text-[#B91C1C]"
          >
            Сбросить данные
          </button>
        </div>

        {showSamples && (
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {REFERENCE_SAMPLES.map((s) => (
              <figure
                key={s.src}
                className="overflow-hidden rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF]"
              >
                <img
                  src={s.src}
                  alt={s.title}
                  referrerPolicy="no-referrer"
                  className="w-full object-contain"
                />
                <figcaption className="p-3 text-xs font-semibold text-[#0B2242]">
                  {s.title}
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </CollapsibleSettingsSection>

      {/* Диагностика — последний пункт настроек */}
      <CollapsibleSettingsSection
        id="diagnostics"
        title="Диагностика и журналы"
        isOpen={Boolean(openSections.diagnostics)}
        onToggle={() => toggleSection('diagnostics')}
      >
        <p className="text-xs leading-relaxed text-[#4A6B94]">
          Сохраняет сведения об Android и версии приложения, разрешениях, фоновой службе,
          доступности распознавания речи, состоянии сети и диагностические ошибки AlexMOB.
          Текст разговоров и аудиозаписи в файл не добавляются.
        </p>
        <button
          type="button"
          onClick={() => {
            const result = saveNativeDiagnosticsToDownloads();
            setDiagnosticsStatus(
              result.startsWith('ERROR:')
                ? result
                : `Сохранено: Загрузки / AlexMOB / ${result}. Прикрепи этот файл к сообщению в чате.`
            );
          }}
          className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white hover:bg-[#0066E6]"
        >
          <Shield className="h-4 w-4" />
          Сохранить диагностический журнал
        </button>
        {diagnosticsStatus && (
          <p className="mt-3 break-words rounded-xl bg-[#F5F9FF] p-3 text-xs leading-relaxed text-[#0B2242]">
            {diagnosticsStatus}
          </p>
        )}
        <p className="mt-3 text-[11px] leading-relaxed text-[#6B85A6]">
          Журнал формируется на телефоне. Перед отправкой можно проверить файл.
          Не публикуй его в открытом репозитории: он предназначен для личной передачи в чат.
        </p>
      </CollapsibleSettingsSection>

      <p className="pb-2 text-center text-xs font-medium text-[#6B85A6]">
        Алекс · версия {ALEX_APP_VERSION}
      </p>

      {showCommandTraining && (
        <CommandTrainingModal
          customPhrases={customCommandPhrases}
          customFolders={customFolders}
          customDefs={customDefs}
          onAddPhrase={(commandId, phrase) => onAddCustomCommandPhrase?.(commandId, phrase)}
          onRemovePhrase={(phraseId) => onRemoveCustomCommandPhrase?.(phraseId)}
          onCreateFolder={onCreateCustomFolder}
          onDeleteFolder={onDeleteCustomFolder}
          onCreateCommandDef={onCreateCustomCommandDef}
          onDeleteCommandDef={onDeleteCustomCommandDef}
          onStartDictation={onStartDictation}
          onStopDictation={onStopDictation}
          isDictating={isDictatingInput}
          onClose={() => setShowCommandTraining(false)}
        />
      )}

      {showFloatingPositioner && (
        <FloatingButtonPositionModal
          config={floatingConfig}
          onSave={(next) => {
            onUpdateSettings({ floatingButton: next });
            setNativeFloatingButtonConfig(next);
            setShowFloatingPositioner(false);
          }}
          onClose={() => setShowFloatingPositioner(false)}
        />
      )}

      {/* Модальное окно выбора установленного VPN-приложения */}
      {showVpnPicker && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Выбор VPN-приложения"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowVpnPicker(false);
          }}
        >
          <div className="flex max-h-[84vh] w-full max-w-lg flex-col overflow-hidden rounded-[2rem] border border-[#DCEBFF] bg-white shadow-2xl">
            <header className="hero-wave-bg flex items-center justify-between border-b border-[#DCEBFF] px-5 py-4">
              <h3 className="text-lg font-bold text-[#0B2242]">
                Выберите VPN-приложение
              </h3>
              <button
                type="button"
                onClick={() => setShowVpnPicker(false)}
                aria-label="Закрыть"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#0E7BFF] hover:bg-[#EAF3FF]"
              >
                <X className="h-5 w-5" />
              </button>
            </header>

            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {nativeAppsAvailable ? (
                <>
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-[#6B85A6]" />
                    <input
                      type="text"
                      value={vpnSearch}
                      onChange={(e) => setVpnSearch(e.target.value)}
                      placeholder="Найти приложение…"
                      className="min-h-[44px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] pr-4 pl-11 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
                    />
                  </div>

                  {filteredApps.length > 0 ? (
                    <div className="space-y-2">
                      {filteredApps.map((app) => {
                        const isSelected = settings.selectedVpnApp === app.packageName;
                        return (
                          <button
                            key={app.packageName}
                            type="button"
                            onClick={() => {
                              onUpdateSettings({ selectedVpnApp: app.packageName });
                              setShowVpnPicker(false);
                            }}
                            className={`flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition-colors ${
                              isSelected
                                ? 'border-[#0E7BFF] bg-[#EAF3FF]'
                                : 'border-[#DCEBFF] bg-[#F8FBFF] hover:bg-[#EEF5FF]'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="flex items-center gap-2 truncate text-sm font-bold text-[#0B2242]">
                                <span className="truncate">{app.label}</span>
                                {app.isVpnHint && (
                                  <span className="shrink-0 rounded-md bg-[#E0F2FE] px-1.5 py-0.5 text-[10px] font-bold text-[#0369A1]">
                                    VPN
                                  </span>
                                )}
                              </p>
                              <p className="truncate text-xs text-[#6B85A6]">
                                {app.packageName}
                              </p>
                            </div>
                            {isSelected && (
                              <Check className="h-5 w-5 shrink-0 text-[#0E7BFF]" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-sm text-[#4A6B94]">
                      Ничего не найдено. Проверьте, что в Android разрешён просмотр установленных приложений.
                    </p>
                  )}
                </>
              ) : (
                <div className="space-y-3">
                  <p className="rounded-2xl bg-[#EEF5FF] p-4 text-xs leading-relaxed text-[#0B2242]">
                    Сейчас приложение открыто в браузере, поэтому он не видит список программ на телефоне. В установленном APK (версия 0.9.0+) здесь автоматически появятся все ваши приложения с VPN-программами вверху списка.
                  </p>
                  <div>
                    <label className="text-xs font-semibold text-[#4A6B94]">
                      Временно можно указать название вручную:
                    </label>
                    <input
                      type="text"
                      value={manualVpnDraft}
                      onChange={(e) => setManualVpnDraft(e.target.value)}
                      placeholder="Например, название вашего VPN"
                      className="mt-1.5 min-h-[44px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowVpnPicker(false)}
                      className="min-h-[42px] rounded-2xl border border-[#C9E0FF] px-4 text-xs font-semibold text-[#4A6B94]"
                    >
                      Отмена
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ selectedVpnApp: manualVpnDraft.trim() });
                        setShowVpnPicker(false);
                      }}
                      className="min-h-[42px] rounded-2xl bg-[#0E7BFF] px-5 text-xs font-semibold text-white hover:bg-[#0066E6]"
                    >
                      Сохранить
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
