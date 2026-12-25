interface NativeAccessibilityBridge {
  isEnabled?: () => boolean;
  openSettings?: () => void;
  swipe?: (direction: string, count: number) => boolean;
}

function getNativeAccessibilityBridge(): NativeAccessibilityBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeAccessibility?: NativeAccessibilityBridge }).AlexNativeAccessibility;
  return bridge && typeof bridge.swipe === 'function' ? bridge : null;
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
