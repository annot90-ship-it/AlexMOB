interface NativeAccessibilityBridge {
  isEnabled?: () => boolean;
  openSettings?: () => void;
  swipe?: (direction: string, count: number) => boolean;
  clickByText?: (text: string) => boolean;
  performGlobalAction?: (action: string) => boolean;
  isFloatingMicEnabled?: () => boolean;
  setFloatingMicEnabled?: (enabled: boolean) => void;
}

function getNativeAccessibilityBridge(): NativeAccessibilityBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeAccessibility?: NativeAccessibilityBridge }).AlexNativeAccessibility;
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
  if (!bridge || typeof bridge.performGlobalAction !== 'function' || !isNativeAccessibilityEnabled()) {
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
