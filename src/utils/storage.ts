import type { PersistedState } from '../types';
import { createInitialState } from '../data/defaults';

const STORAGE_KEY = 'alexmob_web_state_v4';

export function loadAppState(): PersistedState {
  const fallback = createInitialState();
  if (typeof window === 'undefined') return fallback;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      devices:
        Array.isArray(parsed.devices) && parsed.devices.length > 0
          ? parsed.devices
          : fallback.devices,
      peers: Array.isArray(parsed.peers) ? parsed.peers : fallback.peers,
      messages: Array.isArray(parsed.messages)
        ? parsed.messages
        : fallback.messages,
      timers: Array.isArray(parsed.timers)
        ? parsed.timers.map((t) => ({
            ...t,
            status: t.status === 'running' ? 'paused' : t.status,
          }))
        : fallback.timers,
      notes: Array.isArray(parsed.notes) ? parsed.notes : fallback.notes,
      history: Array.isArray(parsed.history) ? parsed.history : fallback.history,
      settings: {
        ...fallback.settings,
        ...(parsed.settings ?? {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function prepareStateForStorage(
  state: PersistedState,
  stripDataUrls = false
): PersistedState {
  const safeMessages = state.messages.map((m) => {
    if (!m.attachment) return m;
    const isBlobUrl = m.attachment.url.startsWith('blob:');
    const isHeavyDataUrl = stripDataUrls && m.attachment.url.startsWith('data:');
    if (isBlobUrl || isHeavyDataUrl) {
      return {
        ...m,
        attachment: {
          ...m.attachment,
          url: '',
        },
      };
    }
    return m;
  });
  const safeDevices = state.devices.map((d) =>
    d.voiceSamples
      ? {
          ...d,
          voiceSamples: d.voiceSamples.filter(
            (s) => s.dataUrl && !s.dataUrl.startsWith('blob:')
          ),
        }
      : d
  );
  return {
    ...state,
    devices: safeDevices,
    messages: safeMessages,
  };
}

export function saveAppState(state: PersistedState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(prepareStateForStorage(state, false))
    );
  } catch {
    try {
      // При переполнении сохраняем всю текстовую историю, таймеры и ссылки localPath без тяжёлых data: URL.
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(prepareStateForStorage(state, true))
      );
    } catch {
      // Хранилище полностью недоступно.
    }
  }
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimeShort(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
