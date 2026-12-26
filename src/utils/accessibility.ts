import type { FloatingButtonConfig } from '../types';

export const DEFAULT_FLOATING_BUTTON_CONFIG: FloatingButtonConfig = {
  enabled: true,
  xPercent: 4,
  yPercent: 42,
  idleOpacity: 50,
  idleDelaySec: 30,
};

interface NativeAccessibilityBridge {
  isEnabled?: () => boolean;
  openSettings?: () => void;
  swipe?: (direction: string, count: number) => boolean;
  clickByText?: (text: string) => boolean;
  performGlobalAction?: (action: string) => boolean;
  isFloatingMicEnabled?: () => boolean;
  setFloatingMicEnabled?: (enabled: boolean) => void;
  getFloatingMicConfig?: () => string;
  setFloatingMicConfig?: (json: string) => void;
}

function getNativeAccessibilityBridge(): NativeAccessibilityBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (
    window as unknown as { AlexNativeAccessibility?: NativeAccessibilityBridge }
  ).AlexNativeAccessibility;
  return bridge && typeof bridge.swipe === 'function' ? bridge : null;
}

export function isNativeAccessibilityAvailable(): boolean {
  return getNativeAccessibilityBridge() !== null;
}

export function isNativeAccessibilityEnabled(): boolean {
  const bridge = getNativeAccessibilityBridge();
  try {
    return Boolean(bridge?.isEnabled?.());
  } catch {
    return false;
  }
}

export function openNativeAccessibilitySettings(): void {
  try {
    getNativeAccessibilityBridge()?.openSettings?.();
  } catch {
    // Android может запретить открытие системного экрана.
  }
}

export function performAccessibilitySwipe(direction: 'up' | 'down', count = 1): boolean {
  const bridge = getNativeAccessibilityBridge();
  if (!bridge || !isNativeAccessibilityEnabled()) return false;
  try {
    return Boolean(bridge.swipe?.(direction, count));
  } catch {
    return false;
  }
}

export function clickAccessibilityText(text: string): boolean {
  const bridge = getNativeAccessibilityBridge();
  if (!bridge || typeof bridge.clickByText !== 'function' || !isNativeAccessibilityEnabled()) {
    return false;
  }
  try {
    return Boolean(bridge.clickByText(text));
  } catch {
    return false;
  }
}

export function performAccessibilityGlobalAction(
  action: 'back' | 'home' | 'recents' | 'lock'
): boolean {
  const bridge = getNativeAccessibilityBridge();
  if (
    !bridge ||
    typeof bridge.performGlobalAction !== 'function' ||
    !isNativeAccessibilityEnabled()
  ) {
    return false;
  }
  try {
    return Boolean(bridge.performGlobalAction(action));
  } catch {
    return false;
  }
}

export function isFloatingMicEnabled(): boolean {
  const bridge = getNativeAccessibilityBridge();
  if (!bridge || typeof bridge.isFloatingMicEnabled !== 'function') return true;
  try {
    return Boolean(bridge.isFloatingMicEnabled());
  } catch {
    return true;
  }
}

export function setFloatingMicEnabled(enabled: boolean): boolean {
  const bridge = getNativeAccessibilityBridge();
  if (!bridge || typeof bridge.setFloatingMicEnabled !== 'function') return false;
  try {
    bridge.setFloatingMicEnabled(enabled);
    return true;
  } catch {
    return false;
  }
}

export function clampFloatingButtonConfig(
  raw?: Partial<FloatingButtonConfig> | null
): FloatingButtonConfig {
  const clampNum = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  return {
    enabled:
      typeof raw?.enabled === 'boolean'
        ? raw.enabled
        : DEFAULT_FLOATING_BUTTON_CONFIG.enabled,
    xPercent: clampNum(raw?.xPercent, DEFAULT_FLOATING_BUTTON_CONFIG.xPercent, 0, 100),
    yPercent: clampNum(raw?.yPercent, DEFAULT_FLOATING_BUTTON_CONFIG.yPercent, 0, 100),
    idleOpacity: clampNum(
      raw?.idleOpacity,
      DEFAULT_FLOATING_BUTTON_CONFIG.idleOpacity,
      0,
      100
    ),
    idleDelaySec: clampNum(
      raw?.idleDelaySec,
      DEFAULT_FLOATING_BUTTON_CONFIG.idleDelaySec,
      0,
      300
    ),
  };
}

export function getNativeFloatingButtonConfig(): FloatingButtonConfig | null {
  const bridge = getNativeAccessibilityBridge();
  if (!bridge || typeof bridge.getFloatingMicConfig !== 'function') return null;
  try {
    const json = bridge.getFloatingMicConfig();
    if (!json) return null;
    const parsed = JSON.parse(json) as Partial<FloatingButtonConfig>;
    return clampFloatingButtonConfig(parsed);
  } catch {
    return null;
  }
}

export function setNativeFloatingButtonConfig(config: FloatingButtonConfig): boolean {
  const bridge = getNativeAccessibilityBridge();
  const safe = clampFloatingButtonConfig(config);
  if (!bridge) return false;
  try {
    if (typeof bridge.setFloatingMicConfig === 'function') {
      bridge.setFloatingMicConfig(JSON.stringify(safe));
      return true;
    }
    if (typeof bridge.setFloatingMicEnabled === 'function') {
      bridge.setFloatingMicEnabled(safe.enabled);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
