import type { DeviceProfile } from '../types';

export interface WifiPeerDiscovered {
  deviceId: string;
  assistantName: string;
  ownerName: string;
  ownerGreeting?: string;
  ip: string;
  port: number;
  connectionKind?: 'lan' | 'wifi_direct';
}

export interface WifiP2pPeerInfo {
  deviceAddress: string;
  deviceName: string;
  status: number;
}

export interface WifiP2pStateInfo {
  enabled: boolean;
  searching?: boolean;
  connected: boolean;
  isGroupOwner?: boolean;
  groupOwnerIp?: string;
  ownDeviceName?: string;
}

export interface WifiFileTransferInfo {
  transferId: string;
  peerIp?: string;
  fileName: string;
  mimeType: string;
  size: number;
  senderId?: string;
  senderName?: string;
  timestamp?: number;
  localPath?: string;
}

export interface WifiFileProgressInfo {
  transferId: string;
  direction: 'send' | 'receive';
  transferred: number;
  total: number;
  percent: number;
  state: 'active' | 'done' | 'error' | 'cancelled';
  error?: string;
}

export type NativeWifiEvent =
  | { type: 'peer_found'; peer: WifiPeerDiscovered }
  | { type: 'p2p_peers'; peers: WifiP2pPeerInfo[] }
  | { type: 'p2p_state'; state: WifiP2pStateInfo }
  | { type: 'p2p_connected'; state: WifiP2pStateInfo }
  | { type: 'packet'; rawJson: string; fromIp: string }
  | { type: 'packet_result'; packetId: string; ok: boolean; error?: string; peerIp: string }
  | { type: 'open_chat'; peerId: string }
  | { type: 'pip_mode'; inPip: boolean }
  | { type: 'accept_call'; peerId?: string }
  | { type: 'decline_call'; peerId?: string }
  | { type: 'end_call' }
  | {
      type: 'native_call_state';
      state: 'connected' | 'stopped' | 'error';
      callId: string;
      error?: string;
    }
  | {
      type: 'native_video_state';
      state: 'connected' | 'stopped' | 'error';
      callId: string;
      error?: string;
    }
  | {
      type: 'native_video_frame';
      base64Jpeg: string;
      callId: string;
    }
  | { type: 'file_send_start'; info: WifiFileTransferInfo }
  | { type: 'file_progress'; progress: WifiFileProgressInfo }
  | { type: 'file_sent'; info: WifiFileTransferInfo }
  | { type: 'file_received'; info: WifiFileTransferInfo }
  | { type: 'status'; text: string }
  | { type: 'error'; text: string };

interface NativeWifiBridge {
  isAvailable?: () => boolean;
  isAppInForeground?: () => boolean;
  setMediaActive?: (active: boolean) => void;
  showIncomingNotification?: (title: string, body: string, peerId: string) => void;
  updateCallNotification?: (
    active: boolean,
    peerTitle: string,
    statusText: string,
    isVideo: boolean,
    peerId: string
  ) => void;
  updateCallNotificationState?: (
    active: boolean,
    peerTitle: string,
    statusText: string,
    isVideo: boolean,
    peerId: string,
    callState: string
  ) => void;
  consumePendingCallAction?: () => string;
  consumePendingWifiPacket?: () => string;
  getLocalIp?: () => string;
  getServerPort?: () => number;
  startServerAndAdvertise?: (deviceJson: string) => boolean;
  stop?: () => void;
  discoverPeers?: () => boolean;
  startDirectDiscovery?: () => boolean;
  connectDirectPeer?: (deviceAddress: string) => boolean;
  disconnectDirect?: () => void;
  hasWifiDirectPermission?: () => boolean;
  requestWifiPermissions?: () => boolean;
  connectManual?: (ip: string, port: number, ownDeviceJson: string) => boolean;
  probePeer?: (ip: string, port: number) => boolean;
  getNetworkDiagnostics?: () => string;
  sendPacket?: (ip: string, port: number, packetJson: string) => boolean;
  setTrustedPeerIds?: (peerIdsJson: string) => void;
  setTrustedPeerMap?: (peersJson: string) => void;
  setCallAudioRoute?: (active: boolean, speakerOn: boolean) => void;
  setNativeAudioCallTarget?: (callId: string) => void;
  setNativeCallMicMuted?: (muted: boolean) => void;
  setNativeCallSpeakerMuted?: (muted: boolean) => void;
  setNativeCallSpeakerphone?: (speakerOn: boolean) => void;
  startNativeAudioCall?: (
    ip: string,
    port: number,
    callId: string,
    senderId: string,
    speakerOn: boolean
  ) => boolean;
  stopNativeAudioCall?: () => void;
  setNativeVideoCallTarget?: (callId: string) => void;
  startNativeVideoCall?: (
    ip: string,
    port: number,
    callId: string,
    senderId: string
  ) => boolean;
  stopNativeVideoCall?: () => void;
  sendNativeVideoFrame?: (base64Jpeg: string) => void;
  pickAndSendFile?: (ip: string, port: number, senderId: string, senderName: string) => boolean;
  cancelFileTransfer?: (transferId: string) => void;
  openReceivedFile?: (localPath: string, mimeType: string) => boolean;
}

function getNativeWifiBridge(): NativeWifiBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeWifi?: NativeWifiBridge })
    .AlexNativeWifi;
  if (!bridge || typeof bridge.sendPacket !== 'function') return null;
  return bridge;
}

export function isNativeWifiAvailable(): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge) return false;
  try {
    return typeof bridge.isAvailable === 'function' ? Boolean(bridge.isAvailable()) : true;
  } catch {
    return false;
  }
}

export function isNativeAppInForeground(): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.isAppInForeground) {
    return typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
  }
  try {
    return Boolean(bridge.isAppInForeground());
  } catch {
    return typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
  }
}

export function setNativeMediaActive(active: boolean): void {
  try {
    getNativeWifiBridge()?.setMediaActive?.(active);
  } catch {
    // В браузере фоновая служба не запущена.
  }
}

export function showNativeChatNotification(title: string, body: string, peerId: string): void {
  try {
    getNativeWifiBridge()?.showIncomingNotification?.(title, body, peerId);
  } catch {
    // В браузере нативные уведомления недоступны.
  }
}

export type NativeCallNotificationState = 'incoming' | 'outgoing' | 'connected' | 'none';

export function updateNativeCallNotification(
  active: boolean,
  peerTitle: string,
  statusText: string,
  isVideo: boolean,
  peerId: string,
  callState: NativeCallNotificationState = active ? 'connected' : 'none'
): void {
  try {
    const bridge = getNativeWifiBridge();
    if (bridge?.updateCallNotificationState) {
      bridge.updateCallNotificationState(active, peerTitle, statusText, isVideo, peerId, callState);
    } else {
      bridge?.updateCallNotification?.(active, peerTitle, statusText, isVideo, peerId);
    }
  } catch {
    // В браузере системный PiP / уведомление звонка недоступны.
  }
}

export function consumePendingNativeCallAction(): {
  action: 'accept_call' | 'decline_call' | 'end_call';
  peerId?: string;
} | null {
  try {
    const raw = getNativeWifiBridge()?.consumePendingCallAction?.() ?? '';
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { action?: string; peerId?: string };
    if (
      parsed.action === 'accept_call' ||
      parsed.action === 'decline_call' ||
      parsed.action === 'end_call'
    ) {
      return {
        action: parsed.action,
        peerId: parsed.peerId ? String(parsed.peerId) : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getNativeWifiLocalAddress(): { ip: string; port: number } | null {
  const bridge = getNativeWifiBridge();
  if (!bridge) return null;
  try {
    const ip = bridge.getLocalIp?.() ?? '';
    const port = bridge.getServerPort?.() ?? 0;
    if (!ip || port <= 0) return null;
    return { ip, port };
  } catch {
    return null;
  }
}

export function getNativeWifiDiagnostics(): {
  ip: string;
  port: number;
  vpnActive: boolean;
  wifiConnected: boolean;
  serverRunning: boolean;
  summary: string;
} | null {
  const bridge = getNativeWifiBridge();
  if (!bridge?.getNetworkDiagnostics) return null;
  try {
    const raw = bridge.getNetworkDiagnostics();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function probeNativeWifiPeer(ip: string, port: number): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.probePeer || !ip.trim()) return false;
  try {
    return Boolean(bridge.probePeer(ip.trim(), Math.round(port || 8089)));
  } catch {
    return false;
  }
}

export function startNativeWifiDirectDiscovery(): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.startDirectDiscovery) return false;
  try {
    return Boolean(bridge.startDirectDiscovery());
  } catch {
    return false;
  }
}

export function connectNativeWifiDirectPeer(deviceAddress: string): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.connectDirectPeer || !deviceAddress.trim()) return false;
  try {
    return Boolean(bridge.connectDirectPeer(deviceAddress.trim()));
  } catch {
    return false;
  }
}

export function disconnectNativeWifiDirect(): void {
  try {
    getNativeWifiBridge()?.disconnectDirect?.();
  } catch {
    // в браузере Wi-Fi Direct недоступен
  }
}

export function hasNativeWifiDirectPermission(): boolean {
  try {
    return Boolean(getNativeWifiBridge()?.hasWifiDirectPermission?.());
  } catch {
    return false;
  }
}

export function requestNativeWifiPermissions(): boolean {
  try {
    return Boolean(getNativeWifiBridge()?.requestWifiPermissions?.());
  } catch {
    return false;
  }
}

export function buildDeviceHandshakeJson(device: DeviceProfile): string {
  const addr = getNativeWifiLocalAddress();
  return JSON.stringify({
    deviceId: device.id,
    assistantName: device.assistantName || 'Алекс',
    ownerName: device.ownerName || '',
    ownerGreeting: device.ownerGreeting || '',
    ip: addr?.ip ?? '',
    port: addr?.port ?? 0,
  });
}

export function startNativeWifiServer(device: DeviceProfile): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.startServerAndAdvertise) return false;
  try {
    return Boolean(bridge.startServerAndAdvertise(buildDeviceHandshakeJson(device)));
  } catch {
    return false;
  }
}

export function setNativeWifiTrustedPeers(peerIds: string[]): void {
  try {
    getNativeWifiBridge()?.setTrustedPeerIds?.(JSON.stringify(peerIds));
  } catch {
    // Без списка подтверждённых устройств приём файлов остаётся закрытым.
  }
}

export function setNativeWifiTrustedPeerMap(peers: Array<{ id: string; ip?: string }>): void {
  try {
    const bridge = getNativeWifiBridge();
    if (bridge?.setTrustedPeerMap) {
      bridge.setTrustedPeerMap(
        JSON.stringify(
          peers
            .filter((p) => p.id && p.id.trim())
            .map((p) => ({ id: p.id.trim(), ip: (p.ip ?? '').trim() }))
        )
      );
      return;
    }
    bridge?.setTrustedPeerIds?.(JSON.stringify(peers.map((p) => p.id).filter(Boolean)));
  } catch {
    // Без списка подтверждённых устройств приём файлов остаётся закрытым.
  }
}

export function stopNativeWifiServer(): void {
  try {
    getNativeWifiBridge()?.stop?.();
  } catch {
    // В браузере нативного Wi-Fi-сервера нет.
  }
}

export function discoverNativeWifiPeers(): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.discoverPeers) return false;
  try {
    return Boolean(bridge.discoverPeers());
  } catch {
    return false;
  }
}

export function connectManualNativeWifiPeer(
  ip: string,
  port: number,
  ownDevice: DeviceProfile
): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.connectManual) return false;
  try {
    return Boolean(
      bridge.connectManual(ip.trim(), Math.round(port), buildDeviceHandshakeJson(ownDevice))
    );
  } catch {
    return false;
  }
}

export function sendNativeWifiPacket(
  ip: string,
  port: number,
  packetJson: string
): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.sendPacket || !ip || port <= 0) return false;
  try {
    return Boolean(bridge.sendPacket(ip, port, packetJson));
  } catch {
    return false;
  }
}

export function isNativeFileStreamAvailable(): boolean {
  const bridge = getNativeWifiBridge();
  return Boolean(bridge && typeof bridge.pickAndSendFile === 'function');
}

export function pickAndSendNativeWifiFile(
  ip: string,
  port: number,
  ownDevice: DeviceProfile
): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.pickAndSendFile || !ip || port <= 0) return false;
  try {
    return Boolean(
      bridge.pickAndSendFile(
        ip.trim(),
        Math.round(port),
        ownDevice.id,
        ownDevice.assistantName || 'Алекс'
      )
    );
  } catch {
    return false;
  }
}

export function cancelNativeWifiFileTransfer(transferId: string): void {
  if (!transferId.trim()) return;
  try {
    getNativeWifiBridge()?.cancelFileTransfer?.(transferId.trim());
  } catch {
    // Отмена недоступна вне нативного Android-моста.
  }
}

export function openNativeReceivedFile(localPath: string, mimeType: string): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.openReceivedFile || !localPath) return false;
  try {
    return Boolean(bridge.openReceivedFile(localPath, mimeType || '*/*'));
  } catch {
    return false;
  }
}

export function isNativeAudioCallAvailable(): boolean {
  const bridge = getNativeWifiBridge();
  return Boolean(bridge && typeof bridge.startNativeAudioCall === 'function');
}

export function setNativeCallAudioRoute(active: boolean, speakerOn: boolean): void {
  try {
    getNativeWifiBridge()?.setCallAudioRoute?.(active, speakerOn);
  } catch {
    // В браузере аппаратный AudioManager недоступен.
  }
}

export function setNativeAudioCallTarget(callId: string): void {
  try {
    getNativeWifiBridge()?.setNativeAudioCallTarget?.(callId);
  } catch {
    // В браузере недоступно.
  }
}

export function startNativeAudioCall(
  ip: string,
  port: number,
  callId: string,
  senderId: string,
  speakerOn: boolean
): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.startNativeAudioCall || !ip.trim() || port <= 0 || !callId.trim()) {
    return false;
  }
  try {
    return Boolean(
      bridge.startNativeAudioCall(
        ip.trim(),
        Math.round(port),
        callId.trim(),
        senderId.trim(),
        speakerOn
      )
    );
  } catch {
    return false;
  }
}

export function stopNativeAudioCall(): void {
  try {
    getNativeWifiBridge()?.stopNativeAudioCall?.();
  } catch {
    // В браузере недоступно.
  }
}

export function setNativeCallMicMuted(muted: boolean): void {
  try {
    getNativeWifiBridge()?.setNativeCallMicMuted?.(muted);
  } catch {
    // В браузере недоступно.
  }
}

export function setNativeCallSpeakerMuted(muted: boolean): void {
  try {
    getNativeWifiBridge()?.setNativeCallSpeakerMuted?.(muted);
  } catch {
    // В браузере недоступно.
  }
}

export function setNativeCallSpeakerphone(speakerOn: boolean): void {
  try {
    getNativeWifiBridge()?.setNativeCallSpeakerphone?.(speakerOn);
  } catch {
    // В браузере недоступно.
  }
}

export function isNativeVideoCallAvailable(): boolean {
  const bridge = getNativeWifiBridge();
  return Boolean(
    bridge &&
      typeof bridge.startNativeVideoCall === 'function' &&
      typeof bridge.sendNativeVideoFrame === 'function'
  );
}

export function setNativeVideoCallTarget(callId: string): void {
  try {
    getNativeWifiBridge()?.setNativeVideoCallTarget?.(callId);
  } catch {
    // В браузере недоступно.
  }
}

export function startNativeVideoCall(
  ip: string,
  port: number,
  callId: string,
  senderId: string
): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.startNativeVideoCall || !ip.trim() || port <= 0 || !callId.trim()) {
    return false;
  }
  try {
    return Boolean(
      bridge.startNativeVideoCall(ip.trim(), Math.round(port), callId.trim(), senderId.trim())
    );
  } catch {
    return false;
  }
}

export function stopNativeVideoCall(): void {
  try {
    getNativeWifiBridge()?.stopNativeVideoCall?.();
  } catch {
    // В браузере недоступно.
  }
}

export function sendNativeVideoFrame(base64Jpeg: string): void {
  if (!base64Jpeg) return;
  try {
    getNativeWifiBridge()?.sendNativeVideoFrame?.(base64Jpeg);
  } catch {
    // В браузере недоступно.
  }
}

export function subscribeNativeWifiEvents(
  listener: (event: NativeWifiEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const win = window as unknown as {
    __alexOnWifiEvent?: (type: string, payloadJson?: string, extra?: string) => void;
  };
  const previous = win.__alexOnWifiEvent;
  win.__alexOnWifiEvent = (type: string, payloadJson = '', extra = '') => {
    try {
      if (type === 'peer_found') {
        const parsed = JSON.parse(payloadJson) as Partial<WifiPeerDiscovered>;
        if (parsed && parsed.ip && parsed.port) {
          listener({
            type: 'peer_found',
            peer: {
              deviceId: String(parsed.deviceId || `peer-${parsed.ip}-${parsed.port}`),
              assistantName: String(parsed.assistantName || 'Алекс'),
              ownerName: String(parsed.ownerName || ''),
              ownerGreeting: String(parsed.ownerGreeting || ''),
              ip: String(parsed.ip),
              port: Number(parsed.port),
              connectionKind:
                parsed.connectionKind === 'wifi_direct' || String(parsed.ip).startsWith('192.168.49.')
                  ? 'wifi_direct'
                  : 'lan',
            },
          });
        }
      } else if (type === 'p2p_peers' && payloadJson) {
        const parsed = JSON.parse(payloadJson) as Array<Partial<WifiP2pPeerInfo>>;
        if (Array.isArray(parsed)) {
          listener({
            type: 'p2p_peers',
            peers: parsed
              .filter((d) => d && d.deviceAddress)
              .map((d) => ({
                deviceAddress: String(d.deviceAddress),
                deviceName: String(d.deviceName || d.deviceAddress),
                status: Number(d.status ?? 3),
              })),
          });
        }
      } else if ((type === 'p2p_state' || type === 'p2p_connected') && payloadJson) {
        const parsed = JSON.parse(payloadJson) as Partial<WifiP2pStateInfo>;
        listener({
          type,
          state: {
            enabled: Boolean(parsed.enabled),
            searching: parsed.searching !== undefined ? Boolean(parsed.searching) : undefined,
            connected: Boolean(parsed.connected),
            isGroupOwner:
              parsed.isGroupOwner !== undefined ? Boolean(parsed.isGroupOwner) : undefined,
            groupOwnerIp: parsed.groupOwnerIp ? String(parsed.groupOwnerIp) : undefined,
            ownDeviceName: parsed.ownDeviceName ? String(parsed.ownDeviceName) : undefined,
          },
        });
      } else if (type === 'packet' && payloadJson) {
        listener({ type: 'packet', rawJson: payloadJson, fromIp: extra });
      } else if (type === 'packet_result' && payloadJson) {
        const parsed = JSON.parse(payloadJson) as {
          packetId?: string;
          ok?: boolean;
          error?: string;
        };
        if (parsed && parsed.packetId) {
          listener({
            type: 'packet_result',
            packetId: String(parsed.packetId),
            ok: Boolean(parsed.ok),
            error: parsed.error ? String(parsed.error) : undefined,
            peerIp: extra,
          });
        }
      } else if (type === 'open_chat' && payloadJson) {
        listener({ type: 'open_chat', peerId: payloadJson });
      } else if (type === 'pip_mode') {
        listener({ type: 'pip_mode', inPip: payloadJson === 'true' });
      } else if (type === 'accept_call') {
        listener({ type: 'accept_call', peerId: payloadJson || undefined });
      } else if (type === 'decline_call') {
        listener({ type: 'decline_call', peerId: payloadJson || undefined });
      } else if (type === 'end_call') {
        listener({ type: 'end_call' });
      } else if (type === 'native_call_state' && payloadJson) {
        const parsed = JSON.parse(payloadJson) as {
          state?: string;
          callId?: string;
          error?: string;
        };
        if (
          parsed.state === 'connected' ||
          parsed.state === 'stopped' ||
          parsed.state === 'error'
        ) {
          listener({
            type: 'native_call_state',
            state: parsed.state,
            callId: String(parsed.callId || ''),
            error: parsed.error ? String(parsed.error) : undefined,
          });
        }
      } else if (type === 'native_video_state' && payloadJson) {
        const parsed = JSON.parse(payloadJson) as {
          state?: string;
          callId?: string;
          error?: string;
        };
        if (
          parsed.state === 'connected' ||
          parsed.state === 'stopped' ||
          parsed.state === 'error'
        ) {
          listener({
            type: 'native_video_state',
            state: parsed.state,
            callId: String(parsed.callId || ''),
            error: parsed.error ? String(parsed.error) : undefined,
          });
        }
      } else if (type === 'native_video_frame' && payloadJson) {
        listener({
          type: 'native_video_frame',
          base64Jpeg: payloadJson,
          callId: extra || '',
        });
      } else if (
        (type === 'file_send_start' || type === 'file_sent' || type === 'file_received') &&
        payloadJson
      ) {
        const parsed = JSON.parse(payloadJson) as Partial<WifiFileTransferInfo>;
        if (parsed && parsed.transferId) {
          listener({
            type,
            info: {
              transferId: String(parsed.transferId),
              peerIp: parsed.peerIp ? String(parsed.peerIp) : extra || undefined,
              fileName: String(parsed.fileName || 'file'),
              mimeType: String(parsed.mimeType || 'application/octet-stream'),
              size: Number(parsed.size ?? -1),
              senderId: parsed.senderId ? String(parsed.senderId) : undefined,
              senderName: parsed.senderName ? String(parsed.senderName) : undefined,
              timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now(),
              localPath: parsed.localPath ? String(parsed.localPath) : undefined,
            },
          });
        }
      } else if (type === 'file_progress' && payloadJson) {
        const parsed = JSON.parse(payloadJson) as Partial<WifiFileProgressInfo>;
        if (parsed && parsed.transferId) {
          listener({
            type: 'file_progress',
            progress: {
              transferId: String(parsed.transferId),
              direction: parsed.direction === 'receive' ? 'receive' : 'send',
              transferred: Number(parsed.transferred || 0),
              total: Number(parsed.total ?? -1),
              percent: Number(parsed.percent || 0),
              state:
                parsed.state === 'done'
                  ? 'done'
                  : parsed.state === 'error'
                    ? 'error'
                    : parsed.state === 'cancelled'
                      ? 'cancelled'
                      : 'active',
              error: parsed.error ? String(parsed.error) : undefined,
            },
          });
        }
      } else if (type === 'status' && payloadJson) {
        listener({ type: 'status', text: payloadJson });
      } else if (type === 'error' && payloadJson) {
        listener({ type: 'error', text: payloadJson });
      }
    } catch {
      // Игнорируем некорректный пакет от старых/посторонних клиентов.
    }
    previous?.(type, payloadJson, extra);
  };
  try {
    const pendingRaw = (window as unknown as { AlexNativeWifi?: NativeWifiBridge })
      .AlexNativeWifi?.consumePendingWifiPacket?.() ?? '';
    if (pendingRaw) {
      const pending = JSON.parse(pendingRaw) as { rawJson?: string; fromIp?: string };
      if (pending.rawJson) {
        win.__alexOnWifiEvent('packet', String(pending.rawJson), String(pending.fromIp || ''));
      }
    }
  } catch {
    // Отложенный входящий звонок может отсутствовать или быть повреждён.
  }
  return () => {
    win.__alexOnWifiEvent = previous;
  };
}
