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

/**
 * Извлекает IP-адрес из строки ICE-кандидата (после protocol и priority).
 */
export function extractCandidateIp(candidateLine: string): string | null {
  if (!candidateLine) return null;
  const clean = candidateLine.replace(/^a=/i, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length < 6 || !parts[0].toLowerCase().startsWith('candidate:')) return null;
  return parts[4] || null;
}

/**
 * Проверяет, принадлежат ли два IPv4 одной локальной /24 подсети Wi-Fi.
 */
export function isIpv4InSameSubnet24(a?: string, b?: string): boolean {
  if (!isValidIpv4(a) || !isValidIpv4(b)) return false;
  const pa = a!.trim().split('.');
  const pb = b!.trim().split('.');
  return pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
}

function isTunnelLikeIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale / VPN
  if (a === 169 && b === 254) return true; // link-local
  return false;
}

/**
 * Отсеивает очевидные VPN/туннельные IPv4-кандидаты, когда известна локальная
 * Wi-Fi/hotspot подсеть (`localIp` или `remoteIp`), чтобы WebRTC не тратил секунды
 * на попытки дозвониться через tun0.
 */
export function shouldKeepIceCandidate(
  candidateLine: string,
  localIp?: string,
  remoteIp?: string
): boolean {
  const ip = extractCandidateIp(candidateLine);
  if (!ip || !isValidIpv4(ip)) return true;

  const cleanLocal = isValidIpv4(localIp) ? localIp!.trim() : '';
  const cleanRemote = isValidIpv4(remoteIp) ? remoteIp!.trim() : '';
  if (!cleanLocal && !cleanRemote) return true;

  if (ip === cleanLocal || ip === cleanRemote) return true;
  if (
    (cleanLocal && isIpv4InSameSubnet24(ip, cleanLocal)) ||
    (cleanRemote && isIpv4InSameSubnet24(ip, cleanRemote))
  ) {
    return true;
  }

  // Если известна домашняя/точка-доступа сеть (например 192.168.x.x), отбрасываем
  // несовпадающие туннельные адреса (10.x / 172.16-31.x / 100.64-127.x / 169.254.x).
  if (isTunnelLikeIpv4(ip)) return false;
  return true;
}

/**
 * Подменяет `*.local` и удаляет лишние VPN-кандидаты из SDP.
 */
export function prepareLocalSdp(
  sdp: string,
  realIp?: string,
  remoteIp?: string
): string {
  const replaced = replaceMdnsInSdp(sdp, realIp);
  return filterVpnCandidatesInSdp(replaced, realIp, remoteIp);
}

export function filterVpnCandidatesInSdp(
  sdp: string,
  localIp?: string,
  remoteIp?: string
): string {
  if (!sdp) return sdp;
  if (!isValidIpv4(localIp) && !isValidIpv4(remoteIp)) return sdp;
  return sdp
    .split(/\r?\n/)
    .filter((line) => {
      if (!line.startsWith('a=candidate:')) return true;
      return shouldKeepIceCandidate(line, localIp, remoteIp);
    })
    .join('\r\n');
}

/**
 * Возвращает понятное русское пояснение о состоянии аудио/видео связи с учётом VPN.
 */
export function buildCallConnectionHint(
  connectionState: RTCPeerConnectionState | null | undefined,
  vpnActive?: boolean
): string | null {
  if (connectionState === 'connected') return null;
  if (connectionState === 'failed' || connectionState === 'disconnected') {
    return vpnActive
      ? 'Связь звука/видео прервалась. Выключите VPN или добавьте Алекс в исключения.'
      : 'Связь звука/видео прервалась';
  }
  if (vpnActive) {
    return 'Соединяю звук… Включён VPN — он может блокировать звонок по Wi-Fi.';
  }
  if (connectionState) {
    return 'Соединяю звук…';
  }
  return null;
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
  private autoRestartTimer: number | null = null;
  private autoRestartAttempted = false;
  private lastIncludeVideo = false;
  private lastFacingMode: 'user' | 'environment' = 'user';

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
        const localIp = this.resolveLocalIp();
        const patchedCandidate = raw.candidate
          ? replaceMdnsInCandidate(raw.candidate, localIp)
          : raw.candidate;
        if (
          patchedCandidate &&
          !shouldKeepIceCandidate(patchedCandidate, localIp, this.callbacks.remoteIp)
        ) {
          return;
        }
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
      const ice = pc.iceConnectionState;
      let effectiveState: RTCPeerConnectionState | null = null;
      if (state && state !== 'new') {
        effectiveState = state;
      } else if (ice === 'connected' || ice === 'completed') {
        effectiveState = 'connected';
      } else if (ice === 'failed') {
        effectiveState = 'failed';
      } else if (ice === 'disconnected') {
        effectiveState = 'disconnected';
      } else if (ice === 'checking') {
        effectiveState = 'connecting';
      }
      if (!effectiveState) return;
      if (effectiveState === 'connected') {
        this.clearAutoRestartTimer();
        this.autoRestartAttempted = false;
      } else if (effectiveState === 'connecting' && !this.autoRestartAttempted) {
        this.scheduleAutoIceRestart();
      } else if (effectiveState === 'failed' || effectiveState === 'disconnected') {
        this.clearAutoRestartTimer();
      }
      this.callbacks.onConnectionStateChange?.(effectiveState);
    };
    pc.onconnectionstatechange = reportState;
    pc.oniceconnectionstatechange = reportState;
    this.pc = pc;
    return pc;
  }

  private clearAutoRestartTimer(): void {
    if (this.autoRestartTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
  }

  private scheduleAutoIceRestart(): void {
    if (this.autoRestartTimer !== null || this.autoRestartAttempted || this.closed) return;
    if (typeof window === 'undefined') return;
    this.autoRestartTimer = window.setTimeout(() => {
      this.autoRestartTimer = null;
      if (this.closed || this.autoRestartAttempted || !this.pc) return;
      const ice = this.pc.iceConnectionState;
      const conn = this.pc.connectionState;
      if (conn === 'connected' || ice === 'connected' || ice === 'completed') return;
      this.autoRestartAttempted = true;
      void this.restartIce(this.lastIncludeVideo, this.lastFacingMode);
    }, 4500);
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
          await sleep(220);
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
    this.lastIncludeVideo = includeVideo;
    this.lastFacingMode = facingMode;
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
          sdp: prepareLocalSdp(offer.sdp, this.resolveLocalIp(), this.callbacks.remoteIp),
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
        this.lastIncludeVideo = Boolean(signal.hasVideo);
        this.lastFacingMode = facingMode;
        if (pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        const safeSdp = prepareLocalSdp(signal.sdp, remoteIp, this.resolveLocalIp());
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
            sdp: prepareLocalSdp(answer.sdp, this.resolveLocalIp(), remoteIp),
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
          const safeSdp = prepareLocalSdp(signal.sdp, remoteIp, this.resolveLocalIp());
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
      if (
        patched.candidate &&
        !shouldKeepIceCandidate(patched.candidate, this.resolveLocalIp(), remoteIp)
      ) {
        return;
      }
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
            sdp: prepareLocalSdp(offer.sdp, this.resolveLocalIp(), this.callbacks.remoteIp),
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
    this.clearAutoRestartTimer();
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
