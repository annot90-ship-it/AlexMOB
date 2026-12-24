import { useState } from 'react';
import { Shield, Volume2 } from 'lucide-react';
import { VOICE_PRESETS } from '../data/defaults';
import type { AppSettings, DeviceProfile, VoicePresetId } from '../types';
import { getRussianVoices, isNativeOfflineTtsReady, type NightSpeakMode } from '../utils/speech';
import { RobotMascot } from './RobotMascot';
import sampleThreeImg from '../assets/images/telegram_chat_three_screens_1798133341067.jpg';

interface SettingsViewProps {
  devices: DeviceProfile[];
  settings: AppSettings;
  onSelectActiveDevice: (deviceId: string) => void;
  onUpdateDevice: (deviceId: string, patch: Partial<DeviceProfile>) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onTestVoice: (device: DeviceProfile, mode: NightSpeakMode, text: string) => void;
  onResetAllData: () => void;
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

export function SettingsView({
  devices,
  settings,
  onUpdateDevice,
  onUpdateSettings,
  onTestVoice,
  onResetAllData,
}: SettingsViewProps) {
  const [showSamples, setShowSamples] = useState(false);

  const device =
    devices.find((d) => d.id === settings.activeDeviceId) ?? devices[0];
  const voices = getRussianVoices();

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

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="hero-wave-bg flex items-center gap-4 rounded-[2rem] border border-[#DCEBFF] px-6 py-5">
        <RobotMascot size="md" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0B2242]">
            Настройки
          </h1>
          <p className="mt-1 text-sm text-[#4A6B94]">
            Имя вызова, голос, режим включения и выбор установленного VPN.
          </p>
        </div>
      </div>

      {/* Имя помощника и пустые поля владельца */}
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
      <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
        <h2 className="text-base font-bold text-[#0B2242]">
          Голос помощника
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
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
              onChange={(e) =>
                onUpdateDevice(device.id, {
                  voice: {
                    ...device.voice,
                    nightFirstVolume: Number(e.target.value),
                  },
                })
              }
              className="mt-2 w-full accent-[#0E7BFF]"
            />
          </div>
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
      </section>

      {/* Понятные подписи режима работы */}
      <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
        <h2 className="text-base font-bold text-[#0B2242]">
          Как помощник слушает
        </h2>
        <div className="mt-4 space-y-3">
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
                onChange={(e) =>
                  onUpdateSettings({
                    nightMode: e.target.checked,
                    nightReplied: false,
                  })
                }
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
      </section>

      {/* Упрощённый выбор одного установленного VPN-приложения */}
      <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
        <div className="flex items-center gap-2">
          <Shield className="h-5 w-5 text-[#0E7BFF]" />
          <h2 className="text-base font-bold text-[#0B2242]">
            Разрешённый VPN
          </h2>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
          В Android-версии здесь выбирается уже установленная на телефоне VPN-программа — помощник запускает только её. В браузере список установленных программ телефона недоступен.
        </p>
        <div className="mt-3">
          <label className="text-xs font-semibold text-[#4A6B94]">
            Выбранное VPN-приложение
          </label>
          <input
            type="text"
            value={settings.selectedVpnApp}
            onChange={(e) =>
              onUpdateSettings({ selectedVpnApp: e.target.value })
            }
            placeholder="Не выбрано"
            className="mt-1.5 min-h-[46px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
          />
        </div>
      </section>

      {/* Образцы внешнего вида + сброс */}
      <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-[#0B2242]">
            Образцы внешнего вида и данные
          </h2>
          <div className="flex gap-2">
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
      </section>
    </div>
  );
}
