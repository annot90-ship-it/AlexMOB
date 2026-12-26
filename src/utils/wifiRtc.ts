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
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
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
      const stream = ev.streams?.[0];
      if (stream && !this.closed) {
        this.callbacks.onRemoteStream(stream);
      }
    };
    pc.onconnectionstatechange = () => {
      if (!this.closed) {
        this.callbacks.onConnectionStateChange?.(pc.connectionState);
      }
    };
    this.pc = pc;
    return pc;
  }

  async attachLocalMedia(includeVideo: boolean): Promise<MediaStream | null> {
    if (!isWebRtcAvailable()) return null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: includeVideo ? { facingMode: { ideal: 'user' } } : false,
      });
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      this.localStream = stream;
      const pc = this.ensurePeerConnection();
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      return stream;
    } catch {
      return null;
    }
  }

  async createOffer(includeVideo: boolean): Promise<void> {
    const pc = this.ensurePeerConnection();
    if (!this.localStream) {
      await this.attachLocalMedia(includeVideo);
    }
    if (this.closed) return;
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: includeVideo,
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

  async handleSignal(signal: RtcSignalPayload): Promise<void> {
    if (this.closed) return;
    const pc = this.ensurePeerConnection();

    if (signal.signalType === 'offer') {
      await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      await this.flushCandidates();
      if (!this.localStream) {
        await this.attachLocalMedia(signal.hasVideo);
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

  setVideoEnabled(enabled: boolean): void {
    this.localStream?.getVideoTracks().forEach((t) => {
      t.enabled = enabled;
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingCandidates = [];
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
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
