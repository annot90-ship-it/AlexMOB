/**
 * Локальный WebRTC-помощник для прямых аудио- и видеозвонков между телефонами
 * внутри одной Wi-Fi сети или точки доступа (без интернета и сторонних серверов).
 * Сигнализация (offer / answer / ice) идёт через AlexNativeWifi (пакеты `call_signal`).
 */

export type RtcSignalPayload =
  | { callId: string; signalType: 'offer'; sdp: string; hasVideo: boolean }
  | { callId: string; signalType: 'answer'; sdp: string }
  | { callId: string; signalType: 'ice'; candidate: RTCIceCandidateInit };

export interface LocalWifiRtcCallbacks {
  onSignal: (signal: RtcSignalPayload) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onLocalStream?: (stream: MediaStream | null) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  onError?: (message: string) => void;
  waitBeforeAudioCaptureMs?: number;
  localIp?: string;
  getLocalIp?: () => string | undefined;
  remoteIp?: string;
}

/**
 * Защищает активный звонок от запоздалых управляющих пакетов (`call_end`, `call_answer`, `call_signal`)
 * от предыдущего звонка с другим callId.
 */
export function shouldAcceptCallControlPacket(
  activeCallId?: string | null,
  packetCallId?: unknown
): boolean {
  if (!activeCallId) return false;
  const incomingId = typeof packetCallId === 'string' ? packetCallId.trim() : '';
  if (!incomingId) return true;
  return incomingId === activeCallId;
}

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MDNS_HOST_REGEX = /[a-z0-9-]+\.local\b/gi;

export function isValidIpv4(ip?: string): boolean {
  const clean = (ip ?? '').trim();
  if (!IPV4_REGEX.test(clean)) return false;
  return clean.split('.').every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

/**
 * Подменяет скрытые Chromium mDNS-адреса (`xxxx.local`) на реальный IPv4 в Wi-Fi сети,
 * чтобы два Android WebView находили друг друга напрямую без интернета и STUN.
 */
export function replaceMdnsInCandidate(candidate: string, realIp?: string): string {
  const ip = (realIp ?? '').trim();
  if (!candidate || !isValidIpv4(ip)) return candidate;
  return candidate.replace(MDNS_HOST_REGEX, ip);
}

/**
 * Подменяет `*.local` в строках `a=candidate:` и `c=IN IP4` внутри SDP offer/answer.
 */
export function replaceMdnsInSdp(sdp: string, realIp?: string): string {
  const ip = (realIp ?? '').trim();
  if (!sdp || !isValidIpv4(ip)) return sdp;
  return sdp
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith('a=candidate:') || line.startsWith('c=IN IP4 ')) {
        return line.replace(MDNS_HOST_REGEX, ip);
      }
      return line;
    })
    .join('\r\n');
}

export function isWebRtcAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof RTCPeerConnection !== 'undefined' &&
    Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Формирует порядок выбора камеры: сначала точное совпадение по подписи устройства
 * (исключая вспомогательные датчики глубины/макро), затем `facingMode` (exact -> ideal),
 * и только в самом конце — запасной подбор по индексу массива.
 */
export function buildCameraConstraintCandidates(
  facingMode: 'user' | 'environment',
  videoInputs: Array<{ deviceId: string; label: string }>
): MediaTrackConstraints[] {
  const candidates: MediaTrackConstraints[] = [];
  const cleanInputs = videoInputs.filter((d) => Boolean(d.deviceId));
  const backPattern = /(back|rear|environment|тыл|задн)/i;
  const frontPattern = /(front|user|selfie|фронт|перед)/i;
  const auxPattern = /(depth|macro|bokeh|ir|infrared|mono|tof)/i;

  const primaryInputs = cleanInputs.filter((d) => !auxPattern.test(d.label));
  const pool = primaryInputs.length > 0 ? primaryInputs : cleanInputs;

  const matched = pool.find((d) =>
    d.label &&
    (facingMode === 'environment'
      ? backPattern.test(d.label)
      : frontPattern.test(d.label))
  );
  if (matched) {
    candidates.push({ deviceId: { exact: matched.deviceId } });
  }

  candidates.push({ facingMode: { exact: facingMode } });
  candidates.push({ facingMode: { ideal: facingMode } });

  if (!matched && pool.length >= 2) {
    const byIndex = facingMode === 'environment' ? pool[0] : pool[1];
    if (byIndex?.deviceId) {
      candidates.push({ deviceId: { exact: byIndex.deviceId } });
    }
  }
  candidates.push({});
  return candidates;
}

async function pickCameraConstraints(
  facingMode: 'user' | 'environment'
): Promise<MediaTrackConstraints[]> {
  let videoInputs: Array<{ deviceId: string; label: string }> = [];
  try {
    if (typeof navigator.mediaDevices?.enumerateDevices === 'function') {
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoInputs = devices
        .filter((d) => d.kind === 'videoinput' && d.deviceId)
        .map((d) => ({ deviceId: d.deviceId, label: d.label || '' }));
    }
  } catch {
    // enumerateDevices может вернуть пустые метки до выдачи разрешения.
  }
  return buildCameraConstraintCandidates(facingMode, videoInputs);
}

async function openVideoStreamForFacing(
  facingMode: 'user' | 'environment'
): Promise<MediaStream | null> {
  const variants = await pickCameraConstraints(facingMode);
  for (const video of variants) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch {
      // Пробуем следующий вариант ограничений.
    }
  }
  return null;
}

export class LocalWifiRtcSession {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private callId: string;
  private callbacks: LocalWifiRtcCallbacks;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;
  private micMuted = false;

  constructor(callId: string, callbacks: LocalWifiRtcCallbacks) {
    this.callId = callId;
    this.callbacks = callbacks;
  }

  private emitLocalStream(): void {
    if (this.closed) return;
    this.callbacks.onLocalStream?.(
      this.localStream ? new MediaStream(this.localStream.getTracks()) : null
    );
  }

  private resolveLocalIp(): string | undefined {
    const dynamicIp = this.callbacks.getLocalIp?.();
    if (isValidIpv4(dynamicIp)) return dynamicIp;
    if (isValidIpv4(this.callbacks.localIp)) return this.callbacks.localIp;
    return undefined;
  }

  private emitRemoteStream(): void {
    if (this.closed || !this.remoteStream) return;
    this.callbacks.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.pc) return this.pc;
    // Пустой iceServers — работаем напрямую по локальной Wi-Fi / hotspot сети без интернета.
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        const raw = ev.candidate.toJSON();
        const patchedCandidate = raw.candidate
          ? replaceMdnsInCandidate(raw.candidate, this.resolveLocalIp())
          : raw.candidate;
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'ice',
          candidate: { ...raw, candidate: patchedCandidate },
        });
      }
    };
    pc.ontrack = (ev) => {
      if (this.closed) return;
      ev.track.onunmute = () => {
        this.emitRemoteStream();
      };
      const incoming = ev.streams?.[0];
      if (incoming) {
        this.remoteStream = incoming;
        this.emitRemoteStream();
        return;
      }
      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }
      if (!this.remoteStream.getTracks().some((t) => t.id === ev.track.id)) {
        this.remoteStream.addTrack(ev.track);
      }
      this.emitRemoteStream();
    };
    const reportState = () => {
      if (this.closed) return;
      const state = pc.connectionState;
      if (state && state !== 'new') {
        this.callbacks.onConnectionStateChange?.(state);
        return;
      }
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') {
        this.callbacks.onConnectionStateChange?.('connected');
      } else if (ice === 'failed') {
        this.callbacks.onConnectionStateChange?.('failed');
      } else if (ice === 'disconnected') {
        this.callbacks.onConnectionStateChange?.('disconnected');
      } else if (ice === 'checking') {
        this.callbacks.onConnectionStateChange?.('connecting');
      }
    };
    pc.onconnectionstatechange = reportState;
    pc.oniceconnectionstatechange = reportState;
    this.pc = pc;
    return pc;
  }

  private async captureAudioWithRetry(): Promise<MediaStream | null> {
    const handoffMs = this.callbacks.waitBeforeAudioCaptureMs ?? 0;
    if (handoffMs > 0) {
      await sleep(handoffMs);
    }
    if (this.closed) return null;

    const attempts: MediaStreamConstraints[] = [
      {
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      },
      { audio: true, video: false },
    ];

    for (let i = 0; i < attempts.length; i++) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(attempts[i]);
        if (this.closed) {
          stream.getTracks().forEach((t) => t.stop());
          return null;
        }
        return stream;
      } catch {
        if (i === 0) {
          await sleep(380);
        }
      }
    }
    return null;
  }

  async attachLocalMedia(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<MediaStream | null> {
    if (!isWebRtcAvailable()) {
      this.callbacks.onError?.('На этом устройстве недоступны микрофон или камера для звонка.');
      return null;
    }

    const pc = this.ensurePeerConnection();
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }

    // 1. Захватываем микрофон ОТДЕЛЬНО от камеры, чтобы сбой камеры не обрывал голос.
    if (this.localStream.getAudioTracks().length === 0) {
      const audioMedia = await this.captureAudioWithRetry();
      if (this.closed) {
        audioMedia?.getTracks().forEach((t) => t.stop());
        return null;
      }
      if (audioMedia) {
        audioMedia.getAudioTracks().forEach((track) => {
          track.enabled = !this.micMuted;
          this.localStream?.addTrack(track);
          pc.addTrack(track, this.localStream!);
        });
      } else {
        this.callbacks.onError?.(
          'Микрофон занят или нет разрешения. Проверьте доступ к микрофону в настройках Android.'
        );
      }
    }

    // 2. Камеру захватываем отдельно, только если нужен видеозвонок.
    if (includeVideo && this.localStream.getVideoTracks().length === 0) {
      const videoMedia = await openVideoStreamForFacing(facingMode);
      if (this.closed) {
        videoMedia?.getTracks().forEach((t) => t.stop());
        return null;
      }
      if (videoMedia) {
        const videoTrack = videoMedia.getVideoTracks()[0];
        if (videoTrack) {
          this.localStream.addTrack(videoTrack);
          pc.addTrack(videoTrack, this.localStream);
        }
      } else {
        this.callbacks.onError?.(
          'Не удалось включить камеру — звонок продолжится только со звуком.'
        );
      }
    }

    this.emitLocalStream();
    return this.localStream;
  }

  async createOffer(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user',
    iceRestart = false
  ): Promise<void> {
    const pc = this.ensurePeerConnection();
    if (!this.localStream || this.localStream.getAudioTracks().length === 0) {
      await this.attachLocalMedia(includeVideo, facingMode);
    }
    if (this.closed) return;
    if (pc.signalingState !== 'stable') return;
    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
        iceRestart,
      });
      await pc.setLocalDescription(offer);
      if (offer.sdp && !this.closed) {
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'offer',
          sdp: replaceMdnsInSdp(offer.sdp, this.resolveLocalIp()),
          hasVideo: includeVideo || (this.localStream?.getVideoTracks().length ?? 0) > 0,
        });
      }
    } catch {
      this.callbacks.onError?.('Не удалось установить связь для звонка.');
    }
  }

  async restartIce(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<void> {
    if (this.closed) return;
    this.callbacks.onConnectionStateChange?.('connecting');
    await this.createOffer(includeVideo, facingMode, true);
  }

  async handleSignal(
    signal: RtcSignalPayload,
    facingMode: 'user' | 'environment' = 'user',
    fromIp?: string
  ): Promise<void> {
    if (this.closed) return;
    const remoteIp = isValidIpv4(fromIp) ? fromIp : this.callbacks.remoteIp;
    const pc = this.ensurePeerConnection();

    if (signal.signalType === 'offer') {
      try {
        if (pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        const safeSdp = replaceMdnsInSdp(signal.sdp, remoteIp);
        await pc.setRemoteDescription({ type: 'offer', sdp: safeSdp });
        await this.flushCandidates(remoteIp);
        if (
          !this.localStream ||
          this.localStream.getAudioTracks().length === 0 ||
          (signal.hasVideo && this.localStream.getVideoTracks().length === 0)
        ) {
          await this.attachLocalMedia(signal.hasVideo, facingMode);
        }
        if (this.closed) return;
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (answer.sdp && !this.closed) {
          this.callbacks.onSignal({
            callId: this.callId,
            signalType: 'answer',
            sdp: replaceMdnsInSdp(answer.sdp, this.resolveLocalIp()),
          });
        }
      } catch {
        this.callbacks.onError?.('Ошибка согласования аудио/видео связи.');
      }
      return;
    }

    if (signal.signalType === 'answer') {
      try {
        if (pc.signalingState === 'have-local-offer') {
          const safeSdp = replaceMdnsInSdp(signal.sdp, remoteIp);
          await pc.setRemoteDescription({ type: 'answer', sdp: safeSdp });
          await this.flushCandidates(remoteIp);
        }
      } catch {
        // Игнорируем запоздалый ответ.
      }
      return;
    }

    if (signal.signalType === 'ice') {
      const patched: RTCIceCandidateInit = signal.candidate.candidate
        ? {
            ...signal.candidate,
            candidate: replaceMdnsInCandidate(signal.candidate.candidate, remoteIp),
          }
        : signal.candidate;
      if (pc.remoteDescription) {
        try {
          await pc.addIceCandidate(patched);
        } catch {
          // Игнорируем устаревшие кандидаты.
        }
      } else {
        this.pendingCandidates.push(patched);
      }
    }
  }

  private async flushCandidates(remoteIp?: string): Promise<void> {
    const pc = this.pc;
    if (!pc || !pc.remoteDescription) return;
    const queue = this.pendingCandidates.splice(0);
    for (const c of queue) {
      const patched: RTCIceCandidateInit = c.candidate
        ? { ...c, candidate: replaceMdnsInCandidate(c.candidate, remoteIp ?? this.callbacks.remoteIp) }
        : c;
      try {
        await pc.addIceCandidate(patched);
      } catch {
        // Игнорируем устаревшие кандидаты.
      }
    }
  }

  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
  }

  async setVideoEnabled(
    enabled: boolean,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<void> {
    if (this.closed) return;
    const existingVideoTracks = this.localStream?.getVideoTracks() ?? [];
    if (existingVideoTracks.length > 0) {
      existingVideoTracks.forEach((t) => {
        t.enabled = enabled;
      });
      return;
    }
    if (!enabled || !isWebRtcAvailable()) return;
    const videoMedia = await openVideoStreamForFacing(facingMode);
    if (this.closed) {
      videoMedia?.getTracks().forEach((t) => t.stop());
      return;
    }
    const videoTrack = videoMedia?.getVideoTracks()[0];
    if (!videoTrack) {
      this.callbacks.onError?.('Не удалось включить камеру во время звонка.');
      return;
    }
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }
    this.localStream.addTrack(videoTrack);
    const pc = this.ensurePeerConnection();
    pc.addTrack(videoTrack, this.localStream);
    this.emitLocalStream();

    if (pc.signalingState === 'stable') {
      try {
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        if (offer.sdp && !this.closed) {
          this.callbacks.onSignal({
            callId: this.callId,
            signalType: 'offer',
            sdp: replaceMdnsInSdp(offer.sdp, this.resolveLocalIp()),
            hasVideo: true,
          });
        }
      } catch {
        this.callbacks.onError?.('Не удалось передать видео собеседнику.');
      }
    }
  }

  async switchCameraFacing(facingMode: 'user' | 'environment'): Promise<void> {
    if (this.closed || !isWebRtcAvailable() || !this.localStream) return;
    const pc = this.pc;
    const videoSender = pc?.getSenders().find((s) => s.track?.kind === 'video') ?? null;
    const oldTrack = this.localStream.getVideoTracks()[0] ?? null;

    // На Android (особенно MIUI) сначала останавливаем текущую камеру,
    // иначе открытие второй камеры часто падает или возвращает старую.
    if (oldTrack) {
      this.localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    await sleep(160);
    if (this.closed) return;

    let nextMedia = await openVideoStreamForFacing(facingMode);
    if (!nextMedia && oldTrack) {
      // Если вторая камера недоступна, пробуем вернуть хотя бы предыдущую.
      const fallbackFacing = facingMode === 'environment' ? 'user' : 'environment';
      nextMedia = await openVideoStreamForFacing(fallbackFacing);
      this.callbacks.onError?.('Не удалось переключить камеру на выбранный модуль.');
    }
    if (this.closed) {
      nextMedia?.getTracks().forEach((t) => t.stop());
      return;
    }
    const newTrack = nextMedia?.getVideoTracks()[0];
    if (!newTrack) {
      this.emitLocalStream();
      this.callbacks.onError?.('Не удалось открыть камеру.');
      return;
    }

    if (videoSender) {
      await videoSender.replaceTrack(newTrack);
    } else if (pc) {
      pc.addTrack(newTrack, this.localStream);
    }
    this.localStream.addTrack(newTrack);
    this.emitLocalStream();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingCandidates = [];
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    this.remoteStream = null;
    this.callbacks.onLocalStream?.(null);
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Уже закрыто.
      }
      this.pc = null;
    }
  }
}
