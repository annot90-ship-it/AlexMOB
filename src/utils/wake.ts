interface NativeWakeBridge {
  isAvailable?: () => boolean;
  isEnabled?: () => boolean;
  isRunning?: () => boolean;
  isChargingOnly?: () => boolean;
  getWakeWord?: () => string;
  getRecentWakeLog?: () => string;
  clearRecentWakeLog?: () => void;
  saveCustomCommands?: (json: string) => void;
  getCustomCommands?: () => string;
  saveDiagnosticsToDownloads?: () => string;
  recordDiagnosticEvent?: (event: string) => void;
  setCommandProcessing?: (processing: boolean) => void;
  configure?: (enabled: boolean, wakeWord: string, chargingOnly: boolean, voiceId: string, voiceVolume: number, wakeSensitivity: number) => boolean;
  enterStandby?: () => void;
}

function getNativeWakeBridge(): NativeWakeBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeWake?: NativeWakeBridge }).AlexNativeWake;
  return bridge && typeof bridge.configure === 'function' ? bridge : null;
}

export function isNativeWakeAvailable(): boolean {
  return getNativeWakeBridge() !== null;
}

export function isNativeWakeEnabled(): boolean {
  try {
    return Boolean(getNativeWakeBridge()?.isEnabled?.());
  } catch {
    return false;
  }
}

export function isNativeWakeRunning(): boolean {
  try {
    return Boolean(getNativeWakeBridge()?.isRunning?.());
  } catch {
    return false;
  }
}

export function isNativeWakeChargingOnly(): boolean {
  try {
    return Boolean(getNativeWakeBridge()?.isChargingOnly?.());
  } catch {
    return false;
  }
}

export function configureNativeWake(
  enabled: boolean,
  wakeWord: string,
  chargingOnly: boolean,
  voiceId: string,
  voiceVolume = 0.9,
  wakeSensitivity = 50
): boolean {
  const bridge = getNativeWakeBridge();
  if (!bridge || typeof bridge.configure !== 'function') return false;
  try {
    return Boolean(bridge.configure(enabled, wakeWord || 'алекс', chargingOnly, voiceId || 'male_young', voiceVolume, Math.max(15, Math.min(100, wakeSensitivity))));
  } catch {
    return false;
  }
}

export function enterNativeStandby(): void {
  try {
    getNativeWakeBridge()?.enterStandby?.();
  } catch {
    // На веб-версии нативного режима ожидания нет.
  }
}

export function setNativeWakeCommandProcessing(processing: boolean): void {
  try {
    getNativeWakeBridge()?.setCommandProcessing?.(processing);
  } catch {
    // Координация фонового прослушивания не должна ломать обработку команды.
  }
}

export function recordNativeDiagnosticEvent(event: string): void {
  const bridge = getNativeWakeBridge();
  if (!bridge || typeof bridge.recordDiagnosticEvent !== 'function') return;
  try {
    const safeEvent = event.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
    bridge.recordDiagnosticEvent(safeEvent);
  } catch {
    // Диагностика не должна влиять на работу приложения.
  }
}

export function saveNativeDiagnosticsToDownloads(): string {
  const bridge = getNativeWakeBridge();
  if (!bridge || typeof bridge.saveDiagnosticsToDownloads !== 'function') {
    return 'ERROR: функция диагностики доступна только в установленном Android APK';
  }
  try {
    return bridge.saveDiagnosticsToDownloads() || 'ERROR: Android не вернул результат сохранения';
  } catch {
    return 'ERROR: не удалось сформировать диагностический журнал';
  }
}

export interface NativeWakeLogItem {
  id: string;
  heard: string;
  reply: string;
  timestamp: number;
  origin: 'wake' | 'overlay';
}

export function getRecentNativeWakeLog(): NativeWakeLogItem[] {
  const bridge = getNativeWakeBridge();
  if (!bridge || typeof bridge.getRecentWakeLog !== 'function') return [];
  try {
    const raw = bridge.getRecentWakeLog();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `wake-${idx}`,
        heard: typeof item.heard === 'string' ? item.heard : '',
        reply: typeof item.reply === 'string' ? item.reply : '',
        timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
        origin: item.origin === 'overlay' ? ('overlay' as const) : ('wake' as const),
      }))
      .slice(0, 100);
  } catch {
    return [];
  }
}

export function clearRecentNativeWakeLog(): void {
  try {
    getNativeWakeBridge()?.clearRecentWakeLog?.();
  } catch {
    // На веб-версии нативного журнала нет.
  }
}

export function saveCustomNativeCommands(json: string): void {
  try {
    getNativeWakeBridge()?.saveCustomCommands?.(json);
  } catch {
    // На веб-версии нативной синхронизации нет.
  }
}

export type WakeEventType = 'wake' | 'command';

export function subscribeWakeEvents(
  listener: (type: WakeEventType, command: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const win = window as unknown as {
    __alexOnWakeEvent?: (type: string, command?: string) => void;
  };
  const previous = win.__alexOnWakeEvent;
  win.__alexOnWakeEvent = (type: string, command?: string) => {
    if (type === 'wake' || type === 'command') {
      listener(type, command ?? '');
    }
    previous?.(type, command);
  };
  return () => {
    win.__alexOnWakeEvent = previous;
  };
}
