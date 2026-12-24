import type { OfflineSpeakerId, VoiceConfig, VoicePresetId } from '../types';
import { normalizeRussianForTTS } from './ruTextNormalizer';

export type NightSpeakMode = 'day' | 'whisper_first' | 'quiet_reply';

interface NativeOfflineTtsBridge {
  speak: (
    text: string,
    speaker: OfflineSpeakerId,
    optionsJson: string
  ) => boolean;
  stop: () => void;
  isAvailable?: () => boolean;
  isSpeaking?: () => boolean;
}

let nativePollTimer: number | null = null;
let nativePendingOnEnd: (() => void) | null = null;

function clearNativeSpeechPoll(): void {
  if (nativePollTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(nativePollTimer);
    nativePollTimer = null;
  }
  nativePendingOnEnd = null;
}

const PRESET_TO_OFFLINE_SPEAKER: Record<VoicePresetId, OfflineSpeakerId> = {
  male_young: 'dmitri',
  male_mid: 'ruslan',
  female_young: 'irina',
  female_mid: 'irina',
};

function getNativeOfflineTtsBridge(): NativeOfflineTtsBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { AlexNativeTTS?: NativeOfflineTtsBridge };
  const bridge = win.AlexNativeTTS;
  if (!bridge || typeof bridge.speak !== 'function') return null;
  if (typeof bridge.isAvailable === 'function' && !bridge.isAvailable()) {
    return null;
  }
  return bridge;
}

export function isNativeOfflineTtsReady(): boolean {
  return getNativeOfflineTtsBridge() !== null;
}

export function getRussianVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  const all = window.speechSynthesis.getVoices();
  const ru = all.filter((v) => v.lang.toLowerCase().startsWith('ru'));
  return ru.length > 0 ? ru : all;
}

function pickVoiceForPreset(
  voices: SpeechSynthesisVoice[],
  presetId: VoicePresetId,
  explicitURI: string
): SpeechSynthesisVoice | undefined {
  if (explicitURI) {
    const exact = voices.find((v) => v.voiceURI === explicitURI);
    if (exact) return exact;
  }
  const ru = voices.filter((v) => v.lang.toLowerCase().startsWith('ru'));
  const pool = ru.length > 0 ? ru : voices;
  if (pool.length === 0) return undefined;

  const isFemale = presetId.startsWith('female');
  const femaleHints = ['milena', 'irina', 'katya', 'svetlana', 'elena', 'anna', 'olga', 'female', 'жен'];
  const maleHints = ['dmitry', 'pavel', 'yuri', 'maxim', 'alexander', 'ivan', 'male', 'муж'];
  const hints = isFemale ? femaleHints : maleHints;

  const matched = pool.find((v) =>
    hints.some((h) => v.name.toLowerCase().includes(h))
  );
  return matched ?? pool[0];
}

export function stopSpeaking(): void {
  const prevOnEnd = nativePendingOnEnd;
  clearNativeSpeechPoll();
  const nativeBridge = getNativeOfflineTtsBridge();
  if (nativeBridge && typeof nativeBridge.stop === 'function') {
    nativeBridge.stop();
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  prevOnEnd?.();
}

export function speakRussian(
  text: string,
  voiceConfig: VoiceConfig,
  mode: NightSpeakMode,
  onEnd?: () => void
): boolean {
  const normalized = normalizeRussianForTTS(text);
  if (!normalized) {
    onEnd?.();
    return false;
  }

  // Если приложение запущено из Android APK с вшитым офлайн-движком — озвучиваем без интернета.
  const nativeBridge = getNativeOfflineTtsBridge();
  if (nativeBridge) {
    const speaker = PRESET_TO_OFFLINE_SPEAKER[voiceConfig.presetId] ?? 'dmitri';
    const volume =
      mode === 'whisper_first'
        ? Math.max(0.08, Math.min(0.45, voiceConfig.nightFirstVolume))
        : mode === 'quiet_reply'
          ? Math.max(0.15, Math.min(0.65, voiceConfig.nightActiveVolume))
          : Math.max(0.15, Math.min(1.0, voiceConfig.dayVolume));
    // Для женского среднего тембра слегка замедляем речь внутри движка
    const presetBias = voiceConfig.presetId === 'female_mid' ? 0.94 : voiceConfig.presetId === 'female_young' ? 1.04 : 1.0;
    const speed =
      mode === 'whisper_first'
        ? Math.max(0.75, Math.min(0.92, voiceConfig.rate * 0.88 * presetBias))
        : Math.max(0.75, Math.min(1.25, voiceConfig.rate * presetBias));

    try {
      const started = nativeBridge.speak(
        normalized,
        speaker,
        JSON.stringify({ volume, speed, mode })
      );
      if (started) {
        clearNativeSpeechPoll();
        if (onEnd && typeof nativeBridge.isSpeaking === 'function') {
          nativePendingOnEnd = onEnd;
          const startedAt = Date.now();
          nativePollTimer = window.setInterval(() => {
            let active = false;
            try {
              active = Boolean(nativeBridge.isSpeaking?.());
            } catch {
              active = false;
            }
            if (!active || Date.now() - startedAt > 90_000) {
              const cb = nativePendingOnEnd;
              clearNativeSpeechPoll();
              cb?.();
            }
          }, 250);
        } else {
          onEnd?.();
        }
        return true;
      }
    } catch {
      // При сбое нативного плагина мягко переходим к системному голосу
    }
  }

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    onEnd?.();
    return false;
  }

  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(normalized);
  utterance.lang = 'ru-RU';

  const voices = getRussianVoices();
  const selected = pickVoiceForPreset(
    voices,
    voiceConfig.presetId,
    voiceConfig.voiceURI
  );
  if (selected) {
    utterance.voice = selected;
  }

  // Только голос, без резких звуковых сигналов.
  if (mode === 'whisper_first') {
    utterance.volume = Math.max(0.08, Math.min(0.45, voiceConfig.nightFirstVolume));
    utterance.rate = Math.max(0.72, Math.min(0.92, voiceConfig.rate * 0.88));
    utterance.pitch = Math.max(0.65, Math.min(1.15, voiceConfig.pitch * 0.92));
  } else if (mode === 'quiet_reply') {
    utterance.volume = Math.max(0.15, Math.min(0.65, voiceConfig.nightActiveVolume));
    utterance.rate = Math.max(0.8, Math.min(1.08, voiceConfig.rate * 0.96));
    utterance.pitch = Math.max(0.7, Math.min(1.3, voiceConfig.pitch));
  } else {
    utterance.volume = Math.max(0.15, Math.min(1.0, voiceConfig.dayVolume));
    utterance.rate = Math.max(0.7, Math.min(1.3, voiceConfig.rate));
    utterance.pitch = Math.max(0.65, Math.min(1.4, voiceConfig.pitch));
  }

  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onEnd?.();

  window.speechSynthesis.speak(utterance);
  return true;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecognitionEventLike {
  results: {
    length: number;
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

export function createRussianRecognizer(): SpeechRecognitionLike | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  if (!Ctor) return null;

  const recognizer = new Ctor();
  recognizer.lang = 'ru-RU';
  recognizer.interimResults = false;
  recognizer.maxAlternatives = 1;
  recognizer.continuous = false;
  return recognizer;
}

export type NativeSpeechEvent = 'ready' | 'partial' | 'result' | 'error' | 'end';

interface NativeSpeechBridge {
  isAvailable?: () => boolean;
  hasPermission?: () => boolean;
  start: (mode: string) => void;
  stop: () => void;
  cancel: () => void;
}

function getNativeSpeechBridge(): NativeSpeechBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { AlexNativeSpeech?: NativeSpeechBridge };
  const bridge = win.AlexNativeSpeech;
  if (!bridge || typeof bridge.start !== 'function') return null;
  if (typeof bridge.isAvailable === 'function') {
    try {
      if (!bridge.isAvailable()) return null;
    } catch {
      return null;
    }
  }
  return bridge;
}

export function isNativeSpeechReady(): boolean {
  return getNativeSpeechBridge() !== null;
}

export function subscribeNativeSpeech(
  handler: (event: NativeSpeechEvent, value: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const win = window as unknown as {
    __alexOnNativeSpeech?: (event: string, value: string) => void;
  };
  const listener = (event: string, value: string) => {
    if (
      event === 'ready' ||
      event === 'partial' ||
      event === 'result' ||
      event === 'error' ||
      event === 'end'
    ) {
      handler(event, typeof value === 'string' ? value : '');
    }
  };
  win.__alexOnNativeSpeech = listener;
  return () => {
    if (win.__alexOnNativeSpeech === listener) {
      delete win.__alexOnNativeSpeech;
    }
  };
}

export function startNativeSpeech(mode: 'command' | 'dictation'): boolean {
  const bridge = getNativeSpeechBridge();
  if (!bridge) return false;
  try {
    bridge.start(mode);
    return true;
  } catch {
    return false;
  }
}

export function stopNativeSpeech(): void {
  const bridge = getNativeSpeechBridge();
  if (!bridge) return;
  try {
    bridge.stop();
  } catch {
    // Уже остановлен
  }
}

export function cancelNativeSpeech(): void {
  const bridge = getNativeSpeechBridge();
  if (!bridge) return;
  try {
    bridge.cancel();
  } catch {
    // Уже отменён
  }
}

export interface InstalledAndroidApp {
  packageName: string;
  label: string;
  isVpnHint: boolean;
}

interface NativeAppsBridge {
  isAvailable?: () => boolean;
  listInstalledApps: () => string;
  launchApp?: (packageName: string) => boolean;
}

function getNativeAppsBridge(): NativeAppsBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { AlexNativeApps?: NativeAppsBridge };
  const bridge = win.AlexNativeApps;
  if (!bridge || typeof bridge.listInstalledApps !== 'function') return null;
  return bridge;
}

export function isNativeAppsReady(): boolean {
  return getNativeAppsBridge() !== null;
}

export function listInstalledAndroidApps(): InstalledAndroidApp[] {
  const bridge = getNativeAppsBridge();
  if (!bridge) return [];
  try {
    const raw = bridge.listInstalledApps();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is InstalledAndroidApp =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as InstalledAndroidApp).packageName === 'string' &&
          typeof (item as InstalledAndroidApp).label === 'string'
      )
      .map((item) => ({
        packageName: item.packageName,
        label: item.label,
        isVpnHint: Boolean(item.isVpnHint),
      }));
  } catch {
    return [];
  }
}

export function launchAndroidApp(packageName: string): boolean {
  const bridge = getNativeAppsBridge();
  if (!bridge || typeof bridge.launchApp !== 'function') return false;
  try {
    return Boolean(bridge.launchApp(packageName));
  } catch {
    return false;
  }
}

