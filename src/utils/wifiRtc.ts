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
  iceGatherTimeoutMs?: number;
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

/**
 * Превращает IPv6-mapped IPv4 (`::ffff:192.168.0.100`) в обычный IPv4 (`192.168.0.100`).
 */
export function normalizeIpv4(ip?: string): string {
  const clean = (ip ?? '').trim().replace(/^::ffff:/i, '');
  return clean;
}

export function isValidIpv4(ip?: string): boolean {
  const clean = normalizeIpv4(ip);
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
  const ip = normalizeIpv4(realIp);
  if (!candidate || !isValidIpv4(ip)) return candidate;
  return candidate.replace(MDNS_HOST_REGEX, ip);
}

/**
 * Подменяет `*.local` в строках `a=candidate:` и `c=IN IP4` внутри SDP offer/answer.
 */
export function replaceMdnsInSdp(sdp: string, realIp?: string): string {
  const ip = normalizeIpv4(realIp);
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
  const na = normalizeIpv4(a);
  const nb = normalizeIpv4(b);
  if (!isValidIpv4(na) || !isValidIpv4(nb)) return false;
  const pa = na.split('.');
  const pb = nb.split('.');
  return pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
}

/**
 * Подготавливает локальный SDP для прямой передачи по Wi-Fi:
 * заменяет `*.local` на реальный локальный IPv4.
 */
export function prepareLocalSdp(sdp: string, realIp?: string): string {
  return replaceMdnsInSdp(sdp, realIp);
}

/**
 * Проверяет, содержит ли SDP хотя бы одного ICE-кандидата (собранного в режиме non-trickle).
 */
export function sdpHasCandidates(sdp?: string): boolean {
  if (!sdp) return false;
  return /^a=candidate:/m.test(sdp);
}

/**
 * Возвращает понятную короткую подпись состояния связи без лишних догадок про VPN.
 */
export function buildCallConnectionHint(
  connectionState: RTCPeerConnectionState | null | undefined,
  nativeAudioConnected = false
): string | null {
  if (nativeAudioConnected || connectionState === 'connected') return null;
  if (connectionState === 'failed' || connectionState === 'disconnected') {
    return 'Связь звука/видео прервалась';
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
  private audioReleased = false;
  private iceGatherWaiter: (() => void) | null = null;
  private gatheringFullSdp = false;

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
    const dynamicIp = normalizeIpv4(this.callbacks.getLocalIp?.());
    if (isValidIpv4(dynamicIp)) return dynamicIp;
    const staticIp = normalizeIpv4(this.callbacks.localIp);
    if (isValidIpv4(staticIp)) return staticIp;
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
      if (this.closed) return;
      if (!ev.candidate) {
        this.iceGatherWaiter?.();
        return;
      }
      // Когда ждём полный SDP (non-trickle), кандидаты уйдут внутри offer/answer одним пакетом.
      if (this.gatheringFullSdp) return;
      const raw = ev.candidate.toJSON();
      const localIp = this.resolveLocalIp();
      const patchedCandidate = raw.candidate
        ? replaceMdnsInCandidate(raw.candidate, localIp)
        : raw.candidate;
      this.callbacks.onSignal({
        callId: this.callId,
        signalType: 'ice',
        candidate: { ...raw, candidate: patchedCandidate },
      });
    };
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        this.iceGatherWaiter?.();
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
      this.callbacks.onConnectionStateChange?.(effectiveState);
    };
    pc.onconnectionstatechange = reportState;
    pc.oniceconnectionstatechange = reportState;
    this.pc = pc;
    return pc;
  }

  /**
   * Ждёт завершения сбора локальных ICE-кандидатов (до `iceGatherTimeoutMs`, по умолчанию 950 мс),
   * чтобы отправить `offer`/`answer` одним готовым SDP-пакетом без гонки из 20 отдельных TCP-запросов.
   */
  private async waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') return;
    const timeoutMs = this.callbacks.iceGatherTimeoutMs ?? 950;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (this.iceGatherWaiter === finish) {
          this.iceGatherWaiter = null;
        }
        resolve();
      };
      const timer = window.setTimeout(finish, timeoutMs);
      this.iceGatherWaiter = finish;
    });
  }

  private async captureAudioWithRetry(): Promise<MediaStream | null> {
    const handoffMs = this.callbacks.waitBeforeAudioCaptureMs ?? 0;
    if (handoffMs > 0) {
      await sleep(handoffMs);
    }
    if (this.closed || this.audioReleased) return null;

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
        if (this.closed || this.audioReleased) {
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
    if (!this.audioReleased && this.localStream.getAudioTracks().length === 0) {
      const audioMedia = await this.captureAudioWithRetry();
      if (this.closed) {
        audioMedia?.getTracks().forEach((t) => t.stop());
        return null;
      }
      if (this.audioReleased) {
        audioMedia?.getTracks().forEach((t) => t.stop());
      } else if (audioMedia) {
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

  /**
   * Освобождает WebRTC-аудиотрек (при переключении на прямой нативный голосовой канал ALEXCALL),
   * чтобы Android `AudioRecord` мог эксклюзивно захватить микрофон без конфликта.
   */
  releaseAudioTrack(): void {
    this.audioReleased = true;
    if (this.localStream) {
      const tracks = this.localStream.getAudioTracks();
      tracks.forEach((t) => {
        t.enabled = false;
        t.stop();
        this.localStream?.removeTrack(t);
      });
    }
    if (this.pc) {
      this.pc.getSenders().forEach((sender) => {
        if (sender.track?.kind === 'audio') {
          try {
            sender.track.stop();
            void sender.replaceTrack(null).catch(() => {});
          } catch {
            // Уже остановлен.
          }
        }
      });
    }
  }

  async createOffer(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user',
    iceRestart = false
  ): Promise<void> {
    const pc = this.ensurePeerConnection();
    if (!this.localStream || (!this.audioReleased && this.localStream.getAudioTracks().length === 0)) {
      await this.attachLocalMedia(includeVideo, facingMode);
    }
    if (this.closed) return;
    if (pc.signalingState !== 'stable') return;
    try {
      this.gatheringFullSdp = true;
      const offer = await pc.createOffer({
        offerToReceiveAudio: !this.audioReleased,
        offerToReceiveVideo: true,
        iceRestart,
      });
      await pc.setLocalDescription(offer);
      await this.waitForIceGathering(pc);
      this.gatheringFullSdp = false;
      const finalSdp = pc.localDescription?.sdp || offer.sdp;
      if (finalSdp && !this.closed) {
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'offer',
          sdp: prepareLocalSdp(finalSdp, this.resolveLocalIp()),
          hasVideo: includeVideo || (this.localStream?.getVideoTracks().length ?? 0) > 0,
        });
      }
    } catch {
      this.gatheringFullSdp = false;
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
    const rawRemote = normalizeIpv4(fromIp);
    const remoteIp = isValidIpv4(rawRemote) ? rawRemote : normalizeIpv4(this.callbacks.remoteIp);
    const pc = this.ensurePeerConnection();

    if (signal.signalType === 'offer') {
      try {
        if (pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        const safeSdp = prepareLocalSdp(signal.sdp, remoteIp);
        await pc.setRemoteDescription({ type: 'offer', sdp: safeSdp });
        await this.flushCandidates(remoteIp);
        if (
          !this.localStream ||
          (!this.audioReleased && this.localStream.getAudioTracks().length === 0) ||
          (signal.hasVideo && this.localStream.getVideoTracks().length === 0)
        ) {
          await this.attachLocalMedia(signal.hasVideo, facingMode);
        }
        if (this.closed) return;
        this.gatheringFullSdp = true;
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.waitForIceGathering(pc);
        this.gatheringFullSdp = false;
        const finalSdp = pc.localDescription?.sdp || answer.sdp;
        if (finalSdp && !this.closed) {
          this.callbacks.onSignal({
            callId: this.callId,
            signalType: 'answer',
            sdp: prepareLocalSdp(finalSdp, this.resolveLocalIp()),
          });
        }
      } catch {
        this.gatheringFullSdp = false;
        this.callbacks.onError?.('Ошибка согласования аудио/видео связи.');
      }
      return;
    }

    if (signal.signalType === 'answer') {
      try {
        if (pc.signalingState === 'have-local-offer') {
          const safeSdp = prepareLocalSdp(signal.sdp, remoteIp);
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
        this.gatheringFullSdp = true;
        const offer = await pc.createOffer({
          offerToReceiveAudio: !this.audioReleased,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        await this.waitForIceGathering(pc);
        this.gatheringFullSdp = false;
        const finalSdp = pc.localDescription?.sdp || offer.sdp;
        if (finalSdp && !this.closed) {
          this.callbacks.onSignal({
            callId: this.callId,
            signalType: 'offer',
            sdp: prepareLocalSdp(finalSdp, this.resolveLocalIp()),
            hasVideo: true,
          });
        }
      } catch {
        this.gatheringFullSdp = false;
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
    this.iceGatherWaiter?.();
    this.iceGatherWaiter = null;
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
