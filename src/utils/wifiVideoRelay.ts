import { buildCameraConstraintCandidates } from './wifiRtc';

/**
 * Рассчитывает размеры кадра с сохранением пропорций так, чтобы большая сторона
 * не превышала `maxDim` (для лёгкой передачи JPEG по локальному Wi-Fi TCP без тормозов).
 */
export function computeScaledVideoSize(
  width: number,
  height: number,
  maxDim = 320
): { width: number; height: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : 320;
  const safeH = Number.isFinite(height) && height > 0 ? height : 240;
  const safeMax = Math.max(64, Math.round(maxDim));
  const longest = Math.max(safeW, safeH);
  if (longest <= safeMax) {
    return {
      width: Math.max(2, Math.round(safeW / 2) * 2),
      height: Math.max(2, Math.round(safeH / 2) * 2),
    };
  }
  const scale = safeMax / longest;
  return {
    width: Math.max(2, Math.round((safeW * scale) / 2) * 2),
    height: Math.max(2, Math.round((safeH * scale) / 2) * 2),
  };
}

/**
 * Убирает префикс `data:image/jpeg;base64,` перед передачей в нативный `ALEXVIDEO`.
 */
export function stripDataUrlPrefix(dataUrl: string): string {
  if (!dataUrl) return '';
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

export interface WifiVideoRelayOptions {
  onFrame: (base64Jpeg: string) => void;
  onLocalStream?: (stream: MediaStream | null) => void;
  onError?: (message: string) => void;
  fps?: number;
  maxDim?: number;
  quality?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function openVideoOnlyStream(facingMode: 'user' | 'environment'): Promise<MediaStream | null> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return null;
  }
  let videoInputs: Array<{ deviceId: string; label: string }> = [];
  try {
    if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoInputs = devices
        .filter((d) => d.kind === 'videoinput' && d.deviceId)
        .map((d) => ({ deviceId: d.deviceId, label: d.label || '' }));
    }
  } catch {
    // enumerateDevices может быть пустым до выдачи разрешения на камеру.
  }
  const variants = buildCameraConstraintCandidates(facingMode, videoInputs);
  for (const base of variants) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          ...base,
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 12, max: 15 },
        },
        audio: false,
      });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({ video: base, audio: false });
      } catch {
        // Пробуем следующий вариант.
      }
    }
  }
  return null;
}

/**
 * Захватывает только видео с камеры (audio: false — без конфликта с микрофоном ALEXCALL)
 * и отправляет лёгкие JPEG-кадры (~8 FPS, 320 px) в нативный TCP-канал ALEXVIDEO.
 */
export class WifiVideoRelay {
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private timerId: number | null = null;
  private active = false;
  private sendingEnabled = false;
  private facingMode: 'user' | 'environment' = 'user';
  private opts: WifiVideoRelayOptions;

  constructor(opts: WifiVideoRelayOptions) {
    this.opts = opts;
  }

  private ensureCaptureElements(): void {
    if (!this.videoEl) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      this.videoEl = v;
    }
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
    }
  }

  private startLoop(): void {
    if (this.timerId !== null) return;
    const intervalMs = Math.max(80, Math.round(1000 / (this.opts.fps ?? 8)));
    this.timerId = window.setInterval(() => {
      if (!this.active || !this.sendingEnabled) return;
      const v = this.videoEl;
      const c = this.canvas;
      if (!v || !c || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return;
      const { width, height } = computeScaledVideoSize(
        v.videoWidth,
        v.videoHeight,
        this.opts.maxDim ?? 320
      );
      if (c.width !== width) c.width = width;
      if (c.height !== height) c.height = height;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(v, 0, 0, width, height);
        const dataUrl = c.toDataURL('image/jpeg', this.opts.quality ?? 0.52);
        const b64 = stripDataUrlPrefix(dataUrl);
        if (b64) {
          this.opts.onFrame(b64);
        }
      } catch {
        // Пропускаем кадр при временной ошибке кодирования.
      }
    }, intervalMs);
  }

  private stopLoop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  async start(facingMode: 'user' | 'environment' = 'user'): Promise<boolean> {
    this.facingMode = facingMode;
    if (this.active && this.stream) {
      this.startLoop();
      return true;
    }
    this.active = true;
    const stream = await openVideoOnlyStream(facingMode);
    if (!this.active) {
      stream?.getTracks().forEach((t) => t.stop());
      return false;
    }
    if (!stream) {
      this.opts.onError?.('Не удалось включить камеру — звонок продолжится со звуком.');
      this.opts.onLocalStream?.(null);
      return false;
    }
    this.stream = stream;
    this.ensureCaptureElements();
    if (this.videoEl) {
      this.videoEl.srcObject = stream;
      void this.videoEl.play().catch(() => {});
    }
    this.opts.onLocalStream?.(new MediaStream(stream.getTracks()));
    this.startLoop();
    return true;
  }

  setSendingEnabled(enabled: boolean): void {
    this.sendingEnabled = enabled;
    if (enabled && this.active && this.stream) {
      this.startLoop();
    }
  }

  async switchFacing(facingMode: 'user' | 'environment'): Promise<void> {
    this.facingMode = facingMode;
    if (!this.active) return;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    // На MIUI сначала полностью закрываем старую камеру перед открытием второй.
    await sleep(160);
    if (!this.active) return;
    let next = await openVideoOnlyStream(facingMode);
    if (!next) {
      const fallback = facingMode === 'environment' ? 'user' : 'environment';
      next = await openVideoOnlyStream(fallback);
      this.opts.onError?.('Не удалось переключить камеру на выбранный модуль.');
    }
    if (!this.active) {
      next?.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = next;
    if (this.videoEl && next) {
      this.videoEl.srcObject = next;
      void this.videoEl.play().catch(() => {});
    }
    this.opts.onLocalStream?.(next ? new MediaStream(next.getTracks()) : null);
  }

  getCurrentFacing(): 'user' | 'environment' {
    return this.facingMode;
  }

  stop(): void {
    this.active = false;
    this.sendingEnabled = false;
    this.stopLoop();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl = null;
    }
    this.canvas = null;
    this.opts.onLocalStream?.(null);
  }
}
