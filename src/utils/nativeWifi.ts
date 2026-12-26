import type { DeviceProfile } from '../types';

export interface WifiPeerDiscovered {
  deviceId: string;
  assistantName: string;
  ownerName: string;
  ownerGreeting?: string;
  ip: string;
  port: number;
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
  state: 'active' | 'done' | 'error';
  error?: string;
}

export type NativeWifiEvent =
  | { type: 'peer_found'; peer: WifiPeerDiscovered }
  | { type: 'packet'; rawJson: string; fromIp: string }
  | { type: 'file_send_start'; info: WifiFileTransferInfo }
  | { type: 'file_progress'; progress: WifiFileProgressInfo }
  | { type: 'file_sent'; info: WifiFileTransferInfo }
  | { type: 'file_received'; info: WifiFileTransferInfo }
  | { type: 'status'; text: string }
  | { type: 'error'; text: string };

interface NativeWifiBridge {
  isAvailable?: () => boolean;
  getLocalIp?: () => string;
  getServerPort?: () => number;
  startServerAndAdvertise?: (deviceJson: string) => boolean;
  stop?: () => void;
  discoverPeers?: () => boolean;
  connectManual?: (ip: string, port: number, ownDeviceJson: string) => boolean;
  probePeer?: (ip: string, port: number) => boolean;
  getNetworkDiagnostics?: () => string;
  sendPacket?: (ip: string, port: number, packetJson: string) => boolean;
  pickAndSendFile?: (ip: string, port: number, senderId: string, senderName: string) => boolean;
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
    return Boolean(bridge.probePeer(ip.trim(), Math.round(port || 47381)));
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

export function openNativeReceivedFile(localPath: string, mimeType: string): boolean {
  const bridge = getNativeWifiBridge();
  if (!bridge?.openReceivedFile || !localPath) return false;
  try {
    return Boolean(bridge.openReceivedFile(localPath, mimeType || '*/*'));
  } catch {
    return false;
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
            },
          });
        }
      } else if (type === 'packet' && payloadJson) {
        listener({ type: 'packet', rawJson: payloadJson, fromIp: extra });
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
  return () => {
    win.__alexOnWifiEvent = previous;
  };
}
