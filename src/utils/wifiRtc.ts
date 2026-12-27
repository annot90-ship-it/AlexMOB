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
}

export function isWebRtcAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof RTCPeerConnection !== 'undefined' &&
    Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

export class LocalWifiRtcSession {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private callId: string;
  private callbacks: LocalWifiRtcCallbacks;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(callId: string, callbacks: LocalWifiRtcCallbacks) {
    this.callId = callId;
    this.callbacks = callbacks;
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.pc) return this.pc;
    // Пустой iceServers — работаем напрямую по локальной Wi-Fi / hotspot сети без интернета.
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'ice',
          candidate: ev.candidate.toJSON(),
        });
      }
    };
    pc.ontrack = (ev) => {
      if (this.closed) return;
      const incoming = ev.streams?.[0];
      if (incoming) {
        this.remoteStream = incoming;
        this.callbacks.onRemoteStream(incoming);
        return;
      }
      if (!this.remoteStream) {
        this.remoteStream = new MediaStream();
      }
      if (!this.remoteStream.getTracks().some((t) => t.id === ev.track.id)) {
        this.remoteStream.addTrack(ev.track);
      }
      this.callbacks.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
    };
    pc.onconnectionstatechange = () => {
      if (!this.closed) {
        this.callbacks.onConnectionStateChange?.(pc.connectionState);
      }
    };
    this.pc = pc;
    return pc;
  }

  async attachLocalMedia(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<MediaStream | null> {
    if (!isWebRtcAvailable()) {
      this.callbacks.onError?.('На этом устройстве недоступны микрофон или камера для звонка.');
      return null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: includeVideo ? { facingMode: { ideal: facingMode } } : false,
      });
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      this.localStream = stream;
      const pc = this.ensurePeerConnection();
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      this.callbacks.onLocalStream?.(stream);
      return stream;
    } catch {
      this.callbacks.onError?.(
        includeVideo
          ? 'Не удалось включить микрофон или камеру. Проверьте разрешения приложения.'
          : 'Не удалось включить микрофон. Проверьте разрешения приложения.'
      );
      return null;
    }
  }

  async createOffer(
    includeVideo: boolean,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<void> {
    const pc = this.ensurePeerConnection();
    if (!this.localStream) {
      await this.attachLocalMedia(includeVideo, facingMode);
    }
    if (this.closed) return;
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: true,
    });
    await pc.setLocalDescription(offer);
    if (offer.sdp && !this.closed) {
      this.callbacks.onSignal({
        callId: this.callId,
        signalType: 'offer',
        sdp: offer.sdp,
        hasVideo: includeVideo,
      });
    }
  }

  async handleSignal(
    signal: RtcSignalPayload,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<void> {
    if (this.closed) return;
    const pc = this.ensurePeerConnection();

    if (signal.signalType === 'offer') {
      await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      await this.flushCandidates();
      if (!this.localStream) {
        await this.attachLocalMedia(signal.hasVideo, facingMode);
      }
      if (this.closed) return;
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (answer.sdp && !this.closed) {
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'answer',
          sdp: answer.sdp,
        });
      }
      return;
    }

    if (signal.signalType === 'answer') {
      await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      await this.flushCandidates();
      return;
    }

    if (signal.signalType === 'ice') {
      if (pc.remoteDescription) {
        try {
          await pc.addIceCandidate(signal.candidate);
        } catch {
          // Игнорируем устаревшие кандидаты.
        }
      } else {
        this.pendingCandidates.push(signal.candidate);
      }
    }
  }

  private async flushCandidates(): Promise<void> {
    const pc = this.pc;
    if (!pc || !pc.remoteDescription) return;
    const queue = this.pendingCandidates.splice(0);
    for (const c of queue) {
      try {
        await pc.addIceCandidate(c);
      } catch {
        // Игнорируем устаревшие кандидаты.
      }
    }
  }

  setMicMuted(muted: boolean): void {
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
    try {
      const videoMedia = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode } },
        audio: false,
      });
      if (this.closed) {
        videoMedia.getTracks().forEach((t) => t.stop());
        return;
      }
      const videoTrack = videoMedia.getVideoTracks()[0];
      if (!videoTrack) return;
      if (!this.localStream) {
        this.localStream = new MediaStream();
      }
      this.localStream.addTrack(videoTrack);
      const pc = this.ensurePeerConnection();
      pc.addTrack(videoTrack, this.localStream);
      this.callbacks.onLocalStream?.(new MediaStream(this.localStream.getTracks()));
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      });
      await pc.setLocalDescription(offer);
      if (offer.sdp && !this.closed) {
        this.callbacks.onSignal({
          callId: this.callId,
          signalType: 'offer',
          sdp: offer.sdp,
          hasVideo: true,
        });
      }
    } catch {
      this.callbacks.onError?.('Не удалось включить камеру во время звонка.');
    }
  }

  async switchCameraFacing(facingMode: 'user' | 'environment'): Promise<void> {
    if (this.closed || !isWebRtcAvailable() || !this.localStream) return;
    const oldTrack = this.localStream.getVideoTracks()[0];
    if (!oldTrack) return;
    try {
      const nextMedia = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode } },
        audio: false,
      });
      if (this.closed) {
        nextMedia.getTracks().forEach((t) => t.stop());
        return;
      }
      const newTrack = nextMedia.getVideoTracks()[0];
      if (!newTrack) return;
      const pc = this.pc;
      const sender = pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(newTrack);
      }
      this.localStream.removeTrack(oldTrack);
      oldTrack.stop();
      this.localStream.addTrack(newTrack);
      this.callbacks.onLocalStream?.(new MediaStream(this.localStream.getTracks()));
    } catch {
      this.callbacks.onError?.('Не удалось переключить камеру.');
    }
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
