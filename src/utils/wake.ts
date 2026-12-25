interface NativeWakeBridge {
  isAvailable?: () => boolean;
  isEnabled?: () => boolean;
  isRunning?: () => boolean;
  isChargingOnly?: () => boolean;
  getWakeWord?: () => string;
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
